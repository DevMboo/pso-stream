import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Injectable, log } from "@pso/http";
import { appConfig } from "../../../.app/configs/app.config";
import type { StreamSession } from "../../sessions/domain/stream-session";
import { isTerminal } from "../../sessions/domain/stream-state";
import { StreamsService } from "../../sessions/services/streams.service";
import { endedAnnouncement, liveAnnouncement, staleAnnouncement } from "../views/stream-views";
import { DiscordService } from "./discord.service";

/** What is persisted about an announcement that is still showing a live stream (no media, no personal data beyond the name shown). */
interface PersistedAnnouncement {
  sessionId: string;
  channelId: string;
  messageId: string;
  ownerName: string;
  voiceChannelId: string;
  startedAt: number;
}

/**
 * Publishes and maintains the announcement of each stream in the authorized text channel.
 *  - a stream of a closed voice channel is announced in that voice channel's chat (never in the public channel);
 *  - published only when the stream is LIVE (a capture is active), never while waiting for the screen to be authorized;
 *  - edits are coalesced: at most one per STREAM_ANNOUNCE_MIN_INTERVAL_SECONDS per message (no per-second updates; discord.js also
 *    queues around Discord's rate limits);
 *  - when the stream ends the message is edited at once to "Transmissão encerrada" and the button is removed.
 *
 * Minimal local persistence (justified by the mission's reconciliation requirement): the IDs of messages that currently show a live
 * stream are kept in <APP_DATA_DIR>/announcements.json, so after a crash or restart those messages are corrected to "encerrada".
 * Nothing else is stored.
 */
@Injectable()
export class AnnouncerService {
  readonly #pendingEdits = new Map<string, NodeJS.Timeout>();
  readonly #lastEditAt = new Map<string, number>();
  readonly #publishing = new Map<string, Promise<void>>();
  readonly #inflight = new Set<Promise<unknown>>();
  readonly #file: string;
  #attached = false;

  constructor(private readonly streams: StreamsService, private readonly discord: DiscordService) {
    this.#file = resolve(appConfig().dataDir, "announcements.json");
  }

  attach(): void {
    if (this.#attached) return;
    this.#attached = true;
    this.streams.events.on("state", (s, from, to) => {
      if (to === "LIVE" && !s.announcement && !this.#publishing.has(s.id)) this.#track(this.#publish(s));
      else if ((to === "LIVE" && from === "RECONNECTING") || to === "RECONNECTING") this.#schedule(s);
    });
    this.streams.events.on("updated", (s) => this.#schedule(s));
    this.streams.events.on("ended", (s) => this.#track(this.#finalize(s)));
    this.discord.onBotReady(async () => { await this.reconcile(); });
  }

  // ------------------------------------------------------------------ publication
  async #publish(s: StreamSession): Promise<void> {
    const job = (async () => {
      if (!this.discord.ready) {
        log("warn", "stream is live but the Discord bot is not connected; no announcement was published", { streamId: s.id });
        return;
      }
      const cfg = appConfig();
      try {
        // a stream of a closed voice channel is never announced in the public channel: it goes to the voice channel's own chat, which
        // only members with access to that channel can read
        const isPrivate = this.discord.channelIsPrivate(s.voiceChannelId) ?? s.privateChannel;
        this.streams.setPrivateChannel(s.id, isPrivate);
        const target = isPrivate ? s.voiceChannelId : cfg.discord.announcementChannelId;
        const ref = await this.discord.send(target, liveAnnouncement(s, cfg.publicUrl, cfg.stream.maxViewers));
        this.streams.setAnnouncement(s.id, ref);
        this.#lastEditAt.set(s.id, Date.now());
        this.#persistAdd({ sessionId: s.id, channelId: ref.channelId, messageId: ref.messageId, ownerName: s.owner.displayName, voiceChannelId: s.voiceChannelId, startedAt: s.startedAt ?? s.createdAt });
        log("info", "stream announced on Discord", { streamId: s.id, channel: ref.channelId, privateChannel: isPrivate });
        if (isTerminal(s.state)) await this.#finalize(s); // ended while the message was being sent
      } catch (e) {
        log("error", "stream announcement failed", { streamId: s.id, error: (e as Error).message });
      }
    })();
    this.#publishing.set(s.id, job);
    try { await job; } finally { this.#publishing.delete(s.id); }
  }

  #schedule(s: StreamSession): void {
    if (!s.announcement || isTerminal(s.state) || this.#pendingEdits.has(s.id)) return;
    const min = appConfig().stream.announceMinIntervalSeconds * 1000;
    const wait = Math.max(0, (this.#lastEditAt.get(s.id) ?? 0) + min - Date.now());
    const t = setTimeout(() => {
      this.#pendingEdits.delete(s.id);
      this.#track(this.#editLive(s));
    }, wait);
    t.unref();
    this.#pendingEdits.set(s.id, t);
  }

  async #editLive(s: StreamSession): Promise<void> {
    if (!s.announcement || isTerminal(s.state) || !this.discord.ready) return;
    const cfg = appConfig();
    this.#lastEditAt.set(s.id, Date.now());
    try {
      await this.discord.edit(s.announcement, liveAnnouncement(s, cfg.publicUrl, cfg.stream.maxViewers));
    } catch (e) {
      log("warn", "stream announcement update failed", { streamId: s.id, error: (e as Error).message });
    }
  }

  async #finalize(s: StreamSession): Promise<void> {
    const pending = this.#pendingEdits.get(s.id);
    if (pending) clearTimeout(pending);
    this.#pendingEdits.delete(s.id);
    const inProgress = this.#publishing.get(s.id);
    if (inProgress && !s.announcement) { await inProgress; return; } // #publish finalizes after sending
    if (!s.announcement) return;
    try {
      await this.discord.edit(s.announcement, endedAnnouncement(s));
      this.#persistRemove(s.id);
      log("info", "stream announcement marked as ended", { streamId: s.id });
    } catch (e) {
      log("warn", "could not mark the announcement as ended; it will be corrected at the next start", { streamId: s.id, error: (e as Error).message });
    } finally {
      this.#lastEditAt.delete(s.id);
    }
  }

  /** Corrects messages that a previous run left showing a live stream. */
  async reconcile(): Promise<number> {
    const stale = this.#persistRead().filter((a) => !this.streams.get(a.sessionId) || isTerminal(this.streams.get(a.sessionId)!.state));
    let fixed = 0;
    for (const a of stale) {
      try {
        await this.discord.edit({ channelId: a.channelId, messageId: a.messageId }, staleAnnouncement(a.ownerName, a.voiceChannelId, a.startedAt));
        fixed++;
      } catch (e) {
        log("warn", "stale announcement could not be corrected (deleted message or missing permission); forgetting it", { error: (e as Error).message });
      }
      this.#persistRemove(a.sessionId);
    }
    if (stale.length) log("info", "stale stream announcements reconciled", { corrected: fixed, total: stale.length });
    return fixed;
  }

  /** Waits (bounded) for announcement work in progress: used during shutdown so final edits reach Discord. */
  async flush(timeoutMs = 5000): Promise<void> {
    for (const t of this.#pendingEdits.values()) clearTimeout(t);
    this.#pendingEdits.clear();
    const all = Promise.allSettled([...this.#inflight]);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise((r) => { timer = setTimeout(r, timeoutMs); timer.unref(); })]);
    if (timer) clearTimeout(timer);
  }

  #track<T>(p: Promise<T>): void {
    this.#inflight.add(p);
    void p.finally(() => this.#inflight.delete(p));
  }

  // ------------------------------------------------------------------ persistence (IDs only)
  #persistRead(): PersistedAnnouncement[] {
    try {
      const data = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
      return Array.isArray(data) ? data.filter((x): x is PersistedAnnouncement => typeof x?.sessionId === "string" && typeof x?.channelId === "string" && typeof x?.messageId === "string").slice(0, 100) : [];
    } catch {
      return [];
    }
  }

  #persistWrite(list: PersistedAnnouncement[]): void {
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      const tmp = `${this.#file}.tmp`;
      writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
      renameSync(tmp, this.#file);
    } catch (e) {
      log("warn", "could not write the announcement index", { error: (e as Error).message });
    }
  }

  #persistAdd(a: PersistedAnnouncement): void {
    this.#persistWrite([...this.#persistRead().filter((x) => x.sessionId !== a.sessionId), a]);
  }

  #persistRemove(sessionId: string): void {
    const list = this.#persistRead();
    const next = list.filter((x) => x.sessionId !== sessionId);
    if (next.length !== list.length) this.#persistWrite(next);
  }
}
