import type { ScorerMatch } from '@tournament/contracts';
import { describe, expect, it } from 'vitest';

import { gameStatus, serveFromRight } from '@/lib/scorer/game-status';

const rules = { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' } as ScorerMatch['scoringRules'];
const match = (overrides: Partial<ScorerMatch> = {}) => ({ scoringRules: rules, sets: [], ...overrides }) as unknown as ScorerMatch;
const won = (setNumber: number, winner: 'HOME' | 'AWAY') => ({ setNumber, homeScore: 21, awayScore: 10, status: 'COMPLETED', winner }) as ScorerMatch['sets'][number];

describe('game status', () => {
  it('calls game point only when the next point wins the game', () => {
    expect(gameStatus(match(), 1, 20, 10)).toMatchObject({ home: 'GP', away: null, deuce: false, won: null });
    // 20-19: one more point makes 21-19, a lead of two, so it wins.
    expect(gameStatus(match(), 1, 20, 19)).toMatchObject({ home: 'GP', away: null });
    // 20-20 is not game point: 21-20 still needs a lead of two.
    expect(gameStatus(match(), 1, 20, 20)).toMatchObject({ home: null, away: null });
    // At the cap the next point wins for either side.
    expect(gameStatus(match(), 1, 29, 29)).toMatchObject({ home: 'GP', away: 'GP', deuce: false });
  });

  it('calls match point when that game point would also win the match', () => {
    expect(gameStatus(match({ sets: [won(1, 'HOME')] }), 2, 20, 18)).toMatchObject({ home: 'MP', away: null });
    // The side behind in games only has game point.
    expect(gameStatus(match({ sets: [won(1, 'HOME')] }), 2, 18, 20)).toMatchObject({ home: null, away: 'GP' });
    // A one-game match: game point is match point.
    expect(gameStatus(match({ scoringRules: { ...rules, bestOf: 1 } }), 1, 20, 10)).toMatchObject({ home: 'MP' });
  });

  it('calls deuce when tied at the target with a lead still needed', () => {
    expect(gameStatus(match(), 1, 20, 20).deuce).toBe(true);
    expect(gameStatus(match(), 1, 25, 25).deuce).toBe(true);
    expect(gameStatus(match(), 1, 19, 19).deuce).toBe(false);
    // Not tied, and the leader is on game point.
    expect(gameStatus(match(), 1, 20, 19).deuce).toBe(false);
    // Without a two-point rule nothing is "deuce".
    expect(gameStatus(match({ scoringRules: { ...rules, winBy: 1, maxPoints: 21 } }), 1, 20, 20).deuce).toBe(false);
  });

  it('reports the winner once the score says so, and no badges', () => {
    expect(gameStatus(match(), 1, 21, 15)).toEqual({ home: null, away: null, deuce: false, won: 'HOME' });
  });

  it('uses the deciding-game rules for the deciding game', () => {
    const deciding = match({ scoringRules: { ...rules, decidingSetRules: { pointsToWin: 15, winBy: 2, maxPoints: 17 } } });
    expect(gameStatus(deciding, 3, 14, 8).home).toBe('GP');
    expect(gameStatus(deciding, 1, 14, 8).home).toBeNull();
  });
});

describe('service box', () => {
  it('is the right box while the server\'s own score is even, the left while it is odd', () => {
    expect([0, 1, 2, 3, 10, 21].map(serveFromRight)).toEqual([true, false, true, false, true, false]);
  });
});
