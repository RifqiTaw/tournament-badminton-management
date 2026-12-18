import { z } from 'zod';

import { isoDateTimeSchema } from '../common/primitives.js';

/**
 * `GET /status`: how the server and the app are doing, for the person who runs the server
 * (see STATUS_VIEWER_EMAILS). Read from a phone while a tournament is on, so every part is a
 * plain number or a verdict; nothing here is tournament data.
 *
 * Parts that cannot be read on this host (no backup folder, a platform without disk or load
 * figures) are `null` rather than made up.
 */
export const serverStatusLevelSchema = z.enum(['OK', 'WARN', 'CRITICAL']);
export type ServerStatusLevel = z.infer<typeof serverStatusLevelSchema>;

export const serverStatusSchema = z.object({
  /** The worst of the parts below: what to look at first. */
  level: serverStatusLevelSchema,
  /** One line per part that is not OK, in Indonesian; empty when all is well. */
  problems: z.array(z.string()),
  checkedAt: isoDateTimeSchema,
  app: z.object({
    uptimeSeconds: z.number().int().nonnegative(),
    /** Memory this API process holds (resident set), in bytes. */
    memoryBytes: z.number().int().nonnegative(),
    nodeVersion: z.string(),
  }),
  database: z.object({
    ok: z.boolean(),
    /** Time for a trivial query, in milliseconds; null when it failed. */
    latencyMs: z.number().nonnegative().nullable(),
  }),
  server: z.object({
    cpuCount: z.number().int().positive(),
    /** One-minute load average; null on a host that has none. */
    load1: z.number().nonnegative().nullable(),
    memoryTotalBytes: z.number().int().nonnegative(),
    memoryAvailableBytes: z.number().int().nonnegative(),
    diskTotalBytes: z.number().int().nonnegative().nullable(),
    diskFreeBytes: z.number().int().nonnegative().nullable(),
    systemUptimeSeconds: z.number().int().nonnegative(),
  }),
  backup: z.object({
    /** When the newest backup file was written; null when there is none or the folder is unreadable. */
    lastAt: isoDateTimeSchema.nullable(),
    lastSizeBytes: z.number().int().nonnegative().nullable(),
    /** Whole hours since then. */
    ageHours: z.number().int().nonnegative().nullable(),
  }),
  realtime: z.object({
    /** Public pages open right now, over every tournament. */
    viewers: z.number().int().nonnegative(),
  }),
});
export type ServerStatus = z.infer<typeof serverStatusSchema>;
