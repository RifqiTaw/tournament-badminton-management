import { describe, expect, it } from 'vitest';

import { atInterval, endChanges, intervalPoint } from '@/lib/scorer/ends';

import { scheduledMatch } from './scorer-support';

const to21 = scheduledMatch.scoringRules;
const to15 = { ...to21, pointsToWin: 15, maxPoints: 21 };

describe('interval and change of ends', () => {
  it('breaks at half the game, rounded up: 11 to 21, 8 to 15', () => {
    expect(intervalPoint(1, to21)).toBe(11);
    expect(intervalPoint(1, to15)).toBe(8);
    // A deciding game with rules of its own uses those.
    expect(intervalPoint(3, { ...to21, decidingSetRules: { pointsToWin: 15, winBy: 2, maxPoints: 21 } })).toBe(8);
  });

  it('is the interval only when the side that just scored reached it first', () => {
    expect(atInterval(1, 8, 5, 'HOME', to15)).toBe(true);
    expect(atInterval(1, 5, 8, 'AWAY', to15)).toBe(true);
    // The trailer scored after the interval: play has gone on.
    expect(atInterval(1, 8, 6, 'AWAY', to15)).toBe(false);
    expect(atInterval(1, 9, 5, 'HOME', to15)).toBe(false);
    // 8-8: the other side got there first, long ago.
    expect(atInterval(1, 8, 8, 'HOME', to15)).toBe(false);
    expect(atInterval(1, 8, 5, null, to15)).toBe(false);
  });

  it('counts a change of ends after each game, and one more midway through the deciding game', () => {
    expect(endChanges(1, 10, 9, to15)).toBe(0);
    expect(endChanges(2, 0, 0, to15)).toBe(1);
    expect(endChanges(3, 7, 7, to15)).toBe(2);
    expect(endChanges(3, 8, 7, to15)).toBe(3);
    expect(endChanges(3, 12, 14, to15)).toBe(3);
    // A one-game match is its own deciding game.
    expect(endChanges(1, 11, 3, { ...to21, bestOf: 1 })).toBe(1);
  });
});
