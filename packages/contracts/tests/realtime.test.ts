import { describe, expect, it } from 'vitest';

import {
  realtimeChangeEventSchema,
  realtimeRoomName,
  realtimeSubscriptionAckSchema,
  realtimeSubscriptionSchema,
} from '../src/index.js';

describe('realtime contracts', () => {
  it('accepts opaque room identifiers, including structural identifiers', () => {
    expect(realtimeSubscriptionSchema.parse({ scope: 'MATCH', id: 'r2s1' })).toEqual({ scope: 'MATCH', id: 'r2s1' });
    expect(realtimeRoomName({ scope: 'CATEGORY', id: 'category-1' })).toBe('category:category-1');
  });

  it('accepts compact revision-aware match invalidations', () => {
    const event = realtimeChangeEventSchema.parse({
      version: 1,
      type: 'match.changed',
      tournamentId: 'tournament-1',
      categoryId: 'category-1',
      matchId: 'match-1',
      revision: 4,
      occurredAt: '2026-09-24T10:00:00.000Z',
    });
    expect(event.type).toBe('match.changed');
    if (event.type === 'match.changed') expect(event.revision).toBe(4);
  });

  it('rejects payload snapshots and malformed revisions', () => {
    expect(realtimeChangeEventSchema.safeParse({
      version: 1,
      type: 'match.changed',
      tournamentId: 'tournament-1',
      categoryId: 'category-1',
      matchId: 'match-1',
      revision: -1,
      occurredAt: 'now',
      score: { home: 21, away: 19 },
    }).success).toBe(false);
  });

  it('models explicit subscription rejection codes', () => {
    expect(realtimeSubscriptionAckSchema.parse({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Not available' },
    }).ok).toBe(false);
  });
});
