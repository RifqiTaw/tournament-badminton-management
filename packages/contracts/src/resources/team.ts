import { z } from 'zod';
import {
  entityIdSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
  reasonSchema,
} from '../common/primitives.js';
import { teamStatusSchema } from '../enums.js';
import { genderSchema } from './player.js';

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

/**
 * A TEAM category's squad member (Phase 12.3) — parallel to `TeamMember`, which stays
 * fixed to the 1-or-2-player INDIVIDUAL singles/doubles model. `position` is only a
 * stable per-roster slot, not a lineup order (lineups are a later phase).
 */
export const teamRosterMemberSchema = z.object({
  position: positiveIntSchema,
  player: teamMemberPlayerSchema,
});
export type TeamRosterMember = z.infer<typeof teamRosterMemberSchema>;

export const teamSchema = z.object({
  id: entityIdSchema,
  categoryId: entityIdSchema,
  displayName: nonEmptyTextSchema,
  status: teamStatusSchema,
  seed: positiveIntSchema.nullable(),
  clubName: z.string().nullable(),
  // INDIVIDUAL (singles/doubles) populates `members`, with `roster` always null. TEAM
  // populates `roster`, with `members` always empty — the two never both hold entries.
  members: z.array(teamMemberSchema).max(2),
  roster: z.array(teamRosterMemberSchema).nullable(),
});
export type Team = z.infer<typeof teamSchema>;

export const adminTeamSchema = teamSchema.extend({
  /** As `teamSchema.roster`, with each player's gender as this community records it. */
  roster: z.array(teamRosterMemberSchema.extend({ gender: genderSchema.nullable().optional() })).nullable(),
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
    message: 'Isi minimal satu data',
  });
export type UpdateTeamRequest = z.infer<typeof updateTeamRequestSchema>;

/**
 * `POST /admin/categories/:id/teams` — registers a squad to a TEAM category (Phase 12.3).
 * Creating the team row *is* the registration: there is no separate pending/confirm
 * step, unlike INDIVIDUAL's pair-based `registrations` (a squad has its own name, so it
 * is not derived from player names the way a doubles pair's display name is).
 */
export const createTeamRosterRequestSchema = z.object({
  displayName: nonEmptyTextSchema.max(200),
  clubName: z.string().max(200).optional(),
  seed: positiveIntSchema.optional(),
  playerIds: z
    .array(entityIdSchema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Satu pemain hanya boleh muncul sekali dalam skuad',
    }),
});
export type CreateTeamRosterRequest = z.infer<typeof createTeamRosterRequestSchema>;

/** `PUT /admin/teams/:id/roster` — replaces a squad's full player list. */
export const replaceTeamRosterRequestSchema = z.object({
  playerIds: z
    .array(entityIdSchema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Satu pemain hanya boleh muncul sekali dalam skuad',
    }),
});
export type ReplaceTeamRosterRequest = z.infer<typeof replaceTeamRosterRequestSchema>;

/**
 * `POST /admin/teams/:id/players` — puts other players on a pair (singles or doubles
 * category) in place, keeping the team: its matches, results and standing stay, and
 * from now on show the new players (also matches already played). The reason is logged.
 */
export const replaceTeamPlayersRequestSchema = z.object({
  playerIds: z
    .array(entityIdSchema)
    .min(1)
    .max(2)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Satu pemain tidak bisa berpasangan dengan dirinya sendiri',
    }),
  reason: reasonSchema,
});
export type ReplaceTeamPlayersRequest = z.infer<typeof replaceTeamPlayersRequestSchema>;

/**
 * What happens to the team's group-stage results when it withdraws or is disqualified.
 *
 * - `KEEP` (default): played matches stand and the rest become walkovers.
 * - `VOID`: every group match of the team is removed from the table, played or not, as
 *   if it had never entered (the BWF group-stage rule). Knockout matches are unaffected
 *   by this choice: they still become walkovers.
 */
export const groupResultsPolicySchema = z.enum(['KEEP', 'VOID']);
export type GroupResultsPolicy = z.infer<typeof groupResultsPolicySchema>;

/** `POST /admin/teams/:id/withdraw` — applies the withdrawal policy. */
export const withdrawTeamRequestSchema = z.object({
  reason: reasonSchema,
  /** Omitted means KEEP. */
  groupResults: groupResultsPolicySchema.optional(),
});
export type WithdrawTeamRequest = z.infer<typeof withdrawTeamRequestSchema>;

/** `POST /admin/teams/:id/disqualify` */
export const disqualifyTeamRequestSchema = withdrawTeamRequestSchema;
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
      { message: 'Satu tim hanya boleh muncul sekali' },
    )
    .refine(
      (entries) => {
        const assigned = entries
          .map((entry) => entry.seed)
          .filter((seed): seed is number => seed !== null);
        return new Set(assigned).size === assigned.length;
      },
      { message: 'Nomor unggulan tidak boleh sama dalam satu kategori' },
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
  /** Group matches removed from the table (a VOID withdrawal); empty otherwise. */
  matchesVoided: z.array(entityIdSchema).default([]),
  warnings: z.array(
    z.object({
      code: z.enum(['GROUP_NO_LONGER_VIABLE', 'TEAM_HAD_PLAYED_MATCHES', 'GROUP_RESULTS_VOIDED']),
      message: z.string(),
    }),
  ),
});
export type WithdrawalPlan = z.infer<typeof withdrawalPlanSchema>;
