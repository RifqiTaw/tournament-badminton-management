import type { RequestHandler } from 'express';

import type { RealtimePublisher } from '../application/realtime-publisher.js';

/**
 * A very short memory for the public (signed-out) GET endpoints.
 *
 * With hundreds of spectators watching the same live matches, almost every request asks
 * for the same data. Answering from memory means the database does one read per URL
 * instead of one per spectator.
 *
 * It never serves data older than a change: every realtime publication (a score, a
 * schedule or bracket change) empties it first, so the refetch a realtime event triggers
 * always reads fresh data. The time limit only bounds a change that publishes nothing.
 * Only successful GETs are stored, and nothing here depends on who is asking: the public
 * routes ignore the caller's identity.
 */
export interface PublicCache {
  readonly middleware: RequestHandler;
  /** Forgets everything stored so far. */
  invalidate(): void;
}

interface Entry {
  readonly body: unknown;
  readonly generation: number;
  readonly expiresAt: number;
}

export interface PublicCacheOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

export function createPublicCache(options: PublicCacheOptions = {}): PublicCache {
  const ttlMs = options.ttlMs ?? 3000;
  const maxEntries = options.maxEntries ?? 500;
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  // An answer still being computed when a change lands must not be stored afterwards.
  let generation = 0;

  const middleware: RequestHandler = (request, response, next) => {
    if (request.method !== 'GET') {
      next();
      return;
    }
    const key = request.originalUrl;
    const hit = entries.get(key);
    if (hit !== undefined && hit.generation === generation && hit.expiresAt > now()) {
      const body = hit.body as { meta?: Record<string, unknown> };
      response.setHeader('x-cache', 'HIT');
      // Same data, but each answer keeps its own request id for tracing.
      response.json({ ...body, meta: { ...body.meta, requestId: request.requestId } });
      return;
    }
    entries.delete(key);

    const startedAt = generation;
    const send = response.json.bind(response);
    response.setHeader('x-cache', 'MISS');
    response.json = (body: unknown) => {
      if (response.statusCode === 200 && startedAt === generation) {
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value as string);
        entries.set(key, { body, generation: startedAt, expiresAt: now() + ttlMs });
      }
      return send(body);
    };
    next();
  };

  return {
    middleware,
    invalidate() {
      generation += 1;
      entries.clear();
    },
  };
}

/**
 * Empties the cache before every realtime publication, so a screen reacting to an event
 * never gets an answer from before the change that caused it.
 */
export function invalidatingPublisher(publisher: RealtimePublisher, invalidate: () => void): RealtimePublisher {
  return {
    tournamentChanged: (id) => { invalidate(); return publisher.tournamentChanged(id); },
    categoryChanged: (id) => { invalidate(); return publisher.categoryChanged(id); },
    matchChanged: (id) => { invalidate(); return publisher.matchChanged(id); },
  };
}
