import { BooleanField, Dto, IntegerField, Max, MaxLength, Min, MinLength, Nested, NumberField, Nullable, OneOf, Optional, Pattern, Required, StringField } from "@pso/http";
import { QUALITY_PROFILE_IDS } from "../../../shared/quality";

/**
 * Contracts of the client commands of the stream channel. Validation is strict (no coercion, unknown fields rejected) and every field
 * is bounded. A command never carries the sender's identity: the server takes it from the authenticated connection.
 */
const PEER_ID = /^[A-Za-z0-9_-]{16,64}$/;
const EPOCH = /^[A-Za-z0-9_-]{8,64}$/;

@Dto()
export class SessionJoinDto {
  /** client build, for diagnostics only */
  @Optional() @StringField() @MaxLength(32) @Pattern(/^[A-Za-z0-9._-]+$/)
  client?: string;
}

@Dto()
export class MediaInfoDto {
  @Required() @IntegerField() @Min(0) @Max(7680)
  width!: number;

  @Required() @IntegerField() @Min(0) @Max(4320)
  height!: number;

  @Required() @NumberField() @Min(0) @Max(240)
  fps!: number;

  @Required() @BooleanField()
  audio!: boolean;

  @Required() @OneOf("monitor", "window", "browser", "unknown")
  surface!: string;
}

/** Broadcaster: "my capture is active" (with what it really produces). Viewer: "I am subscribed and ready to negotiate". */
@Dto()
export class SessionReadyDto {
  @Optional() @Nested(MediaInfoDto)
  media?: MediaInfoDto;

  @Optional() @OneOf(...QUALITY_PROFILE_IDS)
  profile?: string;
}

@Dto()
export class SessionLeaveDto {
  @Optional() @OneOf("user", "navigation", "ended")
  reason?: string;
}

@Dto()
export class SdpDto {
  @Required() @StringField() @Pattern(PEER_ID)
  to!: string;

  /** identifies one page load of the broadcaster: a new epoch means "start a new peer connection" */
  @Required() @StringField() @Pattern(EPOCH)
  epoch!: string;

  @Required() @StringField() @MinLength(1) @MaxLength(32000)
  sdp!: string;
}

@Dto()
export class IceCandidateDto {
  @Required() @StringField() @Pattern(PEER_ID)
  to!: string;

  @Required() @StringField() @Pattern(EPOCH)
  epoch!: string;

  /** empty string = end of candidates */
  @Required() @StringField() @MaxLength(1024)
  candidate!: string;

  @Optional() @Nullable() @StringField() @MaxLength(64)
  sdpMid?: string | null;

  @Optional() @Nullable() @IntegerField() @Min(0) @Max(64)
  sdpMLineIndex?: number | null;

  @Optional() @Nullable() @StringField() @MaxLength(256)
  usernameFragment?: string | null;
}

@Dto()
export class RestartDto {
  @Required() @StringField() @Pattern(PEER_ID)
  to!: string;
}

@Dto()
export class QualityChangedDto {
  @Required() @OneOf(...QUALITY_PROFILE_IDS)
  profile!: string;

  @Optional() @Nested(MediaInfoDto)
  media?: MediaInfoDto;
}

@Dto()
export class AudioChangedDto {
  @Required() @BooleanField()
  enabled!: boolean;
}

/** Largest accepted preview, base64 (about 36 KB of JPEG: a 320 px frame is usually 8 to 20 KB). */
export const THUMBNAIL_MAX_BASE64 = 49_152;

/** Broadcaster: a new small preview for the home page (JPEG, base64 without the data: prefix), or null to remove it. */
@Dto()
export class ThumbnailDto {
  @Required() @Nullable() @StringField() @MinLength(16) @MaxLength(THUMBNAIL_MAX_BASE64) @Pattern(/^[A-Za-z0-9+/]+={0,2}$/)
  jpeg!: string | null;
}

const IMPL = /^[A-Za-z0-9 ._()\/,:+-]*$/;

/**
 * Technical metrics a participant reports every 15 s for diagnostics (frame rates, resolution, bitrate, codec, losses). Numbers and
 * short identifiers only: never an image, an SDP, an address or anything typed by a person. Logged by the server, never stored.
 */
@Dto()
export class StreamStatsDto {
  @Required() @OneOf("broadcaster", "viewer")
  role!: string;

  @Optional() @OneOf(...QUALITY_PROFILE_IDS)
  profile?: string;

  @Optional() @OneOf("fluid", "sharp")
  priority?: string;

  @Optional() @OneOf("monitor", "window", "browser", "unknown")
  surface?: string;

  @Optional() @NumberField() @Min(0) @Max(240)
  captureFps?: number;

  @Optional() @NumberField() @Min(0) @Max(240)
  requestedFps?: number;

  @Required() @NumberField() @Min(0) @Max(240)
  fps!: number;

  @Required() @IntegerField() @Min(0) @Max(7680)
  width!: number;

  @Required() @IntegerField() @Min(0) @Max(4320)
  height!: number;

  @Required() @IntegerField() @Min(0) @Max(1_000_000)
  bitrateKbps!: number;

  @Optional() @StringField() @MaxLength(16) @Pattern(/^[A-Za-z0-9]*$/)
  codec?: string;

  @Optional() @StringField() @MaxLength(64) @Pattern(IMPL)
  encoder?: string;

  @Optional() @Nullable() @BooleanField()
  hardware?: boolean | null;

  @Optional() @Nullable() @BooleanField()
  gpuH264?: boolean | null;

  @Optional() @OneOf("none", "cpu", "bandwidth", "other")
  limitation?: string;

  @Optional() @IntegerField() @Min(0) @Max(1_000_000_000)
  packetsLost?: number;

  @Optional() @IntegerField() @Min(0) @Max(1_000_000_000)
  framesDropped?: number;

  @Optional() @IntegerField() @Min(0) @Max(1_000_000)
  freezes?: number;

  @Optional() @IntegerField() @Min(0) @Max(10_000)
  jitterMs?: number;

  @Optional() @StringField() @MaxLength(64) @Pattern(IMPL)
  decoder?: string;

  @Optional() @Nullable() @BooleanField()
  relay?: boolean | null;
}
