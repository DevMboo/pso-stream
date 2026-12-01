import type { EndReason, StreamState } from "./types";

export const STATE_LABEL: Record<StreamState, string> = {
  CREATED: "Aguardando",
  WAITING_CAPTURE: "Aguardando compartilhamento",
  LIVE: "Ao vivo",
  RECONNECTING: "Reconectando",
  ENDING: "Encerrando",
  ENDED: "Encerrada",
  EXPIRED: "Expirada",
  FAILED: "Falhou",
};

export const END_REASON_LABEL: Record<EndReason, string> = {
  broadcaster: "O transmissor encerrou a transmissão.",
  admin: "Um administrador encerrou a transmissão.",
  "capture-timeout": "O compartilhamento não foi iniciado a tempo.",
  "reconnect-timeout": "O transmissor perdeu a conexão e não voltou a tempo.",
  "server-shutdown": "O servidor do PSO Stream foi reiniciado.",
  failed: "A transmissão falhou.",
};

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatBitrate(bps: number): string {
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1, minimumFractionDigits: 1 })} Mbps`;
  return `${Math.round(bps / 1000).toLocaleString("pt-BR")} kbps`;
}

export const formatTime = (iso: string): string => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
