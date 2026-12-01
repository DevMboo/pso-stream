import "@pso/testing/dom";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { browserSupport, captureDisplay, CaptureError, displayConstraints, mediaInfoOf } from "../src/stream/capture";
import { estimateUploadBps, QUALITY_PROFILES } from "../src/stream/quality";

const g = globalThis as any;
const realNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const setNav = (getDisplayMedia?: (c: unknown) => Promise<unknown>) =>
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: getDisplayMedia ? { getDisplayMedia } : undefined } });
const setSecure = (v: boolean) => Object.defineProperty(window, "isSecureContext", { configurable: true, value: v });
afterEach(() => { if (realNav) Object.defineProperty(globalThis, "navigator", realNav); });

const fakeStream = (settings: Record<string, unknown>, audio = false) => {
  const video = { kind: "video", contentHint: "", getSettings: () => settings, readyState: "live", enabled: true };
  const a = { kind: "audio", readyState: "live", enabled: true };
  return { getVideoTracks: () => [video], getAudioTracks: () => (audio ? [a] : []), getTracks: () => (audio ? [video, a] : [video]) };
};

test("constraints follow the selected profile; the microphone is never requested", () => {
  const c = displayConstraints("1080p60", true) as any;
  assert.deepEqual(c.video.frameRate, { ideal: 60, max: 60 });
  assert.deepEqual(c.video.height, { ideal: 1080, max: 1080 });
  assert.equal(c.audio.echoCancellation, false, "source audio, unprocessed");
  assert.equal((displayConstraints("720p30", false) as any).audio, false);
  assert.equal(QUALITY_PROFILES.length, 6);
  assert.equal(estimateUploadBps("720p30", 3, false), 6_000_000);
});

test("capture errors are classified: denied, unavailable, unsupported, insecure", async () => {
  setSecure(true);
  for (const [name, kind] of [["NotAllowedError", "denied"], ["NotFoundError", "unavailable"], ["NotReadableError", "unavailable"], ["AbortError", "aborted"]] as const) {
    setNav(async () => { throw Object.assign(new Error(name), { name }); });
    await assert.rejects(captureDisplay("720p30", true), (e: unknown) => e instanceof CaptureError && e.kind === kind, name);
  }
  setNav(undefined);
  await assert.rejects(captureDisplay("720p30", true), (e: unknown) => e instanceof CaptureError && e.kind === "unsupported");
  setSecure(false);
  setNav(async () => fakeStream({}));
  await assert.rejects(captureDisplay("720p30", true), (e: unknown) => e instanceof CaptureError && e.kind === "insecure");
  setSecure(true);
});

test("an over-constrained source is retried with browser defaults; the content hint is set", async () => {
  setSecure(true);
  let calls = 0;
  const s = fakeStream({ width: 1280, height: 720, frameRate: 30, displaySurface: "window" });
  setNav(async () => { if (calls++ === 0) throw Object.assign(new Error("o"), { name: "OverconstrainedError" }); return s; });
  const got = await captureDisplay("720p60", false);
  assert.equal(calls, 2);
  assert.equal((got as any).getVideoTracks()[0].contentHint, "motion");
  assert.equal(browserSupport().capture, true);
});

test("media info reports what the capture really produces, bounded", () => {
  assert.deepEqual(mediaInfoOf(fakeStream({ width: 1919.6, height: 1080, frameRate: 29.97, displaySurface: "monitor" }, true) as never), { width: 1920, height: 1080, fps: 30, audio: true, surface: "monitor" });
  assert.deepEqual(mediaInfoOf(fakeStream({ width: 99999, displaySurface: "weird" }) as never), { width: 7680, height: 0, fps: 0, audio: false, surface: "unknown" });
  void g;
});

test("priority: a steady frame rate by default, sharp text only when asked", async () => {
  setSecure(true);
  setNav(async () => fakeStream({ width: 1280, height: 720, frameRate: 30, displaySurface: "monitor" }));
  assert.equal(((await captureDisplay("720p30", false)) as any).getVideoTracks()[0].contentHint, "motion");
  assert.equal(((await captureDisplay("720p30", false, "sharp")) as any).getVideoTracks()[0].contentHint, "detail");
  assert.equal(((await captureDisplay("1080p60", false, "sharp")) as any).getVideoTracks()[0].contentHint, "motion");
});
