import { deriveKey, hmacBase64url, randomId, safeEqual } from "./crypto";

/**
 * Short-lived credential for the PSO Channels WebSocket. Browsers cannot send the HttpOnly session cookie in a way PSO Channels uses
 * (the protocol authenticates with a bearer in its `auth` frame, never with cookies), so a signed session ticket is issued by
 * POST /auth/channel-token (cookie + CSRF protected) and kept in memory by the page. It is JWT-shaped (HS256) so the official client
 * renews it shortly before `exp`. Verification also requires the web session it names to still exist: signing out revokes it.
 */
export const CHANNEL_TOKEN_AUDIENCE = "pso-stream-channels";
export const CHANNEL_TOKEN_TTL_SECONDS = 600;

export interface ChannelTokenClaims {
  sub: string;
  /** session key (hash of the cookie value) the token belongs to */
  sid: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
}

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
const keyCache = new Map<string, Buffer>();
const keyOf = (secret: string): Buffer => {
  let k = keyCache.get(secret);
  if (!k) { k = deriveKey(secret, "channel-token"); keyCache.set(secret, k); }
  return k;
};

export function signChannelToken(secret: string, userId: string, sessionKey: string, nowMs = Date.now(), ttlSeconds = CHANNEL_TOKEN_TTL_SECONDS): { token: string; expiresAt: number } {
  const iat = Math.floor(nowMs / 1000);
  const claims: ChannelTokenClaims = { sub: userId, sid: sessionKey, aud: CHANNEL_TOKEN_AUDIENCE, iat, exp: iat + ttlSeconds, jti: randomId(12) };
  const body = `${HEADER}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
  return { token: `${body}.${hmacBase64url(keyOf(secret), body)}`, expiresAt: claims.exp * 1000 };
}

export type ChannelTokenResult = { ok: true; claims: ChannelTokenClaims } | { ok: false; reason: "malformed" | "bad_signature" | "expired" | "bad_audience" };

export function verifyChannelToken(secret: string, token: string, nowMs = Date.now()): ChannelTokenResult {
  if (typeof token !== "string" || token.length > 2048) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== HEADER) return { ok: false, reason: "malformed" };
  const body = `${parts[0]}.${parts[1]}`;
  if (!safeEqual(hmacBase64url(keyOf(secret), body), parts[2]!)) return { ok: false, reason: "bad_signature" };
  let c: Partial<ChannelTokenClaims>;
  try {
    c = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Partial<ChannelTokenClaims>;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof c.sub !== "string" || typeof c.sid !== "string" || typeof c.exp !== "number" || typeof c.iat !== "number" || typeof c.jti !== "string") return { ok: false, reason: "malformed" };
  if (c.aud !== CHANNEL_TOKEN_AUDIENCE) return { ok: false, reason: "bad_audience" };
  if (c.exp * 1000 <= nowMs) return { ok: false, reason: "expired" };
  return { ok: true, claims: c as ChannelTokenClaims };
}
