import { Injectable, log } from "@pso/http";
import { appConfig } from "../../../.app/configs/app.config";
import { profileOf } from "../../../shared/quality";
import { canBroadcast, canWatch, computeGrants, isAdmin } from "../../../shared/security/grants";
import { StreamError } from "../../sessions/domain/stream-registry";
import type { StreamSession } from "../../sessions/domain/stream-session";
import { isWatchable } from "../../sessions/domain/stream-state";
import { StreamsService } from "../../sessions/services/streams.service";
import type { CommandInvocation, MessageView } from "../driver/bot-driver";
import { DiscordService } from "./discord.service";
import { broadcastUrl, COLORS, HELP_TEXT, plain, qualityText, ts, watchUrl } from "../views/stream-views";

const STATE_TEXT: Record<string, string> = {
  CREATED: "Aguardando você abrir o link",
  WAITING_CAPTURE: "Aguardando a autorização da captura",
  LIVE: "Ao vivo",
  RECONNECTING: "Reconectando",
  ENDING: "Encerrando",
  ENDED: "Encerrada",
  EXPIRED: "Expirada",
  FAILED: "Falhou",
};

const info = (title: string, description: string, color: number = COLORS.primary): MessageView => ({ embed: { title, description, color, fields: [], footer: "PSO Stream" } });

/** The slash commands. Every answer is private (ephemeral); nobody ever types an ID. */
@Injectable()
export class CommandsService {
  constructor(private readonly streams: StreamsService, private readonly discord: DiscordService) {}

  async handle(i: CommandInvocation): Promise<void> {
    const cfg = appConfig();
    if (i.guildId !== cfg.discord.guildId) {
      await i.reply(info("Servidor não autorizado", "O PSO Stream funciona apenas no servidor para o qual foi configurado.", COLORS.warning));
      return;
    }
    const grants = computeGrants(i.member.roleIds, cfg.discord);
    log("info", "discord command", { command: i.name, user: i.member.id });
    switch (i.name) {
      case "stream": return this.#stream(i, canBroadcast(grants));
      case "stream-stop": return this.#stop(i, isAdmin(grants));
      case "streams": return canWatch(grants) ? this.#list(i) : i.reply(info("Sem permissão", "Você não tem um cargo autorizado a usar o PSO Stream.", COLORS.warning));
      case "stream-status": return this.#status(i);
      case "stream-help": return i.reply(info("Como usar o PSO Stream", HELP_TEXT));
      default: return i.reply({ content: "Comando desconhecido." });
    }
  }

  async #stream(i: CommandInvocation, allowed: boolean): Promise<void> {
    const cfg = appConfig();
    if (!allowed) return i.reply(info("Sem permissão", "Você não tem um cargo autorizado a iniciar transmissões.", COLORS.warning));
    if (!i.voice) return i.reply(info("Entre em um canal de voz", "Entre em um canal de voz do servidor e use `/stream` novamente. A transmissão fica associada a esse canal.", COLORS.warning));

    const existing = this.streams.activeByOwner(i.member.id);
    if (existing && existing.state === "CREATED") {
      this.streams.end(existing.id, "broadcaster", i.member.id); // an unused link is replaced by a new one
    } else if (existing) {
      return i.reply({
        ...info("Você já tem uma transmissão ativa", `Estado: **${STATE_TEXT[existing.state]}** no canal <#${existing.voiceChannelId}>. Abra o painel para continuar ou use \`/stream-stop\` para encerrar.`),
        button: { label: "Abrir painel do transmissor", url: broadcastUrl(cfg.publicUrl, existing.id) },
      });
    }

    try {
      const { session, launchToken } = this.streams.create({
        owner: { id: i.member.id, username: i.member.username, displayName: i.member.displayName, avatarUrl: i.member.avatarUrl },
        guildId: i.guildId!,
        voiceChannelId: i.voice.channelId,
        voiceChannelName: i.voice.channelName,
        privateChannel: this.discord.channelIsPrivate(i.voice.channelId) ?? true, // unknown: treated as closed (fails closed)
      });
      const minutes = Math.max(1, Math.round(cfg.stream.captureTimeoutSeconds / 60));
      await i.reply({
        embed: {
          title: "Sua transmissão está pronta",
          description: [
            `Canal de voz: <#${session.voiceChannelId}> · Perfil inicial: ${profileOf(session.profile).label}.`,
            "",
            `Clique em **Iniciar compartilhamento**, entre com a sua conta Discord e escolha a tela, janela ou aba. O link é pessoal, funciona uma única vez e expira em ${minutes} min.`,
            session.privateChannel
              ? "Este canal de voz é fechado: a transmissão só aparece para quem tem acesso a ele, e o anúncio vai para o chat do próprio canal."
              : "O anúncio será publicado assim que a imagem estiver ativa.",
          ].join("\n"),
          color: COLORS.primary,
          fields: [],
          footer: "PSO Stream",
        },
        button: { label: "Iniciar compartilhamento", url: broadcastUrl(cfg.publicUrl, session.id, launchToken) },
      });
    } catch (e) {
      if (e instanceof StreamError && e.code === "global-limit") return i.reply(info("Limite atingido", `O servidor já tem ${cfg.stream.maxActiveSessions} transmissões simultâneas. Tente novamente quando uma terminar.`, COLORS.warning));
      if (e instanceof StreamError && e.code === "user-limit") return i.reply(info("Você já tem uma transmissão ativa", "Encerre a atual com `/stream-stop` antes de criar outra.", COLORS.warning));
      throw e;
    }
  }

  async #stop(i: CommandInvocation, admin: boolean): Promise<void> {
    const target = i.targetUser && i.targetUser.id !== i.member.id ? i.targetUser : null;
    if (target) {
      if (!admin) {
        log("warn", "non-admin tried to stop another member's stream", { user: i.member.id });
        return i.reply(info("Sem permissão", "Somente administradores do PSO Stream podem encerrar a transmissão de outro membro.", COLORS.warning));
      }
      const s = this.streams.activeByOwner(target.id);
      if (!s) return i.reply(info("Nada para encerrar", `**${plain(target.displayName)}** não tem transmissão ativa.`));
      this.streams.end(s.id, "admin", i.member.id);
      log("info", "stream ended by an administrator", { streamId: s.id, admin: i.member.id });
      return i.reply(info("Transmissão encerrada", `A transmissão de **${plain(target.displayName)}** foi encerrada.`, COLORS.success));
    }
    const s = this.streams.activeByOwner(i.member.id);
    if (!s) return i.reply(info("Nada para encerrar", "Você não tem transmissão ativa."));
    this.streams.end(s.id, "broadcaster", i.member.id);
    return i.reply(info("Transmissão encerrada", "A sua transmissão foi encerrada e os espectadores foram desconectados.", COLORS.success));
  }

  async #list(i: CommandInvocation): Promise<void> {
    const cfg = appConfig();
    const live: StreamSession[] = [];
    for (const s of this.streams.active()) {
      // streams of closed voice channels are listed only to members who can see that channel
      if (isWatchable(s.state) && (s.owner.id === i.member.id || (await this.discord.canSeeChannel(i.member.id, s.voiceChannelId, s.privateChannel)))) live.push(s);
    }
    if (live.length === 0) return i.reply(info("Nenhuma transmissão ativa", "Ninguém está compartilhando a tela agora. Use `/stream` para começar."));
    return i.reply({
      embed: {
        title: `Transmissões ativas (${live.length})`,
        color: COLORS.live,
        fields: live.slice(0, 10).map((s) => ({
          name: s.owner.displayName.slice(0, 80),
          value: `${STATE_TEXT[s.state]} · <#${s.voiceChannelId}> · desde ${ts(s.startedAt ?? s.createdAt, "R")} · ${s.viewers.length}/${cfg.stream.maxViewers} espectadores\n${watchUrl(cfg.publicUrl, s.id)}`,
        })),
        footer: "PSO Stream",
      },
    });
  }

  async #status(i: CommandInvocation): Promise<void> {
    const cfg = appConfig();
    const s = this.streams.activeByOwner(i.member.id);
    if (!s) return i.reply(info("Sem transmissão", "Você não tem transmissão ativa. Use `/stream` para criar uma."));
    const fields = [
      { name: "Estado", value: STATE_TEXT[s.state] ?? s.state, inline: true },
      { name: "Canal de voz", value: `<#${s.voiceChannelId}>`, inline: true },
      { name: "Espectadores", value: `${s.viewers.length} de ${cfg.stream.maxViewers}`, inline: true },
      { name: "Qualidade", value: qualityText(s), inline: false },
    ];
    if (s.startedAt) fields.push({ name: "Início", value: `${ts(s.startedAt, "t")} (${ts(s.startedAt, "R")})`, inline: true });
    return i.reply({ embed: { title: "Sua transmissão", color: s.state === "LIVE" ? COLORS.live : COLORS.primary, fields, footer: "PSO Stream" }, button: { label: "Abrir painel do transmissor", url: broadcastUrl(cfg.publicUrl, s.id) } });
  }
}
