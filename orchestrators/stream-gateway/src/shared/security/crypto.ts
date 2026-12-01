import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/** An unpredictable identifier (base64url, `bytes` random bytes: 18 bytes = 144 bits). */
export const randomId = (bytes = 18): string => randomBytes(bytes).toString("base64url");

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("base64url");

/** Constant-time comparison of two strings (false when lengths differ, without leaking where they differ). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) {
    timingSafeEqual(x, x);
    return false;
  }
  return timingSafeEqual(x, y);
}

/** Derives an independent key for one purpose from the session secret, so one secret never signs two kinds of things. */
export const deriveKey = (secret: string, purpose: string): Buffer => Buffer.from(hkdfSync("sha256", secret, "pso-stream", purpose, 32));

export const hmacBase64url = (key: Buffer | string, data: string, algorithm: "sha256" | "sha1" = "sha256"): string =>
  createHmac(algorithm, key).update(data).digest("base64url");

/** PKCE (RFC 7636) S256 challenge of a verifier. */
export const pkceChallenge = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

/** Opaque identifiers produced by randomId (used to reject malformed input early). */
export const OPAQUE_ID = /^[A-Za-z0-9_-]{16,64}$/;
