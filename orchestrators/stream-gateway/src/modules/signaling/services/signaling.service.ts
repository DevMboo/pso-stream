import { ChannelPublisher } from "@pso/channels";
import { Injectable, log } from "@pso/http";
import type { Principal } from "@pso/security";
import { appConfig } from "../../../.app/configs/app.config";
import { estimateUploadBps, type QualityProfileId } from "../../../shared/quality";
import { randomId } from "../../../shared/security/crypto";
import { sessionStore } from "../../../shared/security/session-store";
import { DiscordService } from "../../discord/services/discord.service";
import { resolveAccessContext } from "../../sessions/domain/access-context";
import { decideAccess, type AccessDenial } from "../../sessions/domain/access-policy";
import { StreamError } from "../../sessions/domain/stream-registry";
import type { MediaInfo, StreamSession } from "../../sessions/domain/stream-session";
import { isTerminal } from "../../sessions/domain/stream-state";
import { StreamsService } from "../../sessions/services/streams.service";
import { iceConfigFor, type IceConfig } from "./ice-config";

export type Role = "broadcaster" | "viewer";

interface Peer {
  readonly id: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly role: Role;
  readonly name: string;
  readonly avatarUrl: string;
  connectionId: string | null;
  ready: boolean;
  detachTimer: NodeJS.Timeout | undefined;
}

export type SignalError = AccessDenial | "not-joined" | "unknown-peer" | "not-broadcaster" | "invalid-state" | "media-required" | "invalid-image" | "too-frequent";

/** A JPEG starts with FF D8 FF and ends with FF D9: the preview must really be one (it is shown to other members as an image). */
export function isJpeg(b: Buffer): boolean {
  return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
}
export type Result<T> = ({ ok: true } & T) | { ok: false; code: SignalError };

export interface PeerView {
  peerId: string;
  name: string;
  avatarUrl: string;
}

export type SignalKind = "webrtc.offer" | "webrtc.answer" | "webrtc.ice-candidate" | "webrtc.restart";

const ALLOWED_DIRECTION: Readonly<Record<SignalKind, Role>> = {
  "webrtc.offer": "broadcaster", // only the broadcaster offers (one connection per viewer)
  "webrtc.answer": "viewer",
  "webrtc.ice-candidate": "broadcaster", // both directions; checked separately below
  "webrtc.restart": "viewer", // a viewer asks the broadcaster for an ICE restart
};

/**
 * WebRTC signaling and presence. The server only relays control messages between the broadcaster and each viewer of the SAME session;
 * it never sees media. Every message is attributed to the peer bound to the sending connection (never to an id in the payload), a
 * target must be a peer of the same session with the opposite role, and a peer channel can be subscribed only by the connection that
 * owns that peer. A temporary loss of the real-time connection keeps the peer for the reconnection window (peer connections between
 * browsers survive it); the broadcaster's loss moves the session to RECONNECTING instead of ending it.
 */
@Injectable()
export class SignalingService {
  readonly #peers = new Map<string, Peer>();
  /** `${sessionId}:${userId}:${role}` -> peer id */
  readonly #byIdentity = new Map<string, string>();
  /** last metrics report per peer (rate limit: one every 10 s) */
  readonly #lastStats = new Map<string, number>();
  #wired = false;

  constructor(private readonly streams: StreamsService, private readonly discord: DiscordService, private readonly publisher: ChannelPublisher) {
    this.#wire();
  }

  // ------------------------------------------------------------------ joins and readiness
  async join(sessionId: string, user: Principal, connectionId: string): Promise<Result<{
    peerId: string;
    role: Role;
    stream: ReturnType<StreamsService["summary"]>;
    ice: IceConfig;
    viewers: PeerView[];
    broadcasterPeerId: string | null;
  }>> {
    const cfg = appConfig();
    const s = this.streams.get(sessionId);
    const decision = decideAccess(s, user, await resolveAccessContext(this.discord, s, user.subject, cfg.stream));
    if (!decision.allowed || !s) {
      const code = decision.allowed ? "not-found" : decision.reason;
      log("info", "stream join refused", { streamId: sessionId, user: user.subject, reason: code });
      return { ok: false, code };
    }
    const role = decision.role;
    const key = `${sessionId}:${user.subject}:${role}`;
    let peer = this.#peers.get(this.#byIdentity.get(key) ?? "");
    if (peer && peer.connectionId && peer.connectionId !== connectionId) {
      // the same member opened the page again elsewhere while the first page is still connected: the newest page takes over with a
      // new peer; the old page is told, its peer removed (its counterpart closes that peer connection)
      void this.#send(peer, "session.error", { code: "replaced" });
      this.#remove(peer, "replaced");
      log("info", "stream peer replaced by a new page", { streamId: sessionId, role });
      peer = undefined;
    }
    if (peer) {
      if (peer.detachTimer) clearTimeout(peer.detachTimer);
      peer.detachTimer = undefined;
      peer.connectionId = connectionId;
    } else {
      const profile = sessionStore.profileOf(user.subject);
      peer = {
        id: randomId(18),
        sessionId,
        userId: user.subject,
        role,
        name: role === "broadcaster" ? s.owner.displayName : (profile?.displayName ?? "Membro"),
        avatarUrl: role === "broadcaster" ? s.owner.avatarUrl : (profile?.avatarUrl ?? ""),
        connectionId,
        ready: false,
        detachTimer: undefined,
      };
      this.#peers.set(peer.id, peer);
      this.#byIdentity.set(key, peer.id);
    }
    if (role === "viewer") {
      this.#syncViewers(s);
      log("info", "viewer joined", { streamId: sessionId, user: user.subject });
    } else {
      log("info", "broadcaster joined", { streamId: sessionId });
    }
    const broadcaster = this.#broadcasterOf(sessionId);
    return {
      ok: true,
      peerId: peer.id,
      role,
      stream: this.streams.summary(s),
      ice: iceConfigFor(user.subject, cfg.webrtc),
      viewers: role === "broadcaster" ? this.#readyViewers(sessionId) : [],
      broadcasterPeerId: role === "viewer" && broadcaster?.connectionId ? broadcaster.id : null,
    };
  }

  /** Broadcaster: the capture is active (goes LIVE). Viewer: subscribed to its peer channel and ready for an offer. */
  ready(sessionId: string, connectionId: string, media: MediaInfo | undefined, profile: QualityProfileId | undefined): Result<{ viewers: PeerView[]; broadcasterPeerId: string | null }> {
    const peer = this.#peerOf(sessionId, connectionId);
    if (!peer) return { ok: false, code: "not-joined" };
    if (peer.role === "broadcaster") {
      if (!media) return { ok: false, code: "media-required" };
      try {
        this.streams.markLive(sessionId, media, profile);
      } catch (e) {
        if (e instanceof StreamError) return { ok: false, code: e.code === "ended" ? "ended" : "invalid-state" };
        throw e;
      }
      peer.ready = true;
      return { ok: true, viewers: this.#readyViewers(sessionId), broadcasterPeerId: peer.id };
    }
    peer.ready = true;
    const b = this.#broadcasterOf(sessionId);
    if (b?.connectionId && b.ready) void this.#send(b, "peer.joined", this.#view(peer));
    return { ok: true, viewers: [], broadcasterPeerId: b?.connectionId ? b.id : null };
  }

  // ------------------------------------------------------------------ relaying
  relay(kind: SignalKind, sessionId: string, connectionId: string, payload: { to: string } & Record<string, unknown>): Result<object> {
    const from = this.#peerOf(sessionId, connectionId);
    if (!from) return { ok: false, code: "not-joined" };
    const target = this.#peers.get(payload.to);
    if (!target || target.sessionId !== sessionId || target.role === from.role || !target.connectionId) return { ok: false, code: "unknown-peer" };
    if (kind !== "webrtc.ice-candidate" && ALLOWED_DIRECTION[kind] !== from.role) return { ok: false, code: "not-broadcaster" };
    const { to: _to, ...rest } = payload;
    void _to;
    void this.#send(target, kind, { ...rest, from: from.id });
    return { ok: true };
  }

  /** Broadcaster-only media changes (quality profile, real resolution, audio on/off). */
  mediaChanged(sessionId: string, connectionId: string, patch: { profile?: QualityProfileId; media?: MediaInfo; audio?: boolean }): Result<object> {
    const peer = this.#peerOf(sessionId, connectionId);
    if (!peer) return { ok: false, code: "not-joined" };
    if (peer.role !== "broadcaster") return { ok: false, code: "not-broadcaster" };
    try {
      this.streams.updateMedia(sessionId, { ...(patch.profile ? { profile: patch.profile } : {}), ...(patch.media ?? {}), ...(patch.audio !== undefined ? { audio: patch.audio } : {}) });
    } catch (e) {
      if (e instanceof StreamError) return { ok: false, code: "ended" };
      throw e;
    }
    if (patch.audio !== undefined) void this.#publish(`stream.${sessionId}`, "stream.audio.changed", { enabled: patch.audio });
    return { ok: true };
  }

  /** Broadcaster-only: replaces the home-page preview (null removes it). Rate limited to one every 5 s; JPEG only. */
  thumbnail(sessionId: string, connectionId: string, jpeg: string | null): Result<object> {
    const peer = this.#peerOf(sessionId, connectionId);
    if (!peer) return { ok: false, code: "not-joined" };
    if (peer.role !== "broadcaster") return { ok: false, code: "not-broadcaster" };
    if (jpeg !== null && !isJpeg(Buffer.from(jpeg, "base64"))) return { ok: false, code: "invalid-image" };
    return this.streams.setThumbnail(sessionId, jpeg) ? { ok: true } : { ok: false, code: "too-frequent" };
  }

  /**
   * Diagnostics: logs the technical metrics of a participant (at most one report every 10 s per peer). The role and the identity come
   * from the server's peer, never from the payload. Nothing is stored.
   */
  stats(sessionId: string, connectionId: string, m: object & { role?: string }): Result<object> {
    const peer = this.#peerOf(sessionId, connectionId);
    if (!peer) return { ok: false, code: "not-joined" };
    const now = Date.now();
    if (now - (this.#lastStats.get(peer.id) ?? 0) < 10_000) return { ok: false, code: "too-frequent" };
    this.#lastStats.set(peer.id, now);
    const { role: _role, ...metrics } = m;
    void _role;
    log("info", "stream stats", { streamId: sessionId, role: peer.role, user: peer.userId, ...metrics });
    return { ok: true };
  }

  // ------------------------------------------------------------------ leaving
  /** Explicit leave: removed at once, the counterpart is told. */
  leave(sessionId: string, connectionId: string): void {
    const peer = this.#peerOf(sessionId, connectionId);
    if (peer) this.#remove(peer, "left");
  }

  /** The connection stopped listening to this session (unsubscribe or socket closed): keep the peer for the reconnection window. */
  detach(sessionId: string | undefined, connectionId: string): void {
    for (const peer of this.#peers.values()) {
      if (peer.connectionId !== connectionId || (sessionId && peer.sessionId !== sessionId)) continue;
      peer.connectionId = null;
      if (peer.detachTimer) clearTimeout(peer.detachTimer);
      const graceMs = appConfig().stream.reconnectTimeoutSeconds * 1000;
      peer.detachTimer = setTimeout(() => this.#remove(peer, "timeout"), graceMs);
      peer.detachTimer.unref();
      const s = this.streams.get(peer.sessionId);
      if (peer.role === "broadcaster") this.streams.broadcasterLost(peer.sessionId);
      else if (s) this.#syncViewers(s);
      log("info", "stream peer disconnected; waiting for it to come back", { streamId: peer.sessionId, role: peer.role, graceSeconds: graceMs / 1000 });
    }
  }

  /** May this connection subscribe to `peer.<peerId>`? Only the connection the peer is bound to, for its own user. */
  ownsPeer(peerId: string, connectionId: string, userId: string | undefined): boolean {
    const p = this.#peers.get(peerId);
    return !!p && p.connectionId === connectionId && p.userId === userId;
  }

  /** Upload estimate shown to the broadcaster (P2P: one copy per viewer). */
  uploadEstimate(s: StreamSession): number {
    return estimateUploadBps(s.profile, s.viewers.length, s.media?.audio ?? false);
  }

  metrics(): { peers: number; viewers: number; broadcasters: number; attached: number } {
    let viewers = 0, broadcasters = 0, attached = 0;
    for (const p of this.#peers.values()) {
      if (p.role === "viewer") viewers++; else broadcasters++;
      if (p.connectionId) attached++;
    }
    return { peers: this.#peers.size, viewers, broadcasters, attached };
  }

  // ------------------------------------------------------------------ internals
  #wire(): void {
    if (this.#wired) return;
    this.#wired = true;
    this.streams.events.on("state", (s, _from, to) => {
      void this.#publish(`stream.${s.id}`, "session.state", { state: to });
      if (to === "LIVE") void this.#publish(`stream.${s.id}`, "session.started", { stream: this.streams.summary(s) });
    });
    this.streams.events.on("updated", (s, what) => {
      if (what === "viewers") {
        void this.#publish(`stream.${s.id}`, "presence.updated", { viewerCount: s.viewers.length, maxViewers: appConfig().stream.maxViewers });
        const b = this.#broadcasterOf(s.id);
        if (b?.connectionId) void this.#send(b, "presence.viewers", { viewers: this.#viewersOf(s.id).map((p) => ({ ...this.#view(p), connected: !!p.connectionId })), uploadBps: this.uploadEstimate(s) });
      } else {
        void this.#publish(`stream.${s.id}`, "stream.quality.changed", { profile: s.profile, media: s.media });
      }
    });
    this.streams.events.on("ended", (s) => {
      void (async () => {
        await this.#publish(`stream.${s.id}`, "session.ended", { reason: s.endReason, state: s.state });
        for (const p of [...this.#peers.values()]) if (p.sessionId === s.id) this.#forget(p);
        await ChannelPublisher.hub?.revoke({ channel: `stream.${s.id}` });
      })().catch((e: Error) => log("warn", "stream end notification failed", { streamId: s.id, error: e.message }));
    });
  }

  #remove(peer: Peer, why: "left" | "timeout" | "replaced"): void {
    if (!this.#peers.has(peer.id)) return;
    this.#forget(peer);
    const s = this.streams.get(peer.sessionId);
    if (peer.role === "viewer") {
      const b = this.#broadcasterOf(peer.sessionId);
      if (b?.connectionId) void this.#send(b, "peer.left", { peerId: peer.id });
      if (s) this.#syncViewers(s);
      log("info", "viewer left", { streamId: peer.sessionId, reason: why });
    } else {
      for (const v of this.#viewersOf(peer.sessionId)) if (v.connectionId) void this.#send(v, "peer.left", { peerId: peer.id });
      this.streams.broadcasterLost(peer.sessionId); // LIVE -> RECONNECTING (no-op otherwise): a new page has the window to resume
      log("info", "broadcaster left the signaling channel", { streamId: peer.sessionId, reason: why });
    }
    void ChannelPublisher.hub?.revoke({ channel: `peer.${peer.id}` });
  }

  #forget(peer: Peer): void {
    if (peer.detachTimer) clearTimeout(peer.detachTimer);
    peer.detachTimer = undefined;
    this.#peers.delete(peer.id);
    this.#lastStats.delete(peer.id);
    this.#byIdentity.delete(`${peer.sessionId}:${peer.userId}:${peer.role}`);
  }

  #syncViewers(s: StreamSession): void {
    if (isTerminal(s.state)) return;
    this.streams.setViewers(s.id, this.#viewersOf(s.id).filter((p) => p.connectionId).map((p) => ({ userId: p.userId, name: p.name })));
  }

  #peerOf(sessionId: string, connectionId: string): Peer | undefined {
    for (const p of this.#peers.values()) if (p.sessionId === sessionId && p.connectionId === connectionId) return p;
    return undefined;
  }

  #broadcasterOf(sessionId: string): Peer | undefined {
    for (const p of this.#peers.values()) if (p.sessionId === sessionId && p.role === "broadcaster") return p;
    return undefined;
  }

  #viewersOf(sessionId: string): Peer[] {
    return [...this.#peers.values()].filter((p) => p.sessionId === sessionId && p.role === "viewer");
  }

  #readyViewers(sessionId: string): PeerView[] {
    return this.#viewersOf(sessionId).filter((p) => p.ready && p.connectionId).map((p) => this.#view(p));
  }

  #view(p: Peer): PeerView {
    return { peerId: p.id, name: p.name, avatarUrl: p.avatarUrl };
  }

  #send(p: Peer, type: string, payload: unknown): Promise<void> {
    return this.#publish(`peer.${p.id}`, type, payload);
  }

  async #publish(channel: string, type: string, payload: unknown): Promise<void> {
    if (!ChannelPublisher.hub) return; // channels not attached (dry run)
    try {
      await this.publisher.publish(channel, type, payload);
    } catch (e) {
      log("debug", "channel publication failed", { type, error: (e as Error).message });
    }
  }
}
