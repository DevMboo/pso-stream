import { ROLE_ADMIN, SCOPE_BROADCAST, SCOPE_WATCH } from "../../../shared/security/grants";
import type { StreamSession } from "./stream-session";
import { isTerminal, isWatchable } from "./stream-state";

export type AccessDenial =
  | "not-found"
  | "ended"
  | "not-started"
  | "forbidden"
  | "not-in-voice-channel"
  | "viewer-limit"
  | "discord-unavailable"
  | "not-claimed";

export type AccessDecision = { allowed: true; role: "broadcaster" | "viewer" } | { allowed: false; reason: AccessDenial };

export interface Caller {
  readonly subject: string;
  readonly scopes: readonly string[];
  readonly roles: readonly string[];
}

export interface AccessContext {
  readonly maxViewers: number;
  readonly requireSameVoiceChannel: boolean;
  /**
   * Voice channel the caller is in right now, from the bot's gateway cache:
   * a channel id, null when not in any voice channel, undefined when unknown (bot not connected).
   */
  readonly callerVoiceChannelId: string | null | undefined;
  /**
   * May the caller see the stream's voice channel (always true for open channels)? A stream of a closed channel does not exist for a
   * member without access to that channel: the answer is "not-found", never a hint that it is there.
   */
  readonly canSeeChannel: boolean;
}

/**
 * The single authorization rule for a stream, used by the HTTP preflight, the Channels subscription and the signaling join, so the three
 * can never disagree. Pure: everything it needs is passed in.
 */
export function decideAccess(session: StreamSession | undefined, caller: Caller, ctx: AccessContext): AccessDecision {
  if (!session) return { allowed: false, reason: "not-found" };
  if (session.owner.id !== caller.subject && !ctx.canSeeChannel) return { allowed: false, reason: "not-found" };
  if (isTerminal(session.state) || session.state === "ENDING") return { allowed: false, reason: "ended" };

  if (session.owner.id === caller.subject) {
    if (!caller.scopes.includes(SCOPE_BROADCAST)) return { allowed: false, reason: "forbidden" };
    if (session.state === "CREATED") return { allowed: false, reason: "not-claimed" };
    return { allowed: true, role: "broadcaster" };
  }

  if (!caller.scopes.includes(SCOPE_WATCH)) return { allowed: false, reason: "forbidden" };
  if (!isWatchable(session.state)) return { allowed: false, reason: "not-started" };

  const admin = caller.roles.includes(ROLE_ADMIN);
  if (ctx.requireSameVoiceChannel && !admin) {
    if (ctx.callerVoiceChannelId === undefined) return { allowed: false, reason: "discord-unavailable" };
    if (ctx.callerVoiceChannelId !== session.voiceChannelId) return { allowed: false, reason: "not-in-voice-channel" };
  }

  const already = session.viewers.some((v) => v.userId === caller.subject);
  if (!already && session.viewers.length >= ctx.maxViewers) return { allowed: false, reason: "viewer-limit" };
  return { allowed: true, role: "viewer" };
}
