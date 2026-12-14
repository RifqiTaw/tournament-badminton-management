import { describe, expect, it } from 'vitest';

import { activeGame, bestColumns, gameLabel, markedSide, relayBoard, type BoardScore } from '@/lib/monitor-board';

const teams = { homeTeamId: 'h', awayTeamId: 'a' };
const score = (overrides: Partial<BoardScore> = {}): BoardScore => ({
  revision: 1, status: 'IN_PROGRESS', homeSetsWon: 0, awaySetsWon: 0, winnerTeamId: null, sets: [], ...overrides,
});
const set = (setNumber: number, homeScore: number, awayScore: number, status: string, serviceSide?: 'HOME' | 'AWAY') => ({
  setNumber, homeScore, awayScore, status,
  ...(serviceSide ? { serviceState: { side: serviceSide, playerIndex: 0 as const, homeRight: 0 as const, awayRight: 0 as const } } : {}),
});

const relay = (canScore: boolean) => ({
  status: 'IN_PROGRESS' as const,
  relay: {
    state: { configuration: { checkpoints: [20, 40] }, status: 'IN_PROGRESS' as const, segments: [{ segmentNumber: 1, homeLineup: ['h1'], awayLineup: ['a1'], homeScore: 20, awayScore: 12 }], resultType: null, winner: null, forfeitingSide: null },
    rosters: { home: [{ id: 'h1', name: 'Andi' }], away: [{ id: 'a1', name: 'Candra' }] },
    homeScore: 20, awayScore: 12, activeSegment: canScore ? 1 : 2, checkpoint: canScore ? 20 : 40, canScore, canStartSegment: !canScore, canCorrect: true,
  },
});

describe('monitor board', () => {
  it('draws a relay as its cumulative points, the segment and who is playing it', () => {
    const playing = relayBoard(relay(true))!;
    expect(playing.sets).toEqual([{ setNumber: 1, homeScore: 20, awayScore: 12, status: 'IN_PROGRESS' }]);
    expect(gameLabel(score(playing))).toBe('SEGMEN 1 · TARGET 20');
    expect(playing.players).toEqual({ home: ['Andi'], away: ['Candra'] });
    expect(gameLabel(score(relayBoard(relay(false))!))).toBe('SEGMEN 2 · MENUNGGU PEMAIN');
    expect(relayBoard(relay(false))!.players).toBeNull();
    expect(gameLabel(score({ ...playing, status: 'COMPLETED' }))).toBe('SELESAI');
    expect(relayBoard({ status: 'IN_PROGRESS' })).toBeNull();
  });

  it('lights the side that served the last rally, the game winner between games, the match winner at the end', () => {
    expect(markedSide(score({ sets: [set(1, 0, 0, 'IN_PROGRESS', 'HOME')] }), teams)).toBeNull();
    expect(markedSide(score({ sets: [set(1, 4, 3, 'IN_PROGRESS', 'HOME')] }), teams)).toBe('home');
    expect(markedSide(score({ sets: [set(1, 4, 3, 'IN_PROGRESS', 'AWAY')] }), teams)).toBe('away');
    expect(markedSide(score({ sets: [set(1, 4, 3, 'IN_PROGRESS')] }), teams)).toBeNull();
    expect(markedSide(score({ sets: [set(1, 21, 15, 'COMPLETED')] }), teams)).toBe('home');
    expect(markedSide(score({ sets: [set(1, 18, 21, 'COMPLETED')] }), teams)).toBe('away');
    expect(markedSide(score({ status: 'COMPLETED', winnerTeamId: 'a', sets: [set(1, 21, 15, 'COMPLETED')] }), teams)).toBe('away');
  });

  it('names the game: GIM 2, GIM 2 SELESAI between games, SELESAI at the end', () => {
    expect(gameLabel(score())).toBe('');
    expect(gameLabel(score({ sets: [set(1, 21, 15, 'COMPLETED'), set(2, 3, 2, 'IN_PROGRESS')] }))).toBe('GIM 2');
    expect(gameLabel(score({ sets: [set(1, 21, 15, 'COMPLETED')] }))).toBe('GIM 1 SELESAI');
    expect(gameLabel(score({ status: 'COMPLETED', sets: [set(1, 21, 15, 'COMPLETED')] }))).toBe('SELESAI');
    expect(activeGame([set(1, 21, 15, 'COMPLETED'), set(2, 3, 2, 'IN_PROGRESS')])!.setNumber).toBe(2);
    expect(activeGame([])).toBeNull();
  });

  it('splits the screen so each 16:9 board is as big as it can be', () => {
    expect(bestColumns(1, 1920, 1080)).toBe(1);
    // Two boards come out the same size stacked or side by side on a 16:9 screen: stacked.
    expect(bestColumns(2, 1920, 1080)).toBe(1);
    expect(bestColumns(3, 1920, 1080)).toBe(2);
    expect(bestColumns(4, 1920, 1080)).toBe(2);
    // Six: 2x3 and 3x2 leave the same stage size; the fewer columns win the tie.
    expect(bestColumns(6, 1920, 1080)).toBe(2);
    expect(bestColumns(9, 1920, 1080)).toBe(3);
    // A tall screen (portrait) stacks them.
    expect(bestColumns(2, 1080, 1920)).toBe(1);
    expect(bestColumns(4, 1080, 1920)).toBe(1);
    expect(bestColumns(9, 1080, 1920)).toBe(2);
    // Nothing measured yet: one column.
    expect(bestColumns(4, 0, 0)).toBe(1);
  });
});
