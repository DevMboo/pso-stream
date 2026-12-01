import { defineModule } from "@pso/core";
import signalingRoutes from "./routes/ROUTES.pso";
import { SignalingService } from "./services/signaling.service";
import { StreamChannel } from "./channels/stream.channel";
import { StreamAccess } from "./channels/stream-access";
import { PeerChannel } from "./channels/peer.channel";
import { PeerAccess } from "./channels/peer-access";
import sessionsModule from "../sessions/MODULE.pso";
import discordModule from "../discord/MODULE.pso";

// WebRTC signaling, presence and viewers over PSO Channels (control messages only: media never reaches the server).
export default defineModule({
  name: "signaling",
  controllers: [],
  providers: [SignalingService, StreamAccess, PeerAccess],
  channels: [StreamChannel, PeerChannel],
  routes: signalingRoutes,
  imports: [sessionsModule, discordModule],
  exports: [SignalingService]
});
