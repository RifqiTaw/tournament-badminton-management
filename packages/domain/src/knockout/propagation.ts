import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { invalidBracketState } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { BracketSection, SlotSourceType } from '../types/enums.js';
import type { Bracket, BracketSlot, SlotId, TeamId } from '../types/entities.js';
import type { SeedPlacement } from './seeding.js';
import { championSlot, feedingSlots, slotsInRound } from './bracket-structure.js';

/**
 * Bracket occupancy and winner propagation (knockout-rules.md §4).
 *
 * Every function here is pure: it takes a bracket and returns a NEW bracket. Nothing
 * mutates in place, nothing is persisted, nothing is broadcast. The application layer
 * decides when to write the result.
 */

function withSlots(bracket: Bracket, slots: readonly BracketSlot[]): Bracket {
  return { ...bracket, slots };
}

function replaceSlot(
  slots: readonly BracketSlot[],
  slotId: SlotId,
  update: (slot: BracketSlot) => BracketSlot,
): BracketSlot[] {
  return slots.map((slot) => (slot.id === slotId ? update(slot) : slot));
}

export function findSlot(bracket: Bracket, slotId: SlotId): BracketSlot | undefined {
  return bracket.slots.find((slot) => slot.id === slotId);
}

/**
 * Fills round 1 from a placement and cascades byes.
 *
 * A bye is a structural artefact, not a match result: no match is created and nothing
 * is recorded as a walkover, because no opponent ever existed (knockout-rules.md §2).
 * Byes resolve at activation, before any match is played, and the cascade is bounded
 * by the round count because a team advancing into round 2 may complete a round-2
 * pairing immediately.
 */
export function activateBracket(
  bracket: Bracket,
  placements: readonly SeedPlacement[],
): Result<Bracket, DomainError> {
  const firstRound = slotsInRound(bracket, 1);
  if (placements.length !== firstRound.length) {
    return err(
      invalidBracketState(
        `Placement covers ${placements.length} slots but round 1 has ${firstRound.length}`,
        { placed: placements.length, expected: firstRound.length },
      ),
    );
  }

  let slots: BracketSlot[] = [...bracket.slots];

  for (const placement of placements) {
    const target = firstRound.find((slot) => slot.slotIndex === placement.slotIndex);
    if (target === undefined) {
      return err(
        invalidBracketState(`Round 1 has no slot at index ${placement.slotIndex}`, {
          slotIndex: placement.slotIndex,
        }),
      );
    }

    const isBye = placement.qualifier === null;
    slots = replaceSlot(slots, target.id, (slot) => ({
      ...slot,
      teamId: placement.qualifier?.teamId ?? null,
      seedNumber: placement.seedNumber,
      isBye,
      sourceType: isBye ? SlotSourceType.BYE : SlotSourceType.QUALIFIER,
      ...(placement.qualifier === null
        ? {}
        : {
            sourceRef: {
              groupId: placement.qualifier.groupId,
              groupRank: placement.qualifier.groupRank,
            },
          }),
    }));
  }

  return cascadeByes(withSlots(bracket, slots));
}

/**
 * Advances every team whose opponent is a bye, repeating while the cascade produces
 * new resolutions. Bounded by the number of playing rounds.
 */
function cascadeByes(bracket: Bracket): Result<Bracket, DomainError> {
  let current = bracket;

  for (let round = 1; round <= bracket.roundCount; round += 1) {
    const slots = slotsInRound(current, round);

    for (let index = 0; index < slots.length; index += 2) {
      const first = slots[index];
      const second = slots[index + 1];
      if (first === undefined || second === undefined) continue;

      const targetId = first.feedsIntoSlotId;
      if (targetId === null) continue;

      // Both sides are byes: nobody can ever come out of this pairing, so the slot it
      // feeds is itself a bye. Marking it keeps the cascade going through sparse
      // brackets, where a team can skip more than one round.
      if (first.isBye && second.isBye) {
        current = withSlots(
          current,
          replaceSlot(current.slots, targetId, (slot) => ({ ...slot, isBye: true })),
        );
        continue;
      }

      // Exactly one side is a bye: the other advances automatically.
      let advancing: BracketSlot | null = null;
      if (first.isBye && second.teamId !== null) advancing = second;
      else if (second.isBye && first.teamId !== null) advancing = first;

      if (advancing === null) continue;
      if (advancing.feedsIntoSlotId === null) continue;

      const target = findSlot(current, advancing.feedsIntoSlotId);
      if (target === undefined) {
        return err(
          invalidBracketState(`Slot "${advancing.id}" feeds into a slot that does not exist`, {
            slotId: advancing.id,
            feedsIntoSlotId: advancing.feedsIntoSlotId,
          }),
        );
      }
      if (target.teamId !== null) continue;

      const teamId = advancing.teamId;
      current = withSlots(
        current,
        replaceSlot(current.slots, target.id, (slot) => ({
          ...slot,
          teamId,
          sourceRef: { advancedFromSlotId: advancing?.id, viaBye: true },
        })),
      );
    }
  }

  return ok(current);
}

/**
 * Writes a winner into the slot its source feeds.
 *
 * `winnerTeamId === null` models a NO_RESULT: it blocks propagation rather than
 * guessing, leaving the downstream slot empty so the stage cannot complete
 * (knockout-rules.md §4.5).
 *
 * Walkovers, retirements and disqualifications propagate identically to a normal win.
 * The bracket does not care how a match was won.
 */
export function propagateWinner(
  bracket: Bracket,
  sourceSlotId: SlotId,
  winnerTeamId: TeamId | null,
): Result<Bracket, DomainError> {
  const source = findSlot(bracket, sourceSlotId);
  if (source === undefined) {
    return err(
      domainError(DomainErrorCode.NOT_FOUND, `Bracket slot "${sourceSlotId}" was not found`, {
        sourceSlotId,
      }),
    );
  }

  if (winnerTeamId === null) {
    return err(
      domainError(
        DomainErrorCode.PROPAGATION_BLOCKED,
        `Slot "${sourceSlotId}" has no winner, so nothing can advance`,
        { sourceSlotId },
      ),
    );
  }

  // The third place fixture decides a placing, not a progression.
  if (source.section === BracketSection.THIRD_PLACE || source.feedsIntoSlotId === null) {
    return ok(bracket);
  }

  const target = findSlot(bracket, source.feedsIntoSlotId);
  if (target === undefined) {
    return err(
      invalidBracketState(`Slot "${sourceSlotId}" feeds into a slot that does not exist`, {
        sourceSlotId,
        feedsIntoSlotId: source.feedsIntoSlotId,
      }),
    );
  }

  // A winner must never propagate twice. Re-applying the same result is harmless and
  // idempotent; a different team arriving at an occupied slot is a real error, and
  // correcting a played result goes through recomputeBracket instead.
  if (target.teamId !== null) {
    if (target.teamId === winnerTeamId) return ok(bracket);
    return err(
      domainError(
        DomainErrorCode.SLOT_ALREADY_RESOLVED,
        `Slot "${target.id}" is already occupied by team "${target.teamId}"`,
        {
          slotId: target.id,
          occupiedBy: target.teamId,
          attempted: winnerTeamId,
        },
      ),
    );
  }

  const feeders = feedingSlots(bracket, target.id);
  const isLegalSource = feeders.some((slot) => slot.id === sourceSlotId);
  if (!isLegalSource) {
    return err(
      invalidBracketState(`Slot "${sourceSlotId}" does not feed slot "${target.id}"`, {
        sourceSlotId,
        targetSlotId: target.id,
      }),
    );
  }

  // The winner must actually be one of the two teams contesting the source pairing.
  const contestants = feeders.map((slot) => slot.teamId).filter((id): id is TeamId => id !== null);
  if (contestants.length > 0 && !contestants.includes(winnerTeamId)) {
    return err(
      invalidBracketState(
        `Team "${winnerTeamId}" did not contest the pairing feeding slot "${target.id}"`,
        { winnerTeamId, contestants },
      ),
    );
  }

  return ok(
    withSlots(
      bracket,
      replaceSlot(bracket.slots, target.id, (slot) => ({
        ...slot,
        teamId: winnerTeamId,
        sourceRef: { advancedFromSlotId: sourceSlotId },
      })),
    ),
  );
}

export interface ChampionResult {
  readonly championTeamId: TeamId;
  readonly runnerUpTeamId: TeamId | null;
  readonly thirdPlaceTeamId: TeamId | null;
}

/**
 * Resolves the champion: the occupant of the one main-tree slot that feeds nowhere
 * (knockout-rules.md §6). Returns `null` while the final is unresolved.
 */
export function resolveChampion(bracket: Bracket): ChampionResult | null {
  const champion = championSlot(bracket);
  if (champion === undefined || champion.teamId === null) return null;

  const finalists = feedingSlots(bracket, champion.id);
  const runnerUp =
    finalists.find((slot) => slot.teamId !== null && slot.teamId !== champion.teamId)?.teamId ??
    null;

  const thirdPlaceSlots = bracket.slots.filter(
    (slot) => slot.section === BracketSection.THIRD_PLACE,
  );
  // The third place winner is recorded by the caller via `setThirdPlace`; when it has
  // not been decided, both slots are still just the two losing semi-finalists.
  const thirdPlace =
    thirdPlaceSlots.length > 0
      ? (thirdPlaceSlots.find((slot) => slot.sourceRef?.['isWinner'] === true)?.teamId ?? null)
      : null;

  return {
    championTeamId: champion.teamId,
    runnerUpTeamId: runnerUp,
    thirdPlaceTeamId: thirdPlace,
  };
}

/** Records the winner of the third place fixture. */
export function setThirdPlaceWinner(
  bracket: Bracket,
  winnerTeamId: TeamId,
): Result<Bracket, DomainError> {
  const slots = bracket.slots.filter((slot) => slot.section === BracketSection.THIRD_PLACE);
  if (slots.length === 0) {
    return err(invalidBracketState('This bracket has no third place fixture'));
  }
  const winnerSlot = slots.find((slot) => slot.teamId === winnerTeamId);
  if (winnerSlot === undefined) {
    return err(
      invalidBracketState(`Team "${winnerTeamId}" is not in the third place fixture`, {
        winnerTeamId,
      }),
    );
  }

  return ok(
    withSlots(
      bracket,
      replaceSlot(bracket.slots, winnerSlot.id, (slot) => ({
        ...slot,
        sourceRef: { ...(slot.sourceRef ?? {}), isWinner: true },
      })),
    ),
  );
}

/** Fills the two third-place slots with the losing semi-finalists. */
export function seedThirdPlaceFixture(
  bracket: Bracket,
  losers: readonly [TeamId, TeamId],
): Result<Bracket, DomainError> {
  const slots = bracket.slots.filter((slot) => slot.section === BracketSection.THIRD_PLACE);
  if (slots.length !== 2) {
    return err(invalidBracketState('This bracket has no third place fixture'));
  }

  let next = [...bracket.slots];
  for (const [index, slot] of slots.entries()) {
    const teamId = losers[index] as TeamId;
    next = replaceSlot(next, slot.id, (existing) => ({ ...existing, teamId }));
  }
  return ok(withSlots(bracket, next));
}
