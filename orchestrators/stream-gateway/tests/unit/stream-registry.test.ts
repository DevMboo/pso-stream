import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { StreamError, StreamRegistry, type StreamSettings } from "../../src/modules/sessions/domain/stream-registry";
import { canTransition, STREAM_STATES, type StreamState } from "../../src/modules/sessions/domain/stream-state";
import { StreamSession } from "../../src/modules/sessions/domain/stream-session";

const SETTINGS: StreamSettings = { maxViewers: 5, maxActiveSessions: 3, maxSessionsPerUser: 1, defaultProfile: "720p30", captureTimeoutSeconds: 120, reconnectTimeoutSeconds: 30, retentionSeconds: 600 };
const owner = (id: string) => ({ id, username: `u${id}`, displayName: `User ${id}`, avatarUrl: "https://cdn.discordapp.com/embed/avatars/0.png" });
const MEDIA = { width: 1280, height: 720, fps: 30, audio: false, surface: "monitor" as const };
const reg = (s: Partial<StreamSettings> = {}, now?: () => number) => new StreamRegistry({ ...SETTINGS, ...s }, now);
const create = (r: StreamRegistry, user = "1", voice = "900000000000000001") => r.create({ owner: owner(user), guildId: "g", voiceChannelId: voice, voiceChannelName: "Geral" });

test("state machine: exactly the documented transitions are allowed", () => {
  const allowed: Record<StreamState, StreamState[]> = {
    CREATED: ["WAITING_CAPTURE", "ENDING", "EXPIRED", "FAILED"],
    WAITING_CAPTURE: ["LIVE", "ENDING", "EXPIRED", "FAILED"],
    LIVE: ["RECONNECTING", "ENDING", "FAILED"],
    RECONNECTING: ["LIVE", "ENDING", "EXPIRED", "FAILED"],
    ENDING: ["ENDED"], ENDED: [], EXPIRED: [], FAILED: [],
  };
  for (const from of STREAM_STATES) for (const to of STREAM_STATES) assert.equal(canTransition(from, to), allowed[from].includes(to), `${from} -> ${to}`);
  const s = new StreamSession("id", "g", "v", "Geral", owner("1"), "720p30", "h", 0, 1000);
  assert.throws(() => s.transition("LIVE", 1), /invalid stream transition CREATED -> LIVE/);
});

test("full lifecycle CREATED -> WAITING_CAPTURE -> LIVE -> RECONNECTING -> LIVE -> ENDED, with events", () => {
  const r = reg();
  const seen: string[] = [];
  r.events.on("state", (_s, from, to) => seen.push(`${from}>${to}`));
  const { session, launchToken } = create(r);
  assert.equal(session.state, "CREATED");
  r.claim(session.id, "1", launchToken);
  r.markLive(session.id, MEDIA);
  assert.ok(session.startedAt);
  r.broadcasterLost(session.id);
  assert.equal(session.state, "RECONNECTING");
  r.markLive(session.id, MEDIA);
  assert.equal(r.end(session.id, "broadcaster", "1"), true);
  assert.deepEqual(seen, ["CREATED>WAITING_CAPTURE", "WAITING_CAPTURE>LIVE", "LIVE>RECONNECTING", "RECONNECTING>LIVE", "LIVE>ENDING", "ENDING>ENDED"]);
  assert.equal(session.endReason, "broadcaster");
  assert.equal(r.pendingTimers, 0);
  r.shutdown();
});

test("ending is idempotent and an ended session can never be reactivated", () => {
  const r = reg();
  let ended = 0;
  r.events.on("ended", () => ended++);
  const { session, launchToken } = create(r);
  r.claim(session.id, "1", launchToken);
  r.markLive(session.id, MEDIA);
  assert.equal(r.end(session.id, "broadcaster"), true);
  assert.equal(r.end(session.id, "admin"), false);
  assert.equal(r.expire(session.id, "reconnect-timeout"), false);
  assert.equal(r.fail(session.id), false);
  assert.equal(ended, 1);
  assert.throws(() => r.markLive(session.id, MEDIA), (e: unknown) => e instanceof StreamError && e.code === "ended");
  assert.throws(() => r.claim(session.id, "1", launchToken), (e: unknown) => e instanceof StreamError && e.code === "ended");
  r.broadcasterLost(session.id);
  assert.equal(session.state, "ENDED");
  r.shutdown();
});

test("limits: one active stream per user and a maximum of simultaneous streams", () => {
  const r = reg({ maxActiveSessions: 2 });
  create(r, "1");
  assert.throws(() => create(r, "1"), (e: unknown) => e instanceof StreamError && e.code === "user-limit");
  create(r, "2");
  assert.throws(() => create(r, "3"), (e: unknown) => e instanceof StreamError && e.code === "global-limit");
  const first = r.activeByOwner("1")!;
  r.end(first.id, "broadcaster");
  assert.doesNotThrow(() => create(r, "3"));
  r.shutdown();
});

test("private link: single use, owner only, limited validity", () => {
  let now = 1_000_000;
  const r = reg({ captureTimeoutSeconds: 60 }, () => now);
  const { session, launchToken } = create(r, "1");
  assert.throws(() => r.claim(session.id, "2", launchToken), (e: unknown) => e instanceof StreamError && e.code === "not-owner");
  assert.throws(() => r.claim(session.id, "1", "x".repeat(32)), (e: unknown) => e instanceof StreamError && e.code === "invalid-token");
  assert.throws(() => r.claim(session.id, "1", undefined), (e: unknown) => e instanceof StreamError && e.code === "invalid-token");
  r.claim(session.id, "1", launchToken);
  assert.equal(session.launchTokenUsed, true);
  // the owner can resume on ownership alone while the session is active; another user never can
  assert.doesNotThrow(() => r.claim(session.id, "1", undefined));
  assert.throws(() => r.claim(session.id, "2", launchToken), (e: unknown) => e instanceof StreamError && e.code === "not-owner");
  r.shutdown();

  const r2 = reg({ captureTimeoutSeconds: 60 }, () => now);
  const b = create(r2, "5");
  now += 61_000;
  assert.throws(() => r2.claim(b.session.id, "5", b.launchToken), (e: unknown) => e instanceof StreamError && e.code === "token-expired");
  r2.shutdown();
});

test("abandoned sessions expire: capture window and reconnection window", async () => {
  const r = reg({ captureTimeoutSeconds: 0.05, reconnectTimeoutSeconds: 0.05 });
  const a = create(r, "1");
  await sleep(120);
  assert.equal(a.session.state, "EXPIRED");
  assert.equal(a.session.endReason, "capture-timeout");

  const b = create(r, "2");
  r.claim(b.session.id, "2", b.launchToken);
  r.markLive(b.session.id, MEDIA);
  r.broadcasterLost(b.session.id);
  await sleep(120);
  assert.equal(b.session.state, "EXPIRED");
  assert.equal(b.session.endReason, "reconnect-timeout");
  assert.equal(r.pendingTimers, 0);
  r.shutdown();
});

test("viewer changes are reported once, ended sessions are forgotten after retention, shutdown ends everything", () => {
  let now = 0;
  const r = reg({ retentionSeconds: 10 }, () => now);
  const updates: string[] = [];
  r.events.on("updated", (_s, what) => updates.push(what));
  const { session, launchToken } = create(r, "1");
  r.claim(session.id, "1", launchToken);
  r.markLive(session.id, MEDIA);
  r.setViewers(session.id, [{ userId: "7", name: "A" }]);
  r.setViewers(session.id, [{ userId: "7", name: "A" }]);
  assert.deepEqual(updates, ["viewers"]);
  const other = create(r, "2");
  assert.equal(r.shutdown(), 2);
  assert.equal(session.endReason, "server-shutdown");
  assert.equal(other.session.state, "ENDED");
  assert.throws(() => create(r, "3"), (e: unknown) => e instanceof StreamError && e.code === "invalid-state");
  now += 11_000;
  assert.equal(r.sweep(), 2);
  assert.equal(r.all().length, 0);
});

test("a failing event listener cannot break the state machine", () => {
  const r = reg();
  r.events.on("state", () => { throw new Error("listener bug"); });
  const { session, launchToken } = create(r);
  assert.doesNotThrow(() => r.claim(session.id, "1", launchToken));
  assert.equal(session.state, "WAITING_CAPTURE");
  r.shutdown();
});

test("home-page preview: only while watchable, rate limited, removable, dropped when the stream ends", () => {
  let t = 1_000_000;
  const r = reg({}, () => t);
  const { session, launchToken } = r.create({ owner: owner("1"), guildId: "g", voiceChannelId: "900000000000000001", voiceChannelName: "Geral", privateChannel: true });
  assert.equal(session.privateChannel, true);
  r.claim(session.id, "1", launchToken);
  assert.equal(r.setThumbnail(session.id, "AAAA"), false, "not before the capture is live");
  r.markLive(session.id, MEDIA);
  assert.equal(r.setThumbnail(session.id, "AAAA"), true);
  assert.equal(r.summary(session).thumbnailAt, new Date(t).toISOString());
  t += 1000;
  assert.equal(r.setThumbnail(session.id, "BBBB"), false, "at most one every 5 s");
  t += 5000;
  assert.equal(r.setThumbnail(session.id, "BBBB"), true);
  assert.equal(session.thumbnail?.jpeg, "BBBB");
  assert.equal(r.setThumbnail(session.id, null), true);
  assert.equal(r.summary(session).thumbnailAt, null);
  r.setThumbnail(session.id, "CCCC");
  r.end(session.id, "broadcaster");
  assert.equal(session.thumbnail, null, "nothing is kept after the end");
  assert.equal(r.setThumbnail(session.id, "DDDD"), false);
});
