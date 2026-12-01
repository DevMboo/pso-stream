import { defineRoutes } from "@pso/http";
import { AuthController } from "../controllers/auth.controller";

// The authoritative endpoint registry of this module: only routes listed here can be activated.
// "jwt" is the application's custom guard (Discord session, see src/.app/guards/jwt.guard.ts).
export default defineRoutes({
  routes: [
    { method: "GET", path: "/auth/login", controller: AuthController, action: "login", security: { public: true } },
    { method: "GET", path: "/auth/callback", controller: AuthController, action: "callback", security: { public: true } },
    { method: "GET", path: "/auth/me", controller: AuthController, action: "me", security: { guard: "jwt" } },
    { method: "POST", path: "/auth/channel-token", controller: AuthController, action: "channelToken", security: { guard: "jwt" } },
    { method: "POST", path: "/auth/logout", controller: AuthController, action: "logout", security: { guard: "jwt" } }
  ]
});
