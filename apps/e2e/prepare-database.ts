import { ensureDatabaseExists, migrateDatabase } from './global-setup.js';

/**
 * Run before Playwright itself starts (`pretest:e2e`, invoked automatically by npm
 * when `test:e2e` runs) — see the comment on `globalSetup` in `global-setup.ts` for
 * why this cannot wait until Playwright's own `globalSetup` hook to do it.
 */
await ensureDatabaseExists();
await migrateDatabase();
