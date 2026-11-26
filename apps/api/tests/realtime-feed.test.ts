import type { RealtimeChangeEvent } from '@tournament/contracts';
import { describe, expect, it } from 'vitest';

import { createRealtimeFeed } from '../src/realtime/feed.js';

const event = (id: string): RealtimeChangeEvent => ({ version: 1, type: 'tournament.changed', tournamentId: id, occurredAt: '2026-11-26T10:00:00.000Z' });

describe('realtime feed', () => {
  it('reports where things stand on the first ask, then only what is new', () => {
    const feed = createRealtimeFeed({ boot: 'b1' });
    feed.push(event('t1'));
    expect(feed.since(undefined, undefined)).toEqual({ boot: 'b1', seq: 1, reset: false, events: [] });

    feed.push(event('t2'));
    feed.push(event('t3'));
    const next = feed.since(1, 'b1');
    expect(next).toMatchObject({ seq: 3, reset: false });
    expect(next.events.map((entry) => entry.tournamentId)).toEqual(['t2', 't3']);
    expect(feed.since(3, 'b1')).toMatchObject({ seq: 3, reset: false, events: [] });
  });

  it('tells a screen to reload when it may have missed events', () => {
    const feed = createRealtimeFeed({ boot: 'b1', capacity: 3 });
    for (const id of ['a', 'b', 'c', 'd', 'e']) feed.push(event(id));
    // Remembers the last three (3, 4, 5): asking after 2 is still complete, after 1 is not.
    expect(feed.since(2, 'b1')).toMatchObject({ reset: false, events: [expect.anything(), expect.anything(), expect.anything()] });
    expect(feed.since(1, 'b1')).toMatchObject({ seq: 5, reset: true, events: [] });
    // Another server run, or a number from the future.
    expect(feed.since(5, 'other')).toMatchObject({ reset: true, events: [] });
    expect(feed.since(99, 'b1')).toMatchObject({ reset: true, events: [] });
  });
});
