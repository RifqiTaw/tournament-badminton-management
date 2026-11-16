import { ByePolicy, SeedingStrategy } from '../config/tournament-configuration.js';
import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { isPowerOfTwo } from '../support/collections.js';
import type { SeededRng } from '../support/seeded-rng.js';
import type { Qualifier } from '../qualification/resolve.js';

/**
 * Seeded placement (knockout-rules.md §3.4, §3.5).
 */

/**
 * The standard bracket ordering: the seed occupying each slot position, so that
 * seed 1 and seed 2 can only meet in the final.
 *
 *   size 2:  [1, 2]
 *   size 4:  [1, 4, 3, 2]
 *   size 8:  [1, 8, 5, 4, 3, 6, 7, 2]
 *   size 16: [1, 16, 9, 8, 5, 12, 13, 4, 3, 14, 11, 6, 7, 10, 15, 2]
 *
 * Construction: each seed `s` at position `i` in the ordering for `n` expands into
 * the pair `(s, 2n+1-s)` when `i` is even and `(2n+1-s, s)` when `i` is odd. The
 * alternation is what reproduces the documented orderings exactly; a uniform
 * expansion produces a valid but differently-arranged bracket.
 */
export function standardSeedOrder(size: number): Result<number[], DomainError> {
  if (!isPowerOfTwo(size) || size < 2) {
    return err(
      domainError(
        DomainErrorCode.INVALID_BRACKET_SIZE,
        `Ukuran bagan harus 2/4/8/16/…, bukan ${size}`,
        { size },
      ),
    );
  }

  let order = [1, 2];
  while (order.length < size) {
    const doubled = order.length * 2;
    const next: number[] = [];
    for (const [index, seed] of order.entries()) {
      const partner = doubled + 1 - seed;
      if (index % 2 === 0) {
        next.push(seed, partner);
      } else {
        next.push(partner, seed);
      }
    }
    order = next;
  }

  return ok(order);
}

/** A seed assigned to a first-round slot position. `null` means the position is a bye. */
export interface SeedPlacement {
  /** 1-based slot index in round 1. */
  readonly slotIndex: number;
  /** The seed number placed here, or `null` for a bye. */
  readonly seedNumber: number | null;
  readonly qualifier: Qualifier | null;
}

export interface PlacementInput {
  readonly qualifiers: readonly Qualifier[];
  readonly size: number;
  readonly strategy: SeedingStrategy;
  readonly rng?: SeededRng;
  /** Required for MANUAL seeding: slot index -> team id. */
  readonly manualPlacement?: ReadonlyMap<number, string>;
  /**
   * Who receives the byes when the bracket has more positions than qualifiers.
   * Ignored by MANUAL seeding, where the empty positions decide it. Defaults to
   * TOP_SEEDS.
   */
  readonly byePolicy?: ByePolicy;
  /** Required for the MANUAL bye policy: exactly one team per bye. */
  readonly byeTeamIds?: readonly string[];
}

export interface PlacementResult {
  readonly placements: readonly SeedPlacement[];
  readonly warnings: readonly string[];
}

/**
 * Places qualifiers into first-round slots.
 *
 * Byes: positions beyond the qualifier count stay empty, and because the standard
 * ordering pairs position `k` with `size+1-k`, the empty ones are the opponents of
 * the first `byeCount` positions. The bye policy decides who takes those positions:
 * the top seeds (TOP_SEEDS, knockout-rules.md §3.6), teams drawn at random (RANDOM)
 * or teams the organiser picked (MANUAL); everyone else follows in seed order.
 */
export function placeParticipants(
  input: PlacementInput,
): Result<PlacementResult, DomainError> {
  const { qualifiers, size, strategy } = input;

  if (qualifiers.length > size) {
    return err(
      domainError(
        DomainErrorCode.INVALID_BRACKET_SIZE,
        `Bagan ${size} posisi tidak muat untuk ${qualifiers.length} tim lolos`,
        { size, qualifierCount: qualifiers.length },
      ),
    );
  }

  const order = standardSeedOrder(size);
  if (!order.ok) return order;
  if (strategy === SeedingStrategy.MANUAL) {
    return manualPlacement(size, qualifiers, input.manualPlacement);
  }

  const receivers = chooseByeReceivers(input, size - qualifiers.length);
  if (!receivers.ok) return receivers;
  const bySeed = (a: Qualifier, b: Qualifier) => a.seed - b.seed;
  const withBye = qualifiers.filter((q) => receivers.value.has(q.teamId)).sort(bySeed);
  const withoutBye = qualifiers.filter((q) => !receivers.value.has(q.teamId)).sort(bySeed);
  const ranked = [...withBye, ...withoutBye];

  switch (strategy) {
    case SeedingStrategy.STANDARD_SEEDED:
      return ok({ placements: byRankOrder(order.value, ranked), warnings: [] });

    case SeedingStrategy.RANDOM: {
      if (input.rng === undefined) {
        return err(
          domainError(
            DomainErrorCode.INVALID_BRACKET_STATE,
            'Penempatan acak butuh pengacak',
          ),
        );
      }
      // Shuffle who holds which seed, then place normally. The placement itself stays
      // the standard tree, so the bracket shape is unchanged and still reproducible.
      // Bye receivers are shuffled among themselves so they keep their byes.
      const shuffled = [...input.rng.shuffle(withBye), ...input.rng.shuffle(withoutBye)];
      const reseeded = shuffled.map((qualifier, index) => ({ ...qualifier, seed: index + 1 }));
      return ok({ placements: bySeedOrder(order.value, reseeded), warnings: [] });
    }

    case SeedingStrategy.CROSS_GROUP:
      return crossGroupPlacement(order.value, qualifiers, size, ranked);

    default:
      return err(
        domainError(
          DomainErrorCode.UNSUPPORTED_STRATEGY,
          `Cara penempatan bagan tidak dikenal: "${String(strategy)}"`,
          { strategy },
        ),
      );
  }
}

/** The teams that get a first-round bye under the bye policy; empty for a full bracket. */
function chooseByeReceivers(
  input: PlacementInput,
  byeCount: number,
): Result<ReadonlySet<string>, DomainError> {
  if (byeCount <= 0) return ok(new Set());
  const { qualifiers } = input;
  const policy = input.byePolicy ?? ByePolicy.TOP_SEEDS;
  switch (policy) {
    case ByePolicy.TOP_SEEDS:
      return ok(
        new Set([...qualifiers].sort((a, b) => a.seed - b.seed).slice(0, byeCount).map((q) => q.teamId)),
      );

    case ByePolicy.RANDOM: {
      if (input.rng === undefined) {
        return err(domainError(DomainErrorCode.INVALID_BRACKET_STATE, 'Bye acak butuh pengacak'));
      }
      return ok(new Set(input.rng.shuffle(qualifiers).slice(0, byeCount).map((q) => q.teamId)));
    }

    case ByePolicy.MANUAL: {
      const picked = input.byeTeamIds ?? [];
      const chosen = new Set(picked);
      const known = new Set(qualifiers.map((q) => q.teamId));
      if (picked.some((teamId) => !known.has(teamId))) {
        return err(domainError(DomainErrorCode.INVALID_BRACKET_STATE, 'Penerima bye harus tim yang lolos'));
      }
      if (chosen.size !== picked.length || chosen.size !== byeCount) {
        return err(
          domainError(
            DomainErrorCode.INVALID_BRACKET_STATE,
            `Pilih tepat ${byeCount} tim penerima bye, sekarang ${chosen.size}`,
            { byeCount, chosen: chosen.size },
          ),
        );
      }
      return ok(chosen);
    }

    default:
      return err(
        domainError(DomainErrorCode.UNSUPPORTED_STRATEGY, `Aturan bye tidak dikenal: "${String(policy)}"`, {
          policy,
        }),
      );
  }
}

/**
 * Places `ranked[k-1]` where the standard ordering puts seed `k`, keeping each team's
 * own seed number. Positions past the end of `ranked` are byes.
 */
function byRankOrder(order: readonly number[], ranked: readonly Qualifier[]): SeedPlacement[] {
  return order.map((rank, index) => {
    const qualifier = ranked[rank - 1];
    return qualifier === undefined
      ? { slotIndex: index + 1, seedNumber: null, qualifier: null }
      : { slotIndex: index + 1, seedNumber: qualifier.seed, qualifier };
  });
}

function bySeedOrder(
  order: readonly number[],
  qualifiers: readonly Qualifier[],
): SeedPlacement[] {
  const bySeed = new Map<number, Qualifier>(qualifiers.map((q) => [q.seed, q]));
  return order.map((seedNumber, index) => {
    const qualifier = bySeed.get(seedNumber);
    return qualifier === undefined
      ? { slotIndex: index + 1, seedNumber: null, qualifier: null }
      : { slotIndex: index + 1, seedNumber, qualifier };
  });
}

/**
 * Cross-group placement (knockout-rules.md §3.5).
 *
 * Group winners are placed in the standard positions of seeds 1..groupCount, then
 * each winner's first-round opponent is replaced with the runner-up of a PARTNER
 * group — groups are paired up (0 with 1, 2 with 3, ...) and swap runners-up. That
 * reproduces the documented pairing (A1 v B2, C1 v D2, B1 v A2, D1 v C2) and keeps
 * teams from the same group apart until the final.
 *
 * This applies to the regular shape: every group contributing the same ranks, and
 * exactly two teams per group. Anything else (best thirds, uneven contributions)
 * falls back to standard seeding with a same-group repair pass, which is deterministic
 * and satisfies the weaker constraint of not pairing group-mates in round one.
 */
function crossGroupPlacement(
  order: readonly number[],
  qualifiers: readonly Qualifier[],
  size: number,
  ranked: readonly Qualifier[],
): Result<PlacementResult, DomainError> {
  const groups = [...new Set(qualifiers.map((q) => q.groupId))];
  const ranks = [...new Set(qualifiers.map((q) => q.groupRank))].sort((a, b) => a - b);

  const isRegularShape =
    ranks.length === 2 &&
    ranks[0] === 1 &&
    ranks[1] === 2 &&
    groups.length % 2 === 0 &&
    qualifiers.length === groups.length * 2 &&
    qualifiers.every((q) => !q.viaBestThird) &&
    qualifiers.length === size;

  if (!isRegularShape) {
    const fallback = byRankOrder(order, ranked);
    const repaired = repairSameGroupPairings(fallback);
    return ok({
      placements: repaired.placements,
      warnings: repaired.changed
        ? ['Cross-group pairing fell back to seeded placement with same-group repair']
        : [],
    });
  }

  const winners = qualifiers.filter((q) => q.groupRank === 1);
  const runnersUp = new Map<string, Qualifier>(
    qualifiers.filter((q) => q.groupRank === 2).map((q) => [q.groupId, q]),
  );

  // Winners occupy the standard positions of seeds 1..groupCount.
  const winnerBySeed = new Map<number, Qualifier>(winners.map((q) => [q.seed, q]));
  const result: SeedPlacement[] = new Array<SeedPlacement>(size);

  for (const [index, seedNumber] of order.entries()) {
    const slotIndex = index + 1;
    const winner = winnerBySeed.get(seedNumber);
    if (winner !== undefined) {
      result[index] = { slotIndex, seedNumber: winner.seed, qualifier: winner };
    } else {
      // Filled below, once its paired winner is known.
      result[index] = { slotIndex, seedNumber: null, qualifier: null };
    }
  }

  // Pair groups: index 0 with 1, 2 with 3, ... in group order.
  const groupOrder = [...groups];
  const partnerOf = new Map<string, string>();
  for (let index = 0; index + 1 < groupOrder.length; index += 2) {
    const a = groupOrder[index] as string;
    const b = groupOrder[index + 1] as string;
    partnerOf.set(a, b);
    partnerOf.set(b, a);
  }

  // Each first-round match occupies slots (2m-1, 2m).
  for (let matchIndex = 0; matchIndex * 2 < size; matchIndex += 1) {
    const first = result[matchIndex * 2];
    const second = result[matchIndex * 2 + 1];
    if (first === undefined || second === undefined) continue;

    const winnerSide = first.qualifier !== null ? first : second;
    const emptySide = first.qualifier !== null ? second : first;

    const winnerQualifier = winnerSide.qualifier;
    if (winnerQualifier === null) continue;

    const partnerGroup = partnerOf.get(winnerQualifier.groupId);
    if (partnerGroup === undefined) continue;

    const opponent = runnersUp.get(partnerGroup);
    if (opponent === undefined) continue;

    result[emptySide.slotIndex - 1] = {
      slotIndex: emptySide.slotIndex,
      seedNumber: opponent.seed,
      qualifier: opponent,
    };
  }

  return ok({ placements: result, warnings: [] });
}

/**
 * Deterministic repair pass: swaps a first-round opponent when both sides come from
 * the same group. Used only by the irregular-shape fallback.
 */
function repairSameGroupPairings(placements: readonly SeedPlacement[]): {
  placements: SeedPlacement[];
  changed: boolean;
} {
  const result = [...placements];
  let changed = false;

  for (let matchIndex = 0; matchIndex * 2 < result.length; matchIndex += 1) {
    const a = result[matchIndex * 2];
    const b = result[matchIndex * 2 + 1];
    if (a?.qualifier == null || b?.qualifier == null) continue;
    if (a.qualifier.groupId !== b.qualifier.groupId) continue;

    // Find the first later match whose swap resolves the clash without creating one.
    for (let other = matchIndex + 1; other * 2 < result.length; other += 1) {
      const c = result[other * 2];
      const d = result[other * 2 + 1];
      if (c?.qualifier == null || d?.qualifier == null) continue;
      if (
        a.qualifier.groupId === d.qualifier.groupId ||
        c.qualifier.groupId === b.qualifier.groupId
      ) {
        continue;
      }

      result[matchIndex * 2 + 1] = { ...b, seedNumber: d.seedNumber, qualifier: d.qualifier };
      result[other * 2 + 1] = { ...d, seedNumber: b.seedNumber, qualifier: b.qualifier };
      changed = true;
      break;
    }
  }

  return { placements: result, changed };
}

function manualPlacement(
  size: number,
  qualifiers: readonly Qualifier[],
  placement: ReadonlyMap<number, string> | undefined,
): Result<PlacementResult, DomainError> {
  if (placement === undefined) {
    return err(
      domainError(
        DomainErrorCode.INVALID_BRACKET_STATE,
        'Penempatan manual butuh susunan posisi yang lengkap',
      ),
    );
  }

  const byTeamId = new Map(qualifiers.map((q) => [q.teamId, q]));
  const used = new Set<string>();
  const placements: SeedPlacement[] = [];

  for (let slotIndex = 1; slotIndex <= size; slotIndex += 1) {
    const teamId = placement.get(slotIndex);
    if (teamId === undefined) {
      placements.push({ slotIndex, seedNumber: null, qualifier: null });
      continue;
    }
    const qualifier = byTeamId.get(teamId);
    if (qualifier === undefined) {
      return err(
        domainError(
          DomainErrorCode.INVALID_BRACKET_STATE,
          `Posisi ${slotIndex} diisi tim yang tidak lolos`,
          { slotIndex, teamId },
        ),
      );
    }
    if (used.has(teamId)) {
      return err(
        domainError(
          DomainErrorCode.INVALID_BRACKET_STATE,
          `Ada tim yang ditempatkan di lebih dari satu posisi`,
          { teamId },
        ),
      );
    }
    used.add(teamId);
    placements.push({ slotIndex, seedNumber: qualifier.seed, qualifier });
  }

  if (used.size !== qualifiers.length) {
    return err(
      domainError(
        DomainErrorCode.INVALID_BRACKET_STATE,
        `Baru ${used.size} dari ${qualifiers.length} tim lolos yang ditempatkan`,
        { placed: used.size, expected: qualifiers.length },
      ),
    );
  }

  return ok({ placements, warnings: [] });
}
