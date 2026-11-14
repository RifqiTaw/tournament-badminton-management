import { relayProjection } from './relay.js';
import type { RelayCommandRequest, ScheduleRevisionGuard } from '@tournament/contracts';
import type {
  AssignScorerRequest,
  AutoScheduleRequest,
  CorrectMatchRequest,
  ListMatchesQuery,
  ScheduleMatchRequest,
  SetRubberLineupRequest,
} from '@tournament/contracts';
import {
  bracketRounds,
  bracketSlots,
  courts,
  lockAdvisoryKey,
  lockMatchById,
  matchFromPersistence,
  matches,
  matchSets,
  relayStates,
  readRelayState,
  persistRelayState,
  players,
  scorerAssignments,
  standingsSnapshots,
  teamRosterMembers,
  teams,
  tournamentCategories,
  tournaments,
  type Transaction,
  type Database,
} from '@tournament/database';
import {
  applyMatchCommand,
  correctMatch,
  countWonSets,
  fixedClock,
  validateLineup,
  transitionRelay,
  type Match,
  type MatchCommand,
} from '@tournament/domain';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';
import { readSnapshot } from './player-directory-service.js';
import {
  OPEN_MATCH_STATUSES,
  assertRubberCanStart,
  cancelRubbers,
  isTerminalStatus,
  lineupOf,
  rosterOf,
  settleTie,
  syncRubberSides,
} from './team-tie.js';
import { hasCommunityAdminAccess, resolveCommunityId } from './tenant-access.js';
import {
  assertScheduleRevision,
  assertTournamentScheduleChange,
  bumpScheduleRevision,
  loadTournamentSchedule,
  lockTournamentSchedule,
  newBookingDuration,
} from './tournament-schedule.js';

/** A tie is played through its rubbers; only these act on the tie itself. */
const TIE_COMMANDS: ReadonlySet<MatchCommand['type']> = new Set(['reportWalkover', 'cancelMatch']);

export function matchSummary(row: typeof matches.$inferSelect) {
  return {
    id: row.id,
    categoryId: row.categoryId,
    stageId: row.stageId,
    groupId: row.groupId,
    bracketSlotId: row.bracketSlotId,
    roundNumber: row.roundNumber,
    roundLabel: row.roundLabel,
    homeTeamId: row.homeTeamId,
    awayTeamId: row.awayTeamId,
    courtId: row.courtId,
    scheduledAt: toIsoStringOrNull(row.scheduledAt),
    status: row.status,
    resultType: row.resultType,
    winnerTeamId: row.winnerTeamId,
    homeSetsWon: row.homeSetsWon,
    awaySetsWon: row.awaySetsWon,
    revision: row.revision,
    kind: row.kind,
    parentMatchId: row.parentMatchId,
    rubberNumber: row.rubberNumber,
    rubberDiscipline: row.rubberDiscipline,
    homeRubbersWon: row.homeRubbersWon,
    awayRubbersWon: row.awayRubbersWon,
  };
}

/** Header, revision and relay endpoints must come from the same locked aggregate read. */
export async function matchSummaryWithRelay(db: Database, row: typeof matches.$inferSelect) {
  return db.transaction(async (transaction) => {
    const [latest] = await transaction.select().from(matches).where(eq(matches.id, row.id)).for('share');
    if (!latest) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
    return { ...matchSummary(latest), relay: await relayProjection(transaction, latest) };
  });
}

const OPEN_STATUSES = OPEN_MATCH_STATUSES;

/**
 * Only a fixture that has not started may move: what is on court stays where it is,
 * and a finished match's time and court are part of its record.
 */
function assertReschedulable(row: typeof matches.$inferSelect) {
  if (row.status === 'IN_PROGRESS') fail('INVALID_MATCH_TRANSITION', 'Jadwal dan lapangan pertandingan yang sedang berlangsung tidak bisa diubah.', { status: row.status });
  if (isTerminalStatus(row.status)) fail('INVALID_MATCH_TRANSITION', 'Pertandingan yang sudah selesai atau dibatalkan tidak bisa dijadwalkan ulang.', { status: row.status });
}

/** What the audit trail records of one fixture's booking. */
function bookingOf(row: typeof matches.$inferSelect) {
  return { courtId: row.courtId, scheduledAt: toIsoStringOrNull(row.scheduledAt) };
}

export function createMatchService(context: ApplicationContext) {
  async function loadMatch(id: string) {
    const row = await context.db.query.matches.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan', { id });
    return row;
  }

  type Queryable = typeof context.db | Transaction;

  /** A court can take matches unless it was deleted or marked UNAVAILABLE (closed). */
  async function assertCourtUsable(db: Queryable, courtId: string) {
    const court = (await db.select({ name: courts.name, status: courts.status, deletedAt: courts.deletedAt }).from(courts).where(eq(courts.id, courtId)).limit(1))[0];
    if (court === undefined || court.deletedAt !== null) fail('NOT_FOUND', 'Lapangan tidak ditemukan', { courtId });
    if (court.status === 'UNAVAILABLE') fail('COURT_UNAVAILABLE', `${court.name} sedang ditutup (tidak tersedia). Pilih lapangan lain, atau ubah statusnya di halaman Lapangan.`, { courtId });
    return court;
  }

  async function detail(row: typeof matches.$inferSelect, admin = false) {
    const projection = await context.db.transaction(async (transaction) => {
      const [latest] = await transaction.select().from(matches).where(eq(matches.id, row.id)).for('share');
      if (!latest) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      return { row: latest, relay: await relayProjection(transaction, latest) };
    });
    row = projection.row;
    const sets = await context.db.select().from(matchSets).where(eq(matchSets.matchId, row.id)).orderBy(asc(matchSets.setNumber));
    const base = {
      ...matchSummary(row),
      relay: projection.relay,
      homeLineup: lineupOf(row.homeLineup),
      awayLineup: lineupOf(row.awayLineup),
      sets: sets.map((set) => ({ setNumber: set.setNumber, homeScore: set.homeScore, awayScore: set.awayScore, status: set.status, winner: set.winner, startedAt: toIsoStringOrNull(set.startedAt), completedAt: toIsoStringOrNull(set.completedAt) })),
      walkoverAgainstTeamId: row.walkoverAgainstTeamId,
      retiredTeamId: row.retiredTeamId,
      startedAt: toIsoStringOrNull(row.startedAt),
      completedAt: toIsoStringOrNull(row.completedAt),
      scoringRules: row.scoringRulesSnapshot as Match['scoringRules'],
    };
    return admin
      ? {
          ...base,
          assignedScorerId: row.assignedScorerId,
          plannedDurationMinutes: row.plannedDurationMinutes,
          scheduleLockedAt: toIsoStringOrNull(row.scheduleLockedAt),
          scheduleLockedBy: row.scheduleLockedBy,
        }
      : base;
  }

  async function scorerContext(row: typeof matches.$inferSelect) {
    const [tournamentRows, categoryRows, courtRows, homeRows, awayRows] = await Promise.all([
      context.db.select({ id: tournaments.id, name: tournaments.name, slug: tournaments.slug }).from(tournaments).where(eq(tournaments.id, row.tournamentId)).limit(1),
      context.db.select({ id: tournamentCategories.id, name: tournamentCategories.name, code: tournamentCategories.code }).from(tournamentCategories).where(eq(tournamentCategories.id, row.categoryId)).limit(1),
      row.courtId === null ? Promise.resolve([]) : context.db.select({ id: courts.id, name: courts.name }).from(courts).where(eq(courts.id, row.courtId)).limit(1),
      row.homeTeamId === null ? Promise.resolve([]) : context.db.select({ id: teams.id, displayName: teams.displayName }).from(teams).where(eq(teams.id, row.homeTeamId)).limit(1),
      row.awayTeamId === null ? Promise.resolve([]) : context.db.select({ id: teams.id, displayName: teams.displayName }).from(teams).where(eq(teams.id, row.awayTeamId)).limit(1),
    ]);
    const tournament = tournamentRows[0];
    const category = categoryRows[0];
    if (tournament === undefined || category === undefined) fail('INTERNAL_ERROR', 'Data tampilan pertandingan tidak lengkap');
    return {
      tournament,
      category,
      court: courtRows[0] ?? null,
      homeTeam: homeRows[0] ?? null,
      awayTeam: awayRows[0] ?? null,
      ...(await rubberContext(row)),
    };
  }

  /**
   * What a scorer needs about a TEAM NORMAL rubber that the rubber row alone cannot say:
   * how its tie stands, and who is on court (names from the squad's frozen roster
   * snapshot, since scorers cannot read rosters). Both null for any other match.
   */
  async function rubberContext(row: typeof matches.$inferSelect) {
    const empty = { tie: null, lineup: null };
    if (row.kind !== 'RUBBER' || row.parentMatchId === null) return empty;
    const parent = (await context.db.select().from(matches).where(eq(matches.id, row.parentMatchId)).limit(1))[0];
    if (parent === undefined) return empty;
    const home = lineupOf(row.homeLineup);
    const away = lineupOf(row.awayLineup);
    let lineup: { home: string[]; away: string[] } | null = null;
    if (home !== null && away !== null && row.homeTeamId !== null && row.awayTeamId !== null) {
      const roster = await context.db.select({ playerId: teamRosterMembers.playerId, snapshot: teamRosterMembers.snapshot, fullName: players.fullName })
        .from(teamRosterMembers).innerJoin(players, eq(players.id, teamRosterMembers.playerId))
        .where(and(inArray(teamRosterMembers.teamId, [row.homeTeamId, row.awayTeamId]), inArray(teamRosterMembers.playerId, [...home, ...away])));
      const names = new Map(roster.map((entry) => {
        const snapshot = readSnapshot(entry.snapshot);
        return [entry.playerId, snapshot?.displayName ?? snapshot?.fullName ?? entry.fullName] as const;
      }));
      const named = (ids: string[]) => ids.map((id) => names.get(id) ?? 'Pemain');
      lineup = { home: named(home), away: named(away) };
    }
    return {
      tie: { id: parent.id, roundLabel: parent.roundLabel, status: parent.status, homeRubbersWon: parent.homeRubbersWon, awayRubbersWon: parent.awayRubbersWon },
      lineup,
    };
  }

  async function scorerDetail(row: typeof matches.$inferSelect) {
    return { ...await detail(row), context: await scorerContext(row) };
  }

  /**
   * A scorer is an authenticated user with a `ScorerAssignment` for this match's
   * tournament/category/court — never a global role (MC-7). A community ADMIN/OWNER
   * for this match's tenant may also score it directly, matching the previous
   * ADMIN-bypass behaviour, but that is now resolved fresh per match rather than
   * cached on the token. Returns whether the bypass was via community admin access,
   * so callers that also need to gate admin-only DTO fields don't re-resolve it.
   */
  async function assertScorerAccess(principal: Principal, row: typeof matches.$inferSelect): Promise<boolean> {
    const communityId = await resolveCommunityId(context.db, 'tournament', row.tournamentId);
    const isCommunityAdmin = communityId !== undefined && await hasCommunityAdminAccess(context.db, principal.id, communityId);
    if (isCommunityAdmin || row.assignedScorerId === principal.id) return isCommunityAdmin;
    const scope = [
      ...(row.courtId === null ? [] : [eq(scorerAssignments.courtId, row.courtId)]),
      eq(scorerAssignments.categoryId, row.categoryId),
    ];
    const assignment = await context.db.select({ id: scorerAssignments.id }).from(scorerAssignments).where(and(
      eq(scorerAssignments.userId, principal.id),
      eq(scorerAssignments.tournamentId, row.tournamentId),
      or(...scope),
    )).limit(1);
    if (assignment.length === 0) fail('FORBIDDEN', 'Pertandingan ini tidak ditugaskan ke Anda');
    return false;
  }

  async function structuralKey(transaction: Transaction, slotId: string | null) {
    if (slotId === null) return undefined;
    const rows = await transaction.select({ structuralKey: bracketSlots.structuralKey }).from(bracketSlots).where(eq(bracketSlots.id, slotId));
    return rows[0]?.structuralKey;
  }

  async function persistDomainMatch(transaction: Transaction, before: typeof matches.$inferSelect, next: Match) {
    const tally = countWonSets(next.sets);
    await transaction.update(matches).set({
      status: next.status,
      resultType: next.resultType,
      winnerTeamId: next.winnerTeamId,
      walkoverAgainstTeamId: next.walkoverAgainstTeamId ?? null,
      retiredTeamId: next.retiredTeamId ?? null,
      homeSetsWon: tally.home,
      awaySetsWon: tally.away,
      startedAt: next.startedAt ?? null,
      completedAt: next.completedAt ?? null,
      revision: sql`${matches.revision} + 1`,
      updatedAt: context.now().toISOString(),
    }).where(eq(matches.id, before.id));
    const existing = await transaction.select().from(matchSets).where(eq(matchSets.matchId, before.id));
    for (const set of next.sets) {
      const row = existing.find((candidate) => candidate.setNumber === set.setNumber);
      const values = {
        homeScore: set.homeScore,
        awayScore: set.awayScore,
        status: set.status,
        winner: set.winner,
        ...(row === undefined ? { startedAt: context.now().toISOString() } : {}),
        ...(set.status === 'COMPLETED' ? { completedAt: context.now().toISOString() } : {}),
      };
      if (row === undefined) await transaction.insert(matchSets).values({ id: context.id(), matchId: before.id, setNumber: set.setNumber, ...values });
      else await transaction.update(matchSets).set(values).where(eq(matchSets.id, row.id));
    }
    const nextNumbers = new Set(next.sets.map((set) => set.setNumber));
    for (const row of existing) {
      if (!nextNumbers.has(row.setNumber)) await transaction.delete(matchSets).where(eq(matchSets.id, row.id));
    }
  }

  async function propagateKnockout(transaction: Transaction, row: typeof matches.$inferSelect, winnerTeamId: string | null, allowReplace = false) {
    if (row.bracketId === null || row.bracketSlotId === null || winnerTeamId === null) return;
    const sources = await transaction.select({ slot: bracketSlots, round: bracketRounds }).from(bracketSlots).innerJoin(bracketRounds, eq(bracketSlots.roundId, bracketRounds.id)).where(eq(bracketSlots.id, row.bracketSlotId));
    const source = sources[0];
    if (source === undefined || source.slot.feedsIntoSlotId === null) return;
    const targets = await transaction.select({ slot: bracketSlots, round: bracketRounds }).from(bracketSlots).innerJoin(bracketRounds, eq(bracketSlots.roundId, bracketRounds.id)).where(eq(bracketSlots.id, source.slot.feedsIntoSlotId)).for('update');
    const target = targets[0];
    if (target === undefined) fail('INVALID_BRACKET_STATE', 'Posisi tujuan di bagan tidak ditemukan');
    if (target.slot.teamId !== null && target.slot.teamId !== winnerTeamId && !allowReplace) fail('PROPAGATION_BLOCKED', 'Posisi tujuan di bagan sudah berisi tim lain');
    await transaction.update(bracketSlots).set({ teamId: winnerTeamId }).where(eq(bracketSlots.id, target.slot.id));
    const targetSlots = await transaction.select().from(bracketSlots).where(and(eq(bracketSlots.bracketId, row.bracketId), eq(bracketSlots.roundId, target.slot.roundId)));
    const firstIndex = target.slot.slotIndex % 2 === 0 ? target.slot.slotIndex - 1 : target.slot.slotIndex;
    const first = targetSlots.find((slot) => slot.slotIndex === firstIndex);
    if (first === undefined) return;
    const downstream = await transaction.select().from(matches).where(and(eq(matches.bracketId, row.bracketId), eq(matches.bracketSlotId, first.id))).for('update');
    const nextMatch = downstream[0];
    if (nextMatch === undefined) return;
    const field = target.slot.slotIndex % 2 === 1 ? 'homeTeamId' : 'awayTeamId';
    const occupied = nextMatch[field];
    if (occupied !== null && occupied !== winnerTeamId && !allowReplace) fail('PROPAGATION_BLOCKED', 'Pertandingan berikutnya sudah berisi tim lain');
    const relayTarget = (await transaction.select().from(relayStates).where(eq(relayStates.matchId, nextMatch.id))).length > 0;
    if (relayTarget && !['SCHEDULED', 'READY'].includes(nextMatch.status)) fail('DOWNSTREAM_MATCHES_PLAYED', 'Pertandingan tujuan sudah dimulai');
    await transaction.update(matches).set({ [field]: winnerTeamId, updatedAt: context.now().toISOString(), ...(relayTarget ? { revision: sql`${matches.revision} + 1` } : {}) }).where(eq(matches.id, nextMatch.id));
    if (nextMatch.kind === 'TIE') await syncRubberSides(transaction, nextMatch.id, { [field]: winnerTeamId }, context.now().toISOString());
    return nextMatch.id;
  }

  async function clearKnockoutPropagation(transaction: Transaction, row: typeof matches.$inferSelect) {
    if (row.bracketId === null || row.bracketSlotId === null) return;
    const sources = await transaction.select().from(bracketSlots).where(eq(bracketSlots.id, row.bracketSlotId));
    const targetId = sources[0]?.feedsIntoSlotId;
    if (targetId === undefined || targetId === null) return;
    const targets = await transaction.select({ slot: bracketSlots, round: bracketRounds }).from(bracketSlots).innerJoin(bracketRounds, eq(bracketSlots.roundId, bracketRounds.id)).where(eq(bracketSlots.id, targetId)).for('update');
    const target = targets[0];
    if (target === undefined) return;
    await transaction.update(bracketSlots).set({ teamId: null }).where(eq(bracketSlots.id, targetId));
    const peers = await transaction.select().from(bracketSlots).where(and(eq(bracketSlots.bracketId, row.bracketId), eq(bracketSlots.roundId, target.slot.roundId)));
    const firstIndex = target.slot.slotIndex % 2 === 0 ? target.slot.slotIndex - 1 : target.slot.slotIndex;
    const first = peers.find((slot) => slot.slotIndex === firstIndex);
    if (first === undefined) return;
    const field = target.slot.slotIndex % 2 === 1 ? 'homeTeamId' : 'awayTeamId';
    const cleared = await transaction.update(matches).set({ [field]: null, updatedAt: context.now().toISOString() }).where(and(eq(matches.bracketId, row.bracketId), eq(matches.bracketSlotId, first.id))).returning({ id: matches.id, kind: matches.kind });
    for (const tie of cleared.filter((match) => match.kind === 'TIE')) await syncRubberSides(transaction, tie.id, { [field]: null }, context.now().toISOString());
  }

  async function clearSnapshots(transaction: Transaction, categoryId: string) {
    await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, categoryId));
  }

  async function command(
    id: string,
    matchCommand: MatchCommand,
    expectedRevision: number | undefined,
    principal: Principal,
    setNumber?: number,
    audit?: { action: string; reason: string; requestId?: string | undefined },
    scorerView = false,
  ) {
    const current = await loadMatch(id);
    const isCommunityAdmin = await assertScorerAccess(principal, current);
    await assertNotRelay(current.id);
    if (current.kind === 'TIE' && !TIE_COMMANDS.has(matchCommand.type)) {
      fail('INVALID_MATCH_TRANSITION', 'Pertandingan beregu dimainkan per partai: catat skor di partainya. Di sini hanya walkover atau pembatalan.');
    }
    // Every other match touched in this transaction — the parent tie, cancelled rubbers.
    const related = new Set<string>();
    const updated = await context.db.transaction(async (transaction) => {
      const now = context.now().toISOString();
      // Tie before rubber, on every path, so concurrent writes can never deadlock.
      const parent = current.parentMatchId === null ? undefined : await lockMatchById(transaction, current.parentMatchId);
      const row = await lockMatchById(transaction, id);
      if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      if (expectedRevision !== undefined && row.revision !== expectedRevision) fail('STALE_REVISION', 'Pertandingan sudah diubah dari tempat lain. Muat ulang lalu coba lagi.', { expectedRevision, actualRevision: row.revision, currentMatch: matchSummary(row) });
      if (parent !== undefined && isTerminalStatus(parent.status) && matchCommand.type === 'reopenMatch') {
        fail('INVALID_MATCH_TRANSITION', 'Partai ini tidak bisa dibuka kembali karena pertandingan beregunya sudah selesai');
      }
      const setRows = await transaction.select().from(matchSets).where(eq(matchSets.matchId, id)).orderBy(asc(matchSets.setNumber));
      if (setNumber !== undefined) {
        const active = setRows.find((set) => set.status === 'IN_PROGRESS');
        if (active?.setNumber !== setNumber) fail('INVALID_SCORE', 'Gim ini bukan gim yang sedang berjalan', { setNumber });
      }
      if (matchCommand.type === 'startMatch') {
        if (row.kind === 'RUBBER') await assertRubberCanStart(transaction, row);
        if (row.courtId !== null) {
          await assertCourtUsable(transaction, row.courtId);
          // A live tie is not on court; the rubber being played on it is.
          const courtConflict = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.courtId, row.courtId), eq(matches.status, 'IN_PROGRESS'), ne(matches.id, id), ne(matches.kind, 'TIE'))).limit(1);
          if (courtConflict.length > 0) fail('COURT_OCCUPIED', 'Lapangan ini sedang dipakai pertandingan yang berlangsung');
        }
        const teamIds = [row.homeTeamId, row.awayTeamId].filter((teamId): teamId is string => teamId !== null);
        if (teamIds.length > 0) {
          for (const teamId of [...teamIds].sort()) {
            await lockAdvisoryKey(transaction, `live-team:${teamId}`);
          }
          // Rubbers of one tie share their squads; they may run side by side, and are
          // kept apart per player by assertRubberCanStart instead.
          const ownTie = row.parentMatchId === null ? [] : [ne(matches.id, row.parentMatchId), or(isNull(matches.parentMatchId), ne(matches.parentMatchId, row.parentMatchId))];
          const teamConflict = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.status, 'IN_PROGRESS'), ne(matches.id, id), ...ownTie, or(inArray(matches.homeTeamId, teamIds), inArray(matches.awayTeamId, teamIds)))).limit(1);
          if (teamConflict.length > 0) fail('TEAM_ALREADY_PLAYING', 'Salah satu tim sedang bermain di pertandingan lain');
        }
      }
      const key = await structuralKey(transaction, row.bracketSlotId);
      const domain = matchFromPersistence(row, setRows, key);
      const next = unwrapDomain(applyMatchCommand(domain, matchCommand, { clock: fixedClock(now) }));
      if (matchCommand.type === 'reopenMatch' && row.status === 'COMPLETED') await clearKnockoutPropagation(transaction, row);
      await persistDomainMatch(transaction, row, next);
      // A rubber has no bracket slot, so this never advances anything for a rubber;
      // only its tie, below, can.
      if (next.status === 'COMPLETED' && row.status !== 'COMPLETED') {
        await propagateKnockout(transaction, row, next.winnerTeamId);
        await clearSnapshots(transaction, row.categoryId);
      }
      if (row.kind === 'TIE' && isTerminalStatus(next.status)) {
        // A walkover or cancellation ends the tie outright: no rubber of it is played on.
        for (const rubberId of await cancelRubbers(transaction, id, [...OPEN_STATUSES], now)) related.add(rubberId);
        await settleTie(transaction, id, now);
      }
      if (row.kind === 'RUBBER' && row.parentMatchId !== null) {
        const settled = await settleTie(transaction, row.parentMatchId, now);
        if (settled.changed) related.add(row.parentMatchId);
        if (settled.completed) {
          await propagateKnockout(transaction, settled.before, settled.winnerTeamId);
          await clearSnapshots(transaction, row.categoryId);
        }
        for (const rubberId of settled.cancelledRubberIds) related.add(rubberId);
      }
      if (audit !== undefined) {
        await writeAudit(context, transaction, principal, { action: audit.action, entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: domain, afterState: next, reason: audit.reason, requestId: audit.requestId });
      }
      const changed = await transaction.select().from(matches).where(eq(matches.id, id));
      const after = changed[0];
      if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pertandingan');
      return after;
    });
    // Published only after commit: HTTP stays authoritative, events only invalidate.
    await context.realtime.matchChanged(id);
    for (const relatedId of related) await context.realtime.matchChanged(relatedId);
    return scorerView ? scorerDetail(updated) : detail(updated, isCommunityAdmin);
  }

  async function assertNotRelay(id: string) {
    const rows = await context.db.select().from(relayStates).where(eq(relayStates.matchId, id));
    if (rows.length) fail('INVALID_MATCH_TRANSITION', 'Gunakan kontrol estafet, bukan pencatatan gim');
  }

  return {
    async relayCommand(id: string, input: RelayCommandRequest, principal: Principal, admin = false, requestId?: string) {
      const current = await loadMatch(id);
      await assertScorerAccess(principal, current);
      if (!admin && input.command.type === 'CANCEL') fail('FORBIDDEN', 'Pembatalan hanya untuk admin');
      let downstreamId: string | undefined;
      const updated = await context.db.transaction(async (transaction) => {
        const row = await lockMatchById(transaction, id);
        if (!row) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        // Recheck assignment after locking: reassignment cannot race a scorer command.
        await assertScorerAccess(principal, row);
        if (row.revision !== input.expectedRevision) fail('STALE_REVISION', 'Skor berubah. Muat ulang lalu coba lagi.', { expectedRevision: input.expectedRevision, actualRevision: row.revision });
        if (isTerminalStatus(row.status)) fail('INVALID_MATCH_TRANSITION', 'Hasil estafet sudah terkunci; koreksi tidak boleh mengubah hasil yang diteruskan');
        const state = await readRelayState(transaction, row);
        if (!state) fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini bukan estafet');
        if (!row.homeTeamId || !row.awayTeamId) fail('INVALID_MATCH_TRANSITION', 'Kedua tim belum ditentukan');
        if (input.command.type === 'START_SEGMENT') {
          const teamIds = [row.homeTeamId, row.awayTeamId].sort();
          for (const teamId of teamIds) await lockAdvisoryKey(transaction, 'live-team:' + teamId);
          const conflict = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.status, 'IN_PROGRESS'), ne(matches.id, id), or(inArray(matches.homeTeamId, teamIds), inArray(matches.awayTeamId, teamIds)))).limit(1);
          if (conflict.length) fail('TEAM_ALREADY_PLAYING', 'Salah satu tim sedang bermain');
          if (row.courtId) {
            await lockAdvisoryKey(transaction, 'live-court:' + row.courtId);
            await assertCourtUsable(transaction, row.courtId);
            const occupied = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.courtId, row.courtId), eq(matches.status, 'IN_PROGRESS'), ne(matches.id, id), ne(matches.kind, 'TIE'))).limit(1);
            if (occupied.length) fail('COURT_OCCUPIED', 'Lapangan sedang dipakai');
          }
        }
        const next = unwrapDomain(transitionRelay(state, input.command, { home: await rosterOf(transaction, row.homeTeamId), away: await rosterOf(transaction, row.awayTeamId) }));
        await persistRelayState(transaction, row, next, context.now().toISOString());
        if (next.status === 'COMPLETED') {
          const winnerId = next.winner === 'HOME' ? row.homeTeamId : row.awayTeamId;
          downstreamId = await propagateKnockout(transaction, row, winnerId);
        }
        await clearSnapshots(transaction, row.categoryId);
        await writeAudit(context, transaction, principal, { action: 'RELAY_' + input.command.type, entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: state, afterState: next, ...(input.reason ? { reason: input.reason } : {}), ...(requestId ? { requestId } : {}) });
        return (await transaction.select().from(matches).where(eq(matches.id, id)))[0]!;
      });
      await context.realtime.matchChanged(id);
      if (downstreamId) await context.realtime.matchChanged(downstreamId);
      await context.realtime.categoryChanged(updated.categoryId);
      return admin ? detail(updated, true) : scorerDetail(updated);
    },

    async list(query: ListMatchesQuery) {
      const filters = [
        ...(query.tournamentId === undefined ? [] : [eq(matches.tournamentId, query.tournamentId)]),
        ...(query.categoryId === undefined ? [] : [eq(matches.categoryId, query.categoryId)]),
        ...(query.stageId === undefined ? [] : [eq(matches.stageId, query.stageId)]),
        ...(query.groupId === undefined ? [] : [eq(matches.groupId, query.groupId)]),
        ...(query.courtId === undefined ? [] : [eq(matches.courtId, query.courtId)]),
        ...(query.status === undefined ? [] : [eq(matches.status, query.status)]),
        ...(query.round === undefined ? [] : [eq(matches.roundNumber, query.round)]),
        ...(query.date === undefined ? [] : [sql`${matches.scheduledAt}::date = ${query.date}`]),
        // Fixtures only (singles matches and ties) unless one tie's rubbers are asked for.
        query.parentMatchId === undefined ? ne(matches.kind, 'RUBBER') : eq(matches.parentMatchId, query.parentMatchId),
      ];
      const rows = await context.db.select().from(matches).where(and(...filters)).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber), asc(matches.rubberNumber));
      return Promise.all(rows.map((row) => matchSummaryWithRelay(context.db, row)));
    },

    async get(id: string, admin = false) {
      const row = await loadMatch(id);
      if (!admin) {
        const owner = await context.db.query.tournaments.findFirst({
          where: (table, operators) => operators.and(operators.eq(table.id, row.tournamentId), operators.isNotNull(table.publishedAt)),
        });
        if (owner === undefined) fail('NOT_FOUND', 'Pertandingan yang dipublikasikan tidak ditemukan', { id });
      }
      return detail(row, admin);
    },

    async assigned(principal: Principal, status?: (typeof matches.$inferSelect)['status']) {
      const direct = [eq(matches.assignedScorerId, principal.id)];
      const assignments = await context.db.select().from(scorerAssignments).where(eq(scorerAssignments.userId, principal.id));
      const scope = assignments.flatMap((assignment) => [
        ...(assignment.courtId === null ? [] : [eq(matches.courtId, assignment.courtId)]),
        ...(assignment.categoryId === null ? [] : [eq(matches.categoryId, assignment.categoryId)]),
      ]);
      // A scorer scores rubbers, never the tie that aggregates them.
      const rows = await context.db.select().from(matches).where(and(or(...direct, ...scope), ne(matches.kind, 'TIE'), ...(status === undefined ? [] : [eq(matches.status, status)]))).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber), asc(matches.rubberNumber));
      return Promise.all(rows.map(async (row) => ({ ...await matchSummaryWithRelay(context.db, row), context: await scorerContext(row) })));
    },

    async getForScorer(id: string, principal: Principal) {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      return scorerDetail(row);
    },

    start(id: string, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'startMatch' }, expectedRevision, principal, undefined, undefined, true);
    },
    startSet(id: string, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'startSet' }, expectedRevision, principal, undefined, undefined, true);
    },
    updateScore(id: string, setNumber: number, homeScore: number, awayScore: number, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'updateSetScore', setNumber, homeScore, awayScore }, expectedRevision, principal, setNumber, undefined, true);
    },
    point(id: string, setNumber: number, side: 'HOME' | 'AWAY', expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'recordPoint', side }, expectedRevision, principal, setNumber, undefined, true);
    },
    undo(id: string, setNumber: number, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'undoLastPoint' }, expectedRevision, principal, setNumber, undefined, true);
    },
    completeSet(id: string, setNumber: number, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'completeSet' }, expectedRevision, principal, setNumber, undefined, true);
    },
    complete(id: string, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'completeMatch' }, expectedRevision, principal, undefined, undefined, true);
    },
    walkover(id: string, teamId: string, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'reportWalkover', walkoverAgainstTeamId: teamId }, expectedRevision, principal, undefined, undefined, true);
    },
    retire(id: string, teamId: string, expectedRevision: number | undefined, principal: Principal) {
      return command(id, { type: 'reportRetirement', retiredTeamId: teamId }, expectedRevision, principal, undefined, undefined, true);
    },

    /**
     * Books one fixture's court and/or time. Lock order: the tournament's schedule
     * lock, then the match row (then, through the cascade, a tie's rubbers — tie before
     * rubber, as everywhere). The whole tournament's schedule is read and validated
     * inside that lock, so two concurrent bookings cannot both pass a check that only
     * one of them can satisfy.
     */
    async schedule(id: string, input: ScheduleMatchRequest, actor: Principal, requestId?: string) {
      const target = await loadMatch(id);
      if (target.kind === 'RUBBER') fail('INVALID_MATCH_TRANSITION', 'Partai mengikuti jadwal dan lapangan pertandingan beregunya; atur jadwal di pertandingan beregu');
      const { row, rubberIds } = await context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, target.tournamentId);
        const current = await lockMatchById(transaction, id);
        if (current === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        assertReschedulable(current);
        // Checked against the match as it will be after this change, so moving only the
        // time still respects the court it keeps (and vice versa).
        if (current.scheduleLockedAt !== null) fail('SCHEDULE_LOCKED', `Jadwal pertandingan #${current.matchNumber} dikunci. Buka kuncinya dulu sebelum mengubah jadwal atau lapangannya.`);
        const courtId = input.courtId === undefined ? current.courtId : input.courtId;
        const scheduledAt = input.scheduledAt === undefined ? toIsoStringOrNull(current.scheduledAt) : input.scheduledAt;
        const tournamentSchedule = await loadTournamentSchedule(transaction, current.tournamentId);
        await assertScheduleRevision(transaction, current.tournamentId, input.expectedScheduleRevision);
        const checked = assertTournamentScheduleChange(tournamentSchedule, [{ matchId: id, courtId, scheduledAt }]);

        // The booking captures the duration in force now; later setting changes never move it.
        const booking = {
          ...(input.courtId === undefined ? {} : { courtId: input.courtId }),
          ...(input.scheduledAt === undefined ? {} : { scheduledAt: input.scheduledAt }),
          plannedDurationMinutes: scheduledAt === null ? null : newBookingDuration(tournamentSchedule, id),
        };
        const updatedRows = await transaction.update(matches).set({ ...booking, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, id)).returning();
        const updated = updatedRows[0];
        if (updated === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan jadwal pertandingan');
        // A tie's rubbers are played on its court; their time is the tie's.
        const timing = { ...(input.courtId === undefined ? {} : { courtId: input.courtId }), ...(input.scheduledAt === undefined ? {} : { scheduledAt: input.scheduledAt }) };
        const cascaded = current.kind === 'TIE' && Object.keys(timing).length > 0 ? await cascadeToRubbers(transaction, id, timing) : [];
        const scheduleRevision = await bumpScheduleRevision(transaction, current.tournamentId);
        await writeAudit(context, transaction, actor, {
          action: 'SCHEDULE',
          entityType: 'MATCH',
          entityId: id,
          tournamentId: current.tournamentId,
          categoryId: current.categoryId,
          beforeState: bookingOf(current),
          afterState: { ...bookingOf(updated), scheduleRevision, participantCoverage: checked.result.participantCoverage, warnings: checked.warnings },
          requestId,
        });
        return { row: updated, rubberIds: cascaded };
      });
      // Published only after commit.
      await context.realtime.matchChanged(id);
      for (const rubberId of rubberIds) await context.realtime.matchChanged(rubberId);
      return detail(row, true);
    },

    async assignScorer(id: string, input: AssignScorerRequest) {
      const { row, rubberIds } = await context.db.transaction(async (transaction) => {
        const rows = await transaction.update(matches).set({ assignedScorerId: input.userId, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, id)).returning();
        const updatedRow = rows[0];
        if (updatedRow === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        // The scorer assigned to a tie scores its rubbers.
        const cascaded = updatedRow.kind === 'TIE' ? await cascadeToRubbers(transaction, id, { assignedScorerId: input.userId }) : [];
        return { row: updatedRow, rubberIds: cascaded };
      });
      await context.realtime.matchChanged(id);
      for (const rubberId of rubberIds) await context.realtime.matchChanged(rubberId);
      return detail(row, true);
    },

    /**
     * Sets a TEAM NORMAL rubber's players before it starts. Each side is validated
     * against its own squad's registered roster and the rubber's discipline; playing
     * the same player in several rubbers is allowed, playing them at once is not
     * (checked when a rubber starts).
     */
    async setLineup(id: string, input: SetRubberLineupRequest, actor: Principal, requestId?: string) {
      const current = await loadMatch(id);
      if (current.kind !== 'RUBBER' || current.parentMatchId === null || current.rubberDiscipline === null) fail('INVALID_LINEUP', 'Susunan pemain hanya untuk partai dari pertandingan beregu');
      const discipline = current.rubberDiscipline;
      const parentId = current.parentMatchId;
      const updated = await context.db.transaction(async (transaction) => {
        const parent = await lockMatchById(transaction, parentId);
        const row = await lockMatchById(transaction, id);
        if (parent === undefined || row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (isTerminalStatus(parent.status)) fail('INVALID_MATCH_TRANSITION', 'Pertandingan beregunya sudah selesai');
        if (row.status !== 'SCHEDULED' && row.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Susunan pemain hanya bisa diubah sebelum partai dimulai');
        if (row.homeTeamId === null || row.awayTeamId === null) fail('INVALID_LINEUP', 'Kedua tim untuk partai ini belum ditentukan');
        const [homeRoster, awayRoster] = await Promise.all([rosterOf(transaction, row.homeTeamId), rosterOf(transaction, row.awayTeamId)]);
        const homeLineup = unwrapDomain(validateLineup({ discipline, rosterPlayerIds: homeRoster, playerIds: input.homePlayerIds }));
        const awayLineup = unwrapDomain(validateLineup({ discipline, rosterPlayerIds: awayRoster, playerIds: input.awayPlayerIds }));
        const rows = await transaction.update(matches).set({ homeLineup, awayLineup, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, id)).returning();
        const after = rows[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan susunan pemain');
        await writeAudit(context, transaction, actor, { action: 'SET_LINEUP', entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: { homeLineup: row.homeLineup, awayLineup: row.awayLineup }, afterState: { homeLineup, awayLineup }, requestId });
        return after;
      });
      await context.realtime.matchChanged(id);
      return detail(updated, true);
    },

    cancel(id: string, reason: string, principal: Principal, requestId?: string) {
      return command(id, { type: 'cancelMatch', reason }, undefined, principal, undefined, { action: 'CANCEL', reason, requestId });
    },
    reopen(id: string, reason: string, principal: Principal, requestId?: string) {
      return command(id, { type: 'reopenMatch', reason }, undefined, principal, undefined, { action: 'REOPEN', reason, requestId });
    },

    async correct(id: string, input: CorrectMatchRequest, actor: Principal, requestId?: string) {
      const current = await loadMatch(id);
      await assertNotRelay(id);
      if (current.kind === 'TIE') fail('INVALID_MATCH_TRANSITION', 'Hasil pertandingan beregu ditentukan partainya; koreksi skor di partai');
      const related = new Set<string>();
      const updated = await context.db.transaction(async (transaction) => {
        const now = context.now().toISOString();
        const parent = current.parentMatchId === null ? undefined : await lockMatchById(transaction, current.parentMatchId);
        // Correcting a rubber after its tie is decided could silently flip a result that
        // has already advanced the bracket, so a decided tie freezes its rubbers.
        if (parent !== undefined && isTerminalStatus(parent.status)) fail('INVALID_MATCH_TRANSITION', 'Partai ini tidak bisa dikoreksi karena pertandingan beregunya sudah selesai');
        const row = await lockMatchById(transaction, id);
        if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        const setRows = await transaction.select().from(matchSets).where(eq(matchSets.matchId, id)).orderBy(asc(matchSets.setNumber));
        const key = await structuralKey(transaction, row.bracketSlotId);
        const domain = matchFromPersistence(row, setRows, key);
        const corrected = unwrapDomain(correctMatch(domain, {
          sets: input.sets,
          resultType: input.resultType,
          ...(input.walkoverAgainstTeamId === undefined ? {} : { walkoverAgainstTeamId: input.walkoverAgainstTeamId }),
          ...(input.retiredTeamId === undefined ? {} : { retiredTeamId: input.retiredTeamId }),
          reason: input.reason,
        }, { clock: fixedClock(context.now().toISOString()) }));
        if (input.winnerTeamId !== undefined && corrected.match.winnerTeamId !== input.winnerTeamId) fail('INVALID_SCORE', 'Pemenang yang dikirim tidak sesuai dengan skor koreksi');
        if (corrected.winnerChanged && row.bracketId !== null && row.bracketSlotId !== null) {
          const source = await transaction.select().from(bracketSlots).where(eq(bracketSlots.id, row.bracketSlotId));
          const targetId = source[0]?.feedsIntoSlotId;
          if (targetId !== undefined && targetId !== null) {
            const downstream = await transaction.select().from(matches).where(and(eq(matches.bracketId, row.bracketId), ne(matches.status, 'SCHEDULED'), ne(matches.status, 'READY')));
            if (downstream.some((match) => match.roundNumber > row.roundNumber)) fail('DOWNSTREAM_MATCHES_PLAYED', 'Pertandingan gugur berikutnya sudah dimainkan');
          }
        }
        await persistDomainMatch(transaction, row, corrected.match);
        await clearSnapshots(transaction, row.categoryId);
        if (corrected.winnerChanged) {
          await clearKnockoutPropagation(transaction, row);
          await propagateKnockout(transaction, row, corrected.match.winnerTeamId, true);
        }
        if (row.kind === 'RUBBER' && row.parentMatchId !== null) {
          const settled = await settleTie(transaction, row.parentMatchId, now);
          if (settled.changed) related.add(row.parentMatchId);
          if (settled.completed) await propagateKnockout(transaction, settled.before, settled.winnerTeamId);
          for (const rubberId of settled.cancelledRubberIds) related.add(rubberId);
        }
        await writeAudit(context, transaction, actor, { action: 'CORRECT', entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: domain, afterState: corrected.match, reason: input.reason, requestId });
        const changed = await transaction.select().from(matches).where(eq(matches.id, id));
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pertandingan');
        return after;
      });
      await context.realtime.matchChanged(id);
      for (const relatedId of related) await context.realtime.matchChanged(relatedId);
      return detail(updated, true);
    },

    /**
     * The existing simple layout — fixtures in match-number order, dealt round-robin
     * across the chosen courts, one slot every `matchDurationMinutes + bufferMinutes`
     * — now built in full first and validated as one plan against the whole
     * tournament (every category's bookings, this category's live matches, players
     * across categories, knockout order, tie lengths). An invalid plan is refused as a
     * whole, with every violation in the error details; nothing is written. A better
     * layout algorithm is Phase S3's job, not this one's.
     *
     * `matchDurationMinutes` and `bufferMinutes` set the spacing only: bookings are
     * validated with each booking's own estimate (category, else tournament; per rubber
     * for a tie) and the tournament's rest, changeover, sessions and court closures —
     * the rules every other scheduling write uses.
     *
     * Schedule-locked fixtures are never moved: they stay where they are and are
     * validated against like any other existing booking (Phase S2).
     */
    async autoSchedule(categoryId: string, input: AutoScheduleRequest, actor: Principal, requestId?: string) {
      const category = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, categoryId) });
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      const slotLength = (input.matchDurationMinutes + input.bufferMinutes) * 60 * 1000;
      const { rows, rubberIds } = await context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, category.tournamentId);
        await assertScheduleRevision(transaction, category.tournamentId, input.expectedScheduleRevision);
        // Fixtures only: a tie's rubbers take its court with it.
        const candidates = await transaction.select().from(matches).where(and(eq(matches.categoryId, categoryId), eq(matches.status, 'SCHEDULED'), ne(matches.kind, 'RUBBER'), isNull(matches.scheduleLockedAt))).orderBy(asc(matches.matchNumber), asc(matches.id)).for('update');
        const tournamentSchedule = await loadTournamentSchedule(transaction, category.tournamentId);
        for (const courtId of new Set(input.courtIds)) {
          if (!tournamentSchedule.courtNames.has(courtId)) fail('NOT_FOUND', 'Satu atau lebih lapangan bukan milik turnamen ini');
          if (tournamentSchedule.resources.some((resource) => resource.id === courtId && resource.available === false)) {
            fail('COURT_UNAVAILABLE', `${tournamentSchedule.courtNames.get(courtId) ?? 'Lapangan'} sedang ditutup (tidak tersedia). Pilih lapangan lain, atau ubah statusnya di halaman Lapangan.`, { courtId });
          }
        }
        const plan = candidates.map((row, index) => ({
          matchId: row.id,
          courtId: input.courtIds[index % input.courtIds.length]!,
          scheduledAt: new Date(new Date(input.startAt).getTime() + Math.floor(index / input.courtIds.length) * slotLength).toISOString(),
        }));
        const checked = assertTournamentScheduleChange(tournamentSchedule, plan, 'plan');

        const cascaded: string[] = [];
        const scheduleRevision = plan.length === 0 ? tournamentSchedule.scheduleRevision : await bumpScheduleRevision(transaction, category.tournamentId);
        for (const [index, booking] of plan.entries()) {
          const before = candidates[index]!;
          const plannedDurationMinutes = newBookingDuration(tournamentSchedule, booking.matchId);
          await transaction.update(matches).set({ courtId: booking.courtId, scheduledAt: booking.scheduledAt, plannedDurationMinutes, revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() }).where(eq(matches.id, booking.matchId));
          if (before.kind === 'TIE') cascaded.push(...await cascadeToRubbers(transaction, booking.matchId, { courtId: booking.courtId, scheduledAt: booking.scheduledAt }));
          await writeAudit(context, transaction, actor, {
            action: 'AUTO_SCHEDULE',
            entityType: 'MATCH',
            entityId: booking.matchId,
            tournamentId: category.tournamentId,
            categoryId,
            beforeState: bookingOf(before),
            afterState: { courtId: booking.courtId, scheduledAt: booking.scheduledAt, plannedDurationMinutes, scheduleRevision, participantCoverage: checked.result.participantCoverage },
            requestId,
          });
        }
        return { rows: candidates, rubberIds: cascaded };
      });
      await Promise.all([...rows.map((row) => row.id), ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      const updated = await context.db.select().from(matches).where(and(eq(matches.categoryId, categoryId), ne(matches.kind, 'RUBBER'))).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber));
      return Promise.all(updated.map((row) => matchSummaryWithRelay(context.db, row)));
    },

    /**
     * Pins (or unpins) a fixture's booking (Phase S2). A lock needs a complete booking —
     * a court and a time — on a fixture that has not started; an unscheduled fixture has
     * nothing to pin. While locked, no scheduling write, manual or automatic, may move or
     * clear it. Lock metadata is scheduling state, kept apart from scoring: the match's
     * own revision is untouched, the tournament's schedule revision moves. Locking an
     * already-locked fixture (or unlocking an unlocked one) changes nothing.
     */
    async setScheduleLock(id: string, locked: boolean, input: ScheduleRevisionGuard, actor: Principal, requestId?: string) {
      const target = await loadMatch(id);
      if (target.kind === 'RUBBER') fail('INVALID_MATCH_TRANSITION', 'Partai mengikuti jadwal pertandingan beregunya; kunci jadwal di pertandingan beregu');
      const outcome = await context.db.transaction(async (transaction) => {
        await lockTournamentSchedule(transaction, target.tournamentId);
        const current = await lockMatchById(transaction, id);
        if (current === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        const revision = await assertScheduleRevision(transaction, current.tournamentId, input.expectedScheduleRevision);
        if ((current.scheduleLockedAt !== null) === locked) return { row: current, scheduleRevision: revision, changed: false };
        if (locked) {
          if (current.status !== 'SCHEDULED' && current.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Hanya jadwal pertandingan yang belum dimulai yang bisa dikunci.');
          if (current.courtId === null || current.scheduledAt === null) fail('VALIDATION_FAILED', 'Jadwal hanya bisa dikunci setelah pertandingan punya lapangan dan jam.');
        }
        const now = context.now().toISOString();
        const rows = await transaction.update(matches).set(locked ? { scheduleLockedAt: now, scheduleLockedBy: actor.id } : { scheduleLockedAt: null, scheduleLockedBy: null }).where(eq(matches.id, id)).returning();
        const row = rows[0];
        if (row === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan kunci jadwal');
        const scheduleRevision = await bumpScheduleRevision(transaction, current.tournamentId);
        await writeAudit(context, transaction, actor, {
          action: locked ? 'SCHEDULE_LOCK' : 'SCHEDULE_UNLOCK',
          entityType: 'MATCH',
          entityId: id,
          tournamentId: current.tournamentId,
          categoryId: current.categoryId,
          beforeState: { ...bookingOf(current), scheduleLockedAt: toIsoStringOrNull(current.scheduleLockedAt), scheduleLockedBy: current.scheduleLockedBy },
          afterState: { ...bookingOf(row), scheduleLockedAt: toIsoStringOrNull(row.scheduleLockedAt), scheduleLockedBy: row.scheduleLockedBy, scheduleRevision },
          requestId,
        });
        return { row, scheduleRevision, changed: true };
      });
      if (outcome.changed) await context.realtime.tournamentChanged(target.tournamentId);
      return {
        matchId: id,
        scheduleLockedAt: toIsoStringOrNull(outcome.row.scheduleLockedAt),
        scheduleLockedBy: outcome.row.scheduleLockedBy,
        scheduleRevision: outcome.scheduleRevision,
      };
    },
  };

  /** Applies a tie's court, time or scorer to its rubbers that are not finished yet. */
  async function cascadeToRubbers(transaction: Transaction, tieId: string, values: { courtId?: string | null; scheduledAt?: string | null; assignedScorerId?: string | null }) {
    const rows = await transaction.update(matches)
      .set({ ...values, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` })
      .where(and(eq(matches.parentMatchId, tieId), inArray(matches.status, [...OPEN_STATUSES])))
      .returning({ id: matches.id });
    return rows.map((row) => row.id);
  }
}

export type MatchService = ReturnType<typeof createMatchService>;
