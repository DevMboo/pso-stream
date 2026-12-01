import { ChannelPublisher } from "@pso/channels";
import { Controller, Get, RestController } from "@pso/http";
import { sessionStore } from "../../../shared/security/session-store";
import { DiscordService } from "../../discord/services/discord.service";
import { isWatchable } from "../../sessions/domain/stream-state";
import { StreamsService } from "../../sessions/services/streams.service";
import { SignalingService } from "../../signaling/services/signaling.service";

/**
 * Operational status for administrators (the framework's /health/live and /health/ready stay public for probes). Counters only: no
 * personal data, no media, no credential.
 */
@Controller()
@RestController("/system")
export class SystemController {
  constructor(private readonly streams: StreamsService, private readonly discord: DiscordService, private readonly signaling: SignalingService) {}

  @Get("/status")
  async status() {
    const mem = process.memoryUsage();
    const active = this.streams.active();
    const hub = ChannelPublisher.hub;
    return {
      uptimeSeconds: Math.round(process.uptime()),
      memory: { rssMb: Math.round(mem.rss / 1048576), heapUsedMb: Math.round(mem.heapUsed / 1048576) },
      streams: { active: active.length, live: active.filter((s) => isWatchable(s.state)).length, retained: this.streams.all().length, viewers: active.reduce((n, s) => n + s.viewers.length, 0) },
      webSessions: sessionStore.size,
      realtime: hub ? { connections: hub.connectionCount, ...pick(hub.metrics(), ["subscriptions", "deniedSubscriptions", "rateLimited", "slowConsumers", "invalidEvents"]) } : null,
      signaling: this.signaling.metrics(),
      discord: { status: this.discord.status, lastError: this.discord.lastError ?? null },
    };
  }
}

function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = o[k];
  return out;
}
