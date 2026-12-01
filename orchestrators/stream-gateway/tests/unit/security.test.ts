import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { signChannelToken, verifyChannelToken } from "../../src/shared/security/channel-token";
import { parseCookies, serializeCookie } from "../../src/shared/security/cookies";
import { SessionStore } from "../../src/shared/security/session-store";
import { safeReturnTo } from "../../src/modules/auth/services/auth.service";
import { iceConfigFor } from "../../src/modules/signaling/services/ice-config";

const SECRET = "unit-secret-0123456789-abcdefghijklmnop";

test("channel token: signed, bound to user and session, expires, tampering is detected", () => {
  const now = Date.now();
  const { token, expiresAt } = signChannelToken(SECRET, "111111111111111111", "sessionkey", now, 600);
  assert.equal(expiresAt, (Math.floor(now / 1000) + 600) * 1000);
  const ok = verifyChannelToken(SECRET, token, now);
  assert.ok(ok.ok && ok.claims.sub === "111111111111111111" && ok.claims.sid === "sessionkey");
  assert.deepEqual(verifyChannelToken("another-secret-0123456789-abcdefghijk", token, now), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifyChannelToken(SECRET, token, now + 601_000), { ok: false, reason: "expired" });
  const [h, p, s] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), sub: "222222222222222222" })).toString("base64url");
  assert.deepEqual(verifyChannelToken(SECRET, `${h}.${forged}.${s}`, now), { ok: false, reason: "bad_signature" });
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  assert.deepEqual(verifyChannelToken(SECRET, `${none}.${p}.`, now), { ok: false, reason: "malformed" });
  assert.deepEqual(verifyChannelToken(SECRET, "garbage", now), { ok: false, reason: "malformed" });
});

test("session store: opaque cookie, hashed key, expiry, per-user cap, revocation", () => {
  let now = 0;
  const store = new SessionStore(() => now);
  const profile = { id: "111111111111111111", username: "a", displayName: "A", avatarUrl: "" };
  const grants = { member: true, scopes: ["stream:watch"], roles: [] };
  const { cookieValue, session } = store.create(profile, grants, 60);
  assert.notEqual(session.key, cookieValue, "the store never keeps the raw cookie value");
  assert.equal(store.fromCookie(cookieValue)?.userId, profile.id);
  assert.equal(store.fromCookie(cookieValue + "x"), undefined);
  now = 61_000;
  assert.equal(store.fromCookie(cookieValue), undefined, "expired");
  for (let i = 0; i < 7; i++) store.create(profile, grants, 60);
  assert.ok(store.size <= 5);
  assert.equal(store.destroyUser(profile.id), 5);
  assert.equal(store.size, 0);
  store.stop();
});

test("cookies: HttpOnly and SameSite by default, Secure when asked, malformed input ignored", () => {
  assert.equal(serializeCookie("a", "b c", { secure: true, maxAgeSeconds: 10 }), "a=b%20c; Path=/; SameSite=Lax; HttpOnly; Secure; Max-Age=10");
  const m = parseCookies({ headers: { cookie: "x=1; y=%E0%A4%A; x=2; =z; pso_stream_sid=abc" } });
  assert.equal(m.get("x"), "1");
  assert.equal(m.has("y"), false);
  assert.equal(m.get("pso_stream_sid"), "abc");
});

test("return paths after sign-in never leave the application", () => {
  assert.equal(safeReturnTo("/watch/abc?x=1"), "/watch/abc?x=1");
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil", "javascript:alert(1)", "/api/auth/logout", "", 42, "/login"]) assert.equal(safeReturnTo(bad), "/", String(bad));
});

test("TURN credentials follow coturn's REST format, are per user and expire", () => {
  const w = { stunUrls: ["stun:stun.example.com:3478"], turnUrls: ["turn:turn.example.com:3478"], turnSharedSecret: "s".repeat(40), turnTtlSeconds: 3600, iceTransportPolicy: "relay" as const };
  const now = 1_700_000_000_000;
  const c = iceConfigFor("111111111111111111", w, now);
  assert.equal(c.iceTransportPolicy, "relay");
  const turn = c.iceServers.find((s) => s.urls[0]!.startsWith("turn:"))!;
  assert.equal(turn.username, `${now / 1000 + 3600}:111111111111111111`);
  assert.equal(turn.credential, createHmac("sha1", w.turnSharedSecret).update(turn.username!).digest("base64"));
  assert.equal(c.turnExpiresAt, (now / 1000 + 3600) * 1000);
  assert.equal(JSON.stringify(c).includes(w.turnSharedSecret), false, "the shared secret never leaves the server");
  assert.deepEqual(iceConfigFor("1", { ...w, turnUrls: [], turnSharedSecret: undefined, iceTransportPolicy: "all" }).iceServers, [{ urls: ["stun:stun.example.com:3478"] }]);
});
