import { defineFEI } from "@pso/frontend";

// The application shell of PSO Stream. This file is DATA (it is read, never executed): literals only.
//   - the orchestrator (stream-gateway) is the only backend this application may call, under /api on the same origin
//   - sign-in is Discord OAuth2 handled by the orchestrator with an HttpOnly session cookie (PSO's FEI session manager supports OIDC and
//     development tokens, not cookie sessions), so the shell's own token sign-in is off ("none") and the pages use the session
//     through src/app/session.tsx. The orchestrator authorizes every request and every real-time subscription.
export default defineFEI({
  name: "fei-stream",

  server: { port: 4200 },

  orchestrator: { service: "stream-gateway", basePath: "/api" },

  security: { authentication: "none", session: "none", loginPath: "/login" },

  middlewares: ["context", "telemetry"],

  locale: { default: "pt-BR", supported: ["pt-BR"] },

  microfrontends: [],
});
