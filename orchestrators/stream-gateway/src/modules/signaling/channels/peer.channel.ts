import { Channel, OnSubscribe, Context, ChannelParam } from "@pso/channels";
import type { ChannelContext } from "@pso/channels";
import { PeerAccess } from "./peer-access";

/**
 * `peer.<peerId>`: the private inbox of one participant. The server publishes here the signaling messages addressed to that peer
 * (offer, answer, ICE candidates, restart requests, peer joined/left, presence for the broadcaster). Clients cannot publish to it.
 */
@Channel("peer.{peerId}", { visibility: "private", maxSubscribers: 1 })
export class PeerChannel {
  constructor(private readonly access: PeerAccess) {}

  @OnSubscribe()
  async authorize(@ChannelParam("peerId") peerId: string, @Context() context: ChannelContext): Promise<boolean> {
    return this.access.canSubscribe(context.user, { peerId, connectionId: context.connectionId });
  }
}
