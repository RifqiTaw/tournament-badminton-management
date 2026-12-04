import type { RealtimeChangeEvent } from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { ApplicationContext, Principal } from '../../application/context.js';
import { success } from '../../http/responses.js';
import { validate } from '../../middleware/validation.js';
import type { RealtimeFeed } from '../../realtime/feed.js';
import { mayFollowTournament } from '../../realtime/server.js';

const pulseQuery = z.object({
  after: z.coerce.number().int().min(0).optional(),
  boot: z.string().min(1).max(64).optional(),
  /**
   * Seconds to hold the answer while there is nothing new (long polling): it is sent
   * as soon as a change arrives. Omitted or 0 answers at once, as before. Kept under
   * every proxy's timeout on the way (Next 30 s, nginx 60 s).
   */
  wait: z.coerce.number().int().min(0).max(25).optional(),
  /** Only this tournament's changes (and only they end a wait). */
  tournamentId: z.string().min(1).max(64).optional(),
  /**
   * A court monitor: of match changes, only those on this court or of the matches it
   * names in `matchIds` (what it shows and what is next, even once moved away). Other
   * changes (a tournament or category changed, a match without a score) still pass.
   */
  courtId: z.string().min(1).max(64).optional(),
  matchIds: z.string().max(400).optional(),
});

function concerns(event: RealtimeChangeEvent, courtId: string | undefined, matchIds: ReadonlySet<string>): boolean {
  if (courtId === undefined || event.type !== 'match.changed' || event.score === undefined) return true;
  return event.score.courtId === courtId || matchIds.has(event.matchId);
}

/** How long "this person may follow that tournament" is remembered. */
const ACCESS_TTL_MS = 60_000;

/**
 * Change events for signed-in screens that do not hold a realtime connection (an admin
 * on a host that limits concurrent requests). Answered from memory: only a tournament
 * seen for the first time costs a database read.
 */
export function realtimeRoutes(context: ApplicationContext, feed: RealtimeFeed) {
  const router = Router();
  const access = new Map<string, { readonly allowed: boolean; readonly until: number }>();

  async function mayFollow(principal: Principal, tournamentId: string): Promise<boolean> {
    const key = `${principal.id}:${tournamentId}`;
    const now = Date.now();
    const known = access.get(key);
    if (known !== undefined && known.until > now) return known.allowed;
    const allowed = await mayFollowTournament(context, principal, tournamentId);
    if (access.size >= 5_000) access.clear();
    access.set(key, { allowed, until: now + ACCESS_TTL_MS });
    return allowed;
  }

  router.get('/pulse', validate('query', pulseQuery), async (request, response) => {
    const { after, boot, wait, tournamentId, courtId, matchIds } = request.query as z.infer<typeof pulseQuery>;
    const followed = new Set((matchIds ?? '').split(',').map((id) => id.trim()).filter(Boolean));
    const deadline = Date.now() + (wait ?? 0) * 1000;
    // A screen that goes away stops the wait (and its timer) at once. The response's
    // "close" before it is finished means the connection dropped (the request's own
    // "close" fires as soon as it has been read, so it cannot tell).
    const gone = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) gone.abort();
    });
    for (;;) {
      const answer = feed.since(after, boot);
      const events: RealtimeChangeEvent[] = [];
      for (const event of answer.events) {
        if (tournamentId !== undefined && event.tournamentId !== tournamentId) continue;
        if (!concerns(event, courtId, followed)) continue;
        if (await mayFollow(request.principal!, event.tournamentId)) events.push(event);
      }
      const remaining = deadline - Date.now();
      // Answer now: something to say, a cursor to fix, nothing to wait for, or no one asking.
      if (events.length > 0 || answer.reset || after === undefined || boot === undefined || remaining <= 0 || gone.signal.aborted) {
        if (!gone.signal.aborted) success(response, { ...answer, events });
        return;
      }
      await feed.waitForNext(remaining, gone.signal);
    }
  });

  return router;
}
