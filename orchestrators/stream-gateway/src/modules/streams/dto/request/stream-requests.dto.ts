import { Dto, MaxLength, OneOf, Optional, Pattern, StringField } from "@pso/http";
import { QUALITY_PROFILE_IDS } from "../../../../shared/quality";

/** POST /streams: start sharing from the web page (the caller must be in a voice channel of the server). */
@Dto()
export class CreateStreamDto {
  @Optional() @OneOf(...QUALITY_PROFILE_IDS)
  profile?: string;
}

/** POST /streams/:id/claim: the broadcaster opened the private link from Discord. */
@Dto()
export class ClaimStreamDto {
  @Optional() @StringField() @MaxLength(64) @Pattern(/^[A-Za-z0-9_-]{16,64}$/)
  token?: string;
}
