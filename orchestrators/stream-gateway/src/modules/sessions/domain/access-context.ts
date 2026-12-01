import type { AppConfig } from "../../../.app/configs/app.config";
import type { AccessContext } from "./access-policy";

/** Builds the access context from the bot's view of the caller's voice state (undefined: the bot cannot tell). */
export function accessContextFor(voice: { channelId: string } | null | undefined, stream: AppConfig["stream"]): AccessContext {
  return {
    maxViewers: stream.maxViewers,
    requireSameVoiceChannel: stream.requireSameVoiceChannel,
    callerVoiceChannelId: voice === undefined ? undefined : voice === null ? null : voice.channelId,
  };
}
