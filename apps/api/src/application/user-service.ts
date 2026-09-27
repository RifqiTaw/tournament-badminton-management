import type { CreateScorerAssignmentRequest } from '@tournament/contracts';
import { communityMemberships, scorerAssignments } from '@tournament/database';
import { and, eq } from 'drizzle-orm';

import type { ApplicationContext } from './context.js';
import { toIsoString } from './context.js';
import { fail } from './errors.js';

export function createUserService(context: ApplicationContext) {
  return {
    /**
     * A scorer is an authenticated user with a `ScorerAssignment` — never a global
     * role (MC-7). `communityId` is the assignment's own tournament's community,
     * already resolved and verified by the caller's tenant-authorization middleware;
     * the target user must also belong to it, or the assignment would hand scoring
     * authority to someone outside the tenant.
     */
    async assign(userId: string, input: CreateScorerAssignmentRequest, communityId: string) {
      const user = await context.db.query.users.findFirst({ where: (table, operators) => operators.eq(table.id, userId) });
      if (user === undefined) fail('NOT_FOUND', 'User was not found');
      const membership = await context.db
        .select({ id: communityMemberships.id })
        .from(communityMemberships)
        .where(and(eq(communityMemberships.userId, userId), eq(communityMemberships.communityId, communityId)))
        .limit(1);
      if (membership.length === 0) fail('VALIDATION_FAILED', 'The target user is not a member of this community');
      const rows = await context.db.insert(scorerAssignments).values({
        id: context.id(),
        userId,
        tournamentId: input.tournamentId,
        courtId: input.courtId ?? null,
        categoryId: input.categoryId ?? null,
      }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'Assignment insert returned no row');
      return { id: row.id, userId: row.userId, tournamentId: row.tournamentId, courtId: row.courtId, categoryId: row.categoryId, createdAt: toIsoString(row.assignedAt) };
    },

    async remove(id: string) {
      const rows = await context.db.delete(scorerAssignments).where(eq(scorerAssignments.id, id)).returning({ id: scorerAssignments.id });
      if (rows.length === 0) fail('NOT_FOUND', 'Assignment was not found');
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
