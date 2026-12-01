/** Lifecycle of a broadcast session. Transitions not listed here are refused. */
export const STREAM_STATES = ["CREATED", "WAITING_CAPTURE", "LIVE", "RECONNECTING", "ENDING", "ENDED", "EXPIRED", "FAILED"] as const;
export type StreamState = (typeof STREAM_STATES)[number];

const TRANSITIONS: Readonly<Record<StreamState, readonly StreamState[]>> = {
  CREATED: ["WAITING_CAPTURE", "ENDING", "EXPIRED", "FAILED"],
  WAITING_CAPTURE: ["LIVE", "ENDING", "EXPIRED", "FAILED"],
  LIVE: ["RECONNECTING", "ENDING", "FAILED"],
  RECONNECTING: ["LIVE", "ENDING", "EXPIRED", "FAILED"],
  ENDING: ["ENDED"],
  ENDED: [],
  EXPIRED: [],
  FAILED: [],
};

export const TERMINAL_STATES: readonly StreamState[] = ["ENDED", "EXPIRED", "FAILED"];
/** States in which a session counts against the limits (it holds, or is about to hold, a broadcaster's upload). */
export const ACTIVE_STATES: readonly StreamState[] = ["CREATED", "WAITING_CAPTURE", "LIVE", "RECONNECTING"];
/** States in which viewers may join. */
export const WATCHABLE_STATES: readonly StreamState[] = ["LIVE", "RECONNECTING"];

export const canTransition = (from: StreamState, to: StreamState): boolean => TRANSITIONS[from].includes(to);
export const isTerminal = (s: StreamState): boolean => TERMINAL_STATES.includes(s);
export const isActive = (s: StreamState): boolean => ACTIVE_STATES.includes(s);
export const isWatchable = (s: StreamState): boolean => WATCHABLE_STATES.includes(s);

export class InvalidTransitionError extends Error {
  constructor(readonly from: StreamState, readonly to: StreamState) {
    super(`invalid stream transition ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export type EndReason =
  | "broadcaster" // the broadcaster ended it (page, Discord command or browser "stop sharing")
  | "admin" // an administrator ended it
  | "capture-timeout" // the screen was never shared in time
  | "reconnect-timeout" // the broadcaster did not come back in time
  | "server-shutdown" // the application stopped
  | "failed"; // unrecoverable error
