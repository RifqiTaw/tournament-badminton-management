import type {
  AssignSeedsRequest,
  ConfirmRegistrationRequest,
  CreateRegistrationRequest,
  ListRegistrationsQuery,
  RegistrationPlayerSnapshot,
  RejectRegistrationRequest,
  TeamMemberPlayer,
  UpdateRegistrationRequest,
  UpdateTeamRequest,
  WithdrawTeamRequest,
} from '@tournament/contracts';
import type { Database, Transaction } from '@tournament/database';
import {
  bracketRounds,
  bracketSlots,
  externalLinks,
  matches,
  players,
  registrations,
  standingsSnapshots,
  teamMembers,
  teams,
  tournamentCategories,
} from '@tournament/database';
import { MatchStatus, TeamStatus, WithdrawalPolicy, planWithdrawal, type Match, type Team } from '@tournament/domain';
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';
import { loadSharedIdentities, readSnapshot, snapshotOf, type SnapshotSource } from './player-directory-service.js';

type Queryable = Database | Transaction;

function teamMemberPlayer(snapshot: RegistrationPlayerSnapshot): TeamMemberPlayer {
  return {
    id: snapshot.playerId,
    fullName: snapshot.fullName,
    displayName: snapshot.displayName,
    club: snapshot.club?.name ?? null,
    city: snapshot.city,
    country: snapshot.country,
    gradeLabel: snapshot.gradeLabel,
    gradeScheme: snapshot.gradeScheme,
  };
}

function domainMatch(row: typeof matches.$inferSelect, setRows: readonly never[] = []): Match {
  void setRows;
  return {
    id: row.id,
    stageId: row.stageId,
    ...(row.groupId === null ? {} : { groupId: row.groupId }),
    ...(row.bracketSlotId === null ? {} : { bracketSlotId: row.bracketSlotId }),
    roundNumber: row.roundNumber,
    roundLabel: row.roundLabel,
    homeTeamId: row.homeTeamId,
    awayTeamId: row.awayTeamId,
    status: row.status,
    resultType: row.resultType,
    winnerTeamId: row.winnerTeamId,
    walkoverAgainstTeamId: row.walkoverAgainstTeamId,
    retiredTeamId: row.retiredTeamId,
    sets: [],
    scoringRules: row.scoringRulesSnapshot as Match['scoringRules'],
    startedAt: toIsoStringOrNull(row.startedAt),
    completedAt: toIsoStringOrNull(row.completedAt),
  };
}

export function createRegistrationService(context: ApplicationContext) {
  async function loadCategory(id: string) {
    const row = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan', { id });
    return row;
  }

  async function loadTeam(id: string) {
    const row = await context.db.query.teams.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Tim tidak ditemukan', { id });
    return row;
  }

  /**
   * Captures the players' current shared identity (never private data) as an
   * event-time snapshot. Players are global: any non-archived player may be captured,
   * whichever community created or stewards them.
   */
  async function captureSnapshots(db: Queryable, playerIds: readonly string[], source: SnapshotSource) {
    const active = await db.select({ id: players.id }).from(players).where(and(inArray(players.id, [...playerIds]), isNull(players.deletedAt)));
    if (active.length !== new Set(playerIds).size) fail('NOT_FOUND', 'Satu atau lebih pemain tidak ditemukan');
    const identities = await loadSharedIdentities(db, playerIds);
    const now = context.now();
    return playerIds.map((id) => snapshotOf(identities.get(id)!, source, now));
  }

  /** Stored snapshots, falling back to current shared identity (source LIVE) only for rows that predate snapshots. */
  async function resolveSnapshots(db: Queryable, entries: readonly { playerId: string; stored: unknown }[]) {
    const missing = entries.filter((entry) => readSnapshot(entry.stored) === undefined).map((entry) => entry.playerId);
    const live = await loadSharedIdentities(db, missing);
    const now = context.now();
    return entries.map((entry) => {
      const stored = readSnapshot(entry.stored);
      if (stored !== undefined) return stored;
      const identity = live.get(entry.playerId);
      return identity === undefined ? undefined : snapshotOf(identity, 'LIVE', now);
    });
  }

  async function registrationDtos(rows: readonly (typeof registrations.$inferSelect)[], db: Queryable = context.db) {
    const entries = rows.flatMap((row) => [
      { playerId: row.playerOneId, stored: row.playerOneSnapshot },
      ...(row.playerTwoId === null ? [] : [{ playerId: row.playerTwoId, stored: row.playerTwoSnapshot }]),
    ]);
    const resolved = await resolveSnapshots(db, entries);
    const imported = rows.length === 0
      ? new Set<string>()
      : new Set((await db.select({ localId: externalLinks.localId }).from(externalLinks).where(and(eq(externalLinks.entityType, 'REGISTRATION'), inArray(externalLinks.localId, rows.map((row) => row.id))))).map((link) => link.localId));
    let cursor = 0;
    return rows.map((row) => {
      const count = row.playerTwoId === null ? 1 : 2;
      const snapshots = resolved.slice(cursor, cursor + count).filter((snapshot): snapshot is RegistrationPlayerSnapshot => snapshot !== undefined);
      cursor += count;
      return {
        id: row.id,
        categoryId: row.categoryId,
        status: row.status,
        players: snapshots,
        teamId: row.teamId,
        paymentStatus: row.paymentStatus,
        notes: row.notes,
        submittedAt: toIsoString(row.submittedAt),
        decidedAt: toIsoStringOrNull(row.decidedAt),
        decidedBy: row.decidedBy,
        importedFrom: imported.has(row.id) ? ('TMS' as const) : null,
      };
    });
  }

  async function teamDtos(categoryId: string, admin: boolean) {
    const teamRows = await context.db.select().from(teams).where(eq(teams.categoryId, categoryId)).orderBy(asc(teams.seed), asc(teams.displayName));
    if (teamRows.length === 0) return [];
    const memberships = await context.db.select().from(teamMembers).where(inArray(teamMembers.teamId, teamRows.map((team) => team.id))).orderBy(asc(teamMembers.position));
    // Frozen event-time identity: historical results must not follow later changes to
    // the master player (renames, grade changes, club moves).
    const snapshots = await resolveSnapshots(context.db, memberships.map((member) => ({ playerId: member.playerId, stored: member.snapshot })));
    const memberPlayers = new Map(memberships.map((member, index) => [member.id, snapshots[index]]));
    const registrationRows = admin
      ? await context.db.select({ teamId: registrations.teamId, id: registrations.id }).from(registrations).where(inArray(registrations.teamId, teamRows.map((team) => team.id)))
      : [];
    const registrationByTeam = new Map(registrationRows.flatMap((row) => row.teamId === null ? [] : [[row.teamId, row.id] as const]));
    return teamRows.map((team) => {
      const base = {
        id: team.id,
        categoryId: team.categoryId,
        displayName: team.displayName,
        status: team.status,
        seed: team.seed,
        clubName: team.clubName,
        members: memberships
          .filter((member) => member.teamId === team.id)
          .flatMap((member) => {
            const snapshot = memberPlayers.get(member.id);
            return snapshot === undefined ? [] : [{ position: member.position as 1 | 2, player: teamMemberPlayer(snapshot) }];
          }),
      };
      return admin ? { ...base, withdrawnAt: toIsoStringOrNull(team.withdrawnAt), withdrawalReason: team.withdrawalReason, registrationId: registrationByTeam.get(team.id) ?? null } : base;
    });
  }

  const service = {
    async listRegistrations(categoryId: string, query: ListRegistrationsQuery) {
      await loadCategory(categoryId);
      const rows = await context.db.select().from(registrations).where(and(eq(registrations.categoryId, categoryId), ...(query.status === undefined ? [] : [eq(registrations.status, query.status)]))).orderBy(asc(registrations.submittedAt));
      return registrationDtos(rows);
    },

    /**
     * Registers global players into this category. There is deliberately no check that
     * a player belongs to the tournament's community: cross-community participation is
     * valid, and registering grants no stewardship over the player.
     */
    async createRegistration(categoryId: string, input: CreateRegistrationRequest) {
      await loadCategory(categoryId);
      const created = await service.insertRegistration(context.db, categoryId, input);
      await context.realtime.categoryChanged(categoryId);
      return (await registrationDtos([created]))[0];
    },

    /** Creates a PENDING registration on `db` (a caller's transaction or the pool); the caller publishes realtime. */
    async insertRegistration(db: Queryable, categoryId: string, input: CreateRegistrationRequest) {
      const categoryRows = await db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId));
      const category = categoryRows[0];
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan', { id: categoryId });
      const requiredPlayers = category.discipline === 'SINGLES' ? 1 : 2;
      const actualPlayers = input.playerTwoId === undefined ? 1 : 2;
      if (actualPlayers !== requiredPlayers) fail('VALIDATION_FAILED', `Pendaftaran ${category.discipline === 'DOUBLES' ? 'ganda' : 'tunggal'} butuh ${requiredPlayers} pemain`);
      const playerIds = [input.playerOneId, ...(input.playerTwoId === undefined ? [] : [input.playerTwoId])];
      const [playerOneSnapshot, playerTwoSnapshot] = await captureSnapshots(db, playerIds, 'REGISTRATION');
      const rows = await db.insert(registrations).values({
        id: context.id(),
        categoryId,
        ...input,
        playerOneSnapshot,
        playerTwoSnapshot: playerTwoSnapshot ?? null,
      }).returning();
      const created = rows[0];
      if (created === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan pendaftaran');
      return created;
    },

    /**
     * The only way a snapshot changes after submission: an explicit admin refresh while
     * the registration is still undecided. Confirmed history is never rewritten.
     */
    async refreshRegistrationSnapshot(id: string) {
      const result = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(registrations).where(eq(registrations.id, id)).for('update');
        const registration = locked[0];
        if (registration === undefined) fail('NOT_FOUND', 'Pendaftaran tidak ditemukan');
        if (registration.status !== 'PENDING' && registration.status !== 'WAITLISTED') {
          fail('INVALID_STATE_TRANSITION', 'Data pemain hanya bisa diperbarui untuk pendaftaran yang menunggu atau di daftar tunggu');
        }
        const playerIds = [registration.playerOneId, ...(registration.playerTwoId === null ? [] : [registration.playerTwoId])];
        const [playerOneSnapshot, playerTwoSnapshot] = await captureSnapshots(transaction, playerIds, 'REFRESH');
        const changed = await transaction
          .update(registrations)
          .set({ playerOneSnapshot, playerTwoSnapshot: playerTwoSnapshot ?? null })
          .where(eq(registrations.id, id))
          .returning();
        return (await registrationDtos(changed, transaction))[0];
      });
      if (result !== undefined) await context.realtime.categoryChanged(result.categoryId);
      return result;
    },

    async updateRegistration(id: string, input: UpdateRegistrationRequest) {
      const rows = await context.db.update(registrations).set(input).where(eq(registrations.id, id)).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Pendaftaran tidak ditemukan');
      await context.realtime.categoryChanged(row.categoryId);
      return (await registrationDtos([row]))[0];
    },

    async confirmRegistration(id: string, input: ConfirmRegistrationRequest, actor: Principal, requestId?: string) {
      const result = await context.db.transaction(async (transaction) => (await registrationDtos([await service.confirmIn(transaction, id, input, actor, requestId)], transaction))[0]);
      if (result !== undefined) await context.realtime.categoryChanged(result.categoryId);
      return result;
    },

    /**
     * Confirms inside the caller's transaction and returns the row. `clubName` overrides
     * the team's club (otherwise player one's club at the event). The caller publishes realtime.
     */
    async confirmIn(transaction: Transaction, id: string, input: ConfirmRegistrationRequest & { clubName?: string | null }, actor: Principal, requestId?: string) {
      const locked = await transaction.select().from(registrations).where(eq(registrations.id, id)).for('update');
      const registration = locked[0];
      if (registration === undefined) fail('NOT_FOUND', 'Pendaftaran tidak ditemukan');
      if (registration.status === 'CONFIRMED') return registration;
      if (registration.status === 'REJECTED' || registration.status === 'CANCELLED') fail('INVALID_STATE_TRANSITION', 'Pendaftaran ini tidak bisa dikonfirmasi');
      const categoryRows = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, registration.categoryId));
      const category = categoryRows[0];
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      const activeCount = await transaction.select({ value: count() }).from(teams).where(and(eq(teams.categoryId, category.id), eq(teams.status, 'ACTIVE')));
      if (category.maxTeams !== null && (activeCount[0]?.value ?? 0) >= category.maxTeams) fail('INVALID_TEAM_STATE', 'Kategori sudah mencapai jumlah tim maksimal');
      const playerIds = [registration.playerOneId, ...(registration.playerTwoId === null ? [] : [registration.playerTwoId])];
      // Freeze the registration's event-time snapshots into the team. Only a row that
      // predates snapshots is captured now (source CONFIRMATION).
      const stored = [registration.playerOneSnapshot, registration.playerTwoSnapshot].slice(0, playerIds.length).map(readSnapshot);
      const captured = stored.every((snapshot) => snapshot !== undefined)
        ? []
        : await captureSnapshots(transaction, playerIds, 'CONFIRMATION');
      const snapshots = stored.map((snapshot, index) => snapshot ?? captured[index]!);
      const teamId = context.id();
      const displayName = input.teamDisplayName ?? snapshots.map((snapshot) => snapshot.displayName ?? snapshot.fullName).join(' / ');
      // The engine separates same-club teams in the draw on `clubName`; it keeps using
      // player one's club, now as it was at the event rather than as it is today.
      const clubName = input.clubName === undefined ? snapshots[0]?.club?.name ?? null : input.clubName;
      await transaction.insert(teams).values({ id: teamId, categoryId: category.id, displayName, clubName });
      await transaction.insert(teamMembers).values(playerIds.map((playerId, index) => ({ id: context.id(), teamId, categoryId: category.id, playerId, position: index + 1, snapshot: snapshots[index] })));
      const changed = await transaction.update(registrations).set({ status: 'CONFIRMED', teamId, decidedAt: context.now().toISOString(), decidedBy: actor.id }).where(eq(registrations.id, id)).returning();
      const after = changed[0];
      if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pendaftaran');
      await writeAudit(context, transaction, actor, { action: 'CONFIRM', entityType: 'REGISTRATION', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: registration, afterState: after, requestId });
      return after;
    },

    async setRegistrationStatus(id: string, status: 'REJECTED' | 'WAITLISTED' | 'CANCELLED', actor: Principal, input?: RejectRegistrationRequest, requestId?: string) {
      const result = await context.db.transaction(async (transaction) => (await registrationDtos([await service.setStatusIn(transaction, id, status, actor, input, requestId)], transaction))[0]);
      if (result !== undefined) await context.realtime.categoryChanged(result.categoryId);
      return result;
    },

    /** `setRegistrationStatus` inside the caller's transaction; returns the row. The caller publishes realtime. */
    async setStatusIn(transaction: Transaction, id: string, status: 'REJECTED' | 'WAITLISTED' | 'CANCELLED', actor: Principal, input?: RejectRegistrationRequest, requestId?: string) {
      const locked = await transaction.select().from(registrations).where(eq(registrations.id, id)).for('update');
      const before = locked[0];
      if (before === undefined) fail('NOT_FOUND', 'Pendaftaran tidak ditemukan');
      if (before.status === 'CONFIRMED' && status !== 'CANCELLED') fail('INVALID_STATE_TRANSITION', 'Pendaftaran yang sudah dikonfirmasi tidak bisa ditolak atau dimasukkan ke daftar tunggu');
      if (status === 'CANCELLED' && before.teamId !== null) {
        const played = await transaction.select({ value: count() }).from(matches).where(and(or(eq(matches.homeTeamId, before.teamId), eq(matches.awayTeamId, before.teamId)), inArray(matches.status, ['IN_PROGRESS', 'COMPLETED'])));
        if ((played[0]?.value ?? 0) > 0) fail('INVALID_TEAM_STATE', 'Pendaftaran tidak bisa dibatalkan setelah timnya bertanding');
      }
      const changed = await transaction.update(registrations).set({
        status,
        notes: input?.reason ?? before.notes,
        decidedAt: context.now().toISOString(),
        decidedBy: actor.id,
        ...(status === 'CANCELLED' ? { teamId: null } : {}),
      }).where(eq(registrations.id, id)).returning();
      const after = changed[0];
      if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pendaftaran');
      if (status === 'CANCELLED' && before.teamId !== null) await transaction.delete(teams).where(eq(teams.id, before.teamId));
      const categoryRows = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, before.categoryId));
      const category = categoryRows[0];
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      await writeAudit(context, transaction, actor, { action: status, entityType: 'REGISTRATION', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: before, afterState: after, reason: input?.reason, requestId });
      return after;
    },

    listTeams: teamDtos,

    async updateTeam(id: string, input: UpdateTeamRequest) {
      const rows = await context.db.update(teams).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(teams.id, id)).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Tim tidak ditemukan');
      await context.realtime.categoryChanged(row.categoryId);
      return (await teamDtos(row.categoryId, true)).find((team) => team.id === id);
    },

    async assignSeeds(categoryId: string, input: AssignSeedsRequest) {
      await loadCategory(categoryId);
      await context.db.transaction(async (transaction) => {
        const ids = input.seeds.map((entry) => entry.teamId);
        const rows = await transaction.select({ id: teams.id }).from(teams).where(and(eq(teams.categoryId, categoryId), inArray(teams.id, ids))).for('update');
        if (rows.length !== ids.length) fail('NOT_FOUND', 'Satu atau lebih tim tidak ditemukan di kategori ini');
        await transaction.update(teams).set({ seed: null }).where(eq(teams.categoryId, categoryId));
        for (const entry of input.seeds) await transaction.update(teams).set({ seed: entry.seed }).where(eq(teams.id, entry.teamId));
      });
      await context.realtime.categoryChanged(categoryId);
      return teamDtos(categoryId, true);
    },

    async withdrawTeam(id: string, input: WithdrawTeamRequest, actor: Principal, disqualify = false, requestId?: string) {
      const teamRow = await loadTeam(id);
      const matchRows = await context.db.select().from(matches).where(or(eq(matches.homeTeamId, id), eq(matches.awayTeamId, id)));
      const team: Team = { id: teamRow.id, displayName: teamRow.displayName, status: teamRow.status, ...(teamRow.seed === null ? {} : { seed: teamRow.seed }), ...(teamRow.clubName === null ? {} : { clubName: teamRow.clubName }) };
      const plan = unwrapDomain(planWithdrawal({ team, matches: matchRows.map((row) => domainMatch(row)), policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS }));
      const category = await loadCategory(teamRow.categoryId);
      await context.db.transaction(async (transaction) => {
        const status = disqualify ? TeamStatus.DISQUALIFIED : TeamStatus.WITHDRAWN;
        await transaction.update(teams).set({ status, withdrawnAt: context.now().toISOString(), withdrawalReason: input.reason, updatedAt: context.now().toISOString() }).where(eq(teams.id, id));
        for (const item of plan.matchesToWalkover) {
          const changed = await transaction.update(matches).set({ status: MatchStatus.COMPLETED, resultType: 'WALKOVER', winnerTeamId: item.winnerTeamId, walkoverAgainstTeamId: item.walkoverAgainstTeamId, completedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, item.matchId)).returning();
          const match = changed[0];
          if (match?.bracketId !== null && match?.bracketSlotId !== null && match !== undefined) {
            const sources = await transaction.select().from(bracketSlots).where(eq(bracketSlots.id, match.bracketSlotId));
            const targetId = sources[0]?.feedsIntoSlotId;
            if (targetId !== undefined && targetId !== null) {
              const targets = await transaction.select({ slot: bracketSlots, round: bracketRounds }).from(bracketSlots).innerJoin(bracketRounds, eq(bracketSlots.roundId, bracketRounds.id)).where(eq(bracketSlots.id, targetId));
              const target = targets[0];
              if (target !== undefined) {
                await transaction.update(bracketSlots).set({ teamId: item.winnerTeamId }).where(eq(bracketSlots.id, targetId));
                const peers = await transaction.select().from(bracketSlots).where(and(eq(bracketSlots.bracketId, match.bracketId), eq(bracketSlots.roundId, target.slot.roundId)));
                const firstIndex = target.slot.slotIndex % 2 === 0 ? target.slot.slotIndex - 1 : target.slot.slotIndex;
                const first = peers.find((slot) => slot.slotIndex === firstIndex);
                if (first !== undefined) {
                  const field = target.slot.slotIndex % 2 === 1 ? 'homeTeamId' : 'awayTeamId';
                  await transaction.update(matches).set({ [field]: item.winnerTeamId }).where(and(eq(matches.bracketId, match.bracketId), eq(matches.bracketSlotId, first.id)));
                }
              }
            }
          }
        }
        await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, teamRow.categoryId));
        await writeAudit(context, transaction, actor, { action: disqualify ? 'DISQUALIFY' : 'WITHDRAW', entityType: 'TEAM', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: teamRow, afterState: { status, plan }, reason: input.reason, requestId });
      });
      await Promise.all(plan.matchesToWalkover.map((match) => context.realtime.matchChanged(match.matchId)));
      await context.realtime.categoryChanged(teamRow.categoryId);
      return {
        teamId: id,
        matchesToWalkover: plan.matchesToWalkover,
        matchesLeftUnchanged: plan.matchesLeftUnchanged,
        warnings: plan.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
      };
    },
  };
  return service;
}

export type RegistrationService = ReturnType<typeof createRegistrationService>;
