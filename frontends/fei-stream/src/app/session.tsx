import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { api, isUnauthorized, setCsrfToken } from "./api";
import { closeChannels } from "./channels";
import type { Me } from "./types";

export type SessionStatus = "loading" | "signed-in" | "signed-out" | "error";

interface SessionSnapshot {
  status: SessionStatus;
  me: Me | null;
}

interface SessionValue extends SessionSnapshot {
  canBroadcast: boolean;
  isAdmin: boolean;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
}

/**
 * The member's web session, read from the orchestrator (GET /auth/me). The browser keeps no credential of its own: the HttpOnly cookie
 * travels with same-origin requests, and the anti-CSRF token from /auth/me is kept in memory for unsafe requests.
 * A module-level store (not a React context): the framework may render some pages (the sign-in page) outside the shell layout.
 */
let snapshot: SessionSnapshot = { status: "loading", me: null };
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();
const set = (s: SessionSnapshot) => { snapshot = s; for (const l of listeners) l(); };

async function refresh(): Promise<void> {
  loading ??= (async () => {
    try {
      const m = await api.get<Me>("/auth/me");
      setCsrfToken(m.csrfToken);
      set({ status: "signed-in", me: m });
    } catch (e) {
      setCsrfToken(undefined);
      set({ status: isUnauthorized(e) ? "signed-out" : "error", me: null });
    } finally {
      loading = undefined;
    }
  })();
  return loading;
}

async function signOut(): Promise<void> {
  try { await api.post("/auth/logout"); } catch { /* the session may already be gone */ }
  closeChannels();
  setCsrfToken(undefined);
  set({ status: "signed-out", me: null });
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useStreamSession(): SessionValue {
  const s = useSyncExternalStore(subscribe, () => snapshot);
  useEffect(() => { if (s.status === "loading" && !loading) void refresh(); }, [s.status]);
  return {
    ...s,
    canBroadcast: !!s.me?.scopes.includes("stream:broadcast"),
    isAdmin: !!s.me?.roles.includes("admin"),
    refresh,
    signOut,
  };
}

/** Kept for the layout: starts loading the session as soon as the shell mounts. */
export function SessionProvider({ children }: { children: ReactNode }) {
  useEffect(() => { if (snapshot.status === "loading" && !loading) void refresh(); }, []);
  return <>{children}</>;
}

/** Where to send someone without a session: the sign-in page, then back here. */
export function loginPath(returnTo: string): string {
  return `/login?returnTo=${encodeURIComponent(returnTo)}`;
}
