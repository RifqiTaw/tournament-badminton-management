import { asc, eq } from 'drizzle-orm';
import type { Match } from '@tournament/domain';
import type { Database } from '../connection.js';
import {
  matchFromPersistence,
  matchToPersistence,
  type MatchPersistenceContext,
} from '../mappers/match.js';
import { bracketSlots, matches, matchSets } from '../schema.js';

export async function saveMatch(
  database: Database,
  match: Match,
  context: MatchPersistenceContext,
): Promise<void> {
  const records = matchToPersistence(match, context);
  await database.transaction(async (transaction) => {
    await transaction.insert(matches).values(records.match);
    if (records.sets.length > 0) {
      await transaction.insert(matchSets).values([...records.sets]);
    }
  });
}

export async function loadMatch(
  database: Database,
  matchId: string,
): Promise<Match | undefined> {
  const matchRows = await database.select().from(matches).where(eq(matches.id, matchId));
  const matchRow = matchRows[0];
  if (matchRow === undefined) return undefined;

  const setRows = await database
    .select()
    .from(matchSets)
    .where(eq(matchSets.matchId, matchId))
    .orderBy(asc(matchSets.setNumber));

  let structuralSlotKey: string | undefined;
  if (matchRow.bracketSlotId !== null) {
    const slots = await database
      .select({ structuralKey: bracketSlots.structuralKey })
      .from(bracketSlots)
      .where(eq(bracketSlots.id, matchRow.bracketSlotId));
    structuralSlotKey = slots[0]?.structuralKey;
    if (structuralSlotKey === undefined) {
      throw new Error(`Bracket slot ${matchRow.bracketSlotId} was not loaded`);
    }
  }

  return matchFromPersistence(matchRow, setRows, structuralSlotKey);
}
