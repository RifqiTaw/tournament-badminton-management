import { describe, expect, it } from 'vitest';

import { compareSchedule, sortSchedule, playDay, turnLabel } from '@/lib/schedule-slot';

const WITA = 'Asia/Makassar';

describe('a match given a day but no time', () => {
  const timed = { scheduledAt: '2026-12-12T04:30:00.000Z', scheduledDay: null, turn: null };
  const turn1 = { scheduledAt: null, scheduledDay: '2026-12-12', turn: 1 };
  const turn2 = { scheduledAt: null, scheduledDay: '2026-12-12', turn: 2 };
  const dayOnly = { scheduledAt: null, scheduledDay: '2026-12-12', turn: null };
  const nextDay = { scheduledAt: '2026-12-13T00:00:00.000Z', scheduledDay: null, turn: null };
  const none = { scheduledAt: null, scheduledDay: null, turn: null };

  it('belongs to its day, labelled by its turn', () => {
    expect([timed, turn1, dayOnly, none].map((match) => playDay(match, WITA))).toEqual(['2026-12-12', '2026-12-12', '2026-12-12', null]);
    expect([timed, turn1, dayOnly, none].map(turnLabel)).toEqual([null, 'Giliran #1', 'Jam menyusul', null]);
    // A time always wins over a day and turn left behind.
    expect(turnLabel({ ...turn1, scheduledAt: timed.scheduledAt })).toBeNull();
  });

  it('comes after the timed matches of its day, in turn order, and before the next day', () => {
    const order = [none, nextDay, turn2, dayOnly, turn1, timed].sort((a, b) => compareSchedule(a, b, WITA));
    expect(order).toEqual([timed, turn1, turn2, dayOnly, nextDay, none]);
    expect(sortSchedule([none, nextDay, turn2, dayOnly, turn1, timed], WITA)).toEqual(order);
  });
});
