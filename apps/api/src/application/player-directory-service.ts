import type {
  AddPlayerAffiliationRequest,
  ClubSummary,
  CommunityPlayerPrivateProfile,
  CreateClubRequest,
  CreatePlayerRequest,
  PlayerAffiliation,
  PlayerClubLabel,
  PlayerDirectoryDetail,
  PlayerDirectorySummary,
  RegistrationPlayerSnapshot,
  SearchClubsQuery,
  SearchPlayerDirectoryQuery,
  UpdatePlayerRequest,
  UpsertCommunityPlayerProfileRequest,
} from '@tournament/contracts';
import { registrationPlayerSnapshotSchema } from '@tournament/contracts';
import type { Database, Transaction } from '@tournament/database';
import {
  clubs,
  communityPlayerProfiles,
  playerAffiliations,
  players,
  playerStewardships,
  registrations,
  tournamentCategories,
  tournaments,
} from '@tournament/database';
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail } from './errors.js';

type Queryable = Database | Transaction;
type PlayerRow = typeof players.$inferSelect;
type ClubRow = typeof clubs.$inferSelect;
export type SnapshotSource = RegistrationPlayerSnapshot['source'];

/** Shared identity as currently recorded in the master directory. */
export interface SharedIdentity {
  readonly id: string;
  readonly fullName: string;
  readonly displayName: string | null;
  readonly gradeLabel: string | null;
  readonly gradeScheme: string | null;
  readonly club: PlayerClubLabel | null;
  readonly city: string | null;
  readonly country: string | null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function clubSummary(row: ClubRow): ClubSummary {
  return { id: row.id, name: row.name, city: row.city };
}

/** The current primary club for each player, keyed by player id. */
async function currentPrimaryClubs(db: Queryable, playerIds: readonly string[]): Promise<Map<string, ClubRow>> {
  if (playerIds.length === 0) return new Map();
  const rows = await db
    .select({ playerId: playerAffiliations.playerId, club: clubs })
    .from(playerAffiliations)
    .innerJoin(clubs, eq(playerAffiliations.clubId, clubs.id))
    .where(and(inArray(playerAffiliations.playerId, [...playerIds]), eq(playerAffiliations.isPrimary, true), isNull(playerAffiliations.endedAt)));
  return new Map(rows.map((row) => [row.playerId, row.club]));
}

function clubLabel(player: PlayerRow, primary: ClubRow | undefined): PlayerClubLabel | null {
  if (primary !== undefined) return { id: primary.id, name: primary.name };
  // Preserved pre-directory free text: shown, but never treated as a verified Club.
  const legacy = player.legacyClubName?.trim();
  return legacy ? { id: null, name: legacy } : null;
}

export async function loadSharedIdentities(db: Queryable, playerIds: readonly string[]): Promise<Map<string, SharedIdentity>> {
  const ids = [...new Set(playerIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(players).where(inArray(players.id, ids));
  const primary = await currentPrimaryClubs(db, ids);
  return new Map(rows.map((row) => [row.id, {
    id: row.id,
    fullName: row.fullName,
    displayName: row.displayName,
    gradeLabel: row.gradeLabel,
    gradeScheme: row.gradeScheme,
    club: clubLabel(row, primary.get(row.id)),
    city: row.city,
    country: row.country,
  }]));
}

export function snapshotOf(identity: SharedIdentity, source: SnapshotSource, capturedAt: Date): RegistrationPlayerSnapshot {
  return {
    schemaVersion: 1,
    source,
    capturedAt: capturedAt.toISOString(),
    playerId: identity.id,
    fullName: identity.fullName,
    displayName: identity.displayName,
    gradeLabel: identity.gradeLabel,
    gradeScheme: identity.gradeScheme,
    club: identity.club,
    city: identity.city,
    country: identity.country,
  };
}

/** A stored snapshot, or undefined when absent/unreadable (never a guess). */
export function readSnapshot(value: unknown): RegistrationPlayerSnapshot | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = registrationPlayerSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export async function hasStewardship(db: Queryable, communityId: string, playerId: string): Promise<boolean> {
  const rows = await db
    .select({ id: playerStewardships.id })
    .from(playerStewardships)
    .where(and(eq(playerStewardships.communityId, communityId), eq(playerStewardships.playerId, playerId)))
    .limit(1);
  return rows.length > 0;
}

export function createPlayerDirectoryService(context: ApplicationContext) {
  async function loadActivePlayer(db: Queryable, id: string): Promise<PlayerRow> {
    const rows = await db.select().from(players).where(and(eq(players.id, id), isNull(players.deletedAt))).limit(1);
    const row = rows[0];
    if (row === undefined) fail('NOT_FOUND', 'Player was not found');
    return row;
  }

  /** Shared-identity writes require the acting community's stewardship (checked after existence: 404 before 403). */
  async function requireSteward(db: Queryable, communityId: string, playerId: string): Promise<PlayerRow> {
    const player = await loadActivePlayer(db, playerId);
    if (!(await hasStewardship(db, communityId, playerId))) {
      fail('FORBIDDEN', 'Only a community that stewards this player can change its shared identity');
    }
    return player;
  }

  async function resolveClub(
    transaction: Transaction,
    selection: { kind: 'EXISTING'; clubId: string } | { kind: 'NEW'; name: string; city?: string | undefined },
    communityId: string,
    actor: Principal,
  ): Promise<ClubRow> {
    if (selection.kind === 'EXISTING') {
      const rows = await transaction.select().from(clubs).where(eq(clubs.id, selection.clubId)).limit(1);
      const club = rows[0];
      if (club === undefined) fail('NOT_FOUND', 'Club was not found', { clubId: selection.clubId });
      return club;
    }
    const rows = await transaction.insert(clubs).values({
      id: context.id(),
      name: selection.name,
      city: selection.city ?? null,
      createdByCommunityId: communityId,
      createdBy: actor.id,
    }).returning();
    const club = rows[0];
    if (club === undefined) fail('INTERNAL_ERROR', 'Club insert returned no row');
    return club;
  }

  async function summaries(db: Queryable, rows: readonly PlayerRow[], actingCommunityId: string): Promise<PlayerDirectorySummary[]> {
    const ids = rows.map((row) => row.id);
    const primary = await currentPrimaryClubs(db, ids);
    const stewarded = ids.length === 0
      ? new Set<string>()
      : new Set((await db
        .select({ playerId: playerStewardships.playerId })
        .from(playerStewardships)
        .where(and(eq(playerStewardships.communityId, actingCommunityId), inArray(playerStewardships.playerId, ids)))).map((row) => row.playerId));
    return rows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      displayName: row.displayName,
      gradeLabel: row.gradeLabel,
      gradeScheme: row.gradeScheme,
      club: clubLabel(row, primary.get(row.id)),
      city: row.city,
      country: row.country,
      isManagedByActingCommunity: stewarded.has(row.id),
    }));
  }

  async function detail(db: Queryable, playerId: string, actingCommunityId: string): Promise<PlayerDirectoryDetail> {
    const player = await loadActivePlayer(db, playerId);
    const [summary] = await summaries(db, [player], actingCommunityId);
    const affiliationRows = await db
      .select({ affiliation: playerAffiliations, club: clubs })
      .from(playerAffiliations)
      .innerJoin(clubs, eq(playerAffiliations.clubId, clubs.id))
      .where(eq(playerAffiliations.playerId, playerId))
      .orderBy(desc(playerAffiliations.startedAt));
    const affiliations: PlayerAffiliation[] = affiliationRows.map(({ affiliation, club }) => ({
      id: affiliation.id,
      club: clubSummary(club),
      isPrimary: affiliation.isPrimary,
      startedAt: toIsoString(affiliation.startedAt),
      endedAt: toIsoStringOrNull(affiliation.endedAt),
    }));
    return { ...summary!, affiliations, createdAt: toIsoString(player.createdAt), updatedAt: toIsoString(player.updatedAt) };
  }

  function profileDto(communityId: string, playerId: string, row: typeof communityPlayerProfiles.$inferSelect | undefined): CommunityPlayerPrivateProfile {
    return {
      communityId,
      playerId,
      contactEmail: row?.contactEmail ?? null,
      contactPhone: row?.contactPhone ?? null,
      birthDate: row?.birthDate ?? null,
      gender: (row?.gender ?? null) as CommunityPlayerPrivateProfile['gender'],
      notes: row?.notes ?? null,
      updatedAt: row === undefined ? null : toIsoString(row.updatedAt),
    };
  }

  return {
    /**
     * Global directory search. Deliberately NOT filtered by creator or steward: any
     * OWNER/ADMIN of any community may find any non-archived player (unless the caller
     * narrows with `scope`). Returns shared fields only.
     */
    async search(query: SearchPlayerDirectoryQuery) {
      const filters: SQL[] = [isNull(players.deletedAt)];
      if (query.q) {
        const pattern = `%${escapeLike(query.q)}%`;
        filters.push(or(ilike(players.fullName, pattern), ilike(players.displayName, pattern))!);
      }
      if (query.club) {
        const pattern = `%${escapeLike(query.club)}%`;
        filters.push(sql`(exists (select 1 from ${playerAffiliations} inner join ${clubs} on ${clubs.id} = ${playerAffiliations.clubId} where ${playerAffiliations.playerId} = ${players.id} and ${playerAffiliations.endedAt} is null and ${clubs.name} ilike ${pattern}) or ${players.legacyClubName} ilike ${pattern})`);
      }
      if (query.gradeLabel) filters.push(sql`lower(${players.gradeLabel}) = lower(${query.gradeLabel})`);
      if (query.scope === 'MANAGED') {
        filters.push(sql`exists (select 1 from ${playerStewardships} where ${playerStewardships.playerId} = ${players.id} and ${playerStewardships.communityId} = ${query.communityId})`);
      }
      if (query.scope === 'REGISTERED') {
        filters.push(sql`exists (select 1 from ${registrations} inner join ${tournamentCategories} on ${tournamentCategories.id} = ${registrations.categoryId} inner join ${tournaments} on ${tournaments.id} = ${tournamentCategories.tournamentId} where ${tournaments.communityId} = ${query.communityId} and (${registrations.playerOneId} = ${players.id} or ${registrations.playerTwoId} = ${players.id}))`);
      }
      const where = and(...filters);
      const [totalRow] = await context.db.select({ value: count() }).from(players).where(where);
      const rows = await context.db
        .select()
        .from(players)
        .where(where)
        .orderBy(asc(sql`lower(${players.fullName})`), asc(players.id))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize);
      return {
        items: await summaries(context.db, rows, query.communityId),
        pagination: { page: query.page, pageSize: query.pageSize, total: Number(totalRow?.value ?? 0) },
      };
    },

    get: (playerId: string, actingCommunityId: string) => detail(context.db, playerId, actingCommunityId),

    /**
     * Creates a GLOBAL player from inside the acting community, atomically with its
     * initial stewardship, selected affiliation and (optional) private profile. Creates
     * no registration, team or tournament participation.
     */
    async create(input: CreatePlayerRequest, actor: Principal): Promise<PlayerDirectoryDetail> {
      return context.db.transaction(async (transaction) => {
        const playerId = context.id();
        await transaction.insert(players).values({
          id: playerId,
          originCommunityId: input.communityId,
          fullName: input.fullName,
          displayName: input.displayName ?? null,
          gradeLabel: input.gradeLabel ?? null,
          gradeScheme: input.gradeScheme ?? null,
          city: input.city ?? null,
          country: input.country ?? null,
        });
        await transaction.insert(playerStewardships).values({
          id: context.id(),
          communityId: input.communityId,
          playerId,
          grantReason: 'CREATED',
          grantedBy: actor.id,
        });
        if (input.club.kind !== 'NONE') {
          const club = await resolveClub(transaction, input.club, input.communityId, actor);
          await transaction.insert(playerAffiliations).values({
            id: context.id(),
            playerId,
            clubId: club.id,
            isPrimary: true,
            recordedByCommunityId: input.communityId,
            recordedBy: actor.id,
          });
        }
        const privateProfile = input.privateProfile ?? {};
        if (Object.values(privateProfile).some((value) => value !== undefined && value !== null && value !== '')) {
          await transaction.insert(communityPlayerProfiles).values({
            id: context.id(),
            communityId: input.communityId,
            playerId,
            contactEmail: privateProfile.contactEmail ?? null,
            contactPhone: privateProfile.contactPhone ?? null,
            birthDate: privateProfile.birthDate ?? null,
            gender: privateProfile.gender ?? null,
            notes: privateProfile.notes ?? null,
          });
        }
        return detail(transaction, playerId, input.communityId);
      });
    },

    async updateShared(playerId: string, actingCommunityId: string, input: UpdatePlayerRequest): Promise<PlayerDirectoryDetail> {
      return context.db.transaction(async (transaction) => {
        await requireSteward(transaction, actingCommunityId, playerId);
        await transaction.update(players).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(players.id, playerId));
        return detail(transaction, playerId, actingCommunityId);
      });
    },

    async addAffiliation(playerId: string, actingCommunityId: string, input: AddPlayerAffiliationRequest, actor: Principal): Promise<PlayerDirectoryDetail> {
      return context.db.transaction(async (transaction) => {
        await requireSteward(transaction, actingCommunityId, playerId);
        // Serialise concurrent affiliation changes for this player.
        await transaction.select({ id: players.id }).from(players).where(eq(players.id, playerId)).for('update');
        const club = await resolveClub(transaction, input.club, actingCommunityId, actor);
        const now = context.now().toISOString();
        const existing = await transaction
          .select()
          .from(playerAffiliations)
          .where(and(eq(playerAffiliations.playerId, playerId), eq(playerAffiliations.clubId, club.id), isNull(playerAffiliations.endedAt)))
          .limit(1);
        if (existing[0]?.isPrimary === input.isPrimary) return detail(transaction, playerId, actingCommunityId);
        if (existing[0] !== undefined) {
          await transaction.update(playerAffiliations).set({ endedAt: now }).where(eq(playerAffiliations.id, existing[0].id));
        }
        if (input.isPrimary) {
          await transaction
            .update(playerAffiliations)
            .set({ endedAt: now })
            .where(and(eq(playerAffiliations.playerId, playerId), eq(playerAffiliations.isPrimary, true), isNull(playerAffiliations.endedAt)));
        }
        await transaction.insert(playerAffiliations).values({
          id: context.id(),
          playerId,
          clubId: club.id,
          isPrimary: input.isPrimary,
          startedAt: now,
          recordedByCommunityId: actingCommunityId,
          recordedBy: actor.id,
        });
        return detail(transaction, playerId, actingCommunityId);
      });
    },

    async endAffiliation(playerId: string, affiliationId: string, actingCommunityId: string): Promise<PlayerDirectoryDetail> {
      return context.db.transaction(async (transaction) => {
        await requireSteward(transaction, actingCommunityId, playerId);
        const rows = await transaction
          .update(playerAffiliations)
          .set({ endedAt: context.now().toISOString() })
          .where(and(eq(playerAffiliations.id, affiliationId), eq(playerAffiliations.playerId, playerId), isNull(playerAffiliations.endedAt)))
          .returning({ id: playerAffiliations.id });
        if (rows.length === 0) fail('NOT_FOUND', 'No current affiliation with that id');
        return detail(transaction, playerId, actingCommunityId);
      });
    },

    /** Only ever called for the community named in the route, after its OWNER/ADMIN check. */
    async getProfile(communityId: string, playerId: string): Promise<CommunityPlayerPrivateProfile> {
      await loadActivePlayer(context.db, playerId);
      const rows = await context.db
        .select()
        .from(communityPlayerProfiles)
        .where(and(eq(communityPlayerProfiles.communityId, communityId), eq(communityPlayerProfiles.playerId, playerId)))
        .limit(1);
      return profileDto(communityId, playerId, rows[0]);
    },

    async upsertProfile(communityId: string, playerId: string, input: UpsertCommunityPlayerProfileRequest): Promise<CommunityPlayerPrivateProfile> {
      await loadActivePlayer(context.db, playerId);
      const now = context.now().toISOString();
      const rows = await context.db
        .insert(communityPlayerProfiles)
        .values({ id: context.id(), communityId, playerId, ...input, updatedAt: now })
        .onConflictDoUpdate({
          target: [communityPlayerProfiles.communityId, communityPlayerProfiles.playerId],
          set: { ...input, updatedAt: now },
        })
        .returning();
      return profileDto(communityId, playerId, rows[0]);
    },

    async searchClubs(query: SearchClubsQuery) {
      const where = query.q ? ilike(clubs.name, `%${escapeLike(query.q)}%`) : undefined;
      const [totalRow] = await context.db.select({ value: count() }).from(clubs).where(where);
      const rows = await context.db
        .select()
        .from(clubs)
        .where(where)
        .orderBy(asc(sql`lower(${clubs.name})`), asc(clubs.id))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize);
      return {
        items: rows.map(clubSummary),
        pagination: { page: query.page, pageSize: query.pageSize, total: Number(totalRow?.value ?? 0) },
      };
    },

    async createClub(input: CreateClubRequest, actor: Principal): Promise<ClubSummary> {
      const rows = await context.db.insert(clubs).values({
        id: context.id(),
        name: input.name,
        city: input.city ?? null,
        createdByCommunityId: input.communityId,
        createdBy: actor.id,
      }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'Club insert returned no row');
      return clubSummary(row);
    },
  };
}

export type PlayerDirectoryService = ReturnType<typeof createPlayerDirectoryService>;
