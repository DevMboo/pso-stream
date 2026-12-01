/**
 * Integration tests against the REAL orchestrator: the compiled application (dist/) is started in-process with the PSO runtime
 * (bootstrap: real routes, real custom guard, real PSO Channels WebSocket server, real lifecycle hooks). Discord is replaced by test
 * doubles (tests/support/fake-discord.ts): a local OAuth2/REST server and a recording bot driver. These tests prove signaling,
 * authorization and lifecycle; they do NOT transport audio or video (see the FEI end-to-end test for real WebRTC media).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeBotDriver, FakeDiscordApi, type FakeUser } from "../support/fake-discord";
import { WsClient } from "../support/ws-client";
import { testEnv } from "../support/env";

const dist = resolve(__dirname, "../../dist");
const req = createRequire(join(dist, "main.js"));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const http: any = req("@pso/http");

const GUILD = "200000000000000001";
const CLIENT_ID = "100000000000000001";
const CLIENT_SECRET = "test-client-secret-not-real";
const R_MEMBER = "600000000000000001";
const R_ADMIN = "500000000000000001";
const V1 = { channelId: "900000000000000001", channelName: "Geral" };
const V2 = { channelId: "900000000000000002", channelName: "Jogos" };
const ORIGIN = "http://localhost:4200";
const SDP_MARKER = "v=0 fake-sdp-marker-for-log-leak-check";

const api = new FakeDiscordApi(GUILD, CLIENT_ID, CLIENT_SECRET);
const user = (n: number, roles: string[] | null, voice: FakeUser["voice"]): FakeUser => api.add({ id: `10000000000000000${n}`, username: `user${n}`, globalName: `Membro ${n}`, roles, voice });
const A = user(1, [R_MEMBER], V1); // broadcaster
const B = user(2, [R_MEMBER], V1); // viewer
const C = user(3, [R_MEMBER], V1); // viewer
const D = user(4, null, V1); // not a guild member
const E = user(5, ["123456789012345678"], V1); // member without an authorized role
const F = user(6, [R_MEMBER], V2); // member in another voice channel
const G = user(7, [R_MEMBER, R_ADMIN], null); // administrator, not in voice

let driver: FakeBotDriver;
let app: { server: import("node:http").Server; close(): Promise<void> };
let base = "";
let wsUrl = "";
const logs: string[] = [];
const secrets: string[] = [CLIENT_SECRET, "test-bot-token-not-real", testEnv()["SESSION_SECRET"]!];
const sockets: WsClient[] = [];

interface Session { user: FakeUser; cookie: string; csrf: string; get(p: string): Promise<Response>; post(p: string, body?: unknown, h?: Record<string, string>): Promise<Response>; del(p: string): Promise<Response>; token(): Promise<string> }

const cookieOf = (r: Response, name: string): string | undefined => {
  for (const c of r.headers.getSetCookie()) if (c.startsWith(`${name}=`)) return c.split(";")[0];
  return undefined;
};

async function signIn(u: FakeUser, returnTo = "/"): Promise<{ location: string; session?: Session }> {
  const start = await fetch(`${base}/auth/login?returnTo=${encodeURIComponent(returnTo)}`, { redirect: "manual" });
  assert.equal(start.status, 302);
  const oauthCookie = cookieOf(start, "pso_stream_oauth")!;
  const authorize = new URL(start.headers.get("location")!);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.get("scope"), "identify guilds.members.read");
  const state = authorize.searchParams.get("state")!;
  const code = api.authorize(u.id, authorize.searchParams.get("code_challenge")!);
  const cb = await fetch(`${base}/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: { cookie: oauthCookie } });
  assert.equal(cb.status, 302);
  const location = cb.headers.get("location")!;
  const sid = cookieOf(cb, "pso_stream_sid");
  if (!sid) return { location };
  secrets.push(sid.split("=")[1]!);
  const headers = (extra: Record<string, string> = {}) => ({ cookie: sid, ...extra });
  const me = await (await fetch(`${base}/auth/me`, { headers: headers() })).json() as { csrfToken: string };
  const s: Session = {
    user: u, cookie: sid, csrf: me.csrfToken,
    get: (p) => fetch(`${base}${p}`, { headers: headers() }),
    post: (p, body, h = {}) => fetch(`${base}${p}`, { method: "POST", headers: headers({ "content-type": "application/json", origin: ORIGIN, "x-csrf-token": me.csrfToken, ...h }), body: JSON.stringify(body ?? {}) }),
    del: (p) => fetch(`${base}${p}`, { method: "DELETE", headers: headers({ origin: ORIGIN, "x-csrf-token": me.csrfToken }) }),
    token: async () => {
      const r = await s.post("/auth/channel-token");
      assert.equal(r.status, 200);
      const t = ((await r.json()) as { token: string }).token;
      secrets.push(t);
      return t;
    },
  };
  return { location, session: s };
}

async function connect(s: Session): Promise<WsClient> {
  const c = new WsClient(wsUrl, ORIGIN);
  sockets.push(c);
  await c.opened;
  await c.auth(await s.token());
  return c;
}

const MEDIA = { width: 1280, height: 720, fps: 30, audio: true, surface: "monitor" };

before(async () => {
  await api.start();
  const data = mkdtempSync(join(tmpdir(), "pso-stream-it-"));
  mkdirSync(data, { recursive: true });
  // an announcement left "live" by a previous run, to be reconciled when the bot becomes ready
  writeFileSync(join(data, "announcements.json"), JSON.stringify([{ sessionId: "stale-session-id-0001", channelId: "300000000000000001", messageId: "old-message", ownerName: "Ana", voiceChannelId: V1.channelId, startedAt: Date.now() - 3600_000 }]));
  Object.assign(process.env, testEnv({
    DISCORD_API_BASE: api.base,
    DISCORD_ALLOWED_ROLE_IDS: R_MEMBER,
    DISCORD_ADMIN_ROLE_IDS: R_ADMIN,
    STREAM_MAX_VIEWERS: "2",
    STREAM_RECONNECT_TIMEOUT_SECONDS: "5",
    APP_DATA_DIR: data,
    PSO_CHANNELS_ALLOWED_ORIGINS: ORIGIN,
    PSO_LOG_FORMAT: "json",
    PSO_LOG_LEVEL: "debug",
  }));
  req("./.app/configs/app.config").resetAppConfigForTests();
  const { DiscordService } = req("./modules/discord/services/discord.service");
  DiscordService.driverFactory = () => (driver = new FakeBotDriver(api, GUILD));
  http.setLogSink((line: string) => logs.push(line));
  app = await http.bootstrap({ appDir: dist, port: 0, host: "127.0.0.1", workspaceFile: join(data, "none.json") });
  http.setLogSink((line: string) => logs.push(line));
  const port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/channels`;
  await sleep(50);
});

after(async () => {
  for (const s of sockets) s.terminate();
  await app?.close().catch(() => undefined);
  await api.stop();
  http.resetLogging?.();
});

describe("PSO Stream integration", () => {
  const S: Record<string, Session> = {};
  let streamId = "";
  let launchToken = "";
  let a: WsClient, b: WsClient, c: WsClient;
  let peerA = "", peerB = "", peerC = "";
  let otherId = "";
  let fSock: WsClient;

  test("bot lifecycle: started with the application, stale announcements reconciled", async () => {
    assert.equal(driver.status, "ready");
    assert.ok(driver.edits.some((e) => e.messageId === "old-message" && e.view.embed.title === "Transmissão encerrada" && e.view.button === null));
  });

  test("anonymous access is refused everywhere", async () => {
    assert.equal((await fetch(`${base}/auth/me`)).status, 401);
    assert.equal((await fetch(`${base}/streams`)).status, 401);
    assert.equal((await fetch(`${base}/streams/aaaaaaaaaaaaaaaaaaaaaaaa`)).status, 401);
    assert.equal((await fetch(`${base}/system/status`)).status, 401);
    const anon = new WsClient(wsUrl, ORIGIN);
    sockets.push(anon);
    await anon.opened;
    await assert.rejects(anon.subscribe("stream.aaaaaaaaaaaaaaaaaaaaaaaa"), (e: { code: string }) => /UNAUTHENTICATED|FORBIDDEN/.test(e.code));
    await assert.rejects(anon.auth("not-a-token-but-long-enough-xxxxxxxx"), (e: { code: string }) => e.code === "PSO_CHANNEL_UNAUTHENTICATED");
  });

  test("OAuth2: non-members and members without an authorized role get no session", async () => {
    const d = await signIn(D);
    assert.equal(d.session, undefined);
    assert.match(d.location, /\/login\?error=not-member/);
    const e = await signIn(E);
    assert.equal(e.session, undefined);
    assert.match(e.location, /\/login\?error=forbidden/);
  });

  test("OAuth2: state must match this browser's cookie and is single use; PKCE is verified by the provider", async () => {
    const start = await fetch(`${base}/auth/login`, { redirect: "manual" });
    const url = new URL(start.headers.get("location")!);
    const state = url.searchParams.get("state")!;
    const code = api.authorize(A.id, url.searchParams.get("code_challenge")!);
    const noCookie = await fetch(`${base}/auth/callback?code=${code}&state=${state}`, { redirect: "manual" });
    assert.match(noCookie.headers.get("location")!, /error=invalid-state/);
    assert.equal(cookieOf(noCookie, "pso_stream_sid"), undefined);
    // the state was consumed by the failed attempt: replaying it with the right cookie fails too
    const replay = await fetch(`${base}/auth/callback?code=${code}&state=${state}`, { redirect: "manual", headers: { cookie: cookieOf(start, "pso_stream_oauth")! } });
    assert.match(replay.headers.get("location")!, /error=invalid-state/);
    const denied = await fetch(`${base}/auth/callback?error=access_denied&state=${state}`, { redirect: "manual" });
    assert.match(denied.headers.get("location")!, /error=denied/);
  });

  test("OAuth2: members sign in, get an HttpOnly session and are sent back inside the application only", async () => {
    for (const [k, u] of Object.entries({ A, B, C, F, G })) {
      const r = await signIn(u, k === "B" ? "/watch/abc?x=1" : "https://evil.example/");
      assert.ok(r.session, `${k} signed in`);
      S[k] = r.session!;
      assert.equal(r.location, k === "B" ? `${ORIGIN}/watch/abc?x=1` : `${ORIGIN}/`);
    }
    const me = await (await S["A"]!.get("/auth/me")).json() as { user: { id: string; name: string }; scopes: string[]; roles: string[] };
    assert.equal(me.user.id, A.id);
    assert.deepEqual(me.scopes, ["stream:watch", "stream:broadcast"]);
    assert.deepEqual((await (await S["G"]!.get("/auth/me")).json() as { roles: string[] }).roles, ["admin"]);
    assert.ok(api.revoked >= 5, "the Discord access token is revoked after sign-in");
  });

  test("CSRF: unsafe requests need the session's token and the application's origin", async () => {
    const s = S["A"]!;
    const noToken = await fetch(`${base}/auth/channel-token`, { method: "POST", headers: { cookie: s.cookie, origin: ORIGIN } });
    assert.equal(noToken.status, 403);
    const wrongOrigin = await s.post("/auth/channel-token", {}, { origin: "https://evil.example" });
    assert.equal(wrongOrigin.status, 403);
    const wrongToken = await s.post("/auth/channel-token", {}, { "x-csrf-token": "x".repeat(32) });
    assert.equal(wrongToken.status, 403);
    assert.equal((await s.post("/auth/channel-token")).status, 200);
  });

  test("/stream creates a session and a private, single-use link; nothing is announced before the capture", async () => {
    const replies = await driver.invoke("stream", A.id);
    const url = new URL(replies[0]!.view.button!.url);
    assert.equal(replies[0]!.view.button!.label, "Iniciar compartilhamento");
    assert.match(url.pathname, /^\/broadcast\/[A-Za-z0-9_-]{16,64}$/);
    streamId = url.pathname.split("/")[2]!;
    launchToken = url.searchParams.get("t")!;
    secrets.push(launchToken);
    assert.equal(driver.sent.length, 0);
    const noVoice = await driver.invoke("stream", G.id);
    assert.match(noVoice[0]!.view.embed!.title, /canal de voz/);
  });

  test("the private link cannot be used by someone else, nor with a forged token", async () => {
    assert.equal((await S["B"]!.post(`/streams/${streamId}/claim`, { token: launchToken })).status, 403);
    assert.equal((await S["A"]!.post(`/streams/${streamId}/claim`, { token: "y".repeat(32) })).status, 403);
    assert.equal((await S["A"]!.post(`/streams/${streamId}/claim`, { token: "bad token!" })).status, 400);
    const ok = await S["A"]!.post(`/streams/${streamId}/claim`, { token: launchToken });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { stream: { state: string } }).stream.state, "WAITING_CAPTURE");
    const access = await (await S["B"]!.get(`/streams/${streamId}`)).json() as { access: { reason: string } };
    assert.equal(access.access.reason, "not-started");
  });

  test("WebSocket origin is enforced before the upgrade", async () => {
    const evil = new WsClient(wsUrl, "https://evil.example");
    await assert.rejects(evil.opened);
    assert.equal(evil.rejectedStatus, 403);
  });

  test("broadcaster joins, shares and goes LIVE: only then the announcement is published", async () => {
    a = await connect(S["A"]!);
    await a.subscribe(`stream.${streamId}`);
    const join = await a.send(`stream.${streamId}`, "session.join", {});
    assert.equal(join.ok, true);
    assert.equal(join.role, "broadcaster");
    assert.ok(Array.isArray(join.ice.iceServers));
    peerA = join.peerId;
    await a.subscribe(`peer.${peerA}`);
    const ready = await a.send(`stream.${streamId}`, "session.ready", { media: MEDIA, profile: "720p30" });
    assert.equal(ready.ok, true);
    await sleep(50);
    assert.equal(driver.sent.length, 1);
    assert.equal(driver.sent[0]!.view.embed.title, "Transmissão ao vivo");
    assert.equal(driver.sent[0]!.view.button.url, `${ORIGIN}/watch/${streamId}`);
    const list = await (await S["B"]!.get("/streams")).json() as { streams: Array<{ id: string; state: string }> };
    assert.deepEqual(list.streams.map((x) => [x.id, x.state]), [[streamId, "LIVE"]]);
  });

  test("viewer joins; offer, answer and trickle ICE are relayed only between the two peers, attributed by the server", async () => {
    b = await connect(S["B"]!);
    await b.subscribe(`stream.${streamId}`);
    const join = await b.send(`stream.${streamId}`, "session.join", { client: "test" });
    assert.equal(join.role, "viewer");
    assert.equal(join.broadcasterPeerId, peerA);
    peerB = join.peerId;
    await b.subscribe(`peer.${peerB}`);
    await b.send(`stream.${streamId}`, "session.ready", {});
    const joined = await a.waitFor((e) => e.type === "peer.joined" && e.payload.peerId === peerB);
    assert.equal(joined.channel, `peer.${peerA}`);
    assert.equal(joined.payload.name, "Membro 2");

    assert.deepEqual(await a.send(`stream.${streamId}`, "webrtc.offer", { to: peerB, epoch: "epoch0001", sdp: SDP_MARKER }), { ok: true });
    const offer = await b.waitFor((e) => e.type === "webrtc.offer");
    assert.deepEqual(offer.payload, { epoch: "epoch0001", sdp: SDP_MARKER, from: peerA });
    assert.deepEqual(await b.send(`stream.${streamId}`, "webrtc.answer", { to: peerA, epoch: "epoch0001", sdp: SDP_MARKER }), { ok: true });
    assert.equal((await a.waitFor((e) => e.type === "webrtc.answer")).payload.from, peerB);
    await b.send(`stream.${streamId}`, "webrtc.ice-candidate", { to: peerA, epoch: "epoch0001", candidate: "candidate:1 1 udp 1 127.0.0.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 });
    await a.send(`stream.${streamId}`, "webrtc.ice-candidate", { to: peerB, epoch: "epoch0001", candidate: "", sdpMid: null, sdpMLineIndex: null });
    assert.equal((await a.waitFor((e) => e.type === "webrtc.ice-candidate")).payload.from, peerB);
    assert.equal((await b.waitFor((e) => e.type === "webrtc.ice-candidate")).payload.candidate, "");
    await b.send(`stream.${streamId}`, "webrtc.restart", { to: peerA });
    assert.equal((await a.waitFor((e) => e.type === "webrtc.restart")).payload.from, peerB);
    const presence = await b.waitFor((e) => e.type === "presence.updated" && e.payload.viewerCount === 1);
    assert.equal(presence.payload.maxViewers, 2);
  });

  test("spoofing is impossible: wrong direction, foreign peers, other inboxes, identity fields", async () => {
    assert.deepEqual(await b.send(`stream.${streamId}`, "webrtc.offer", { to: peerA, epoch: "epoch0001", sdp: "v=0" }), { ok: false, code: "not-broadcaster" });
    assert.deepEqual(await b.send(`stream.${streamId}`, "webrtc.answer", { to: "z".repeat(24), epoch: "epoch0001", sdp: "v=0" }), { ok: false, code: "unknown-peer" });
    assert.deepEqual(await b.send(`stream.${streamId}`, "stream.quality.changed", { profile: "1080p60" }), { ok: false, code: "not-broadcaster" });
    await assert.rejects(b.subscribe(`peer.${peerA}`), (e: { code: string }) => e.code === "PSO_CHANNEL_FORBIDDEN");
    await assert.rejects(b.send(`stream.${streamId}`, "webrtc.answer", { to: peerA, epoch: "epoch0001", sdp: "v=0", from: peerA }), (e: { code: string }) => e.code === "PSO_CHANNEL_INVALID_PAYLOAD");
    await assert.rejects(b.send(`stream.${streamId}`, "webrtc.hijack", { to: peerA }), (e: { code: string }) => e.code === "PSO_CHANNEL_UNKNOWN_EVENT");
    await assert.rejects(b.send(`stream.${streamId}`, "webrtc.offer", { to: peerA, epoch: "short", sdp: 1 }), (e: { code: string }) => e.code === "PSO_CHANNEL_INVALID_PAYLOAD");
    await assert.rejects(b.send("stream.not-a-session-id-000000", "session.join", {}), (e: { code: string }) => /FORBIDDEN|INVALID_CHANNEL|UNKNOWN/.test(e.code));
  });

  test("access policy: another voice channel is refused, the viewer limit is enforced (admins included)", async () => {
    const f = await connect(S["F"]!);
    await assert.rejects(f.subscribe(`stream.${streamId}`), (e: { code: string }) => e.code === "PSO_CHANNEL_FORBIDDEN");
    assert.equal(((await (await S["F"]!.get(`/streams/${streamId}`)).json()) as { access: { reason: string } }).access.reason, "not-in-voice-channel");
    c = await connect(S["C"]!);
    await c.subscribe(`stream.${streamId}`);
    const jc = await c.send(`stream.${streamId}`, "session.join", {});
    peerC = jc.peerId;
    await c.subscribe(`peer.${peerC}`);
    await c.send(`stream.${streamId}`, "session.ready", {});
    await a.waitFor((e) => e.type === "peer.joined" && e.payload.peerId === peerC);
    assert.equal(((await (await S["G"]!.get(`/streams/${streamId}`)).json()) as { access: { reason: string } }).access.reason, "viewer-limit");
    const g = await connect(S["G"]!);
    await assert.rejects(g.subscribe(`stream.${streamId}`), (e: { code: string }) => e.code === "PSO_CHANNEL_FORBIDDEN");
  });

  test("abuse: oversized frames close the socket, floods are rate limited, the stream keeps working", async () => {
    const f = await connect(S["F"]!);
    for (let i = 0; i < 400; i++) f.raw(JSON.stringify({ v: 1, t: "event", channel: `stream.${streamId}`, event: "x.flood", payload: {}, id: `f${i}` }));
    await sleep(300);
    assert.ok(f.errors.some((e) => e.code === "PSO_CHANNEL_RATE_LIMITED") || f.closeCode !== undefined, "flood limited");
    const big = await connect(S["F"]!);
    big.raw(JSON.stringify({ v: 1, t: "event", channel: `stream.${streamId}`, event: "webrtc.offer", payload: { sdp: "x".repeat(70_000) }, id: "big" }));
    assert.ok([1006, 1009].includes(await big.waitClose()), "the oversized frame closed the connection");
    assert.deepEqual(await a.send(`stream.${streamId}`, "webrtc.offer", { to: peerC, epoch: "epoch0001", sdp: "v=0" }), { ok: true });
  });

  test("a viewer leaving does not affect the others; the broadcaster is told", async () => {
    await b.send(`stream.${streamId}`, "session.leave", { reason: "user" });
    assert.equal((await a.waitFor((e) => e.type === "peer.left" && e.payload.peerId === peerB)).channel, `peer.${peerA}`);
    await c.waitFor((e) => e.type === "presence.updated" && e.payload.viewerCount === 1);
    assert.deepEqual(await a.send(`stream.${streamId}`, "webrtc.offer", { to: peerC, epoch: "epoch0002", sdp: "v=0" }), { ok: true });
    await c.waitFor((e) => e.type === "webrtc.offer" && e.payload.epoch === "epoch0002");
    assert.deepEqual(await a.send(`stream.${streamId}`, "webrtc.offer", { to: peerB, epoch: "epoch0002", sdp: "v=0" }), { ok: false, code: "unknown-peer" });
  });

  test("a temporary loss of the broadcaster's connection does not end a healthy stream", async () => {
    a.terminate();
    await sleep(150);
    const during = await (await S["C"]!.get(`/streams/${streamId}`)).json() as { stream: { state: string } };
    assert.equal(during.stream.state, "RECONNECTING");
    await c.waitFor((e) => e.type === "session.state" && e.payload.state === "RECONNECTING");
    a = await connect(S["A"]!);
    await a.subscribe(`stream.${streamId}`);
    const again = await a.send(`stream.${streamId}`, "session.join", {});
    assert.equal(again.peerId, peerA, "the same peer is resumed");
    assert.deepEqual(again.viewers.map((v: { peerId: string }) => v.peerId), [peerC]);
    await a.subscribe(`peer.${peerA}`);
    await a.send(`stream.${streamId}`, "session.ready", { media: MEDIA });
    await c.waitFor((e) => e.type === "session.state" && e.payload.state === "LIVE" && c.events.filter((x) => x.type === "session.state").length >= 2);
  });

  test("only the owner or an administrator can end a stream; the end reaches everyone and the message is updated", async () => {
    assert.equal((await S["C"]!.del(`/streams/${streamId}`)).status, 403);
    const notAdmin = await driver.invoke("stream-stop", B.id, { id: A.id, displayName: "Membro 1" });
    assert.match(notAdmin[0]!.view.embed!.title, /Sem permissão/);
    const byAdmin = await driver.invoke("stream-stop", G.id, { id: A.id, displayName: "Membro 1" });
    assert.match(byAdmin[0]!.view.embed!.title, /encerrada/);
    const ended = await c.waitFor((e) => e.type === "session.ended");
    assert.equal(ended.payload.reason, "admin");
    await a.waitFor((e) => e.type === "session.ended");
    await sleep(50);
    const last = driver.edits.filter((e) => e.messageId === driver.sent[0]!.messageId).at(-1)!;
    assert.equal(last.view.embed.title, "Transmissão encerrada");
    assert.equal(last.view.button, null);
    // ended sessions stay ended: no resubscription, no reuse of the link, no reactivation
    await assert.rejects(c.subscribe(`stream.${streamId}`), (e: { code: string }) => e.code === "PSO_CHANNEL_FORBIDDEN");
    assert.equal((await S["A"]!.post(`/streams/${streamId}/claim`, { token: launchToken })).status, 410);
    const after = await (await S["C"]!.get(`/streams/${streamId}`)).json() as { stream: { state: string; endReason: string }; access: { reason: string } };
    assert.deepEqual([after.stream.state, after.stream.endReason, after.access.reason], ["ENDED", "admin", "ended"]);
    assert.deepEqual(await (await S["A"]!.del(`/streams/${streamId}`)).json().then((x: any) => x.ended), false, "ending again is a no-op");
  });

  test("sessions are isolated: a second stream and its signaling are unreachable from the first one's peers", async () => {
    // voice channel Jogos is closed: only F and the administrator G can see it
    driver.privateChannels.set(V2.channelId, new Set([F.id, G.id]));
    const created = await S["F"]!.post("/streams", { profile: "480p30" });
    assert.equal(created.status, 201);
    const other = ((await created.json()) as { stream: { id: string; state: string } }).stream;
    assert.equal(other.state, "WAITING_CAPTURE");
    const f = await connect(S["F"]!);
    await f.subscribe(`stream.${other.id}`);
    const jf = await f.send(`stream.${other.id}`, "session.join", {});
    await f.subscribe(`peer.${jf.peerId}`);
    await f.send(`stream.${other.id}`, "session.ready", { media: MEDIA, profile: "480p30" });
    otherId = other.id;
    fSock = f;
    // C (voice channel Geral) cannot reach F's stream (voice channel Jogos), nor its inbox
    await assert.rejects(c.subscribe(`stream.${other.id}`), (e: { code: string }) => e.code === "PSO_CHANNEL_FORBIDDEN");
    await assert.rejects(c.subscribe(`peer.${jf.peerId}`), (e: { code: string }) => e.code === "PSO_CHANNEL_FORBIDDEN");
    // a second stream for the same user is refused
    assert.equal((await S["F"]!.post("/streams", {})).status, 409);
  });

  test("closed voice channel: hidden from members without access everywhere, announced only in the channel's own chat", async () => {
    await sleep(50);
    const announcement = driver.sent.at(-1)!;
    assert.equal(announcement.channelId, V2.channelId, "never announced in the public channel");
    // B cannot see Jogos: the stream does not exist for B
    const listB = (await (await S["B"]!.get("/streams")).json()) as { streams: Array<{ id: string }> };
    assert.equal(listB.streams.some((x) => x.id === otherId), false);
    assert.equal((await S["B"]!.get(`/streams/${otherId}`)).status, 404);
    const replyB = await driver.invoke("streams", B.id);
    assert.equal(JSON.stringify(replyB).includes(otherId), false);
    // G has access to the channel
    const listG = (await (await S["G"]!.get("/streams")).json()) as { streams: Array<{ id: string; privateChannel: boolean }> };
    assert.equal(listG.streams.find((x) => x.id === otherId)?.privateChannel, true);
    assert.match(JSON.stringify(await driver.invoke("streams", G.id)), new RegExp(otherId));
  });

  test("previews: broadcaster only, real JPEG only, rate limited, visible under the same rule as the stream", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(24).fill(7), 0xff, 0xd9]).toString("base64");
    assert.deepEqual(await fSock.send(`stream.${otherId}`, "stream.thumbnail", { jpeg: Buffer.from("<svg onload=alert(1)>not a jpeg</svg>").toString("base64") }), { ok: false, code: "invalid-image" });
    await assert.rejects(fSock.send(`stream.${otherId}`, "stream.thumbnail", { jpeg: "not base64 !!" }), (e: { code: string }) => e.code === "PSO_CHANNEL_INVALID_PAYLOAD");
    assert.deepEqual(await fSock.send(`stream.${otherId}`, "stream.thumbnail", { jpeg }), { ok: true });
    assert.deepEqual(await fSock.send(`stream.${otherId}`, "stream.thumbnail", { jpeg }), { ok: false, code: "too-frequent" });
    const g = (await (await S["G"]!.get("/streams")).json()) as { streams: Array<{ id: string; thumbnailAt: string | null }> };
    assert.ok(g.streams.find((x) => x.id === otherId)?.thumbnailAt);
    const thr = await S["G"]!.get(`/streams/${otherId}/thumbnail`);
    const th = (await thr.json()) as { image: string };
    assert.equal(th.image, `data:image/jpeg;base64,${jpeg}`);
    assert.equal((await S["B"]!.get(`/streams/${otherId}/thumbnail`)).status, 404, "hidden stream, hidden preview");
    // once the channel is opened, every member sees the stream and its preview
    driver.privateChannels.delete(V2.channelId);
    assert.equal((await S["B"]!.get(`/streams/${otherId}/thumbnail`)).status, 200);
  });

  test("diagnostic metrics: numbers only, role taken from the server, rate limited, logged", async () => {
    const m = { role: "viewer", profile: "1080p60", priority: "fluid", surface: "monitor", captureFps: 16.2, requestedFps: 60, fps: 15.8, width: 1920, height: 1080, bitrateKbps: 5800, codec: "H264", encoder: "ExternalEncoder (MediaFoundationVideoEncodeAccelerator)", hardware: true, limitation: "none" };
    assert.deepEqual(await fSock.send(`stream.${otherId}`, "stream.stats", m), { ok: true });
    assert.deepEqual(await fSock.send(`stream.${otherId}`, "stream.stats", m), { ok: false, code: "too-frequent" });
    await assert.rejects(fSock.send(`stream.${otherId}`, "stream.stats", { ...m, sdp: SDP_MARKER }), (e: { code: string }) => e.code === "PSO_CHANNEL_INVALID_PAYLOAD");
    await assert.rejects(fSock.send(`stream.${otherId}`, "stream.stats", { ...m, encoder: "<script>" }), (e: { code: string }) => e.code === "PSO_CHANNEL_INVALID_PAYLOAD");
    const line = logs.find((l) => l.includes('"stream stats"'))!;
    const rec = JSON.parse(line) as Record<string, unknown>;
    assert.equal(rec["role"], "broadcaster", "the role comes from the peer, not from the payload");
    assert.equal(rec["captureFps"], 16.2);
    assert.equal(rec["codec"], "H264");
  });

  test("administrators can read the operational status; members cannot", async () => {
    assert.equal((await S["B"]!.get("/system/status")).status, 403);
    const st = await (await S["G"]!.get("/system/status")).json() as { streams: { active: number }; discord: { status: string }; realtime: { connections: number } };
    assert.equal(st.discord.status, "ready");
    assert.equal(st.streams.active, 1);
    assert.ok(st.realtime.connections > 0);
  });

  test("sign-out revokes the session and its real-time credential", async () => {
    const t = await S["C"]!.token();
    const r = await S["C"]!.post("/auth/logout");
    assert.equal(r.status, 204);
    assert.match(r.headers.getSetCookie().join(";"), /pso_stream_sid=;.*Max-Age=0/);
    assert.equal((await S["C"]!.get("/auth/me")).status, 401);
    const ws = new WsClient(wsUrl, ORIGIN);
    sockets.push(ws);
    await ws.opened;
    await assert.rejects(ws.auth(t), (e: { code: string }) => e.code === "PSO_CHANNEL_UNAUTHENTICATED");
  });

  test("graceful shutdown ends active streams, tells the browsers, finalizes the announcement and disconnects the bot", async () => {
    const f = sockets.filter((s) => s.closeCode === undefined);
    const announcements = driver.sent.length;
    await app.close();
    assert.equal(driver.stopped, true);
    assert.ok(driver.sent.length >= announcements);
    const finalEdit = driver.edits.at(-1)!;
    assert.equal(finalEdit.view.embed.title, "Transmissão encerrada");
    assert.match(JSON.stringify(finalEdit.view), /servidor do PSO Stream foi encerrado/);
    for (const s of f) await s.waitClose(3000).catch(() => undefined);
    assert.ok(f.every((s) => s.closeCode !== undefined), "every WebSocket was closed");
  });

  test("no credential, cookie, token or SDP was written to the logs", () => {
    const text = logs.join("\n");
    assert.ok(text.length > 1000, "logs were captured");
    for (const s of secrets) assert.equal(text.includes(s), false, `secret leaked into logs: ${s.slice(0, 6)}...`);
    assert.equal(text.includes(SDP_MARKER), false, "SDP leaked into logs");
    assert.ok(text.includes("authentication succeeded") && text.includes("authentication refused") && text.includes("stream session created") && text.includes("viewer joined"));
  });
});
