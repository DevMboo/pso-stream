import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Test doubles of Discord, clearly marked as such:
 *  - FakeDiscordApi: a local HTTP server that answers the OAuth2 and REST endpoints PSO Stream calls (token exchange with PKCE check,
 *    users/@me, users/@me/guilds/{guild}/member, token revoke);
 *  - FakeBotDriver: implements the application's BotDriver interface, records messages and simulates members and voice states.
 * No real Discord token or account is involved.
 */
export interface FakeUser {
  id: string;
  username: string;
  globalName: string;
  /** null: not a member of the guild */
  roles: string[] | null;
  voice: { channelId: string; channelName: string } | null;
}

export class FakeDiscordApi {
  readonly users = new Map<string, FakeUser>();
  readonly #codes = new Map<string, { userId: string; challenge: string }>();
  readonly #tokens = new Map<string, string>();
  readonly calls: string[] = [];
  revoked = 0;
  #server: Server | undefined;
  base = "";

  constructor(private readonly guildId: string, private readonly clientId: string, private readonly clientSecret: string) {}

  add(u: FakeUser): FakeUser {
    this.users.set(u.id, u);
    return u;
  }

  /** What Discord does when the member clicks "Authorize": a one-time code bound to the PKCE challenge. */
  authorize(userId: string, challenge: string): string {
    const code = `code-${userId}-${Math.random().toString(36).slice(2)}`;
    this.#codes.set(code, { userId, challenge });
    return code;
  }

  async start(): Promise<void> {
    this.#server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://x");
        this.calls.push(`${req.method} ${url.pathname}`);
        const json = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
        const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
        const basicOk = req.headers.authorization === `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`;
        if (req.method === "POST" && url.pathname === "/api/v10/oauth2/token") {
          const form = new URLSearchParams(Buffer.concat(chunks).toString());
          const c = this.#codes.get(form.get("code") ?? "");
          if (!basicOk || !c || form.get("grant_type") !== "authorization_code") return json(400, { error: "invalid_grant" });
          this.#codes.delete(form.get("code")!);
          const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
          if (challenge !== c.challenge) return json(400, { error: "invalid_grant", error_description: "PKCE" });
          const token = `at-${Math.random().toString(36).slice(2)}`;
          this.#tokens.set(token, c.userId);
          return json(200, { access_token: token, token_type: "Bearer", expires_in: 604800, scope: "identify guilds.members.read" });
        }
        if (req.method === "POST" && url.pathname === "/api/v10/oauth2/token/revoke") {
          this.revoked++;
          return json(200, {});
        }
        const u = this.users.get(this.#tokens.get(bearer) ?? "");
        if (!u) return json(401, { message: "401: Unauthorized" });
        if (req.method === "GET" && url.pathname === "/api/v10/users/@me") return json(200, { id: u.id, username: u.username, global_name: u.globalName, avatar: null });
        if (req.method === "GET" && url.pathname === `/api/v10/users/@me/guilds/${this.guildId}/member`) {
          if (u.roles === null) return json(404, { message: "Unknown Guild", code: 10004 });
          return json(200, { roles: u.roles, nick: null, avatar: null });
        }
        return json(404, { message: "not found" });
      });
    });
    await new Promise<void>((r) => this.#server!.listen(0, "127.0.0.1", r));
    this.base = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/api/v10`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.#server?.close(() => r()) ?? r());
  }
}

export interface RecordedReply { view: { content?: string; embed?: { title: string; description?: string }; button?: { label: string; url: string } | null } }

export class FakeBotDriver {
  status: "disabled" | "connecting" | "ready" | "error" | "stopped" = "stopped";
  lastError: string | undefined;
  readonly sent: Array<{ channelId: string; messageId: string; view: any }> = [];
  readonly edits: Array<{ messageId: string; view: any }> = [];
  stopped = false;
  /** closed voice channels: channel id -> members allowed to see and join it */
  readonly privateChannels = new Map<string, Set<string>>();
  #handlers: { onCommand(i: unknown): Promise<void>; onReady(): Promise<void> } | undefined;
  #seq = 0;

  constructor(private readonly api: FakeDiscordApi, private readonly guildId: string) {}

  async start(handlers: { onCommand(i: unknown): Promise<void>; onReady(): Promise<void> }): Promise<void> {
    this.#handlers = handlers;
    this.status = "ready";
    await handlers.onReady();
  }

  voiceOf(userId: string) {
    if (this.status !== "ready") return undefined;
    return this.api.users.get(userId)?.voice ?? null;
  }

  channelIsPrivate(channelId: string) {
    if (this.status !== "ready") return undefined;
    return this.privateChannels.has(channelId);
  }

  async canAccessChannel(userId: string, channelId: string) {
    if (this.status !== "ready") return undefined;
    const allowed = this.privateChannels.get(channelId);
    return !allowed || allowed.has(userId);
  }

  async fetchMemberRoles(userId: string) {
    if (this.status !== "ready") return undefined;
    const u = this.api.users.get(userId);
    return u ? u.roles : null;
  }

  async send(channelId: string, view: unknown) {
    const ref = { channelId, messageId: `m${++this.#seq}` };
    this.sent.push({ ...ref, view });
    return ref;
  }

  async edit(ref: { channelId: string; messageId: string }, view: unknown) {
    this.edits.push({ messageId: ref.messageId, view });
  }

  async stop() {
    this.stopped = true;
    this.status = "stopped";
  }

  /** Simulates a member using a slash command; returns the private replies. */
  async invoke(name: string, userId: string, target?: { id: string; displayName: string }): Promise<RecordedReply[]> {
    const u = this.api.users.get(userId)!;
    const replies: RecordedReply[] = [];
    await this.#handlers!.onCommand({
      name,
      guildId: this.guildId,
      member: { id: u.id, username: u.username, displayName: u.globalName, avatarUrl: "https://cdn.discordapp.com/embed/avatars/0.png", roleIds: u.roles ?? [] },
      voice: u.voice,
      targetUser: target ?? null,
      reply: async (view: RecordedReply["view"]) => { replies.push({ view }); },
    });
    return replies;
  }
}
