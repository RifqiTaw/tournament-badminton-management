import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { databaseUrl } from './config.js';

const MIGRATION_LOCK_KEY = 727_001;

/**
 * Applies pending migrations. Resolved relative to this module's own URL, so it works both
 * from this package's dist/ and from a bundle that ships the migrations folder beside it.
 * The advisory lock keeps concurrently starting app processes from racing each other.
 */
export async function runMigrations(
  url: string = databaseUrl(),
  migrationsFolder: string = fileURLToPath(new URL('../migrations', import.meta.url)),
): Promise<void> {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await client`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end();
  }
}
