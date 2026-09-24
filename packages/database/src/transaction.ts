import { eq, sql } from 'drizzle-orm';
import type { Database } from './connection.js';
import { matches } from './schema.js';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export function withTransaction<T>(
  database: Database,
  operation: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  return database.transaction(operation);
}

/** Locks the match aggregate root for a write transaction. */
export async function lockMatchById(transaction: Transaction, matchId: string) {
  const rows = await transaction
    .select()
    .from(matches)
    .where(eq(matches.id, matchId))
    .for('update');

  return rows[0];
}

/** Acquires a transaction-scoped lock for serial allocation within an ownership scope. */
export async function lockConfigurationScope(
  transaction: Transaction,
  tournamentId: string,
  categoryId: string | null,
): Promise<void> {
  const scope = `${tournamentId}:${categoryId ?? 'default'}`;
  await transaction.execute(sql`select pg_advisory_xact_lock(hashtextextended(${scope}, 0))`);
}
