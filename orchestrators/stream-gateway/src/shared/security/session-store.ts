import { randomId, sha256 } from "./crypto";
import type { Grants } from "./grants";

export interface UserProfile {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly avatarUrl: string;
}

export interface UserSession {
  /** hash of the cookie value: the raw value exists only in the browser's HttpOnly cookie */
  readonly key: string;
  readonly userId: string;
  readonly csrfToken: string;
  profile: UserProfile;
  grants: Grants;
  grantsCheckedAt: number;
  readonly createdAt: number;
  readonly expiresAt: number;
}

const MAX_SESSIONS = 5000;
const MAX_PER_USER = 5;

/**
 * Server-side web sessions, in memory (first version: a restart signs everybody out, which is acceptable for a personal server).
 * The browser holds only an opaque random value in an HttpOnly cookie; the store keys sessions by its SHA-256.
 */
export class SessionStore {
  readonly #sessions = new Map<string, UserSession>();
  #timer: NodeJS.Timeout | undefined;
  constructor(private readonly now: () => number = Date.now) {}

  /** Creates a session and returns the raw cookie value (shown once). */
  create(profile: UserProfile, grants: Grants, ttlSeconds: number): { cookieValue: string; session: UserSession } {
    this.sweep();
    const mine = [...this.#sessions.values()].filter((s) => s.userId === profile.id).sort((a, b) => a.createdAt - b.createdAt);
    while (mine.length >= MAX_PER_USER) this.#sessions.delete(mine.shift()!.key);
    if (this.#sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.#sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (oldest) this.#sessions.delete(oldest.key);
    }
    const cookieValue = randomId(32);
    const t = this.now();
    const session: UserSession = {
      key: sha256(cookieValue),
      userId: profile.id,
      csrfToken: randomId(24),
      profile,
      grants,
      grantsCheckedAt: t,
      createdAt: t,
      expiresAt: t + ttlSeconds * 1000,
    };
    this.#sessions.set(session.key, session);
    return { cookieValue, session };
  }

  /** The live session for a raw cookie value, or undefined (an expired session is removed on access). */
  fromCookie(cookieValue: string | undefined): UserSession | undefined {
    if (!cookieValue || cookieValue.length > 128) return undefined;
    return this.byKey(sha256(cookieValue));
  }

  byKey(key: string): UserSession | undefined {
    const s = this.#sessions.get(key);
    if (!s) return undefined;
    if (s.expiresAt <= this.now()) {
      this.#sessions.delete(key);
      return undefined;
    }
    return s;
  }

  /** Profile of a user from their most recent live session. */
  profileOf(userId: string): UserProfile | undefined {
    let best: UserSession | undefined;
    const t = this.now();
    for (const s of this.#sessions.values()) if (s.userId === userId && s.expiresAt > t && (!best || s.createdAt > best.createdAt)) best = s;
    return best?.profile;
  }

  updateGrants(key: string, grants: Grants): void {
    const s = this.#sessions.get(key);
    if (s) {
      s.grants = grants;
      s.grantsCheckedAt = this.now();
    }
  }

  destroy(key: string): boolean {
    return this.#sessions.delete(key);
  }

  destroyUser(userId: string): number {
    let n = 0;
    for (const [k, s] of this.#sessions) if (s.userId === userId) { this.#sessions.delete(k); n++; }
    return n;
  }

  sweep(): number {
    const t = this.now();
    let n = 0;
    for (const [k, s] of this.#sessions) if (s.expiresAt <= t) { this.#sessions.delete(k); n++; }
    return n;
  }

  get size(): number {
    return this.#sessions.size;
  }

  startSweeper(intervalMs = 60_000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.sweep(), intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#sessions.clear();
  }
}

/**
 * The process-wide store. Guards are plain functions loaded by the framework (they are not constructed by the dependency container),
 * so the store they read is a module singleton shared with the auth module.
 */
export const sessionStore = new SessionStore();
