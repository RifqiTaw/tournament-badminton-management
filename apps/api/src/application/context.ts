import { createHash } from 'node:crypto';

import type { Database, DatabaseConnection } from '@tournament/database';
import { v7 as uuidv7 } from 'uuid';

import type { ApiConfig } from '../config.js';
import { noOpRealtimePublisher, withSafeRealtimePublisher, type RealtimePublisher } from './realtime-publisher.js';

/**
 * Identity only (multi-community migration, MC-6): no role travels with the
 * principal. Authority is always resolved fresh, per request, against the community
 * that owns the specific resource being acted on — see `tenant-access.ts`.
 */
export interface Principal {
  readonly id: string;
  readonly email: string;
}

export interface ApplicationContext {
  readonly config: ApiConfig;
  readonly db: Database;
  readonly connection?: DatabaseConnection;
  readonly id: () => string;
  readonly now: () => Date;
  readonly realtime: RealtimePublisher;
}

export function createApplicationContext(
  config: ApiConfig,
  database: Database,
  connection?: DatabaseConnection,
  realtime: RealtimePublisher = noOpRealtimePublisher,
): ApplicationContext {
  return {
    config,
    db: database,
    ...(connection === undefined ? {} : { connection }),
    id: uuidv7,
    now: () => new Date(),
    realtime: withSafeRealtimePublisher(realtime),
  };
}

/** See PLATFORM_OWNER_EMAILS: an empty list leaves community creation open. */
export function mayCreateCommunity(config: ApiConfig, email: string): boolean {
  return config.PLATFORM_OWNER_EMAILS.length === 0 || config.PLATFORM_OWNER_EMAILS.includes(email.toLowerCase());
}

export function hashValue(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Every `timestamp(..., { mode: 'string' })` column, once read back through Drizzle,
 * comes back as Postgres's own text output ("2026-09-24 16:52:08.808267+00": a space,
 * not "T"; "+00", not "Z") — never the original string the app wrote, because Postgres
 * stores a timestamp, not text, regardless of what format was used to insert it. A
 * driver-level fix (a custom `postgres` wire-protocol parser for the timestamp/
 * timestamptz OIDs) was tried and did not take effect for queries issued through
 * Drizzle specifically, so every DTO that echoes a timestamp column read from the
 * database must normalise it here, or it fails `isoDateTimeSchema` on the frontend.
 */
export function toIsoString(value: string): string {
  return new Date(value).toISOString();
}

export function toIsoStringOrNull(value: string | null): string | null {
  return value === null ? null : toIsoString(value);
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}
