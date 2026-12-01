import { defineFrontendRoutes } from "@pso/frontend";

// Routes the SHELL itself owns (PSO Stream has no microfrontend). Access to data is decided by the orchestrator; the pages show the
// sign-in screen when there is no session.
export default defineFrontendRoutes({
  routes: [
    { path: "/", page: "./src/pages/Home.tsx", title: "Início", public: true },
    { path: "/login", page: "./src/pages/Login.tsx", title: "Entrar", public: true },
    { path: "/watch/:id", page: "./src/pages/Watch.tsx", title: "Assistir", public: true },
    { path: "/broadcast/:id", page: "./src/pages/Broadcast.tsx", title: "Transmitir", public: true },
  ],
});
