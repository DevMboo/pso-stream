import { Injectable, log } from "@pso/http";
import { appConfig } from "../../../.app/configs/app.config";
import { signChannelToken } from "../../../shared/security/channel-token";
import { pkceChallenge, randomId, sha256 } from "../../../shared/security/crypto";
import { computeGrants, type Grants } from "../../../shared/security/grants";
import { sessionStore, type UserSession } from "../../../shared/security/session-store";
import { DiscordService } from "../../discord/services/discord.service";
import { avatarUrlOf, DiscordOAuthClient, DiscordOAuthError } from "./discord-oauth.client";

interface PendingLogin {
  verifier: string;
  returnTo: string;
  expiresAt: number;
}

const LOGIN_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 1000;

export type LoginFailure = "denied" | "invalid-state" | "not-member" | "forbidden" | "discord-unavailable";

/** A return path after sign-in must stay inside the application: a relative path, never another origin. */
export function safeReturnTo(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\u0000-\u001f\u007f]/.test(raw)) return "/";
  if (raw.startsWith("/api/") || raw === "/login") return "/";
  try {
    const u = new URL(raw, "http://local.invalid");
    if (u.origin !== "http://local.invalid") return "/";
    return u.pathname + u.search;
  } catch {
    return "/";
  }
}

/**
 * Sign-in with Discord and the web session. The browser only ever receives an opaque HttpOnly cookie; the Discord token is discarded.
 * Membership of the authorized guild is verified with Discord's official endpoint at sign-in, and re-verified through the bot whenever
 * a real-time credential is issued (so a member who leaves the server loses access within SESSION_MEMBERSHIP_RECHECK_SECONDS).
 */
@Injectable()
export class AuthService {
  readonly #pending = new Map<string, PendingLogin>();

  constructor(private readonly oauth: DiscordOAuthClient, private readonly discord: DiscordService) {}

  /** Starts a sign-in: returns the Discord authorize URL and the browser-binding value to store in a short-lived cookie. */
  beginLogin(returnTo: unknown): { url: string; state: string } {
    this.#sweep();
    if (this.#pending.size >= MAX_PENDING) {
      const first = this.#pending.keys().next().value;
      if (first) this.#pending.delete(first);
    }
    const state = randomId(24);
    const verifier = randomId(48);
    this.#pending.set(sha256(state), { verifier, returnTo: safeReturnTo(returnTo), expiresAt: Date.now() + LOGIN_TTL_MS });
    return { url: this.oauth.authorizeUrl(state, pkceChallenge(verifier)), state };
  }

  /**
   * Completes a sign-in. `state` must be the value Discord sent back AND the value of this browser's login cookie (login CSRF), and is
   * single use.
   */
  async completeLogin(q: { code?: unknown; state?: unknown; error?: unknown }, cookieState: string | undefined): Promise<{ ok: true; cookieValue: string; session: UserSession; returnTo: string } | { ok: false; reason: LoginFailure; returnTo: string }> {
    const state = typeof q.state === "string" && q.state.length <= 128 ? q.state : "";
    const pending = state ? this.#pending.get(sha256(state)) : undefined;
    if (state) this.#pending.delete(sha256(state));
    const returnTo = pending?.returnTo ?? "/";
    if (typeof q.error === "string") {
      log("info", "sign-in cancelled at Discord", { error: q.error.slice(0, 40) });
      return { ok: false, reason: "denied", returnTo };
    }
    if (!pending || !cookieState || cookieState !== state || pending.expiresAt < Date.now() || typeof q.code !== "string" || q.code.length > 256) {
      log("warn", "authentication refused", { reason: "invalid_state" });
      return { ok: false, reason: "invalid-state", returnTo: "/" };
    }

    const cfg = appConfig();
    let token: string | undefined;
    try {
      token = await this.oauth.exchange(q.code, pending.verifier);
      const user = await this.oauth.currentUser(token);
      const member = await this.oauth.guildMember(token);
      const grants = computeGrants(member ? member.roles : null, cfg.discord);
      if (!grants.member) {
        log("warn", "authentication refused", { reason: "not_a_guild_member", user: user.id });
        return { ok: false, reason: "not-member", returnTo };
      }
      if (grants.scopes.length === 0) {
        log("warn", "authentication refused", { reason: "no_authorized_role", user: user.id });
        return { ok: false, reason: "forbidden", returnTo };
      }
      const profile = {
        id: user.id,
        username: user.username,
        displayName: member?.nick ?? user.global_name ?? user.username,
        avatarUrl: avatarUrlOf(user, member, cfg.discord.guildId),
      };
      const { cookieValue, session } = sessionStore.create(profile, grants, cfg.session.ttlSeconds);
      log("info", "authentication succeeded", { user: user.id, scopes: grants.scopes, roles: grants.roles });
      return { ok: true, cookieValue, session, returnTo };
    } catch (e) {
      const kind = e instanceof DiscordOAuthError ? e.kind : "unexpected";
      log("warn", "authentication failed", { reason: kind, error: (e as Error).message });
      return { ok: false, reason: kind === "exchange" ? "invalid-state" : "discord-unavailable", returnTo };
    } finally {
      if (token) void this.oauth.revoke(token);
    }
  }

  /**
   * Re-checks the guild membership and roles through the bot when the last check is older than the recheck interval. When the bot
   * cannot answer (not connected), the grants verified at sign-in keep applying until the session expires.
   */
  async revalidate(session: UserSession): Promise<Grants> {
    const cfg = appConfig();
    if (Date.now() - session.grantsCheckedAt < cfg.session.membershipRecheckSeconds * 1000) return session.grants;
    const roles = await this.discord.memberRoles(session.userId);
    if (roles === undefined) return session.grants;
    const grants = computeGrants(roles, cfg.discord);
    sessionStore.updateGrants(session.key, grants);
    if (!grants.member || grants.scopes.length === 0) log("warn", "access revoked: member left the guild or lost the authorized role", { user: session.userId });
    return grants;
  }

  issueChannelToken(session: UserSession): { token: string; expiresAt: number } {
    return signChannelToken(appConfig().session.secret, session.userId, session.key);
  }

  logout(session: UserSession): void {
    sessionStore.destroy(session.key);
    log("info", "signed out", { user: session.userId });
  }

  #sweep(): void {
    const now = Date.now();
    for (const [k, p] of this.#pending) if (p.expiresAt < now) this.#pending.delete(k);
  }
}
