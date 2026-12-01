import type { IncomingMessage } from "node:http";
import { Principal } from "@pso/security";
import { appConfig } from "../../.app/configs/app.config";
import { parseCookies } from "./cookies";
import { verifyChannelToken } from "./channel-token";
import { safeEqual } from "./crypto";
import { sessionStore, type UserSession } from "./session-store";

export const PRINCIPAL_ISSUER = "pso-stream";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export type AuthOutcome = { allow: true; principal: Principal; session: UserSession } | { allow: false; status: 401 | 403; reason: string };

export function principalOf(session: UserSession, expiresAtMs: number): Principal {
  return new Principal({
    subject: session.userId,
    issuer: PRINCIPAL_ISSUER,
    audiences: [PRINCIPAL_ISSUER],
    scopes: [...session.grants.scopes],
    roles: [...session.grants.roles],
    permissions: [],
    expiresAt: new Date(Math.min(expiresAtMs, session.expiresAt)),
  });
}

/** The web session of an HTTP request (cookie), without any CSRF decision. */
export function sessionOfRequest(req: Pick<IncomingMessage, "headers">): UserSession | undefined {
  return sessionStore.fromCookie(parseCookies(req).get(appConfig().session.cookieName));
}

/**
 * Authentication of one request, shared by the HTTP routes and the Channels WebSocket:
 *   - `Authorization: Bearer <channel token>`: the short-lived signed ticket (the WebSocket `auth` frame arrives here as that header);
 *   - otherwise the HttpOnly session cookie. Unsafe methods additionally need the session's anti-CSRF token in `X-CSRF-Token` and,
 *     when the browser sends one, an `Origin` equal to the application's public origin.
 * The identity always comes from the server-side session; nothing in a request body or URL can choose it.
 */
export function authenticateRequest(req: Pick<IncomingMessage, "headers"> & { method?: string }): AuthOutcome {
  const cfg = appConfig();
  const authorization = req.headers?.authorization;
  if (typeof authorization === "string" && authorization.length > 0) {
    const m = /^Bearer ([A-Za-z0-9._-]{20,2048})$/.exec(authorization);
    if (!m) return { allow: false, status: 401, reason: "malformed_authorization" };
    const v = verifyChannelToken(cfg.session.secret, m[1]!);
    if (!v.ok) return { allow: false, status: 401, reason: v.reason };
    const session = sessionStore.byKey(v.claims.sid);
    if (!session || session.userId !== v.claims.sub) return { allow: false, status: 401, reason: "session_ended" };
    if (!session.grants.member) return { allow: false, status: 403, reason: "not_a_member" };
    return { allow: true, principal: principalOf(session, v.claims.exp * 1000), session };
  }

  const session = sessionOfRequest(req);
  if (!session) return { allow: false, status: 401, reason: "no_session" };
  const method = (req.method ?? "GET").toUpperCase();
  if (!SAFE_METHODS.has(method)) {
    const origin = req.headers?.origin;
    if (typeof origin === "string" && origin !== cfg.publicOrigin) return { allow: false, status: 403, reason: "origin_mismatch" };
    const csrf = req.headers?.["x-csrf-token"];
    if (typeof csrf !== "string" || !safeEqual(csrf, session.csrfToken)) return { allow: false, status: 403, reason: "csrf" };
  }
  if (!session.grants.member) return { allow: false, status: 403, reason: "not_a_member" };
  return { allow: true, principal: principalOf(session, session.expiresAt), session };
}
