import { defineRoutes } from "@pso/http";
import { SystemController } from "../controllers/system.controller";

// The authoritative endpoint registry of this module: only routes listed here can be activated.
export default defineRoutes({
  routes: [
    { method: "GET", path: "/system/status", controller: SystemController, action: "status", security: { guard: "jwt", roles: ["admin"] } }
  ]
});
