import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EXAMPLE_CONFIGURATION,
  Discipline,
  DomainErrorCode,
  MatchStatus,
  Side,
  computeMatchContribution,
  computeTieOutcome,
  overlappingPlayers,
  rubbersToWinTie,
  tieAsStandingsMatch,
  validateLineup,
  validateTieRubbers,
} from '../src/index.js';
import { completedMatch, scheduledMatch, set, walkoverMatch } from './support/builders.js';

const STANDINGS = DEFAULT_EXAMPLE_CONFIGURATION.standings;
const won = (winner: Side) => ({ status: MatchStatus.COMPLETED, winner });
const open = { status: MatchStatus.SCHEDULED, winner: null };
const cancelled = { status: MatchStatus.CANCELLED, winner: null };

describe('tie rubber definitions', () => {
  it('accepts an odd number of rubbers', () => {
    const rubbers = [{ discipline: Discipline.SINGLES }, { discipline: Discipline.DOUBLES }, { discipline: Discipline.SINGLES }];
    expect(validateTieRubbers(rubbers).ok).toBe(true);
  });

  it('rejects an even or empty rubber list, so a tie can never split level', () => {
    expect(validateTieRubbers([]).ok).toBe(false);
    const even = validateTieRubbers([{ discipline: Discipline.SINGLES }, { discipline: Discipline.DOUBLES }]);
    expect(even.ok).toBe(false);
    if (!even.ok) expect(even.error.code).toBe(DomainErrorCode.INVALID_CONFIGURATION);
  });

  it('needs a strict majority', () => {
    expect([1, 3, 5, 7].map(rubbersToWinTie)).toEqual([1, 2, 3, 4]);
  });
});

describe('tie outcome', () => {
  it('stays undecided until one squad holds a majority', () => {
    expect(computeTieOutcome([won(Side.HOME), won(Side.AWAY), open], 3)).toEqual({ homeRubbersWon: 1, awayRubbersWon: 1, winner: null, unresolvable: false });
  });

  it('decides the instant a majority is reached, even with rubbers still open', () => {
    expect(computeTieOutcome([won(Side.AWAY), won(Side.AWAY), open, open, open], 5).winner).toBeNull();
    const decided = computeTieOutcome([won(Side.AWAY), won(Side.AWAY), won(Side.AWAY), open, open], 5);
    expect(decided).toMatchObject({ winner: Side.AWAY, awayRubbersWon: 3, homeRubbersWon: 0, unresolvable: false });
  });

  it('counts a dead rubber played after the tie is decided, without changing the winner', () => {
    expect(computeTieOutcome([won(Side.HOME), won(Side.HOME), won(Side.AWAY)], 3)).toMatchObject({ winner: Side.HOME, homeRubbersWon: 2, awayRubbersWon: 1 });
  });

  it('flags a tie that every rubber has ended without anybody reaching a majority', () => {
    expect(computeTieOutcome([won(Side.HOME), cancelled, cancelled], 3)).toMatchObject({ winner: null, unresolvable: true });
  });

  it('ignores a completed rubber with no winner', () => {
    expect(computeTieOutcome([{ status: MatchStatus.COMPLETED, winner: null }, won(Side.HOME), open], 3)).toMatchObject({ homeRubbersWon: 1, awayRubbersWon: 0, winner: null });
  });
});

describe('rubber lineups', () => {
  const roster = ['p1', 'p2', 'p3', 'p4'];

  it('accepts a singles and a doubles lineup drawn from the squad', () => {
    expect(validateLineup({ discipline: Discipline.SINGLES, rosterPlayerIds: roster, playerIds: ['p1'] }).ok).toBe(true);
    expect(validateLineup({ discipline: Discipline.DOUBLES, rosterPlayerIds: roster, playerIds: ['p2', 'p3'] }).ok).toBe(true);
  });

  it('rejects the wrong number of players', () => {
    const result = validateLineup({ discipline: Discipline.DOUBLES, rosterPlayerIds: roster, playerIds: ['p1'] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(DomainErrorCode.INVALID_LINEUP);
  });

  it('rejects the same player twice in one rubber', () => {
    expect(validateLineup({ discipline: Discipline.DOUBLES, rosterPlayerIds: roster, playerIds: ['p1', 'p1'] }).ok).toBe(false);
  });

  it('rejects a player outside the squad', () => {
    const result = validateLineup({ discipline: Discipline.SINGLES, rosterPlayerIds: roster, playerIds: ['outsider'] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.details).toEqual({ playerIds: ['outsider'] });
  });

  const players = new Map([
    ['p1', { name: 'Budi', gender: 'MALE' }],
    ['p2', { name: 'Andi', gender: 'MALE' }],
    ['p3', { name: 'Citra', gender: 'FEMALE' }],
    ['p4', { name: 'Dewi', gender: null }],
  ]);
  const check = (discipline: Discipline, gender: 'MALE' | 'FEMALE' | 'MIXED' | null, playerIds: string[]) =>
    validateLineup({ discipline, gender, players, rosterPlayerIds: roster, playerIds });

  it('keeps men\'s and women\'s partai to players of that gender, and names who does not fit', () => {
    expect(check(Discipline.DOUBLES, 'MALE', ['p1', 'p2']).ok).toBe(true);
    expect(check(Discipline.SINGLES, 'FEMALE', ['p3']).ok).toBe(true);
    const wrong = check(Discipline.DOUBLES, 'MALE', ['p1', 'p3']);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toMatchObject({ message: 'Partai putra tidak bisa diisi Citra', details: { playerIds: ['p3'] } });
  });

  it('wants one man and one woman in a mixed pair, in either order', () => {
    expect(check(Discipline.DOUBLES, 'MIXED', ['p1', 'p3']).ok).toBe(true);
    expect(check(Discipline.DOUBLES, 'MIXED', ['p3', 'p1']).ok).toBe(true);
    expect(check(Discipline.DOUBLES, 'MIXED', ['p1', 'p2']).ok).toBe(false);
  });

  it('refuses a gendered partai while a gender is unknown, but not an open one', () => {
    const unknown = check(Discipline.SINGLES, 'FEMALE', ['p4']);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.message).toBe('Jenis kelamin Dewi belum diisi');
    expect(check(Discipline.DOUBLES, null, ['p3', 'p4']).ok).toBe(true);
  });

  it('allows mixed only on a doubles partai', () => {
    expect(validateTieRubbers([{ discipline: Discipline.DOUBLES, gender: 'MIXED' }]).ok).toBe(true);
    expect(validateTieRubbers([{ discipline: Discipline.SINGLES, gender: 'MIXED' }]).ok).toBe(false);
  });

  it('keeps three a side out of a tie: only a relay segment can be played that way', () => {
    const refused = validateTieRubbers([{ discipline: Discipline.TRIPLES }]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain('estafet');
  });

  it('finds players who would be on court in two active rubbers at once', () => {
    expect(overlappingPlayers(['p1', 'p2'], [['p3'], ['p2', 'p4']])).toEqual(['p2']);
    expect(overlappingPlayers(['p1'], [])).toEqual([]);
  });
});

describe('tie standings contribution', () => {
  const tie = { ...scheduledMatch('a', 'b'), status: MatchStatus.COMPLETED, resultType: 'NORMAL' as const, winnerTeamId: 'a' };

  it('takes the win from the tie and games/points from the rubbers actually played', () => {
    const rubbers = [
      completedMatch('a', 'b', [set(1, 21, 10), set(2, 21, 12)]),
      completedMatch('a', 'b', [set(1, 15, 21), set(2, 18, 21)]),
      completedMatch('a', 'b', [set(1, 21, 19), set(2, 21, 19)]),
      { ...scheduledMatch('a', 'b'), status: MatchStatus.CANCELLED },
    ];
    const contribution = computeMatchContribution(tieAsStandingsMatch(tie, rubbers), STANDINGS);
    expect(contribution.home).toMatchObject({ played: 1, wins: 1, losses: 0, setsWon: 4, setsLost: 2, pointsFor: 117, pointsAgainst: 102 });
    expect(contribution.away).toMatchObject({ wins: 0, losses: 1, setsWon: 2, setsLost: 4 });
  });

  it('never turns rubber wins into set wins: a tie walkover credits the win only', () => {
    const walkover = walkoverMatch('a', 'b', 'b');
    const contribution = computeMatchContribution(tieAsStandingsMatch(walkover, []), STANDINGS);
    expect(contribution.home).toMatchObject({ wins: 1, setsWon: 0, setsLost: 0, pointsFor: 0 });
    expect(contribution.away).toMatchObject({ losses: 1, walkoversAgainst: 1 });
  });
});
