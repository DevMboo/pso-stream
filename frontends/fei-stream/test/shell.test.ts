import "@pso/testing/dom";
import { test } from "node:test";
import { assertMatches } from "@pso/testing";
import { createTestFeiRuntime } from "@pso/testing/frontend";
import { readDecl } from "@pso/frontend/node";
import type { FrontendRoute } from "@pso/frontend";
import { customMiddlewares, fei } from "../.pso/generated/fei";

// PSO Testing: the shell's REAL navigation pipeline (FEI.pso.ts, ROUTES.pso.ts, its middlewares). No browser.
// PSO Stream's sign-in is the orchestrator's Discord session (not the FEI token session), so the shell lets every route through and
// the pages show the sign-in screen when /api/auth/me answers 401. Access to data is enforced by the orchestrator.
const dir = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const routes = (readDecl(`${dir}ROUTES.pso.ts`, "defineFrontendRoutes").value as { routes: FrontendRoute[] }).routes;
const at = (pathname: string) => ({ pathname, search: "", hash: "" });

for (const path of ["/", "/login", "/watch/abcdefghijklmnopqrstuvwx", "/broadcast/abcdefghijklmnopqrstuvwx"]) {
  test(`the shell opens ${path} and leaves authentication to the application session`, async () => {
    const { runtime } = await createTestFeiRuntime({ fei, routes, customMiddlewares, framework: "react", identity: null });
    assertMatches(await runtime.check(at(path)), { type: "continue" });
  });
}
