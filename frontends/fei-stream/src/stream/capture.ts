import type { MediaInfo } from "../app/types";
import { profileOf, type QualityProfileId } from "./quality";

export type CaptureErrorKind = "denied" | "unavailable" | "unsupported" | "insecure" | "aborted" | "unknown";

export class CaptureError extends Error {
  readonly kind: CaptureErrorKind;
  constructor(kind: CaptureErrorKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = "CaptureError";
  }
}

/**
 * What the encoder protects when CPU or upload is short: "fluid" keeps the frame rate and lowers the resolution (games, video,
 * scrolling); "sharp" keeps the resolution and lowers the frame rate (text, code, slides).
 */
export type Priority = "fluid" | "sharp";

export interface Support {
  capture: boolean;
  webrtc: boolean;
  secure: boolean;
}

/** What this browser can do. Screen capture needs a secure context (HTTPS, or localhost in development). */
export function browserSupport(): Support {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  return {
    capture: !!md && typeof md.getDisplayMedia === "function",
    webrtc: typeof RTCPeerConnection === "function",
    secure: typeof window !== "undefined" && window.isSecureContext,
  };
}

/** Capture constraints for a profile: ideal size and frame rate (the browser may deliver less; the source decides). */
export function displayConstraints(profileId: QualityProfileId, audio: boolean): DisplayMediaStreamOptions {
  const p = profileOf(profileId);
  return {
    video: { width: { ideal: p.width, max: p.width }, height: { ideal: p.height, max: p.height }, frameRate: { ideal: p.fps, max: p.fps } },
    // the audio of the SOURCE the user picks (tab or system), never the microphone; processing off so music and games sound right
    audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } : false,
    // Chromium hints (ignored elsewhere): offer every kind of surface, allow switching the shared tab, exclude this page itself,
    // pre-check the audio options of the picker (tab audio, system audio, and window audio where the browser supports it)
    ...({ selfBrowserSurface: "exclude", surfaceSwitching: "include", monitorTypeSurfaces: "include", systemAudio: audio ? "include" : "exclude", windowAudio: audio ? "system" : "exclude" } as object),
  } as DisplayMediaStreamOptions;
}

/**
 * Asks the browser to share a screen, window or tab. Must be called from a user gesture (a click): the browser shows its own picker
 * and confirmation, which this application never tries to bypass.
 */
export async function captureDisplay(profileId: QualityProfileId, audio: boolean, priority: Priority = "fluid"): Promise<MediaStream> {
  const s = browserSupport();
  if (!s.secure) throw new CaptureError("insecure", "insecure context");
  if (!s.capture) throw new CaptureError("unsupported", "getDisplayMedia unavailable");
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia(displayConstraints(profileId, audio));
    tuneVideoTrack(stream, profileId, priority);
    return stream;
  } catch (e) {
    const name = (e as DOMException).name;
    if (name === "OverconstrainedError") {
      // some browsers refuse max constraints on certain surfaces: retry with the browser's defaults
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio });
      tuneVideoTrack(stream, profileId, priority);
      return stream;
    }
    if (name === "NotAllowedError" || name === "SecurityError") throw new CaptureError("denied", name);
    if (name === "NotFoundError" || name === "NotReadableError") throw new CaptureError("unavailable", name);
    if (name === "AbortError") throw new CaptureError("aborted", name);
    if (name === "TypeError" || name === "NotSupportedError") throw new CaptureError("unsupported", name);
    throw new CaptureError("unknown", name || String(e));
  }
}

/** Content hint: "motion" favors a steady frame rate (default); "detail" keeps text sharp at 30 FPS when sharpness is preferred. */
export function tuneVideoTrack(stream: MediaStream, profileId: QualityProfileId, priority: Priority = "fluid"): void {
  const v = stream.getVideoTracks()[0];
  if (v && "contentHint" in v) v.contentHint = priority === "sharp" && profileOf(profileId).fps < 60 ? "detail" : "motion";
}

/** Applies a new profile to a live capture without asking the user again. */
export async function applyProfile(stream: MediaStream, profileId: QualityProfileId, priority: Priority = "fluid"): Promise<void> {
  const v = stream.getVideoTracks()[0];
  if (!v) return;
  const p = profileOf(profileId);
  try {
    await v.applyConstraints({ width: { ideal: p.width, max: p.width }, height: { ideal: p.height, max: p.height }, frameRate: { ideal: p.fps, max: p.fps } });
  } catch {
    /* the source cannot produce it: encoding parameters still cap the bitrate */
  }
  tuneVideoTrack(stream, profileId, priority);
}

/** What the capture really produces (reported to the server for the announcement and the viewers). */
export function mediaInfoOf(stream: MediaStream): MediaInfo {
  const v = stream.getVideoTracks()[0];
  const st = (v?.getSettings() ?? {}) as MediaTrackSettings & { displaySurface?: string };
  const surface = st.displaySurface === "monitor" || st.displaySurface === "window" || st.displaySurface === "browser" ? st.displaySurface : "unknown";
  return {
    width: Math.max(0, Math.min(7680, Math.round(st.width ?? 0))),
    height: Math.max(0, Math.min(4320, Math.round(st.height ?? 0))),
    fps: Math.max(0, Math.min(240, Math.round((st.frameRate ?? 0) * 10) / 10)),
    audio: stream.getAudioTracks().some((t) => t.readyState === "live" && t.enabled),
    surface,
  };
}

/**
 * Audio level of a captured stream (0..1), sampled every 250 ms (no render loop). Lets the broadcaster see that sound is really
 * being sent. Reading the level never changes what is transmitted. Returns the stop function.
 */
export function watchAudioLevel(stream: MediaStream, onLevel: (level: number) => void): () => void {
  const track = stream.getAudioTracks()[0];
  if (!track || typeof AudioContext !== "function") return () => undefined;
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    onLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
  }, 250);
  return () => { clearInterval(timer); src.disconnect(); void ctx.close().catch(() => undefined); };
}

/**
 * A small JPEG of the current frame (base64, no data: prefix) for the home-page preview: at most `maxWidth` pixels wide, about 8 to
 * 20 KB. Uses ImageCapture.grabFrame when available (keeps working while this tab is in the background), otherwise the preview video
 * element. Returns null when no frame is available. Never changes what is transmitted.
 */
export async function snapshotJpeg(stream: MediaStream, fallback: HTMLVideoElement | null, maxWidth = 320, quality = 0.6): Promise<string | null> {
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState !== "live") return null;
  let source: CanvasImageSource | null = null;
  let w = 0, h = 0;
  const IC = (globalThis as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> } }).ImageCapture;
  if (IC) {
    try {
      const bmp = await new IC(track).grabFrame();
      source = bmp; w = bmp.width; h = bmp.height;
    } catch { /* fall back to the video element */ }
  }
  if (!source && fallback && fallback.videoWidth > 0) { source = fallback; w = fallback.videoWidth; h = fallback.videoHeight; }
  if (!source || w === 0 || h === 0) return null;
  const scale = Math.min(1, maxWidth / w);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) source.close();
  const url = canvas.toDataURL("image/jpeg", quality);
  const prefix = "data:image/jpeg;base64,";
  return url.startsWith(prefix) ? url.slice(prefix.length) : null;
}

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => t.stop());
}
