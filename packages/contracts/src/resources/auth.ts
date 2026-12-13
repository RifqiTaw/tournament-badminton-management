import { z } from 'zod';

import { entityIdSchema, isoDateTimeSchema, nonEmptyTextSchema } from '../common/primitives.js';
import { myCommunitySchema } from './community.js';

/**
 * A `User` is identity only (multi-community migration). It carries no privilege of
 * its own — authority is granted per community via `CommunityMembership`, and scoring
 * authority is granted per tournament/match/court via `ScorerAssignment`. There is no
 * global role and no "first admin" bootstrap: the first user to register creates
 * their first community and becomes its `OWNER` through that action, not through
 * account creation.
 */
export const userSchema = z.object({
  id: entityIdSchema,
  email: z.email(),
  fullName: nonEmptyTextSchema,
  isActive: z.boolean(),
  lastLoginAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type User = z.infer<typeof userSchema>;

export const loginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(256),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** Self-registration: identity only. Never accepts a role or community. */
export const registerRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(256),
  fullName: nonEmptyTextSchema.max(200),
  /** From the invitation link. Required unless the server has opened registration to anyone. */
  invitationToken: z.string().min(1).max(200).optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const authResultSchema = z.object({
  accessToken: z.string().min(1),
  expiresIn: z.number().int().positive(),
  user: userSchema,
});
export type AuthResult = z.infer<typeof authResultSchema>;

export const createScorerAssignmentRequestSchema = z
  .object({
    tournamentId: entityIdSchema,
    courtId: entityIdSchema.nullable().optional(),
    categoryId: entityIdSchema.nullable().optional(),
  })
  .refine((value) => value.courtId != null || value.categoryId != null, {
    message: 'Pilih lapangan atau kategori',
  });
export type CreateScorerAssignmentRequest = z.infer<typeof createScorerAssignmentRequestSchema>;

export const scorerAssignmentSchema = z.object({
  id: entityIdSchema,
  userId: entityIdSchema,
  tournamentId: entityIdSchema,
  courtId: entityIdSchema.nullable(),
  categoryId: entityIdSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type ScorerAssignment = z.infer<typeof scorerAssignmentSchema>;

/**
 * The authenticated caller's full context: identity, every community they belong to
 * (with their role in each), and every scorer assignment they hold (which may span
 * communities). The frontend never infers privilege — it reads this.
 */
export const currentUserSchema = z.object({
  user: userSchema,
  /** False when the server reserves new communities for its owner. */
  canCreateCommunity: z.boolean().optional(),
  communities: z.array(myCommunitySchema),
  assignments: z.array(scorerAssignmentSchema),
});
export type CurrentUser = z.infer<typeof currentUserSchema>;
