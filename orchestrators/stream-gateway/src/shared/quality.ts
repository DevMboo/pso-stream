/**
 * Capture and encoding targets. They are goals, not guarantees: the real result depends on the captured source, the browser, the
 * hardware, the codec and the network. The FEI keeps an identical copy (frontends/fei-stream/src/stream/quality.ts); a unit test compares
 * both files so they cannot drift.
 */
export const QUALITY_PROFILE_IDS = ["480p30", "720p30", "720p60", "1080p30", "1080p60", "1440p60"] as const;
export type QualityProfileId = (typeof QUALITY_PROFILE_IDS)[number];

export interface QualityProfile {
  readonly id: QualityProfileId;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  /** target video bitrate, bits per second */
  readonly videoBitrate: number;
}

export const QUALITY_PROFILES: readonly QualityProfile[] = Object.freeze([
  { id: "480p30", label: "Econômico", width: 854, height: 480, fps: 30, videoBitrate: 1_000_000 },
  { id: "720p30", label: "Padrão", width: 1280, height: 720, fps: 30, videoBitrate: 2_500_000 },
  { id: "720p60", label: "Fluido", width: 1280, height: 720, fps: 60, videoBitrate: 5_000_000 },
  { id: "1080p30", label: "Alta definição", width: 1920, height: 1080, fps: 30, videoBitrate: 5_000_000 },
  { id: "1080p60", label: "Alta definição fluida", width: 1920, height: 1080, fps: 60, videoBitrate: 10_000_000 },
  { id: "1440p60", label: "Ultra", width: 2560, height: 1440, fps: 60, videoBitrate: 16_000_000 },
]);

export const isQualityProfileId = (v: unknown): v is QualityProfileId => typeof v === "string" && (QUALITY_PROFILE_IDS as readonly string[]).includes(v);

export function profileOf(id: QualityProfileId): QualityProfile {
  return QUALITY_PROFILES.find((p) => p.id === id) ?? QUALITY_PROFILES[1]!;
}

/** Estimated upload of a P2P broadcaster: one encoded copy per viewer, plus ~128 kbit/s per viewer when audio is shared. */
export function estimateUploadBps(id: QualityProfileId, viewers: number, audio: boolean): number {
  const per = profileOf(id).videoBitrate + (audio ? 128_000 : 0);
  return per * Math.max(0, viewers);
}
