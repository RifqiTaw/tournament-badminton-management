import { z } from 'zod';
import {
  entityIdSchema,
  isoDateTimeSchema,
  reasonSchema,
} from '../common/primitives.js';
import { paymentStatusSchema, registrationStatusSchema } from '../enums.js';
import { registrationPlayerSnapshotSchema } from './player.js';

/**
 * Registration resources (api-design.md §5.4).
 *
 * V1 has no public self-registration (ADR-022): an admin enters registrations on
 * behalf of players. `PENDING` exists because the entity is already shaped to receive
 * a self-service flow later.
 *
 * Registrations are admin-only and have no public projection — they carry payment
 * status and internal notes. Players appear as their event-time snapshot, which holds
 * shared identity only: a tournament's organiser never sees another community's
 * private data about a player it registers.
 */

export const registrationSchema = z.object({
  id: entityIdSchema,
  categoryId: entityIdSchema,
  status: registrationStatusSchema,
  players: z.array(registrationPlayerSnapshotSchema).min(1).max(2),
  teamId: entityIdSchema.nullable(),
  paymentStatus: paymentStatusSchema,
  notes: z.string().nullable(),
  submittedAt: isoDateTimeSchema,
  decidedAt: isoDateTimeSchema.nullable(),
  decidedBy: entityIdSchema.nullable(),
  /** Set when the registration is managed by an external registration app (re-synced from it). */
  importedFrom: z.enum(['TMS']).nullable(),
});
export type Registration = z.infer<typeof registrationSchema>;

/**
 * `POST /admin/categories/:id/registrations`
 *
 * One or two players, depending on the category discipline. The arity rule itself is
 * a domain invariant checked against the category — this schema only enforces the
 * shape and that the two players are distinct.
 */
export const createRegistrationRequestSchema = z
  .object({
    playerOneId: entityIdSchema,
    playerTwoId: entityIdSchema.optional(),
    paymentStatus: paymentStatusSchema.default('UNPAID'),
    notes: z.string().max(2000).optional(),
  })
  .refine((body) => body.playerTwoId === undefined || body.playerTwoId !== body.playerOneId, {
    message: 'Pemain tidak bisa berpasangan dengan dirinya sendiri',
    path: ['playerTwoId'],
  });
export type CreateRegistrationRequest = z.infer<typeof createRegistrationRequestSchema>;

export const updateRegistrationRequestSchema = z
  .object({
    paymentStatus: paymentStatusSchema.optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Isi minimal satu data',
  });
export type UpdateRegistrationRequest = z.infer<typeof updateRegistrationRequestSchema>;

/** `POST /admin/registrations/:id/confirm` — materialises a Team. */
export const confirmRegistrationRequestSchema = z.object({
  /** Overrides the default "Player A / Player B" team name. */
  teamDisplayName: z.string().trim().min(1).max(200).optional(),
});
export type ConfirmRegistrationRequest = z.infer<typeof confirmRegistrationRequestSchema>;

/** `POST /admin/registrations/:id/reject` */
export const rejectRegistrationRequestSchema = z.object({ reason: reasonSchema });
export type RejectRegistrationRequest = z.infer<typeof rejectRegistrationRequestSchema>;

/** `GET /admin/categories/:id/registrations?status=` */
export const listRegistrationsQuerySchema = z.object({
  status: registrationStatusSchema.optional(),
});
export type ListRegistrationsQuery = z.infer<typeof listRegistrationsQuerySchema>;
