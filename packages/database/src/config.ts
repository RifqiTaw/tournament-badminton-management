import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';

// The monorepo keeps a single .env at the repo root; npm workspace scripts (and
// drizzle-kit, invoked directly) run with the workspace package as cwd, so the
// default dotenv lookup never finds it. Resolve the path explicitly instead.
loadDotenv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') });

const LOCAL_DATABASE_URL = 'postgresql://tournament:tournament@localhost:5436/tournament';

export function databaseUrl(environment: NodeJS.ProcessEnv = process.env): string {
  const value = environment.DATABASE_URL ?? LOCAL_DATABASE_URL;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL must use the postgresql:// or postgres:// protocol');
  }

  return value;
}

export function testDatabaseUrl(environment: NodeJS.ProcessEnv = process.env): string {
  if (environment.TEST_DATABASE_URL !== undefined) {
    return databaseUrl({ ...environment, DATABASE_URL: environment.TEST_DATABASE_URL });
  }

  const value = new URL(databaseUrl(environment));
  value.pathname = '/tournament_test';
  return value.toString();
}
