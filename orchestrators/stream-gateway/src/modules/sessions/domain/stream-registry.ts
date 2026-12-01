import { EventEmitter } from "node:events";
import { log } from "@pso/http";
import type { AppConfig } from "../../../.app/configs/app.config";
import { isQualityProfileId, type QualityProfileId } from "../../../shared/quality";
import { randomId, safeEqual, sha256 } from "../../../shared/security/crypto";
import type { UserProfile } from "../../../shared/security/session-store";
import { summarize, StreamSession, type MediaInfo, type StreamSummary } from "./stream-session";
import { isActive, isTerminal, type EndReason, type StreamState } from "./stream-state";

export type StreamErrorCode =
  | "user-limit" // the user already has an active stream
  | "global-limit" // the maximum number of simultaneous streams is reached
  | "not-found"
  | "not-owner"
  | "ended"
  | "invalid-token"
  | "token-expired"
  | "token-used"
  | "invalid-state";

export class StreamError extends Error {
  constructor(readonly code: StreamErrorCode, message?: string) {
    super(message ?? code);
    this.name = "StreamError";
  }
}

export interface StreamEvents {
  /** a state change (from -> to) */
  state: [session: StreamSession, from: StreamState, to: StreamState];
  /** viewers, quality or audio changed on a session that did not change state */
  updated: [session: StreamSession, what: "viewers" | "media"];
  /** the session reached a terminal state (emitted once) */
  ended: [session: StreamSession];
}

export type StreamSettings = Pick<AppConfig["stream"], "maxViewers" | "maxActiveSessions" | "maxSessionsPerUser" | "defaultProfile" | "captureTimeoutSeconds" | "reconnectTimeoutSeconds" | "retentionSeconds">;

export interface CreateStreamInput {
  owner: UserProfile;
  guildId: string;
  voiceChannelId: string;
  voiceChannelName: string;
  profile?: QualityProfileId;
  /** the voice channel is closed to @everyone (callers fail closed: unknown counts as private) */
  privateChannel?: boolean;
}

/**
 * All broadcast sessions of this process, in memory. Owns the state machine, the limits and every timer, and makes ending idempotent.
 * After a restart there are no sessions: anything that was running is considered ended (the Discord module reconciles old messages).
 */
export class StreamRegistry {
  readonly events = new EventEmitter<StreamEvents>();
  readonly #sessions = new Map<string, StreamSession>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  #sweeper: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(readonly settings: StreamSettings, private readonly now: () => number = Date.now) {}

  /** Notifies listeners; a misbehaving listener is logged and can never break the state machine. */
  #emit<K extends keyof StreamEvents>(event: K, ...args: StreamEvents[K]): void {
    for (const listener of this.events.listeners(event) as Array<(...a: StreamEvents[K]) => void>) {
      try {
        listener(...args);
      } catch (e) {
        log("error", "stream event listener failed", { event, error: (e as Error).message });
      }
    }
  }

  // ------------------------------------------------------------------ queries
  get(id: string): StreamSession | undefined {
    return this.#sessions.get(id);
  }

  all(): StreamSession[] {
    return [...this.#sessions.values()];
  }

  active(): StreamSession[] {
    return this.all().filter((s) => isActive(s.state));
  }

  activeByOwner(userId: string): StreamSession | undefined {
    return this.all().find((s) => s.owner.id === userId && isActive(s.state));
  }

  summary(s: StreamSession): StreamSummary {
    return summarize(s, this.settings.maxViewers);
  }

  // ------------------------------------------------------------------ commands
  /** Creates a session in CREATED and returns the raw single-use launch token for the broadcaster's private link. */
  create(input: CreateStreamInput): { session: StreamSession; launchToken: string } {
    if (this.#closed) throw new StreamError("invalid-state", "the application is shutting down");
    const mine = this.all().filter((s) => s.owner.id === input.owner.id && isActive(s.state));
    if (mine.length >= this.settings.maxSessionsPerUser) throw new StreamError("user-limit");
    if (this.active().length >= this.settings.maxActiveSessions) throw new StreamError("global-limit");
    const profile = input.profile && isQualityProfileId(input.profile) ? input.profile : this.settings.defaultProfile;
    const launchToken = randomId(24);
    const id = randomId(18);
    const captureMs = this.settings.captureTimeoutSeconds * 1000;
    const s = new StreamSession(id, input.guildId, input.voiceChannelId, input.voiceChannelName, input.owner, profile, sha256(launchToken), this.now(), captureMs);
    s.privateChannel = input.privateChannel ?? false;
    this.#sessions.set(id, s);
    this.#arm(id, captureMs, () => this.expire(id, "capture-timeout"));
    log("info", "stream session created", { streamId: id, owner: s.owner.id, voiceChannel: s.voiceChannelId, privateChannel: s.privateChannel, profile });
    return { session: s, launchToken };
  }

  /**
   * The broadcaster opened the private link. The single-use token moves the session from CREATED to WAITING_CAPTURE; afterwards the
   * owner may come back (reload) on ownership alone while the session is active, and nobody else can ever use the link.
   */
  claim(id: string, userId: string, token: string | undefined): StreamSession {
    const s = this.#sessions.get(id);
    if (!s) throw new StreamError("not-found");
    if (s.owner.id !== userId) throw new StreamError("not-owner");
    if (!isActive(s.state)) throw new StreamError("ended");
    if (s.state !== "CREATED") return s; // already claimed by this owner: resuming
    if (!token || !safeEqual(sha256(token), s.launchTokenHash)) throw new StreamError("invalid-token");
    if (s.launchTokenUsed) throw new StreamError("token-used");
    if (this.now() > s.launchTokenExpiresAt) throw new StreamError("token-expired");
    s.launchTokenUsed = true;
    this.#to(s, "WAITING_CAPTURE");
    return s;
  }

  /** The broadcaster's browser has an active capture: the session goes (or comes back) LIVE. Also refreshes the media description. */
  markLive(id: string, media: MediaInfo, profile?: QualityProfileId): StreamSession {
    const s = this.#require(id);
    if (profile && isQualityProfileId(profile)) s.profile = profile;
    s.media = { ...media };
    if (s.state === "LIVE") {
      this.#emit("updated", s, "media");
      return s;
    }
    if (s.state !== "WAITING_CAPTURE" && s.state !== "RECONNECTING") throw new StreamError("invalid-state");
    this.#disarm(id);
    this.#to(s, "LIVE");
    log("info", "stream live", { streamId: id, width: media.width, height: media.height, fps: media.fps, audio: media.audio, surface: media.surface, profile: s.profile });
    return s;
  }

  updateMedia(id: string, patch: { profile?: QualityProfileId; audio?: boolean; width?: number; height?: number; fps?: number }): StreamSession {
    const s = this.#require(id);
    if (patch.profile && isQualityProfileId(patch.profile)) s.profile = patch.profile;
    if (s.media) {
      if (patch.audio !== undefined && patch.audio !== s.media.audio) log("info", "stream audio changed", { streamId: id, audio: patch.audio });
      if (patch.audio !== undefined) s.media.audio = patch.audio;
      if (patch.width !== undefined) s.media.width = patch.width;
      if (patch.height !== undefined) s.media.height = patch.height;
      if (patch.fps !== undefined) s.media.fps = patch.fps;
    }
    this.#emit("updated", s, "media");
    return s;
  }

  /** The broadcaster's real-time connection went away: a LIVE session tolerates it for the reconnection window. */
  broadcasterLost(id: string): void {
    const s = this.#sessions.get(id);
    if (!s || s.state !== "LIVE") return;
    this.#to(s, "RECONNECTING");
    this.#arm(id, this.settings.reconnectTimeoutSeconds * 1000, () => this.expire(id, "reconnect-timeout"));
    log("info", "stream waiting for broadcaster to reconnect", { streamId: id, timeoutSeconds: this.settings.reconnectTimeoutSeconds });
  }

  setViewers(id: string, viewers: Array<{ userId: string; name: string }>): void {
    const s = this.#sessions.get(id);
    if (!s || isTerminal(s.state)) return;
    const before = s.viewers.map((v) => v.userId).sort().join(",");
    s.viewers = viewers.slice();
    if (before !== s.viewers.map((v) => v.userId).sort().join(",")) this.#emit("updated", s, "viewers");
  }

  /** The voice channel's permissions changed while the stream runs (closed or opened). */
  setPrivateChannel(id: string, value: boolean): void {
    const s = this.#sessions.get(id);
    if (!s || isTerminal(s.state) || s.privateChannel === value) return;
    s.privateChannel = value;
    log("info", "stream channel visibility changed", { streamId: id, privateChannel: value });
  }

  /**
   * Replaces the home-page preview (null removes it). Only while the stream is watchable. At most one every `minIntervalMs`: returns
   * false when ignored. No event is emitted (a preview never edits the Discord announcement).
   */
  setThumbnail(id: string, jpeg: string | null, minIntervalMs = 5000): boolean {
    const s = this.#sessions.get(id);
    if (!s || (s.state !== "LIVE" && s.state !== "RECONNECTING")) return false;
    if (jpeg === null) { s.thumbnail = null; return true; }
    if (s.thumbnail && this.now() - s.thumbnail.at < minIntervalMs) return false;
    s.thumbnail = { jpeg, at: this.now() };
    return true;
  }

  setAnnouncement(id: string, a: { channelId: string; messageId: string }): void {
    const s = this.#sessions.get(id);
    if (s) s.announcement = a;
  }

  /** Ends a session. Idempotent: ending an ended session does nothing and returns false. */
  end(id: string, reason: EndReason, by: string | null = null): boolean {
    const s = this.#sessions.get(id);
    if (!s || isTerminal(s.state) || s.state === "ENDING") return false;
    this.#disarm(id);
    s.endReason = reason;
    s.endedBy = by;
    this.#to(s, "ENDING");
    s.viewers = [];
    this.#to(s, "ENDED");
    this.#finish(s);
    return true;
  }

  /** Timer-driven end (capture or reconnection window elapsed). Idempotent. */
  expire(id: string, reason: "capture-timeout" | "reconnect-timeout"): boolean {
    const s = this.#sessions.get(id);
    if (!s || isTerminal(s.state) || s.state === "ENDING") return false;
    this.#disarm(id);
    s.endReason = reason;
    s.viewers = [];
    this.#to(s, "EXPIRED");
    this.#finish(s);
    return true;
  }

  fail(id: string): boolean {
    const s = this.#sessions.get(id);
    if (!s || isTerminal(s.state) || s.state === "ENDING") return false;
    this.#disarm(id);
    s.endReason = "failed";
    s.viewers = [];
    this.#to(s, "FAILED");
    this.#finish(s);
    return true;
  }

  /** Forgets terminal sessions older than the retention period. */
  sweep(): number {
    const limit = this.now() - this.settings.retentionSeconds * 1000;
    let n = 0;
    for (const [id, s] of this.#sessions) {
      if (isTerminal(s.state) && (s.endedAt ?? 0) < limit) {
        this.#sessions.delete(id);
        n++;
      }
    }
    if (n > 0) log("debug", "ended stream sessions forgotten", { count: n });
    return n;
  }

  startSweeper(intervalMs = 30_000): void {
    if (this.#sweeper) return;
    this.#sweeper = setInterval(() => this.sweep(), intervalMs);
    this.#sweeper.unref();
  }

  /** Shutdown: ends every active session (reason server-shutdown) and releases every timer. Idempotent. */
  shutdown(): number {
    let n = 0;
    for (const s of this.active()) if (this.end(s.id, "server-shutdown")) n++;
    this.#closed = true;
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
    if (this.#sweeper) clearInterval(this.#sweeper);
    this.#sweeper = undefined;
    return n;
  }

  get pendingTimers(): number {
    return this.#timers.size;
  }

  // ------------------------------------------------------------------ internals
  #require(id: string): StreamSession {
    const s = this.#sessions.get(id);
    if (!s) throw new StreamError("not-found");
    if (!isActive(s.state)) throw new StreamError("ended");
    return s;
  }

  #to(s: StreamSession, to: StreamState): void {
    const from = s.transition(to, this.now());
    this.#emit("state", s, from, to);
  }

  #finish(s: StreamSession): void {
    s.thumbnail = null;
    log("info", "stream session ended", { streamId: s.id, state: s.state, reason: s.endReason, durationSeconds: s.startedAt ? Math.round(((s.endedAt ?? this.now()) - s.startedAt) / 1000) : 0 });
    this.#emit("ended", s);
  }

  #arm(id: string, ms: number, fn: () => void): void {
    this.#disarm(id);
    const t = setTimeout(() => { this.#timers.delete(id); fn(); }, ms);
    t.unref();
    this.#timers.set(id, t);
  }

  #disarm(id: string): void {
    const t = this.#timers.get(id);
    if (t) clearTimeout(t);
    this.#timers.delete(id);
  }
}
