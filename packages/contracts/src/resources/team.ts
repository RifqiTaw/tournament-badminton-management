import { z } from 'zod';
import {
  entityIdSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
  reasonSchema,
} from '../common/primitives.js';
import { teamStatusSchema } from '../enums.js';

/**
 * Team resources (api-design.md §5.5).
 *
 * A team is the competing unit: singles wraps one player, doubles wraps two, and the
 * engine only ever reasons about teams (ADR-014).
 */

/**
 * A team member as publicly displayed: the player's shared identity frozen when the
 * registration was confirmed, so historical results keep the event-time name, grade and
 * club even after the master player changes. No contact or private data.
 */
export const teamMemberPlayerSchema = z.object({
  id: entityIdSchema,
  fullName: nonEmptyTextSchema,
  displayName: z.string().nullable(),
  club: z.string().nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
  gradeLabel: z.string().nullable(),
  gradeScheme: z.string().nullable(),
});
export type TeamMemberPlayer = z.infer<typeof teamMemberPlayerSchema>;

export const teamMemberSchema = z.object({
  position: z.union([z.literal(1), z.literal(2)]),
  player: teamMemberPlayerSchema,
});
export type TeamMember = z.infer<typeof teamMemberSchema>;

export const teamSchema = z.object({
  id: entityIdSchema,
  categoryId: entityIdSchema,
  displayName: nonEmptyTextSchema,
  status: teamStatusSchema,
  seed: positiveIntSchema.nullable(),
  clubName: z.string().nullable(),
  members: z.array(teamMemberSchema).min(1).max(2),
});
export type Team = z.infer<typeof teamSchema>;

export const adminTeamSchema = teamSchema.extend({
  withdrawnAt: isoDateTimeSchema.nullable(),
  withdrawalReason: z.string().nullable(),
  registrationId: entityIdSchema.nullable(),
});
export type AdminTeam = z.infer<typeof adminTeamSchema>;

/** `PATCH /admin/teams/:id` */
export const updateTeamRequestSchema = z
  .object({
    displayName: nonEmptyTextSchema.max(200).optional(),
    seed: positiveIntSchema.nullable().optional(),
    clubName: z.string().max(200).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be supplied',
  });
export type UpdateTeamRequest = z.infer<typeof updateTeamRequestSchema>;

/** `POST /admin/teams/:id/withdraw` — applies the withdrawal policy. */
export const withdrawTeamRequestSchema = z.object({ reason: reasonSchema });
export type WithdrawTeamRequest = z.infer<typeof withdrawTeamRequestSchema>;

/** `POST /admin/teams/:id/disqualify` */
export const disqualifyTeamRequestSchema = z.object({ reason: reasonSchema });
export type DisqualifyTeamRequest = z.infer<typeof disqualifyTeamRequestSchema>;

/**
 * `POST /admin/categories/:id/teams/seeds` — bulk seed assignment.
 *
 * Seeds must be unique within the category; that is checked here because it needs no
 * tournament state, only the payload itself.
 */
export const assignSeedsRequestSchema = z.object({
  seeds: z
    .array(
      z.object({
        teamId: entityIdSchema,
        seed: positiveIntSchema.nullable(),
      }),
    )
    .min(1)
    .refine(
      (entries) => new Set(entries.map((entry) => entry.teamId)).size === entries.length,
      { message: 'A team may appear at most once' },
    )
    .refine(
      (entries) => {
        const assigned = entries
          .map((entry) => entry.seed)
          .filter((seed): seed is number => seed !== null);
        return new Set(assigned).size === assigned.length;
      },
      { message: 'Seed numbers must be unique within the category' },
    ),
});
export type AssignSeedsRequest = z.infer<typeof assignSeedsRequestSchema>;

/**
 * The withdrawal plan the engine produces.
 *
 * Surfaced so an admin can see the blast radius — which fixtures become walkovers —
 * before or immediately after confirming (tournament-lifecycle.md §8.1).
 */
export const withdrawalPlanSchema = z.object({
  teamId: entityIdSchema,
  matchesToWalkover: z.array(
    z.object({
      matchId: entityIdSchema,
      walkoverAgainstTeamId: entityIdSchema,
      winnerTeamId: entityIdSchema,
    }),
  ),
  matchesLeftUnchanged: z.array(entityIdSchema),
  warnings: z.array(
    z.object({
      code: z.enum(['GROUP_NO_LONGER_VIABLE', 'TEAM_HAD_PLAYED_MATCHES']),
      message: z.string(),
    }),
  ),
});
export type WithdrawalPlan = z.infer<typeof withdrawalPlanSchema>;
