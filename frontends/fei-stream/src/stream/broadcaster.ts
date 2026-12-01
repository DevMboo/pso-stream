import type { IceConfig, PeerView } from "../app/types";
import type { Priority } from "./capture";
import { profileOf, type QualityProfileId } from "./quality";
import { newEpoch, type StreamSignaling } from "./signaling";

export interface ViewerLink {
  peerId: string;
  name: string;
  avatarUrl: string;
  state: RTCPeerConnectionState;
  relay: boolean | null;
}

interface PeerEntry {
  view: PeerView;
  pc: RTCPeerConnection;
  pending: RTCIceCandidateInit[];
  restarts: number;
  restartTimer: number | undefined;
  relay: boolean | null;
}

export interface BroadcastStats {
  /** sum of the video bitrate actually sent to every viewer (bits/s) */
  sentBps: number;
  width: number;
  height: number;
  fps: number;
  /** encoder-limited by CPU or bandwidth, as the browser reports it */
  limitation: string | null;
  /** frames per second the capture really delivers (before encoding); 0 when unknown */
  captureFps: number;
  /** video codec in use (e.g. "H264", "VP8") */
  codec: string | null;
  /** encoder implementation when the browser tells it, and whether it is hardware (power efficient) */
  encoder: string | null;
  hardware: boolean | null;
  /** does the browser report a hardware (power-efficient) H.264 encoder for this profile? null: not checked yet */
  gpuH264: boolean | null;
}

const MAX_RESTARTS = 4;

/**
 * Is there a hardware (power-efficient) H.264 encoder for this size and frame rate? On Windows this is the GPU's encoder (NVENC, AMF,
 * Quick Sync) through Media Foundation: it frees the CPU, which matters when the broadcaster is also running a game.
 */
async function hardwareH264(width: number, height: number, fps: number, bitrate: number): Promise<boolean> {
  const mc = (navigator as Navigator & { mediaCapabilities?: MediaCapabilities }).mediaCapabilities;
  if (!mc?.encodingInfo || typeof RTCRtpSender.getCapabilities !== "function") return false;
  try {
    const r = await mc.encodingInfo({ type: "webrtc", video: { contentType: "video/H264", width, height, framerate: fps, bitrate } } as unknown as MediaEncodingConfiguration);
    return r.supported && r.powerEfficient;
  } catch {
    return false;
  }
}

/**
 * The broadcaster side of the P2P mesh: one RTCPeerConnection per viewer, all fed by the same captured tracks (no re-encoding in
 * JavaScript: the browser encodes each connection). Only the broadcaster creates offers, so negotiation never collides. ICE
 * candidates that arrive before the answer are queued; a failed connection is restarted with an ICE restart (bounded).
 */
export class Broadcaster {
  readonly epoch = newEpoch();
  readonly #peers = new Map<string, PeerEntry>();
  #stream: MediaStream | null = null;
  #profile: QualityProfileId;
  #priority: Priority = "fluid";
  #hwH264: Promise<boolean> | undefined;
  #gpuH264: boolean | null = null;
  #statsTimer: number | undefined;
  #lastBytes = new Map<string, { bytes: number; at: number }>();

  private readonly signaling: StreamSignaling;
  private ice: IceConfig;
  private readonly onChange: (viewers: ViewerLink[]) => void;
  private readonly onStats: (s: BroadcastStats) => void;

  constructor(signaling: StreamSignaling, ice: IceConfig, profile: QualityProfileId, onChange: (viewers: ViewerLink[]) => void, onStats: (s: BroadcastStats) => void) {
    this.signaling = signaling;
    this.ice = ice;
    this.onChange = onChange;
    this.onStats = onStats;
    this.#profile = profile;
  }

  setIce(ice: IceConfig): void { this.ice = ice; }
  get stream(): MediaStream | null { return this.#stream; }

  /** Uses (or replaces) the captured stream; existing connections get the new tracks without a new offer when possible. */
  async setStream(stream: MediaStream): Promise<void> {
    const previous = this.#stream;
    this.#stream = stream;
    for (const [peerId, p] of this.#peers) {
      let renegotiate = false;
      for (const track of stream.getTracks()) {
        const sender = p.pc.getSenders().find((s) => s.track?.kind === track.kind || (s.track === null && kindOfSender(p.pc, s) === track.kind));
        if (sender) await sender.replaceTrack(track);
        else { p.pc.addTrack(track, stream); renegotiate = true; }
      }
      for (const sender of p.pc.getSenders()) {
        if (sender.track && !stream.getTracks().includes(sender.track)) await sender.replaceTrack(null);
      }
      if (renegotiate) await this.#preferCodecs(p.pc);
      await this.#applyEncoding(p.pc);
      if (renegotiate) await this.#offer(peerId, false);
    }
    if (previous && previous !== stream) previous.getTracks().forEach((t) => { if (!stream.getTracks().includes(t)) t.stop(); });
    this.#startStats();
  }

  async setProfile(profile: QualityProfileId): Promise<void> {
    if (profile !== this.#profile) this.#hwH264 = undefined; // the hardware check depends on size and frame rate
    this.#profile = profile;
    for (const p of this.#peers.values()) await this.#applyEncoding(p.pc);
  }

  /** What the encoder protects when resources are short (frame rate by default). Applied to every connection at once. */
  async setPriority(priority: Priority): Promise<void> {
    this.#priority = priority;
    for (const p of this.#peers.values()) await this.#applyEncoding(p.pc);
  }

  /** A viewer is ready: create its connection and offer. A viewer that already has a healthy connection is left alone. */
  async addViewer(view: PeerView): Promise<void> {
    const existing = this.#peers.get(view.peerId);
    if (existing && (existing.pc.connectionState === "connected" || existing.pc.connectionState === "connecting" || existing.pc.connectionState === "new")) return;
    if (existing) this.removeViewer(view.peerId);
    const pc = new RTCPeerConnection({ iceServers: this.ice.iceServers, iceTransportPolicy: this.ice.iceTransportPolicy, bundlePolicy: "max-bundle" });
    const entry: PeerEntry = { view, pc, pending: [], restarts: 0, restartTimer: undefined, relay: null };
    this.#peers.set(view.peerId, entry);
    if (this.#stream) for (const t of this.#stream.getTracks()) pc.addTrack(t, this.#stream);
    pc.onicecandidate = (ev) => {
      const c = ev.candidate;
      this.signaling.post("webrtc.ice-candidate", { to: view.peerId, epoch: this.epoch, candidate: c?.candidate ?? "", sdpMid: c?.sdpMid ?? null, sdpMLineIndex: c?.sdpMLineIndex ?? null, usernameFragment: c?.usernameFragment ?? null });
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === "connected") { entry.restarts = 0; clearTimeout(entry.restartTimer); }
      if (st === "failed") void this.restart(view.peerId);
      if (st === "disconnected") {
        clearTimeout(entry.restartTimer);
        entry.restartTimer = window.setTimeout(() => { if (pc.connectionState === "disconnected") void this.restart(view.peerId); }, 4000);
      }
      this.#emit();
    };
    await this.#preferCodecs(pc);
    await this.#applyEncoding(pc);
    await this.#offer(view.peerId, false);
    this.#emit();
  }

  removeViewer(peerId: string): void {
    const p = this.#peers.get(peerId);
    if (!p) return;
    clearTimeout(p.restartTimer);
    p.pc.onicecandidate = null;
    p.pc.onconnectionstatechange = null;
    p.pc.close();
    this.#peers.delete(peerId);
    this.#lastBytes.delete(peerId);
    this.#emit();
  }

  async onAnswer(from: string, epoch: string, sdp: string): Promise<void> {
    const p = this.#peers.get(from);
    if (!p || epoch !== this.epoch || p.pc.signalingState !== "have-local-offer") return;
    await p.pc.setRemoteDescription({ type: "answer", sdp });
    for (const c of p.pending.splice(0)) await p.pc.addIceCandidate(c).catch(() => undefined);
  }

  async onCandidate(from: string, epoch: string, c: RTCIceCandidateInit): Promise<void> {
    const p = this.#peers.get(from);
    if (!p || epoch !== this.epoch) return;
    if (!p.pc.remoteDescription) { p.pending.push(c); return; }
    await p.pc.addIceCandidate(c).catch(() => undefined);
  }

  /** ICE restart for one viewer (asked by the viewer or detected here), bounded so a dead peer is not retried forever. */
  async restart(peerId: string): Promise<void> {
    const p = this.#peers.get(peerId);
    if (!p || p.pc.signalingState === "closed") return;
    if (p.restarts >= MAX_RESTARTS) return;
    p.restarts++;
    await this.#offer(peerId, true);
  }

  async #offer(peerId: string, iceRestart: boolean): Promise<void> {
    const p = this.#peers.get(peerId);
    if (!p) return;
    try {
      const offer = await p.pc.createOffer(iceRestart ? { iceRestart: true } : {});
      await p.pc.setLocalDescription(offer);
      const r = await this.signaling.send("webrtc.offer", { to: peerId, epoch: this.epoch, sdp: p.pc.localDescription!.sdp });
      if (!r.ok && r.code === "unknown-peer") this.removeViewer(peerId);
    } catch {
      /* the next state change or restart request retries */
    }
  }

  /**
   * Puts H.264 first when the GPU can encode it (hardware), keeping every other codec after it so a viewer without H.264 still
   * negotiates VP8/VP9. Without a hardware encoder the browser's default order is kept. Applies to connections created from now on.
   */
  async #preferCodecs(pc: RTCPeerConnection): Promise<void> {
    const tx = pc.getTransceivers().find((t) => t.sender.track?.kind === "video" && t.currentDirection !== "stopped");
    if (!tx || typeof tx.setCodecPreferences !== "function") return;
    const prof = profileOf(this.#profile);
    this.#hwH264 ??= hardwareH264(prof.width, prof.height, prof.fps, prof.videoBitrate);
    this.#gpuH264 = await this.#hwH264;
    if (!this.#gpuH264) return;
    const codecs = RTCRtpSender.getCapabilities("video")?.codecs ?? [];
    const h264 = codecs.filter((c) => c.mimeType.toLowerCase() === "video/h264");
    if (h264.length === 0) return;
    try { tx.setCodecPreferences([...h264, ...codecs.filter((c) => c.mimeType.toLowerCase() !== "video/h264")]); } catch { /* keep the default order */ }
  }

  async #applyEncoding(pc: RTCPeerConnection): Promise<void> {
    const prof = profileOf(this.#profile);
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== "video") continue;
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      params.encodings[0]!.maxBitrate = prof.videoBitrate;
      params.encodings[0]!.maxFramerate = prof.fps;
      // fluid: under CPU or upload pressure the browser lowers the resolution and keeps the frame rate steady; sharp: the opposite
      (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference =
        this.#priority === "fluid" ? "maintain-framerate" : prof.fps >= 60 ? "balanced" : "maintain-resolution";
      try { await sender.setParameters(params); } catch { /* not supported before negotiation in some browsers: applied again later */ }
    }
  }

  #emit(): void {
    this.onChange([...this.#peers.values()].map((p) => ({ peerId: p.view.peerId, name: p.view.name, avatarUrl: p.view.avatarUrl, state: p.pc.connectionState, relay: p.relay })));
  }

  /** Light monitoring: one getStats() round every 2 s while broadcasting (no per-frame work). */
  #startStats(): void {
    if (this.#statsTimer) return;
    this.#statsTimer = window.setInterval(() => void this.#collect(), 2000);
  }

  async #collect(): Promise<void> {
    let sentBps = 0, width = 0, height = 0, fps = 0, captureFps = 0;
    let limitation: string | null = null;
    let codec: string | null = null, encoder: string | null = null, hardware: boolean | null = null;
    const now = performance.now();
    for (const [peerId, p] of this.#peers) {
      if (p.pc.connectionState !== "connected") continue;
      const report = await p.pc.getStats().catch(() => undefined);
      if (!report) continue;
      let bytes = 0;
      let pairId: string | undefined;
      report.forEach((s: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (s.type === "outbound-rtp" && s.kind === "video") {
          bytes += s.bytesSent ?? 0;
          width = s.frameWidth ?? width; height = s.frameHeight ?? height; fps = s.framesPerSecond ?? fps;
          if (s.qualityLimitationReason && s.qualityLimitationReason !== "none") limitation = s.qualityLimitationReason;
          if (s.encoderImplementation) encoder = s.encoderImplementation;
          if (typeof s.powerEfficientEncoder === "boolean") hardware = s.powerEfficientEncoder;
          if (s.codecId) { const c: any = report.get(s.codecId); if (c?.mimeType) codec = String(c.mimeType).replace(/^video\//i, ""); } // eslint-disable-line @typescript-eslint/no-explicit-any
        }
        if (s.type === "media-source" && s.kind === "video" && typeof s.framesPerSecond === "number") captureFps = s.framesPerSecond;
        if (s.type === "transport" && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
      });
      if (pairId) {
        const pair: any = report.get(pairId); // eslint-disable-line @typescript-eslint/no-explicit-any
        const local: any = pair ? report.get(pair.localCandidateId) : undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        const remote: any = pair ? report.get(pair.remoteCandidateId) : undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        p.relay = isRelay(local) || remote?.candidateType === "relay";
      }
      const last = this.#lastBytes.get(peerId);
      if (last && now > last.at) sentBps += ((bytes - last.bytes) * 8 * 1000) / (now - last.at);
      this.#lastBytes.set(peerId, { bytes, at: now });
    }
    this.onStats({ sentBps: Math.max(0, Math.round(sentBps)), width, height, fps, limitation, captureFps, codec, encoder, hardware, gpuH264: this.#gpuH264 });
    this.#emit();
  }

  /** Releases every connection, timer and track. */
  close(): void {
    clearInterval(this.#statsTimer);
    this.#statsTimer = undefined;
    for (const id of [...this.#peers.keys()]) this.removeViewer(id);
    this.#stream?.getTracks().forEach((t) => t.stop());
    this.#stream = null;
  }

  get connectionCount(): number {
    return this.#peers.size;
  }
}

function kindOfSender(pc: RTCPeerConnection, s: RTCRtpSender): string | undefined {
  return pc.getTransceivers().find((t) => t.sender === s)?.receiver.track.kind;
}

/** A local candidate obtained from a TURN allocation (Chrome may label it "prflx" when the relay address is translated). */
function isRelay(c: { candidateType?: string; relayProtocol?: string; url?: string } | undefined): boolean {
  return !!c && (c.candidateType === "relay" || !!c.relayProtocol || (typeof c.url === "string" && c.url.startsWith("turn")));
}
