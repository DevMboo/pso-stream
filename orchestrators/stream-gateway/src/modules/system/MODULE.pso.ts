import { defineModule } from "@pso/core";
import systemRoutes from "./routes/ROUTES.pso";
import { SystemController } from "./controllers/system.controller";
import sessionsModule from "../sessions/MODULE.pso";
import discordModule from "../discord/MODULE.pso";
import signalingModule from "../signaling/MODULE.pso";

// Operational status (administrators): sessions, viewers, real-time connections, memory, uptime and the Discord integration.
export default defineModule({
  name: "system",
  controllers: [SystemController],
  providers: [],
  routes: systemRoutes,
  imports: [sessionsModule, discordModule, signalingModule],
  exports: []
});
