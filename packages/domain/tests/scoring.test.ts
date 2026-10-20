import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  MatchResultType,
  MatchStatus,
  RetirementPolicy,
  Side,
  WalkoverPolicy,
  computeMatchContribution,
  countWonSets,
  canStartAnotherSet,
  getMatchWinner,
  getSetWinnerFromScore,
  isMatchDecided,
  isSetWon,
  resolveRoundScoring,
  resolveSetRules,
  setsToWin,
  validateCompletedSetScore,
  validateLiveSetScore,
} from '../src/index.js';
import type { ScoringRules, SetRules } from '../src/index.js';
import {
  DEFAULT_SCORING,
  DEFAULT_STANDINGS,
  completedMatch,
  retirementMatch,
  scheduledMatch,
  set,
  unwonSet,
  walkoverMatch,
} from './support/builders.js';

/** The default example rules: 21 points, win by 2, cap 30. */
const RULES_21: SetRules = { pointsToWin: 21, winBy: 2, maxPoints: 30 };
/** Unlimited deuce. */
const RULES_NO_CAP: SetRules = { pointsToWin: 21, winBy: 2, maxPoints: null };
/** A completely different configuration, to prove nothing is hardcoded. */
const RULES_15: SetRules = { pointsToWin: 15, winBy: 2, maxPoints: null };
const RULES_11_WINBY1: SetRules = { pointsToWin: 11, winBy: 1, maxPoints: 11 };

describe('set win condition', () => {
  describe('with the default example rules (21 / 2 / 30)', () => {
    it.each([
      [21, 15, true, 'reached the target with a margin of 6'],
      [21, 19, true, 'reached the target with exactly the required margin'],
      [21, 20, false, 'margin of 1 is below winBy'],
      [22, 20, true, 'margin of 2 at deuce'],
      [29, 28, false, 'margin of 1, cap not yet reached'],
      [30, 29, true, 'the cap overrides the winBy requirement'],
      [20, 15, false, 'target not reached'],
      [19, 15, false, 'target not reached'],
    ])('%i-%i -> won=%s (%s)', (home, away, expected) => {
      expect(isSetWon(home, away, RULES_21)).toBe(expected);
    });

    it('identifies the winning side', () => {
      expect(getSetWinnerFromScore(21, 15, RULES_21)).toBe(Side.HOME);
      expect(getSetWinnerFromScore(15, 21, RULES_21)).toBe(Side.AWAY);
      expect(getSetWinnerFromScore(20, 20, RULES_21)).toBeNull();
    });

    it('treats scores either side of the target boundary correctly', () => {
      expect(isSetWon(20, 5, RULES_21)).toBe(false);
      expect(isSetWon(21, 5, RULES_21)).toBe(true);
      expect(isSetWon(22, 5, RULES_21)).toBe(true);
    });
  });

  describe('deuce sequences', () => {
    it('requires a two point margin all the way to the cap', () => {
      for (let score = 21; score <= 29; score += 1) {
        expect(isSetWon(score, score - 1, RULES_21)).toBe(false);
        expect(isSetWon(score + 1, score - 1, RULES_21)).toBe(true);
      }
    });

    it('awards the set at the cap on a one point margin', () => {
      expect(isSetWon(30, 29, RULES_21)).toBe(true);
      expect(getSetWinnerFromScore(29, 30, RULES_21)).toBe(Side.AWAY);
    });

    it('never ends on a one point margin when there is no cap', () => {
      expect(isSetWon(30, 29, RULES_NO_CAP)).toBe(false);
      expect(isSetWon(50, 49, RULES_NO_CAP)).toBe(false);
      expect(isSetWon(51, 49, RULES_NO_CAP)).toBe(true);
    });
  });

  describe('with alternative configurations', () => {
    it('honours a 15 point target', () => {
      expect(isSetWon(15, 13, RULES_15)).toBe(true);
      expect(isSetWon(15, 14, RULES_15)).toBe(false);
      expect(isSetWon(21, 15, RULES_15)).toBe(true);
    });

    it('honours a win-by of 1 with a cap at the target', () => {
      expect(isSetWon(11, 10, RULES_11_WINBY1)).toBe(true);
      expect(isSetWon(10, 9, RULES_11_WINBY1)).toBe(false);
    });
  });
});

describe('score validation', () => {
  describe('live scores are permissive', () => {
    it('accepts an ordinary in-progress score', () => {
      expect(validateLiveSetScore(11, 9, RULES_21).ok).toBe(true);
    });

    it('accepts a score that already satisfies the win condition', () => {
      expect(validateLiveSetScore(21, 15, RULES_21).ok).toBe(true);
    });

    it('rejects negative scores', () => {
      const result = validateLiveSetScore(-1, 5, RULES_21);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_SCORE');
    });

    it('rejects non-integer scores', () => {
      const result = validateLiveSetScore(10.5, 5, RULES_21);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_SCORE');
    });

    it('rejects a score above the cap', () => {
      const result = validateLiveSetScore(31, 20, RULES_21);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('SCORE_EXCEEDS_CAP');
    });
  });

  describe('completion is strict', () => {
    it('accepts a properly won set', () => {
      const result = validateCompletedSetScore(21, 15, RULES_21);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toBe(Side.HOME);
    });

    it.each([
      [21, 20, 'SET_NOT_WON'],
      [19, 15, 'SET_NOT_WON'],
      [31, 29, 'SCORE_EXCEEDS_CAP'],
      [21, 21, 'INVALID_SCORE'],
      [30, 30, 'INVALID_SCORE'],
    ])('rejects %i-%i with %s', (home, away, code) => {
      const result = validateCompletedSetScore(home, away, RULES_21);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe(code);
    });
  });
});

describe('deciding set override', () => {
  const withOverride: ScoringRules = {
    ...DEFAULT_SCORING,
    bestOf: 3,
    decidingSetRules: { pointsToWin: 15, winBy: 2, maxPoints: 20 },
  };

  it('uses the base rules for non-deciding sets', () => {
    expect(resolveSetRules(1, withOverride).pointsToWin).toBe(21);
    expect(resolveSetRules(2, withOverride).pointsToWin).toBe(21);
  });

  it('uses the override for the last possible set', () => {
    const rules = resolveSetRules(3, withOverride);
    expect(rules.pointsToWin).toBe(15);
    expect(rules.maxPoints).toBe(20);
  });

  it('applies the base rules everywhere when there is no override', () => {
    expect(resolveSetRules(3, DEFAULT_SCORING).pointsToWin).toBe(21);
  });
});

describe('knockout round scoring override (Phase 12.1)', () => {
  it('falls back to the category default when no override list is given', () => {
    expect(resolveRoundScoring(DEFAULT_SCORING, [], 1)).toEqual(DEFAULT_SCORING);
  });

  it('falls back to the category default for a round with no matching override', () => {
    const overrides = [{ roundNumber: 2, pointsToWin: 42 }];
    expect(resolveRoundScoring(DEFAULT_SCORING, overrides, 1)).toEqual(DEFAULT_SCORING);
  });

  it('applies only the fields a partial override names, keeping the rest', () => {
    const overrides = [{ roundNumber: 1, pointsToWin: 30 }];
    const resolved = resolveRoundScoring(DEFAULT_SCORING, overrides, 1);
    expect(resolved.pointsToWin).toBe(30);
    expect(resolved.winBy).toBe(DEFAULT_SCORING.winBy);
    expect(resolved.maxPoints).toBe(DEFAULT_SCORING.maxPoints);
    expect(resolved.bestOf).toBe(DEFAULT_SCORING.bestOf);
  });

  it('applies different rules to different rounds (R16 vs Final example)', () => {
    const overrides = [
      { roundNumber: 1, pointsToWin: 30 },
      { roundNumber: 2, pointsToWin: 42, winBy: 2, maxPoints: null },
    ];
    expect(resolveRoundScoring(DEFAULT_SCORING, overrides, 1).pointsToWin).toBe(30);
    const final = resolveRoundScoring(DEFAULT_SCORING, overrides, 2);
    expect(final.pointsToWin).toBe(42);
    expect(final.maxPoints).toBeNull();
  });

  it('never lets a round override change decidingSetRules, walkoverPolicy, or retirementPolicy', () => {
    const base: ScoringRules = { ...DEFAULT_SCORING, decidingSetRules: RULES_15 };
    const resolved = resolveRoundScoring(base, [{ roundNumber: 1, pointsToWin: 30 }], 1);
    expect(resolved.decidingSetRules).toBe(base.decidingSetRules);
    expect(resolved.walkoverPolicy).toBe(base.walkoverPolicy);
    expect(resolved.retirementPolicy).toBe(base.retirementPolicy);
  });

  it('a null maxPoints override removes the cap even though the default has one', () => {
    expect(DEFAULT_SCORING.maxPoints).not.toBeNull();
    const resolved = resolveRoundScoring(DEFAULT_SCORING, [{ roundNumber: 1, maxPoints: null }], 1);
    expect(resolved.maxPoints).toBeNull();
  });
});

describe('match win condition', () => {
  it.each([
    [1, 1],
    [3, 2],
    [5, 3],
    [7, 4],
  ])('bestOf %i requires %i sets', (bestOf, expected) => {
    expect(setsToWin({ bestOf })).toBe(expected);
  });

  it('decides a best of 3 at two sets', () => {
    const sets = [set(1, 21, 15), set(2, 21, 17)];
    expect(isMatchDecided(sets, DEFAULT_SCORING)).toBe(true);
    expect(getMatchWinner(sets, DEFAULT_SCORING)).toBe(Side.HOME);
  });

  it('does not decide a best of 3 at one set each', () => {
    const sets = [set(1, 21, 15), set(2, 17, 21)];
    expect(isMatchDecided(sets, DEFAULT_SCORING)).toBe(false);
    expect(getMatchWinner(sets, DEFAULT_SCORING)).toBeNull();
  });

  it('decides a best of 5 at three sets', () => {
    const rules: ScoringRules = { ...DEFAULT_SCORING, bestOf: 5 };
    const twoOne = [set(1, 21, 15), set(2, 17, 21), set(3, 21, 18)];
    expect(isMatchDecided(twoOne, rules)).toBe(false);

    const threeOne = [...twoOne, set(4, 21, 19)];
    expect(isMatchDecided(threeOne, rules)).toBe(true);
    expect(getMatchWinner(threeOne, rules)).toBe(Side.HOME);
  });

  it('decides a best of 1 after a single set', () => {
    const rules: ScoringRules = { ...DEFAULT_SCORING, bestOf: 1 };
    expect(getMatchWinner([set(1, 21, 15)], rules)).toBe(Side.HOME);
  });

  it('refuses another set once the match is decided', () => {
    const sets = [set(1, 21, 15), set(2, 21, 17)];
    expect(canStartAnotherSet(sets, DEFAULT_SCORING)).toBe(false);
  });

  it('allows another set while the match is live', () => {
    const sets = [set(1, 21, 15), set(2, 17, 21)];
    expect(canStartAnotherSet(sets, DEFAULT_SCORING)).toBe(true);
  });

  it('refuses a set beyond bestOf', () => {
    const rules: ScoringRules = { ...DEFAULT_SCORING, bestOf: 1 };
    expect(canStartAnotherSet([set(1, 21, 15)], rules)).toBe(false);
  });

  it('does not count an unwon set towards either side', () => {
    const tally = countWonSets([set(1, 21, 15), unwonSet(2, 11, 8)]);
    expect(tally).toEqual({ home: 1, away: 0 });
  });
});

describe('match contribution to standings', () => {
  it('credits a normal win with sets and rally points', () => {
    const match = completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 17)]);
    const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);

    expect(contribution.home).toMatchObject({
      played: 1,
      wins: 1,
      losses: 0,
      setsWon: 2,
      setsLost: 0,
      pointsFor: 42,
      pointsAgainst: 32,
    });
    expect(contribution.away).toMatchObject({
      played: 1,
      wins: 0,
      losses: 1,
      setsWon: 0,
      setsLost: 2,
      pointsFor: 32,
      pointsAgainst: 42,
    });
  });

  it('ignores a match that has not been played', () => {
    const contribution = computeMatchContribution(
      scheduledMatch('a', 'b'),
      DEFAULT_STANDINGS,
    );
    expect(contribution.home.played).toBe(0);
    expect(contribution.away.played).toBe(0);
  });

  it('ignores a cancelled match', () => {
    const match = { ...completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 17)]), status: MatchStatus.CANCELLED };
    expect(computeMatchContribution(match, DEFAULT_STANDINGS).home.played).toBe(0);
  });

  it('counts NO_RESULT as played for neither team', () => {
    const match = {
      ...completedMatch('a', 'b', [set(1, 21, 15)]),
      resultType: MatchResultType.NO_RESULT,
      winnerTeamId: null,
    };
    const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);
    expect(contribution.home.played).toBe(0);
    expect(contribution.away.played).toBe(0);
  });

  describe('walkover policies', () => {
    it('CREDIT_MINIMUM_WIN credits the win and sets but no rally points', () => {
      const match = walkoverMatch('a', 'b', 'b');
      const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);

      expect(contribution.home).toMatchObject({
        played: 1,
        wins: 1,
        setsWon: 2,
        setsLost: 0,
        pointsFor: 0,
        pointsAgainst: 0,
        walkoversAgainst: 0,
      });
      expect(contribution.away).toMatchObject({
        played: 1,
        losses: 1,
        setsWon: 0,
        setsLost: 2,
        pointsFor: 0,
        walkoversAgainst: 1,
      });
    });

    it('CREDIT_FULL_SCORE credits a synthetic scoreline', () => {
      const rules: ScoringRules = {
        ...DEFAULT_SCORING,
        walkoverPolicy: WalkoverPolicy.CREDIT_FULL_SCORE,
      };
      const match = walkoverMatch('a', 'b', 'b', { scoringRules: rules });
      const contribution = computeMatchContribution(match, {
        ...DEFAULT_STANDINGS,
        countWalkoverPoints: true,
      });

      // Two sets of 21-0.
      expect(contribution.home.pointsFor).toBe(42);
      expect(contribution.home.setsWon).toBe(2);
      expect(contribution.away.pointsFor).toBe(0);
    });

    it('CREDIT_FULL_SCORE withholds points when countWalkoverPoints is false', () => {
      const rules: ScoringRules = {
        ...DEFAULT_SCORING,
        walkoverPolicy: WalkoverPolicy.CREDIT_FULL_SCORE,
      };
      const match = walkoverMatch('a', 'b', 'b', { scoringRules: rules });
      const contribution = computeMatchContribution(match, {
        ...DEFAULT_STANDINGS,
        countWalkoverPoints: false,
      });
      expect(contribution.home.pointsFor).toBe(0);
    });

    it('NO_CREDIT credits the win but neither sets nor points', () => {
      const rules: ScoringRules = {
        ...DEFAULT_SCORING,
        walkoverPolicy: WalkoverPolicy.NO_CREDIT,
      };
      const match = walkoverMatch('a', 'b', 'b', { scoringRules: rules });
      const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);

      expect(contribution.home).toMatchObject({ wins: 1, setsWon: 0, pointsFor: 0 });
      expect(contribution.away).toMatchObject({ losses: 1, setsWon: 0 });
    });
  });

  describe('retirement policies', () => {
    // The worked example from scoring-rules.md §5.2: retirement at one set each,
    // with the third set standing at 11-8.
    const sets = [set(1, 21, 15), set(2, 18, 21), unwonSet(3, 11, 8)];

    it('KEEP_PLAYED_SETS preserves exactly what was played', () => {
      const match = retirementMatch('a', 'b', 'b', sets);
      const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);

      expect(contribution.home).toMatchObject({
        wins: 1,
        setsWon: 1,
        setsLost: 1,
        pointsFor: 50,
        pointsAgainst: 44,
      });
      expect(contribution.away).toMatchObject({
        losses: 1,
        setsWon: 1,
        setsLost: 1,
        pointsFor: 44,
        pointsAgainst: 50,
      });
    });

    it('KEEP_PLAYED_SETS withholds points when countRetirementPoints is false', () => {
      const match = retirementMatch('a', 'b', 'b', sets);
      const contribution = computeMatchContribution(match, {
        ...DEFAULT_STANDINGS,
        countRetirementPoints: false,
      });
      expect(contribution.home.pointsFor).toBe(0);
      expect(contribution.home.setsWon).toBe(1);
    });

    it('AWARD_REMAINING_SETS tops the winner up to setsToWin', () => {
      const rules: ScoringRules = {
        ...DEFAULT_SCORING,
        retirementPolicy: RetirementPolicy.AWARD_REMAINING_SETS,
      };
      const match = retirementMatch('a', 'b', 'b', sets, { scoringRules: rules });
      const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);

      expect(contribution.home.setsWon).toBe(2);
      expect(contribution.away.setsWon).toBe(1);
    });

    it('TREAT_AS_WALKOVER discards the played scores', () => {
      const rules: ScoringRules = {
        ...DEFAULT_SCORING,
        retirementPolicy: RetirementPolicy.TREAT_AS_WALKOVER,
      };
      const match = retirementMatch('a', 'b', 'b', sets, { scoringRules: rules });
      const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);

      expect(contribution.home).toMatchObject({ wins: 1, setsWon: 2, pointsFor: 0 });
    });
  });

  it('scores a disqualification like a retirement', () => {
    const sets = [set(1, 21, 15)];
    const match = {
      ...retirementMatch('a', 'b', 'b', sets),
      resultType: MatchResultType.DISQUALIFICATION,
    };
    const contribution = computeMatchContribution(match, DEFAULT_STANDINGS);
    expect(contribution.home).toMatchObject({ wins: 1, setsWon: 1, pointsFor: 21 });
  });
});

describe('property: scoring invariants hold across arbitrary legal rules', () => {
  const legalRules = fc
    .record({
      bestOf: fc.constantFrom(1, 3, 5, 7),
      pointsToWin: fc.integer({ min: 3, max: 30 }),
      winBy: fc.integer({ min: 1, max: 3 }),
      capMargin: fc.integer({ min: 0, max: 10 }),
      hasCap: fc.boolean(),
    })
    .map(({ bestOf, pointsToWin, winBy, capMargin, hasCap }) => ({
      bestOf,
      pointsToWin,
      winBy,
      maxPoints: hasCap ? pointsToWin + capMargin : null,
    }));

  it('a set is never won by both sides at once', () => {
    fc.assert(
      fc.property(
        legalRules,
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 0, max: 40 }),
        (rules, home, away) => {
          const winner = getSetWinnerFromScore(home, away, rules);
          if (winner === null) return true;
          // The winner must be the side with the higher score.
          return winner === (home > away ? Side.HOME : Side.AWAY);
        },
      ),
    );
  });

  it('a validated completed score always yields the higher-scoring side', () => {
    fc.assert(
      fc.property(
        legalRules,
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 0, max: 40 }),
        (rules, home, away) => {
          const result = validateCompletedSetScore(home, away, rules);
          if (!result.ok) return true;
          return result.value === (home > away ? Side.HOME : Side.AWAY);
        },
      ),
    );
  });

  it('getMatchWinner always agrees with the set tally', () => {
    fc.assert(
      fc.property(
        legalRules,
        fc.array(fc.boolean(), { minLength: 0, maxLength: 7 }),
        (rules, homeWinsSet) => {
          const sets = homeWinsSet.map((homeWon, index) =>
            homeWon ? set(index + 1, rules.pointsToWin, 0) : set(index + 1, 0, rules.pointsToWin),
          );
          const scoring: ScoringRules = {
            ...DEFAULT_SCORING,
            ...rules,
            decidingSetRules: null,
          };
          const winner = getMatchWinner(sets, scoring);
          const tally = countWonSets(sets);
          const target = setsToWin(scoring);

          if (winner === Side.HOME) return tally.home >= target;
          if (winner === Side.AWAY) return tally.away >= target;
          return tally.home < target && tally.away < target;
        },
      ),
    );
  });
});
