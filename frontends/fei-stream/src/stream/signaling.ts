import { channels } from "../app/channels";
import type { CommandResult, JoinResult } from "../app/types";

export interface SignalEvent {
  type: string;
  channel: string;
  payload: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface SignalingHandlers {
  /** joined (first time or again after a reconnection) */
  onJoined(result: JoinResult, rejoin: boolean): void | Promise<void>;
  onJoinRefused(code: string): void;
  /** events of the stream channel (session.*, presence.*, stream.*) */
  onStreamEvent(e: SignalEvent): void;
  /** events addressed to this peer (webrtc.*, peer.*, presence.viewers, session.error) */
  onPeerEvent(e: SignalEvent): void;
  onConnection(state: "connecting" | "connected" | "reconnecting" | "closed" | "idle"): void;
  onError(code: string): void;
}

/**
 * Signaling over PSO Channels: subscribe to `stream.<id>`, `session.join`, subscribe to the private `peer.<peerId>` inbox. After a
 * reconnection the client SDK re-subscribes to the stream channel; when that succeeds the page joins again (the server resumes the same
 * peer within the reconnection window) and re-subscribes to its inbox. Media never goes through here: only control messages.
 */
export class StreamSignaling {
  readonly #channel: string;
  #streamSub: { unsubscribe(): void } | undefined;
  #peerSub: { unsubscribe(): void } | undefined;
  #peerId: string | null = null;
  #joins = 0;
  #closed = false;
  #offState: (() => void) | undefined;

  readonly sessionId: string;
  private readonly h: SignalingHandlers;

  constructor(sessionId: string, h: SignalingHandlers) {
    this.sessionId = sessionId;
    this.h = h;
    this.#channel = `stream.${sessionId}`;
  }

  get peerId(): string | null {
    return this.#peerId;
  }

  start(): void {
    const ch = channels();
    this.#offState = ch.onStateChange((s) => this.h.onConnection(s));
    this.h.onConnection(ch.state);
    this.#streamSub = ch.subscribe(this.#channel, {
      onEvent: (e) => this.h.onStreamEvent(e),
      onSubscribed: (ok) => { if (ok) void this.#join(); },
      onError: (err) => { if (!this.#closed) this.h.onError(err.code); },
    });
  }

  async #join(): Promise<void> {
    if (this.#closed) return;
    let r: JoinResult | { ok: false; code: string };
    try {
      r = (await channels().send(this.#channel, "session.join", { client: "fei-stream" })) as JoinResult | { ok: false; code: string };
    } catch (e) {
      this.h.onError((e as { code?: string }).code ?? "PSO_CHANNEL_UNAVAILABLE");
      return;
    }
    if (!r.ok) { this.h.onJoinRefused(r.code); return; }
    const rejoin = this.#joins++ > 0;
    if (this.#peerId !== r.peerId || !this.#peerSub) {
      this.#peerSub?.unsubscribe();
      this.#peerId = r.peerId;
      this.#peerSub = channels().subscribe(`peer.${r.peerId}`, {
        onEvent: (e) => this.h.onPeerEvent(e),
        onError: () => { /* refused while reconnecting: re-subscribed after the next join */ this.#peerSub = undefined; },
      });
    }
    await this.h.onJoined(r, rejoin);
  }

  send<T extends object = object>(event: string, payload: object): Promise<CommandResult<T>> {
    return channels().send(this.#channel, event, payload) as Promise<CommandResult<T>>;
  }

  /** Fire-and-forget variant for high-rate messages (ICE candidates); failures are reported, never thrown. */
  post(event: string, payload: object): void {
    void this.send(event, payload).then((r) => { if (!r.ok) this.h.onError(r.code); }).catch((e: { code?: string }) => this.h.onError(e.code ?? "PSO_CHANNEL_UNAVAILABLE"));
  }

  async stop(sendLeave: boolean): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (sendLeave) { try { await this.send("session.leave", { reason: "user" }); } catch { /* gone already */ } }
    this.#peerSub?.unsubscribe();
    this.#streamSub?.unsubscribe();
    this.#offState?.();
  }
}

export const newEpoch = (): string => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
