import { asc, eq } from 'drizzle-orm';
import type { Bracket } from '@tournament/domain';
import type { Database } from '../connection.js';
import {
  bracketFromPersistence,
  bracketToPersistence,
  type BracketPersistenceContext,
} from '../mappers/bracket.js';
import { bracketRounds, brackets, bracketSlots } from '../schema.js';

export async function saveBracket(
  database: Database,
  bracket: Bracket,
  context: BracketPersistenceContext,
): Promise<void> {
  const records = bracketToPersistence(bracket, context);
  await database.transaction(async (transaction) => {
    await transaction.insert(brackets).values(records.bracket);
    await transaction.insert(bracketRounds).values([...records.rounds]);
    await transaction.insert(bracketSlots).values([...records.slots]);
  });
}

export async function loadBracket(
  database: Database,
  bracketId: string,
): Promise<Bracket | undefined> {
  const bracketRows = await database.select().from(brackets).where(eq(brackets.id, bracketId));
  const bracketRow = bracketRows[0];
  if (bracketRow === undefined) return undefined;

  const [roundRows, slotRows] = await Promise.all([
    database
      .select()
      .from(bracketRounds)
      .where(eq(bracketRounds.bracketId, bracketId))
      .orderBy(asc(bracketRounds.roundNumber), asc(bracketRounds.section)),
    database
      .select()
      .from(bracketSlots)
      .where(eq(bracketSlots.bracketId, bracketId))
      .orderBy(asc(bracketSlots.slotIndex)),
  ]);

  return bracketFromPersistence(bracketRow, roundRows, slotRows);
}
