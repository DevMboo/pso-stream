import { createApiClient, PsoApiError } from "@pso/frontend-client";

/**
 * The orchestrator client of PSO Stream (official PSO API client, native fetch). The session is an HttpOnly cookie set by the
 * orchestrator after Discord sign-in: the page never sees it. Unsafe requests carry the session's anti-CSRF token in X-CSRF-Token
 * (the client adds it from `getCsrfToken`). Paths are relative to /api on the same origin; absolute URLs are refused by the client.
 */
let csrfToken: string | undefined;

export const setCsrfToken = (t: string | undefined): void => { csrfToken = t; };

export const api = createApiClient({
  basePath: "/api",
  credentials: "same-origin",
  timeoutMs: 15_000,
  auth: { getAccessToken: () => undefined, getCsrfToken: () => csrfToken },
});

/** A stable error code for the interface: the `error` member of the orchestrator's problem, or the HTTP status. */
export function errorCode(e: unknown): string {
  if (e instanceof PsoApiError) {
    const p = e.problem as { error?: unknown } | undefined;
    if (p && typeof p.error === "string") return p.error;
    if (e.status) return `http-${e.status}`;
    return e.kind;
  }
  return "unexpected";
}

export const isUnauthorized = (e: unknown): boolean => e instanceof PsoApiError && e.status === 401;

export { PsoApiError };
