import { Injectable } from "@pso/http";
import type { Principal } from "@pso/security";
import { SignalingService } from "../services/signaling.service";

/**
 * Who may subscribe to `peer.<peerId>` (the private signaling inbox of one participant): only the connection the peer was bound to by
 * `session.join`, for its own user. Peer ids are random and unpredictable, but knowing one grants nothing.
 */
@Injectable()
export class PeerAccess {
  constructor(private readonly signaling: SignalingService) {}

  canSubscribe(user: Principal | null, resource: { peerId: string; connectionId: string }): boolean {
    return user !== null && this.signaling.ownsPeer(resource.peerId, resource.connectionId, user.subject);
  }
}
