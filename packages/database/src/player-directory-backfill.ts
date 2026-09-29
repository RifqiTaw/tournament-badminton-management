import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

const BACKFILL_FILE = fileURLToPath(new URL('../migrations/0008_player_directory_backfill.sql', import.meta.url));

/** The idempotent statements of migration 0008, split exactly as the migrator splits them. */
export function playerDirectoryBackfillStatements(): string[] {
  return readFileSync(BACKFILL_FILE, 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.replace(/--.*$/gm, '').trim().length > 0);
}

/** Re-applies the 0008 backfill in one transaction. Safe to run any number of times. */
export async function applyPlayerDirectoryBackfill(client: Sql): Promise<number> {
  const statements = playerDirectoryBackfillStatements();
  await client.begin(async (transaction) => {
    for (const statement of statements) await transaction.unsafe(statement);
  });
  return statements.length;
}
