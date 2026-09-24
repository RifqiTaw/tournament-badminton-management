import { z } from 'zod';

import { entityIdSchema, isoDateTimeSchema, nonEmptyTextSchema } from '../common/primitives.js';

export const userRoleSchema = z.enum(['ADMIN', 'SCORER']);
export type UserRole = z.infer<typeof userRoleSchema>;

export const userSchema = z.object({
  id: entityIdSchema,
  email: z.email(),
  fullName: nonEmptyTextSchema,
  role: userRoleSchema,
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

export const authResultSchema = z.object({
  accessToken: z.string().min(1),
  expiresIn: z.number().int().positive(),
  user: userSchema,
});
export type AuthResult = z.infer<typeof authResultSchema>;

export const createUserRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(12).max(256),
  fullName: nonEmptyTextSchema,
  role: userRoleSchema,
  isActive: z.boolean().optional(),
});
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

export const createScorerAssignmentRequestSchema = z
  .object({
    tournamentId: entityIdSchema,
    courtId: entityIdSchema.nullable().optional(),
    categoryId: entityIdSchema.nullable().optional(),
  })
  .refine((value) => value.courtId != null || value.categoryId != null, {
    message: 'At least one of courtId or categoryId is required',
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

export const currentUserSchema = z.object({
  user: userSchema,
  assignments: z.array(scorerAssignmentSchema),
});
export type CurrentUser = z.infer<typeof currentUserSchema>;
