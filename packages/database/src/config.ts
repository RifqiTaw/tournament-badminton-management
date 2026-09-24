const LOCAL_DATABASE_URL = 'postgresql://tournament:tournament@localhost:5434/tournament';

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
