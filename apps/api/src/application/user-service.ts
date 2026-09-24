import type { CreateScorerAssignmentRequest, CreateUserRequest } from '@tournament/contracts';
import { scorerAssignments, users } from '@tournament/database';
import argon2 from 'argon2';
import { asc, eq } from 'drizzle-orm';

import type { ApplicationContext } from './context.js';
import { toIsoString } from './context.js';
import { fail } from './errors.js';

function userDto(row: typeof users.$inferSelect) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    role: row.role,
    isActive: row.isActive,
    lastLoginAt: row.lastLoginAt === null ? null : toIsoString(row.lastLoginAt),
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

export function createUserService(context: ApplicationContext) {
  return {
    async list() {
      const rows = await context.db.select().from(users).orderBy(asc(users.fullName));
      return rows.map(userDto);
    },

    async create(input: CreateUserRequest) {
      const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
      const rows = await context.db.insert(users).values({
        id: context.id(),
        email: input.email.toLowerCase(),
        passwordHash,
        fullName: input.fullName,
        role: input.role,
        isActive: input.isActive ?? true,
      }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'User insert returned no row');
      return userDto(row);
    },

    async assign(userId: string, input: CreateScorerAssignmentRequest) {
      const user = await context.db.query.users.findFirst({ where: (table, operators) => operators.eq(table.id, userId) });
      if (user === undefined) fail('NOT_FOUND', 'User was not found');
      if (user.role !== 'SCORER') fail('INVALID_TEAM_STATE', 'Only scorer users can receive scorer assignments');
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
