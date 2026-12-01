/**
 * End-to-end stack for PSO Stream, for TESTS ONLY:
 *  - the REAL orchestrator (orchestrators/stream-gateway/dist, PSO bootstrap: routes, custom guard, PSO Channels, lifecycle hooks);
 *  - the PRODUCTION FEI build (extracted from the Docker image, see package.json "fei:extract"), served same-origin with /api proxied
 *    to the orchestrator (HTTP and WebSocket), like the nginx container does;
 *  - Discord replaced by test doubles: a local OAuth2/REST server whose authorize page approves automatically for the user chosen by
 *    the test, and a recording bot driver (members, voice channels, messages). No real Discord account or token is involved.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "../../orchestrators/stream-gateway/dist");
const feiDist = resolve(here, "fei-dist");
const req = createRequire(join(dist, "main.js"));

export const GUILD = "200000000000000001";
const CLIENT_ID = "100000000000000001";
const CLIENT_SECRET = "e2e-client-secret-not-real";
export const V1 = { channelId: "900000000000000001", channelName: "Geral" };

const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));

class FakeDiscord {
  users = new Map();
  codes = new Map();
  tokens = new Map();
  add(u) { this.users.set(u.id, u); return u; }
  async start() {
    this.server = createServer((rq, rs) => {
      const chunks = [];
      rq.on("data", (c) => chunks.push(c));
      rq.on("end", () => {
        const url = new URL(rq.url, "http://x");
        const json = (s, b) => { rs.writeHead(s, { "content-type": "application/json" }); rs.end(JSON.stringify(b)); };
        const cookieUser = /e2e_user=(\d+)/.exec(rq.headers.cookie ?? "")?.[1];
        if (url.pathname.startsWith("/as/")) { // the test chooses who "is logged in at Discord" in this browser context
          rs.writeHead(200, { "set-cookie": `e2e_user=${url.pathname.slice(4)}; Path=/`, "content-type": "text/plain" });
          return rs.end("ok");
        }
        if (url.pathname === "/oauth2/authorize") { // auto-approve, as if the member clicked "Authorize"
          const code = randomBytes(12).toString("hex");
          this.codes.set(code, { userId: cookieUser, challenge: url.searchParams.get("code_challenge") });
          const to = new URL(url.searchParams.get("redirect_uri"));
          to.searchParams.set("code", code);
          to.searchParams.set("state", url.searchParams.get("state"));
          rs.writeHead(302, { location: to.toString() });
          return rs.end();
        }
        if (url.pathname === "/api/v10/oauth2/token" && rq.method === "POST") {
          const f = new URLSearchParams(Buffer.concat(chunks).toString());
          const c = this.codes.get(f.get("code"));
          this.codes.delete(f.get("code"));
          if (!c || createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return json(400, { error: "invalid_grant" });
          const t = randomBytes(12).toString("hex");
          this.tokens.set(t, c.userId);
          return json(200, { access_token: t, token_type: "Bearer", scope: "identify guilds.members.read" });
        }
        if (url.pathname === "/api/v10/oauth2/token/revoke") return json(200, {});
        const u = this.users.get(this.tokens.get((rq.headers.authorization ?? "").slice(7)));
        if (!u) return json(401, {});
        if (url.pathname === "/api/v10/users/@me") return json(200, { id: u.id, username: u.username, global_name: u.name, avatar: null });
        if (url.pathname === `/api/v10/users/@me/guilds/${GUILD}/member`) return u.roles ? json(200, { roles: u.roles, nick: null, avatar: null }) : json(404, {});
        json(404, {});
      });
    });
    this.port = await listen(this.server);
    this.origin = `http://127.0.0.1:${this.port}`;
  }
}

export class FakeBot {
  status = "stopped"; sent = []; edits = []; stopped = false; seq = 0;
  /** closed voice channels: channel id -> members allowed to see and join it */
  privateChannels = new Map();
  constructor(discord) { this.discord = discord; }
  async start(h) { this.h = h; this.status = "ready"; await h.onReady(); }
  voiceOf(id) { return this.status === "ready" ? (this.discord.users.get(id)?.voice ?? null) : undefined; }
  channelIsPrivate(ch) { return this.status === "ready" ? this.privateChannels.has(ch) : undefined; }
  async canAccessChannel(id, ch) { return this.status === "ready" ? (!this.privateChannels.has(ch) || this.privateChannels.get(ch).has(id)) : undefined; }
  async fetchMemberRoles(id) { return this.discord.users.get(id)?.roles ?? null; }
  async send(channelId, view) { const ref = { channelId, messageId: `m${++this.seq}` }; this.sent.push({ ...ref, view }); return ref; }
  async edit(ref, view) { this.edits.push({ messageId: ref.messageId, view }); }
  async stop() { this.stopped = true; this.status = "stopped"; }
  async invoke(name, userId) {
    const u = this.discord.users.get(userId);
    const replies = [];
    await this.h.onCommand({ name, guildId: GUILD, member: { id: u.id, username: u.username, displayName: u.name, avatarUrl: "", roleIds: u.roles ?? [] }, voice: u.voice, targetUser: null, reply: async (v) => { replies.push(v); } });
    return replies;
  }
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png" };

export async function startStack(env = {}) {
  if (!existsSync(join(feiDist, "index.html"))) throw new Error("production FEI build missing: run `npm run fei:extract` in tests/e2e");
  const discord = new FakeDiscord();
  await discord.start();
  const web = createServer();
  const webPort = await listen(web);
  const publicUrl = `http://localhost:${webPort}`;
  Object.assign(process.env, {
    APP_ENV: "test", APP_PUBLIC_URL: publicUrl, DISCORD_BOT_TOKEN: "e2e-bot-token-not-real", DISCORD_CLIENT_ID: CLIENT_ID, DISCORD_CLIENT_SECRET: CLIENT_SECRET,
    DISCORD_GUILD_ID: GUILD, DISCORD_ANNOUNCEMENT_CHANNEL_ID: "300000000000000001", SESSION_SECRET: randomBytes(32).toString("base64url"),
    DISCORD_API_BASE: `${discord.origin}/api/v10`, APP_DATA_DIR: mkdtempSync(join(tmpdir(), "pso-stream-e2e-")), PSO_CHANNELS_ALLOWED_ORIGINS: publicUrl,
    PSO_LOG_LEVEL: "warn", STREAM_RECONNECT_TIMEOUT_SECONDS: "20", ...env,
  });
  req("./.app/configs/app.config").resetAppConfigForTests();
  let bot;
  req("./modules/discord/services/discord.service").DiscordService.driverFactory = () => (bot = new FakeBot(discord));
  const http = req("@pso/http");
  const app = await http.bootstrap({ appDir: dist, port: 0, host: "127.0.0.1", workspaceFile: join(tmpdir(), "none.json") });
  const gwPort = app.server.address().port;

  web.on("request", (rq, rs) => {
    if (rq.url.startsWith("/api/")) {
      const p = request({ host: "127.0.0.1", port: gwPort, method: rq.method, path: rq.url.slice(4), headers: rq.headers }, (r) => { rs.writeHead(r.statusCode, r.headers); r.pipe(rs); });
      p.on("error", () => { rs.writeHead(502); rs.end(); });
      return rq.pipe(p);
    }
    const path = rq.url.split("?")[0];
    let file = normalize(join(feiDist, decodeURIComponent(path)));
    if (!file.startsWith(feiDist) || !existsSync(file) || statSync(file).isDirectory()) file = join(feiDist, "index.html");
    rs.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
    createReadStream(file).pipe(rs);
  });
  web.on("upgrade", (rq, socket, head) => { // WebSocket: /api/channels -> /channels, raw byte pipe like a reverse proxy
    if (!rq.url.startsWith("/api/")) return socket.destroy();
    const up = connect(gwPort, "127.0.0.1", () => {
      const lines = [`${rq.method} ${rq.url.slice(4)} HTTP/1.1`, ...Object.entries(rq.headers).map(([k, v]) => `${k}: ${v}`), "", ""];
      up.write(lines.join("\r\n"));
      if (head?.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });

  return {
    publicUrl, discord, get bot() { return bot; }, app,
    user: (n, voice = V1, roles = []) => discord.add({ id: `10000000000000000${n}`, username: `user${n}`, name: `Membro ${n}`, roles, voice }),
    async stop() { await app.close().catch(() => undefined); web.closeAllConnections?.(); web.close(); discord.server.close(); },
  };
}
