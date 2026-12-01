import type { QualityProfileId } from "../stream/quality";

/** Shapes returned by the orchestrator (stream-gateway). Kept small and explicit; the server is the source of truth. */
export type StreamState = "CREATED" | "WAITING_CAPTURE" | "LIVE" | "RECONNECTING" | "ENDING" | "ENDED" | "EXPIRED" | "FAILED";
export type EndReason = "broadcaster" | "admin" | "capture-timeout" | "reconnect-timeout" | "server-shutdown" | "failed";

export interface MediaInfo {
  width: number;
  height: number;
  fps: number;
  audio: boolean;
  surface: "monitor" | "window" | "browser" | "unknown";
}

export interface StreamSummary {
  id: string;
  state: StreamState;
  owner: { id: string; name: string; avatarUrl: string };
  voiceChannel: { id: string; name: string };
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  endReason: EndReason | null;
  viewerCount: number;
  maxViewers: number;
  profile: QualityProfileId;
  media: MediaInfo | null;
  /** the voice channel is closed: only members with access to it see this stream */
  privateChannel: boolean;
  /** when the current home-page preview was taken; null when there is none */
  thumbnailAt: string | null;
}

export type AccessDenial = "not-found" | "ended" | "not-started" | "forbidden" | "not-in-voice-channel" | "viewer-limit" | "discord-unavailable" | "not-claimed";
export type AccessDecision = { allowed: true; role: "broadcaster" | "viewer" } | { allowed: false; reason: AccessDenial };

export interface Me {
  user: { id: string; username: string; name: string; avatarUrl: string };
  scopes: string[];
  roles: string[];
  csrfToken: string;
  expiresAt: string;
  settings: {
    appName: string;
    maxViewers: number;
    maxActiveSessions: number;
    defaultProfile: QualityProfileId;
    captureTimeoutSeconds: number;
    reconnectTimeoutSeconds: number;
    requireSameVoiceChannel: boolean;
    relayOnly: boolean;
  };
}

export interface IceConfig {
  iceServers: RTCIceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
  turnExpiresAt: number | null;
}

export interface PeerView {
  peerId: string;
  name: string;
  avatarUrl: string;
}

export interface JoinResult {
  ok: true;
  peerId: string;
  role: "broadcaster" | "viewer";
  stream: StreamSummary;
  ice: IceConfig;
  viewers: PeerView[];
  broadcasterPeerId: string | null;
}

export type CommandResult<T = object> = ({ ok: true } & T) | { ok: false; code: string };
