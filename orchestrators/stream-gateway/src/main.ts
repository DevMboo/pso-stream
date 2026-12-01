import "reflect-metadata";
import { resolve } from "node:path";
import { bootstrap, log, shutdownOnSignals, StartupError } from "@pso/http";
import { AppConfigError, appConfig } from "./.app/configs/app.config";

// PSO Stream: validate the application's configuration first, so a missing Discord credential or secret stops the process with the
// exact variable to set instead of a partially working application.
let publicOrigin: string;
try {
  publicOrigin = appConfig().publicOrigin;
} catch (e) {
  log("error", "startup failed", { error: e instanceof AppConfigError ? e.message : (e as Error).message });
  process.exit(1);
}

// The browser opens the FEI on APP_PUBLIC_URL; PSO Channels must accept exactly that origin for the WebSocket (unless set explicitly).
process.env["PSO_CHANNELS_ALLOWED_ORIGINS"] ??= publicOrigin;

// The runtime activates an endpoint only if it is declared in a module's ROUTES.pso.ts, the module is valid
// (MODULE.pso.ts) and the controller action is compatible. Nothing is exposed implicitly.
bootstrap({ appDir: __dirname, workspaceFile: process.env["PSO_WORKSPACE"] ?? resolve(__dirname, "..", "..", "..", "pso.workspace.json"), port: Number(process.env["PORT"] ?? 3000) })
  // SIGINT / SIGTERM: stop accepting, let running requests finish within http.shutdown.graceMs, run the lifecycle hooks (streams are
  // ended, the bot disconnects), release the dependents, exit 0.
  .then((app) => { shutdownOnSignals(app); })
  .catch((e: Error) => {
    log("error", "startup failed", { error: e.message, diagnostics: e instanceof StartupError ? e.diagnostics.map((d) => d.code) : undefined });
    process.exit(1);
  });
