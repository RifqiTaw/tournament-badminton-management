import { execSync } from 'node:child_process';

function run(command) {
  execSync(command, { stdio: 'inherit' });
}

run('npm run build');

// A fresh `npm install` (e.g. following this repo's own "Getting Started") runs before
// the local database is up, so a missing/unreachable DATABASE_URL here must not fail
// the whole install. Hosts that need migrations to run automatically (no shell access)
// are expected to have DATABASE_URL pointed at a reachable database before installing.
try {
  run('npm run db:migrate --workspace @tournament/database');
} catch {
  console.warn('\n[postinstall] Skipped: could not reach the database to run migrations.');
  console.warn('[postinstall] Once DATABASE_URL is set and the database is reachable, run: npm run db:migrate\n');
}
