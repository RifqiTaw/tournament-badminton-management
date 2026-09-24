import type { DomainError } from '../errors/domain-error.js';
import { invalidBracketState } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { isCounted } from '../standings/accumulate.js';
import { BracketSection } from '../types/enums.js';
import type { Bracket, Match, SlotId } from '../types/entities.js';
import type { SeedPlacement } from './seeding.js';
import { activateBracket, propagateWinner } from './propagation.js';
import { slotsInRound } from './bracket-structure.js';

/**
 * Rebuilding bracket occupancy from raw match results (knockout-rules.md §4.2).
 *
 * Slot occupancy is materialised for query speed but classified as DERIVED data: it
 * must always be reconstructible by replaying terminal matches in round order. This
 * function is that replay. It is used for admin corrections, and for verifying the
 * materialised state at stage completion.
 */

/**
 * Which bracket slot each match's winner flows out of.
 *
 * A knockout match sits between two feeding slots, and its winner advances into the
 * slot they both feed. `Match.bracketSlotId` names the first of that pair, which is
 * what the structure generator assigns when it creates the fixtures.
 */
export interface KnockoutMatchRef {
  readonly match: Match;
  readonly sourceSlotId: SlotId;
}

export function recomputeBracket(
  structure: Bracket,
  placements: readonly SeedPlacement[],
  matches: readonly KnockoutMatchRef[],
): Result<Bracket, DomainError> {
  // Start from a clean structure so that stale occupancy cannot survive a replay.
  const cleared: Bracket = {
    ...structure,
    slots: structure.slots.map((slot) => ({
      ...slot,
      teamId: null,
      isBye: false,
      seedNumber: null,
    })),
  };

  const activated = activateBracket(cleared, placements);
  if (!activated.ok) return activated;

  let current = activated.value;

  // Replay round by round: a later round can only resolve once its feeders have.
  const byRound = new Map<number, KnockoutMatchRef[]>();
  for (const ref of matches) {
    const slot = current.slots.find((candidate) => candidate.id === ref.sourceSlotId);
    if (slot === undefined) {
      return err(
        invalidBracketState(`Match "${ref.match.id}" references unknown slot "${ref.sourceSlotId}"`, {
          matchId: ref.match.id,
          slotId: ref.sourceSlotId,
        }),
      );
    }
    const bucket = byRound.get(slot.roundNumber);
    if (bucket) bucket.push(ref);
    else byRound.set(slot.roundNumber, [ref]);
  }

  for (let round = 1; round <= current.roundCount; round += 1) {
    const refs = byRound.get(round) ?? [];
    for (const ref of refs) {
      if (!isCounted(ref.match)) continue;
      const winnerTeamId = ref.match.winnerTeamId;
      if (winnerTeamId === null) continue;

      const slot = current.slots.find((candidate) => candidate.id === ref.sourceSlotId);
      if (slot?.section === BracketSection.THIRD_PLACE) continue;

      const propagated = propagateWinner(current, ref.sourceSlotId, winnerTeamId);
      if (!propagated.ok) return propagated;
      current = propagated.value;
    }
  }

  return ok(current);
}

/**
 * The first-round-relative source slot for each fixture of a round.
 *
 * Round `r` holds `2k` slots and therefore `k` matches; match `m` is contested between
 * slots `2m-1` and `2m`, and `2m-1` is its source slot.
 */
export function matchSourceSlots(bracket: Bracket, roundNumber: number): SlotId[] {
  const slots = slotsInRound(bracket, roundNumber);
  const sources: SlotId[] = [];
  for (let index = 0; index < slots.length; index += 2) {
    const slot = slots[index];
    if (slot !== undefined) sources.push(slot.id);
  }
  return sources;
}

/** True when two brackets have identical slot occupancy. Used to verify a cache. */
export function occupancyMatches(a: Bracket, b: Bracket): boolean {
  if (a.slots.length !== b.slots.length) return false;
  const byId = new Map(b.slots.map((slot) => [slot.id, slot]));
  return a.slots.every((slot) => {
    const other = byId.get(slot.id);
    return other !== undefined && other.teamId === slot.teamId && other.isBye === slot.isBye;
  });
}
