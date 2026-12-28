import type {
  AssignSeedsRequest,
  ConfirmRegistrationRequest,
  CreateRegistrationRequest,
  CreateTeamRosterRequest,
  ListRegistrationsQuery,
  RegistrationPlayerSnapshot,
  RejectRegistrationRequest,
  ReplaceTeamPlayersRequest,
  ReplaceTeamRosterRequest,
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
  stages,
  standingsSnapshots,
  teamMembers,
  teamRosterMembers,
  teams,
  tournamentCategories,
} from '@tournament/database';
import { MatchStatus, TeamStatus, WithdrawalPolicy, planWithdrawal, type Match, type Team } from '@tournament/domain';
import { and, asc, count, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';
import { loadSharedIdentities, readSnapshot, snapshotOf, type SnapshotSource } from './player-directory-service.js';
import { cancelRubbers, lineupPlayersOf, settleTie, syncRubberSides } from './team-tie.js';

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

/**
 * The not-yet-played matches a team is still scheduled in, named for the organiser
 * ("GRADE C - Group 12 #2", or the round and number for a drawn match). Deleting the
 * team would break them, so a cancellation has to wait until they are removed.
 */
export async function scheduledMatchesOf(db: Queryable, teamId: string): Promise<string[]> {
  const rows = await db.select({ externalRef: matches.externalRef, roundLabel: matches.roundLabel, matchNumber: matches.matchNumber })
    .from(matches)
    .where(and(or(eq(matches.homeTeamId, teamId), eq(matches.awayTeamId, teamId)), ne(matches.kind, 'RUBBER')))
    .orderBy(asc(matches.matchNumber));
  return rows.map((row) => `${row.externalRef?.replace(/#[^#]*$/, '') ?? row.roundLabel} #${row.matchNumber}`);
}

/** A TEAM squad must hold between `min` and `max` players; no `max` means no upper limit. Null when it does. */
export function squadSizeProblem(min: number, max: number | null, size: number): string | null {
  if (size >= min && (max === null || size <= max)) return null;
  const rule = max === min ? `harus tepat ${min}` : max === null ? `minimal ${min}` : `${min} sampai ${max}`;
  return `Skuad kategori ini ${rule} pemain, bukan ${size}`;
}

function assertSquadSize(min: number, max: number | null, size: number) {
  const problem = squadSizeProblem(min, max, size);
  if (problem !== null) fail('VALIDATION_FAILED', problem);
}

export function createRegistrationService(context: ApplicationContext) {
  /**
   * A player takes one place in a category: refused up front, with the player's name,
   * rather than when a second registration is confirmed and the database objects.
   */
  async function assertPlayersFree(
    db: Queryable,
    categoryId: string,
    playerIds: readonly string[],
    exceptRegistrationId?: string,
    statuses: readonly ('PENDING' | 'CONFIRMED' | 'WAITLISTED')[] = ['PENDING', 'CONFIRMED', 'WAITLISTED'],
  ) {
    const taken = await db
      .select({ id: registrations.id, playerOneId: registrations.playerOneId, playerTwoId: registrations.playerTwoId, status: registrations.status })
      .from(registrations)
      .where(and(
        eq(registrations.categoryId, categoryId),
        inArray(registrations.status, [...statuses]),
        or(inArray(registrations.playerOneId, [...playerIds]), inArray(registrations.playerTwoId, [...playerIds])),
        ...(exceptRegistrationId === undefined ? [] : [ne(registrations.id, exceptRegistrationId)]),
      ))
      .limit(1);
    const clash = taken[0];
    if (clash === undefined) return;
    const playerId = playerIds.find((id) => id === clash.playerOneId || id === clash.playerTwoId)!;
    const name = (await db.select({ fullName: players.fullName }).from(players).where(eq(players.id, playerId)))[0]?.fullName ?? 'Pemain ini';
    const state = clash.status === 'CONFIRMED' ? 'sudah menjadi tim' : clash.status === 'WAITLISTED' ? 'ada di daftar tunggu' : 'masih menunggu konfirmasi';
    fail('PLAYER_ALREADY_REGISTERED', `${name} sudah terdaftar di kategori ini (${state}). Satu pemain hanya boleh punya satu pendaftaran per kategori.`, { playerId, registrationId: clash.id });
  }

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
    const teamIds = teamRows.map((team) => team.id);
    const [memberships, rosterRows] = await Promise.all([
      context.db.select().from(teamMembers).where(inArray(teamMembers.teamId, teamIds)).orderBy(asc(teamMembers.position)),
      context.db.select().from(teamRosterMembers).where(inArray(teamRosterMembers.teamId, teamIds)).orderBy(asc(teamRosterMembers.position)),
    ]);
    // Frozen event-time identity: historical results must not follow later changes to
    // the master player (renames, grade changes, club moves).
    const [memberSnapshots, rosterSnapshots] = await Promise.all([
      resolveSnapshots(context.db, memberships.map((member) => ({ playerId: member.playerId, stored: member.snapshot }))),
      resolveSnapshots(context.db, rosterRows.map((member) => ({ playerId: member.playerId, stored: member.snapshot }))),
    ]);
    const memberPlayers = new Map(memberships.map((member, index) => [member.id, memberSnapshots[index]]));
    const rosterPlayers = new Map(rosterRows.map((member, index) => [member.id, rosterSnapshots[index]]));
    // Gender is the community's private record: only the admin projection carries it.
    const rosterDetails = admin && rosterRows.length > 0
      ? await lineupPlayersOf(context.db, (await loadCategory(categoryId)).tournamentId, rosterRows.map((member) => member.playerId))
      : null;
    const registrationRows = admin
      ? await context.db.select({ teamId: registrations.teamId, id: registrations.id }).from(registrations).where(inArray(registrations.teamId, teamIds))
      : [];
    const registrationByTeam = new Map(registrationRows.flatMap((row) => row.teamId === null ? [] : [[row.teamId, row.id] as const]));
    return teamRows.map((team) => {
      const roster = rosterRows
        .filter((member) => member.teamId === team.id)
        .flatMap((member) => {
          const snapshot = rosterPlayers.get(member.id);
          if (snapshot === undefined) return [];
          const entry = { position: member.position, player: teamMemberPlayer(snapshot) };
          return [rosterDetails === null ? entry : { ...entry, gender: (rosterDetails.get(member.playerId)?.gender ?? null) as 'MALE' | 'FEMALE' | 'OTHER' | null }];
        });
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
        // TEAM squads (Phase 12.3) populate this instead of `members`; null means "not a roster team".
        roster: roster.length === 0 ? null : roster,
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
      if (category.competitionMode === 'TEAM') fail('VALIDATION_FAILED', 'Kategori beregu mendaftar lewat skuad tim, bukan pendaftaran pemain satu per satu');
      const requiredPlayers = category.discipline === 'SINGLES' ? 1 : 2;
      const actualPlayers = input.playerTwoId === undefined ? 1 : 2;
      if (actualPlayers !== requiredPlayers) fail('VALIDATION_FAILED', `Pendaftaran ${category.discipline === 'DOUBLES' ? 'ganda' : 'tunggal'} butuh ${requiredPlayers} pemain`);
      const playerIds = [input.playerOneId, ...(input.playerTwoId === undefined ? [] : [input.playerTwoId])];
      await assertPlayersFree(db, categoryId, playerIds);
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
      // Registrations made before the up-front check may still pair a player twice.
      await assertPlayersFree(transaction, category.id, playerIds, registration.id, ['CONFIRMED']);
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
        // Cancelling deletes the team, which the schedule may still point at.
        const scheduled = await scheduledMatchesOf(transaction, before.teamId);
        if (scheduled.length > 0) {
          fail('INVALID_TEAM_STATE', `Pendaftaran tidak bisa dibatalkan karena timnya masih ada di ${scheduled.length} partai jadwal (${scheduled.slice(0, 3).join(', ')}${scheduled.length > 3 ? ', …' : ''}). Hapus partai itu dulu, lalu coba lagi.`);
        }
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

    /**
     * Puts other players on a pair's registration in place, keeping its team: a partner
     * replaced while the team is named in the schedule. The team's matches stay as they
     * are (one being played goes on with its score) and now show the new pair; they are
     * marked changed so open screens read the names again (returned, for realtime).
     *
     * Refused when a new player is already registered in the category and, unless
     * `allowFinished` (an admin's explicit choice), once the team has finished a match.
     * A player kept keeps their event-time snapshot; a team name typed by hand stays.
     * Inside the caller's transaction; checks run before any write, so a refusal leaves
     * the transaction usable.
     */
    async replacePlayersIn(transaction: Transaction, id: string, playerIds: readonly string[], options: { teamDisplayName?: string | null; allowFinished?: boolean; reason?: string }, actor: Principal, requestId?: string) {
      const locked = await transaction.select().from(registrations).where(eq(registrations.id, id)).for('update');
      const before = locked[0];
      if (before === undefined) fail('NOT_FOUND', 'Pendaftaran tidak ditemukan');
      if (!['PENDING', 'CONFIRMED', 'WAITLISTED'].includes(before.status)) fail('INVALID_STATE_TRANSITION', 'Pendaftaran ini tidak aktif');
      if (playerIds.length < 1 || playerIds.length > 2 || new Set(playerIds).size !== playerIds.length) fail('VALIDATION_FAILED', 'Pasangan harus berisi satu atau dua pemain yang berbeda');
      if (before.teamId !== null && !options.allowFinished) {
        // A match being played now may go on: the new player is usually already on court
        // and the names simply catch up. A finished one belongs to the pair that played it.
        const finished = await transaction.select({ value: count() }).from(matches).where(and(or(eq(matches.homeTeamId, before.teamId), eq(matches.awayTeamId, before.teamId)), eq(matches.status, 'COMPLETED')));
        if ((finished[0]?.value ?? 0) > 0) fail('INVALID_TEAM_STATE', 'Pemain tidak bisa diganti setelah timnya menyelesaikan pertandingan');
      }
      await assertPlayersFree(transaction, before.categoryId, playerIds, id);
      // A player who stays keeps the snapshot taken at the event; only newcomers are captured.
      const kept = new Map<string, RegistrationPlayerSnapshot>();
      for (const [playerId, raw] of [[before.playerOneId, before.playerOneSnapshot], [before.playerTwoId, before.playerTwoSnapshot]] as const) {
        const snapshot = playerId === null ? undefined : readSnapshot(raw);
        if (playerId !== null && snapshot !== undefined) kept.set(playerId, snapshot);
      }
      const newcomers = playerIds.filter((playerId) => !kept.has(playerId));
      const captured = newcomers.length === 0 ? [] : await captureSnapshots(transaction, newcomers, 'REFRESH');
      const snapshots = playerIds.map((playerId) => kept.get(playerId) ?? captured[newcomers.indexOf(playerId)]!);
      const changed = await transaction.update(registrations).set({
        playerOneId: playerIds[0]!,
        playerTwoId: playerIds[1] ?? null,
        playerOneSnapshot: snapshots[0],
        playerTwoSnapshot: snapshots[1] ?? null,
      }).where(eq(registrations.id, id)).returning();
      const after = changed[0];
      if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pendaftaran');
      let touchedMatches: string[] = [];
      if (before.teamId !== null) {
        const teamId = before.teamId;
        const oldMembers = await transaction.select().from(teamMembers).where(eq(teamMembers.teamId, teamId)).orderBy(asc(teamMembers.position));
        const [team] = await transaction.select().from(teams).where(eq(teams.id, teamId));
        // The name made from the old players is renamed; one typed by hand is kept.
        const nameOf = (members: readonly (RegistrationPlayerSnapshot | undefined)[]) => members.map((snapshot) => snapshot?.displayName ?? snapshot?.fullName ?? '').join(' / ');
        const madeFromPlayers = team !== undefined && team.displayName === nameOf(oldMembers.map((member) => readSnapshot(member.snapshot)));
        await transaction.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
        await transaction.insert(teamMembers).values(playerIds.map((playerId, index) => ({ id: context.id(), teamId, categoryId: before.categoryId, playerId, position: index + 1, snapshot: snapshots[index] })));
        const displayName = options.teamDisplayName ?? (madeFromPlayers || team === undefined ? nameOf(snapshots) : team.displayName);
        await transaction.update(teams).set({ displayName, updatedAt: context.now().toISOString() }).where(eq(teams.id, teamId));
        // Screens holding these matches (scorer, monitor, public) read the names again.
        touchedMatches = (await transaction.update(matches).set({ revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() })
          .where(or(eq(matches.homeTeamId, teamId), eq(matches.awayTeamId, teamId))).returning({ id: matches.id })).map((row) => row.id);
      }
      const category = (await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, before.categoryId)))[0];
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      await writeAudit(context, transaction, actor, { action: 'UPDATE', entityType: 'REGISTRATION', entityId: id, tournamentId: category.tournamentId, categoryId: before.categoryId, beforeState: before, afterState: after, reason: options.reason ?? 'Pemain diganti, tim dan jadwalnya tetap', requestId });
      return Object.assign(after, { touchedMatches });
    },

    /**
     * The admin's "Ganti pemain": other players for a pair (singles or doubles), in the
     * same team. Its matches, results and standing stay; finished matches too now show
     * the new players, so the reason is required and logged.
     */
    async replaceTeamPlayers(teamId: string, input: ReplaceTeamPlayersRequest, actor: Principal, requestId?: string) {
      const teamRow = await loadTeam(teamId);
      const category = await loadCategory(teamRow.categoryId);
      if (category.competitionMode === 'TEAM') fail('VALIDATION_FAILED', 'Untuk kategori beregu, ubah skuadnya');
      const expected = category.discipline === 'DOUBLES' ? 2 : 1;
      if (input.playerIds.length !== expected) fail('VALIDATION_FAILED', `Kategori ${category.discipline === 'DOUBLES' ? 'ganda' : 'tunggal'} butuh tepat ${expected} pemain`);
      if (teamRow.status !== 'ACTIVE') fail('INVALID_TEAM_STATE', 'Tim ini sudah tidak aktif');
      const touched = await context.db.transaction(async (transaction) => {
        const [registration] = await transaction.select({ id: registrations.id }).from(registrations).where(eq(registrations.teamId, teamId));
        if (registration === undefined) fail('NOT_FOUND', 'Pendaftaran tim ini tidak ditemukan');
        const after = await service.replacePlayersIn(transaction, registration.id, input.playerIds, { allowFinished: true, reason: input.reason }, actor, requestId);
        return after.touchedMatches;
      });
      await context.realtime.categoryChanged(teamRow.categoryId);
      for (const matchId of touched) await context.realtime.matchChanged(matchId);
      return (await teamDtos(teamRow.categoryId, true)).find((team) => team.id === teamId);
    },

    listTeams: teamDtos,

    /**
     * Registers a squad to a TEAM category (Phase 12.3). There is no separate
     * pending/confirm step here, unlike INDIVIDUAL's pair-based registrations: creating
     * the team *is* the registration, because a squad is named on its own rather than
     * derived from its players (api-design.md team-roster notes).
     */
    async createTeamRoster(categoryId: string, input: CreateTeamRosterRequest, actor: Principal, requestId?: string) {
      const category = await loadCategory(categoryId);
      if (category.competitionMode !== 'TEAM') fail('VALIDATION_FAILED', 'Kategori ini bukan kategori beregu');
      if (category.rosterSize === null) fail('INTERNAL_ERROR', 'Kategori beregu ini belum punya ukuran skuad yang valid');
      assertSquadSize(category.rosterSize, category.rosterMaxSize, input.playerIds.length);
      const teamId = await context.db.transaction(async (transaction) => {
        const activeCount = await transaction.select({ value: count() }).from(teams).where(and(eq(teams.categoryId, categoryId), eq(teams.status, 'ACTIVE')));
        if (category.maxTeams !== null && (activeCount[0]?.value ?? 0) >= category.maxTeams) fail('INVALID_TEAM_STATE', 'Kategori sudah mencapai jumlah tim maksimal');
        const snapshots = await captureSnapshots(transaction, input.playerIds, 'CONFIRMATION');
        const id = context.id();
        await transaction.insert(teams).values({ id, categoryId, displayName: input.displayName, seed: input.seed ?? null, clubName: input.clubName ?? null });
        await transaction.insert(teamRosterMembers).values(input.playerIds.map((playerId, index) => ({ id: context.id(), teamId: id, categoryId, playerId, position: index + 1, snapshot: snapshots[index] })));
        await writeAudit(context, transaction, actor, { action: 'CREATE', entityType: 'TEAM', entityId: id, tournamentId: category.tournamentId, categoryId, afterState: { displayName: input.displayName, playerIds: input.playerIds }, requestId });
        return id;
      });
      await context.realtime.categoryChanged(categoryId);
      return (await teamDtos(categoryId, true)).find((team) => team.id === teamId);
    },

    /** Replaces a squad's full player list (Phase 12.3). */
    async replaceTeamRoster(id: string, input: ReplaceTeamRosterRequest, actor: Principal, requestId?: string) {
      const teamRow = await loadTeam(id);
      const category = await loadCategory(teamRow.categoryId);
      if (category.competitionMode !== 'TEAM') fail('VALIDATION_FAILED', 'Kategori ini bukan kategori beregu');
      if (category.rosterSize === null) fail('INTERNAL_ERROR', 'Kategori beregu ini belum punya ukuran skuad yang valid');
      assertSquadSize(category.rosterSize, category.rosterMaxSize, input.playerIds.length);
      // Lineups are drawn from the roster, so it is frozen once any stage is under way —
      // the same moment the category's configuration locks.
      const started = await context.db.select({ id: stages.id }).from(stages).where(and(eq(stages.categoryId, category.id), ne(stages.status, 'PENDING'))).limit(1);
      if (started.length > 0) fail('INVALID_TEAM_STATE', 'Skuad tidak bisa diubah setelah babak dimulai');
      await context.db.transaction(async (transaction) => {
        const before = await transaction.select().from(teamRosterMembers).where(eq(teamRosterMembers.teamId, id));
        const snapshots = await captureSnapshots(transaction, input.playerIds, 'REFRESH');
        await transaction.delete(teamRosterMembers).where(eq(teamRosterMembers.teamId, id));
        await transaction.insert(teamRosterMembers).values(input.playerIds.map((playerId, index) => ({ id: context.id(), teamId: id, categoryId: category.id, playerId, position: index + 1, snapshot: snapshots[index] })));
        await writeAudit(context, transaction, actor, { action: 'UPDATE', entityType: 'TEAM', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: before, afterState: input.playerIds, requestId });
      });
      await context.realtime.categoryChanged(teamRow.categoryId);
      return (await teamDtos(teamRow.categoryId, true)).find((team) => team.id === id);
    },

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
      // A withdrawing squad forfeits its ties, not each rubber: rubbers follow their tie.
      const matchRows = await context.db.select().from(matches).where(and(or(eq(matches.homeTeamId, id), eq(matches.awayTeamId, id)), ne(matches.kind, 'RUBBER')));
      const cancelledRubberIds: string[] = [];
      const team: Team = { id: teamRow.id, displayName: teamRow.displayName, status: teamRow.status, ...(teamRow.seed === null ? {} : { seed: teamRow.seed }), ...(teamRow.clubName === null ? {} : { clubName: teamRow.clubName }) };
      const voidGroupResults = input.groupResults === 'VOID';
      const plan = unwrapDomain(planWithdrawal({ team, matches: matchRows.map((row) => domainMatch(row)), policy: voidGroupResults ? WithdrawalPolicy.VOID_ALL_RESULTS : WithdrawalPolicy.KEEP_PLAYED_RESULTS }));
      const category = await loadCategory(teamRow.categoryId);
      if (category.teamMatchFormat === 'RELAY' && plan.matchesToWalkover.length > 0) fail('INVALID_TEAM_STATE', 'Selesaikan pertandingan estafet melalui walkover atau mundur sebelum menarik skuad');
      if (plan.matchesVoided.length > 0) {
        // Relay results are locked once final (they feed advancement atomically), so a relay
        // squad's group results cannot be removed.
        if (category.teamMatchFormat === 'RELAY') fail('INVALID_TEAM_STATE', 'Hasil grup kategori estafet tidak bisa dihapus. Selesaikan pertandingannya melalui walkover atau mundur');
        // Once the group stage is complete the qualifiers are fixed, so its results are history.
        const stageIds = [...new Set(matchRows.filter((row) => plan.matchesVoided.includes(row.id)).map((row) => row.stageId))];
        const closed = await context.db.select({ id: stages.id }).from(stages).where(and(inArray(stages.id, stageIds), eq(stages.status, 'COMPLETED'))).limit(1);
        if (closed.length > 0) fail('INVALID_TEAM_STATE', 'Fase grup sudah selesai, hasilnya tidak bisa dihapus. Pilih "Pertahankan hasil" agar sisa pertandingan menjadi walkover');
      }
      await context.db.transaction(async (transaction) => {
        const status = disqualify ? TeamStatus.DISQUALIFIED : TeamStatus.WITHDRAWN;
        const nowIso = context.now().toISOString();
        await transaction.update(teams).set({ status, withdrawnAt: context.now().toISOString(), withdrawalReason: input.reason, updatedAt: context.now().toISOString() }).where(eq(teams.id, id));
        // What each voided match held, kept in the audit entry: the row itself is cleared so
        // nothing downstream can mistake it for a result (its game scores stay on file).
        const voidedBefore = matchRows.filter((row) => plan.matchesVoided.includes(row.id)).map((row) => ({ id: row.id, status: row.status, resultType: row.resultType, winnerTeamId: row.winnerTeamId, homeSetsWon: row.homeSetsWon, awaySetsWon: row.awaySetsWon, homeRubbersWon: row.homeRubbersWon, awayRubbersWon: row.awayRubbersWon }));
        for (const matchId of plan.matchesVoided) {
          const voided = await transaction.update(matches).set({ status: MatchStatus.CANCELLED, resultType: null, winnerTeamId: null, walkoverAgainstTeamId: null, retiredTeamId: null, homeSetsWon: 0, awaySetsWon: 0, homeRubbersWon: 0, awayRubbersWon: 0, completedAt: nowIso, updatedAt: nowIso, revision: sql`${matches.revision} + 1` }).where(eq(matches.id, matchId)).returning({ kind: matches.kind });
          if (voided[0]?.kind === 'TIE') cancelledRubberIds.push(...await cancelRubbers(transaction, matchId, ['SCHEDULED', 'READY', 'IN_PROGRESS', 'COMPLETED'], nowIso));
        }
        for (const item of plan.matchesToWalkover) {
          const changed = await transaction.update(matches).set({ status: MatchStatus.COMPLETED, resultType: 'WALKOVER', winnerTeamId: item.winnerTeamId, walkoverAgainstTeamId: item.walkoverAgainstTeamId, completedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, item.matchId)).returning();
          const match = changed[0];
          if (match?.kind === 'TIE') {
            cancelledRubberIds.push(...await cancelRubbers(transaction, match.id, ['SCHEDULED', 'READY', 'IN_PROGRESS'], context.now().toISOString()));
            await settleTie(transaction, match.id, context.now().toISOString());
          }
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
                  const filled = await transaction.update(matches).set({ [field]: item.winnerTeamId }).where(and(eq(matches.bracketId, match.bracketId), eq(matches.bracketSlotId, first.id))).returning({ id: matches.id, kind: matches.kind });
                  for (const tie of filled.filter((next) => next.kind === 'TIE')) await syncRubberSides(transaction, tie.id, { [field]: item.winnerTeamId }, context.now().toISOString());
                }
              }
            }
          }
        }
        await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, teamRow.categoryId));
        await writeAudit(context, transaction, actor, { action: disqualify ? 'DISQUALIFY' : 'WITHDRAW', entityType: 'TEAM', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: voidedBefore.length === 0 ? teamRow : { team: teamRow, voidedMatches: voidedBefore }, afterState: { status, plan }, reason: input.reason, requestId });
      });
      await Promise.all([...plan.matchesToWalkover.map((match) => match.matchId), ...plan.matchesVoided, ...cancelledRubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      await context.realtime.categoryChanged(teamRow.categoryId);
      return {
        teamId: id,
        matchesToWalkover: plan.matchesToWalkover,
        matchesLeftUnchanged: plan.matchesLeftUnchanged,
        matchesVoided: plan.matchesVoided,
        warnings: plan.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
      };
    },
  };
  return service;
}

export type RegistrationService = ReturnType<typeof createRegistrationService>;
