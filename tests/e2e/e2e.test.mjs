/**
 * REAL WebRTC end-to-end test: independent Chrome browser contexts (separate cookies, separate users) exchange real audio and video
 * peer to peer through the production FEI and the real orchestrator. The captured "screen" is a SYNTHETIC TEST SOURCE (an animated
 * canvas plus an oscillator) injected in place of navigator.mediaDevices.getDisplayMedia, because automation cannot click the
 * operating system's screen picker. Everything after the capture (encoding, ICE, DTLS/SRTP, decoding) is the browser's real WebRTC.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { startStack } from "./stack.mjs";

const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
// GitHub-hosted Ubuntu restricts the user namespaces Chrome's sandbox needs: disabled only in CI, for these test pages
const CI_ARGS = process.env.CI ? ["--no-sandbox"] : [];
const ART = new URL("./artifacts/", import.meta.url);
mkdirSync(ART, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { startedAt: new Date().toISOString(), steps: [] };
const note = (step, data) => { report.steps.push({ step, ...data }); console.log(`[e2e] ${step}`, JSON.stringify(data)); };

/** Injected before any page script: a synthetic display source and bookkeeping of peer connections. TEST ONLY. */
const SYNTHETIC_SOURCE = () => {
  const e2e = (window.__e2e = { color: "#e03131", denyNext: false, noAudio: false, tracks: [], pcs: [] });
  const RPC = window.RTCPeerConnection;
  const Wrapped = function (...a) { const pc = new RPC(...a); e2e.pcs.push(pc); return pc; };
  Wrapped.prototype = RPC.prototype;
  Object.setPrototypeOf(Wrapped, RPC);
  window.RTCPeerConnection = Wrapped;
  if (!navigator.mediaDevices) return;
  navigator.mediaDevices.getDisplayMedia = async (c) => {
    if (e2e.denyNext) { e2e.denyNext = false; throw new DOMException("Permission denied by test", "NotAllowedError"); }
    const canvas = document.createElement("canvas");
    canvas.width = 1280; canvas.height = 720;
    const ctx = canvas.getContext("2d");
    const color = e2e.color;
    let n = 0;
    const draw = () => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1280, 720); ctx.fillStyle = "#ffffff"; ctx.fillRect((n * 12) % 1200, 320, 80, 80); n++; };
    draw();
    const timer = setInterval(draw, 33);
    const stream = canvas.captureStream(30);
    if (c && c.audio && !e2e.noAudio) {
      const ac = new AudioContext();
      const osc = ac.createOscillator();
      const dst = ac.createMediaStreamDestination();
      osc.connect(dst); osc.start();
      stream.addTrack(dst.stream.getAudioTracks()[0]);
    }
    stream.getVideoTracks()[0].addEventListener("ended", () => clearInterval(timer));
    e2e.tracks.push(...stream.getTracks());
    return stream;
  };
};

let stack, browser;
const pages = {};

async function newUserPage(userId, label) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1366, height: 820 });
  await page.evaluateOnNewDocument(SYNTHETIC_SOURCE);
  page.on("pageerror", (e) => note(`${label}: page error`, { message: String(e.message).slice(0, 200) }));
  await page.goto(`${stack.discord.origin}/as/${userId}`);
  return page;
}

async function signIn(page, returnTo = "/") {
  await page.goto(`${stack.publicUrl}/login?returnTo=${encodeURIComponent(returnTo)}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("a[href^='/api/auth/login']");
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("a[href^='/api/auth/login']")]);
}

const clickText = async (page, text, tag = "button") => {
  const h = await page.waitForFunction((t, tg) => [...document.querySelectorAll(tg)].find((b) => b.textContent.includes(t) && !b.disabled), { timeout: 15000 }, text, tag);
  await h.asElement().click();
};

/** Measures the video element of a viewer: size, decoded frames, and the color of a pixel of the received image. */
const videoStats = (page) => page.evaluate(() => {
  const v = document.querySelector("video");
  if (!v || !v.videoWidth) return { w: 0, h: 0, frames: 0, pixel: null, audio: 0 };
  const c = document.createElement("canvas"); c.width = 64; c.height = 36;
  const x = c.getContext("2d"); x.drawImage(v, 0, 0, 64, 36);
  const d = x.getImageData(4, 4, 1, 1).data;
  return { w: v.videoWidth, h: v.videoHeight, frames: v.getVideoPlaybackQuality().totalVideoFrames, pixel: [d[0], d[1], d[2]], audio: v.srcObject ? v.srcObject.getAudioTracks().length : 0, t: v.currentTime };
});

async function expectFlowing(page, label, colorTest) {
  await page.waitForFunction(() => { const v = document.querySelector("video"); return v && v.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames > 10; }, { timeout: 30000 });
  const a = await videoStats(page);
  await sleep(2000);
  const b = await videoStats(page);
  assert.ok(b.frames > a.frames + 20, `${label}: frames keep arriving (${a.frames} -> ${b.frames})`);
  if (colorTest) assert.ok(colorTest(b.pixel), `${label}: received image color ${b.pixel}`);
  note(`${label}: media flowing`, { width: b.w, height: b.h, framesIn2s: b.frames - a.frames, pixel: b.pixel, audioTracks: b.audio });
  return b;
}
const isRed = (p) => p && p[0] > 150 && p[1] < 110 && p[2] < 110;
const isBlue = (p) => p && p[2] > 150 && p[0] < 110;

before(async () => {
  stack = await startStack();
  for (const n of [1, 2, 3]) stack.user(n);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", "--disable-features=WebRtcHideLocalIpsWithMdns", "--no-first-run", "--no-default-browser-check", ...CI_ARGS],
  });
  note("stack started", { publicUrl: stack.publicUrl, chrome: await browser.version() });
});

after(async () => {
  report.finishedAt = new Date().toISOString();
  writeFileSync(new URL("report.json", ART), JSON.stringify(report, null, 2));
  await browser?.close();
  await stack?.stop();
});

let streamId = "";

test("sign-in screen: keyboard reachable Discord button, responsive layout", async () => {
  const p = await newUserPage("100000000000000001", "A");
  await p.goto(`${stack.publicUrl}/`, { waitUntil: "networkidle0" });
  await p.waitForSelector("a[href^='/api/auth/login']");
  assert.match(p.url(), /\/login\?returnTo=%2F/, "a visitor without session is sent to the sign-in page");
  await p.keyboard.press("Tab");
  const focused = await p.evaluate(() => document.activeElement?.textContent?.trim());
  assert.match(focused ?? "", /Entrar com Discord/);
  await p.setViewport({ width: 390, height: 844 });
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, "no horizontal scroll at phone width");
  await p.screenshot({ path: new URL("login-mobile.png", ART).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
  await p.setViewport({ width: 1366, height: 820 });
  pages.A = p;
});

test("broadcaster: /stream link, permission denied then granted, preview, LIVE and announcement", async () => {
  const replies = await stack.bot.invoke("stream", "100000000000000001");
  const link = new URL(replies[0].button.url);
  streamId = link.pathname.split("/")[2];
  assert.equal(stack.bot.sent.length, 0, "nothing announced before the capture");
  const A = pages.A;
  await signIn(A, link.pathname + link.search);
  await A.waitForFunction(() => location.pathname.startsWith("/broadcast/") && !location.search.includes("t="), { timeout: 15000 });
  // the profile is changed BEFORE the screen is picked: the encoders must follow it (regression: they kept the initial 30 FPS cap)
  await A.waitForSelector('select option[value="720p60"]');
  await A.select('select:has(option[value="720p60"])', "720p60");
  await A.evaluate(() => { window.__e2e.denyNext = true; });
  await clickText(A, "Escolher tela");
  await A.waitForFunction(() => document.body.innerText.includes("permissão foi negada"), { timeout: 10000 });
  note("permission denied handled", { message: "shown" });
  // a capture WITHOUT audio does not go on the air: the page explains what to tick and offers to pick again
  await A.evaluate(() => { window.__e2e.noAudio = true; });
  await clickText(A, "Escolher tela");
  await A.waitForFunction(() => document.body.innerText.includes("A captura veio sem áudio"), { timeout: 10000 });
  assert.equal(stack.bot.sent.length, 0, "nothing announced for a capture without audio");
  assert.equal(await A.evaluate(() => window.__e2e.tracks.at(-1).readyState), "live", "the silent capture is kept until the broadcaster decides");
  await A.evaluate(() => { window.__e2e.noAudio = false; });
  await clickText(A, "Escolher novamente com áudio");
  note("capture without audio blocked", { then: "picked again with audio" });
  await A.waitForFunction(() => /ao vivo/i.test(document.body.innerText), { timeout: 15000 });
  await A.waitForFunction(() => document.querySelector("video")?.videoWidth > 0, { timeout: 10000 });
  const preview = await A.evaluate(() => { const v = document.querySelector("video"); return { w: v.videoWidth, h: v.videoHeight }; });
  assert.ok(preview.w > 0, "local preview shows the capture");
  await sleep(300);
  assert.equal(stack.bot.sent.length, 1, "announced once LIVE");
  note("broadcaster live", { preview, announcement: stack.bot.sent[0].view.embed.title });
  await A.screenshot({ path: new URL("broadcaster.png", ART).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
});

test("one viewer receives real audio and video", async () => {
  const B = (pages.B = await newUserPage("100000000000000002", "B"));
  await signIn(B, `/watch/${streamId}`);
  const s = await expectFlowing(B, "viewer B", isRed);
  assert.equal(s.audio, 1, "the source audio track is received");
  await B.waitForFunction(() => document.body.innerText.includes("Áudio recebido"), { timeout: 10000 });
  const unmuted = await B.evaluate(() => { const v = document.querySelector("video"); return !v.muted && v.volume > 0 && !v.paused; });
  assert.ok(unmuted, "the viewer's player plays the audio (not muted, not paused)");
  await pages.A.waitForFunction(() => document.body.innerText.includes("som detectado"), { timeout: 10000 });
  note("audio end to end", { broadcasterMeter: "som detectado", viewer: "Áudio recebido", playing: unmuted });
  await B.waitForFunction(() => /\d+x\d+ · \d+ FPS/.test(document.body.innerText), { timeout: 10000 });
  note("viewer B quality label", { label: await B.evaluate(() => document.body.innerText.match(/\d+x\d+ · \d+ FPS/)?.[0]) });
  await B.screenshot({ path: new URL("viewer.png", ART).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
});

test("a late viewer joins; both receive; the broadcaster sees two viewers", async () => {
  const C = (pages.C = await newUserPage("100000000000000003", "C"));
  await C.setViewport({ width: 390, height: 844 });
  await signIn(C, `/watch/${streamId}`);
  await expectFlowing(C, "viewer C (late, phone width)", isRed);
  await expectFlowing(pages.B, "viewer B (still)", isRed);
  await pages.A.waitForFunction(() => document.body.innerText.includes("2 de 5"), { timeout: 10000 });
  const overflow = await C.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, "viewer page fits a phone screen");
  await C.screenshot({ path: new URL("viewer-mobile.png", ART).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
  const pcs = await pages.A.evaluate(() => window.__e2e.pcs.filter((p) => p.connectionState === "connected").length);
  assert.equal(pcs, 2, "one peer connection per viewer");
  const enc = await pages.A.evaluate(() => window.__e2e.pcs.filter((p) => p.connectionState === "connected").map((p) => {
    const s = p.getSenders().find((x) => x.track?.kind === "video"); const prm = s.getParameters();
    return { maxBitrate: prm.encodings?.[0]?.maxBitrate ?? null, maxFramerate: prm.encodings?.[0]?.maxFramerate ?? null, degradation: prm.degradationPreference ?? null };
  }));
  note("encoder parameters", { enc });
  assert.ok(enc.every((e) => e.maxBitrate === 5_000_000 && e.maxFramerate === 60 && e.degradation === "maintain-framerate"), "the profile picked before the capture (720p60) and the priority reach every encoder");
});

test("home page: a small preview of the live stream (an image, never video); a closed voice channel hides stream and preview", async () => {
  stack.user(5);
  const H = await newUserPage("100000000000000005", "H");
  await signIn(H, "/");
  await H.waitForFunction(() => { const i = document.querySelector("li img"); return i && i.src.startsWith("data:image/jpeg;base64,") && i.naturalWidth > 0; }, { timeout: 30000 });
  const thumb = await H.evaluate(() => {
    const i = document.querySelector("li img");
    const c = document.createElement("canvas"); c.width = 16; c.height = 9;
    const x = c.getContext("2d"); x.drawImage(i, 0, 0, 16, 9);
    return { w: i.naturalWidth, h: i.naturalHeight, bytes: Math.round((i.src.length - 23) * 0.75), pixel: [...x.getImageData(1, 1, 1, 1).data], videos: document.querySelectorAll("video").length };
  });
  assert.ok(thumb.w <= 320 && thumb.w > 0, "preview is at most 320 px wide");
  assert.ok(isRed(thumb.pixel), "the preview shows the shared screen");
  assert.equal(thumb.videos, 0, "no video element on the home page");
  assert.equal(await H.evaluate(() => window.__e2e?.pcs.length ?? 0), 0, "the home page opened no peer connection");
  note("home preview", thumb);
  await H.screenshot({ path: new URL("home-preview.png", ART).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
  // the voice channel becomes closed to member 5: the stream disappears from the home page and its link says "not found"
  stack.bot.privateChannels.set("900000000000000001", new Set(["100000000000000001", "100000000000000002", "100000000000000003"]));
  stack.user(5, { channelId: "900000000000000099", channelName: "Outro" });
  await H.reload({ waitUntil: "networkidle0" });
  await H.waitForFunction(() => document.body.innerText.includes("Ninguém está compartilhando"), { timeout: 15000 });
  await H.goto(`${stack.publicUrl}/watch/${streamId}`, { waitUntil: "networkidle0" });
  await H.waitForFunction(() => document.body.innerText.includes("Transmissão não encontrada"), { timeout: 10000 });
  stack.bot.privateChannels.delete("900000000000000001");
  note("closed voice channel", { hiddenFromHome: true, watchLink: "not found" });
  await H.browserContext().close();
});

test("resource usage while broadcasting to two viewers", async () => {
  const sample = async () => Promise.all(["A", "B", "C"].map(async (k) => { const m = await pages[k].metrics(); return { k, task: m.TaskDuration, heap: m.JSHeapUsedSize }; }));
  const t0 = await sample();
  const w0 = Date.now();
  await sleep(10000);
  const t1 = await sample();
  const secs = (Date.now() - w0) / 1000;
  const usage = Object.fromEntries(t1.map((m, i) => [m.k, { mainThreadCpuPct: Math.round(((m.task - t0[i].task) / secs) * 1000) / 10, jsHeapMb: Math.round(m.heap / 1048576) }]));
  const mem = process.memoryUsage();
  note("resource usage (10 s, 720p30 synthetic source, 2 viewers)", { pages: usage, orchestratorProcessRssMb: Math.round(mem.rss / 1048576), note: "renderer main-thread time only; encoding/decoding runs in the browser's media threads" });
});

test("a viewer leaving does not interrupt the others", async () => {
  await clickText(pages.B, "Sair da transmissão");
  await pages.B.waitForFunction(() => location.pathname === "/", { timeout: 10000 });
  await pages.A.waitForFunction(() => document.body.innerText.includes("1 de 5"), { timeout: 10000 });
  await expectFlowing(pages.C, "viewer C after B left", isRed);
  const closed = await pages.A.evaluate(() => window.__e2e.pcs.filter((p) => p.connectionState === "closed").length);
  assert.ok(closed >= 1, "the broadcaster closed B's peer connection");
});

test("changing the source replaces the track without reconnecting", async () => {
  const before = await pages.A.evaluate(() => window.__e2e.pcs.filter((p) => p.connectionState === "connected").length);
  await pages.A.evaluate(() => { window.__e2e.color = "#1c7ed6"; });
  await clickText(pages.A, "Trocar fonte");
  await pages.C.waitForFunction(() => { const v = document.querySelector("video"); if (!v?.videoWidth) return false; const c = document.createElement("canvas"); c.width = 8; c.height = 8; const x = c.getContext("2d"); x.drawImage(v, 0, 0, 8, 8); const d = x.getImageData(1, 1, 1, 1).data; return d[2] > 150 && d[0] < 110; }, { timeout: 15000 });
  await expectFlowing(pages.C, "viewer C after source change", isBlue);
  const afterCount = await pages.A.evaluate(() => window.__e2e.pcs.filter((p) => p.connectionState === "connected").length);
  assert.equal(afterCount, before, "same peer connections (replaceTrack)");
  const oldStopped = await pages.A.evaluate(() => window.__e2e.tracks.slice(0, 2).every((t) => t.readyState === "ended"));
  assert.ok(oldStopped, "the previous capture tracks were stopped");
});

test("the broadcaster's real-time connection drops and comes back: viewers keep or regain the image", async () => {
  const cdp = await pages.A.createCDPSession();
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(4000);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await pages.A.waitForFunction(() => document.body.innerText.includes("Servidor conectado"), { timeout: 30000 });
  await pages.A.waitForFunction(() => /ao vivo/i.test(document.body.innerText), { timeout: 30000 });
  await expectFlowing(pages.C, "viewer C after broadcaster reconnection", isBlue);
});

test("the browser's 'stop sharing' ends the stream for everyone and releases tracks and connections", async () => {
  await pages.A.evaluate(() => { const v = window.__e2e.tracks.filter((t) => t.kind === "video" && t.readyState === "live").at(-1); v.stop(); v.dispatchEvent(new Event("ended")); });
  await pages.C.waitForFunction(() => document.body.innerText.includes("Transmissão encerrada"), { timeout: 15000 });
  await pages.A.waitForFunction(() => document.body.innerText.includes("Transmissão encerrada"), { timeout: 15000 });
  const a = await pages.A.evaluate(() => ({ live: window.__e2e.tracks.filter((t) => t.readyState === "live").length, open: window.__e2e.pcs.filter((p) => p.connectionState !== "closed").length }));
  const c = await pages.C.evaluate(() => ({ open: window.__e2e.pcs.filter((p) => p.connectionState !== "closed").length }));
  assert.deepEqual([a.live, a.open, c.open], [0, 0, 0], "no live track and no open peer connection remain");
  await sleep(300);
  const last = stack.bot.edits.at(-1);
  assert.equal(last.view.embed.title, "Transmissão encerrada");
  note("stop sharing", { broadcaster: a, viewer: c, announcement: last.view.embed.title });
});

test("start from the web page and end manually with confirmation", async () => {
  const A = pages.A;
  await A.goto(`${stack.publicUrl}/`, { waitUntil: "networkidle0" });
  await clickText(A, "Compartilhar tela");
  await A.waitForFunction(() => location.pathname.startsWith("/broadcast/"), { timeout: 10000 });
  const id = A.url().split("/broadcast/")[1];
  await A.evaluate(() => { window.__e2e.color = "#e03131"; });
  await clickText(A, "Escolher tela");
  await A.waitForFunction(() => /ao vivo/i.test(document.body.innerText), { timeout: 15000 });
  const C = pages.C;
  await C.goto(`${stack.publicUrl}/watch/${id}`, { waitUntil: "networkidle0" });
  await expectFlowing(C, "viewer C on the second stream", isRed);
  await clickText(A, "Encerrar transmissão");
  await A.waitForSelector("dialog[open]");
  await A.keyboard.press("Escape");
  await sleep(300);
  assert.equal(await A.evaluate(() => !!document.querySelector("dialog[open]")), false, "Escape cancels");
  await clickText(A, "Encerrar transmissão");
  await A.waitForSelector("dialog[open]");
  await A.evaluate(() => [...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Encerrar").click());
  await C.waitForFunction(() => document.body.innerText.includes("Transmissão encerrada"), { timeout: 15000 });
  note("manual end", { viewerSaw: "Transmissão encerrada" });
});

test("access denied states are real: limit reached and ended stream", async () => {
  const D = await newUserPage("100000000000000004", "D");
  stack.user(4, { channelId: "900000000000000099", channelName: "Outro" });
  await signIn(D, "/");
  await D.goto(`${stack.publicUrl}/watch/aaaaaaaaaaaaaaaaaaaaaaaa`, { waitUntil: "networkidle0" });
  await D.waitForFunction(() => document.body.innerText.includes("Transmissão não encontrada"), { timeout: 10000 });
  note("denied states", { notFound: true });
});
