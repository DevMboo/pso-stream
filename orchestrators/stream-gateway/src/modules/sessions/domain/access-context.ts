import type { AppConfig } from "../../../.app/configs/app.config";
import type { AccessContext } from "./access-policy";
import type { StreamSession } from "./stream-session";

/** Builds the access context from the bot's view of the caller's voice state (undefined: the bot cannot tell). */
export function accessContextFor(voice: { channelId: string } | null | undefined, stream: AppConfig["stream"], canSeeChannel: boolean): AccessContext {
  return {
    maxViewers: stream.maxViewers,
    requireSameVoiceChannel: stream.requireSameVoiceChannel,
    callerVoiceChannelId: voice === undefined ? undefined : voice === null ? null : voice.channelId,
    canSeeChannel,
  };
}

/** What the access context needs from Discord (DiscordService in the application, a fake in tests). */
export interface DiscordView {
  voiceOf(userId: string): { channelId: string } | null | undefined;
  canSeeChannel(userId: string, channelId: string, privateAtCreation: boolean): Promise<boolean>;
}

/**
 * The access context of one caller for one stream, including whether the caller may see the stream's voice channel. Used by every
 * entry point (HTTP, channel subscription, signaling join) so a closed channel's stream is hidden the same way everywhere.
 */
export async function resolveAccessContext(discord: DiscordView, session: StreamSession | undefined, userId: string, stream: AppConfig["stream"]): Promise<AccessContext> {
  const canSee = !session || session.owner.id === userId ? true : await discord.canSeeChannel(userId, session.voiceChannelId, session.privateChannel);
  return accessContextFor(discord.voiceOf(userId), stream, canSee);
}
