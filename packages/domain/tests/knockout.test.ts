import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  BracketSection,
  BracketSizePolicy,
  ByePolicy,
  SeedingStrategy,
  activateBracket,
  calculateBracketSize,
  championSlot,
  createSeededRng,
  findSlot,
  generateBracketStructure,
  matchSourceSlots,
  occupancyMatches,
  placeParticipants,
  propagateWinner,
  recomputeBracket,
  resolveChampion,
  seedThirdPlaceFixture,
  setThirdPlaceWinner,
  slotsInRound,
  standardSeedOrder,
  unwrap,
} from '../src/index.js';
import type { Bracket, Qualifier, SeedPlacement } from '../src/index.js';

function qualifiers(count: number, groupCount = 4): Qualifier[] {
  return Array.from({ length: count }, (_unused, index) => {
    const seed = index + 1;
    const groupIndex = index % groupCount;
    return {
      teamId: `team${seed}`,
      groupId: String.fromCharCode(65 + groupIndex),
      groupRank: Math.floor(index / groupCount) + 1,
      seed,
      viaBestThird: false,
    };
  });
}

function buildBracket(size: number, thirdPlaceMatch = false): Bracket {
  return unwrap(generateBracketStructure(size, { thirdPlaceMatch }));
}

function activate(
  size: number,
  participants: readonly Qualifier[],
  strategy: SeedingStrategy = SeedingStrategy.STANDARD_SEEDED,
): Bracket {
  const bracket = buildBracket(size);
  const placement = unwrap(placeParticipants({ qualifiers: participants, size, strategy }));
  return unwrap(activateBracket(bracket, placement.placements));
}

/**
 * The pairings of round 1, each normalised to a sorted "x v y" string.
 *
 * Which side of a pairing a team occupies carries no competitive meaning, so tests
 * assert on the pairing itself rather than on slot order.
 */
function firstRoundPairings(bracket: Bracket): string[] {
  const slots = slotsInRound(bracket, 1);
  const result: string[] = [];
  for (let index = 0; index < slots.length; index += 2) {
    const a = slots[index]?.teamId ?? 'BYE';
    const b = slots[index + 1]?.teamId ?? 'BYE';
    result.push([a, b].sort().join(' v '));
  }
  return result;
}

describe('bracket sizing', () => {
  it.each([
    [2, 2, 0],
    [3, 4, 1],
    [4, 4, 0],
    [5, 8, 3],
    [6, 8, 2],
    [7, 8, 1],
    [8, 8, 0],
    [9, 16, 7],
    [12, 16, 4],
    [16, 16, 0],
    [17, 32, 15],
    [32, 32, 0],
    [33, 64, 31],
  ])('%i qualifiers -> bracket of %i with %i byes', (count, size, byes) => {
    const sizing = unwrap(calculateBracketSize(count, BracketSizePolicy.NEXT_POWER_OF_TWO));
    expect(sizing.size).toBe(size);
    expect(sizing.byeCount).toBe(byes);
    expect(sizing.roundCount).toBe(Math.log2(size));
  });

  it('covers every count from 2 to 33 without error', () => {
    for (let count = 2; count <= 33; count += 1) {
      const sizing = unwrap(calculateBracketSize(count, BracketSizePolicy.NEXT_POWER_OF_TWO));
      expect(sizing.size).toBeGreaterThanOrEqual(count);
      expect(sizing.size / 2).toBeLessThan(count);
    }
  });

  it('refuses fewer than two qualifiers', () => {
    const result = calculateBracketSize(1, BracketSizePolicy.NEXT_POWER_OF_TWO);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_QUALIFIERS');
  });

  it('EXACT requires a power of two', () => {
    expect(unwrap(calculateBracketSize(8, BracketSizePolicy.EXACT)).size).toBe(8);
    const result = calculateBracketSize(6, BracketSizePolicy.EXACT);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_SIZE');
  });

  it('rejects the reserved PRELIMINARY_ROUND policy', () => {
    const result = calculateBracketSize(6, BracketSizePolicy.PRELIMINARY_ROUND);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('UNSUPPORTED_STRATEGY');
  });
});

describe('bracket structure', () => {
  it.each([2, 4, 8, 16, 32])('builds a bracket of %i', (size) => {
    const bracket = buildBracket(size);

    expect(bracket.size).toBe(size);
    expect(bracket.roundCount).toBe(Math.log2(size));

    // Slot counts halve each round, ending with the single champion slot.
    for (let round = 1; round <= bracket.roundCount + 1; round += 1) {
      expect(slotsInRound(bracket, round)).toHaveLength(size / 2 ** (round - 1));
    }
  });

  it('contains exactly size - 1 matches', () => {
    for (const size of [2, 4, 8, 16, 32]) {
      const bracket = buildBracket(size);
      const matchCount = bracket.rounds
        .filter((round) => round.hasMatches && round.section === BracketSection.MAIN)
        .reduce((total, round) => total + round.slotCount / 2, 0);
      expect(matchCount).toBe(size - 1);
    }
  });

  it('has exactly one main-tree slot that feeds nowhere', () => {
    for (const size of [2, 4, 8, 16]) {
      const bracket = buildBracket(size);
      const terminal = bracket.slots.filter(
        (slot) => slot.section === BracketSection.MAIN && slot.feedsIntoSlotId === null,
      );
      expect(terminal).toHaveLength(1);
      expect(championSlot(bracket)?.id).toBe(terminal[0]?.id);
    }
  });

  it('links every non-terminal slot to a slot in the next round', () => {
    const bracket = buildBracket(16);
    for (const slot of bracket.slots) {
      if (slot.section !== BracketSection.MAIN || slot.feedsIntoSlotId === null) continue;
      const target = findSlot(bracket, slot.feedsIntoSlotId);
      expect(target).toBeDefined();
      expect(target?.roundNumber).toBe(slot.roundNumber + 1);
    }
  });

  it('has exactly two slots feeding every non-first-round slot', () => {
    const bracket = buildBracket(16);
    for (const slot of bracket.slots) {
      if (slot.section !== BracketSection.MAIN || slot.roundNumber === 1) continue;
      const feeders = bracket.slots.filter((other) => other.feedsIntoSlotId === slot.id);
      expect(feeders).toHaveLength(2);
    }
  });

  it('names rounds from the number of teams entering them', () => {
    const bracket = buildBracket(16);
    const names = bracket.rounds
      .filter((round) => round.section === BracketSection.MAIN)
      .map((round) => round.name);
    expect(names).toEqual(['Babak 16 Besar', 'Perempat Final', 'Semifinal', 'Final', 'Juara']);
  });

  it('rejects a non power of two size', () => {
    const result = generateBracketStructure(6, { thirdPlaceMatch: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_SIZE');
  });
});

describe('standard seeded placement', () => {
  it('matches the documented orderings', () => {
    expect(unwrap(standardSeedOrder(2))).toEqual([1, 2]);
    expect(unwrap(standardSeedOrder(4))).toEqual([1, 4, 3, 2]);
    expect(unwrap(standardSeedOrder(8))).toEqual([1, 8, 5, 4, 3, 6, 7, 2]);
    expect(unwrap(standardSeedOrder(16))).toEqual([
      1, 16, 9, 8, 5, 12, 13, 4, 3, 14, 11, 6, 7, 10, 15, 2,
    ]);
  });

  it('pairs seed k with seed size + 1 - k in round one', () => {
    for (const size of [2, 4, 8, 16, 32]) {
      const order = unwrap(standardSeedOrder(size));
      for (let index = 0; index < order.length; index += 2) {
        expect((order[index] as number) + (order[index + 1] as number)).toBe(size + 1);
      }
    }
  });

  it('keeps seeds 1 and 2 apart until the final', () => {
    for (const size of [4, 8, 16, 32]) {
      const order = unwrap(standardSeedOrder(size));
      const halfway = order.length / 2;
      const seedOnePosition = order.indexOf(1);
      const seedTwoPosition = order.indexOf(2);
      expect(seedOnePosition < halfway).not.toBe(seedTwoPosition < halfway);
    }
  });

  it('uses every seed exactly once', () => {
    for (const size of [2, 4, 8, 16, 32, 64]) {
      const order = unwrap(standardSeedOrder(size));
      expect([...order].sort((a, b) => a - b)).toEqual(
        Array.from({ length: size }, (_unused, index) => index + 1),
      );
    }
  });
});

describe('bye placement', () => {
  it('gives byes to the top seeds', () => {
    // knockout-rules.md §3.6: six qualifiers in a bracket of eight.
    const bracket = activate(8, qualifiers(6));
    const pairings = firstRoundPairings(bracket);

    expect(pairings).toContain('BYE v team1');
    expect(pairings).toContain('BYE v team2');
    expect(pairings).toContain('team4 v team5');
    expect(pairings).toContain('team3 v team6');
  });

  it('advances a team that draws a bye immediately', () => {
    const bracket = activate(8, qualifiers(6));
    const semiFinal = slotsInRound(bracket, 2);
    const occupants = semiFinal.map((slot) => slot.teamId);
    expect(occupants).toContain('team1');
    expect(occupants).toContain('team2');
  });

  it('cascades a bye across two rounds when the bracket is mostly empty', () => {
    // Two qualifiers in a bracket of eight: both should reach the final directly.
    const bracket = activate(8, qualifiers(2, 2));
    const finalSlots = slotsInRound(bracket, 3);
    expect(finalSlots.map((slot) => slot.teamId).filter(Boolean).length).toBe(2);
  });

  it.each([2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 16])(
    'places %i qualifiers without losing or duplicating a team',
    (count) => {
      const sizing = unwrap(calculateBracketSize(count, BracketSizePolicy.NEXT_POWER_OF_TWO));
      const bracket = activate(sizing.size, qualifiers(count));
      const placed = slotsInRound(bracket, 1)
        .map((slot) => slot.teamId)
        .filter((id): id is string => id !== null);

      expect(placed).toHaveLength(count);
      expect(new Set(placed).size).toBe(count);
    },
  );

  it('marks bye slots explicitly rather than leaving them merely empty', () => {
    const bracket = activate(8, qualifiers(6));
    const byes = slotsInRound(bracket, 1).filter((slot) => slot.isBye);
    expect(byes).toHaveLength(2);
    for (const bye of byes) expect(bye.teamId).toBeNull();
  });
});

describe('cross-group seeding', () => {
  it('reproduces the documented pairings for 4 groups of top 2', () => {
    // knockout-rules.md §8: A1 v B2, C1 v D2, B1 v A2, D1 v C2.
    const participants: Qualifier[] = [
      { teamId: 'A1', groupId: 'A', groupRank: 1, seed: 1, viaBestThird: false },
      { teamId: 'B1', groupId: 'B', groupRank: 1, seed: 2, viaBestThird: false },
      { teamId: 'C1', groupId: 'C', groupRank: 1, seed: 3, viaBestThird: false },
      { teamId: 'D1', groupId: 'D', groupRank: 1, seed: 4, viaBestThird: false },
      { teamId: 'A2', groupId: 'A', groupRank: 2, seed: 5, viaBestThird: false },
      { teamId: 'B2', groupId: 'B', groupRank: 2, seed: 6, viaBestThird: false },
      { teamId: 'C2', groupId: 'C', groupRank: 2, seed: 7, viaBestThird: false },
      { teamId: 'D2', groupId: 'D', groupRank: 2, seed: 8, viaBestThird: false },
    ];

    const bracket = activate(8, participants, SeedingStrategy.CROSS_GROUP);
    const pairings = firstRoundPairings(bracket);

    expect(pairings).toContain('A1 v B2');
    expect(pairings).toContain('C1 v D2');
    expect(pairings).toContain('A2 v B1');
    expect(pairings).toContain('C2 v D1');
  });

  it('never pairs two teams from the same group in round one', () => {
    const participants = qualifiers(8, 4);
    const bracket = activate(8, participants, SeedingStrategy.CROSS_GROUP);
    const byTeam = new Map(participants.map((q) => [q.teamId, q.groupId]));
    const slots = slotsInRound(bracket, 1);

    for (let index = 0; index < slots.length; index += 2) {
      const a = slots[index]?.teamId;
      const b = slots[index + 1]?.teamId;
      if (a === null || b === null || a === undefined || b === undefined) continue;
      expect(byTeam.get(a)).not.toBe(byTeam.get(b));
    }
  });

  it('falls back to seeded placement for an irregular shape', () => {
    const withBestThird: Qualifier[] = [
      { teamId: 'A1', groupId: 'A', groupRank: 1, seed: 1, viaBestThird: false },
      { teamId: 'B1', groupId: 'B', groupRank: 1, seed: 2, viaBestThird: false },
      { teamId: 'C1', groupId: 'C', groupRank: 1, seed: 3, viaBestThird: false },
      { teamId: 'A2', groupId: 'A', groupRank: 2, seed: 4, viaBestThird: true },
    ];
    const bracket = activate(4, withBestThird, SeedingStrategy.CROSS_GROUP);
    const placed = slotsInRound(bracket, 1)
      .map((slot) => slot.teamId)
      .filter(Boolean);
    expect(placed).toHaveLength(4);
  });
});

describe('random and manual seeding', () => {
  it('RANDOM is reproducible for the same seed', () => {
    const build = (seed: number) => {
      const placement = unwrap(
        placeParticipants({
          qualifiers: qualifiers(8),
          size: 8,
          strategy: SeedingStrategy.RANDOM,
          rng: createSeededRng(seed),
        }),
      );
      return placement.placements.map((p) => p.qualifier?.teamId ?? 'BYE');
    };

    expect(build(1234)).toEqual(build(1234));
    expect(build(1234)).not.toEqual(build(9876));
  });

  it('RANDOM requires a generator', () => {
    const result = placeParticipants({
      qualifiers: qualifiers(8),
      size: 8,
      strategy: SeedingStrategy.RANDOM,
    });
    expect(result.ok).toBe(false);
  });

  it('MANUAL honours the supplied slot map', () => {
    const map = new Map<number, string>([
      [1, 'team1'],
      [2, 'team2'],
      [3, 'team3'],
      [4, 'team4'],
    ]);
    const placement = unwrap(
      placeParticipants({
        qualifiers: qualifiers(4),
        size: 4,
        strategy: SeedingStrategy.MANUAL,
        manualPlacement: map,
      }),
    );
    expect(placement.placements.map((p) => p.qualifier?.teamId)).toEqual([
      'team1',
      'team2',
      'team3',
      'team4',
    ]);
  });

  it('MANUAL rejects a duplicated team', () => {
    const map = new Map<number, string>([
      [1, 'team1'],
      [2, 'team1'],
    ]);
    const result = placeParticipants({
      qualifiers: qualifiers(2),
      size: 2,
      strategy: SeedingStrategy.MANUAL,
      manualPlacement: map,
    });
    expect(result.ok).toBe(false);
  });
});

describe('bye policy', () => {
  /** Team ids paired against an empty position in round 1. */
  function byeReceivers(placements: readonly SeedPlacement[]): string[] {
    const receivers: string[] = [];
    for (let index = 0; index < placements.length; index += 2) {
      const a = placements[index]?.qualifier ?? null;
      const b = placements[index + 1]?.qualifier ?? null;
      if (a && !b) receivers.push(a.teamId);
      if (b && !a) receivers.push(b.teamId);
    }
    return receivers.sort();
  }

  const place = (input: Partial<Parameters<typeof placeParticipants>[0]>) =>
    placeParticipants({
      qualifiers: qualifiers(6),
      size: 8,
      strategy: SeedingStrategy.STANDARD_SEEDED,
      rng: createSeededRng(7),
      ...input,
    });

  it('TOP_SEEDS gives the byes to the best seeds, also by default', () => {
    expect(byeReceivers(unwrap(place({})).placements)).toEqual(['team1', 'team2']);
    expect(byeReceivers(unwrap(place({ byePolicy: ByePolicy.TOP_SEEDS })).placements)).toEqual(['team1', 'team2']);
  });

  it('TOP_SEEDS keeps the byes on the best seeds under random placement', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const placement = unwrap(place({ strategy: SeedingStrategy.RANDOM, rng: createSeededRng(seed) }));
      expect(byeReceivers(placement.placements)).toEqual(['team1', 'team2']);
    }
  });

  it('RANDOM draws the receivers reproducibly', () => {
    const draw = (seed: number) =>
      byeReceivers(unwrap(place({ byePolicy: ByePolicy.RANDOM, rng: createSeededRng(seed) })).placements);
    expect(draw(11)).toEqual(draw(11));
    expect(draw(11)).toHaveLength(2);
    const outcomes = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((seed) => draw(seed).join()));
    expect(outcomes.size).toBeGreaterThan(1);
  });

  it('MANUAL gives the byes to the chosen teams in every automatic placement', () => {
    for (const strategy of [SeedingStrategy.STANDARD_SEEDED, SeedingStrategy.RANDOM, SeedingStrategy.CROSS_GROUP]) {
      const placement = unwrap(place({ strategy, byePolicy: ByePolicy.MANUAL, byeTeamIds: ['team5', 'team6'] }));
      expect(byeReceivers(placement.placements)).toEqual(['team5', 'team6']);
      expect(placement.placements.filter((p) => p.qualifier)).toHaveLength(6);
    }
  });

  it('MANUAL needs exactly one qualifying team per bye', () => {
    expect(place({ byePolicy: ByePolicy.MANUAL }).ok).toBe(false);
    expect(place({ byePolicy: ByePolicy.MANUAL, byeTeamIds: ['team1'] }).ok).toBe(false);
    expect(place({ byePolicy: ByePolicy.MANUAL, byeTeamIds: ['team1', 'team1'] }).ok).toBe(false);
    expect(place({ byePolicy: ByePolicy.MANUAL, byeTeamIds: ['team1', 'nobody'] }).ok).toBe(false);
  });

  it('is ignored when the bracket is full', () => {
    const placement = place({ qualifiers: qualifiers(8), byePolicy: ByePolicy.MANUAL });
    expect(placement.ok).toBe(true);
  });
});

describe('winner propagation', () => {
  it('advances a winner into the slot its pairing feeds', () => {
    const bracket = activate(8, qualifiers(8));
    const sourceSlot = slotsInRound(bracket, 1)[0];
    const winnerTeamId = sourceSlot?.teamId as string;

    const next = unwrap(propagateWinner(bracket, sourceSlot?.id as string, winnerTeamId));
    const target = findSlot(next, sourceSlot?.feedsIntoSlotId as string);
    expect(target?.teamId).toBe(winnerTeamId);
  });

  it('carries a winner from quarter final to semi final to final to champion', () => {
    let bracket = activate(8, qualifiers(8));

    // Round 1: the occupant of the lower slot index always wins.
    for (let round = 1; round <= bracket.roundCount; round += 1) {
      for (const sourceId of matchSourceSlots(bracket, round)) {
        const slot = findSlot(bracket, sourceId);
        const winner = slot?.teamId;
        if (winner == null) continue;
        bracket = unwrap(propagateWinner(bracket, sourceId, winner));
      }
    }

    const champion = resolveChampion(bracket);
    expect(champion?.championTeamId).toBe('team1');
    expect(champion?.runnerUpTeamId).toBeTruthy();
  });

  it('rejects propagating a team that did not contest the pairing', () => {
    const bracket = activate(8, qualifiers(8));
    const sourceSlot = slotsInRound(bracket, 1)[0];
    const result = propagateWinner(bracket, sourceSlot?.id as string, 'team7');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_STATE');
  });

  it('is idempotent when the same winner is propagated twice', () => {
    const bracket = activate(8, qualifiers(8));
    const sourceSlot = slotsInRound(bracket, 1)[0];
    const winner = sourceSlot?.teamId as string;

    const once = unwrap(propagateWinner(bracket, sourceSlot?.id as string, winner));
    const twice = unwrap(propagateWinner(once, sourceSlot?.id as string, winner));
    expect(twice).toEqual(once);
  });

  it('refuses to overwrite a slot with a different winner', () => {
    const bracket = activate(8, qualifiers(8));
    const slots = slotsInRound(bracket, 1);
    const first = slots[0];
    const second = slots[1];

    const once = unwrap(propagateWinner(bracket, first?.id as string, first?.teamId as string));
    // The sibling slot feeds the same target, which is now occupied.
    const result = propagateWinner(once, second?.id as string, second?.teamId as string);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SLOT_ALREADY_RESOLVED');
  });

  it('blocks propagation when there is no winner', () => {
    const bracket = activate(8, qualifiers(8));
    const sourceSlot = slotsInRound(bracket, 1)[0];
    const result = propagateWinner(bracket, sourceSlot?.id as string, null);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('PROPAGATION_BLOCKED');
  });

  it('reports an unknown slot', () => {
    const bracket = activate(8, qualifiers(8));
    const result = propagateWinner(bracket, 'nope', 'team1');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
  });

  it('does not mutate the bracket it is given', () => {
    const bracket = activate(8, qualifiers(8));
    const before = JSON.stringify(bracket);
    const sourceSlot = slotsInRound(bracket, 1)[0];
    unwrap(propagateWinner(bracket, sourceSlot?.id as string, sourceSlot?.teamId as string));
    expect(JSON.stringify(bracket)).toBe(before);
  });
});

describe('champion resolution', () => {
  it('resolves a bracket of two after a single match', () => {
    let bracket = activate(2, qualifiers(2, 2));
    const finalSlot = slotsInRound(bracket, 1)[0];
    bracket = unwrap(propagateWinner(bracket, finalSlot?.id as string, 'team1'));

    const champion = resolveChampion(bracket);
    expect(champion?.championTeamId).toBe('team1');
    expect(champion?.runnerUpTeamId).toBe('team2');
  });

  it('returns null while the final is unresolved', () => {
    const bracket = activate(8, qualifiers(8));
    expect(resolveChampion(bracket)).toBeNull();
  });
});

describe('third place match', () => {
  it('creates two LOSER_OF slots outside the main tree', () => {
    const bracket = buildBracket(8, true);
    const thirdPlace = bracket.slots.filter((slot) => slot.section === BracketSection.THIRD_PLACE);

    expect(thirdPlace).toHaveLength(2);
    for (const slot of thirdPlace) expect(slot.sourceType).toBe('LOSER_OF');

    // The main tree still has exactly one terminal slot.
    const terminal = bracket.slots.filter(
      (slot) => slot.section === BracketSection.MAIN && slot.feedsIntoSlotId === null,
    );
    expect(terminal).toHaveLength(1);
  });

  it('records the third place winner', () => {
    let bracket = buildBracket(8, true);
    bracket = unwrap(seedThirdPlaceFixture(bracket, ['team3', 'team4']));
    bracket = unwrap(setThirdPlaceWinner(bracket, 'team3'));

    const thirdPlaceWinner = bracket.slots.find(
      (slot) => slot.section === BracketSection.THIRD_PLACE && slot.sourceRef?.['isWinner'] === true,
    );
    expect(thirdPlaceWinner?.teamId).toBe('team3');
  });

  it('refuses a third place fixture in a bracket of two', () => {
    const result = generateBracketStructure(2, { thirdPlaceMatch: true });
    expect(result.ok).toBe(false);
  });
});

describe('recomputation from raw matches', () => {
  it('reproduces materialised occupancy exactly', () => {
    const participants = qualifiers(8);
    const structure = buildBracket(8);
    const placement = unwrap(
      placeParticipants({
        qualifiers: participants,
        size: 8,
        strategy: SeedingStrategy.STANDARD_SEEDED,
      }),
    );

    let live = unwrap(activateBracket(structure, placement.placements));

    const refs: { match: import('../src/index.js').Match; sourceSlotId: string }[] = [];
    for (let round = 1; round <= live.roundCount; round += 1) {
      for (const sourceId of matchSourceSlots(live, round)) {
        const slot = findSlot(live, sourceId);
        const winner = slot?.teamId;
        if (winner == null) continue;
        const sibling = live.slots.find(
          (candidate) =>
            candidate.feedsIntoSlotId === slot?.feedsIntoSlotId && candidate.id !== sourceId,
        );
        refs.push({
          match: {
            id: `k-${sourceId}`,
            stageId: 'ko',
            bracketSlotId: sourceId,
            roundNumber: round,
            roundLabel: `Round ${round}`,
            homeTeamId: winner,
            awayTeamId: sibling?.teamId ?? null,
            status: 'COMPLETED',
            resultType: 'NORMAL',
            winnerTeamId: winner,
            sets: [],
            scoringRules: structureScoringStub(),
          },
          sourceSlotId: sourceId,
        });
        live = unwrap(propagateWinner(live, sourceId, winner));
      }
    }

    const rebuilt = unwrap(recomputeBracket(structure, placement.placements, refs));
    expect(occupancyMatches(rebuilt, live)).toBe(true);
    expect(resolveChampion(rebuilt)?.championTeamId).toBe(
      resolveChampion(live)?.championTeamId,
    );
  });
});

function structureScoringStub() {
  return {
    bestOf: 3,
    pointsToWin: 21,
    winBy: 2,
    maxPoints: 30,
    decidingSetRules: null,
    walkoverPolicy: 'CREDIT_MINIMUM_WIN',
    retirementPolicy: 'KEEP_PLAYED_SETS',
  } as const;
}

describe('property: bracket invariants hold at every legal size', () => {
  it('always has size - 1 matches and one terminal slot', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), (exponent) => {
        const size = 2 ** exponent;
        const bracket = buildBracket(size);

        const matchCount = bracket.rounds
          .filter((round) => round.hasMatches && round.section === BracketSection.MAIN)
          .reduce((total, round) => total + round.slotCount / 2, 0);

        const terminal = bracket.slots.filter(
          (slot) => slot.section === BracketSection.MAIN && slot.feedsIntoSlotId === null,
        );

        return matchCount === size - 1 && terminal.length === 1;
      }),
    );
  });

  it('places any legal qualifier count without duplication', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 32 }), (count) => {
        const sizing = calculateBracketSize(count, BracketSizePolicy.NEXT_POWER_OF_TWO);
        if (!sizing.ok) return false;

        const bracket = activate(sizing.value.size, qualifiers(count));
        const placed = slotsInRound(bracket, 1)
          .map((slot) => slot.teamId)
          .filter((id): id is string => id !== null);

        return placed.length === count && new Set(placed).size === count;
      }),
    );
  });
});

describe('placement guards', () => {
  it('refuses more qualifiers than the bracket holds', () => {
    const result = placeParticipants({
      qualifiers: qualifiers(9),
      size: 8,
      strategy: SeedingStrategy.STANDARD_SEEDED,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_SIZE');
  });

  it('refuses a placement that does not cover round one', () => {
    const bracket = buildBracket(8);
    const short: SeedPlacement[] = [{ slotIndex: 1, seedNumber: 1, qualifier: null }];
    const result = activateBracket(bracket, short);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_BRACKET_STATE');
  });
});
