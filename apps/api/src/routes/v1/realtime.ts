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
});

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
    const { after, boot } = request.query as z.infer<typeof pulseQuery>;
    const answer = feed.since(after, boot);
    const events: RealtimeChangeEvent[] = [];
    for (const event of answer.events) {
      if (await mayFollow(request.principal!, event.tournamentId)) events.push(event);
    }
    success(response, { ...answer, events });
  });

  return router;
}
