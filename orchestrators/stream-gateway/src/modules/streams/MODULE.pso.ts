import { defineModule } from "@pso/core";
import streamsRoutes from "./routes/ROUTES.pso";
import { StreamsController } from "./controllers/streams.controller";
import sessionsModule from "../sessions/MODULE.pso";
import discordModule from "../discord/MODULE.pso";

// HTTP API of streams: list, details with the caller's access decision, start from the web, claim the private link, end.
export default defineModule({
  name: "streams",
  controllers: [StreamsController],
  providers: [],
  routes: streamsRoutes,
  imports: [sessionsModule, discordModule],
  exports: []
});
