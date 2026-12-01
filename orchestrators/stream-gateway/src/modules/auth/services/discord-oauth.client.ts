import { Injectable } from "@pso/http";
import { appConfig } from "../../../.app/configs/app.config";

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

export interface DiscordGuildMember {
  roles: string[];
  nick?: string | null;
  avatar?: string | null;
}

export class DiscordOAuthError extends Error {
  constructor(readonly kind: "exchange" | "network" | "profile", message: string) {
    super(message);
    this.name = "DiscordOAuthError";
  }
}

/** Scopes requested from the member: their identity, and their membership of the authorized guild (official endpoint). Nothing else. */
export const OAUTH_SCOPES = ["identify", "guilds.members.read"] as const;

const TIMEOUT_MS = 8000;

/**
 * Discord OAuth2 (Authorization Code, confidential client, with PKCE S256). The Discord access token is used for two reads and revoked
 * right away; it is never stored, logged or sent to the browser.
 */
@Injectable()
export class DiscordOAuthClient {
  authorizeUrl(state: string, codeChallenge: string): string {
    const cfg = appConfig();
    const base = cfg.discord.apiBase.replace(/\/api(\/v\d+)?$/, "");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: cfg.discord.clientId,
      scope: OAUTH_SCOPES.join(" "),
      state,
      redirect_uri: cfg.discord.redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      prompt: "none",
    });
    return `${base}/oauth2/authorize?${q.toString()}`;
  }

  async exchange(code: string, codeVerifier: string): Promise<string> {
    const cfg = appConfig();
    const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: cfg.discord.redirectUri, code_verifier: codeVerifier });
    const r = await this.#fetch(`${cfg.discord.apiBase}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${cfg.discord.clientId}:${cfg.discord.clientSecret}`).toString("base64")}` },
      body,
    });
    if (!r.ok) throw new DiscordOAuthError("exchange", `token exchange refused (HTTP ${r.status})`);
    const json = (await r.json()) as { access_token?: unknown; token_type?: unknown; scope?: unknown };
    if (typeof json.access_token !== "string" || json.access_token.length > 512) throw new DiscordOAuthError("exchange", "token response without access_token");
    const granted = typeof json.scope === "string" ? json.scope.split(" ") : [];
    for (const s of OAUTH_SCOPES) if (!granted.includes(s)) throw new DiscordOAuthError("exchange", `scope ${s} was not granted`);
    return json.access_token;
  }

  async currentUser(accessToken: string): Promise<DiscordUser> {
    const r = await this.#fetch(`${appConfig().discord.apiBase}/users/@me`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!r.ok) throw new DiscordOAuthError("profile", `users/@me failed (HTTP ${r.status})`);
    const u = (await r.json()) as Partial<DiscordUser>;
    if (typeof u.id !== "string" || !/^\d{17,20}$/.test(u.id) || typeof u.username !== "string") throw new DiscordOAuthError("profile", "unexpected users/@me answer");
    return { id: u.id, username: u.username.slice(0, 64), global_name: typeof u.global_name === "string" ? u.global_name.slice(0, 64) : null, avatar: typeof u.avatar === "string" ? u.avatar : null };
  }

  /** The member object in the authorized guild, or null when the user is not a member. */
  async guildMember(accessToken: string): Promise<DiscordGuildMember | null> {
    const cfg = appConfig();
    const r = await this.#fetch(`${cfg.discord.apiBase}/users/@me/guilds/${cfg.discord.guildId}/member`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (r.status === 404 || r.status === 403) return null;
    if (!r.ok) throw new DiscordOAuthError("profile", `guild member lookup failed (HTTP ${r.status})`);
    const m = (await r.json()) as Partial<DiscordGuildMember>;
    const roles = Array.isArray(m.roles) ? m.roles.filter((x): x is string => typeof x === "string" && /^\d{17,20}$/.test(x)).slice(0, 250) : [];
    return { roles, nick: typeof m.nick === "string" ? m.nick.slice(0, 64) : null, avatar: typeof m.avatar === "string" ? m.avatar : null };
  }

  /** Best effort: the token is not needed any more. */
  async revoke(accessToken: string): Promise<void> {
    const cfg = appConfig();
    try {
      await this.#fetch(`${cfg.discord.apiBase}/oauth2/token/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${cfg.discord.clientId}:${cfg.discord.clientSecret}`).toString("base64")}` },
        body: new URLSearchParams({ token: accessToken, token_type_hint: "access_token" }),
      });
    } catch {
      /* ignored */
    }
  }

  async #fetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new DiscordOAuthError("network", `Discord is unreachable: ${(e as Error).name}`);
    }
  }
}

const HASH = /^(a_)?[0-9a-f]{32}$/;

export function avatarUrlOf(user: DiscordUser, member: DiscordGuildMember | null, guildId: string): string {
  if (member?.avatar && HASH.test(member.avatar)) return `https://cdn.discordapp.com/guilds/${guildId}/users/${user.id}/avatars/${member.avatar}.png?size=128`;
  if (user.avatar && HASH.test(user.avatar)) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`;
  const index = Number((BigInt(user.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}
