import { CustomGuard } from "@pso/security";
import { authenticateRequest } from "../../shared/security/authenticate";

/**
 * Authentication of PSO Stream. The framework "jwt" guard is replaced on purpose, through the official mechanism:
 * pso.config.json declares `security.authentication.provider = "custom"` with `customProvider = "discord-session"`, and this guard is
 * created with CustomGuard.create. Identity comes from the server-side session created after Discord OAuth2 (see modules/auth); the
 * guard hands the framework a Principal so the scopes (stream:watch, stream:broadcast) and roles (admin) declared in ROUTES.pso.ts and
 * on channel handlers are enforced centrally. PSO Channels authenticates WebSocket connections through this same guard.
 */
export default CustomGuard.create({
  provider: "discord-session",
  verify: (req) => {
    const r = authenticateRequest(req);
    return r.allow ? { allow: true, principal: r.principal } : { allow: false, status: r.status };
  },
});
