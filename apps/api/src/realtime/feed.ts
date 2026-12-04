import type { RealtimeChangeEvent, RealtimePulse } from '@tournament/contracts';

/**
 * The most recent change events, in order, for screens that follow changes by asking
 * ("what happened after number N?") instead of holding a realtime connection.
 *
 * Kept in memory only: it is a few hundred small objects, and a server restart simply
 * tells every asker to reload (`reset`).
 */
export interface RealtimeFeed {
  push(event: RealtimeChangeEvent): void;
  /** What happened after `after` (omitted on the first ask: just report where things stand). */
  since(after: number | undefined, boot: string | undefined): RealtimePulse;
  /**
   * Resolves at the next push, after `timeoutMs`, or when `signal` aborts, whichever
   * comes first. Lets an asker wait for a change instead of asking again and again
   * (long polling, for screens that cannot hold a realtime connection).
   */
  waitForNext(timeoutMs: number, signal?: AbortSignal): Promise<void>;
}

export function createRealtimeFeed(options: { readonly capacity?: number; readonly boot?: string } = {}): RealtimeFeed {
  const capacity = options.capacity ?? 500;
  const boot = options.boot ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const entries: { seq: number; event: RealtimeChangeEvent }[] = [];
  let seq = 0;
  const waiting = new Set<() => void>();

  return {
    push(event) {
      seq += 1;
      entries.push({ seq, event });
      if (entries.length > capacity) entries.splice(0, entries.length - capacity);
      for (const wake of [...waiting]) wake();
    },
    waitForNext(timeoutMs, signal) {
      return new Promise<void>((resolve) => {
        if (signal?.aborted || timeoutMs <= 0) {
          resolve();
          return;
        }
        const done = () => {
          clearTimeout(timer);
          waiting.delete(done);
          signal?.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        waiting.add(done);
        signal?.addEventListener('abort', done, { once: true });
      });
    },
    since(after, askerBoot) {
      if (after === undefined || askerBoot === undefined) return { boot, seq, reset: false, events: [] };
      const oldest = entries[0]?.seq ?? seq + 1;
      // Another server run, a cursor from the future, or events already forgotten.
      if (askerBoot !== boot || after > seq || after + 1 < oldest) return { boot, seq, reset: true, events: [] };
      return { boot, seq, reset: false, events: entries.filter((entry) => entry.seq > after).map((entry) => entry.event) };
    },
  };
}
