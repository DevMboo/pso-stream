import { Channel, OnSubscribe, OnEvent, OnUnsubscribe, OnDisconnect, Payload, Context, ChannelParam } from "@pso/channels";
import type { ChannelContext } from "@pso/channels";
import { Scopes } from "@pso/http";
import type { QualityProfileId } from "../../../shared/quality";
import type { MediaInfo } from "../../sessions/domain/stream-session";
import { AudioChangedDto, StreamStatsDto, ThumbnailDto, IceCandidateDto, QualityChangedDto, RestartDto, SdpDto, SessionJoinDto, SessionLeaveDto, SessionReadyDto, type MediaInfoDto } from "../dto/signaling.dto";
import { SignalingService, type SignalKind } from "../services/signaling.service";
import { StreamAccess } from "./stream-access";

const media = (m: MediaInfoDto | undefined): MediaInfo | undefined =>
  m ? { width: m.width, height: m.height, fps: m.fps, audio: m.audio, surface: m.surface as MediaInfo["surface"] } : undefined;

/**
 * `stream.<sessionId>`: one broadcast. Subscribing requires the stream access policy (presence visibility: subscribers see who is
 * connected). Server events: session.state, session.started, session.ended, presence.updated, stream.quality.changed,
 * stream.audio.changed. Client commands below (stream.thumbnail: the broadcaster's home-page preview); each answers in the ack with `{ ok: true, ... }` or `{ ok: false, code }`.
 */
@Channel("stream.{sessionId}", { visibility: "presence" })
export class StreamChannel {
  constructor(private readonly access: StreamAccess, private readonly signaling: SignalingService) {}

  @OnSubscribe()
  @Scopes("stream:watch")
  async authorize(@ChannelParam("sessionId") sessionId: string, @Context() context: ChannelContext): Promise<boolean> {
    return this.access.canSubscribe(context.user, { sessionId });
  }

  @OnEvent("session.join")
  async join(@Payload(SessionJoinDto) _p: SessionJoinDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    void _p;
    if (!ctx.user) return { ok: false, code: "forbidden" };
    return this.signaling.join(sessionId, ctx.user, ctx.connectionId);
  }

  @OnEvent("session.ready")
  async ready(@Payload(SessionReadyDto) p: SessionReadyDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.signaling.ready(sessionId, ctx.connectionId, media(p.media), p.profile as QualityProfileId | undefined);
  }

  @OnEvent("session.leave")
  async leave(@Payload(SessionLeaveDto) _p: SessionLeaveDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    void _p;
    this.signaling.leave(sessionId, ctx.connectionId);
    return { ok: true };
  }

  @OnEvent("webrtc.offer")
  async offer(@Payload(SdpDto) p: SdpDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.#relay("webrtc.offer", sessionId, ctx, { to: p.to, epoch: p.epoch, sdp: p.sdp });
  }

  @OnEvent("webrtc.answer")
  async answer(@Payload(SdpDto) p: SdpDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.#relay("webrtc.answer", sessionId, ctx, { to: p.to, epoch: p.epoch, sdp: p.sdp });
  }

  @OnEvent("webrtc.ice-candidate")
  async candidate(@Payload(IceCandidateDto) p: IceCandidateDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.#relay("webrtc.ice-candidate", sessionId, ctx, {
      to: p.to, epoch: p.epoch, candidate: p.candidate, sdpMid: p.sdpMid ?? null, sdpMLineIndex: p.sdpMLineIndex ?? null, usernameFragment: p.usernameFragment ?? null,
    });
  }

  @OnEvent("webrtc.restart")
  async restart(@Payload(RestartDto) p: RestartDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.#relay("webrtc.restart", sessionId, ctx, { to: p.to });
  }

  @OnEvent("stream.quality.changed")
  @Scopes("stream:broadcast")
  async quality(@Payload(QualityChangedDto) p: QualityChangedDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    const m = media(p.media);
    return this.signaling.mediaChanged(sessionId, ctx.connectionId, { profile: p.profile as QualityProfileId, ...(m ? { media: m } : {}) });
  }

  @OnEvent("stream.audio.changed")
  @Scopes("stream:broadcast")
  async audio(@Payload(AudioChangedDto) p: AudioChangedDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.signaling.mediaChanged(sessionId, ctx.connectionId, { audio: p.enabled });
  }

  @OnEvent("stream.thumbnail")
  @Scopes("stream:broadcast")
  async thumbnail(@Payload(ThumbnailDto) p: ThumbnailDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.signaling.thumbnail(sessionId, ctx.connectionId, p.jpeg);
  }

  @OnEvent("stream.stats")
  async stats(@Payload(StreamStatsDto) p: StreamStatsDto, @ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext) {
    return this.signaling.stats(sessionId, ctx.connectionId, p);
  }

  @OnUnsubscribe()
  async unsubscribed(@ChannelParam("sessionId") sessionId: string, @Context() ctx: ChannelContext): Promise<void> {
    this.signaling.detach(sessionId, ctx.connectionId);
  }

  @OnDisconnect()
  async disconnected(@Context() ctx: ChannelContext): Promise<void> {
    this.signaling.detach(undefined, ctx.connectionId);
  }

  #relay(kind: SignalKind, sessionId: string, ctx: ChannelContext, payload: { to: string } & Record<string, unknown>) {
    return this.signaling.relay(kind, sessionId, ctx.connectionId, payload);
  }
}
