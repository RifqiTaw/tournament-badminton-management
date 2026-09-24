import { randomBytes } from 'node:crypto';

import type { LoginRequest } from '@tournament/contracts';
import { refreshSessions, scorerAssignments, users } from '@tournament/database';
import argon2 from 'argon2';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { SignJWT, jwtVerify } from 'jose';

import type { ApplicationContext, Principal } from './context.js';
import { hashValue, toIsoString } from './context.js';
import { fail } from './errors.js';

function jwtKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

function publicUser(user: typeof users.$inferSelect) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt === null ? null : toIsoString(user.lastLoginAt),
    createdAt: toIsoString(user.createdAt),
    updatedAt: toIsoString(user.updatedAt),
  };
}

async function issueAccessToken(context: ApplicationContext, user: typeof users.$inferSelect) {
  const expiresIn = context.config.ACCESS_TOKEN_TTL_SECONDS;
  const accessToken = await new SignJWT({ email: user.email, role: user.role })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${expiresIn}s`)
    .sign(jwtKey(context.config.JWT_SECRET));
  return { accessToken, expiresIn };
}

async function createRefreshSession(
  context: ApplicationContext,
  userId: string,
  transaction: Parameters<Parameters<ApplicationContext['db']['transaction']>[0]>[0],
) {
  const token = randomBytes(48).toString('base64url');
  const expiresAt = new Date(context.now().getTime() + context.config.REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();
  const id = context.id();
  await transaction.insert(refreshSessions).values({
    id,
    userId,
    tokenHash: hashValue(token),
    expiresAt,
  });
  return { id, token };
}

export function createAuthService(context: ApplicationContext) {
  return {
    async login(input: LoginRequest) {
      const user = await context.db.query.users.findFirst({
        where: (table, operators) => operators.eq(table.email, input.email.toLowerCase()),
      });
      if (user === undefined || !user.isActive || !(await argon2.verify(user.passwordHash, input.password))) {
        fail('UNAUTHORIZED', 'Invalid email or password');
      }

      const loggedInAt = context.now().toISOString();
      const refresh = await context.db.transaction(async (transaction) => {
        await transaction
          .update(users)
          .set({ lastLoginAt: loggedInAt, updatedAt: loggedInAt })
          .where(eq(users.id, user.id));
        return createRefreshSession(context, user.id, transaction);
      });
      return { ...(await issueAccessToken(context, user)), user: publicUser({ ...user, lastLoginAt: loggedInAt, updatedAt: loggedInAt }), refreshToken: refresh.token };
    },

    async refresh(token: string) {
      const now = context.now().toISOString();
      return context.db.transaction(async (transaction) => {
        const sessionRows = await transaction
          .select()
          .from(refreshSessions)
          .where(
            and(
              eq(refreshSessions.tokenHash, hashValue(token)),
              isNull(refreshSessions.revokedAt),
              gt(refreshSessions.expiresAt, now),
            ),
          )
          .for('update');
        const session = sessionRows[0];
        if (session === undefined) fail('UNAUTHORIZED', 'Refresh token is invalid or expired');

        const userRows = await transaction.select().from(users).where(eq(users.id, session.userId));
        const user = userRows[0];
        if (user === undefined || !user.isActive) fail('UNAUTHORIZED', 'User is inactive');

        const replacement = await createRefreshSession(context, user.id, transaction);
        await transaction
          .update(refreshSessions)
          .set({ revokedAt: now, replacedById: replacement.id })
          .where(eq(refreshSessions.id, session.id));
        return {
          ...(await issueAccessToken(context, user)),
          user: publicUser(user),
          refreshToken: replacement.token,
        };
      });
    },

    async logout(token: string | undefined) {
      if (token !== undefined) {
        await context.db
          .update(refreshSessions)
          .set({ revokedAt: context.now().toISOString() })
          .where(and(eq(refreshSessions.tokenHash, hashValue(token)), isNull(refreshSessions.revokedAt)));
      }
    },

    async authenticate(token: string): Promise<Principal> {
      try {
        const verified = await jwtVerify(token, jwtKey(context.config.JWT_SECRET), { algorithms: ['HS256'] });
        if (
          verified.payload.sub === undefined ||
          typeof verified.payload.email !== 'string' ||
          (verified.payload.role !== 'ADMIN' && verified.payload.role !== 'SCORER')
        ) {
          fail('UNAUTHORIZED', 'Access token payload is invalid');
        }
        const user = await context.db.query.users.findFirst({
          where: (table, operators) => operators.and(
            operators.eq(table.id, verified.payload.sub as string),
            operators.eq(table.isActive, true),
          ),
        });
        if (user === undefined) fail('UNAUTHORIZED', 'User is inactive or no longer exists');
        return { id: user.id, email: user.email, role: user.role };
      } catch (error) {
        if (error instanceof Error && error.name === 'ApplicationError') throw error;
        fail('UNAUTHORIZED', 'Access token is invalid or expired');
      }
    },

    async me(userId: string) {
      const user = await context.db.query.users.findFirst({
        where: (table, operators) => operators.eq(table.id, userId),
      });
      if (user === undefined) fail('NOT_FOUND', 'User was not found');
      const assignments = await context.db
        .select()
        .from(scorerAssignments)
        .where(eq(scorerAssignments.userId, userId));
      return {
        user: publicUser(user),
        assignments: assignments.map((assignment) => ({
          id: assignment.id,
          userId: assignment.userId,
          tournamentId: assignment.tournamentId,
          courtId: assignment.courtId,
          categoryId: assignment.categoryId,
          createdAt: toIsoString(assignment.assignedAt),
        })),
      };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
