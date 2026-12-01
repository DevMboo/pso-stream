import { defineModule } from "@pso/core";
import authRoutes from "./routes/ROUTES.pso";
import { AuthController } from "./controllers/auth.controller";
import { AuthService } from "./services/auth.service";
import { DiscordOAuthClient } from "./services/discord-oauth.client";
import discordModule from "../discord/MODULE.pso";

// Discord OAuth2 sign-in, the HttpOnly web session and the short-lived real-time credential.
export default defineModule({
  name: "auth",
  controllers: [AuthController],
  providers: [AuthService, DiscordOAuthClient],
  routes: authRoutes,
  imports: [discordModule],
  exports: [AuthService]
});
