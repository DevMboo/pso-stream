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
    audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
    // Chromium hints (ignored elsewhere): offer every kind of surface, allow switching the shared tab, exclude this page itself
    ...({ selfBrowserSurface: "exclude", surfaceSwitching: "include", systemAudio: audio ? "include" : "exclude", monitorTypeSurfaces: "include" } as object),
  } as DisplayMediaStreamOptions;
}

/**
 * Asks the browser to share a screen, window or tab. Must be called from a user gesture (a click): the browser shows its own picker
 * and confirmation, which this application never tries to bypass.
 */
export async function captureDisplay(profileId: QualityProfileId, audio: boolean): Promise<MediaStream> {
  const s = browserSupport();
  if (!s.secure) throw new CaptureError("insecure", "insecure context");
  if (!s.capture) throw new CaptureError("unsupported", "getDisplayMedia unavailable");
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia(displayConstraints(profileId, audio));
    tuneVideoTrack(stream, profileId);
    return stream;
  } catch (e) {
    const name = (e as DOMException).name;
    if (name === "OverconstrainedError") {
      // some browsers refuse max constraints on certain surfaces: retry with the browser's defaults
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio });
      tuneVideoTrack(stream, profileId);
      return stream;
    }
    if (name === "NotAllowedError" || name === "SecurityError") throw new CaptureError("denied", name);
    if (name === "NotFoundError" || name === "NotReadableError") throw new CaptureError("unavailable", name);
    if (name === "AbortError") throw new CaptureError("aborted", name);
    if (name === "TypeError" || name === "NotSupportedError") throw new CaptureError("unsupported", name);
    throw new CaptureError("unknown", name || String(e));
  }
}

/** Content hint: "detail" keeps text sharp at 30 FPS; "motion" favors smoothness for 60 FPS profiles. */
export function tuneVideoTrack(stream: MediaStream, profileId: QualityProfileId): void {
  const v = stream.getVideoTracks()[0];
  if (v && "contentHint" in v) v.contentHint = profileOf(profileId).fps >= 60 ? "motion" : "detail";
}

/** Applies a new profile to a live capture without asking the user again. */
export async function applyProfile(stream: MediaStream, profileId: QualityProfileId): Promise<void> {
  const v = stream.getVideoTracks()[0];
  if (!v) return;
  const p = profileOf(profileId);
  try {
    await v.applyConstraints({ width: { ideal: p.width, max: p.width }, height: { ideal: p.height, max: p.height }, frameRate: { ideal: p.fps, max: p.fps } });
  } catch {
    /* the source cannot produce it: encoding parameters still cap the bitrate */
  }
  tuneVideoTrack(stream, profileId);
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

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => t.stop());
}
