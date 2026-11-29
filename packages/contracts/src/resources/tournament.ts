import { z } from 'zod';
import {
  countSchema,
  drawSeedSchema,
  entityIdSchema,
  isoDateSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
  reasonSchema,
  slugSchema,
} from '../common/primitives.js';
import { courtStatusSchema, tournamentStatusSchema } from '../enums.js';

/** Minutes a scheduled match is assumed to keep its court busy (court clash checks). */
export const matchDurationMinutesSchema = positiveIntSchema.min(5).max(240);

/**
 * Tournament resources (api-design.md §5.1).
 *
 * `Tournament` is an API- and database-level entity: the engine has no tournament
 * type, because a tournament is a container for identity, courts and scheduling
 * rather than something the rules operate on (domain-model.md §3.1).
 */

// ---------------------------------------------------------------------------
// Court
// ---------------------------------------------------------------------------

export const courtSchema = z.object({
  id: entityIdSchema,
  name: nonEmptyTextSchema,
  displayOrder: countSchema,
  status: courtStatusSchema,
});
export type Court = z.infer<typeof courtSchema>;

export const createCourtRequestSchema = z.object({
  name: nonEmptyTextSchema.max(60),
  displayOrder: countSchema.optional(),
});
export type CreateCourtRequest = z.infer<typeof createCourtRequestSchema>;

export const updateCourtRequestSchema = z
  .object({
    name: nonEmptyTextSchema.max(60).optional(),
    displayOrder: countSchema.optional(),
    status: courtStatusSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Isi minimal satu data',
  });
export type UpdateCourtRequest = z.infer<typeof updateCourtRequestSchema>;

// ---------------------------------------------------------------------------
// Tournament
// ---------------------------------------------------------------------------

/** The Indonesian time zones an organiser picks from, as IANA names. */
export const TOURNAMENT_TIME_ZONES = [
  { id: 'Asia/Jakarta', label: 'WIB (Asia/Jakarta, UTC+7)' },
  { id: 'Asia/Makassar', label: 'WITA (Asia/Makassar, UTC+8)' },
  { id: 'Asia/Jayapura', label: 'WIT (Asia/Jayapura, UTC+9)' },
] as const;

const TIME_ZONE_ALIASES: Record<string, string> = {
  WIB: 'Asia/Jakarta',
  WITA: 'Asia/Makassar',
  WIT: 'Asia/Jayapura',
};

const isKnownTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/**
 * A time zone usable for formatting: the stored value when the platform knows it, the
 * IANA name behind "WIB"/"WITA"/"WIT", and otherwise Asia/Jakarta — so a value typed
 * before validation existed never crashes a page.
 */
export function resolveTimeZone(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? '';
  const aliased = TIME_ZONE_ALIASES[trimmed.toUpperCase()] ?? trimmed;
  return aliased !== '' && isKnownTimeZone(aliased) ? aliased : 'Asia/Jakarta';
}

/** Accepts an IANA name or WIB/WITA/WIT, and stores the IANA name. */
export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((value) => TIME_ZONE_ALIASES[value.toUpperCase()] ?? value)
  .refine(isKnownTimeZone, { message: 'Zona waktu tidak dikenal. Pilih WIB, WITA, atau WIT.' });

/** The public projection: never carries PII or internal configuration. */
export const tournamentSummarySchema = z.object({
  id: entityIdSchema,
  slug: slugSchema,
  name: nonEmptyTextSchema,
  status: tournamentStatusSchema,
  startDate: isoDateSchema.nullable(),
  endDate: isoDateSchema.nullable(),
  venue: z.string().nullable(),
  organizerName: z.string().nullable(),
  timezone: z.string().min(1),
});
export type TournamentSummary = z.infer<typeof tournamentSummarySchema>;

export const tournamentDetailSchema = tournamentSummarySchema.extend({
  description: z.string().nullable(),
  publishedAt: isoDateTimeSchema.nullable(),
  courts: z.array(courtSchema),
  categoryCount: countSchema,
});
export type TournamentDetail = z.infer<typeof tournamentDetailSchema>;

/**
 * The admin projection.
 *
 * Adds the fields an organiser needs and the public must not see: the draw seed
 * (which would let anyone predict a draw) and the reopened flag.
 */
export const adminTournamentDetailSchema = tournamentDetailSchema.extend({
  drawSeed: drawSeedSchema,
  hasBeenReopened: z.boolean(),
  createdBy: entityIdSchema.nullable(),
  communityId: entityIdSchema,
  /** Estimated length of one match: how long a scheduled match occupies its court. */
  matchDurationMinutes: matchDurationMinutesSchema,
  /** The TMS event this tournament was imported from, if any. */
  tms: z.object({ eventId: z.number().int().min(0), lastSyncedAt: isoDateTimeSchema }).nullable(),
});
export type AdminTournamentDetail = z.infer<typeof adminTournamentDetailSchema>;

export const createTournamentRequestSchema = z
  .object({
    /** Verified against the caller's own membership before creation (MC-6) — never trusted at face value. */
    communityId: entityIdSchema,
    name: nonEmptyTextSchema.max(200),
    slug: slugSchema,
    description: z.string().max(4000).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    venue: z.string().max(200).optional(),
    organizerName: z.string().max(200).optional(),
    timezone: timeZoneSchema.default('Asia/Jakarta'),
    /** Omitted means the application layer picks one and records it. */
    drawSeed: drawSeedSchema.optional(),
  })
  .refine(
    (body) =>
      body.startDate === undefined ||
      body.endDate === undefined ||
      body.endDate >= body.startDate,
    { message: 'Tanggal selesai tidak boleh sebelum tanggal mulai', path: ['endDate'] },
  );
export type CreateTournamentRequest = z.infer<typeof createTournamentRequestSchema>;

export const updateTournamentRequestSchema = z
  .object({
    name: nonEmptyTextSchema.max(200).optional(),
    description: z.string().max(4000).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    venue: z.string().max(200).optional(),
    organizerName: z.string().max(200).optional(),
    timezone: timeZoneSchema.optional(),
    matchDurationMinutes: matchDurationMinutesSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Isi minimal satu data',
  })
  .refine(
    (body) =>
      body.startDate === undefined ||
      body.endDate === undefined ||
      body.endDate >= body.startDate,
    { message: 'Tanggal selesai tidak boleh sebelum tanggal mulai', path: ['endDate'] },
  );
export type UpdateTournamentRequest = z.infer<typeof updateTournamentRequestSchema>;

/**
 * Lifecycle actions (api-design.md §5.1).
 *
 * Modelled as named commands rather than a status PATCH: each carries its own guards
 * and audit semantics, which a generic field update cannot express.
 */
export const cancelTournamentRequestSchema = z.object({ reason: reasonSchema });
export type CancelTournamentRequest = z.infer<typeof cancelTournamentRequestSchema>;

/**
 * `POST /admin/tournaments/:id/purge` — permanently deletes a CANCELLED tournament with
 * everything in it (categories, teams, matches, scores). Audited; the record of the
 * deletion outlives the tournament.
 */
export const purgeTournamentRequestSchema = z.object({ reason: reasonSchema });
export type PurgeTournamentRequest = z.infer<typeof purgeTournamentRequestSchema>;

export const reopenTournamentRequestSchema = z.object({ reason: reasonSchema });
export type ReopenTournamentRequest = z.infer<typeof reopenTournamentRequestSchema>;

/**
 * Query for `GET /public/tournaments` and `GET /admin/tournaments`. `communityId` is
 * ignored by the public listing (which spans every community, published only) and
 * required by the admin listing, where it also gates access via tenant-authorization
 * middleware — never trust-on-read for an admin-only field.
 */
export const listTournamentsQuerySchema = z.object({
  status: tournamentStatusSchema.optional(),
  q: z.string().max(200).optional(),
  communityId: entityIdSchema.optional(),
});
export type ListTournamentsQuery = z.infer<typeof listTournamentsQuerySchema>;
