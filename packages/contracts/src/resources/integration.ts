import { z } from 'zod';

import { countSchema, entityIdSchema, isoDateSchema, isoDateTimeSchema } from '../common/primitives.js';
import { categoryDisciplineSchema } from '../enums.js';

/**
 * TMS integration: tournaments whose registration and payment happen in the separate
 * TMS app are imported (and later refreshed) from it. Only event details, categories,
 * players and registrations come across; formats, configuration, stages and brackets
 * stay owned here. TMS ids are integers; they never leave this contract as local ids.
 */

const externalIdSchema = z.number().int().min(0);

export const tmsEventCategorySchema = z.object({
  externalId: externalIdSchema,
  name: z.string(),
  /** Null when TMS reports a match format this app does not know. */
  discipline: categoryDisciplineSchema.nullable(),
  /** Registrations confirmed in TMS (paid or still waiting for payment). */
  registrations: countSchema,
  paid: countSchema,
});
export type TmsEventCategory = z.infer<typeof tmsEventCategorySchema>;

export const tmsEventLinkSchema = z.object({
  tournamentId: entityIdSchema,
  tournamentName: z.string(),
  lastSyncedAt: isoDateTimeSchema,
});
export type TmsEventLink = z.infer<typeof tmsEventLinkSchema>;

/** What TMS currently reports for an event that has not been synced yet. */
export const tmsEventSnapshotSchema = z.object({
  categories: z.array(tmsEventCategorySchema),
  registrations: countSchema,
  paid: countSchema,
});
export type TmsEventSnapshot = z.infer<typeof tmsEventSnapshotSchema>;

/**
 * `GET /admin/integrations/tms/events?communityId=` — events TMS lists as not yet
 * synced, plus the events this community already imported. TMS stops listing an event
 * once it is synced, so an imported event's details come from its local tournament and
 * `tms` is null (a preview fetches its latest data).
 */
export const tmsEventSummarySchema = z.object({
  externalId: externalIdSchema,
  name: z.string(),
  description: z.string().nullable(),
  venue: z.string().nullable(),
  startDate: isoDateSchema.nullable(),
  endDate: isoDateSchema.nullable(),
  tms: tmsEventSnapshotSchema.nullable(),
  /** The tournament this community already imported the event into, if any. */
  link: tmsEventLinkSchema.nullable(),
});
export type TmsEventSummary = z.infer<typeof tmsEventSummarySchema>;

export const tmsEventsQuerySchema = z.object({ communityId: entityIdSchema });
export type TmsEventsQuery = z.infer<typeof tmsEventsQuerySchema>;

/** `POST /admin/integrations/tms/events/:eventId/preview|sync` */
export const tmsSyncRequestSchema = z.object({ communityId: entityIdSchema });
export type TmsSyncRequest = z.infer<typeof tmsSyncRequestSchema>;

/**
 * What a sync does (preview) or did (sync) to one category:
 *  - CREATE: the category is new and is created with the default group + knockout setup;
 *  - SYNC: an existing category before its draw — registrations and teams follow TMS;
 *  - LOCKED: the draw has happened — teams are not changed, differences are only listed;
 *  - BLOCKED: the category is new but the tournament no longer accepts new categories.
 */
export const tmsCategoryActionSchema = z.enum(['CREATE', 'SYNC', 'LOCKED', 'BLOCKED']);
export type TmsCategoryAction = z.infer<typeof tmsCategoryActionSchema>;

export const tmsCategoryPlanSchema = z.object({
  externalId: externalIdSchema,
  name: z.string(),
  categoryId: entityIdSchema.nullable(),
  action: tmsCategoryActionSchema,
  /** Paid registrations that become a team (new, or a pending one that is now paid). */
  teamsToCreate: countSchema,
  /** Registrations still waiting for payment, added as PENDING. */
  pendingToCreate: countSchema,
  /** Registrations imported earlier that TMS no longer lists as confirmed, or whose pair changed. */
  registrationsToCancel: countSchema,
  unchanged: countSchema,
  /** Human-readable differences that were NOT applied (LOCKED / BLOCKED). */
  differences: z.array(z.string()),
});
export type TmsCategoryPlan = z.infer<typeof tmsCategoryPlanSchema>;

export const tmsSkippedRegistrationSchema = z.object({
  registrationId: externalIdSchema,
  reason: z.string(),
});
export type TmsSkippedRegistration = z.infer<typeof tmsSkippedRegistrationSchema>;

export const tmsSyncPlanSchema = z.object({
  eventId: externalIdSchema,
  eventName: z.string(),
  /** Null only in the preview of a first import. */
  tournamentId: entityIdSchema.nullable(),
  tournamentAction: z.enum(['CREATE', 'UPDATE']),
  categories: z.array(tmsCategoryPlanSchema),
  playersToCreate: countSchema,
  playersMatched: countSchema,
  playersToUpdate: countSchema,
  skipped: z.array(tmsSkippedRegistrationSchema),
  warnings: z.array(z.string()),
  /** False for a preview; true once the sync was written. */
  applied: z.boolean(),
});
export type TmsSyncPlan = z.infer<typeof tmsSyncPlanSchema>;
