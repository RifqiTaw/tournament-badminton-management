import { randomBytes } from 'node:crypto';

import type { CreateCommunityRequest, CreateInvitationRequest, UpdateMemberRoleRequest } from '@tournament/contracts';
import { communities, communityInvitations, communityMemberships, users } from '@tournament/database';
import { and, eq } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import type { CommunityRole } from './tenant-access.js';
import { hashValue, mayCreateCommunity, toIsoString } from './context.js';
import { fail } from './errors.js';

function communityDto(row: typeof communities.$inferSelect) {
  return { id: row.id, name: row.name, slug: row.slug, createdAt: toIsoString(row.createdAt) };
}

function invitationDto(row: typeof communityInvitations.$inferSelect) {
  return {
    id: row.id,
    communityId: row.communityId,
    email: row.email,
    role: row.role as 'ADMIN' | 'MEMBER',
    status: row.status,
    invitedBy: row.invitedBy,
    expiresAt: toIsoString(row.expiresAt),
    createdAt: toIsoString(row.createdAt),
  };
}

export function createCommunityService(context: ApplicationContext) {
  return {
    /** Atomically creates a community and grants its creator OWNER (MC-4). */
    async create(input: CreateCommunityRequest, principal: Principal) {
      if (!mayCreateCommunity(context.config, principal.email)) fail('FORBIDDEN', 'Komunitas baru hanya bisa dibuat oleh pengelola aplikasi');
      return context.db.transaction(async (transaction) => {
        const rows = await transaction.insert(communities).values({
          id: context.id(),
          name: input.name,
          slug: input.slug,
          createdBy: principal.id,
        }).returning();
        const community = rows[0];
        if (community === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan komunitas');
        await transaction.insert(communityMemberships).values({
          id: context.id(),
          communityId: community.id,
          userId: principal.id,
          role: 'OWNER',
        });
        return communityDto(community);
      });
    },

    async listMine(userId: string) {
      const rows = await context.db
        .select({
          id: communities.id,
          name: communities.name,
          slug: communities.slug,
          createdAt: communities.createdAt,
          role: communityMemberships.role,
        })
        .from(communityMemberships)
        .innerJoin(communities, eq(communityMemberships.communityId, communities.id))
        .where(eq(communityMemberships.userId, userId));
      return rows.map((row) => ({ id: row.id, name: row.name, slug: row.slug, createdAt: toIsoString(row.createdAt), role: row.role }));
    },

    async listMembers(communityId: string) {
      const rows = await context.db
        .select({
          membershipId: communityMemberships.id,
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
          role: communityMemberships.role,
          joinedAt: communityMemberships.createdAt,
        })
        .from(communityMemberships)
        .innerJoin(users, eq(communityMemberships.userId, users.id))
        .where(eq(communityMemberships.communityId, communityId));
      return rows.map((row) => ({ ...row, joinedAt: toIsoString(row.joinedAt) }));
    },

    /**
     * V1 member-role permissions: an OWNER may set any role (subject to the last-owner
     * guard below); an ADMIN may only move a member between ADMIN and MEMBER — never
     * touch an existing OWNER's role, and never grant OWNER.
     */
    async updateMemberRole(communityId: string, membershipId: string, input: UpdateMemberRoleRequest, actorRole: CommunityRole) {
      return context.db.transaction(async (transaction) => {
        const rows = await transaction
          .select()
          .from(communityMemberships)
          .where(and(eq(communityMemberships.id, membershipId), eq(communityMemberships.communityId, communityId)))
          .for('update');
        const membership = rows[0];
        if (membership === undefined) fail('NOT_FOUND', 'Keanggotaan tidak ditemukan');
        if (actorRole !== 'OWNER' && (membership.role === 'OWNER' || input.role === 'OWNER')) {
          fail('FORBIDDEN', 'Hanya pemilik yang bisa menjadikan orang lain pemilik atau mengubah peran pemilik lain');
        }

        if (membership.role === 'OWNER' && input.role !== 'OWNER') {
          const owners = await transaction
            .select({ id: communityMemberships.id })
            .from(communityMemberships)
            .where(and(eq(communityMemberships.communityId, communityId), eq(communityMemberships.role, 'OWNER')));
          if (owners.length <= 1) fail('VALIDATION_FAILED', 'Komunitas harus selalu punya minimal satu pemilik');
        }

        await transaction
          .update(communityMemberships)
          .set({ role: input.role, updatedAt: context.now().toISOString() })
          .where(eq(communityMemberships.id, membershipId));

        // Returns the same `CommunityMember` shape as `listMembers`, not the raw
        // `community_memberships` row — the frontend renders this directly as a member,
        // and a raw row has no `email`/`fullName`/`membershipId`/`joinedAt`.
        const rowsAfter = await transaction
          .select({
            membershipId: communityMemberships.id,
            userId: users.id,
            email: users.email,
            fullName: users.fullName,
            role: communityMemberships.role,
            joinedAt: communityMemberships.createdAt,
          })
          .from(communityMemberships)
          .innerJoin(users, eq(communityMemberships.userId, users.id))
          .where(eq(communityMemberships.id, membershipId));
        const updated = rowsAfter[0];
        if (updated === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui keanggotaan');
        return { ...updated, joinedAt: toIsoString(updated.joinedAt) };
      });
    },

    async removeMember(communityId: string, membershipId: string, actorRole: CommunityRole) {
      await context.db.transaction(async (transaction) => {
        const rows = await transaction
          .select()
          .from(communityMemberships)
          .where(and(eq(communityMemberships.id, membershipId), eq(communityMemberships.communityId, communityId)))
          .for('update');
        const membership = rows[0];
        if (membership === undefined) fail('NOT_FOUND', 'Keanggotaan tidak ditemukan');
        if (membership.role === 'OWNER' && actorRole !== 'OWNER') fail('FORBIDDEN', 'Hanya pemilik yang bisa mengeluarkan pemilik lain');

        if (membership.role === 'OWNER') {
          const owners = await transaction
            .select({ id: communityMemberships.id })
            .from(communityMemberships)
            .where(and(eq(communityMemberships.communityId, communityId), eq(communityMemberships.role, 'OWNER')));
          if (owners.length <= 1) fail('VALIDATION_FAILED', 'Komunitas harus selalu punya minimal satu pemilik');
        }

        await transaction.delete(communityMemberships).where(eq(communityMemberships.id, membershipId));
      });
    },

    async createInvitation(communityId: string, input: CreateInvitationRequest, actor: Principal) {
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(context.now().getTime() + context.config.COMMUNITY_INVITATION_TTL_SECONDS * 1000).toISOString();
      const rows = await context.db.insert(communityInvitations).values({
        id: context.id(),
        communityId,
        email: input.email.toLowerCase(),
        role: input.role,
        tokenHash: hashValue(token),
        invitedBy: actor.id,
        expiresAt,
      }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan undangan');
      return { ...invitationDto(row), token };
    },

    async listInvitations(communityId: string) {
      const rows = await context.db.select().from(communityInvitations).where(eq(communityInvitations.communityId, communityId));
      return rows.map(invitationDto);
    },

    async revokeInvitation(communityId: string, invitationId: string) {
      const rows = await context.db
        .update(communityInvitations)
        .set({ status: 'REVOKED' })
        .where(and(
          eq(communityInvitations.id, invitationId),
          eq(communityInvitations.communityId, communityId),
          eq(communityInvitations.status, 'PENDING'),
        ))
        .returning({ id: communityInvitations.id });
      if (rows.length === 0) fail('NOT_FOUND', 'Undangan yang menunggu tidak ditemukan');
    },

    async previewInvitation(token: string) {
      const rows = await context.db
        .select({
          communityName: communities.name,
          communitySlug: communities.slug,
          role: communityInvitations.role,
          email: communityInvitations.email,
          status: communityInvitations.status,
          expiresAt: communityInvitations.expiresAt,
        })
        .from(communityInvitations)
        .innerJoin(communities, eq(communityInvitations.communityId, communities.id))
        .where(eq(communityInvitations.tokenHash, hashValue(token)));
      const invitation = rows[0];
      if (invitation === undefined) fail('NOT_FOUND', 'Undangan tidak ditemukan');
      const status = invitation.status === 'PENDING' && invitation.expiresAt < context.now().toISOString() ? 'EXPIRED' : invitation.status;
      return { communityName: invitation.communityName, communitySlug: invitation.communitySlug, role: invitation.role as 'ADMIN' | 'MEMBER', email: invitation.email, status };
    },

    /** Accepting an invitation is the only way a `MEMBER`/`ADMIN` membership is granted — never self-selected (MC-5). */
    async acceptInvitation(token: string, principal: Principal) {
      return context.db.transaction(async (transaction) => {
        const rows = await transaction
          .select()
          .from(communityInvitations)
          .where(eq(communityInvitations.tokenHash, hashValue(token)))
          .for('update');
        const invitation = rows[0];
        if (invitation === undefined) fail('NOT_FOUND', 'Undangan tidak ditemukan');
        if (invitation.status !== 'PENDING') fail('VALIDATION_FAILED', 'Undangan ini sudah tidak berlaku');
        if (invitation.expiresAt < context.now().toISOString()) fail('VALIDATION_FAILED', 'Undangan ini sudah kedaluwarsa');
        if (invitation.email !== principal.email.toLowerCase()) fail('FORBIDDEN', 'Undangan ini dikirim ke alamat email lain');

        const existing = await transaction
          .select({ id: communityMemberships.id })
          .from(communityMemberships)
          .where(and(eq(communityMemberships.communityId, invitation.communityId), eq(communityMemberships.userId, principal.id)));
        if (existing.length === 0) {
          await transaction.insert(communityMemberships).values({
            id: context.id(),
            communityId: invitation.communityId,
            userId: principal.id,
            role: invitation.role,
          });
        }

        await transaction
          .update(communityInvitations)
          .set({ status: 'ACCEPTED', acceptedBy: principal.id, acceptedAt: context.now().toISOString() })
          .where(eq(communityInvitations.id, invitation.id));

        const communityRows = await transaction.select().from(communities).where(eq(communities.id, invitation.communityId));
        const community = communityRows[0];
        if (community === undefined) fail('INTERNAL_ERROR', 'Komunitas untuk undangan ini tidak ditemukan');
        return { ...communityDto(community), role: invitation.role as 'ADMIN' | 'MEMBER' };
      });
    },
  };
}

export type CommunityService = ReturnType<typeof createCommunityService>;
