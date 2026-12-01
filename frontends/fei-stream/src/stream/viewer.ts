import type { IceConfig } from "../app/types";
import type { StreamSignaling } from "./signaling";

/** Target playout buffer of the received tracks (ms): steadier frame pacing for a small, constant delay. */
const JITTER_BUFFER_MS = 150;

export interface ViewStats {
  width: number;
  height: number;
  fps: number;
  bitrateBps: number;
  relay: boolean | null;
  packetsLost: number;
  /** audio actually arriving from the broadcaster (bits/s); 0 when the stream has no sound */
  audioBps: number;
  /** frames dropped by the decoder/renderer and video freezes since the start (smoothness diagnostics) */
  framesDropped: number;
  freezes: number;
  /** network jitter (ms) and decoder implementation, when the browser tells them */
  jitterMs: number;
  decoder: string | null;
}

/**
 * The viewer side: one RTCPeerConnection to the broadcaster. Offers come from the broadcaster; a new `epoch` (the broadcaster reloaded
 * its page) replaces the connection. Candidates that arrive before the offer are queued. When the connection fails the viewer asks the
 * broadcaster for an ICE restart (bounded and spaced), without blocking the interface.
 */
export class Viewer {
  #pc: RTCPeerConnection | null = null;
  #epoch: string | null = null;
  #from: string | null = null;
  #pending: Array<{ epoch: string; c: RTCIceCandidateInit }> = [];
  #restartTimer: number | undefined;
  #restarts = 0;
  #statsTimer: number | undefined;
  #last: { bytes: number; audio: number; at: number } | null = null;
  #stream = new MediaStream();

  private readonly signaling: StreamSignaling;
  private ice: IceConfig;
  private readonly onMedia: (s: MediaStream) => void;
  private readonly onState: (s: RTCPeerConnectionState | "waiting") => void;
  private readonly onStats: (s: ViewStats) => void;

  constructor(signaling: StreamSignaling, ice: IceConfig, onMedia: (s: MediaStream) => void, onState: (s: RTCPeerConnectionState | "waiting") => void, onStats: (s: ViewStats) => void) {
    this.signaling = signaling;
    this.ice = ice;
    this.onMedia = onMedia;
    this.onState = onState;
    this.onStats = onStats;
  }

  setIce(ice: IceConfig): void { this.ice = ice; }

  async onOffer(from: string, epoch: string, sdp: string): Promise<void> {
    if (!this.#pc || this.#epoch !== epoch || this.#from !== from) this.#reset(from, epoch);
    const pc = this.#pc!;
    await pc.setRemoteDescription({ type: "offer", sdp });
    for (const p of this.#pending.splice(0)) if (p.epoch === epoch) await pc.addIceCandidate(p.c).catch(() => undefined);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.signaling.send("webrtc.answer", { to: from, epoch, sdp: pc.localDescription!.sdp });
  }

  async onCandidate(from: string, epoch: string, c: RTCIceCandidateInit): Promise<void> {
    if (!this.#pc || this.#epoch !== epoch || this.#from !== from || !this.#pc.remoteDescription) {
      if (this.#pending.length < 200) this.#pending.push({ epoch, c });
      return;
    }
    await this.#pc.addIceCandidate(c).catch(() => undefined);
  }

  /** The broadcaster went away (left, replaced or reconnecting with a new page): drop the connection and wait for a new offer. */
  broadcasterGone(): void {
    this.#closePc();
    this.onState("waiting");
  }

  #reset(from: string, epoch: string): void {
    this.#closePc();
    this.#from = from;
    this.#epoch = epoch;
    this.#restarts = 0;
    const pc = new RTCPeerConnection({ iceServers: this.ice.iceServers, iceTransportPolicy: this.ice.iceTransportPolicy, bundlePolicy: "max-bundle" });
    this.#pc = pc;
    this.#stream = new MediaStream();
    pc.ontrack = (ev) => {
      // a small playout buffer (Chromium) absorbs network jitter so frames are shown at a steady pace, at ~150 ms of extra delay
      const r = ev.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null };
      if ("jitterBufferTarget" in r) { try { r.jitterBufferTarget = JITTER_BUFFER_MS; } catch { /* not supported */ } }
      this.#stream.addTrack(ev.track);
      ev.track.onended = () => this.#stream.removeTrack(ev.track);
      this.onMedia(this.#stream);
    };
    pc.onicecandidate = (ev) => {
      const c = ev.candidate;
      this.signaling.post("webrtc.ice-candidate", { to: from, epoch, candidate: c?.candidate ?? "", sdpMid: c?.sdpMid ?? null, sdpMLineIndex: c?.sdpMLineIndex ?? null, usernameFragment: c?.usernameFragment ?? null });
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      this.onState(st);
      if (st === "connected") { this.#restarts = 0; clearTimeout(this.#restartTimer); this.#startStats(); }
      if (st === "failed") this.#askRestart(0);
      if (st === "disconnected") this.#askRestart(4000);
    };
    this.onState("connecting");
  }

  #askRestart(delayMs: number): void {
    clearTimeout(this.#restartTimer);
    if (this.#restarts >= 4 || !this.#from) return;
    this.#restartTimer = window.setTimeout(() => {
      const pc = this.#pc;
      if (!pc || pc.connectionState === "connected" || !this.#from) return;
      this.#restarts++;
      this.signaling.post("webrtc.restart", { to: this.#from });
      this.#askRestart(5000 * this.#restarts); // try again later if the restart did not help
    }, delayMs);
  }

  #startStats(): void {
    if (this.#statsTimer) return;
    this.#statsTimer = window.setInterval(() => void this.#collect(), 2000);
  }

  async #collect(): Promise<void> {
    const pc = this.#pc;
    if (!pc || pc.connectionState !== "connected") return;
    const report = await pc.getStats().catch(() => undefined);
    if (!report) return;
    let width = 0, height = 0, fps = 0, bytes = 0, lost = 0, audio = 0, framesDropped = 0, freezes = 0, jitterMs = 0;
    let decoder: string | null = null;
    let relay: boolean | null = null;
    report.forEach((s: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (s.type === "inbound-rtp" && s.kind === "video") {
        width = s.frameWidth ?? 0; height = s.frameHeight ?? 0; fps = s.framesPerSecond ?? 0; bytes = s.bytesReceived ?? 0; lost = s.packetsLost ?? 0;
        framesDropped = s.framesDropped ?? 0; freezes = s.freezeCount ?? 0; jitterMs = Math.round((s.jitter ?? 0) * 1000); decoder = s.decoderImplementation ?? null;
      }
      if (s.type === "inbound-rtp" && s.kind === "audio") audio = s.bytesReceived ?? 0;
      if (s.type === "transport" && s.selectedCandidatePairId) {
        const pair: any = report.get(s.selectedCandidatePairId); // eslint-disable-line @typescript-eslint/no-explicit-any
        const local: any = pair ? report.get(pair.localCandidateId) : undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        const remote: any = pair ? report.get(pair.remoteCandidateId) : undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        relay = isRelay(local) || remote?.candidateType === "relay";
      }
    });
    const now = performance.now();
    const dt = this.#last && now > this.#last.at ? now - this.#last.at : 0;
    const bitrateBps = dt ? ((bytes - this.#last!.bytes) * 8 * 1000) / dt : 0;
    const audioBps = dt ? ((audio - this.#last!.audio) * 8 * 1000) / dt : 0;
    this.#last = { bytes, audio, at: now };
    this.onStats({ width, height, fps, bitrateBps: Math.max(0, Math.round(bitrateBps)), relay, packetsLost: lost, audioBps: Math.max(0, Math.round(audioBps)), framesDropped, freezes, jitterMs, decoder });
  }

  #closePc(): void {
    clearTimeout(this.#restartTimer);
    clearInterval(this.#statsTimer);
    this.#statsTimer = undefined;
    this.#last = null;
    if (this.#pc) {
      this.#pc.ontrack = null;
      this.#pc.onicecandidate = null;
      this.#pc.onconnectionstatechange = null;
      this.#pc.close();
    }
    this.#pc = null;
    this.#stream.getTracks().forEach((t) => this.#stream.removeTrack(t));
    this.#pending = [];
  }

  close(): void {
    this.#closePc();
  }

  get connected(): boolean {
    return this.#pc?.connectionState === "connected";
  }
}

/** A local candidate obtained from a TURN allocation (Chrome may label it "prflx" when the relay address is translated). */
function isRelay(c: { candidateType?: string; relayProtocol?: string; url?: string } | undefined): boolean {
  return !!c && (c.candidateType === "relay" || !!c.relayProtocol || (typeof c.url === "string" && c.url.startsWith("turn")));
}
