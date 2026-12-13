import { randomBytes } from 'node:crypto';

import type { LoginRequest, RegisterRequest } from '@tournament/contracts';
import { communities, communityInvitations, communityMemberships, refreshSessions, scorerAssignments, users } from '@tournament/database';
import { and, eq, gt, isNotNull, isNull, or } from 'drizzle-orm';
import { SignJWT, jwtVerify } from 'jose';

import type { ApplicationContext, Principal } from './context.js';
import { hashValue, mayCreateCommunity, toIsoString } from './context.js';
import { fail } from './errors.js';
import { hashPassword, verifyPassword } from './passwords.js';

function jwtKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

function publicUser(user: typeof users.$inferSelect) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt === null ? null : toIsoString(user.lastLoginAt),
    createdAt: toIsoString(user.createdAt),
    updatedAt: toIsoString(user.updatedAt),
  };
}

async function issueAccessToken(context: ApplicationContext, user: typeof users.$inferSelect) {
  const expiresIn = context.config.ACCESS_TOKEN_TTL_SECONDS;
  const accessToken = await new SignJWT({ email: user.email })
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

/** How long a replaced refresh token is accepted even though its replacement is already in use (two tabs). */
const REFRESH_REUSE_GRACE_MS = 60_000;
/**
 * How long a replaced token is still accepted while its replacement has never been used:
 * the answer carrying it was most likely lost, and the device only holds the old one.
 */
const REFRESH_LOST_ANSWER_MS = 24 * 60 * 60 * 1000;

export function createAuthService(context: ApplicationContext) {
  return {
    /**
     * Self-registration: identity only, never a role or a community (MC-4). There is no
     * "first admin" bootstrap — a registered user gains authority only by creating or
     * being invited into a community. Accounts are for event staff, so unless
     * OPEN_REGISTRATION is set one needs a pending invitation sent to that email.
     */
    async register(input: RegisterRequest) {
      if (!context.config.OPEN_REGISTRATION) {
        const invitation = input.invitationToken === undefined ? undefined : (await context.db
          .select({ email: communityInvitations.email })
          .from(communityInvitations)
          .where(and(
            eq(communityInvitations.tokenHash, hashValue(input.invitationToken)),
            eq(communityInvitations.status, 'PENDING'),
            gt(communityInvitations.expiresAt, context.now().toISOString()),
          )))[0];
        if (invitation === undefined) fail('FORBIDDEN', 'Pendaftaran akun hanya lewat undangan panitia');
        if (invitation.email !== input.email.toLowerCase()) fail('FORBIDDEN', 'Pakai alamat email yang diundang');
      }

      const existing = await context.db.query.users.findFirst({
        where: (table, operators) => operators.eq(table.email, input.email.toLowerCase()),
      });
      if (existing !== undefined) fail('VALIDATION_FAILED', 'Sudah ada akun dengan email ini');

      const passwordHash = await hashPassword(input.password);
      const rows = await context.db.insert(users).values({
        id: context.id(),
        email: input.email.toLowerCase(),
        passwordHash,
        fullName: input.fullName,
      }).returning();
      const user = rows[0];
      if (user === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan pengguna');

      const refresh = await context.db.transaction((transaction) => createRefreshSession(context, user.id, transaction));
      return { ...(await issueAccessToken(context, user)), user: publicUser(user), refreshToken: refresh.token };
    },

    async login(input: LoginRequest) {
      const user = await context.db.query.users.findFirst({
        where: (table, operators) => operators.eq(table.email, input.email.toLowerCase()),
      });
      if (user === undefined || !user.isActive || !(await verifyPassword(user.passwordHash, input.password))) {
        fail('UNAUTHORIZED', 'Email atau kata sandi salah');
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
        // A replaced token can still count: the answer carrying its replacement can be
        // lost (a TV dozing off, a dropped connection), and the client then retries with
        // the token it still holds.
        const graceStart = context.now().getTime() - REFRESH_REUSE_GRACE_MS;
        const lostAnswerStart = new Date(context.now().getTime() - REFRESH_LOST_ANSWER_MS).toISOString();
        const sessionRows = await transaction
          .select()
          .from(refreshSessions)
          .where(
            and(
              eq(refreshSessions.tokenHash, hashValue(token)),
              // Only a rotation, never a sign-out: a signed-out session has no replacement.
              or(isNull(refreshSessions.revokedAt), and(gt(refreshSessions.revokedAt, lostAnswerStart), isNotNull(refreshSessions.replacedById))),
              gt(refreshSessions.expiresAt, now),
            ),
          )
          .for('update');
        const session = sessionRows[0];
        if (session === undefined) fail('UNAUTHORIZED', 'Sesi sudah berakhir. Silakan masuk lagi.');

        if (session.revokedAt !== null && session.replacedById !== null && Date.parse(session.revokedAt) <= graceStart) {
          // Past the grace, only an untouched replacement (not refreshed, not signed out) shows it was never received.
          const [next] = await transaction.select({ revokedAt: refreshSessions.revokedAt }).from(refreshSessions).where(eq(refreshSessions.id, session.replacedById)).for('update');
          if (next === undefined || next.revokedAt !== null) fail('UNAUTHORIZED', 'Sesi sudah berakhir. Silakan masuk lagi.');
        }

        const userRows = await transaction.select().from(users).where(eq(users.id, session.userId));
        const user = userRows[0];
        if (user === undefined || !user.isActive) fail('UNAUTHORIZED', 'Akun ini tidak aktif');

        const replacement = await createRefreshSession(context, user.id, transaction);
        // A reuse keeps the session's first revocation time, so neither window stretches by
        // being used; it only points at the newest replacement, the one the device should now hold.
        await transaction
          .update(refreshSessions)
          .set({ revokedAt: session.revokedAt ?? now, replacedById: replacement.id })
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
        if (verified.payload.sub === undefined || typeof verified.payload.email !== 'string') {
          fail('UNAUTHORIZED', 'Sesi tidak valid. Silakan masuk lagi.');
        }
        const user = await context.db.query.users.findFirst({
          where: (table, operators) => operators.and(
            operators.eq(table.id, verified.payload.sub as string),
            operators.eq(table.isActive, true),
          ),
        });
        if (user === undefined) fail('UNAUTHORIZED', 'Akun tidak aktif atau sudah tidak ada');
        return { id: user.id, email: user.email };
      } catch (error) {
        if (error instanceof Error && error.name === 'ApplicationError') throw error;
        fail('UNAUTHORIZED', 'Sesi sudah berakhir. Silakan masuk lagi.');
      }
    },

    async me(userId: string) {
      const user = await context.db.query.users.findFirst({
        where: (table, operators) => operators.eq(table.id, userId),
      });
      if (user === undefined) fail('NOT_FOUND', 'Pengguna tidak ditemukan');
      const [assignments, memberships] = await Promise.all([
        context.db.select().from(scorerAssignments).where(eq(scorerAssignments.userId, userId)),
        context.db
          .select({
            id: communities.id,
            name: communities.name,
            slug: communities.slug,
            createdAt: communities.createdAt,
            role: communityMemberships.role,
          })
          .from(communityMemberships)
          .innerJoin(communities, eq(communityMemberships.communityId, communities.id))
          .where(eq(communityMemberships.userId, userId)),
      ]);
      return {
        user: publicUser(user),
        canCreateCommunity: mayCreateCommunity(context.config, user.email),
        communities: memberships.map((membership) => ({
          id: membership.id,
          name: membership.name,
          slug: membership.slug,
          role: membership.role,
          createdAt: toIsoString(membership.createdAt),
        })),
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
