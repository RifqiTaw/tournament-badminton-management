import type { Database, Transaction } from '@tournament/database';
import {
  bracketSlots,
  brackets,
  communityMemberships,
  courts,
  courtUnavailability,
  groups,
  matches,
  registrations,
  scheduleRuns,
  stages,
  teams,
  tournamentCategories,
  tournamentSessions,
  tournaments,
} from '@tournament/database';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from 'express';

import type { ApplicationContext } from './context.js';
import { fail } from './errors.js';

/**
 * The tenant boundary lives on `community_memberships`, never on a global user role
 * (multi-community migration, MC-6). A user's authority is always "what role do they
 * hold in the community that owns this specific resource" — resolved fresh on every
 * request, never cached on the access token or trusted from client input.
 */
export type CommunityRole = 'OWNER' | 'ADMIN' | 'MEMBER';
export const COMMUNITY_ADMIN_ROLES: readonly CommunityRole[] = ['OWNER', 'ADMIN'];

type Queryable = Database | Transaction;

export async function getMembershipRole(
  db: Queryable,
  userId: string,
  communityId: string,
): Promise<CommunityRole | undefined> {
  const rows = await db
    .select({ role: communityMemberships.role })
    .from(communityMemberships)
    .where(and(eq(communityMemberships.userId, userId), eq(communityMemberships.communityId, communityId)))
    .limit(1);
  return rows[0]?.role;
}

export async function hasCommunityAdminAccess(db: Queryable, userId: string, communityId: string): Promise<boolean> {
  const role = await getMembershipRole(db, userId, communityId);
  return role !== undefined && COMMUNITY_ADMIN_ROLES.includes(role);
}

/**
 * Every resource kind a tenant-authorization check might need to resolve back to its
 * owning community. Each derives transitively through the existing ownership chain
 * (`docs/database/database-design.md` composite-FK pattern) rather than carrying its
 * own `community_id`. Players are deliberately absent: a player is a global directory
 * identity owned by no community — see `player-directory-service.ts` for stewardship
 * and private-profile authorization.
 */
export type ResourceKind =
  | 'tournament'
  | 'category'
  | 'registration'
  | 'team'
  | 'stage'
  | 'group'
  | 'bracket'
  | 'bracketSlot'
  | 'match'
  | 'court'
  | 'session'
  | 'courtUnavailability'
  | 'scheduleRun';

/** Phase S2 scheduling records carry their tournament directly. */
async function communityIdThroughTournament(db: Queryable, table: typeof tournamentSessions | typeof courtUnavailability | typeof scheduleRuns, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(table)
    .innerJoin(tournaments, eq(table.tournamentId, tournaments.id))
    .where(eq(table.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForTournament(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db.select({ communityId: tournaments.communityId }).from(tournaments).where(eq(tournaments.id, id)).limit(1);
  return rows[0]?.communityId;
}

async function communityIdForCategory(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(tournamentCategories)
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(tournamentCategories.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForRegistration(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(registrations)
    .innerJoin(tournamentCategories, eq(registrations.categoryId, tournamentCategories.id))
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(registrations.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForTeam(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(teams)
    .innerJoin(tournamentCategories, eq(teams.categoryId, tournamentCategories.id))
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(teams.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForStage(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(stages)
    .innerJoin(tournamentCategories, eq(stages.categoryId, tournamentCategories.id))
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(stages.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForGroup(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(groups)
    .innerJoin(tournamentCategories, eq(groups.categoryId, tournamentCategories.id))
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(groups.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForBracket(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(brackets)
    .innerJoin(tournamentCategories, eq(brackets.categoryId, tournamentCategories.id))
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(brackets.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForBracketSlot(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(bracketSlots)
    .innerJoin(tournamentCategories, eq(bracketSlots.categoryId, tournamentCategories.id))
    .innerJoin(tournaments, eq(tournamentCategories.tournamentId, tournaments.id))
    .where(eq(bracketSlots.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForMatch(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(matches)
    .innerJoin(tournaments, eq(matches.tournamentId, tournaments.id))
    .where(eq(matches.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

async function communityIdForCourt(db: Queryable, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ communityId: tournaments.communityId })
    .from(courts)
    .innerJoin(tournaments, eq(courts.tournamentId, tournaments.id))
    .where(eq(courts.id, id))
    .limit(1);
  return rows[0]?.communityId;
}

export async function resolveCommunityId(db: Queryable, kind: ResourceKind, id: string): Promise<string | undefined> {
  switch (kind) {
    case 'tournament': return communityIdForTournament(db, id);
    case 'category': return communityIdForCategory(db, id);
    case 'registration': return communityIdForRegistration(db, id);
    case 'team': return communityIdForTeam(db, id);
    case 'stage': return communityIdForStage(db, id);
    case 'group': return communityIdForGroup(db, id);
    case 'bracket': return communityIdForBracket(db, id);
    case 'bracketSlot': return communityIdForBracketSlot(db, id);
    case 'match': return communityIdForMatch(db, id);
    case 'court': return communityIdForCourt(db, id);
    case 'session': return communityIdThroughTournament(db, tournamentSessions, id);
    case 'courtUnavailability': return communityIdThroughTournament(db, courtUnavailability, id);
    case 'scheduleRun': return communityIdThroughTournament(db, scheduleRuns, id);
  }
}

/**
 * Express middleware: the route param `paramName` names an EXISTING resource of kind
 * `kind`. Resolves its owning community, requires the caller to hold OWNER/ADMIN in
 * that community, and attaches `request.communityId`/`request.communityRole` for
 * downstream handlers. 404s before 403s so a member of a foreign community cannot use
 * the error code to distinguish "wrong tenant" from "does not exist".
 *
 * A bare string names the route param holding the resource id (the common case); a
 * full `{ in, field }` source also covers a query param (`GET /matches?tournamentId=`)
 * or a body field, for the handful of routes keyed that way.
 */
export type FieldSource = { readonly in: 'params' | 'query' | 'body'; readonly field: string };

function readField(request: Parameters<RequestHandler>[0], source: FieldSource): string | undefined {
  const bag = source.in === 'params' ? request.params : source.in === 'query' ? request.query : (request.body as Record<string, unknown>);
  const value = (bag as Record<string, unknown>)[source.field];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function requireTenantAdmin(
  context: ApplicationContext,
  kind: ResourceKind,
  source: string | FieldSource = 'id',
): RequestHandler {
  const resolved: FieldSource = typeof source === 'string' ? { in: 'params', field: source } : source;
  return async (request, _response, next) => {
    try {
      if (request.principal === undefined) fail('UNAUTHORIZED', 'Silakan masuk terlebih dahulu');
      const id = readField(request, resolved);
      if (id === undefined) fail('VALIDATION_FAILED', `${resolved.field} wajib diisi`);
      const communityId = await resolveCommunityId(context.db, kind, id);
      if (communityId === undefined) fail('NOT_FOUND', 'Data yang diminta tidak ditemukan');
      const role = await getMembershipRole(context.db, request.principal.id, communityId);
      if (role === undefined || !COMMUNITY_ADMIN_ROLES.includes(role)) {
        fail('FORBIDDEN', 'Peran Anda di komunitas ini tidak boleh melakukan aksi ini');
      }
      request.communityId = communityId;
      request.communityRole = role;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export type CommunityIdSource = FieldSource;

/**
 * Express middleware for routes where the community itself is named directly —
 * by a route param (community/member/invitation management), a query param (listing
 * tournaments scoped to "my current community"), or a body field (creating a
 * tournament, where there is no existing resource yet to derive tenancy from). Either
 * way the caller's membership in THAT specific named community is verified before
 * anything is read or created — never trusted at face value (MC-6).
 *
 * A bare string is shorthand for `{ in: 'params', field: <string> }`, the common case.
 */
export function requireCommunityRole(
  context: ApplicationContext,
  allowed: readonly CommunityRole[],
  source: string | CommunityIdSource = 'communityId',
): RequestHandler {
  const resolved: CommunityIdSource = typeof source === 'string' ? { in: 'params', field: source } : source;
  return async (request, _response, next) => {
    try {
      if (request.principal === undefined) fail('UNAUTHORIZED', 'Silakan masuk terlebih dahulu');
      const communityId = readField(request, resolved);
      if (communityId === undefined) fail('VALIDATION_FAILED', `${resolved.field} wajib diisi`);
      const role = await getMembershipRole(context.db, request.principal.id, communityId);
      if (role === undefined || !allowed.includes(role)) {
        fail('FORBIDDEN', 'Peran Anda di komunitas ini tidak boleh melakukan aksi ini');
      }
      request.communityId = communityId;
      request.communityRole = role;
      next();
    } catch (error) {
      next(error);
    }
  };
}
