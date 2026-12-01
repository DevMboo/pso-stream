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
