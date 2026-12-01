/**
 * TURN relay test (opt-in: E2E_TURN_SECRET, a coturn reachable at E2E_TURN_URL (default turn:127.0.0.1:3478); CI starts one).
 * The orchestrator issues temporary TURN credentials (coturn use-auth-secret); the VIEWER's browser is forced to relay-only in this
 * test (iceTransportPolicy "relay", test override), so its media can only arrive through the TURN server. Synthetic source, as in
 * e2e.test.mjs.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { startStack } from "./stack.mjs";

const SECRET = process.env.E2E_TURN_SECRET;
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
let stack, browser;

const SOURCE = () => {
  const RPC = window.RTCPeerConnection;
  const forceRelay = window.__forceRelay === true || location.pathname.startsWith("/watch/");
  window.__pcs = [];
  const W = function (cfg = {}, ...rest) { const pc = new RPC(forceRelay ? { ...cfg, iceTransportPolicy: "relay" } : cfg, ...rest); window.__pcs.push(pc); return pc; };
  W.prototype = RPC.prototype; Object.setPrototypeOf(W, RPC); window.RTCPeerConnection = W;
  if (!navigator.mediaDevices) return;
  navigator.mediaDevices.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const x = c.getContext("2d"); let n = 0;
    setInterval(() => { x.fillStyle = "#2f9e44"; x.fillRect(0, 0, 640, 360); x.fillStyle = "#fff"; x.fillRect((n++ * 8) % 600, 150, 40, 40); }, 33);
    return c.captureStream(30);
  };
};

before(async () => {
  if (!SECRET) return;
  stack = await startStack({ WEBRTC_TURN_URLS: process.env.E2E_TURN_URL ?? "turn:127.0.0.1:3478?transport=udp", WEBRTC_TURN_SHARED_SECRET: SECRET });
  stack.user(1); stack.user(2);
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--disable-features=WebRtcHideLocalIpsWithMdns", ...(process.env.CI ? ["--no-sandbox"] : [])] });
});
after(async () => { await browser?.close(); await stack?.stop(); });

async function page(userId) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.evaluateOnNewDocument(SOURCE);
  await p.goto(`${stack.discord.origin}/as/${userId}`);
  return p;
}
async function signIn(p, to) {
  await p.goto(`${stack.publicUrl}/login?returnTo=${encodeURIComponent(to)}`, { waitUntil: "networkidle0" });
  await Promise.all([p.waitForNavigation({ waitUntil: "networkidle0" }), p.click("a[href^='/api/auth/login']")]);
}

test("viewer media arrives through the TURN relay with server-issued temporary credentials", { skip: !SECRET && "set E2E_TURN_SECRET and start coturn" }, async () => {
  const replies = await stack.bot.invoke("stream", "100000000000000001");
  const link = new URL(replies[0].button.url);
  const A = await page("100000000000000001");
  await signIn(A, link.pathname + link.search);
  const btn = await A.waitForFunction(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Escolher tela") && !b.disabled), { timeout: 15000 });
  await btn.asElement().click();
  await A.waitForFunction(() => /ao vivo/i.test(document.body.innerText), { timeout: 15000 });
  const B = await page("100000000000000002");
  await signIn(B, `/watch/${link.pathname.split("/")[2]}`);
  await B.waitForFunction(() => { const v = document.querySelector("video"); return v && v.getVideoPlaybackQuality().totalVideoFrames > 30; }, { timeout: 40000 });
  await B.waitForFunction(() => /Conexão via TURN|Conexão direta/.test(document.body.innerText), { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 2500));
  const info = await B.evaluate(async () => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const stats = await pc.getStats();
    let local, remote;
    stats.forEach((s) => { if (s.type === "transport" && s.selectedCandidatePairId) { const pair = stats.get(s.selectedCandidatePairId); local = stats.get(pair.localCandidateId); remote = stats.get(pair.remoteCandidateId); } });
    const cfg = pc.getConfiguration();
    return { localAddr: local?.address, localPort: local?.port, relayProtocol: local?.relayProtocol, localUrl: local?.url, remoteAddr: remote?.address, policy: cfg.iceTransportPolicy, turnUser: cfg.iceServers.find((s) => String(s.urls).includes("turn:"))?.username, local: local?.candidateType, remote: remote?.candidateType, frames: document.querySelector("video").getVideoPlaybackQuality().totalVideoFrames, label: document.body.innerText.match(/Conexão (via TURN|direta \(P2P\))/)?.[0] };
  });
  console.log("[turn]", JSON.stringify(info));
  assert.equal(info.policy, "relay");
  assert.ok(info.local === "relay" || (info.relayProtocol && /^turn:/.test(info.localUrl ?? "")), "the viewer's selected local candidate belongs to the TURN allocation");
  assert.equal(info.label, "Conexão via TURN", "the interface reports the relayed connection");
  assert.match(info.turnUser ?? "", /^\d+:100000000000000002$/, "temporary credential bound to the viewer");
  assert.ok(info.frames > 30);
});
