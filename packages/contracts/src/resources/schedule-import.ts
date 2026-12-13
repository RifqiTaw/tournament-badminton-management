import { z } from 'zod';

import { countSchema, entityIdSchema, isoDateTimeSchema, positiveIntSchema } from '../common/primitives.js';

/**
 * Knockout rounds of an imported order of play carry fixed round numbers — 101 for the
 * round of 128 up to 107 for the final — whatever the size of the draw, so a category's
 * "rules per round" name them once for every day's file. Group rounds (RR1, RR2, …)
 * keep small numbers and never receive these rules. The third place match plays by
 * the final's rules, as everywhere else.
 */
export const IMPORTED_KNOCKOUT_ROUND_BASE = 100;
export const IMPORTED_KNOCKOUT_ROUNDS = [
  { roundNumber: 107, label: 'Final & perebutan juara 3' },
  { roundNumber: 106, label: 'Semifinal' },
  { roundNumber: 105, label: 'Perempat final' },
  { roundNumber: 104, label: '16 besar' },
  { roundNumber: 103, label: '32 besar' },
  { roundNumber: 102, label: '64 besar' },
  { roundNumber: 101, label: '128 besar' },
] as const;

/**
 * Importing an order of play exported from Badminton Tournament Planner (the system
 * PBSI events run on): `POST /admin/tournaments/:id/schedule-import/preview` reports
 * what the file would do, and `.../schedule-import` does it. Both take the same body,
 * so the organiser's choices made on the preview are exactly what gets saved.
 */
export const scheduleImportRequestSchema = z.object({
  fileName: z.string().min(1).max(200),
  /** The .xlsx file, base64-encoded (an order of play is a few dozen kilobytes). */
  fileBase64: z.string().min(1).max(1_000_000, 'File terlalu besar (maksimal sekitar 700 KB)'),
  /** The event as written in the file, group suffix removed ("KELAS B") → category. */
  eventMappings: z.record(z.string(), entityIdSchema).default({}),
  /** A team as the file writes it (`teams[].key` of the preview) → the team it is. */
  teamMappings: z.record(z.string(), entityIdSchema).default({}),
  /**
   * Imported matches of an earlier file that this one no longer lists (`stale` of the
   * preview) to delete while saving. Only unstarted matches of the file's own days can
   * be named; anything else is refused. Nothing is deleted unless it is listed here.
   */
  removeMatchIds: z.array(entityIdSchema).max(500).default([]),
});
export type ScheduleImportRequest = z.input<typeof scheduleImportRequestSchema>;
export type ScheduleImportOptions = z.infer<typeof scheduleImportRequestSchema>;

const matchedBySchema = z.enum(['SAVED', 'AUTO', 'CHOSEN', 'NONE']);

export const scheduleImportPlanSchema = z.object({
  file: z.object({
    sheets: z.array(z.string()),
    rows: countSchema,
    firstAt: isoDateTimeSchema.nullable(),
    lastAt: isoDateTimeSchema.nullable(),
  }),
  /** The tournament's categories, to map events to. */
  categories: z.array(z.object({ id: entityIdSchema, name: z.string() })),
  events: z.array(z.object({
    source: z.string(),
    categoryId: entityIdSchema.nullable(),
    /** SAVED: chosen on an earlier import. AUTO: the name matched. CHOSEN: this request. */
    matchedBy: matchedBySchema,
    matches: countSchema,
    groups: z.array(z.string()),
  })),
  teams: z.array(z.object({
    /** Send back in `teamMappings` to choose the team. */
    key: z.string(),
    categoryId: entityIdSchema,
    /** As the file writes it, e.g. "Kelvin Andriana+Yosef Aditama (PB NGEFOT)". */
    source: z.string(),
    teamId: entityIdSchema.nullable(),
    matchedBy: matchedBySchema,
    suggestions: z.array(z.object({
      teamId: entityIdSchema,
      displayName: z.string(),
      /** PARTNER_CHANGED: one player matches, the partner differs. SIMILAR: spelling. */
      reason: z.enum(['PARTNER_CHANGED', 'SIMILAR']),
    })),
    matches: countSchema,
  })),
  /** Every team of each category in play, to choose from by hand. */
  categoryTeams: z.record(z.string(), z.array(z.object({ id: entityIdSchema, displayName: z.string() }))),
  matches: z.array(z.object({
    sheet: z.string(),
    /** The spreadsheet row, for the organiser to find it in the file. */
    line: positiveIntSchema,
    event: z.string(),
    nr: positiveIntSchema,
    round: z.string(),
    roundLabel: z.string(),
    scheduledAt: isoDateTimeSchema.nullable(),
    /** A day with no time, and its turn ("#1"), when the file gives no time. */
    scheduledDay: z.string().nullable().optional(),
    turn: z.number().int().nullable().optional(),
    categoryId: entityIdSchema.nullable(),
    home: z.string().nullable(),
    away: z.string().nullable(),
    homeTeamId: entityIdSchema.nullable(),
    awayTeamId: entityIdSchema.nullable(),
    /**
     * CREATE / UPDATE / UNCHANGED as said; LOCKED: already started or finished here,
     * so the file is ignored for it; BLOCKED: its category or a team is not chosen yet.
     */
    action: z.enum(['CREATE', 'UPDATE', 'UNCHANGED', 'LOCKED', 'BLOCKED']),
    changes: z.array(z.string()),
  })),
  /**
   * Imported matches of the same categories and days that are not in this file any more
   * and have not started: left alone unless their ids are sent back in `removeMatchIds`.
   */
  stale: z.array(z.object({
    id: entityIdSchema,
    categoryId: entityIdSchema,
    event: z.string(),
    nr: positiveIntSchema,
    roundLabel: z.string(),
    scheduledAt: isoDateTimeSchema.nullable(),
    scheduledDay: z.string().nullable().optional(),
    turn: z.number().int().nullable().optional(),
    home: z.string().nullable(),
    away: z.string().nullable(),
    /** Already called to a court; deleting it takes the call back. */
    called: z.boolean(),
  })),
  /** Reasons nothing can be saved yet, beyond unchosen categories and teams. */
  problems: z.array(z.string()),
  warnings: z.array(z.string()),
  summary: z.object({
    create: countSchema,
    update: countSchema,
    unchanged: countSchema,
    locked: countSchema,
    blocked: countSchema,
  }),
  ready: z.boolean(),
  saved: z.boolean(),
  /** Stale matches deleted by the save (0 on a preview). */
  removed: countSchema,
});
export type ScheduleImportPlan = z.infer<typeof scheduleImportPlanSchema>;
