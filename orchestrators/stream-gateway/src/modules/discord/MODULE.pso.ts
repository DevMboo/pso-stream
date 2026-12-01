import { defineModule } from "@pso/core";
import discordRoutes from "./routes/ROUTES.pso";
import { DiscordService } from "./services/discord.service";
import { AnnouncerService } from "./services/announcer.service";
import { CommandsService } from "./services/commands.service";
import { DiscordLifecycleHook } from "./hooks/discord-lifecycle.hook";
import sessionsModule from "../sessions/MODULE.pso";

// Discord integration: the bot (slash commands, announcements) and member/voice lookups. It exposes no HTTP route.
export default defineModule({
  name: "discord",
  controllers: [],
  providers: [DiscordService, AnnouncerService, CommandsService, DiscordLifecycleHook],
  routes: discordRoutes,
  imports: [sessionsModule],
  exports: [DiscordService]
});
