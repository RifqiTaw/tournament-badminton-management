import { BracketSizePolicy } from '../config/tournament-configuration.js';
import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { invalidBracketState } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { isPowerOfTwo, nextPowerOfTwo } from '../support/collections.js';
import { BracketSection, SlotSourceType } from '../types/enums.js';
import type { Bracket, BracketRound, BracketSlot, SlotId } from '../types/entities.js';

/**
 * Bracket construction (knockout-rules.md §1, §2).
 *
 * A bracket is a STATIC TREE OF SLOTS, wired at creation time. Every slot carries
 * `feedsIntoSlotId`, so propagation is one field write following one link rather than
 * a re-derivation of pairings. This is the core design decision of the knockout
 * engine and the reason propagation is trivially testable.
 *
 * Slot ids are structural (`r2s1`, `tp-s1`) rather than generated. They are
 * deterministic, which keeps the engine free of id generation (ADR-020); the
 * application layer maps them onto database identifiers when it persists the bracket.
 */

export interface BracketSizing {
  readonly qualifierCount: number;
  readonly size: number;
  readonly byeCount: number;
  readonly roundCount: number;
}

/**
 * Bracket size for a qualifier count.
 *
 * `NEXT_POWER_OF_TWO` rounds up and turns the shortfall into byes for the top seeds
 * (ADR-008). `EXACT` insists the count already be a power of two.
 */
export function calculateBracketSize(
  qualifierCount: number,
  policy: BracketSizePolicy,
): Result<BracketSizing, DomainError> {
  if (!Number.isInteger(qualifierCount) || qualifierCount < 2) {
    return err(
      domainError(
        DomainErrorCode.INSUFFICIENT_QUALIFIERS,
        `A bracket needs at least 2 qualifiers, received ${qualifierCount}`,
        { qualifierCount },
      ),
    );
  }

  if (policy === BracketSizePolicy.PRELIMINARY_ROUND) {
    return err(
      domainError(
        DomainErrorCode.UNSUPPORTED_STRATEGY,
        'PRELIMINARY_ROUND bracket sizing is a reserved extension point and is not implemented in V1',
        { policy },
      ),
    );
  }

  if (policy === BracketSizePolicy.EXACT) {
    if (!isPowerOfTwo(qualifierCount)) {
      return err(
        domainError(
          DomainErrorCode.INVALID_BRACKET_SIZE,
          `EXACT sizing requires a power-of-two qualifier count, received ${qualifierCount}`,
          { qualifierCount },
        ),
      );
    }
    return ok({
      qualifierCount,
      size: qualifierCount,
      byeCount: 0,
      roundCount: Math.log2(qualifierCount),
    });
  }

  const size = nextPowerOfTwo(qualifierCount);
  return ok({
    qualifierCount,
    size,
    byeCount: size - qualifierCount,
    roundCount: Math.log2(size),
  });
}

/** Round names derived from how many teams enter the round. Overridable by the caller. */
export function roundName(slotCount: number): string {
  switch (slotCount) {
    case 1:
      return 'Champion';
    case 2:
      return 'Final';
    case 4:
      return 'Semi Final';
    case 8:
      return 'Quarter Final';
    default:
      return `Round of ${slotCount}`;
  }
}

export function mainSlotId(roundNumber: number, slotIndex: number): SlotId {
  return `r${roundNumber}s${slotIndex}`;
}

export function thirdPlaceSlotId(slotIndex: number): SlotId {
  return `tp-s${slotIndex}`;
}

/**
 * Builds the empty tree: every round, every slot, every slot-to-slot link.
 *
 * Rounds run 1..`roundCount`, each holding `size / 2^(roundNumber - 1)` slots, plus a
 * terminal champion round holding exactly one slot. That terminal slot is the single
 * slot in the main tree with `feedsIntoSlotId === null`, which is what makes
 * "champion = the winner of the match whose slot feeds nowhere" well defined
 * (knockout-rules.md §6).
 */
export function generateBracketStructure(
  size: number,
  options: { readonly thirdPlaceMatch: boolean },
): Result<Bracket, DomainError> {
  if (!isPowerOfTwo(size) || size < 2) {
    return err(
      domainError(
        DomainErrorCode.INVALID_BRACKET_SIZE,
        `Bracket size must be a power of two and at least 2, received ${size}`,
        { size },
      ),
    );
  }

  const roundCount = Math.log2(size);
  const rounds: BracketRound[] = [];
  const slots: BracketSlot[] = [];

  // Playing rounds plus the terminal champion round.
  for (let roundNumber = 1; roundNumber <= roundCount + 1; roundNumber += 1) {
    const slotCount = size / 2 ** (roundNumber - 1);
    const isChampionRound = roundNumber === roundCount + 1;

    rounds.push({
      roundNumber,
      name: roundName(slotCount),
      section: BracketSection.MAIN,
      slotCount,
      hasMatches: !isChampionRound,
    });

    for (let slotIndex = 1; slotIndex <= slotCount; slotIndex += 1) {
      slots.push({
        id: mainSlotId(roundNumber, slotIndex),
        roundNumber,
        slotIndex,
        section: BracketSection.MAIN,
        teamId: null,
        sourceType: roundNumber === 1 ? SlotSourceType.QUALIFIER : SlotSourceType.WINNER_OF,
        // Two slots feed into each slot of the next round: slots 2k-1 and 2k feed k.
        feedsIntoSlotId: isChampionRound
          ? null
          : mainSlotId(roundNumber + 1, Math.ceil(slotIndex / 2)),
        isBye: false,
        seedNumber: null,
      });
    }
  }

  if (options.thirdPlaceMatch) {
    if (roundCount < 2) {
      return err(
        invalidBracketState(
          'A third place match requires at least two playing rounds (a bracket of 4 or larger)',
          { size },
        ),
      );
    }

    // Fed by the losers of the two semi finals. Kept in its own section so that the
    // main tree keeps exactly one terminal slot.
    const semiFinalRound = roundCount - 1;
    for (let slotIndex = 1; slotIndex <= 2; slotIndex += 1) {
      slots.push({
        id: thirdPlaceSlotId(slotIndex),
        roundNumber: roundCount,
        slotIndex,
        section: BracketSection.THIRD_PLACE,
        teamId: null,
        sourceType: SlotSourceType.LOSER_OF,
        sourceRef: { feedsFromRound: semiFinalRound, feedsFromSlotIndex: slotIndex },
        feedsIntoSlotId: null,
        isBye: false,
        seedNumber: null,
      });
    }

    rounds.push({
      roundNumber: roundCount,
      name: 'Third Place',
      section: BracketSection.THIRD_PLACE,
      slotCount: 2,
      hasMatches: true,
    });
  }

  return ok({
    size,
    roundCount,
    rounds,
    slots,
    thirdPlaceMatch: options.thirdPlaceMatch,
  });
}

/** The champion slot: the one slot in the main tree that feeds nowhere. */
export function championSlot(bracket: Bracket): BracketSlot | undefined {
  return bracket.slots.find(
    (slot) => slot.section === BracketSection.MAIN && slot.feedsIntoSlotId === null,
  );
}

/** The two slots that feed a given slot, in order. */
export function feedingSlots(bracket: Bracket, slotId: SlotId): BracketSlot[] {
  return bracket.slots.filter((slot) => slot.feedsIntoSlotId === slotId);
}

/** Slots belonging to one round of one section, ordered by slot index. */
export function slotsInRound(
  bracket: Bracket,
  roundNumber: number,
  section: BracketSection = BracketSection.MAIN,
): BracketSlot[] {
  return bracket.slots
    .filter((slot) => slot.roundNumber === roundNumber && slot.section === section)
    .sort((a, b) => a.slotIndex - b.slotIndex);
}
