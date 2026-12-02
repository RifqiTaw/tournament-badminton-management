import { z } from 'zod';

import { entityIdSchema, isoDateTimeSchema } from '../common/primitives.js';

/**
 * Shuttle billing: each match (each rubber of a team tie) has a number of free shuttles;
 * the ones beyond are paid for by the teams, split in half or by the loser.
 */

/** Who pays for the shuttles beyond the free ones: both sides half each, or the loser. */
export const shuttleBillingSchema = z.enum(['SPLIT', 'LOSER']);
export type ShuttleBilling = z.infer<typeof shuttleBillingSchema>;

export const shuttleCountSchema = z.number().int().min(0).max(99);
const freePerMatchSchema = z.number().int().min(0).max(20);
/** Rupiah. */
const priceSchema = z.number().int().min(0).max(1_000_000);

export const shuttleRulesSchema = z.object({
  freePerMatch: freePerMatchSchema,
  pricePerShuttle: priceSchema,
  billing: shuttleBillingSchema,
});
export type ShuttleRules = z.infer<typeof shuttleRulesSchema>;

/** A category's own free shuttles and price, replacing the tournament's. */
export const shuttleOverrideSchema = z.object({
  freePerMatch: freePerMatchSchema,
  pricePerShuttle: priceSchema,
});
export type ShuttleOverride = z.infer<typeof shuttleOverrideSchema>;

/** Null turns shuttle counting off for the tournament. */
export const updateShuttleRulesRequestSchema = z.object({ rules: shuttleRulesSchema.nullable() });
export type UpdateShuttleRulesRequest = z.infer<typeof updateShuttleRulesRequestSchema>;

/** Null makes the category follow the tournament again. */
export const updateCategoryShuttleRequestSchema = z.object({ override: shuttleOverrideSchema.nullable() });
export type UpdateCategoryShuttleRequest = z.infer<typeof updateCategoryShuttleRequestSchema>;

export const setShuttlesRequestSchema = z.object({ count: shuttleCountSchema });
export type SetShuttlesRequest = z.infer<typeof setShuttlesRequestSchema>;

export const recordShuttlePaymentRequestSchema = z.object({
  teamId: entityIdSchema,
  amount: z.number().int().min(1).max(100_000_000),
  note: z.string().trim().max(200).optional(),
});
export type RecordShuttlePaymentRequest = z.infer<typeof recordShuttlePaymentRequestSchema>;

/** What the referee's phone needs: whether to count, the count, and how many are free. */
export const scorerShuttlesSchema = z.object({
  enabled: z.boolean(),
  used: shuttleCountSchema,
  freePerMatch: z.number().int().min(0),
  /** The match desk has validated the count: the phone can no longer change it. */
  verified: z.boolean(),
});
export type ScorerShuttles = z.infer<typeof scorerShuttlesSchema>;

const sideSchema = z.object({ teamId: entityIdSchema, name: z.string() }).nullable();

export const shuttleMatchRowSchema = z.object({
  matchId: entityIdSchema,
  matchNumber: z.number().int(),
  categoryId: entityIdSchema,
  roundLabel: z.string(),
  rubberNumber: z.number().int().nullable(),
  courtName: z.string().nullable(),
  home: sideSchema,
  away: sideSchema,
  status: z.enum(['IN_PROGRESS', 'COMPLETED']),
  walkover: z.boolean(),
  winner: z.enum(['HOME', 'AWAY']).nullable(),
  used: z.number().int(),
  freePerMatch: z.number().int(),
  pricePerShuttle: z.number().int(),
  excess: z.number().int(),
  homeCharge: z.number().int(),
  awayCharge: z.number().int(),
  verified: z.boolean(),
  completedAt: isoDateTimeSchema.nullable(),
});
export type ShuttleMatchRow = z.infer<typeof shuttleMatchRowSchema>;

export const shuttleTeamRowSchema = z.object({
  teamId: entityIdSchema,
  name: z.string(),
  categoryId: entityIdSchema,
  /** Finished matches played (walkovers excluded). */
  matches: z.number().int(),
  /** Shuttles used in those matches, both sides together. */
  shuttles: z.number().int(),
  /** Paid shuttles this team bears: a half for each one split. */
  excessShare: z.number(),
  charge: z.number().int(),
  paid: z.number().int(),
  /** Charge minus paid: what is still owed (negative when overpaid). */
  balance: z.number().int(),
  /** Finished matches whose count the match desk has not validated yet. */
  unverified: z.number().int(),
});
export type ShuttleTeamRow = z.infer<typeof shuttleTeamRowSchema>;

export const shuttlePaymentSchema = z.object({
  id: entityIdSchema,
  teamId: entityIdSchema,
  amount: z.number().int(),
  note: z.string().nullable(),
  createdAt: isoDateTimeSchema,
});
export type ShuttlePayment = z.infer<typeof shuttlePaymentSchema>;

export const shuttleReportSchema = z.object({
  rules: shuttleRulesSchema.nullable(),
  categories: z.array(z.object({
    id: entityIdSchema,
    name: z.string(),
    code: z.string(),
    override: shuttleOverrideSchema.nullable(),
  })),
  matches: z.array(shuttleMatchRowSchema),
  teams: z.array(shuttleTeamRowSchema),
  payments: z.array(shuttlePaymentSchema),
});
/** `POST /admin/tournaments/:id/shuttles/reset`: empties the shuttle recap (counts, validations, payments). */
export const resetShuttlesRequestSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export type ResetShuttlesRequest = z.infer<typeof resetShuttlesRequestSchema>;

export type ShuttleReport = z.infer<typeof shuttleReportSchema>;

/** The free shuttles and price that apply in a category. */
export function effectiveShuttleRules(rules: ShuttleRules, override: ShuttleOverride | null): ShuttleRules {
  return override === null ? rules : { ...rules, ...override };
}

/**
 * The shuttles a match counts: what the referee recorded, and at least the one it
 * started with once it was played. A walkover was never played and uses none.
 */
export function shuttlesCounted(recorded: number, played: boolean): number {
  return played ? Math.max(recorded, 1) : 0;
}

/**
 * What each side owes for a match's shuttles beyond the free ones. Split: half each, the
 * odd rupiah to the home side. Loser pays: all of it to the loser, split while there is
 * no winner yet.
 */
export function shuttleCharges(
  used: number,
  rules: Pick<ShuttleRules, 'freePerMatch' | 'pricePerShuttle' | 'billing'>,
  winner: 'HOME' | 'AWAY' | null,
): { excess: number; home: number; away: number } {
  const excess = Math.max(0, used - rules.freePerMatch);
  const total = excess * rules.pricePerShuttle;
  if (rules.billing === 'LOSER' && winner !== null) {
    return winner === 'HOME' ? { excess, home: 0, away: total } : { excess, home: total, away: 0 };
  }
  const home = Math.ceil(total / 2);
  return { excess, home, away: total - home };
}
