import type {
  AssignScorerRequest,
  AutoScheduleRequest,
  CorrectMatchRequest,
  ListMatchesQuery,
  ScheduleMatchRequest,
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
  scorerAssignments,
  standingsSnapshots,
  teams,
  tournamentCategories,
  tournaments,
  type Transaction,
} from '@tournament/database';
import {
  applyMatchCommand,
  correctMatch,
  countWonSets,
  fixedClock,
  type Match,
  type MatchCommand,
} from '@tournament/domain';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';
import { hasCommunityAdminAccess, resolveCommunityId } from './tenant-access.js';

function summary(row: typeof matches.$inferSelect) {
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
  };
}

const OPEN_STATUSES = ['SCHEDULED', 'READY', 'IN_PROGRESS'] as const;

/** "10.30" in the tournament's own timezone, for clash messages. */
function clockTime(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(iso));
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

  /**
   * Refuses a booking that overlaps another open match on the same court, or for the
   * same team: each scheduled match occupies one estimated match duration from its
   * start time (the tournament's `matchDurationMinutes`).
   */
  async function assertNoScheduleClash(db: Queryable, booking: { matchId: string | null; tournamentId: string; courtId: string | null; scheduledAt: string; teamIds: readonly string[]; ignoreCategoryId?: string }) {
    const tournament = (await db.select({ duration: tournaments.matchDurationMinutes, timezone: tournaments.timezone }).from(tournaments).where(eq(tournaments.id, booking.tournamentId)).limit(1))[0];
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    const window = tournament.duration * 60_000;
    const start = new Date(booking.scheduledAt).getTime();
    const near = and(
      inArray(matches.status, [...OPEN_STATUSES]),
      sql`${matches.scheduledAt} > ${new Date(start - window).toISOString()}`,
      sql`${matches.scheduledAt} < ${new Date(start + window).toISOString()}`,
      ...(booking.matchId === null ? [] : [ne(matches.id, booking.matchId)]),
      ...(booking.ignoreCategoryId === undefined ? [] : [ne(matches.categoryId, booking.ignoreCategoryId)]),
    );
    const range = (iso: string) => `${clockTime(iso, tournament.timezone)}–${clockTime(new Date(new Date(iso).getTime() + window).toISOString(), tournament.timezone)}`;
    if (booking.courtId !== null) {
      const clash = (await db.select({ matchNumber: matches.matchNumber, scheduledAt: matches.scheduledAt, court: courts.name }).from(matches).innerJoin(courts, eq(courts.id, matches.courtId)).where(and(near, eq(matches.courtId, booking.courtId))).limit(1))[0];
      if (clash !== undefined && clash.scheduledAt !== null) {
        fail('COURT_OCCUPIED', `${clash.court} sudah dipakai pertandingan #${clash.matchNumber} pukul ${range(clash.scheduledAt)}. Satu pertandingan diperkirakan ${tournament.duration} menit.`, { courtId: booking.courtId, scheduledAt: booking.scheduledAt });
      }
    }
    if (booking.teamIds.length > 0) {
      const ids = [...booking.teamIds];
      const clash = (await db.select({ matchNumber: matches.matchNumber, scheduledAt: matches.scheduledAt }).from(matches).where(and(near, or(inArray(matches.homeTeamId, ids), inArray(matches.awayTeamId, ids)))).limit(1))[0];
      if (clash !== undefined && clash.scheduledAt !== null) {
        fail('TEAM_ALREADY_PLAYING', `Salah satu tim sudah dijadwalkan di pertandingan #${clash.matchNumber} pukul ${range(clash.scheduledAt)}.`, { scheduledAt: booking.scheduledAt });
      }
    }
  }

  async function detail(row: typeof matches.$inferSelect, admin = false) {
    const sets = await context.db.select().from(matchSets).where(eq(matchSets.matchId, row.id)).orderBy(asc(matchSets.setNumber));
    const base = {
      ...summary(row),
      sets: sets.map((set) => ({ setNumber: set.setNumber, homeScore: set.homeScore, awayScore: set.awayScore, status: set.status, winner: set.winner, startedAt: toIsoStringOrNull(set.startedAt), completedAt: toIsoStringOrNull(set.completedAt) })),
      walkoverAgainstTeamId: row.walkoverAgainstTeamId,
      retiredTeamId: row.retiredTeamId,
      startedAt: toIsoStringOrNull(row.startedAt),
      completedAt: toIsoStringOrNull(row.completedAt),
      scoringRules: row.scoringRulesSnapshot as Match['scoringRules'],
    };
    return admin ? { ...base, assignedScorerId: row.assignedScorerId } : base;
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
    await transaction.update(matches).set({ [field]: winnerTeamId, updatedAt: context.now().toISOString() }).where(eq(matches.id, nextMatch.id));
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
    await transaction.update(matches).set({ [field]: null, updatedAt: context.now().toISOString() }).where(and(eq(matches.bracketId, row.bracketId), eq(matches.bracketSlotId, first.id)));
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
    const updated = await context.db.transaction(async (transaction) => {
      const row = await lockMatchById(transaction, id);
      if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      if (expectedRevision !== undefined && row.revision !== expectedRevision) fail('STALE_REVISION', 'Pertandingan sudah diubah dari tempat lain. Muat ulang lalu coba lagi.', { expectedRevision, actualRevision: row.revision, currentMatch: summary(row) });
      const setRows = await transaction.select().from(matchSets).where(eq(matchSets.matchId, id)).orderBy(asc(matchSets.setNumber));
      if (setNumber !== undefined) {
        const active = setRows.find((set) => set.status === 'IN_PROGRESS');
        if (active?.setNumber !== setNumber) fail('INVALID_SCORE', 'Gim ini bukan gim yang sedang berjalan', { setNumber });
      }
      if (matchCommand.type === 'startMatch') {
        if (row.courtId !== null) {
          await assertCourtUsable(transaction, row.courtId);
          const courtConflict = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.courtId, row.courtId), eq(matches.status, 'IN_PROGRESS'), ne(matches.id, id))).limit(1);
          if (courtConflict.length > 0) fail('COURT_OCCUPIED', 'Lapangan ini sedang dipakai pertandingan yang berlangsung');
        }
        const teamIds = [row.homeTeamId, row.awayTeamId].filter((teamId): teamId is string => teamId !== null);
        if (teamIds.length > 0) {
          for (const teamId of [...teamIds].sort()) {
            await lockAdvisoryKey(transaction, `live-team:${teamId}`);
          }
          const teamConflict = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.status, 'IN_PROGRESS'), ne(matches.id, id), or(inArray(matches.homeTeamId, teamIds), inArray(matches.awayTeamId, teamIds)))).limit(1);
          if (teamConflict.length > 0) fail('TEAM_ALREADY_PLAYING', 'Salah satu tim sedang bermain di pertandingan lain');
        }
      }
      const key = await structuralKey(transaction, row.bracketSlotId);
      const domain = matchFromPersistence(row, setRows, key);
      const next = unwrapDomain(applyMatchCommand(domain, matchCommand, { clock: fixedClock(context.now().toISOString()) }));
      if (matchCommand.type === 'reopenMatch' && row.status === 'COMPLETED') await clearKnockoutPropagation(transaction, row);
      await persistDomainMatch(transaction, row, next);
      if (next.status === 'COMPLETED' && row.status !== 'COMPLETED') {
        await propagateKnockout(transaction, row, next.winnerTeamId);
        await clearSnapshots(transaction, row.categoryId);
      }
      if (audit !== undefined) {
        await writeAudit(context, transaction, principal, { action: audit.action, entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: domain, afterState: next, reason: audit.reason, requestId: audit.requestId });
      }
      const changed = await transaction.select().from(matches).where(eq(matches.id, id));
      const after = changed[0];
      if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pertandingan');
      return after;
    });
    await context.realtime.matchChanged(id);
    return scorerView ? scorerDetail(updated) : detail(updated, isCommunityAdmin);
  }

  return {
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
      ];
      const rows = await context.db.select().from(matches).where(filters.length === 0 ? undefined : and(...filters)).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber));
      return rows.map(summary);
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
      const rows = await context.db.select().from(matches).where(and(or(...direct, ...scope), ...(status === undefined ? [] : [eq(matches.status, status)]))).orderBy(asc(matches.scheduledAt));
      return Promise.all(rows.map(async (row) => ({ ...summary(row), context: await scorerContext(row) })));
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

    async schedule(id: string, input: ScheduleMatchRequest) {
      const before = await loadMatch(id);
      // Checked against the match as it will be after this change, so moving only the
      // time still respects the court it keeps (and vice versa).
      const courtId = input.courtId === undefined ? before.courtId : input.courtId;
      const scheduledAt = input.scheduledAt === undefined ? toIsoStringOrNull(before.scheduledAt) : input.scheduledAt;
      if (input.courtId !== undefined && input.courtId !== null) await assertCourtUsable(context.db, input.courtId);
      if (scheduledAt !== null && (OPEN_STATUSES as readonly string[]).includes(before.status)) {
        await assertNoScheduleClash(context.db, {
          matchId: id,
          tournamentId: before.tournamentId,
          courtId,
          scheduledAt,
          teamIds: [before.homeTeamId, before.awayTeamId].filter((teamId): teamId is string => teamId !== null),
        });
      }
      const rows = await context.db.update(matches).set({ ...input, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, id)).returning();
      await context.realtime.matchChanged(id);
      return detail(rows[0] ?? before, true);
    },

    async assignScorer(id: string, input: AssignScorerRequest) {
      const rows = await context.db.update(matches).set({ assignedScorerId: input.userId, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, id)).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      await context.realtime.matchChanged(id);
      return detail(row, true);
    },

    cancel(id: string, reason: string, principal: Principal, requestId?: string) {
      return command(id, { type: 'cancelMatch', reason }, undefined, principal, undefined, { action: 'CANCEL', reason, requestId });
    },
    reopen(id: string, reason: string, principal: Principal, requestId?: string) {
      return command(id, { type: 'reopenMatch', reason }, undefined, principal, undefined, { action: 'REOPEN', reason, requestId });
    },

    async correct(id: string, input: CorrectMatchRequest, actor: Principal, requestId?: string) {
      const updated = await context.db.transaction(async (transaction) => {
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
        await writeAudit(context, transaction, actor, { action: 'CORRECT', entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: domain, afterState: corrected.match, reason: input.reason, requestId });
        const changed = await transaction.select().from(matches).where(eq(matches.id, id));
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui pertandingan');
        return after;
      });
      await context.realtime.matchChanged(id);
      return detail(updated, true);
    },

    async autoSchedule(categoryId: string, input: AutoScheduleRequest) {
      const category = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, categoryId) });
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      const rows = await context.db.select().from(matches).where(and(eq(matches.categoryId, categoryId), eq(matches.status, 'SCHEDULED'))).orderBy(asc(matches.matchNumber));
      const courtRows = await context.db.select({ id: courts.id }).from(courts).where(and(eq(courts.tournamentId, category.tournamentId), inArray(courts.id, input.courtIds), isNull(courts.deletedAt)));
      if (courtRows.length !== new Set(input.courtIds).size) fail('NOT_FOUND', 'Satu atau lebih lapangan bukan milik turnamen ini');
      for (const courtId of new Set(input.courtIds)) await assertCourtUsable(context.db, courtId);
      const interval = (input.matchDurationMinutes + input.bufferMinutes) * 60 * 1000;
      await context.db.transaction(async (transaction) => {
        for (const [index, row] of rows.entries()) {
          const courtId = input.courtIds[index % input.courtIds.length];
          if (courtId === undefined) continue;
          const slot = Math.floor(index / input.courtIds.length);
          const scheduledAt = new Date(new Date(input.startAt).getTime() + slot * interval).toISOString();
          // This category's own matches are being re-laid out, so only other categories' bookings count.
          await assertNoScheduleClash(transaction, { matchId: null, tournamentId: category.tournamentId, courtId, scheduledAt, teamIds: [], ignoreCategoryId: categoryId });
          await transaction.update(matches).set({ courtId, scheduledAt, revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() }).where(eq(matches.id, row.id));
        }
      });
      await Promise.all(rows.map((row) => context.realtime.matchChanged(row.id)));
      const updated = await context.db.select().from(matches).where(eq(matches.categoryId, categoryId)).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber));
      return updated.map(summary);
    },
  };
}

export type MatchService = ReturnType<typeof createMatchService>;
