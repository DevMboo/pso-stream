import { createPsoChannels } from "@pso/channels-client";
import { api } from "./api";

type Channels = ReturnType<typeof createPsoChannels>;

let instance: Channels | undefined;

/**
 * The single real-time connection of the page (official PSO Channels client). It authenticates with a short-lived ticket from
 * POST /auth/channel-token (cookie + CSRF), sent in the protocol's auth frame, never in the URL, and renewed before it expires.
 * Development: /api/channels is proxied to the orchestrator by the FEI dev server; production: by the reverse proxy (wss://).
 */
export function channels(): Channels {
  instance ??= createPsoChannels({
    url: "/api/channels",
    getToken: async () => (await api.post<{ token: string }>("/auth/channel-token")).token,
    reconnect: { minDelayMs: 500, maxDelayMs: 10_000 },
  });
  return instance;
}

export function closeChannels(): void {
  instance?.close();
  instance = undefined;
}
