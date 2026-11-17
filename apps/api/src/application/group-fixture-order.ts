import { groups, matches, type Transaction } from '@tournament/database';
import { and, eq, ne } from 'drizzle-orm';

/**
 * Numbers a group stage's fixtures in play order; a tie's rubbers share its number.
 *
 * Without an explicit order, fixtures go round by round across all groups (round 1
 * of every group, then round 2, …). Numbering group by group instead put a group's
 * round 1 and round 2 side by side, and auto-scheduling — which follows these
 * numbers — then booked one team on two courts at once.
 */
export async function renumberGroupFixtures(transaction: Transaction, stageId: string, now: string, order?: readonly string[]) {
  const rows = await transaction
    .select({ id: matches.id, roundNumber: matches.roundNumber, matchNumber: matches.matchNumber, groupOrder: groups.displayOrder })
    .from(matches)
    .innerJoin(groups, eq(groups.id, matches.groupId))
    .where(and(eq(matches.stageId, stageId), ne(matches.kind, 'RUBBER')));
  if (rows.length === 0) return;
  const ordered = order === undefined
    ? [...rows].sort((a, b) => a.roundNumber - b.roundNumber || a.groupOrder - b.groupOrder || a.matchNumber - b.matchNumber)
    : order.map((id) => rows.find((row) => row.id === id)!);
  const first = Math.min(...rows.map((row) => row.matchNumber));
  for (const [index, row] of ordered.entries()) {
    const matchNumber = first + index;
    if (row.matchNumber === matchNumber) continue;
    await transaction.update(matches).set({ matchNumber, updatedAt: now }).where(eq(matches.id, row.id));
    await transaction.update(matches).set({ matchNumber }).where(eq(matches.parentMatchId, row.id));
  }
}
