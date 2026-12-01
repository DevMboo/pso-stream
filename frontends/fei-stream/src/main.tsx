import { startFei } from "@pso/frontend-react";
import { customMiddlewares, fei, feiRoutes } from "../.pso/generated/fei";
import { AppShell } from "./layouts/AppShell";
import { Crash, Forbidden, Loading, NotFound, RemoteUnavailable } from "./components/ShellPages";
import Login from "./pages/Login";
import "./styles/index.css";

// The whole bootstrap: the framework builds the router, the middleware pipeline and the shell from FEI.pso.ts and ROUTES.pso.ts.
// PSO Stream's session (Discord, HttpOnly cookie) is provided by AppShell; this file only chooses the visual pieces.
void startFei({
  fei,
  customMiddlewares,
  feiRoutes,
  Shell: AppShell,
  // every route is public at the shell level (the Discord session is checked by the pages and the orchestrator): same layout
  PublicShell: AppShell,
  pages: { Login, Forbidden, NotFound, RemoteUnavailable, Loading, Crash },
});
