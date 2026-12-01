import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  DiscordAPIError,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type MessageCreateOptions,
} from "discord.js";
import { log } from "@pso/http";
import { COMMANDS, type BotDriver, type BotHandlers, type BotStatus, type CommandInvocation, type MessageRef, type MessageView, type VoiceInfo } from "./bot-driver";

/** What "having access to a voice channel" means: seeing it and being allowed to connect. */
const CHANNEL_ACCESS = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect];

export interface DiscordJsDriverOptions {
  token: string;
  clientId: string;
  guildId: string;
}

/** RESTJSON for the guild commands (built with the official builders). Exported for tests. */
export function commandDefinitions(): unknown[] {
  return COMMANDS.map((c) => {
    const b = new SlashCommandBuilder().setName(c.name).setDescription(c.description).setContexts(InteractionContextType.Guild);
    if ("memberOption" in c && c.memberOption) {
      b.addUserOption((o) => o.setName("membro").setDescription("Membro cuja transmissão será encerrada (somente administradores)").setRequired(false));
    }
    return b.toJSON();
  });
}

/** Converts a view to discord.js message options (no mention is ever resolved: allowedMentions is empty). */
export function toMessageOptions(view: MessageView): MessageCreateOptions {
  const out: MessageCreateOptions = { allowedMentions: { parse: [] } };
  if (view.content !== undefined) out.content = view.content;
  if (view.embed) {
    const e = new EmbedBuilder().setTitle(view.embed.title).setColor(view.embed.color);
    if (view.embed.description) e.setDescription(view.embed.description);
    if (view.embed.author) e.setAuthor({ name: view.embed.author.name, ...(view.embed.author.iconUrl ? { iconURL: view.embed.author.iconUrl } : {}) });
    if (view.embed.thumbnailUrl) e.setThumbnail(view.embed.thumbnailUrl);
    if (view.embed.fields.length) e.addFields(view.embed.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline ?? false })));
    if (view.embed.footer) e.setFooter({ text: view.embed.footer });
    if (view.embed.timestamp) e.setTimestamp(view.embed.timestamp);
    out.embeds = [e];
  }
  if (view.button) {
    out.components = [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(view.button.label).setURL(view.button.url))];
  } else if (view.button === null) {
    out.components = [];
  }
  return out;
}

/**
 * The real bot: an official Discord application and bot account, through discord.js. Intents: Guilds and GuildVoiceStates only (no
 * privileged intent, no message content). The bot never joins a voice channel: the stream does not use Discord's voice infrastructure.
 */
export class DiscordJsDriver implements BotDriver {
  #status: BotStatus = "stopped";
  #lastError: string | undefined;
  #client: Client | undefined;
  constructor(private readonly o: DiscordJsDriverOptions) {}

  get status(): BotStatus { return this.#status; }
  get lastError(): string | undefined { return this.#lastError; }

  #guild(): Guild | undefined {
    return this.#client?.isReady() ? this.#client.guilds.cache.get(this.o.guildId) : undefined;
  }

  async start(handlers: BotHandlers): Promise<void> {
    this.#status = "connecting";
    const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], allowedMentions: { parse: [] } });
    this.#client = client;
    client.on(Events.Error, (e) => { this.#lastError = e.message; log("error", "discord client error", { error: e.message }); });
    client.on(Events.ShardDisconnect, () => { if (this.#status === "ready") { this.#status = "connecting"; log("warn", "discord gateway disconnected; discord.js reconnects automatically"); } });
    client.on(Events.ShardResume, () => { this.#status = "ready"; log("info", "discord gateway resumed"); });
    client.on(Events.ShardReady, () => { if (this.#status === "connecting" && client.isReady()) this.#status = "ready"; });
    client.on(Events.InteractionCreate, (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      void this.#dispatch(interaction, handlers).catch((e: Error) => log("error", "discord command failed", { command: interaction.commandName, error: e.message }));
    });

    const ready = new Promise<void>((resolve) => client.once(Events.ClientReady, () => resolve()));
    try {
      await client.login(this.o.token);
      await ready;
      const guild = client.guilds.cache.get(this.o.guildId);
      if (!guild) throw new Error("the bot is not a member of DISCORD_GUILD_ID: invite it with the URL from README.md (scopes bot + applications.commands)");
      const rest = new REST({ version: "10" }).setToken(this.o.token);
      await rest.put(Routes.applicationGuildCommands(this.o.clientId, this.o.guildId), { body: commandDefinitions() });
      log("info", "discord guild commands registered", { guild: guild.id, commands: COMMANDS.map((c) => c.name) });
      // the bot leaves any other guild it was added to: it works only on the authorized server
      for (const g of client.guilds.cache.values()) {
        if (g.id !== this.o.guildId) { log("warn", "bot is in an unauthorized guild; leaving it", { guild: g.id }); await g.leave().catch(() => undefined); }
      }
      client.on(Events.GuildCreate, (g) => { if (g.id !== this.o.guildId) { log("warn", "bot added to an unauthorized guild; leaving it", { guild: g.id }); void g.leave().catch(() => undefined); } });
      this.#status = "ready";
      this.#lastError = undefined;
      await handlers.onReady();
    } catch (e) {
      this.#status = "error";
      this.#lastError = describeDiscordError(e as Error);
      await client.destroy().catch(() => undefined);
      throw new Error(this.#lastError);
    }
  }

  async #dispatch(i: ChatInputCommandInteraction, handlers: BotHandlers): Promise<void> {
    let replied = false;
    const reply = async (view: MessageView) => {
      const o = toMessageOptions(view);
      const payload = { content: o.content, embeds: o.embeds, components: o.components, allowedMentions: o.allowedMentions };
      if (replied || i.replied || i.deferred) await i.followUp({ ...payload, flags: MessageFlags.Ephemeral });
      else await i.reply({ ...payload, flags: MessageFlags.Ephemeral });
      replied = true;
    };
    if (!i.inCachedGuild()) {
      await reply({ content: "Este comando funciona apenas no servidor autorizado." });
      return;
    }
    const m = i.member;
    const voice = m.voice.channel ? { channelId: m.voice.channel.id, channelName: m.voice.channel.name } : null;
    const target = i.options.getUser("membro");
    const targetMember = i.options.getMember("membro");
    const invocation: CommandInvocation = {
      name: i.commandName,
      guildId: i.guildId,
      member: { id: m.id, username: m.user.username, displayName: m.displayName, avatarUrl: m.displayAvatarURL({ size: 128, extension: "png" }), roleIds: [...m.roles.cache.keys()] },
      voice,
      targetUser: target ? { id: target.id, displayName: targetMember?.displayName ?? target.username } : null,
      reply,
    };
    await handlers.onCommand(invocation);
  }

  voiceOf(userId: string): VoiceInfo | null | undefined {
    const g = this.#guild();
    if (!g) return undefined;
    const ch = g.voiceStates.cache.get(userId)?.channel;
    return ch ? { channelId: ch.id, channelName: ch.name } : null;
  }

  channelIsPrivate(channelId: string): boolean | undefined {
    const g = this.#guild();
    const ch = g?.channels.cache.get(channelId);
    if (!g || !ch || !("permissionsFor" in ch)) return undefined;
    return !ch.permissionsFor(g.roles.everyone).has(CHANNEL_ACCESS);
  }

  async canAccessChannel(userId: string, channelId: string): Promise<boolean | undefined> {
    const g = this.#guild();
    const ch = g?.channels.cache.get(channelId);
    if (!g || !ch || !("permissionsFor" in ch)) return undefined;
    try {
      const m = g.members.cache.get(userId) ?? (await g.members.fetch(userId));
      return ch.permissionsFor(m).has(CHANNEL_ACCESS);
    } catch (e) {
      if (e instanceof DiscordAPIError && (e.code === 10007 || e.code === 10013)) return false;
      log("warn", "discord channel permission lookup failed", { error: (e as Error).message });
      return undefined;
    }
  }

  async fetchMemberRoles(userId: string): Promise<readonly string[] | null | undefined> {
    const g = this.#guild();
    if (!g) return undefined;
    try {
      const m = await g.members.fetch({ user: userId, force: true });
      return [...m.roles.cache.keys()];
    } catch (e) {
      if (e instanceof DiscordAPIError && (e.code === 10007 || e.code === 10013)) return null; // Unknown Member / Unknown User
      log("warn", "discord member lookup failed", { error: (e as Error).message });
      return undefined;
    }
  }

  async send(channelId: string, view: MessageView): Promise<MessageRef> {
    if (!this.#client?.isReady()) throw new Error("the Discord bot is not connected");
    const ch = await this.#client.channels.fetch(channelId);
    if (!ch || !ch.isSendable() || !("guildId" in ch) || ch.guildId !== this.o.guildId) throw new Error("DISCORD_ANNOUNCEMENT_CHANNEL_ID is not a text channel of the authorized guild the bot can write to");
    const msg = await ch.send(toMessageOptions(view));
    return { channelId: ch.id, messageId: msg.id };
  }

  async edit(ref: MessageRef, view: MessageView): Promise<void> {
    if (!this.#client?.isReady()) throw new Error("the Discord bot is not connected");
    const ch = await this.#client.channels.fetch(ref.channelId);
    if (!ch || !ch.isTextBased() || !("messages" in ch)) throw new Error("announcement channel is not available");
    const o = toMessageOptions(view);
    await ch.messages.edit(ref.messageId, { content: o.content ?? null, embeds: o.embeds ?? [], components: o.components, allowedMentions: o.allowedMentions });
  }

  async stop(): Promise<void> {
    const c = this.#client;
    this.#client = undefined;
    this.#status = "stopped";
    if (c) await c.destroy();
  }
}

function describeDiscordError(e: Error): string {
  const msg = e.message ?? String(e);
  if (/invalid token/i.test(msg) || (e as { code?: string }).code === "TokenInvalid") return "DISCORD_BOT_TOKEN was refused by Discord: reset the token in the Developer Portal (Bot > Reset Token) and update .env";
  if (/disallowed intents/i.test(msg)) return "Discord refused the gateway intents (only Guilds and GuildVoiceStates are used, none is privileged)";
  if (/Missing Access/i.test(msg)) return "the bot cannot register commands on DISCORD_GUILD_ID: invite it with the applications.commands scope (README.md)";
  return msg;
}
