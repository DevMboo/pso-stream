import WebSocket from "ws";

export interface ServerEvent { channel: string; type: string; payload: any }

/** A minimal PSO Channels protocol client (pso.channels.v1) over a real WebSocket, for integration tests. */
export class WsClient {
  readonly events: ServerEvent[] = [];
  readonly errors: Array<{ code: string }> = [];
  closeCode: number | undefined;
  #ws: WebSocket;
  #seq = 0;
  #pending = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>();
  #waiters: Array<{ pred: (e: ServerEvent) => boolean; resolve: (e: ServerEvent) => void }> = [];
  readonly opened: Promise<void>;
  rejectedStatus: number | undefined;

  constructor(url: string, origin?: string) {
    this.#ws = new WebSocket(url, "pso.channels.v1", origin ? { headers: { origin } } : {});
    this.opened = new Promise((resolve, reject) => {
      this.#ws.once("open", () => resolve());
      this.#ws.once("unexpected-response", (_req, res) => { this.rejectedStatus = res.statusCode; reject(new Error(`upgrade refused ${res.statusCode}`)); });
      this.#ws.once("error", reject);
    });
    this.#ws.on("message", (data) => {
      const m = JSON.parse(String(data));
      if (m.t === "ack") { this.#pending.get(m.id)?.resolve(m.result); this.#pending.delete(m.id); }
      else if (m.t === "error") {
        const p = m.id ? this.#pending.get(m.id) : undefined;
        if (p) { p.reject({ code: m.code }); this.#pending.delete(m.id); } else this.errors.push({ code: m.code });
      } else if (m.t === "event") {
        const e = { channel: m.channel, type: m.type, payload: m.payload };
        this.events.push(e);
        this.#waiters = this.#waiters.filter((w) => (w.pred(e) ? (w.resolve(e), false) : true));
      }
    });
    this.#ws.on("close", (code) => { this.closeCode = code; for (const p of this.#pending.values()) p.reject({ code: "closed" }); this.#pending.clear(); });
  }

  #request(frame: Record<string, unknown>, timeoutMs = 3000): Promise<any> {
    const id = `c${++this.#seq}`;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.#pending.delete(id); reject({ code: "timeout" }); }, timeoutMs);
      this.#pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.#ws.send(JSON.stringify({ v: 1, id, ...frame }));
    });
  }

  auth(token: string) { return this.#request({ t: "auth", token }); }
  subscribe(channel: string) { return this.#request({ t: "subscribe", channel }); }
  unsubscribe(channel: string) { return this.#request({ t: "unsubscribe", channel }); }
  send(channel: string, event: string, payload: unknown) { return this.#request({ t: "event", channel, event, payload }); }
  raw(text: string) { this.#ws.send(text); }

  waitFor(pred: (e: ServerEvent) => boolean, timeoutMs = 3000): Promise<ServerEvent> {
    const hit = this.events.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve: (e: ServerEvent) => { clearTimeout(t); resolve(e); } };
      const t = setTimeout(() => { this.#waiters = this.#waiters.filter((x) => x !== w); reject(new Error("event not received")); }, timeoutMs);
      this.#waiters.push(w);
    });
  }

  waitClose(timeoutMs = 3000): Promise<number> {
    if (this.closeCode !== undefined) return Promise.resolve(this.closeCode);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("not closed")), timeoutMs);
      this.#ws.once("close", (code) => { clearTimeout(t); resolve(code); });
    });
  }

  terminate() { this.#ws.terminate(); }
  close() { this.#ws.close(); }
}
