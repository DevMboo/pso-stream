import { Body, Controller, Delete, Get, HttpError, log, Param, Post, RestController, created, withStatus } from "@pso/http";
import { CurrentPrincipal } from "@pso/security";
import type { Principal } from "@pso/security";
import { appConfig } from "../../../.app/configs/app.config";
import { OPAQUE_ID } from "../../../shared/security/crypto";
import { isAdmin } from "../../../shared/security/grants";
import { sessionStore } from "../../../shared/security/session-store";
import { DiscordService } from "../../discord/services/discord.service";
import { accessContextFor } from "../../sessions/domain/access-context";
import { decideAccess } from "../../sessions/domain/access-policy";
import { StreamError } from "../../sessions/domain/stream-registry";
import { isActive, isWatchable } from "../../sessions/domain/stream-state";
import { StreamsService } from "../../sessions/services/streams.service";
import { ClaimStreamDto, CreateStreamDto } from "../dto/request/stream-requests.dto";

const ID = { type: "string", pattern: OPAQUE_ID } as const;

const STATUS: Record<string, number> = {
  "not-found": 404, "not-owner": 403, ended: 410, "invalid-token": 403, "token-expired": 410, "token-used": 409, "invalid-state": 409, "user-limit": 409, "global-limit": 409,
};

function toHttp(e: unknown): never {
  if (e instanceof StreamError) throw new HttpError(STATUS[e.code] ?? 400, e.code);
  throw e;
}

/** The HTTP API of streams (sessions module owns the state; this controller only checks, translates and answers). */
@Controller()
@RestController("/streams")
export class StreamsController {
  constructor(private readonly streams: StreamsService, private readonly discord: DiscordService) {}

  /** Live streams (and the caller's own active one), for the home page. */
  @Get("/")
  async list(@CurrentPrincipal() p: Principal) {
    const visible = this.streams.all().filter((s) => isWatchable(s.state) || (s.owner.id === p.subject && isActive(s.state)));
    visible.sort((a, b) => (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));
    return { streams: visible.map((s) => this.streams.summary(s)), discord: this.discord.status };
  }

  /** One stream and what the caller may do with it (the same rule the real-time channel applies). */
  @Get("/:id")
  async get(@Param("id", ID) id: string, @CurrentPrincipal() p: Principal) {
    const s = this.streams.get(id);
    if (!s) throw new HttpError(404, "not_found");
    const access = decideAccess(s, p, accessContextFor(this.discord.voiceOf(p.subject), appConfig().stream));
    return { stream: this.streams.summary(s), access };
  }

  /** Starts a stream from the web page; the creator is also its broadcaster, so it is claimed at once. */
  @Post("/")
  async create(@Body(CreateStreamDto) dto: CreateStreamDto, @CurrentPrincipal() p: Principal) {
    const cfg = appConfig();
    const voice = this.discord.voiceOf(p.subject);
    if (voice === undefined) throw new HttpError(503, "discord-unavailable", { detail: "The Discord bot is not connected, so your voice channel cannot be checked." });
    if (voice === null) throw new HttpError(409, "not-in-voice-channel", { detail: "Join a voice channel of the server first." });
    const existing = this.streams.activeByOwner(p.subject);
    if (existing?.state === "CREATED") this.streams.end(existing.id, "broadcaster", p.subject);
    else if (existing) throw new HttpError(409, "user-limit", { detail: existing.id });
    // the broadcaster's name and avatar come from their server-side web session, never from the request
    const owner = sessionStore.profileOf(p.subject);
    if (!owner) throw new HttpError(401, "unauthorized");
    try {
      const { session, launchToken } = this.streams.create({ owner, guildId: cfg.discord.guildId, voiceChannelId: voice.channelId, voiceChannelName: voice.channelName, ...(dto.profile ? { profile: dto.profile as never } : {}) });
      this.streams.claim(session.id, p.subject, launchToken);
      return created({ stream: this.streams.summary(session) }, `/streams/${session.id}`);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** The broadcaster opened the private link: single-use token, owner only. */
  @Post("/:id/claim")
  async claim(@Param("id", ID) id: string, @Body(ClaimStreamDto) dto: ClaimStreamDto, @CurrentPrincipal() p: Principal) {
    try {
      const s = this.streams.claim(id, p.subject, dto.token);
      return withStatus(200, { stream: this.streams.summary(s) });
    } catch (e) {
      if (e instanceof StreamError && (e.code === "not-owner" || e.code === "invalid-token" || e.code === "token-used")) log("warn", "broadcast link refused", { streamId: id, user: p.subject, reason: e.code });
      return toHttp(e);
    }
  }

  /** Ends a stream: its broadcaster, or an administrator. Idempotent. */
  @Delete("/:id")
  async end(@Param("id", ID) id: string, @CurrentPrincipal() p: Principal) {
    const s = this.streams.get(id);
    if (!s) throw new HttpError(404, "not_found");
    const admin = isAdmin(p);
    if (s.owner.id !== p.subject && !admin) {
      log("warn", "attempt to end another member's stream refused", { streamId: id, user: p.subject });
      throw new HttpError(403, "forbidden");
    }
    const ended = this.streams.end(id, s.owner.id === p.subject ? "broadcaster" : "admin", p.subject);
    return { ended, stream: this.streams.summary(s) };
  }
}
