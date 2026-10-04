import type { Request, RequestHandler } from 'express';

import { ApplicationError } from '../application/errors.js';

interface RateLimitOptions {
  readonly limit: number;
  readonly windowMs?: number;
  readonly exponentialBackoff?: boolean;
  readonly key?: (request: Request) => string;
}

interface Counter {
  count: number;
  windowStartedAt: number;
  blockedUntil: number;
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const windowMs = options.windowMs ?? 60_000;
  const counters = new Map<string, Counter>();

  return (request, response, next) => {
    const now = Date.now();
    const key = options.key?.(request) ?? request.ip ?? 'unknown';
    let counter = counters.get(key);
    if (counter === undefined || now - counter.windowStartedAt >= windowMs) {
      counter = { count: 0, windowStartedAt: now, blockedUntil: 0 };
      counters.set(key, counter);
    }
    if (now < counter.blockedUntil) {
      const retryAfter = Math.ceil((counter.blockedUntil - now) / 1000);
      response.setHeader('retry-after', retryAfter);
      next(new ApplicationError('RATE_LIMITED', 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.', { retryAfter }));
      return;
    }

    counter.count += 1;
    const remaining = Math.max(0, options.limit - counter.count);
    response.setHeader('ratelimit-limit', options.limit);
    response.setHeader('ratelimit-remaining', remaining);
    response.setHeader('ratelimit-reset', Math.ceil((counter.windowStartedAt + windowMs) / 1000));
    if (counter.count > options.limit) {
      const excess = counter.count - options.limit;
      const penaltyMs = options.exponentialBackoff
        ? Math.min(windowMs, 1000 * 2 ** excess)
        : counter.windowStartedAt + windowMs - now;
      counter.blockedUntil = now + penaltyMs;
      const retryAfter = Math.max(1, Math.ceil(penaltyMs / 1000));
      response.setHeader('retry-after', retryAfter);
      next(new ApplicationError('RATE_LIMITED', 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.', { retryAfter }));
      return;
    }

    if (counters.size > 10_000) {
      for (const [candidateKey, candidate] of counters) {
        if (now - candidate.windowStartedAt >= windowMs && now >= candidate.blockedUntil) counters.delete(candidateKey);
      }
    }
    next();
  };
}
