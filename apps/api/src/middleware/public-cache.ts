import type { Request, RequestHandler } from 'express';

import type { RealtimePublisher } from '../application/realtime-publisher.js';

/**
 * A very short memory for the public (signed-out) GET endpoints.
 *
 * With hundreds of spectators watching the same live matches, almost every request asks
 * for the same data. Answering from memory means the database does one read per URL
 * instead of one per spectator.
 *
 * Every realtime publication (a score, a schedule or bracket change) marks what is stored
 * as out of date, so the next request reads fresh data. The time limit only bounds a
 * change that publishes nothing. Only successful GETs are stored, and nothing here
 * depends on who is asking: the public routes ignore the caller's identity.
 *
 * **No stampede after a change.** A score change empties the memory every few seconds
 * while courts are playing, and a fresh read is slow on a shared host (most of a second).
 * Without care, every viewer polling in that moment would start the same database read,
 * each holding one of the host's few concurrent-request slots. Instead, while one request
 * reads the fresh answer, the others asking for the same polled URL get the previous one
 * at once (`x-cache: STALE`, never older than `staleMs`); their next poll a few seconds
 * later brings the new score. Only polling requests are answered that way: a page that
 * refetches *because* it was told about a change must never get an answer from before it.
 */
export interface PublicCache {
  readonly middleware: RequestHandler;
  /** Marks everything stored so far as out of date. */
  invalidate(): void;
}

interface Entry {
  readonly body: unknown;
  readonly generation: number;
  readonly storedAt: number;
  readonly expiresAt: number;
}

export interface PublicCacheOptions {
  readonly ttlMs?: number;
  /** The oldest answer handed to a polling viewer while a fresh one is being read. */
  readonly staleMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

/**
 * A viewer's regular poll (a tournament's live list, or a match followed with `?live=1`),
 * as opposed to a page load or a refetch after a change (`rev`), which must be fresh.
 */
export function isPolledRequest(request: Request): boolean {
  if (request.path.endsWith('/live')) return true;
  return request.query['live'] === '1' && request.query['rev'] === undefined;
}

export function createPublicCache(options: PublicCacheOptions = {}): PublicCache {
  const ttlMs = options.ttlMs ?? 3000;
  const staleMs = options.staleMs ?? 15_000;
  const maxEntries = options.maxEntries ?? 500;
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  /** URLs whose fresh answer is being read right now. */
  const reading = new Set<string>();
  // An answer still being computed when a change lands must not be stored afterwards.
  let generation = 0;

  const answer = (request: Request, response: Parameters<RequestHandler>[1], entry: Entry, label: 'HIT' | 'STALE') => {
    const body = entry.body as { meta?: Record<string, unknown> };
    response.setHeader('x-cache', label);
    // Same data, but each answer keeps its own request id for tracing.
    response.json({ ...body, meta: { ...body.meta, requestId: request.requestId } });
  };

  const middleware: RequestHandler = (request, response, next) => {
    if (request.method !== 'GET') {
      next();
      return;
    }
    const key = request.originalUrl;
    const time = now();
    const stored = entries.get(key);
    if (stored !== undefined && stored.generation === generation && stored.expiresAt > time) {
      answer(request, response, stored, 'HIT');
      return;
    }
    if (stored !== undefined && reading.has(key) && time - stored.storedAt <= staleMs && isPolledRequest(request)) {
      answer(request, response, stored, 'STALE');
      return;
    }

    const startedAt = generation;
    reading.add(key);
    const done = () => reading.delete(key);
    response.once('finish', done);
    response.once('close', done);
    const send = response.json.bind(response);
    response.setHeader('x-cache', 'MISS');
    response.json = (body: unknown) => {
      if (response.statusCode === 200 && startedAt === generation) {
        if (!entries.has(key) && entries.size >= maxEntries) entries.delete(entries.keys().next().value as string);
        entries.set(key, { body, generation: startedAt, storedAt: now(), expiresAt: now() + ttlMs });
      }
      return send(body);
    };
    next();
  };

  return {
    middleware,
    invalidate() {
      // Kept, not cleared: an out-of-date answer may still tide polling viewers over.
      generation += 1;
    },
  };
}

/**
 * Marks the cache out of date before every realtime publication, so a screen reacting to
 * an event never gets an answer from before the change that caused it.
 */
export function invalidatingPublisher(publisher: RealtimePublisher, invalidate: () => void): RealtimePublisher {
  return {
    tournamentChanged: (id) => { invalidate(); return publisher.tournamentChanged(id); },
    categoryChanged: (id) => { invalidate(); return publisher.categoryChanged(id); },
    matchChanged: (id) => { invalidate(); return publisher.matchChanged(id); },
  };
}
