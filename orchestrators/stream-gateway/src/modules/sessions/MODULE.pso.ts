import { defineModule } from "@pso/core";
import sessionsRoutes from "./routes/ROUTES.pso";
import { StreamsService } from "./services/streams.service";

// Stream session management: the in-memory sessions, their state machine, limits and timers. No HTTP route of its own; the streams
// module exposes the API, the discord and signaling modules use the service.
export default defineModule({
  name: "sessions",
  controllers: [],
  providers: [StreamsService],
  routes: sessionsRoutes,
  imports: [],
  exports: [StreamsService]
});
