import { z } from 'zod';
import { entityIdSchema, isoDateSchema, nonEmptyTextSchema } from '../common/primitives.js';

/**
 * Player resources (api-design.md §5.4).
 *
 * Two projections exist on purpose. The public one carries **names only**; contact
 * details never leave the admin surface (api-design.md §4, Public Projection Rules).
 */

export const genderSchema = z.enum(['MALE', 'FEMALE', 'OTHER']);
export type Gender = z.infer<typeof genderSchema>;

/** The public projection. Deliberately has no contact fields at all. */
export const playerPublicSchema = z.object({
  id: entityIdSchema,
  fullName: nonEmptyTextSchema,
  displayName: z.string().nullable(),
  club: z.string().nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
});
export type PlayerPublic = z.infer<typeof playerPublicSchema>;

/** The admin projection. Adds PII, which must never reach a public endpoint. */
export const playerAdminSchema = playerPublicSchema.extend({
  gender: genderSchema.nullable(),
  birthDate: isoDateSchema.nullable(),
  contactEmail: z.string().email().nullable(),
  contactPhone: z.string().max(40).nullable(),
});
export type PlayerAdmin = z.infer<typeof playerAdminSchema>;

export const createPlayerRequestSchema = z.object({
  fullName: nonEmptyTextSchema.max(200),
  displayName: z.string().max(200).optional(),
  gender: genderSchema.optional(),
  birthDate: isoDateSchema.optional(),
  club: z.string().max(200).optional(),
  city: z.string().max(200).optional(),
  country: z.string().max(100).optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().max(40).optional(),
});
export type CreatePlayerRequest = z.infer<typeof createPlayerRequestSchema>;

export const updatePlayerRequestSchema = createPlayerRequestSchema
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be supplied',
  });
export type UpdatePlayerRequest = z.infer<typeof updatePlayerRequestSchema>;

/** `GET /admin/players?q=&club=` */
export const searchPlayersQuerySchema = z.object({
  q: z.string().max(200).optional(),
  club: z.string().max(200).optional(),
});
export type SearchPlayersQuery = z.infer<typeof searchPlayersQuerySchema>;
