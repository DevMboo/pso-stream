import { Injectable } from "@pso/http";
import type { Principal } from "@pso/security";
import { appConfig } from "../../../.app/configs/app.config";
import { DiscordService } from "../../discord/services/discord.service";
import { resolveAccessContext } from "../../sessions/domain/access-context";
import { decideAccess } from "../../sessions/domain/access-policy";
import { StreamsService } from "../../sessions/services/streams.service";

/**
 * Who may subscribe to `stream.<sessionId>`: exactly the members the stream access policy allows (its broadcaster, or an authorized
 * viewer: guild member with the watch scope who can see the stream's voice channel, in the same voice channel when required, within the viewer limit). Closed otherwise,
 * including for sessions that do not exist or have ended.
 */
@Injectable()
export class StreamAccess {
  constructor(private readonly streams: StreamsService, private readonly discord: DiscordService) {}

  async canSubscribe(user: Principal | null, resource: { sessionId: string }): Promise<boolean> {
    if (!user) return false;
    const s = this.streams.get(resource.sessionId);
    return decideAccess(s, user, await resolveAccessContext(this.discord, s, user.subject, appConfig().stream)).allowed;
  }
}
