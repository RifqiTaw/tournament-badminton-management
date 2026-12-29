import { describe, expect, it } from 'vitest';
import { createRelay, relayScore, transitionRelay, unwrap, validateRelayConfiguration, validateRelayState, type RelayCommand, type RelayState } from '../src/index.js';

const rosters = { home: ['h1', 'h2', 'h3'], away: ['a1', 'a2', 'a3', 'a4'] };
const start: RelayCommand = { type: 'START_SEGMENT', homeLineup: ['h1', 'h2'], awayLineup: ['a1', 'a2'] };
const fresh = (checkpoints = [20, 40, 60]) => unwrap(createRelay({ checkpoints }));
const run = (state: RelayState, command: RelayCommand) => unwrap(transitionRelay(state, command, rosters));
const score = (state: RelayState, homeScore: number, awayScore: number) => run(state, { type: 'CORRECT_SCORE', segmentNumber: state.segments.length, homeScore, awayScore });

describe('relay', () => {
  it.each([[], [0], [-1], [2, 2], [3, 2], [1.5], [NaN], [Infinity], [2147483648]])('rejects invalid checkpoints %j', (...checkpoints) => {
    expect(validateRelayConfiguration({ checkpoints }).ok).toBe(false);
  });
  it('accepts arbitrary segment counts, targets and roster sizes', () => {
    for (const checkpoints of [[1], [3, 9], [5, 8, 13, 17]]) {
      let state = fresh(checkpoints);
      for (const target of checkpoints) state = score(run(state, start), target, 0);
      expect(state).toMatchObject({ status: 'COMPLETED', winner: 'HOME' });
    }
  });
  it('carries points forward, pauses at either checkpoint, and decides only at the last', () => {
    let state = run(fresh(), start);
    state = score(state, 19, 17);
    const before = structuredClone(state);
    state = run(state, { type: 'POINT', side: 'HOME' });
    expect(before.segments[0]?.homeScore).toBe(19);
    expect(state.winner).toBeNull();
    expect(transitionRelay(state, { type: 'POINT', side: 'AWAY' }, rosters).ok).toBe(false);
    state = run(state, { ...start, homeLineup: ['h2', 'h3'] });
    expect(relayScore(state)).toEqual({ homeScore: 20, awayScore: 17 });
    state = score(state, 23, 40);
    state = score(run(state, start), 59, 59);
    state = run(state, { type: 'POINT', side: 'AWAY' });
    expect(state).toMatchObject({ status: 'COMPLETED', resultType: 'NORMAL', winner: 'AWAY' });
    expect(transitionRelay(state, start, rosters).ok).toBe(false);
  });
  it('requires valid doubles from each roster before every segment', () => {
    expect(transitionRelay(fresh(), { type: 'POINT', side: 'HOME' }, rosters).ok).toBe(false);
    for (const homeLineup of [[], ['h1'], ['h1', 'h1'], ['h1', 'a1'], ['h1', 'h2', 'h3']]) {
      expect(transitionRelay(fresh(), { ...start, homeLineup }, rosters).ok).toBe(false);
    }
    expect(transitionRelay(run(fresh(), start), start, rosters).ok).toBe(false);
    expect(transitionRelay(fresh(), start, { home: ['h1'], away: rosters.away }).ok).toBe(false);
  });
  it('plays each segment as the kind set for it: singles, gendered or mixed', () => {
    const segments = [{ discipline: 'SINGLES', gender: 'MALE' }, { discipline: 'DOUBLES', gender: 'MIXED' }] as const;
    const players = new Map([['h1', 'MALE'], ['h2', 'FEMALE'], ['h3', 'MALE'], ['a1', 'MALE'], ['a2', 'FEMALE'], ['a3', null]]
      .map(([id, gender]) => [id!, { name: id!, gender: gender as 'MALE' | 'FEMALE' | null }]));
    const single: RelayCommand = { type: 'START_SEGMENT', homeLineup: ['h1'], awayLineup: ['a1'] };
    const fresh = unwrap(createRelay({ checkpoints: [2, 4], segments }));
    expect(transitionRelay(fresh, start, rosters, players).ok).toBe(false);
    expect(transitionRelay(fresh, { ...single, homeLineup: ['h2'] }, rosters, players).ok).toBe(false);
    let state = unwrap(transitionRelay(fresh, single, rosters, players));
    state = score(state, 2, 0);
    // Man and woman, in either order; two men or an unrecorded gender will not do.
    for (const awayLineup of [['a1', 'a3'], ['a1', 'a4'], ['a1']]) {
      expect(transitionRelay(state, { ...start, homeLineup: ['h1', 'h2'], awayLineup }, rosters, players).ok).toBe(false);
    }
    state = unwrap(transitionRelay(state, { type: 'START_SEGMENT', homeLineup: ['h2', 'h3'], awayLineup: ['a1', 'a2'] }, rosters, players));
    expect(validateRelayState(state, rosters).ok).toBe(true);
    expect(score(state, 4, 1)).toMatchObject({ status: 'COMPLETED', winner: 'HOME' });
  });
  it('plays a three-a-side final segment after three doubles segments, with the whole squad on court', () => {
    const squad = { home: ['h1', 'h2', 'h3'], away: ['a1', 'a2', 'a3'] };
    const segments = [{ discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }] as const;
    const pair = (homeLineup: string[], awayLineup: string[]): RelayCommand => ({ type: 'START_SEGMENT', homeLineup, awayLineup });
    const play = (state: RelayState, command: RelayCommand) => unwrap(transitionRelay(state, command, squad));
    const finish = (state: RelayState, homeScore: number, awayScore: number) =>
      play(state, { type: 'CORRECT_SCORE', segmentNumber: state.segments.length, homeScore, awayScore });

    let state = unwrap(createRelay({ checkpoints: [15, 30, 45, 60], segments }));
    state = finish(play(state, pair(['h1', 'h2'], ['a1', 'a2'])), 15, 11);
    state = finish(play(state, pair(['h2', 'h3'], ['a2', 'a3'])), 30, 26);
    state = finish(play(state, pair(['h1', 'h3'], ['a1', 'a3'])), 45, 45 - 1);

    // The last segment needs exactly three each: a pair, a single or four will not do.
    for (const [homeLineup, awayLineup] of [[['h1', 'h2'], ['a1', 'a2', 'a3']], [['h1', 'h2', 'h3'], ['a1', 'a2']], [['h1'], ['a1']], [['h1', 'h2', 'h2'], ['a1', 'a2', 'a3']], [['h1', 'h2', 'a1'], ['a1', 'a2', 'a3']]]) {
      expect(transitionRelay(state, pair(homeLineup!, awayLineup!), squad).ok).toBe(false);
    }
    state = play(state, pair(['h1', 'h2', 'h3'], ['a1', 'a2', 'a3']));
    expect(validateRelayState(state, squad).ok).toBe(true);
    expect(state.segments[3]).toMatchObject({ homeLineup: ['h1', 'h2', 'h3'], awayLineup: ['a1', 'a2', 'a3'], homeScore: 45, awayScore: 44 });

    state = finish(state, 60, 52);
    expect(state).toMatchObject({ status: 'COMPLETED', resultType: 'NORMAL', winner: 'HOME' });
  });
  it('refuses a three-a-side segment when the squad has fewer than three players', () => {
    const state = unwrap(createRelay({ checkpoints: [15], segments: [{ discipline: 'TRIPLES' }] }));
    const duo = { home: ['h1', 'h2'], away: ['a1', 'a2'] };
    expect(transitionRelay(state, { type: 'START_SEGMENT', homeLineup: ['h1', 'h2'], awayLineup: ['a1', 'a2'] }, duo).ok).toBe(false);
  });
  it('does not allow mixed for three a side', () => {
    expect(validateRelayConfiguration({ checkpoints: [15], segments: [{ discipline: 'TRIPLES', gender: 'MIXED' }] }).ok).toBe(false);
    expect(validateRelayConfiguration({ checkpoints: [15], segments: [{ discipline: 'TRIPLES' }] }).ok).toBe(true);
  });
  it('requires one segment kind per checkpoint, and mixed only for doubles', () => {
    expect(validateRelayConfiguration({ checkpoints: [2, 4], segments: [{ discipline: 'SINGLES' }] }).ok).toBe(false);
    expect(validateRelayConfiguration({ checkpoints: [2], segments: [{ discipline: 'SINGLES', gender: 'MIXED' }] }).ok).toBe(false);
    expect(validateRelayConfiguration({ checkpoints: [2], segments: [{ discipline: 'SINGLES', gender: 'FEMALE' }] }).ok).toBe(true);
  });
  it('validates correction bounds, continuity and checkpoint winners', () => {
    let state = run(fresh(), start);
    for (const [homeScore, awayScore] of [[-1, 0], [1.5, 0], [21, 0], [20, 20], [NaN, 0]]) {
      expect(transitionRelay(state, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: homeScore!, awayScore: awayScore! }, rosters).ok).toBe(false);
    }
    state = score(state, 20, 10);
    state = score(state, 19, 10); // reopen the latest checkpoint
    expect(run(state, { type: 'POINT', side: 'HOME' }).segments[0]?.homeScore).toBe(20);
    state = run(score(state, 20, 10), start);
    expect(transitionRelay(state, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 19, awayScore: 10 }, rosters).ok).toBe(false);
    expect(transitionRelay(state, { type: 'CORRECT_SCORE', segmentNumber: 2, homeScore: 19, awayScore: 10 }, rosters).ok).toBe(false);
  });
  it('explicitly corrects/reopens normal final results but refuses other terminal writes', () => {
    let state = score(run(fresh([2]), start), 2, 1);
    state = score(state, 1, 2);
    expect(state.winner).toBe('AWAY');
    state = score(state, 1, 1);
    expect(state).toMatchObject({ status: 'IN_PROGRESS', winner: null, resultType: null });
    for (const terminal of [run(state, { type: 'RETIRE', side: 'HOME' }), run(state, { type: 'CANCEL' }), run(fresh(), { type: 'WALKOVER', side: 'AWAY' })]) {
      expect(transitionRelay(terminal, { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 0, awayScore: 0 }, rosters).ok).toBe(false);
      expect(transitionRelay(terminal, { type: 'POINT', side: 'HOME' }, rosters).ok).toBe(false);
    }
  });
  it('preserves played scores for retirement, creates no synthetic walkover score', () => {
    const active = score(run(fresh(), start), 7, 9);
    expect(run(active, { type: 'RETIRE', side: 'AWAY' })).toMatchObject({ winner: 'HOME', resultType: 'RETIREMENT', segments: active.segments });
    expect(run(fresh(), { type: 'WALKOVER', side: 'HOME' })).toMatchObject({ winner: 'AWAY', segments: [] });
    expect(transitionRelay(active, { type: 'WALKOVER', side: 'HOME' }, rosters).ok).toBe(false);
    expect(transitionRelay(fresh(), { type: 'RETIRE', side: 'HOME' }, rosters).ok).toBe(false);
    expect(run(score(active, 20, 9), { type: 'RETIRE', side: 'HOME' }).winner).toBe('AWAY');
  });
  it('rejects malformed persisted state before transition', () => {
    const active = run(fresh(), start);
    for (const invalid of [
      { ...active, status: 'COMPLETED' as const },
      { ...active, winner: 'HOME' as const },
      { ...active, segments: [{ ...active.segments[0]!, segmentNumber: 2 }] },
      { ...active, segments: [...active.segments, { ...active.segments[0]!, segmentNumber: 2 }] },
      { ...active, status: 'READY' as const },
    ]) expect(validateRelayState(invalid, rosters).ok).toBe(false);
  });
});

describe('relay service', () => {
  const serving = { side: 'AWAY', playerIndex: 1, homeRight: 0, awayRight: 1 } as const;

  it('keeps who serves through points and corrections that do not say', () => {
    let state = run(run(fresh(), start), { type: 'SET_SERVICE', serviceState: serving });
    state = run(state, { type: 'POINT', side: 'HOME' });
    expect(state.segments[0]?.serviceState).toEqual(serving);
    const next = { ...serving, side: 'HOME', playerIndex: 0 } as const;
    state = run(state, { type: 'POINT', side: 'HOME', serviceState: next });
    expect(score(state, 1, 0).segments[0]?.serviceState).toEqual(next);
  });

  it('carries the serving side into the next segment; a pair says again who serves', () => {
    const atTarget = score(run(run(fresh(), start), { type: 'SET_SERVICE', serviceState: serving }), 17, 20);
    expect(run(atTarget, start).segments[1]?.serviceState).toBeNull();
    const single = unwrap(transitionRelay(unwrap(createRelay({ checkpoints: [2, 4], segments: [{ discipline: 'SINGLES' }, { discipline: 'SINGLES' }] })), { type: 'START_SEGMENT', homeLineup: ['h1'], awayLineup: ['a1'] }, rosters));
    const reached = score(run(single, { type: 'SET_SERVICE', serviceState: serving }), 1, 2);
    expect(run(reached, { type: 'START_SEGMENT', homeLineup: ['h2'], awayLineup: ['a2'] }).segments[1]?.serviceState).toEqual({ side: 'AWAY', playerIndex: 0, homeRight: 0, awayRight: 0 });
  });

  it('has three a side say again who serves in a new segment', () => {
    const configuration = { checkpoints: [2, 4], segments: [{ discipline: 'TRIPLES' as const }, { discipline: 'TRIPLES' as const }] };
    const three = { type: 'START_SEGMENT', homeLineup: ['h1', 'h2', 'h3'], awayLineup: ['a1', 'a2', 'a3'] } as const;
    const first = run(unwrap(createRelay(configuration)), three);
    const reached = score(run(first, { type: 'SET_SERVICE', serviceState: serving }), 1, 2);
    expect(run(reached, three).segments[1]?.serviceState).toBeNull();
  });

  it('takes a server only while a segment is being played', () => {
    expect(transitionRelay(fresh(), { type: 'SET_SERVICE', serviceState: serving }, rosters).ok).toBe(false);
  });
});
