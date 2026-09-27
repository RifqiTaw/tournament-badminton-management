import { z } from 'zod';

import { entityIdSchema, isoDateTimeSchema, nonEmptyTextSchema, slugSchema } from '../common/primitives.js';

/**
 * Community resources — the tenant boundary (docs/architecture: Community = tenant
 * boundary, Tournament = competition container). A user's authority is never global:
 * it is granted per community via `CommunityMembership`, and a single user may hold
 * different roles in different communities at once.
 *
 * `OWNER` is not grantable through an invitation in V1 — a community always has
 * exactly the owner(s) created by `createCommunity`/explicit promotion; ownership
 * transfer is out of scope (see the migration report).
 */

export const communityRoleSchema = z.enum(['OWNER', 'ADMIN', 'MEMBER']);
export type CommunityRole = z.infer<typeof communityRoleSchema>;

/** The subset of roles grantable through an invitation. */
export const invitableRoleSchema = z.enum(['ADMIN', 'MEMBER']);
export type InvitableRole = z.infer<typeof invitableRoleSchema>;

export const communitySchema = z.object({
  id: entityIdSchema,
  name: nonEmptyTextSchema,
  slug: slugSchema,
  createdAt: isoDateTimeSchema,
});
export type Community = z.infer<typeof communitySchema>;

export const createCommunityRequestSchema = z.object({
  name: nonEmptyTextSchema.max(200),
  slug: slugSchema,
});
export type CreateCommunityRequest = z.infer<typeof createCommunityRequestSchema>;

/** One row of "communities I belong to": the community plus my own role in it. */
export const myCommunitySchema = communitySchema.extend({
  role: communityRoleSchema,
});
export type MyCommunity = z.infer<typeof myCommunitySchema>;

/** A member row for the community members page: identity plus role, not a bare id. */
export const communityMemberSchema = z.object({
  membershipId: entityIdSchema,
  userId: entityIdSchema,
  email: z.email(),
  fullName: nonEmptyTextSchema,
  role: communityRoleSchema,
  joinedAt: isoDateTimeSchema,
});
export type CommunityMember = z.infer<typeof communityMemberSchema>;

export const updateMemberRoleRequestSchema = z.object({
  role: communityRoleSchema,
});
export type UpdateMemberRoleRequest = z.infer<typeof updateMemberRoleRequestSchema>;

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

export const invitationStatusSchema = z.enum(['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED']);
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;

export const createInvitationRequestSchema = z.object({
  email: z.email(),
  role: invitableRoleSchema,
});
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;

export const communityInvitationSchema = z.object({
  id: entityIdSchema,
  communityId: entityIdSchema,
  email: z.email(),
  role: invitableRoleSchema,
  status: invitationStatusSchema,
  invitedBy: entityIdSchema,
  expiresAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
});
export type CommunityInvitation = z.infer<typeof communityInvitationSchema>;

/** What an invited user is shown before deciding to accept; the token is never echoed. */
export const invitationPreviewSchema = z.object({
  communityName: nonEmptyTextSchema,
  communitySlug: slugSchema,
  role: invitableRoleSchema,
  email: z.email(),
  status: invitationStatusSchema,
});
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;
