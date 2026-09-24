/**
 * Injected time (ADR-001).
 *
 * The engine never calls `Date.now()`. When a transition needs to stamp a moment
 * (match started, stage activated) the caller supplies a clock. Tests use a fixed
 * clock, which is what makes state-machine assertions exact rather than approximate.
 *
 * Timestamps are ISO-8601 UTC strings rather than `Date` objects: the engine has no
 * reason to do date arithmetic, and a string is trivially serialisable and comparable.
 * Producing the string is the application layer's job — the engine only reads it.
 */
export interface Clock {
  /** Current instant as an ISO-8601 UTC string, e.g. "2026-09-20T09:15:00.000Z". */
  now(): string;
}

/** A clock frozen at one instant. The default choice inside the engine's tests. */
export function fixedClock(isoTimestamp: string): Clock {
  return { now: () => isoTimestamp };
}
