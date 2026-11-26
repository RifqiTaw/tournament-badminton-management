import type { RequestHandler } from 'express';

export interface PublicCacheControlOptions {
  /** How long a shared cache (a CDN such as Cloudflare) may reuse an answer. */
  readonly sharedMaxAgeSeconds?: number;
  /** The configured browser origins (`CORS_ORIGIN`). */
  readonly allowedOrigins: readonly string[];
}

/**
 * Lets a CDN in front of the server answer the public GET endpoints.
 *
 * - A successful answer may be reused by shared caches for a few seconds (browsers always
 *   ask again: `max-age=0`). The public answers do not depend on who asks.
 * - Failures (not found, paused live scores, rate limits) are never stored.
 * - With a single allowed origin, that origin is always named in the CORS headers. A CDN
 *   keeps one copy per URL whatever the caller's `Origin` header was, and a copy first
 *   fetched without one (a curl, a monitor) would otherwise lack them and break every
 *   browser that is served it afterwards.
 *
 * The server's own short memory (`public-cache.ts`) is unaffected, and still empties the
 * moment a score changes; the CDN copy lives at most `sharedMaxAgeSeconds` longer.
 */
export function publicCacheControl(options: PublicCacheControlOptions): RequestHandler {
  const sharedMaxAge = options.sharedMaxAgeSeconds ?? 3;
  const fixedOrigin = options.allowedOrigins.length === 1 ? options.allowedOrigins[0] : undefined;
  return (request, response, next) => {
    if (request.method !== 'GET') {
      next();
      return;
    }
    if (fixedOrigin !== undefined) {
      response.setHeader('access-control-allow-origin', fixedOrigin);
      response.setHeader('access-control-allow-credentials', 'true');
      response.vary('Origin');
    }
    const send = response.json.bind(response);
    response.json = (body: unknown) => {
      response.setHeader('cache-control', response.statusCode === 200 ? `public, max-age=0, s-maxage=${sharedMaxAge}` : 'no-store');
      return send(body);
    };
    next();
  };
}
