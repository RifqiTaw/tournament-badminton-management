import { z } from 'zod';
import {
  entityIdSchema,
  isoDateSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  paginationQuerySchema,
} from '../common/primitives.js';

/**
 * Player directory resources (api-design.md §5.4).
 *
 * A player is a GLOBAL master identity: any community may search for and register any
 * non-archived player. Three deliberately separate projections exist:
 *
 * - shared directory identity (`PlayerDirectorySummary` / `PlayerDirectoryDetail`) —
 *   name, grade, club, city/country. Never carries contact or other private data.
 * - `CommunityPlayerPrivateProfile` — what ONE community privately knows about the
 *   player. Only ever returned to OWNER/ADMIN of exactly that community.
 * - event-time snapshots (`RegistrationPlayerSnapshot`, team member players) — frozen
 *   shared identity as it was for a specific tournament entry.
 *
 * Every admin player route names the *acting* community explicitly; the caller's
 * OWNER/ADMIN membership in it is verified server-side.
 */

export const genderSchema = z.enum(['MALE', 'FEMALE', 'OTHER']);
export type Gender = z.infer<typeof genderSchema>;

const optionalLabel = (max: number) => z.string().trim().min(1).max(max);

export const clubSummarySchema = z.object({
  id: entityIdSchema,
  name: nonEmptyTextSchema,
  city: z.string().nullable(),
});
export type ClubSummary = z.infer<typeof clubSummarySchema>;

/**
 * The club shown next to a player. `id` is null for a preserved legacy free-text club
 * name that has not been mapped to a verified Club record.
 */
export const playerClubLabelSchema = z.object({
  id: entityIdSchema.nullable(),
  name: nonEmptyTextSchema,
});
export type PlayerClubLabel = z.infer<typeof playerClubLabelSchema>;

/** One row of the global directory. Shared fields only — no private data. */
export const playerDirectorySummarySchema = z.object({
  id: entityIdSchema,
  fullName: nonEmptyTextSchema,
  displayName: z.string().nullable(),
  gradeLabel: z.string().nullable(),
  gradeScheme: z.string().nullable(),
  club: playerClubLabelSchema.nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
  /** The acting community holds stewardship, i.e. may edit the shared identity. */
  isManagedByActingCommunity: z.boolean(),
});
export type PlayerDirectorySummary = z.infer<typeof playerDirectorySummarySchema>;

export const playerAffiliationSchema = z.object({
  id: entityIdSchema,
  club: clubSummarySchema,
  isPrimary: z.boolean(),
  startedAt: isoDateTimeSchema,
  endedAt: isoDateTimeSchema.nullable(),
});
export type PlayerAffiliation = z.infer<typeof playerAffiliationSchema>;

export const playerDirectoryDetailSchema = playerDirectorySummarySchema.extend({
  /** Current and ended affiliations, newest first. */
  affiliations: z.array(playerAffiliationSchema),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type PlayerDirectoryDetail = z.infer<typeof playerDirectoryDetailSchema>;

/** `GET/PUT /admin/communities/:communityId/player-profiles/:playerId` */
export const communityPlayerPrivateProfileSchema = z.object({
  communityId: entityIdSchema,
  playerId: entityIdSchema,
  contactEmail: z.string().email().nullable(),
  contactPhone: z.string().max(40).nullable(),
  birthDate: isoDateSchema.nullable(),
  gender: genderSchema.nullable(),
  notes: z.string().max(2000).nullable(),
  /** Null when this community holds no profile for the player yet. */
  updatedAt: isoDateTimeSchema.nullable(),
});
export type CommunityPlayerPrivateProfile = z.infer<typeof communityPlayerPrivateProfileSchema>;

const privateProfileFields = {
  contactEmail: z.string().email().nullable().optional(),
  contactPhone: z.string().trim().max(40).nullable().optional(),
  birthDate: isoDateSchema.nullable().optional(),
  gender: genderSchema.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
};

export const upsertCommunityPlayerProfileRequestSchema = z
  .object(privateProfileFields)
  .refine((body) => Object.keys(body).length > 0, { message: 'At least one field must be supplied' });
export type UpsertCommunityPlayerProfileRequest = z.infer<typeof upsertCommunityPlayerProfileRequestSchema>;

const existingClubSelection = z.object({ kind: z.literal('EXISTING'), clubId: entityIdSchema });
const newClubSelection = z.object({
  kind: z.literal('NEW'),
  name: nonEmptyTextSchema.max(200),
  city: optionalLabel(200).optional(),
});

/**
 * How a player's club is chosen. There is no default derived from the acting community:
 * a community is a tournament organiser, never implicitly the player's club.
 */
export const playerClubSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NONE') }),
  existingClubSelection,
  newClubSelection,
]);
export type PlayerClubSelection = z.infer<typeof playerClubSelectionSchema>;

/**
 * `POST /admin/players` — creates a GLOBAL player from inside an acting community.
 * Atomically grants that community stewardship, records the selected affiliation and,
 * if supplied, the acting community's private profile. Never creates a registration.
 * Send an `Idempotency-Key` so a retry cannot create a second identity.
 */
export const createPlayerRequestSchema = z.object({
  communityId: entityIdSchema,
  fullName: nonEmptyTextSchema.max(200),
  displayName: optionalLabel(200).optional(),
  gradeLabel: optionalLabel(40).optional(),
  gradeScheme: optionalLabel(80).optional(),
  city: optionalLabel(200).optional(),
  country: optionalLabel(100).optional(),
  club: playerClubSelectionSchema.default({ kind: 'NONE' }),
  privateProfile: z.object(privateProfileFields).optional(),
});
export type CreatePlayerRequest = z.infer<typeof createPlayerRequestSchema>;
export type CreatePlayerInput = z.input<typeof createPlayerRequestSchema>;

/**
 * `PATCH /admin/players/:id?communityId=` — shared identity only; requires the acting
 * community's stewardship. Private data goes through the profile endpoint.
 */
export const updatePlayerRequestSchema = z
  .object({
    fullName: nonEmptyTextSchema.max(200).optional(),
    displayName: optionalLabel(200).nullable().optional(),
    gradeLabel: optionalLabel(40).nullable().optional(),
    gradeScheme: optionalLabel(80).nullable().optional(),
    city: optionalLabel(200).nullable().optional(),
    country: optionalLabel(100).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'At least one field must be supplied' });
export type UpdatePlayerRequest = z.infer<typeof updatePlayerRequestSchema>;

/** `POST /admin/players/:id/affiliations?communityId=` — steward only. */
export const addPlayerAffiliationRequestSchema = z.object({
  club: z.discriminatedUnion('kind', [existingClubSelection, newClubSelection]),
  /** A new primary affiliation ends the current primary one (a club change). */
  isPrimary: z.boolean().default(true),
});
export type AddPlayerAffiliationRequest = z.infer<typeof addPlayerAffiliationRequestSchema>;
export type AddPlayerAffiliationInput = z.input<typeof addPlayerAffiliationRequestSchema>;

/** The acting community, named explicitly on every player-directory route. */
export const actingCommunityQuerySchema = z.object({ communityId: entityIdSchema });
export type ActingCommunityQuery = z.infer<typeof actingCommunityQuerySchema>;

export const playerDirectoryScopeSchema = z.enum(['ALL', 'MANAGED', 'REGISTERED']);
export type PlayerDirectoryScope = z.infer<typeof playerDirectoryScopeSchema>;

/**
 * `GET /admin/players?communityId=&q=&club=&gradeLabel=&scope=&page=&pageSize=`
 *
 * `ALL` searches the whole directory regardless of which community created or stewards
 * a player; `MANAGED` narrows to players the acting community stewards; `REGISTERED` to
 * players who have entered a tournament the acting community organises.
 */
export const searchPlayerDirectoryQuerySchema = paginationQuerySchema.extend({
  communityId: entityIdSchema,
  q: z.string().trim().max(200).optional(),
  club: z.string().trim().max(200).optional(),
  gradeLabel: z.string().trim().max(40).optional(),
  scope: playerDirectoryScopeSchema.default('ALL'),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type SearchPlayerDirectoryQuery = z.infer<typeof searchPlayerDirectoryQuerySchema>;
/** What a client sends: everything but the acting community has a server-side default. */
export type SearchPlayerDirectoryInput = Partial<Omit<SearchPlayerDirectoryQuery, 'communityId'>> & Pick<SearchPlayerDirectoryQuery, 'communityId'>;

/** `GET /admin/clubs?communityId=&q=` */
export const searchClubsQuerySchema = paginationQuerySchema.extend({
  communityId: entityIdSchema,
  q: z.string().trim().max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type SearchClubsQuery = z.infer<typeof searchClubsQuerySchema>;
export type SearchClubsInput = Partial<Omit<SearchClubsQuery, 'communityId'>> & Pick<SearchClubsQuery, 'communityId'>;

/** `POST /admin/clubs` */
export const createClubRequestSchema = z.object({
  communityId: entityIdSchema,
  name: nonEmptyTextSchema.max(200),
  city: optionalLabel(200).optional(),
});
export type CreateClubRequest = z.infer<typeof createClubRequestSchema>;

/**
 * A player's shared identity frozen for one tournament entry. Captured when the
 * registration is submitted, copied into the team member when it is confirmed, and
 * never silently updated when the master player changes afterwards.
 *
 * `source`: REGISTRATION (captured on submission), REFRESH (explicit admin refresh of a
 * pending registration), CONFIRMATION (captured at confirmation because none existed),
 * BACKFILL (reconstructed by migration from later data — best effort), LIVE (no
 * snapshot stored; current values shown).
 *
 * Contains no private data by construction: no contact details, birth date or notes.
 */
export const registrationPlayerSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.enum(['REGISTRATION', 'REFRESH', 'CONFIRMATION', 'BACKFILL', 'LIVE']),
  capturedAt: isoDateTimeSchema,
  playerId: entityIdSchema,
  fullName: nonEmptyTextSchema,
  displayName: z.string().nullable(),
  gradeLabel: z.string().nullable(),
  gradeScheme: z.string().nullable(),
  club: playerClubLabelSchema.nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
});
export type RegistrationPlayerSnapshot = z.infer<typeof registrationPlayerSnapshotSchema>;
