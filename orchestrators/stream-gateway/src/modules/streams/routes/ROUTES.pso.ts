import { defineRoutes } from "@pso/http";
import { StreamsController } from "../controllers/streams.controller";

// The authoritative endpoint registry of this module: only routes listed here can be activated.
export default defineRoutes({
  routes: [
    { method: "GET", path: "/streams", controller: StreamsController, action: "list", security: { guard: "jwt", scopes: ["stream:watch"] } },
    { method: "GET", path: "/streams/:id", controller: StreamsController, action: "get", security: { guard: "jwt", scopes: ["stream:watch"] } },
    { method: "GET", path: "/streams/:id/thumbnail", controller: StreamsController, action: "thumbnail", security: { guard: "jwt", scopes: ["stream:watch"] } },
    { method: "POST", path: "/streams", controller: StreamsController, action: "create", security: { guard: "jwt", scopes: ["stream:broadcast"] } },
    { method: "POST", path: "/streams/:id/claim", controller: StreamsController, action: "claim", security: { guard: "jwt", scopes: ["stream:broadcast"] } },
    { method: "DELETE", path: "/streams/:id", controller: StreamsController, action: "end", security: { guard: "jwt", scopes: ["stream:watch"] } }
  ]
});
