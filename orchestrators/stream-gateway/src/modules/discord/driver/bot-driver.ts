/**
 * The boundary between PSO Stream and Discord. The application talks to this interface only; the production implementation is
 * DiscordJsDriver (official bot account through discord.js). Tests use a recording fake. Views are plain data, so the message
 * content is built and tested without a network.
 */
export type BotStatus = "disabled" | "connecting" | "ready" | "error" | "stopped";

export interface VoiceInfo {
  readonly channelId: string;
  readonly channelName: string;
}

export interface EmbedView {
  title: string;
  description?: string;
  /** 0xRRGGBB */
  color: number;
  author?: { name: string; iconUrl?: string };
  thumbnailUrl?: string;
  fields: Array<{ name: string; value: string; inline?: boolean }>;
  footer?: string;
  timestamp?: Date;
}

export interface LinkButtonView {
  label: string;
  url: string;
}

export interface MessageView {
  content?: string;
  embed?: EmbedView;
  /** a link button; null removes existing components */
  button?: LinkButtonView | null;
}

export interface MessageRef {
  readonly channelId: string;
  readonly messageId: string;
}

export interface CommandMember {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly avatarUrl: string;
  readonly roleIds: readonly string[];
}

export interface CommandInvocation {
  readonly name: string;
  readonly guildId: string | null;
  readonly member: CommandMember;
  readonly voice: VoiceInfo | null;
  /** user picked in the optional "membro" option (a picker, never a typed ID) */
  readonly targetUser: { id: string; displayName: string } | null;
  /** answers privately (ephemeral) */
  reply(view: MessageView): Promise<void>;
}

export interface BotHandlers {
  onCommand(invocation: CommandInvocation): Promise<void>;
  onReady(): Promise<void>;
}

export interface BotDriver {
  readonly status: BotStatus;
  readonly lastError: string | undefined;
  /** connects and registers the guild commands; resolves when the bot is ready, rejects when it cannot connect */
  start(handlers: BotHandlers): Promise<void>;
  /** voice channel of a member right now: info, null when in none, undefined when unknown (not connected) */
  voiceOf(userId: string): VoiceInfo | null | undefined;
  /**
   * Is this voice channel closed (the @everyone role cannot see it or connect to it)? undefined when unknown (not connected, or the
   * channel is not in the bot's cache).
   */
  channelIsPrivate(channelId: string): boolean | undefined;
  /** may this member see and connect to the channel (Discord's own permission calculation)? undefined when unknown */
  canAccessChannel(userId: string, channelId: string): Promise<boolean | undefined>;
  /** role IDs of a guild member, null when not a member, undefined when unknown */
  fetchMemberRoles(userId: string): Promise<readonly string[] | null | undefined>;
  send(channelId: string, view: MessageView): Promise<MessageRef>;
  edit(ref: MessageRef, view: MessageView): Promise<void>;
  stop(): Promise<void>;
}

/** Slash commands of PSO Stream (registered on the authorized guild only). */
export const COMMANDS = [
  { name: "stream", description: "Criar uma transmissão de tela para o seu canal de voz" },
  { name: "stream-stop", description: "Encerrar a sua transmissão (administradores podem encerrar a de outro membro)", memberOption: true },
  { name: "streams", description: "Listar as transmissões ativas no servidor" },
  { name: "stream-status", description: "Ver o estado da sua transmissão" },
  { name: "stream-help", description: "Como usar o PSO Stream" },
] as const;

/** Driver used when DISCORD_BOT_MODE=disabled (tests and diagnostics; refused in production by the configuration). */
export class DisabledDriver implements BotDriver {
  readonly status: BotStatus = "disabled";
  readonly lastError = undefined;
  async start(): Promise<void> { /* nothing */ }
  voiceOf(): undefined { return undefined; }
  channelIsPrivate(): undefined { return undefined; }
  async canAccessChannel(): Promise<undefined> { return undefined; }
  async fetchMemberRoles(): Promise<undefined> { return undefined; }
  async send(): Promise<MessageRef> { throw new Error("the Discord bot is disabled"); }
  async edit(): Promise<void> { throw new Error("the Discord bot is disabled"); }
  async stop(): Promise<void> { /* nothing */ }
}
