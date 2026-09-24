import type { Bracket, BracketRound, BracketSlot } from '@tournament/domain';
import type {
  BracketRoundRow,
  BracketRow,
  BracketSlotRow,
  bracketRounds,
  brackets,
  bracketSlots,
} from '../schema.js';

export function bracketRoundKey(round: Pick<BracketRound, 'section' | 'roundNumber'>): string {
  return `${round.section}:${round.roundNumber}`;
}

export interface BracketPersistenceContext {
  readonly bracketId: string;
  readonly stageId: string;
  readonly categoryId: string;
  readonly seedingStrategy: string;
  readonly roundIds: ReadonlyMap<string, string>;
  readonly slotIds: ReadonlyMap<string, string>;
}

export interface BracketPersistenceRecords {
  readonly bracket: typeof brackets.$inferInsert;
  readonly rounds: readonly (typeof bracketRounds.$inferInsert)[];
  readonly slots: readonly (typeof bracketSlots.$inferInsert)[];
}

function requiredId(map: ReadonlyMap<string, string>, key: string, kind: string): string {
  const id = map.get(key);
  if (id === undefined) throw new Error(`No database UUID supplied for ${kind} ${key}`);
  return id;
}

export function bracketToPersistence(
  bracket: Bracket,
  context: BracketPersistenceContext,
): BracketPersistenceRecords {
  const rounds = bracket.rounds.map((round) => ({
    id: requiredId(context.roundIds, bracketRoundKey(round), 'bracket round'),
    bracketId: context.bracketId,
    categoryId: context.categoryId,
    roundNumber: round.roundNumber,
    name: round.name,
    section: round.section,
    slotCount: round.slotCount,
    hasMatches: round.hasMatches,
  }) satisfies typeof bracketRounds.$inferInsert);

  const slots = bracket.slots.map((slot) => ({
    id: requiredId(context.slotIds, slot.id, 'bracket slot'),
    bracketId: context.bracketId,
    roundId: requiredId(
      context.roundIds,
      bracketRoundKey(slot),
      'bracket round',
    ),
    categoryId: context.categoryId,
    structuralKey: slot.id,
    slotIndex: slot.slotIndex,
    teamId: slot.teamId,
    sourceType: slot.sourceType,
    sourceRef: slot.sourceRef ?? null,
    feedsIntoSlotId:
      slot.feedsIntoSlotId === null
        ? null
        : requiredId(context.slotIds, slot.feedsIntoSlotId, 'target bracket slot'),
    isBye: slot.isBye,
    seedNumber: slot.seedNumber,
  }) satisfies typeof bracketSlots.$inferInsert);

  return {
    bracket: {
      id: context.bracketId,
      stageId: context.stageId,
      categoryId: context.categoryId,
      size: bracket.size,
      roundCount: bracket.roundCount,
      seedingStrategy: context.seedingStrategy,
      thirdPlaceMatch: bracket.thirdPlaceMatch,
    },
    rounds,
    slots,
  };
}

function roundFromRow(row: BracketRoundRow): BracketRound {
  return {
    roundNumber: row.roundNumber,
    name: row.name,
    section: row.section,
    slotCount: row.slotCount,
    hasMatches: row.hasMatches,
  };
}

function slotFromRow(
  row: BracketSlotRow,
  round: BracketRoundRow,
  structuralKeyByUuid: ReadonlyMap<string, string>,
): BracketSlot {
  const feedsIntoSlotId =
    row.feedsIntoSlotId === null ? null : structuralKeyByUuid.get(row.feedsIntoSlotId);
  if (feedsIntoSlotId === undefined) {
    throw new Error(`Target bracket slot ${row.feedsIntoSlotId} was not loaded`);
  }

  return {
    id: row.structuralKey,
    roundNumber: round.roundNumber,
    slotIndex: row.slotIndex,
    section: round.section,
    teamId: row.teamId,
    sourceType: row.sourceType,
    ...(row.sourceRef === null
      ? {}
      : { sourceRef: row.sourceRef as Readonly<Record<string, unknown>> }),
    feedsIntoSlotId,
    isBye: row.isBye,
    seedNumber: row.seedNumber,
  };
}

export function bracketFromPersistence(
  row: BracketRow,
  roundRows: readonly BracketRoundRow[],
  slotRows: readonly BracketSlotRow[],
): Bracket {
  const roundsByUuid = new Map(roundRows.map((round) => [round.id, round]));
  const structuralKeyByUuid = new Map(slotRows.map((slot) => [slot.id, slot.structuralKey]));

  return {
    size: row.size,
    roundCount: row.roundCount,
    rounds: [...roundRows]
      .sort((left, right) => left.section.localeCompare(right.section) || left.roundNumber - right.roundNumber)
      .map(roundFromRow),
    slots: [...slotRows]
      .map((slot) => {
        const round = roundsByUuid.get(slot.roundId);
        if (round === undefined) throw new Error(`Bracket round ${slot.roundId} was not loaded`);
        return slotFromRow(slot, round, structuralKeyByUuid);
      })
      .sort((left, right) => left.section.localeCompare(right.section) || left.roundNumber - right.roundNumber || left.slotIndex - right.slotIndex),
    thirdPlaceMatch: row.thirdPlaceMatch,
  };
}
