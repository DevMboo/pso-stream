import { Injectable, log } from "@pso/http";
import { appConfig, type AppConfig } from "../../../.app/configs/app.config";
import { DisabledDriver, type BotDriver, type BotHandlers, type BotStatus, type MessageRef, type MessageView, type VoiceInfo } from "../driver/bot-driver";
import { DiscordJsDriver } from "../driver/discordjs-driver";

type DriverFactory = (cfg: AppConfig) => BotDriver;

const defaultFactory: DriverFactory = (cfg) =>
  cfg.discord.botMode === "disabled"
    ? new DisabledDriver()
    : new DiscordJsDriver({ token: cfg.discord.botToken, clientId: cfg.discord.clientId, guildId: cfg.discord.guildId });

/**
 * The Discord integration of the application: the bot's lifecycle (started by DiscordLifecycleHook without blocking the HTTP server),
 * guild member and voice lookups for authorization, and message publication. Exported by the discord module.
 */
@Injectable()
export class DiscordService {
  /** Test seam: integration tests replace the driver before the application starts. Never changed by application code. */
  static driverFactory: DriverFactory = defaultFactory;

  readonly driver: BotDriver;
  readonly #memberCache = new Map<string, { roles: readonly string[] | null; at: number }>();
  readonly #channelAccessCache = new Map<string, { allowed: boolean; at: number }>();
  #starting: Promise<void> | undefined;
  readonly #readyListeners: Array<() => void | Promise<void>> = [];

  constructor() {
    this.driver = DiscordService.driverFactory(appConfig());
  }

  get status(): BotStatus {
    return this.driver.status;
  }

  get lastError(): string | undefined {
    return this.driver.lastError;
  }

  get ready(): boolean {
    return this.driver.status === "ready";
  }

  onBotReady(fn: () => void | Promise<void>): void {
    this.#readyListeners.push(fn);
  }

  /** Starts the bot in the background. Never throws: a failure is logged with the fix and reported by /system/status. */
  start(onCommand: BotHandlers["onCommand"]): void {
    if (this.#starting) return;
    log("info", "discord bot connecting");
    this.#starting = this.driver
      .start({
        onCommand,
        onReady: async () => {
          log("info", "discord bot ready", { guild: appConfig().discord.guildId });
          for (const fn of this.#readyListeners) {
            try { await fn(); } catch (e) { log("error", "discord ready listener failed", { error: (e as Error).message }); }
          }
        },
      })
      .catch((e: Error) => {
        log("error", "discord bot could not start; the web application keeps running without Discord commands and announcements", { error: e.message });
      });
  }

  /** Waits for a start in progress (tests and shutdown). */
  async settled(): Promise<void> {
    await this.#starting;
  }

  voiceOf(userId: string): VoiceInfo | null | undefined {
    return this.driver.voiceOf(userId);
  }

  /** Is the voice channel closed to @everyone right now? undefined when the bot cannot tell. */
  channelIsPrivate(channelId: string): boolean | undefined {
    return this.driver.channelIsPrivate(channelId);
  }

  /**
   * May this member see a stream held in a voice channel? Streams of open channels are visible to every member; streams of closed
   * channels only to members Discord lets see and join that channel. Fails closed: unknown means no. Positive and negative answers
   * are cached for 30 s (channel permissions change rarely; the home page polls).
   */
  async canSeeChannel(userId: string, channelId: string, privateAtCreation: boolean): Promise<boolean> {
    const isPrivate = this.driver.channelIsPrivate(channelId) ?? privateAtCreation;
    if (!isPrivate) return true;
    if (this.driver.voiceOf(userId)?.channelId === channelId) return true; // inside the channel: obviously has access
    const key = `${userId}:${channelId}`;
    const hit = this.#channelAccessCache.get(key);
    if (hit && Date.now() - hit.at < 30_000) return hit.allowed;
    const allowed = await this.driver.canAccessChannel(userId, channelId);
    if (allowed === undefined) return false;
    if (this.#channelAccessCache.size > 5000) this.#channelAccessCache.clear();
    this.#channelAccessCache.set(key, { allowed, at: Date.now() });
    return allowed;
  }

  /**
   * Current role IDs of a guild member through the bot (official API), cached for SESSION_MEMBERSHIP_RECHECK_SECONDS.
   * null: not a member. undefined: unknown (bot not connected or Discord unavailable).
   */
  async memberRoles(userId: string): Promise<readonly string[] | null | undefined> {
    const ttl = appConfig().session.membershipRecheckSeconds * 1000;
    const hit = this.#memberCache.get(userId);
    if (hit && Date.now() - hit.at < ttl) return hit.roles;
    const roles = await this.driver.fetchMemberRoles(userId);
    if (roles !== undefined) {
      if (this.#memberCache.size > 2000) this.#memberCache.clear();
      this.#memberCache.set(userId, { roles, at: Date.now() });
    }
    return roles;
  }

  send(channelId: string, view: MessageView): Promise<MessageRef> {
    return this.driver.send(channelId, view);
  }

  edit(ref: MessageRef, view: MessageView): Promise<void> {
    return this.driver.edit(ref, view);
  }

  async stop(): Promise<void> {
    try {
      await this.driver.stop();
      log("info", "discord bot disconnected");
    } catch (e) {
      log("warn", "discord bot did not disconnect cleanly", { error: (e as Error).message });
    }
    this.#memberCache.clear();
    this.#channelAccessCache.clear();
  }
}
