import type { QualityProfileId } from "../../../shared/quality";
import type { UserProfile } from "../../../shared/security/session-store";
import { canTransition, InvalidTransitionError, type EndReason, type StreamState } from "./stream-state";

export interface MediaInfo {
  /** actual capture size and frame rate reported by the broadcaster's browser (what the source really produces) */
  width: number;
  height: number;
  fps: number;
  audio: boolean;
  /** the source type the user picked, when the browser tells it */
  surface: "monitor" | "window" | "browser" | "unknown";
}

/** One broadcast. Lives only in memory; no media ever passes through the server. */
export class StreamSession {
  state: StreamState = "CREATED";
  readonly createdAt: number;
  startedAt: number | null = null;
  endedAt: number | null = null;
  endReason: EndReason | null = null;
  endedBy: string | null = null;
  /** Discord message announcing the stream (set once it is LIVE and announced) */
  announcement: { channelId: string; messageId: string } | null = null;
  profile: QualityProfileId;
  media: MediaInfo | null = null;
  /**
   * The voice channel is closed (the @everyone role cannot see or join it): the stream is then hidden from members without access to
   * that channel (home page, /streams, announcement in the public channel). Refreshed from Discord while the stream runs.
   */
  privateChannel = false;
  /**
   * Small preview of the shared screen for the home page: a JPEG (base64) sent by the broadcaster's browser every few seconds. Kept in
   * memory only, replaced by the next one, dropped when the stream ends; never written to disk.
   */
  thumbnail: { jpeg: string; at: number } | null = null;
  /** authorized viewers currently attached (maintained by signaling) */
  viewers: Array<{ userId: string; name: string }> = [];
  /** hash of the single-use launch token of the broadcaster's private link, and whether it was used */
  launchTokenHash: string;
  launchTokenUsed = false;
  readonly launchTokenExpiresAt: number;

  constructor(
    readonly id: string,
    readonly guildId: string,
    readonly voiceChannelId: string,
    readonly voiceChannelName: string,
    readonly owner: UserProfile,
    profile: QualityProfileId,
    launchTokenHash: string,
    now: number,
    launchTtlMs: number,
  ) {
    this.createdAt = now;
    this.profile = profile;
    this.launchTokenHash = launchTokenHash;
    this.launchTokenExpiresAt = now + launchTtlMs;
  }

  /** Applies a transition; throws InvalidTransitionError when it is not allowed. */
  transition(to: StreamState, now: number): StreamState {
    const from = this.state;
    if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
    this.state = to;
    if (to === "LIVE" && this.startedAt === null) this.startedAt = now;
    if (to === "ENDED" || to === "EXPIRED" || to === "FAILED") this.endedAt = now;
    return from;
  }
}

/** What the API and the UI may know about a session (no token, no internal data). */
export interface StreamSummary {
  id: string;
  state: StreamState;
  owner: { id: string; name: string; avatarUrl: string };
  voiceChannel: { id: string; name: string };
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  endReason: EndReason | null;
  viewerCount: number;
  maxViewers: number;
  profile: QualityProfileId;
  media: MediaInfo | null;
  privateChannel: boolean;
  /** when the current preview was taken (fetch it from /streams/:id/thumbnail when this changes); null: no preview */
  thumbnailAt: string | null;
}

export function summarize(s: StreamSession, maxViewers: number): StreamSummary {
  const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
  return {
    id: s.id,
    state: s.state,
    owner: { id: s.owner.id, name: s.owner.displayName, avatarUrl: s.owner.avatarUrl },
    voiceChannel: { id: s.voiceChannelId, name: s.voiceChannelName },
    createdAt: new Date(s.createdAt).toISOString(),
    startedAt: iso(s.startedAt),
    endedAt: iso(s.endedAt),
    endReason: s.endReason,
    viewerCount: s.viewers.length,
    maxViewers,
    profile: s.profile,
    media: s.media ? { ...s.media } : null,
    privateChannel: s.privateChannel,
    thumbnailAt: s.thumbnail ? new Date(s.thumbnail.at).toISOString() : null,
  };
}
