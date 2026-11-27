import { matches, type Transaction } from '@tournament/database';
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';

import type { ApplicationContext, Principal } from '../context.js';
import { writeAudit } from '../persistence.js';

/**
 * What can still be deleted from an imported category: not started, so no result,
 * score or scorer depends on it. A cancelled match goes too (it is only clutter).
 */
export const REMOVABLE_STATUSES = ['SCHEDULED', 'READY', 'CANCELLED'] as const;

/**
 * Deletes imported matches that have not started: a wrong or superseded row of an
 * earlier file. The rows are locked and re-checked here, so a match that started a
 * moment ago is skipped, never deleted. A call to a court goes with the match.
 * Returns the matches actually deleted.
 */
export async function removeUnstartedImported(
  context: ApplicationContext,
  transaction: Transaction,
  actor: Principal,
  ids: readonly string[],
  reason: string,
  requestId?: string,
) {
  if (ids.length === 0) return [];
  const rows = await transaction
    .select()
    .from(matches)
    .where(and(
      inArray(matches.id, [...ids]),
      isNotNull(matches.externalRef),
      eq(matches.kind, 'SINGLE'),
      inArray(matches.status, [...REMOVABLE_STATUSES]),
    ))
    .orderBy(asc(matches.id))
    .for('update');
  for (const row of rows) {
    await writeAudit(context, transaction, actor, {
      action: 'REMOVE_IMPORTED',
      entityType: 'MATCH',
      entityId: row.id,
      tournamentId: row.tournamentId,
      categoryId: row.categoryId,
      beforeState: {
        externalRef: row.externalRef,
        status: row.status,
        roundLabel: row.roundLabel,
        homeTeamId: row.homeTeamId,
        awayTeamId: row.awayTeamId,
        scheduledAt: row.scheduledAt,
        courtId: row.courtId,
        calledAt: row.calledAt,
      },
      reason,
      requestId,
    });
  }
  if (rows.length > 0) await transaction.delete(matches).where(inArray(matches.id, rows.map((row) => row.id)));
  return rows;
}

/**
 * Tells watching screens that matches are gone. A deleted match has no row to publish
 * a match event from, so the categories and tournaments they belonged to change instead.
 */
export async function publishRemoved(context: ApplicationContext, rows: readonly { categoryId: string; tournamentId: string }[]) {
  for (const categoryId of new Set(rows.map((row) => row.categoryId))) await context.realtime.categoryChanged(categoryId);
  for (const tournamentId of new Set(rows.map((row) => row.tournamentId))) await context.realtime.tournamentChanged(tournamentId);
}
