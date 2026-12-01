import { test } from "node:test";
import assert from "node:assert/strict";
import { AppConfigError, loadAppConfig } from "../../src/.app/configs/app.config";
import { testEnv } from "../support/env";

const problemsOf = (env: Record<string, string | undefined>): readonly string[] => {
  try {
    loadAppConfig(env);
    return [];
  } catch (e) {
    assert.ok(e instanceof AppConfigError);
    return e.problems;
  }
};

test("a complete configuration loads with the documented defaults", () => {
  const c = loadAppConfig(testEnv());
  assert.equal(c.publicUrl, "http://localhost:4200");
  assert.equal(c.discord.redirectUri, "http://localhost:4200/api/auth/callback");
  assert.equal(c.stream.maxViewers, 5);
  assert.equal(c.stream.maxActiveSessions, 3);
  assert.equal(c.stream.maxSessionsPerUser, 1);
  assert.equal(c.stream.defaultProfile, "720p30");
  assert.equal(c.stream.captureTimeoutSeconds, 120);
  assert.equal(c.stream.reconnectTimeoutSeconds, 30);
  assert.equal(c.stream.requireSameVoiceChannel, true);
  assert.equal(c.webrtc.iceTransportPolicy, "all");
  assert.equal(c.session.secureCookies, false);
  assert.equal(c.session.cookieName, "pso_stream_sid");
});

test("every missing credential is reported together with how to obtain it", () => {
  const p = problemsOf({ APP_ENV: "test" });
  for (const name of ["APP_PUBLIC_URL", "DISCORD_BOT_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_GUILD_ID", "DISCORD_ANNOUNCEMENT_CHANNEL_ID", "SESSION_SECRET"]) {
    assert.ok(p.some((x) => x.startsWith(name)), `${name} reported`);
  }
  assert.ok(p.find((x) => x.startsWith("DISCORD_BOT_TOKEN"))!.includes("Developer Portal"));
});

test("limits are configurable without code changes and validated", () => {
  const c = loadAppConfig(testEnv({ STREAM_MAX_VIEWERS: "8", STREAM_MAX_ACTIVE_SESSIONS: "2", STREAM_CAPTURE_TIMEOUT_SECONDS: "60", STREAM_RECONNECT_TIMEOUT_SECONDS: "45", STREAM_REQUIRE_SAME_VOICE_CHANNEL: "false", STREAM_DEFAULT_PROFILE: "1080p30" }));
  assert.equal(c.stream.maxViewers, 8);
  assert.equal(c.stream.maxActiveSessions, 2);
  assert.equal(c.stream.captureTimeoutSeconds, 60);
  assert.equal(c.stream.reconnectTimeoutSeconds, 45);
  assert.equal(c.stream.requireSameVoiceChannel, false);
  assert.equal(c.stream.defaultProfile, "1080p30");
  assert.ok(problemsOf(testEnv({ STREAM_MAX_VIEWERS: "0" })).some((x) => x.includes("STREAM_MAX_VIEWERS")));
  assert.ok(problemsOf(testEnv({ STREAM_MAX_VIEWERS: "5x" })).some((x) => x.includes("STREAM_MAX_VIEWERS")));
  assert.ok(problemsOf(testEnv({ STREAM_DEFAULT_PROFILE: "4k" })).some((x) => x.includes("STREAM_DEFAULT_PROFILE")));
  assert.ok(problemsOf(testEnv({ STREAM_REQUIRE_SAME_VOICE_CHANNEL: "yes" })).some((x) => x.includes("STREAM_REQUIRE_SAME_VOICE_CHANNEL")));
});

test("weak secrets, malformed IDs and foreign redirect URIs are refused", () => {
  assert.ok(problemsOf(testEnv({ SESSION_SECRET: "short" })).some((x) => x.includes("SESSION_SECRET")));
  assert.ok(problemsOf(testEnv({ DISCORD_GUILD_ID: "abc" })).some((x) => x.includes("DISCORD_GUILD_ID")));
  assert.ok(problemsOf(testEnv({ DISCORD_ALLOWED_ROLE_IDS: "1,2" })).some((x) => x.includes("DISCORD_ALLOWED_ROLE_IDS")));
  assert.ok(problemsOf(testEnv({ DISCORD_REDIRECT_URI: "https://evil.example/api/auth/callback" })).some((x) => x.includes("same origin")));
});

test("production requires HTTPS, a real bot and no Discord API override, and uses __Host- secure cookies", () => {
  const p = problemsOf(testEnv({ APP_ENV: "production", DISCORD_BOT_MODE: "disabled", DISCORD_API_BASE: "http://127.0.0.1:1/api/v10" }));
  assert.ok(p.some((x) => x.includes("https://")));
  assert.ok(p.some((x) => x.includes("DISCORD_BOT_MODE")));
  assert.ok(p.some((x) => x.includes("DISCORD_API_BASE")));
  const c = loadAppConfig(testEnv({ APP_ENV: "production", APP_PUBLIC_URL: "https://stream.example.com" }));
  assert.equal(c.session.secureCookies, true);
  assert.equal(c.session.cookieName, "__Host-pso_stream_sid");
});

test("TURN needs its shared secret, relay-only needs TURN, and ICE URLs are checked", () => {
  assert.ok(problemsOf(testEnv({ WEBRTC_TURN_URLS: "turn:turn.example.com:3478" })).some((x) => x.includes("WEBRTC_TURN_SHARED_SECRET")));
  assert.ok(problemsOf(testEnv({ WEBRTC_ICE_TRANSPORT_POLICY: "relay" })).some((x) => x.includes("relay")));
  assert.ok(problemsOf(testEnv({ WEBRTC_STUN_URLS: "http://stun.example.com" })).length > 0);
  const c = loadAppConfig(testEnv({ WEBRTC_STUN_URLS: "stun:stun.l.google.com:19302", WEBRTC_TURN_URLS: "turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349", WEBRTC_TURN_SHARED_SECRET: "x".repeat(40), WEBRTC_ICE_TRANSPORT_POLICY: "relay" }));
  assert.equal(c.webrtc.turnUrls.length, 2);
  assert.equal(c.webrtc.iceTransportPolicy, "relay");
});
