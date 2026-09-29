import { createDatabase } from './connection.js';
import { applyPlayerDirectoryBackfill } from './player-directory-backfill.js';

// Re-executes the idempotent 0008 backfill after the application cutover, covering
// players/registrations an older application version wrote after the migration ran.
const connection = createDatabase();
try {
  const count = await applyPlayerDirectoryBackfill(connection.client);
  console.log(`Player directory backfill applied (${count} idempotent statements).`);
} finally {
  await connection.client.end();
}
