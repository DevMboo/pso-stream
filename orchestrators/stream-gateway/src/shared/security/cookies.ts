import type { IncomingMessage } from "node:http";

/** Parses the Cookie header (bounded: at most 50 cookies, names and values of reasonable size). */
export function parseCookies(req: Pick<IncomingMessage, "headers">): Map<string, string> {
  const out = new Map<string, string>();
  const header = req.headers?.cookie;
  if (typeof header !== "string" || header.length > 8192) return out;
  for (const part of header.split(";").slice(0, 50)) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (!name || name.length > 128 || value.length > 4096 || out.has(name)) continue;
    try {
      out.set(name, decodeURIComponent(value));
    } catch {
      /* malformed: ignored */
    }
  }
  return out;
}

export interface CookieOptions {
  maxAgeSeconds?: number;
  secure: boolean;
  httpOnly?: boolean;
  sameSite?: "Lax" | "Strict";
  path?: string;
}

/** Serializes one Set-Cookie value. HttpOnly by default, SameSite=Lax by default (the OAuth callback is a top-level navigation). */
export function serializeCookie(name: string, value: string, o: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${o.path ?? "/"}`, `SameSite=${o.sameSite ?? "Lax"}`];
  if (o.httpOnly !== false) parts.push("HttpOnly");
  if (o.secure) parts.push("Secure");
  if (o.maxAgeSeconds !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(o.maxAgeSeconds))}`);
  return parts.join("; ");
}

export const clearCookie = (name: string, secure: boolean, path = "/"): string => serializeCookie(name, "", { secure, maxAgeSeconds: 0, path });
