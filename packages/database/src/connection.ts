import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { databaseUrl } from './config.js';
import * as schema from './schema.js';

export function createDatabase(url = databaseUrl()) {
  const client = postgres(url, { max: 10 });
  return {
    client,
    db: drizzle(client, { schema }),
  };
}

export type DatabaseConnection = ReturnType<typeof createDatabase>;
export type Database = DatabaseConnection['db'];
