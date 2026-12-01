import { profileOf } from "../../../shared/quality";
import type { StreamSession } from "../../sessions/domain/stream-session";
import type { EndReason } from "../../sessions/domain/stream-state";
import type { EmbedView, MessageView } from "../driver/bot-driver";

/** Message content of the bot (pure functions: tested without Discord). No emoji, Discord-native timestamps. */
export const COLORS = { live: 0xed4245, primary: 0x5865f2, success: 0x23a559, warning: 0xf0b232, ended: 0x4e5058 } as const;
const FOOTER = "PSO Stream";

export const unix = (ms: number): number => Math.floor(ms / 1000);
export const ts = (ms: number, style: "t" | "R" | "f" | "F" = "t"): string => `<t:${unix(ms)}:${style}>`;

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${String(m).padStart(2, "0")} min`;
  if (m > 0) return `${m} min ${String(s).padStart(2, "0")} s`;
  return `${s} s`;
}

/** Discord markdown is neutralized in names coming from users. */
export const plain = (s: string): string => s.replace(/[\\`*_~|>#[\]()@<:-]/g, (c) => `\\${c}`).slice(0, 80);

export function qualityText(s: StreamSession): string {
  const p = profileOf(s.profile);
  if (s.media && s.media.width > 0 && s.media.height > 0) {
    const fps = s.media.fps > 0 ? ` a ${Math.round(s.media.fps)} FPS` : "";
    return `${s.media.width}x${s.media.height}${fps} (perfil ${p.label})${s.media.audio ? " · com áudio" : ""}`;
  }
  return `Perfil ${p.label} (${p.height}p ${p.fps} FPS)`;
}

export const END_REASON_TEXT: Readonly<Record<EndReason, string>> = {
  broadcaster: "Encerrada pelo transmissor",
  admin: "Encerrada por um administrador",
  "capture-timeout": "O compartilhamento não foi iniciado a tempo",
  "reconnect-timeout": "O transmissor perdeu a conexão",
  "server-shutdown": "O servidor do PSO Stream foi encerrado",
  failed: "Falha na transmissão",
};

export function watchUrl(publicUrl: string, id: string): string {
  return `${publicUrl}/watch/${encodeURIComponent(id)}`;
}

export function broadcastUrl(publicUrl: string, id: string, launchToken?: string): string {
  return `${publicUrl}/broadcast/${encodeURIComponent(id)}${launchToken ? `?t=${encodeURIComponent(launchToken)}` : ""}`;
}

/** The public announcement, while the stream is LIVE or RECONNECTING. */
export function liveAnnouncement(s: StreamSession, publicUrl: string, maxViewers: number): MessageView {
  const started = s.startedAt ?? s.createdAt;
  const reconnecting = s.state === "RECONNECTING";
  const embed: EmbedView = {
    title: reconnecting ? "Transmissão reconectando" : "Transmissão ao vivo",
    description: `**${plain(s.owner.displayName)}** está compartilhando a tela no canal <#${s.voiceChannelId}>.`,
    color: reconnecting ? COLORS.warning : COLORS.live,
    author: { name: s.owner.displayName.slice(0, 80), iconUrl: s.owner.avatarUrl },
    thumbnailUrl: s.owner.avatarUrl,
    fields: [
      { name: "Canal de voz", value: `<#${s.voiceChannelId}>`, inline: true },
      { name: "Estado", value: reconnecting ? "Reconectando" : "Ao vivo", inline: true },
      { name: "Espectadores", value: `${s.viewers.length} de ${maxViewers}`, inline: true },
      { name: "Início", value: `${ts(started, "t")} (${ts(started, "R")})`, inline: true },
      { name: "Qualidade", value: qualityText(s), inline: true },
    ],
    footer: FOOTER,
    timestamp: new Date(started),
  };
  return { embed, button: { label: "Assistir transmissão", url: watchUrl(publicUrl, s.id) } };
}

/** The same message once the stream is over (button removed). */
export function endedAnnouncement(s: StreamSession): MessageView {
  const started = s.startedAt ?? s.createdAt;
  const ended = s.endedAt ?? Date.now();
  return {
    embed: {
      title: "Transmissão encerrada",
      description: `A transmissão de **${plain(s.owner.displayName)}** terminou.`,
      color: COLORS.ended,
      author: { name: s.owner.displayName.slice(0, 80), iconUrl: s.owner.avatarUrl },
      fields: [
        { name: "Canal de voz", value: `<#${s.voiceChannelId}>`, inline: true },
        { name: "Início", value: ts(started, "t"), inline: true },
        { name: "Duração", value: formatDuration(ended - started), inline: true },
        { name: "Motivo", value: s.endReason ? END_REASON_TEXT[s.endReason] : "Encerrada", inline: false },
      ],
      footer: FOOTER,
      timestamp: new Date(ended),
    },
    button: null,
  };
}

/** A message left LIVE by a previous run of the application (reconciled at start-up). */
export function staleAnnouncement(ownerName: string, voiceChannelId: string, startedAt: number): MessageView {
  return {
    embed: {
      title: "Transmissão encerrada",
      description: `A transmissão de **${plain(ownerName)}** terminou quando o servidor do PSO Stream foi reiniciado.`,
      color: COLORS.ended,
      fields: [
        { name: "Canal de voz", value: `<#${voiceChannelId}>`, inline: true },
        { name: "Início", value: ts(startedAt, "t"), inline: true },
      ],
      footer: FOOTER,
    },
    button: null,
  };
}

export const HELP_TEXT = [
  "**Como compartilhar a tela**",
  "1. Entre em um canal de voz do servidor.",
  "2. Use `/stream` e clique em **Iniciar compartilhamento** (o botão é só seu e expira em poucos minutos).",
  "3. Entre com a sua conta Discord, escolha a tela, janela ou aba e autorize o navegador.",
  "4. O anúncio aparece no canal de transmissões assim que a imagem estiver ativa.",
  "",
  "**Como assistir**",
  "Clique em **Assistir transmissão** no anúncio e entre com a sua conta Discord. Continue conversando normalmente pelo canal de voz.",
  "",
  "**Comandos**",
  "`/stream` cria a sua transmissão · `/stream-stop` encerra · `/streams` lista as ativas · `/stream-status` mostra a sua.",
  "",
  "A captura de áudio depende do navegador e do sistema (Chrome e Edge compartilham o áudio de abas; o áudio do sistema inteiro só em alguns sistemas).",
].join("\n");
