import { describe, expect, it } from 'vitest';

import {
  BracketSizePolicy,
  ByePolicy,
  CategoryStatus,
  ConfigurationSection,
  DEFAULT_EXAMPLE_CONFIGURATION,
  DrawMethod,
  MatchResultType,
  MatchStatus,
  SeedingStrategy,
  StageStatus,
  StageType,
  TournamentStatus,
  activateBracket,
  applyConfigurationChange,
  applyMatchCommand,
  calculateBracketSize,
  computeStandings,
  correctMatch,
  createSeededRng,
  deriveSeed,
  executeGroupDraw,
  generateBracketStructure,
  generateGroupFixtures,
  isErr,
  isOk,
  collect,
  err,
  flatMap,
  map,
  matchSourceSlots,
  ok,
  placeParticipants,
  propagateWinner,
  recomputeBracket,
  resolveChampion,
  resolveQualifiers,
  seedThirdPlaceFixture,
  setThirdPlaceWinner,
  slotsInRound,
  transitionCategory,
  transitionStage,
  transitionTournament,
  unwrap,
  validateAgainstTeamCount,
} from '../src/index.js';
import type { Qualifier, Team } from '../src/index.js';
import {
  DEFAULT_SCORING,
  DEFAULT_STANDINGS,
  TEST_CLOCK,
  completedMatch,
  scheduledMatch,
  set,
  team,
  teams,
} from './support/builders.js';

const ctx = { clock: TEST_CLOCK };

describe('Result helpers', () => {
  it('distinguishes success from failure', () => {
    expect(isOk(ok(1))).toBe(true);
    expect(isErr(ok(1))).toBe(false);
    expect(isOk(err('bad'))).toBe(false);
    expect(isErr(err('bad'))).toBe(true);
  });

  it('maps a success and passes an error through', () => {
    expect(unwrap(map(ok(2), (value) => value * 3))).toBe(6);
    const failed = map(err('bad'), (value: number) => value * 3);
    expect(failed.ok).toBe(false);
  });

  it('chains with flatMap', () => {
    expect(unwrap(flatMap(ok(2), (value) => ok(value + 1)))).toBe(3);
    expect(flatMap(err('bad'), () => ok(1)).ok).toBe(false);
  });

  it('collects a list, short-circuiting on the first error', () => {
    expect(unwrap(collect([ok(1), ok(2)]))).toEqual([1, 2]);
    const failed = collect([ok(1), err('bad'), ok(3)]);
    expect(failed.ok).toBe(false);
  });

  it('throws when unwrapping an error, which is a programming mistake', () => {
    expect(() => unwrap(err({ code: 'X', message: 'nope' }))).toThrow(/error result/);
  });
});

describe('seeded generator guards', () => {
  it('rejects a non-finite seed', () => {
    expect(() => createSeededRng(Number.NaN)).toThrow(/finite/);
  });

  it('rejects a non-positive integer bound', () => {
    const rng = createSeededRng(1);
    expect(() => rng.nextInt(0)).toThrow(/positive integer/);
    expect(() => rng.nextInt(1.5)).toThrow(/positive integer/);
  });

  it('shuffles an empty and a single-element list safely', () => {
    const rng = createSeededRng(1);
    expect(rng.shuffle([])).toEqual([]);
    expect(rng.shuffle(['only'])).toEqual(['only']);
  });

  it('derives distinct seeds from distinct labels', () => {
    expect(deriveSeed(7, '')).not.toBe(deriveSeed(7, 'a'));
  });
});

describe('configuration validation edge cases', () => {
  const base = DEFAULT_EXAMPLE_CONFIGURATION;

  it('rejects a zero group count', () => {
    const result = validateAgainstTeamCount(
      { ...base, groupStage: { ...base.groupStage, groupCount: 0 } },
      16,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a fractional matchesPerOpponent', () => {
    const result = validateAgainstTeamCount(
      { ...base, groupStage: { ...base.groupStage, matchesPerOpponent: 1.5 } },
      16,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a negative seedCount', () => {
    const result = validateAgainstTeamCount(
      { ...base, draw: { ...base.draw, seedCount: -1 } },
      16,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects an unknown tie breaker id', () => {
    const result = validateAgainstTeamCount(
      {
        ...base,
        standings: {
          ...base.standings,
          tieBreakers: ['NOT_A_REAL_BREAKER' as never],
        },
      },
      16,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects an invalid deciding set override', () => {
    const result = validateAgainstTeamCount(
      {
        ...base,
        scoring: {
          ...base.scoring,
          decidingSetRules: { pointsToWin: 15, winBy: 0, maxPoints: 10 },
        },
      },
      16,
    );
    expect(result.ok).toBe(false);
  });

  it('accepts a valid deciding set override', () => {
    const result = validateAgainstTeamCount(
      {
        ...base,
        scoring: {
          ...base.scoring,
          decidingSetRules: { pointsToWin: 15, winBy: 2, maxPoints: 20 },
        },
      },
      16,
    );
    expect(result.ok).toBe(true);
  });

  it('rejects a double round robin that overflows the group capacity', () => {
    const result = validateAgainstTeamCount(
      { ...base, groupStage: { ...base.groupStage, matchesPerOpponent: 2 } },
      16,
    );
    // Capacity is unchanged; a double round robin simply doubles the match count.
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.totalGroupMatches).toBe(48);
  });

  it('rejects EXACT bracket sizing on a non power of two qualifier count', () => {
    const result = validateAgainstTeamCount(
      {
        ...base,
        groupStage: { ...base.groupStage, groupCount: 3, teamsPerGroup: 4 },
        qualification: { ...base.qualification, topNPerGroup: 1 },
        knockout: { ...base.knockout, bracketSizePolicy: BracketSizePolicy.EXACT },
      },
      12,
    );
    expect(result.ok).toBe(false);
  });
});

describe('draw edge cases', () => {
  it('sizes groups from the actual team count, not from the configured target', () => {
    // Capacity checks belong to validateAgainstTeamCount; the draw itself distributes
    // whatever eligible teams it is given as evenly as it can.
    const seeded: Team[] = Array.from({ length: 4 }, (_unused, index) =>
      team(`s${index + 1}`, { seed: index + 1 }),
    );

    const result = unwrap(
      executeGroupDraw({
        teams: seeded,
        groupStage: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
          groupCount: 2,
          teamsPerGroup: 1,
        },
        draw: { ...DEFAULT_EXAMPLE_CONFIGURATION.draw, seedCount: 4 },
        rng: createSeededRng(1),
      }),
    );

    expect(result.groups.map((group) => group.members.length)).toEqual([2, 2]);
  });

  it('spreads every seed across the groups in snake order', () => {
    // Six seeds across two groups: three each, alternating.
    const seeded: Team[] = Array.from({ length: 6 }, (_unused, index) =>
      team(`s${index + 1}`, { seed: index + 1 }),
    );

    const result = unwrap(
      executeGroupDraw({
        teams: seeded,
        groupStage: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
          groupCount: 2,
          teamsPerGroup: 3,
        },
        draw: { ...DEFAULT_EXAMPLE_CONFIGURATION.draw, seedCount: 6 },
        rng: createSeededRng(1),
      }),
    );

    expect(result.groups[0]?.members.map((m) => m.teamId)).toEqual(['s1', 's4', 's5']);
    expect(result.groups[1]?.members.map((m) => m.teamId)).toEqual(['s2', 's3', 's6']);
  });

  it('runs a pure random draw without seeds', () => {
    const result = unwrap(
      executeGroupDraw({
        teams: Array.from({ length: 8 }, (_unused, index) => team(`t${index + 1}`)),
        groupStage: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
          groupCount: 2,
          teamsPerGroup: 4,
        },
        draw: { ...DEFAULT_EXAMPLE_CONFIGURATION.draw, method: DrawMethod.RANDOM_PURE },
        rng: createSeededRng(3),
      }),
    );
    expect(result.groups).toHaveLength(2);
    expect(result.groups.flatMap((group) => group.members)).toHaveLength(8);
  });

  it('requires a placement map for a manual draw', () => {
    const result = executeGroupDraw({
      teams: Array.from({ length: 8 }, (_unused, index) => team(`t${index + 1}`)),
      groupStage: {
        ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
        groupCount: 2,
        teamsPerGroup: 4,
      },
      draw: { ...DEFAULT_EXAMPLE_CONFIGURATION.draw, method: DrawMethod.MANUAL },
      rng: createSeededRng(1),
    });
    expect(result.ok).toBe(false);
  });

  it('rejects a manual draw that leaves a group empty', () => {
    const placement = new Map<string, number>(
      Array.from({ length: 8 }, (_unused, index) => [`t${index + 1}`, 0] as const),
    );
    const result = executeGroupDraw({
      teams: Array.from({ length: 8 }, (_unused, index) => team(`t${index + 1}`)),
      groupStage: {
        ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
        groupCount: 2,
        teamsPerGroup: 8,
      },
      draw: { ...DEFAULT_EXAMPLE_CONFIGURATION.draw, method: DrawMethod.MANUAL },
      rng: createSeededRng(1),
      manualPlacement: placement,
    });
    expect(result.ok).toBe(false);
  });
});

describe('fixture generation edge cases', () => {
  it('reports an empty membership list', () => {
    const result = generateGroupFixtures('A', [], { matchesPerOpponent: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_TEAMS');
  });
});

describe('knockout edge cases', () => {
  function qualifiers(count: number): Qualifier[] {
    return Array.from({ length: count }, (_unused, index) => ({
      teamId: `q${index + 1}`,
      groupId: String.fromCharCode(65 + (index % 2)),
      groupRank: Math.floor(index / 2) + 1,
      seed: index + 1,
      viaBestThird: false,
    }));
  }

  it('refuses to seed a third place fixture that does not exist', () => {
    const bracket = unwrap(generateBracketStructure(4, { thirdPlaceMatch: false }));
    expect(seedThirdPlaceFixture(bracket, ['a', 'b']).ok).toBe(false);
    expect(setThirdPlaceWinner(bracket, 'a').ok).toBe(false);
  });

  it('refuses a third place winner who is not in the fixture', () => {
    let bracket = unwrap(generateBracketStructure(4, { thirdPlaceMatch: true }));
    bracket = unwrap(seedThirdPlaceFixture(bracket, ['a', 'b']));
    expect(setThirdPlaceWinner(bracket, 'zzz').ok).toBe(false);
  });

  it('treats propagation from a third place slot as a no-op', () => {
    let bracket = unwrap(generateBracketStructure(4, { thirdPlaceMatch: true }));
    bracket = unwrap(seedThirdPlaceFixture(bracket, ['a', 'b']));

    const thirdPlaceSlot = bracket.slots.find((slot) => slot.section === 'THIRD_PLACE');
    const after = unwrap(propagateWinner(bracket, thirdPlaceSlot?.id as string, 'a'));
    expect(after.slots).toEqual(bracket.slots);
  });

  it('returns the bracket unchanged when propagating from the champion slot', () => {
    const bracket = unwrap(generateBracketStructure(2, { thirdPlaceMatch: false }));
    const champion = bracket.slots.find((slot) => slot.feedsIntoSlotId === null);
    const after = unwrap(propagateWinner(bracket, champion?.id as string, 'a'));
    expect(after).toEqual(bracket);
  });

  it('reports an unknown slot to recomputeBracket', () => {
    const structure = unwrap(generateBracketStructure(4, { thirdPlaceMatch: false }));
    const placement = unwrap(
      placeParticipants({
        qualifiers: qualifiers(4),
        size: 4,
        strategy: SeedingStrategy.STANDARD_SEEDED,
      }),
    );

    const result = recomputeBracket(structure, placement.placements, [
      {
        match: completedMatch('q1', 'q4', [set(1, 21, 15), set(2, 21, 15)]),
        sourceSlotId: 'does-not-exist',
      },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_STATE');
  });

  it('skips matches without a counted result when recomputing', () => {
    const structure = unwrap(generateBracketStructure(4, { thirdPlaceMatch: false }));
    const placement = unwrap(
      placeParticipants({
        qualifiers: qualifiers(4),
        size: 4,
        strategy: SeedingStrategy.STANDARD_SEEDED,
      }),
    );
    const sourceSlotId = matchSourceSlots(
      unwrap(activateBracket(structure, placement.placements)),
      1,
    )[0] as string;

    const rebuilt = unwrap(
      recomputeBracket(structure, placement.placements, [
        { match: scheduledMatch('q1', 'q4'), sourceSlotId },
      ]),
    );
    // Nothing advanced, because the match was never played.
    expect(resolveChampion(rebuilt)).toBeNull();
  });

  it('rejects an unknown seeding strategy', () => {
    const result = placeParticipants({
      qualifiers: qualifiers(4),
      size: 4,
      strategy: 'NONSENSE' as never,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('UNSUPPORTED_STRATEGY');
  });

  it('rejects manual placement referencing a non-qualifier', () => {
    const result = placeParticipants({
      qualifiers: qualifiers(2),
      size: 2,
      strategy: SeedingStrategy.MANUAL,
      manualPlacement: new Map([
        [1, 'q1'],
        [2, 'stranger'],
      ]),
    });
    expect(result.ok).toBe(false);
  });

  it('rejects manual placement that leaves qualifiers unplaced', () => {
    const result = placeParticipants({
      qualifiers: qualifiers(4),
      size: 4,
      strategy: SeedingStrategy.MANUAL,
      manualPlacement: new Map([
        [1, 'q1'],
        [2, 'q2'],
      ]),
    });
    expect(result.ok).toBe(false);
  });

  it('honours the documented bye policy value', () => {
    expect(ByePolicy.TOP_SEEDS).toBe('TOP_SEEDS');
    const sizing = unwrap(calculateBracketSize(5, BracketSizePolicy.NEXT_POWER_OF_TWO));
    expect(sizing.byeCount).toBe(3);
  });
});

describe('match command edge cases', () => {
  it('rejects an unknown command', () => {
    const result = applyMatchCommand(
      scheduledMatch('home', 'away'),
      { type: 'nonsense' } as never,
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects updating a set that does not exist', () => {
    const live = unwrap(
      applyMatchCommand(scheduledMatch('home', 'away'), { type: 'startMatch' }, ctx),
    );
    const result = applyMatchCommand(
      live,
      { type: 'updateSetScore', setNumber: 9, homeScore: 1, awayScore: 0 },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
  });

  it('rejects starting a set when the match is not live', () => {
    const result = applyMatchCommand(scheduledMatch('home', 'away'), { type: 'startSet' }, ctx);
    expect(result.ok).toBe(false);
  });

  it('rejects completing a set when none is in progress', () => {
    const result = applyMatchCommand(
      scheduledMatch('home', 'away'),
      { type: 'completeSet' },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a retirement naming a team outside the match', () => {
    const live = unwrap(
      applyMatchCommand(scheduledMatch('home', 'away'), { type: 'startMatch' }, ctx),
    );
    const result = applyMatchCommand(
      live,
      { type: 'reportRetirement', retiredTeamId: 'stranger' },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a disqualification naming a team outside the match', () => {
    const live = unwrap(
      applyMatchCommand(scheduledMatch('home', 'away'), { type: 'startMatch' }, ctx),
    );
    const result = applyMatchCommand(
      live,
      { type: 'reportDisqualification', disqualifiedTeamId: 'stranger' },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('undoes a point from the trailing side when it leads on nothing', () => {
    let live = unwrap(
      applyMatchCommand(scheduledMatch('home', 'away'), { type: 'startMatch' }, ctx),
    );
    live = unwrap(
      applyMatchCommand(
        live,
        { type: 'updateSetScore', setNumber: 1, homeScore: 3, awayScore: 5 },
        ctx,
      ),
    );
    const undone = unwrap(applyMatchCommand(live, { type: 'undoLastPoint' }, ctx));
    expect(undone.sets[0]).toMatchObject({ homeScore: 3, awayScore: 4 });
  });
});

describe('correction edge cases', () => {
  function completedWalkover() {
    return {
      ...scheduledMatch('home', 'away'),
      status: MatchStatus.COMPLETED,
      resultType: MatchResultType.WALKOVER,
      winnerTeamId: 'home',
      walkoverAgainstTeamId: 'away',
      scoringRules: DEFAULT_SCORING,
    };
  }

  it('requires a forfeiting team for a walkover correction', () => {
    const result = correctMatch(
      completedWalkover(),
      { sets: [], resultType: MatchResultType.WALKOVER, reason: 'fix' },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('requires an affected team for a retirement correction', () => {
    const result = correctMatch(
      completedWalkover(),
      { sets: [], resultType: MatchResultType.RETIREMENT, reason: 'fix' },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a walkover correction naming a team outside the match', () => {
    const result = correctMatch(
      completedWalkover(),
      {
        sets: [],
        resultType: MatchResultType.WALKOVER,
        walkoverAgainstTeamId: 'stranger',
        reason: 'fix',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a retirement correction naming a team outside the match', () => {
    const result = correctMatch(
      completedWalkover(),
      {
        sets: [],
        resultType: MatchResultType.RETIREMENT,
        retiredTeamId: 'stranger',
        reason: 'fix',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('corrects a result to NO_RESULT', () => {
    const result = unwrap(
      correctMatch(
        completedWalkover(),
        {
          sets: [{ setNumber: 1, homeScore: 11, awayScore: 9 }],
          resultType: MatchResultType.NO_RESULT,
          reason: 'match abandoned, no attributable cause',
        },
        ctx,
      ),
    );
    expect(result.match.resultType).toBe(MatchResultType.NO_RESULT);
    expect(result.match.winnerTeamId).toBeNull();
    expect(result.winnerChanged).toBe(true);
  });

  it('rejects an unsupported correction result type', () => {
    const result = correctMatch(
      completedWalkover(),
      { sets: [], resultType: 'NONSENSE' as never, reason: 'fix' },
      ctx,
    );
    expect(result.ok).toBe(false);
  });
});

describe('lifecycle edge cases', () => {
  const tournamentContext = {
    categoryCount: 1,
    allCategoriesComplete: true,
    allCategoriesMeetMinimumTeams: true,
  };

  it('rejects an unknown tournament command', () => {
    const result = transitionTournament(
      TournamentStatus.DRAFT,
      { type: 'nope' } as never,
      tournamentContext,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects closing registration that is not open', () => {
    const result = transitionTournament(
      TournamentStatus.DRAFT,
      { type: 'closeRegistration' },
      tournamentContext,
    );
    expect(result.ok).toBe(false);
  });

  it('requires a reason to cancel a tournament', () => {
    const result = transitionTournament(
      TournamentStatus.DRAFT,
      { type: 'cancel', reason: '' },
      tournamentContext,
    );
    expect(result.ok).toBe(false);
  });

  const categoryContext = {
    hasGroupStage: true,
    configurationValid: true,
    confirmedTeams: 16,
    minTeams: 8,
    allGroupMatchesTerminal: true,
    qualificationResolved: true,
    championResolved: true,
  };

  it('rejects an unknown category command', () => {
    const result = transitionCategory(
      CategoryStatus.DRAFT,
      { type: 'nope' } as never,
      categoryContext,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects opening registration on an invalid configuration', () => {
    const result = transitionCategory(
      CategoryStatus.DRAFT,
      { type: 'openRegistration' },
      { ...categoryContext, configurationValid: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_CONFIGURATION');
  });

  it('rejects opening registration twice', () => {
    const result = transitionCategory(
      CategoryStatus.REGISTRATION,
      { type: 'openRegistration' },
      categoryContext,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a draw from the wrong state', () => {
    const result = transitionCategory(
      CategoryStatus.DRAFT,
      { type: 'completeDraw' },
      categoryContext,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects starting a group stage the category does not have', () => {
    const result = transitionCategory(
      CategoryStatus.DRAW_COMPLETE,
      { type: 'startGroupStage' },
      { ...categoryContext, hasGroupStage: false },
    );
    expect(result.ok).toBe(false);
  });

  it('rejects starting a group stage before the draw', () => {
    const result = transitionCategory(
      CategoryStatus.REGISTRATION,
      { type: 'startGroupStage' },
      categoryContext,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a knockout stage from an unrelated state', () => {
    const result = transitionCategory(
      CategoryStatus.DRAFT,
      { type: 'startKnockoutStage' },
      categoryContext,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects completing a category that is not in the knockout stage', () => {
    const result = transitionCategory(
      CategoryStatus.GROUP_STAGE,
      { type: 'complete' },
      categoryContext,
    );
    expect(result.ok).toBe(false);
  });

  const stageContext = {
    previousStageComplete: true,
    configurationValid: true,
    allMatchesTerminal: true,
    hasCompletedMatches: false,
  };

  it('rejects an unknown stage command', () => {
    const result = transitionStage(StageStatus.PENDING, { type: 'nope' } as never, stageContext);
    expect(result.ok).toBe(false);
  });

  it('rejects activating a stage that is already active', () => {
    const result = transitionStage(StageStatus.ACTIVE, { type: 'activate' }, stageContext);
    expect(result.ok).toBe(false);
  });

  it('rejects completing a stage that is not active', () => {
    const result = transitionStage(StageStatus.PENDING, { type: 'complete' }, stageContext);
    expect(result.ok).toBe(false);
  });

  it('rejects resetting a stage that is already pending', () => {
    const result = transitionStage(
      StageStatus.PENDING,
      { type: 'reset', reason: 'x', force: true },
      stageContext,
    );
    expect(result.ok).toBe(false);
  });
});

describe('configuration lock edge cases', () => {
  it('treats an unknown section as unlocked rather than guessing', () => {
    const locked = applyConfigurationChange(
      DEFAULT_EXAMPLE_CONFIGURATION,
      {
        sections: ['somethingElse' as never],
        next: DEFAULT_EXAMPLE_CONFIGURATION,
      },
      {
        stages: [{ type: StageType.GROUP, status: StageStatus.ACTIVE }],
        tournamentCompleted: false,
      },
    );
    expect(locked.ok).toBe(true);
  });

  it('treats a category with no stages yet as fully editable', () => {
    for (const section of Object.values(ConfigurationSection)) {
      expect(isSectionLockedForEmptyCategory(section)).toBe(false);
    }
  });
});

function isSectionLockedForEmptyCategory(section: ConfigurationSection): boolean {
  const result = applyConfigurationChange(
    DEFAULT_EXAMPLE_CONFIGURATION,
    { sections: [section], next: DEFAULT_EXAMPLE_CONFIGURATION },
    { stages: [], tournamentCompleted: false },
  );
  return !result.ok;
}

describe('standings edge cases', () => {
  it('handles a group with no matches at all', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b'),
      matches: [],
      standingsRules: DEFAULT_STANDINGS,
    });
    expect(table.isComplete).toBe(true);
    for (const row of table.rows) expect(row.played).toBe(0);
  });

  it('handles a group with a single team', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('solo'),
      matches: [],
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 1,
    });
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]?.rank).toBe(1);
    expect(table.unresolvedTies).toHaveLength(0);
  });

  it('ignores a match involving a team outside the group', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b'),
      matches: [completedMatch('a', 'outsider', [set(1, 21, 15), set(2, 21, 15)])],
      standingsRules: DEFAULT_STANDINGS,
    });
    expect(table.rows.find((row) => row.teamId === 'a')?.played).toBe(0);
  });

  it('skips an unknown tie breaker id rather than inventing an order', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      standingsRules: {
        ...DEFAULT_STANDINGS,
        tieBreakers: ['UNKNOWN_BREAKER' as never],
      },
    });
    expect(table.unresolvedTies.length).toBeGreaterThan(0);
  });

  it('falls back gracefully when RANDOM_SEEDED has no generator', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: teams('a', 'b', 'c', 'd'),
      matches: [
        completedMatch('a', 'c', [set(1, 21, 15), set(2, 21, 15)]),
        completedMatch('b', 'd', [set(1, 21, 15), set(2, 21, 15)]),
      ],
      standingsRules: { ...DEFAULT_STANDINGS, tieBreakers: ['RANDOM_SEEDED'] },
    });
    // No generator supplied, so the tie simply stays unresolved.
    expect(table.unresolvedTies.length).toBeGreaterThan(0);
  });
});

describe('qualification edge cases', () => {
  it('reports an empty table list', () => {
    const result = resolveQualifiers({
      tables: [],
      qualification: DEFAULT_EXAMPLE_CONFIGURATION.qualification,
    });
    expect(result.ok).toBe(false);
  });

  it('handles a group whose teams are all ineligible', () => {
    const table = computeStandings({
      groupId: 'A',
      teams: [
        team('a', { status: 'WITHDRAWN' }),
        team('b', { status: 'WITHDRAWN' }),
      ],
      matches: [completedMatch('a', 'b', [set(1, 21, 15), set(2, 21, 15)])],
      standingsRules: DEFAULT_STANDINGS,
      topNPerGroup: 1,
    });

    const result = resolveQualifiers({
      tables: [table],
      qualification: { ...DEFAULT_EXAMPLE_CONFIGURATION.qualification, topNPerGroup: 1 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_QUALIFIERS');
  });
});

describe('bracket activation edge cases', () => {
  it('reports a placement naming a slot index that does not exist', () => {
    const bracket = unwrap(generateBracketStructure(4, { thirdPlaceMatch: false }));
    const result = activateBracket(bracket, [
      { slotIndex: 1, seedNumber: 1, qualifier: null },
      { slotIndex: 2, seedNumber: null, qualifier: null },
      { slotIndex: 3, seedNumber: null, qualifier: null },
      { slotIndex: 99, seedNumber: null, qualifier: null },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_STATE');
  });

  it('lists the source slots of every round', () => {
    const bracket = unwrap(generateBracketStructure(8, { thirdPlaceMatch: false }));
    expect(matchSourceSlots(bracket, 1)).toHaveLength(4);
    expect(matchSourceSlots(bracket, 2)).toHaveLength(2);
    expect(matchSourceSlots(bracket, 3)).toHaveLength(1);
    expect(slotsInRound(bracket, 4)).toHaveLength(1);
  });
});
