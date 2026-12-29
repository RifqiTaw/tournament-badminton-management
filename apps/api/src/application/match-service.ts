import { relayProjection } from './relay.js';
import { rallySchema, refereeCallReasonSchema, serviceStateSchema, type Rally, type RefereeCall, type RefereeCallReason, type RefereeCallState, type DisqualifyRequest, type MatchIncident, type RecordIncidentRequest, type RelayCommandRequest, type ServiceState } from '@tournament/contracts';
import type {
  AssignScorerRequest,
  AutoScheduleRequest,
  AutoScheduleTournamentOptions,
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
  matchIncidents,
  matchRallyLogs,
  matchSets,
  relayStates,
  relaySegments,
  readRelayState,
  persistRelayState,
  players,
  communityMemberships,
  stages,
  standingsSnapshots,
  teamMembers,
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
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';
import { readSnapshot } from './player-directory-service.js';
import { refreshImportedRules } from './schedule-import/imported-rules.js';
import { publishRemoved, REMOVABLE_STATUSES, removeUnstartedImported } from './schedule-import/remove-imported.js';
import { planSchedule } from './schedule-planner.js';
import { loadEffectiveConfiguration } from './tournament-service.js';
import {
  OPEN_MATCH_STATUSES,
  assertRubberCanStart,
  cancelRubbers,
  isTerminalStatus,
  lineupOf,
  lineupPlayersOf,
  rosterOf,
  settleTie,
  syncRubberSides,
} from './team-tie.js';
import { getMembershipRole, resolveCommunityId } from './tenant-access.js';

/** A court's open call for the tournament referee, from its two columns. */
function refereeCallOf(court: { calledAt: string | null; reason: string | null } | undefined): RefereeCall | null {
  if (court?.calledAt == null) return null;
  const reason = refereeCallReasonSchema.safeParse(court.reason);
  return { reason: reason.success ? reason.data : 'OTHER', calledAt: new Date(court.calledAt).toISOString() };
}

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
    matchNumber: row.matchNumber,
    updatedAt: toIsoStringOrNull(row.updatedAt) ?? undefined,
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
    rubberGender: row.rubberGender as 'MALE' | 'FEMALE' | 'MIXED' | null,
    homeLineup: lineupOf(row.homeLineup),
    awayLineup: lineupOf(row.awayLineup),
    homeRubbersWon: row.homeRubbersWon,
    awayRubbersWon: row.awayRubbersWon,
    externalRef: row.externalRef,
    playOrder: row.playOrder,
    // A time always wins: a day and turn only stand in for a missing time.
    scheduledDay: row.scheduledAt === null ? row.scheduledDay : null,
    turn: row.scheduledAt === null ? row.turn : null,
    calledAt: toIsoStringOrNull(row.calledAt),
    startedAt: toIsoStringOrNull(row.startedAt),
    completedAt: toIsoStringOrNull(row.completedAt),
  };
}

const matchSetDto = (set: typeof matchSets.$inferSelect) =>
  ({ setNumber: set.setNumber, homeScore: set.homeScore, awayScore: set.awayScore, status: set.status, winner: set.winner, serviceState: serviceStateSchema.nullable().parse(set.serviceState) });

/**
 * The people behind each team: its players (a pair's members, a squad's roster), so one
 * player entered in two categories is still one person. A team without known players
 * stands for itself.
 */
async function playersOfTeams(db: Database | Transaction, teamIds: readonly (string | null)[]): Promise<Map<string, string[]>> {
  const ids = [...new Set(teamIds.filter((id): id is string => id !== null))];
  const result = new Map<string, string[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return result;
  const [pairs, rosters] = await Promise.all([
    db.select({ teamId: teamMembers.teamId, playerId: teamMembers.playerId }).from(teamMembers).where(inArray(teamMembers.teamId, ids)),
    db.select({ teamId: teamRosterMembers.teamId, playerId: teamRosterMembers.playerId }).from(teamRosterMembers).where(inArray(teamRosterMembers.teamId, ids)),
  ]);
  for (const member of [...pairs, ...rosters]) result.get(member.teamId)?.push(member.playerId);
  for (const [teamId, people] of result) if (people.length === 0) people.push(`team:${teamId}`);
  return result;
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
      // Rubbers are booked through their tie, never on their own.
      ne(matches.kind, 'RUBBER'),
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

  async function detail(row: typeof matches.$inferSelect, admin = false, relayGenders = admin) {
    const projection = await context.db.transaction(async (transaction) => {
      const [latest] = await transaction.select().from(matches).where(eq(matches.id, row.id)).for('share');
      if (!latest) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      return { row: latest, relay: await relayProjection(transaction, latest, { genders: relayGenders }) };
    });
    const sets = await context.db.select().from(matchSets).where(eq(matchSets.matchId, projection.row.id)).orderBy(asc(matchSets.setNumber));
    const base = detailOf(projection.row, projection.relay, sets, admin);
    // Cards and injuries are the organisers' business: never in the public's answer.
    return admin ? { ...base, incidents: await incidentsOf(projection.row.id) } : base;
  }

  async function incidentsOf(matchId: string): Promise<MatchIncident[]> {
    const rows = await context.db.select().from(matchIncidents).where(eq(matchIncidents.matchId, matchId)).orderBy(asc(matchIncidents.createdAt));
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      side: row.side,
      playerName: row.playerName,
      setNumber: row.setNumber,
      homeScore: row.homeScore,
      awayScore: row.awayScore,
      occurredAt: new Date(row.occurredAt).toISOString(),
    }));
  }

  /** Stores an incident under the court phone's own id; false when it is already there. */
  async function insertIncident(transaction: Transaction, matchId: string, incident: MatchIncident, principal: Principal): Promise<boolean> {
    const inserted = await transaction.insert(matchIncidents)
      .values({ ...incident, matchId, recordedBy: principal.id, createdAt: context.now().toISOString() })
      .onConflictDoNothing().returning({ id: matchIncidents.id });
    return inserted.length > 0;
  }

  /** Changes a match's incidents from its court phone; the match moves to a new revision. */
  async function changeIncidents(id: string, principal: Principal, device: string | undefined, change: (transaction: Transaction, row: typeof matches.$inferSelect) => Promise<boolean>) {
    const current = await loadMatch(id);
    await assertScorerAccess(principal, current);
    await assertNotRelay(id);
    const result = await context.db.transaction(async (transaction) => {
      const row = await lockMatchById(transaction, id);
      if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      assertDeviceMayScore(row, device);
      if (!(await change(transaction, row))) return { row, changed: false };
      await claimForDevice(transaction, row, device);
      const [next] = await transaction.update(matches).set({ revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() }).where(eq(matches.id, id)).returning();
      return { row: next!, changed: true };
    });
    if (result.changed) await context.realtime.matchChanged(id);
    return scorerDetail(result.row);
  }

  /** The full match as `get` returns it, from rows already read. */
  function detailOf(
    row: typeof matches.$inferSelect,
    relay: Awaited<ReturnType<typeof relayProjection>>,
    sets: readonly (typeof matchSets.$inferSelect)[],
    admin = false,
  ) {
    const base = {
      ...matchSummary(row),
      relay,
      homeLineup: lineupOf(row.homeLineup),
      awayLineup: lineupOf(row.awayLineup),
      sets: sets.map((set) => ({ ...matchSetDto(set), startedAt: toIsoStringOrNull(set.startedAt), completedAt: toIsoStringOrNull(set.completedAt) })),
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
      row.courtId === null ? Promise.resolve([]) : context.db.select({ id: courts.id, name: courts.name, calledAt: courts.refereeCalledAt, reason: courts.refereeCallReason }).from(courts).where(eq(courts.id, row.courtId)).limit(1),
      row.homeTeamId === null ? Promise.resolve([]) : context.db.select({ id: teams.id, displayName: teams.displayName, clubName: teams.clubName }).from(teams).where(eq(teams.id, row.homeTeamId)).limit(1),
      row.awayTeamId === null ? Promise.resolve([]) : context.db.select({ id: teams.id, displayName: teams.displayName, clubName: teams.clubName }).from(teams).where(eq(teams.id, row.awayTeamId)).limit(1),
    ]);
    const tournament = tournamentRows[0];
    const category = categoryRows[0];
    if (tournament === undefined || category === undefined) fail('INTERNAL_ERROR', 'Data tampilan pertandingan tidak lengkap');
    const { lineupClubs, ...rubber } = await rubberContext(row);
    const namesFor = async (teamId: string | null, teamClub: string | null | undefined) => {
      if (!teamId) return { names: [] as string[], clubs: [] as string[] };
      const members = await context.db.select({ snapshot: teamMembers.snapshot, name: players.fullName, position: teamMembers.position })
        .from(teamMembers).innerJoin(players, eq(players.id, teamMembers.playerId))
        .where(eq(teamMembers.teamId, teamId)).orderBy(asc(teamMembers.position));
      const snapshots = members.map((member) => readSnapshot(member.snapshot));
      // The players' own clubs, one entry each in player order: only used when the team has no club.
      const clubs = [...new Set(snapshots.flatMap((snapshot) => (snapshot?.club?.name ? [snapshot.club.name] : [])))];
      return {
        names: members.map((member, index) => snapshots[index]?.displayName ?? snapshots[index]?.fullName ?? member.name),
        clubs: teamClub ? [teamClub] : clubs,
      };
    };
    const [home, away] = await Promise.all([namesFor(row.homeTeamId, homeRows[0]?.clubName), namesFor(row.awayTeamId, awayRows[0]?.clubName)]);
    const [homePlayers, awayPlayers] = rubber.lineup ? [rubber.lineup.home, rubber.lineup.away] : [home.names, away.names];
    // A side shows the community that registered it; a team without one, its players' own clubs.
    const sideClubs = (teamClub: string | null | undefined, players: string[]) => (teamClub ? [teamClub] : players);
    const clubs = lineupClubs
      ? { home: sideClubs(homeRows[0]?.clubName, lineupClubs.home), away: sideClubs(awayRows[0]?.clubName, lineupClubs.away) }
      : { home: home.clubs, away: away.clubs };
    const teamOf = (found: { id: string; displayName: string } | undefined) => (found === undefined ? null : { id: found.id, displayName: found.displayName });
    return {
      tournament,
      category,
      court: courtRows[0] === undefined ? null : { id: courtRows[0].id, name: courtRows[0].name, refereeCall: refereeCallOf(courtRows[0]) },
      homeTeam: teamOf(homeRows[0]),
      awayTeam: teamOf(awayRows[0]),
      ...rubber,
      players: { home: homePlayers, away: awayPlayers },
      clubs,
    };
  }

  /**
   * What a scorer needs about a TEAM NORMAL rubber that the rubber row alone cannot say:
   * how its tie stands, and who is on court (names from the squad's frozen roster
   * snapshot, since scorers cannot read rosters). Both null for any other match.
   */
  async function rubberContext(row: typeof matches.$inferSelect) {
    const empty = { tie: null, lineup: null, lineupClubs: null as { home: string[]; away: string[] } | null };
    if (row.kind !== 'RUBBER' || row.parentMatchId === null) return empty;
    const parent = (await context.db.select().from(matches).where(eq(matches.id, row.parentMatchId)).limit(1))[0];
    if (parent === undefined) return empty;
    const home = lineupOf(row.homeLineup);
    const away = lineupOf(row.awayLineup);
    let lineup: { home: string[]; away: string[] } | null = null;
    let lineupClubs: { home: string[]; away: string[] } | null = null;
    if (home !== null && away !== null && row.homeTeamId !== null && row.awayTeamId !== null) {
      const roster = await context.db.select({ playerId: teamRosterMembers.playerId, snapshot: teamRosterMembers.snapshot, fullName: players.fullName })
        .from(teamRosterMembers).innerJoin(players, eq(players.id, teamRosterMembers.playerId))
        .where(and(inArray(teamRosterMembers.teamId, [row.homeTeamId, row.awayTeamId]), inArray(teamRosterMembers.playerId, [...home, ...away])));
      const names = new Map(roster.map((entry) => {
        const snapshot = readSnapshot(entry.snapshot);
        return [entry.playerId, snapshot?.displayName ?? snapshot?.fullName ?? entry.fullName] as const;
      }));
      const clubOf = new Map(roster.map((entry) => [entry.playerId, readSnapshot(entry.snapshot)?.club?.name ?? null] as const));
      const named = (ids: string[]) => ids.map((id) => names.get(id) ?? 'Pemain');
      const clubsOf = (ids: string[]) => [...new Set(ids.flatMap((id) => { const club = clubOf.get(id); return club ? [club] : []; }))];
      lineup = { home: named(home), away: named(away) };
      lineupClubs = { home: clubsOf(home), away: clubsOf(away) };
    }
    return {
      tie: { id: parent.id, roundLabel: parent.roundLabel, status: parent.status, homeRubbersWon: parent.homeRubbersWon, awayRubbersWon: parent.awayRubbersWon },
      lineup,
      lineupClubs,
    };
  }

  async function scorerDetail(row: typeof matches.$inferSelect) {
    const fresh = (await context.db.select({ scorerDeviceId: matches.scorerDeviceId }).from(matches).where(eq(matches.id, row.id)))[0];
    return { ...await detail(row, false, true), incidents: await incidentsOf(row.id), context: await scorerContext(row), scorerDeviceId: fresh?.scorerDeviceId ?? row.scorerDeviceId };
  }

  /**
   * Any member of the community that owns the match's tournament may score it: the
   * court phones share one community account, and which match each phone scores is
   * settled by the device lock, not by per-match assignments. Returns whether the
   * caller is a community ADMIN/OWNER, for callers that gate admin-only DTO fields.
   */
  async function assertScorerAccess(principal: Principal, row: Pick<typeof matches.$inferSelect, 'tournamentId'>): Promise<boolean> {
    const communityId = await resolveCommunityId(context.db, 'tournament', row.tournamentId);
    const role = communityId === undefined ? undefined : await getMembershipRole(context.db, principal.id, communityId);
    if (role === undefined) fail('FORBIDDEN', 'Akun ini bukan anggota komunitas penyelenggara turnamen ini');
    return role === 'OWNER' || role === 'ADMIN';
  }

  async function clearRefereeCall(tournamentId: string, courtId: string) {
    const cleared = await context.db.update(courts).set({ refereeCalledAt: null, refereeCallReason: null, updatedAt: context.now().toISOString() })
      .where(and(eq(courts.id, courtId), isNotNull(courts.refereeCalledAt))).returning({ id: courts.id });
    if (cleared.length > 0) await context.realtime.tournamentChanged(tournamentId);
  }

  /**
   * One phone scores a live match. A device writing to a match that another device is
   * scoring is refused until it takes the match over explicitly.
   */
  function assertDeviceMayScore(row: typeof matches.$inferSelect, device: string | undefined) {
    if (device === undefined || row.status !== 'IN_PROGRESS') return;
    if (row.scorerDeviceId !== null && row.scorerDeviceId !== device) {
      fail('MATCH_LOCKED_BY_DEVICE', 'Pertandingan ini sedang dicatat dari HP lain. Pilih "Ambil alih" jika HP tersebut sudah tidak dipakai.');
    }
  }

  async function claimForDevice(transaction: Transaction, row: typeof matches.$inferSelect, device: string | undefined) {
    if (device === undefined || row.scorerDeviceId === device) return;
    await transaction.update(matches).set({ scorerDeviceId: device }).where(eq(matches.id, row.id));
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
    device?: string,
    guard?: (row: typeof matches.$inferSelect, sets: (typeof matchSets.$inferSelect)[]) => 'noop' | void,
    serviceState?: ServiceState | null,
    /** More to store with the command, in its transaction. */
    also?: (transaction: Transaction) => Promise<unknown>,
  ) {
    const current = await loadMatch(id);
    const isCommunityAdmin = await assertScorerAccess(principal, current);
    await assertNotRelay(current.id);
    if (current.kind === 'TIE' && !TIE_COMMANDS.has(matchCommand.type)) {
      fail('INVALID_MATCH_TRANSITION', 'Pertandingan beregu dimainkan per partai: catat skor di partainya. Di sini hanya walkover atau pembatalan.');
    }
    // Every other match touched in this transaction — the parent tie, cancelled rubbers.
    const related = new Set<string>();
    let noop = false;
    const updated = await context.db.transaction(async (transaction) => {
      const now = context.now().toISOString();
      // Tie before rubber, on every path, so concurrent writes can never deadlock.
      const parent = current.parentMatchId === null ? undefined : await lockMatchById(transaction, current.parentMatchId);
      const row = await lockMatchById(transaction, id);
      if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
      if (expectedRevision !== undefined && row.revision !== expectedRevision) fail('STALE_REVISION', 'Pertandingan sudah diubah dari tempat lain. Muat ulang lalu coba lagi.', { expectedRevision, actualRevision: row.revision, currentMatch: matchSummary(row) });
      assertDeviceMayScore(row, device);
      await claimForDevice(transaction, row, device);
      if (parent !== undefined && isTerminalStatus(parent.status) && matchCommand.type === 'reopenMatch') {
        fail('INVALID_MATCH_TRANSITION', 'Partai ini tidak bisa dibuka kembali karena pertandingan beregunya sudah selesai');
      }
      const setRows = await transaction.select().from(matchSets).where(eq(matchSets.matchId, id)).orderBy(asc(matchSets.setNumber));
      // A court phone replays its queue after a dropped connection; a step that already
      // landed is answered with the current state instead of an error.
      if (guard?.(row, setRows) === 'noop') {
        noop = true;
        return row;
      }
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
      if (serviceState !== undefined && setNumber !== undefined) {
        await transaction.update(matchSets).set({ serviceState }).where(and(eq(matchSets.matchId, id), eq(matchSets.setNumber, setNumber)));
      }
      await also?.(transaction);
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
    if (!noop) await context.realtime.matchChanged(id);
    for (const relatedId of related) await context.realtime.matchChanged(relatedId);
    return scorerView ? scorerDetail(updated) : detail(updated, isCommunityAdmin);
  }

  /** Whether a match carries anything a reset would erase: a result, a live state or games. */
  const PLAYED_STATUSES = ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;

  /**
   * Returns played imported matches of one category to not played (locked rows passed
   * in), so a test run on real data can be undone. The fixture — teams, time, order,
   * external reference, assigned scorer — stays as imported; its games, result, court
   * call and scoring phone are erased, and it takes the category's current rules again.
   * Imported categories hold singles matches only (no ties, rubbers or relays) and no
   * groups or bracket, so nothing else depends on a result.
   */
  /** The bracket match a fixture's winner plays next; none for the final or outside a bracket. */
  async function knockoutNext(transaction: Transaction, row: typeof matches.$inferSelect) {
    if (row.bracketId === null || row.bracketSlotId === null) return undefined;
    const [source] = await transaction.select().from(bracketSlots).where(eq(bracketSlots.id, row.bracketSlotId));
    if (source === undefined || source.feedsIntoSlotId === null) return undefined;
    const [target] = await transaction.select().from(bracketSlots).where(eq(bracketSlots.id, source.feedsIntoSlotId));
    if (target === undefined) return undefined;
    const peers = await transaction.select().from(bracketSlots).where(and(eq(bracketSlots.bracketId, row.bracketId), eq(bracketSlots.roundId, target.roundId)));
    const firstIndex = target.slotIndex % 2 === 0 ? target.slotIndex - 1 : target.slotIndex;
    const first = peers.find((slot) => slot.slotIndex === firstIndex);
    if (first === undefined) return undefined;
    const [next] = await transaction.select().from(matches).where(and(eq(matches.bracketId, row.bracketId), eq(matches.bracketSlotId, first.id))).for('update');
    return next;
  }

  /** Takes a finished fixture's winner back out of the next round, unless that round has been played. */
  async function withdrawFromNextRound(transaction: Transaction, row: typeof matches.$inferSelect, touched: Set<string>) {
    if (row.status !== 'COMPLETED' || row.bracketId === null) return;
    const next = await knockoutNext(transaction, row);
    if (next !== undefined) {
      const rubbers = await transaction.select({ status: matches.status }).from(matches).where(eq(matches.parentMatchId, next.id));
      if ([next, ...rubbers].some((match) => match.status === 'IN_PROGRESS' || match.status === 'COMPLETED')) {
        fail('DOWNSTREAM_MATCHES_PLAYED', 'Pertandingan gugur berikutnya sudah dimainkan. Kosongkan dulu hasilnya.');
      }
    }
    await clearKnockoutPropagation(transaction, row);
    if (next === undefined) return;
    // A call to court was for the pairing that is gone.
    await transaction.update(matches).set({ ...(next.calledAt === null ? {} : { calledAt: null, courtId: null }), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, next.id));
    touched.add(next.id);
  }

  /** One match back to not played. Returns the court it keeps. */
  async function resetRow(transaction: Transaction, row: typeof matches.$inferSelect, imported: boolean, actor: Principal, reason: string, requestId?: string) {
    const sets = await transaction.select().from(matchSets).where(eq(matchSets.matchId, row.id)).orderBy(asc(matchSets.setNumber));
    const relay = await readRelayState(transaction, row);
    await transaction.delete(matchSets).where(eq(matchSets.matchId, row.id));
    await transaction.delete(matchIncidents).where(eq(matchIncidents.matchId, row.id));
    await transaction.delete(matchRallyLogs).where(eq(matchRallyLogs.matchId, row.id));
    await transaction.delete(relaySegments).where(eq(relaySegments.matchId, row.id));
    // A court given by a call goes with it; one planned on the schedule stays.
    const courtId = imported || row.calledAt !== null ? null : row.courtId;
    await transaction.update(matches).set({
      status: 'SCHEDULED',
      resultType: null,
      winnerTeamId: null,
      walkoverAgainstTeamId: null,
      retiredTeamId: null,
      homeSetsWon: 0,
      awaySetsWon: 0,
      homeRubbersWon: 0,
      awayRubbersWon: 0,
      startedAt: null,
      completedAt: null,
      courtId,
      calledAt: null,
      scorerDeviceId: null,
      // Its shuttles go too: a replay counts from the first shuttle again, unvalidated.
      shuttlesUsed: 0,
      shuttlesVerifiedAt: null,
      shuttlesVerifiedBy: null,
      // A phone still holding this match sees a new revision and reloads it.
      revision: sql`${matches.revision} + 1`,
      updatedAt: context.now().toISOString(),
    }).where(eq(matches.id, row.id));
    await writeAudit(context, transaction, actor, {
      action: 'RESET_RESULT',
      entityType: 'MATCH',
      entityId: row.id,
      tournamentId: row.tournamentId,
      categoryId: row.categoryId,
      beforeState: { ...matchSummary(row), sets: sets.map(matchSetDto), ...(relay ? { relay } : {}) },
      reason,
      requestId,
    });
    return courtId;
  }

  /** A played result of a squad that has left the tournament stays: the match cannot be replayed. */
  async function assertTeamsStillIn(transaction: Transaction, row: typeof matches.$inferSelect) {
    const ids = [row.homeTeamId, row.awayTeamId].filter((id): id is string => id !== null);
    if (ids.length === 0) return;
    const left = await transaction.select({ id: teams.id }).from(teams).where(and(inArray(teams.id, ids), inArray(teams.status, ['WITHDRAWN', 'DISQUALIFIED'])));
    if (left.length > 0) fail('INVALID_MATCH_TRANSITION', 'Salah satu peserta sudah mundur atau didiskualifikasi, jadi hasil ini tidak bisa dikosongkan');
  }

  /** A whole fixture: a match, or a tie with every one of its partai. */
  async function resetFixture(transaction: Transaction, row: typeof matches.$inferSelect, imported: boolean, actor: Principal, reason: string, touched: Set<string>, requestId?: string) {
    await assertTeamsStillIn(transaction, row);
    await withdrawFromNextRound(transaction, row, touched);
    const courtId = await resetRow(transaction, row, imported, actor, reason, requestId);
    touched.add(row.id);
    if (row.kind !== 'TIE') return;
    const rubbers = await transaction.select().from(matches).where(eq(matches.parentMatchId, row.id)).orderBy(asc(matches.id)).for('update');
    for (const rubber of rubbers) {
      await resetRow(transaction, rubber, imported, actor, reason, requestId);
      await transaction.update(matches).set({ courtId }).where(eq(matches.id, rubber.id));
      touched.add(rubber.id);
    }
  }

  /** One partai of a tie: the tie's own result is worked out again from what is left. */
  async function resetRubber(transaction: Transaction, tie: typeof matches.$inferSelect, rubber: typeof matches.$inferSelect, actor: Principal, reason: string, touched: Set<string>, requestId?: string) {
    await assertTeamsStillIn(transaction, tie);
    const decided = isTerminalStatus(tie.status);
    if (decided && tie.resultType !== 'NORMAL') fail('INVALID_MATCH_TRANSITION', 'Pertandingan beregunya berakhir WO atau dibatalkan. Kosongkan hasil di pertandingan beregunya.');
    await withdrawFromNextRound(transaction, tie, touched);
    await resetRow(transaction, rubber, false, actor, reason, requestId);
    await transaction.update(matches).set({ courtId: tie.courtId }).where(eq(matches.id, rubber.id));
    if (decided) {
      // The partai nobody had to play once the tie was won are wanted again.
      const dead = await transaction.update(matches)
        .set({ status: 'SCHEDULED', completedAt: null, revision: sql`${matches.revision} + 1` })
        .where(and(eq(matches.parentMatchId, tie.id), eq(matches.status, 'CANCELLED'), isNull(matches.startedAt)))
        .returning({ id: matches.id });
      for (const row of dead) touched.add(row.id);
    }
    const played = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.parentMatchId, tie.id), inArray(matches.status, ['IN_PROGRESS', 'COMPLETED'])));
    await transaction.update(matches).set({
      status: 'SCHEDULED', resultType: null, winnerTeamId: null, completedAt: null,
      startedAt: played.length > 0 ? tie.startedAt : null,
      revision: sql`${matches.revision} + 1`,
    }).where(eq(matches.id, tie.id));
    const settled = await settleTie(transaction, tie.id, context.now().toISOString());
    if (settled.completed) await propagateKnockout(transaction, settled.before, settled.winnerTeamId);
    touched.add(rubber.id);
    touched.add(tie.id);
  }

  /** Group results decide who is in the bracket, so they cannot go from under a played knockout. */
  async function assertKnockoutUnplayed(transaction: Transaction, categoryId: string) {
    const played = await transaction.select({ id: matches.id }).from(matches)
      .where(and(eq(matches.categoryId, categoryId), isNotNull(matches.bracketId), inArray(matches.status, ['IN_PROGRESS', 'COMPLETED']))).limit(1);
    if (played.length > 0) fail('DOWNSTREAM_MATCHES_PLAYED', 'Babak gugur sudah dimainkan. Kosongkan dulu hasil babak gugur.');
  }

  async function finishReset(transaction: Transaction, category: ResettableCategory) {
    await clearSnapshots(transaction, category.id);
    if (category.scheduleSource !== 'IMPORT') return;
    const configuration = await loadEffectiveConfiguration(transaction, category.tournamentId, category.id);
    await refreshImportedRules(transaction, category.id, configuration, context.now().toISOString());
  }

  type ResettableCategory = { id: string; tournamentId: string; scheduleSource: string };

  async function loadCategory(categoryId: string) {
    const category = (await context.db.select({ id: tournamentCategories.id, scheduleSource: tournamentCategories.scheduleSource, tournamentId: tournamentCategories.tournamentId }).from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)).limit(1))[0];
    if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
    return category;
  }

  async function assertImportedCategory(categoryId: string) {
    const category = (await context.db.select({ id: tournamentCategories.id, name: tournamentCategories.name, scheduleSource: tournamentCategories.scheduleSource, tournamentId: tournamentCategories.tournamentId }).from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)).limit(1))[0];
    if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
    if (category.scheduleSource !== 'IMPORT') {
      fail('INVALID_STATE_TRANSITION', 'Mengosongkan hasil hanya untuk kategori yang jadwalnya diimpor dari Tournament Planner. Kategori dengan undian aplikasi memakai koreksi skor atau pembatalan.');
    }
    return category;
  }

  async function assertNotRelay(id: string) {
    const rows = await context.db.select().from(relayStates).where(eq(relayStates.matchId, id));
    if (rows.length) fail('INVALID_MATCH_TRANSITION', 'Gunakan kontrol estafet, bukan pencatatan gim');
  }

  return {
    async relayCommand(id: string, input: RelayCommandRequest, principal: Principal, admin = false, requestId?: string, device?: string) {
      const current = await loadMatch(id);
      await assertScorerAccess(principal, current);
      if (!admin && input.command.type === 'CANCEL') fail('FORBIDDEN', 'Pembatalan hanya untuk admin');
      let downstreamId: string | undefined;
      const updated = await context.db.transaction(async (transaction) => {
        const row = await lockMatchById(transaction, id);
        if (!row) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (row.revision !== input.expectedRevision) fail('STALE_REVISION', 'Skor berubah. Muat ulang lalu coba lagi.', { expectedRevision: input.expectedRevision, actualRevision: row.revision });
        assertDeviceMayScore(row, device);
        await claimForDevice(transaction, row, device);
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
        const lineupPlayers = input.command.type === 'START_SEGMENT'
          ? await lineupPlayersOf(transaction, row.tournamentId, [...input.command.homeLineup, ...input.command.awayLineup])
          : undefined;
        const next = unwrapDomain(transitionRelay(state, input.command, { home: await rosterOf(transaction, row.homeTeamId), away: await rosterOf(transaction, row.awayTeamId) }, lineupPlayers));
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
        ...(query.date === undefined ? [] : [sql`(${matches.scheduledAt}::date = ${query.date} or (${matches.scheduledAt} is null and ${matches.scheduledDay} = ${query.date}))`]),
        // Fixtures only (singles matches and ties) unless one tie's rubbers are asked for.
        query.parentMatchId === undefined ? ne(matches.kind, 'RUBBER') : eq(matches.parentMatchId, query.parentMatchId),
      ];
      const rows = await context.db.select().from(matches).where(and(...filters)).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber), asc(matches.rubberNumber));
      const summaries = await Promise.all(rows.map((row) => matchSummaryWithRelay(context.db, row)));
      // Point scores for every listed match in one read, so list cards can show live and final scores.
      const ids = summaries.map((summary) => summary.id);
      const setRows = ids.length === 0 ? [] : await context.db.select().from(matchSets).where(inArray(matchSets.matchId, ids)).orderBy(asc(matchSets.setNumber));
      const setsByMatch = new Map<string, ReturnType<typeof matchSetDto>[]>();
      for (const set of setRows) {
        const list = setsByMatch.get(set.matchId) ?? [];
        list.push(matchSetDto(set));
        setsByMatch.set(set.matchId, list);
      }
      return summaries.map((summary) => ({ ...summary, sets: setsByMatch.get(summary.id) ?? [] }));
    },

    /**
     * Every match of a tournament being played now, each exactly as `get` returns it, for
     * the viewers' live poll. A fixed handful of reads in one consistent snapshot, however
     * many courts are playing (reading them one by one cost several round trips per match,
     * each holding one of a shared host's few concurrent-request slots). Rubbers are left
     * out, as in `list`: their tie is the fixture.
     */
    async liveDetails(tournamentId: string) {
      return context.db.transaction(async (transaction) => {
        const rows = await transaction
          .select()
          .from(matches)
          .where(and(eq(matches.tournamentId, tournamentId), eq(matches.status, 'IN_PROGRESS'), ne(matches.kind, 'RUBBER')))
          .orderBy(asc(matches.scheduledAt), asc(matches.matchNumber), asc(matches.rubberNumber))
          .for('share');
        if (rows.length === 0) return [];
        const ids = rows.map((row) => row.id);
        const setRows = await transaction.select().from(matchSets).where(inArray(matchSets.matchId, ids)).orderBy(asc(matchSets.matchId), asc(matchSets.setNumber));
        // Only relay fixtures have a relay state; everything else skips the per-match read.
        const relayIds = new Set((await transaction.select({ matchId: relayStates.matchId }).from(relayStates).where(inArray(relayStates.matchId, ids))).map((entry) => entry.matchId));
        const setsByMatch = new Map<string, (typeof matchSets.$inferSelect)[]>();
        for (const set of setRows) setsByMatch.set(set.matchId, [...(setsByMatch.get(set.matchId) ?? []), set]);
        const details = [];
        for (const row of rows) {
          const relay = relayIds.has(row.id) ? await relayProjection(transaction, row) : null;
          details.push(detailOf(row, relay, setsByMatch.get(row.id) ?? []));
        }
        return details;
      });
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

    /** Tournaments the caller can score (its communities', not finished), with their courts. */
    async scorerCourts(principal: Principal) {
      const rows = await context.db
        .select({ tournamentId: tournaments.id, tournamentName: tournaments.name, slug: tournaments.slug, timezone: tournaments.timezone, courtId: courts.id, courtName: courts.name, courtStatus: courts.status })
        .from(tournaments)
        .innerJoin(communityMemberships, and(eq(communityMemberships.communityId, tournaments.communityId), eq(communityMemberships.userId, principal.id)))
        .innerJoin(courts, and(eq(courts.tournamentId, tournaments.id), isNull(courts.deletedAt)))
        .where(notInArray(tournaments.status, ['COMPLETED', 'CANCELLED']))
        .orderBy(asc(tournaments.startDate), asc(tournaments.name), asc(courts.displayOrder), asc(courts.name));
      const byTournament = new Map<string, { id: string; name: string; slug: string; timezone: string; courts: { id: string; name: string; status: typeof rows[number]['courtStatus'] }[] }>();
      for (const row of rows) {
        const entry = byTournament.get(row.tournamentId) ?? { id: row.tournamentId, name: row.tournamentName, slug: row.slug, timezone: row.timezone, courts: [] };
        entry.courts.push({ id: row.courtId, name: row.courtName, status: row.courtStatus });
        byTournament.set(row.tournamentId, entry);
      }
      return [...byTournament.values()];
    },

    /**
     * A court's queue: its live match first, then what is still to be played there in
     * schedule order. Ties are listed through their rubbers, which are what is scored.
     */
    async courtQueue(principal: Principal, tournamentId: string, courtId: string) {
      await assertScorerAccess(principal, { tournamentId });
      const rows = await context.db.select().from(matches).where(and(
        eq(matches.tournamentId, tournamentId),
        eq(matches.courtId, courtId),
        ne(matches.kind, 'TIE'),
        inArray(matches.status, ['SCHEDULED', 'READY', 'IN_PROGRESS']),
        // What the match desk called here comes straight after the live match.
      )).orderBy(
        sql`case when ${matches.status} = 'IN_PROGRESS' then 0 when ${matches.calledAt} is not null then 1 else 2 end`,
        sql`${matches.calledAt} asc nulls last`,
        sql`${matches.scheduledAt} asc nulls last`,
        sql`${matches.scheduledDay} asc nulls last`,
        sql`${matches.turn} asc nulls last`,
        sql`${matches.playOrder} asc nulls last`,
        asc(matches.matchNumber),
        asc(matches.rubberNumber),
      );
      return Promise.all(rows.map(async (row) => ({ ...await matchSummaryWithRelay(context.db, row), context: await scorerContext(row), scorerDeviceId: row.scorerDeviceId })));
    },

    /**
     * The match desk (meja pertandingan): per court, the match being played and the one
     * called next; then every match still waiting for a court, in order of play, with
     * the reason it cannot be called yet. Built from a handful of queries — the desk
     * reloads whenever a match anywhere in the tournament changes.
     */
    async callDesk(tournamentId: string) {
      const tournament = (await context.db.select({ id: tournaments.id, name: tournaments.name, slug: tournaments.slug }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
      if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
      const [courtRows, categoryRows, rows] = await Promise.all([
        context.db.select({ id: courts.id, name: courts.name, status: courts.status, calledAt: courts.refereeCalledAt, reason: courts.refereeCallReason }).from(courts).where(and(eq(courts.tournamentId, tournamentId), isNull(courts.deletedAt))).orderBy(asc(courts.displayOrder), asc(courts.name)),
        context.db.select({ id: tournamentCategories.id, name: tournamentCategories.name, code: tournamentCategories.code }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId)),
        context.db.select().from(matches).where(and(eq(matches.tournamentId, tournamentId), inArray(matches.status, ['SCHEDULED', 'READY', 'IN_PROGRESS'])))
          .orderBy(sql`${matches.scheduledAt} asc nulls last`, sql`${matches.scheduledDay} asc nulls last`, sql`${matches.turn} asc nulls last`, sql`${matches.playOrder} asc nulls last`, asc(matches.matchNumber), asc(matches.rubberNumber)),
      ]);
      const teamIds = [...new Set(rows.flatMap((row) => [row.homeTeamId, row.awayTeamId]).filter((id): id is string => id !== null))];
      const teamRows = teamIds.length === 0 ? [] : await context.db.select({ id: teams.id, displayName: teams.displayName }).from(teams).where(inArray(teams.id, teamIds));
      const people = await playersOfTeams(context.db, teamIds);
      const teamName = new Map(teamRows.map((team) => [team.id, team.displayName]));
      const categoryOf = new Map(categoryRows.map((category) => [category.id, category]));
      const courtOf = new Map(courtRows.map((court) => [court.id, court]));

      const playing = rows.filter((row) => row.status === 'IN_PROGRESS' && row.courtId !== null && row.kind !== 'TIE');
      const waiting = rows.filter((row) => row.status !== 'IN_PROGRESS' && row.courtId !== null && row.calledAt !== null && row.kind !== 'RUBBER');
      // On a court's list but not called yet (a draft), in order of play like the phone shows them.
      const lined = rows.filter((row) => row.status !== 'IN_PROGRESS' && row.courtId !== null && row.calledAt === null && row.kind !== 'RUBBER');
      const queue = rows.filter((row) => row.status !== 'IN_PROGRESS' && row.courtId === null && row.kind !== 'RUBBER');
      // The games of what is on court, for its score.
      const setRows = playing.length === 0 ? [] : await context.db.select().from(matchSets).where(inArray(matchSets.matchId, playing.map((row) => row.id))).orderBy(asc(matchSets.setNumber));

      // A relay has no games: its points are read from its own state.
      const relays = new Map(await Promise.all(playing.map(async (row) => [row.id, (await matchSummaryWithRelay(context.db, row)).relay] as const)));

      const view = (row: typeof matches.$inferSelect) => ({
        ...matchSummary(row),
        relay: relays.get(row.id) ?? null,
        sets: setRows.filter((set) => set.matchId === row.id).map(matchSetDto),
        scorerDeviceId: row.scorerDeviceId,
        context: {
          tournament,
          category: categoryOf.get(row.categoryId) ?? { id: row.categoryId, name: 'Kategori', code: '-' },
          court: row.courtId === null ? null : { id: row.courtId, name: courtOf.get(row.courtId)?.name ?? 'Lapangan' },
          homeTeam: row.homeTeamId === null ? null : { id: row.homeTeamId, displayName: teamName.get(row.homeTeamId) ?? 'Tim' },
          awayTeam: row.awayTeamId === null ? null : { id: row.awayTeamId, displayName: teamName.get(row.awayTeamId) ?? 'Tim' },
          tie: null,
          lineup: null,
        },
      });

      // Who is already taken: on court, or called to one.
      const taken = new Map<string, string>();
      for (const row of [...playing, ...waiting]) {
        const where = `${row.status === 'IN_PROGRESS' ? 'sedang bermain di' : 'sudah dipanggil ke'} ${courtOf.get(row.courtId!)?.name ?? 'lapangan lain'}`;
        for (const person of [row.homeTeamId, row.awayTeamId].flatMap((teamId) => (teamId === null ? [] : people.get(teamId) ?? []))) taken.set(person, where);
      }
      const busyReason = (row: typeof matches.$inferSelect) => {
        if (row.homeTeamId === null || row.awayTeamId === null) return 'Tim belum ditentukan';
        for (const teamId of [row.homeTeamId, row.awayTeamId]) {
          for (const person of people.get(teamId) ?? []) {
            const where = taken.get(person);
            if (where !== undefined) return `${teamName.get(teamId) ?? 'Salah satu tim'} ${where}`;
          }
        }
        return null;
      };

      return {
        courts: courtRows.map((court) => {
          const live = playing.find((row) => row.courtId === court.id);
          const next = waiting.filter((row) => row.courtId === court.id).sort((a, b) => (a.calledAt ?? '').localeCompare(b.calledAt ?? ''))[0];
          const queued = lined.filter((row) => row.courtId === court.id).map((row) => ({ ...view(row), busy: busyReason(row) }));
          return { id: court.id, name: court.name, status: court.status, refereeCall: refereeCallOf(court), playing: live ? view(live) : null, waiting: next ? view(next) : null, queued };
        }),
        queue: queue.map((row) => ({ ...view(row), busy: busyReason(row) })),
      };
    },

    /** Calls a match to a court from the match desk; the court's phone shows it at once. */
    async call(id: string, courtId: string) {
      const row = await loadMatch(id);
      if (row.kind === 'RUBBER') fail('INVALID_MATCH_TRANSITION', 'Panggil pertandingan beregunya, bukan partainya');
      const rubberIds = await context.db.transaction(async (transaction) => {
        // Two desks calling to one court at once: one of them waits, then sees the call.
        await lockAdvisoryKey(transaction, `court-call:${courtId}`);
        const current = await lockMatchById(transaction, id);
        if (current === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (current.status !== 'SCHEDULED' && current.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini sudah dimulai atau selesai');
        if (current.homeTeamId === null || current.awayTeamId === null) fail('INVALID_MATCH_TRANSITION', 'Kedua tim pertandingan ini belum ditentukan');
        const court = (await transaction.select({ id: courts.id, name: courts.name }).from(courts).where(and(eq(courts.id, courtId), eq(courts.tournamentId, current.tournamentId), isNull(courts.deletedAt))).limit(1))[0];
        if (court === undefined) fail('NOT_FOUND', 'Lapangan tidak ditemukan di turnamen ini');
        await assertCourtUsable(transaction, courtId);
        const called = (await transaction.select({ matchNumber: matches.matchNumber }).from(matches).where(and(
          eq(matches.courtId, courtId), isNotNull(matches.calledAt), inArray(matches.status, ['SCHEDULED', 'READY']), ne(matches.id, id), ne(matches.kind, 'RUBBER'),
        )).limit(1))[0];
        if (called !== undefined) fail('COURT_OCCUPIED', `${court.name} sudah punya partai yang dipanggil (#${called.matchNumber}). Mulai atau batalkan panggilan itu dulu.`);

        // No player on two courts: not while playing, nor while called elsewhere.
        const ownTeams = [current.homeTeamId, current.awayTeamId];
        const others = await transaction.select({ id: matches.id, status: matches.status, homeTeamId: matches.homeTeamId, awayTeamId: matches.awayTeamId, court: courts.name }).from(matches)
          .innerJoin(courts, eq(courts.id, matches.courtId))
          .where(and(
            eq(matches.tournamentId, current.tournamentId),
            ne(matches.id, id),
            or(eq(matches.status, 'IN_PROGRESS'), and(isNotNull(matches.calledAt), inArray(matches.status, ['SCHEDULED', 'READY']))),
          ));
        const otherTeams = [...new Set(others.flatMap((other) => [other.homeTeamId, other.awayTeamId]).filter((teamId): teamId is string => teamId !== null))];
        const people = await playersOfTeams(transaction, [...ownTeams, ...otherTeams]);
        const mine = new Set(ownTeams.flatMap((teamId) => people.get(teamId) ?? []));
        for (const other of others) {
          if (other.id === current.parentMatchId) continue;
          const clash = [other.homeTeamId, other.awayTeamId].some((teamId) => teamId !== null && (people.get(teamId) ?? []).some((person) => mine.has(person)));
          if (clash) fail('TEAM_ALREADY_PLAYING', `Ada pemain partai ini yang ${other.status === 'IN_PROGRESS' ? 'sedang bermain di' : 'sudah dipanggil ke'} ${other.court}.`);
        }

        const now = context.now().toISOString();
        await transaction.update(matches).set({ courtId, calledAt: now, revision: sql`${matches.revision} + 1`, updatedAt: now }).where(eq(matches.id, id));
        return current.kind === 'TIE' ? cascadeToRubbers(transaction, id, { courtId }) : [];
      });
      await Promise.all([id, ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      return matchSummary(await loadMatch(id));
    },

    /**
     * Lines a match up for a court without calling it (a draft): the court's phone shows it
     * as coming next, and the desk calls it once the court has room. Nobody is reserved by
     * it, so a player still on another court can be lined up for later.
     */
    async queue(id: string, courtId: string) {
      const row = await loadMatch(id);
      if (row.kind === 'RUBBER') fail('INVALID_MATCH_TRANSITION', 'Antrekan pertandingan beregunya, bukan partainya');
      const rubberIds = await context.db.transaction(async (transaction) => {
        const current = await lockMatchById(transaction, id);
        if (current === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (current.status !== 'SCHEDULED' && current.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini sudah dimulai atau selesai');
        if (current.calledAt !== null) fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini sudah dipanggil. Batalkan panggilannya dulu.');
        if (current.homeTeamId === null || current.awayTeamId === null) fail('INVALID_MATCH_TRANSITION', 'Kedua tim pertandingan ini belum ditentukan');
        const court = (await transaction.select({ id: courts.id }).from(courts).where(and(eq(courts.id, courtId), eq(courts.tournamentId, current.tournamentId), isNull(courts.deletedAt))).limit(1))[0];
        if (court === undefined) fail('NOT_FOUND', 'Lapangan tidak ditemukan di turnamen ini');
        await assertCourtUsable(transaction, courtId);
        const now = context.now().toISOString();
        await transaction.update(matches).set({ courtId, revision: sql`${matches.revision} + 1`, updatedAt: now }).where(eq(matches.id, id));
        return current.kind === 'TIE' ? cascadeToRubbers(transaction, id, { courtId }) : [];
      });
      await Promise.all([id, ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      return matchSummary(await loadMatch(id));
    },

    /** Takes a lined-up (not called) match off its court, back to the desk's list. */
    async unqueue(id: string) {
      const row = await loadMatch(id);
      const rubberIds = await context.db.transaction(async (transaction) => {
        const current = await lockMatchById(transaction, id);
        if (current === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (current.status !== 'SCHEDULED' && current.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Pertandingan yang sudah dimulai tidak bisa dikeluarkan dari antrean');
        if (current.calledAt !== null) fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini sudah dipanggil. Pakai "Batal panggil".');
        if (current.courtId === null) fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini tidak ada di antrean lapangan');
        const now = context.now().toISOString();
        await transaction.update(matches).set({ courtId: null, revision: sql`${matches.revision} + 1`, updatedAt: now }).where(eq(matches.id, id));
        return row.kind === 'TIE' ? cascadeToRubbers(transaction, id, { courtId: null }) : [];
      });
      await Promise.all([id, ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      return matchSummary(await loadMatch(id));
    },

    /** Takes back a call that has not been started, returning the match to the desk's list. */
    async uncall(id: string) {
      const row = await loadMatch(id);
      const rubberIds = await context.db.transaction(async (transaction) => {
        const current = await lockMatchById(transaction, id);
        if (current === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (current.status !== 'SCHEDULED' && current.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Pertandingan yang sudah dimulai tidak bisa dibatalkan panggilannya');
        if (current.calledAt === null) fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini tidak sedang dipanggil');
        const now = context.now().toISOString();
        await transaction.update(matches).set({ courtId: null, calledAt: null, revision: sql`${matches.revision} + 1`, updatedAt: now }).where(eq(matches.id, id));
        return row.kind === 'TIE' ? cascadeToRubbers(transaction, id, { courtId: null }) : [];
      });
      await Promise.all([id, ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      return matchSummary(await loadMatch(id));
    },

    /**
     * "Panggil referee": the court's referee asks for the tournament referee (a protest,
     * shuttles run out, an injury). Kept on the court until the desk marks it handled, so a
     * desk that reloads still sees it; calling again updates the reason and the time.
     */
    async callReferee(id: string, reason: RefereeCallReason, principal: Principal): Promise<RefereeCallState> {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      if (row.courtId === null) fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini belum punya lapangan');
      const calledAt = context.now().toISOString();
      await context.db.update(courts).set({ refereeCalledAt: calledAt, refereeCallReason: reason, updatedAt: calledAt }).where(eq(courts.id, row.courtId));
      await context.realtime.tournamentChanged(row.tournamentId);
      return { refereeCall: { reason, calledAt } };
    },

    /** The court phone's view of its own call: still open, or handled by the desk. */
    async refereeCallOf(id: string, principal: Principal): Promise<RefereeCallState> {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      if (row.courtId === null) return { refereeCall: null };
      const court = (await context.db.select({ calledAt: courts.refereeCalledAt, reason: courts.refereeCallReason }).from(courts).where(eq(courts.id, row.courtId)).limit(1))[0];
      return { refereeCall: refereeCallOf(court) };
    },

    /** The court's referee takes the call back (pressed by mistake, or sorted out on court). */
    async cancelRefereeCall(id: string, principal: Principal): Promise<RefereeCallState> {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      if (row.courtId !== null) await clearRefereeCall(row.tournamentId, row.courtId);
      return { refereeCall: null };
    },

    /** The desk: the tournament referee has gone to the court. */
    async resolveRefereeCall(courtId: string): Promise<RefereeCallState> {
      const court = (await context.db.select({ tournamentId: courts.tournamentId }).from(courts).where(and(eq(courts.id, courtId), isNull(courts.deletedAt))).limit(1))[0];
      if (court === undefined) fail('NOT_FOUND', 'Lapangan tidak ditemukan');
      await clearRefereeCall(court.tournamentId, courtId);
      return { refereeCall: null };
    },

    /** Moves a match to this device, e.g. when the phone that started it died. */
    async claim(id: string, principal: Principal, device: string) {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      const [updated] = await context.db.update(matches).set({ scorerDeviceId: device }).where(eq(matches.id, id)).returning();
      await context.realtime.matchChanged(id);
      return scorerDetail(updated ?? row);
    },

    /**
     * Keeps a finished game's rallies for the printed scoresheet. Deliberately apart from
     * scoring: no match lock, no new revision, no realtime event, and accepted after the
     * match has ended.
     */
    async saveRallies(id: string, setNumber: number, rallies: readonly Rally[], principal: Principal) {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      const values = { rallies, updatedAt: context.now().toISOString() };
      await context.db.insert(matchRallyLogs).values({ matchId: id, setNumber, ...values })
        .onConflictDoUpdate({ target: [matchRallyLogs.matchId, matchRallyLogs.setNumber], set: values });
      return { saved: true };
    },

    /** What the printed scoresheet shows. A game whose rallies do not add up is left out. */
    async scoresheet(id: string) {
      const row = await loadMatch(id);
      await assertNotRelay(id);
      if (row.kind === 'TIE') fail('INVALID_MATCH_TRANSITION', 'Scoresheet dicetak per partai, bukan per pertemuan beregu.');
      const [match, scorer, logs, tournament] = await Promise.all([
        detail(row, true),
        scorerContext(row),
        context.db.select().from(matchRallyLogs).where(eq(matchRallyLogs.matchId, id)).orderBy(asc(matchRallyLogs.setNumber)),
        context.db.select({ timezone: tournaments.timezone }).from(tournaments).where(eq(tournaments.id, row.tournamentId)).limit(1),
      ]);
      const games = logs.flatMap((log) => {
        const rallies = z.array(rallySchema).safeParse(log.rallies);
        const set = match.sets.find((candidate) => candidate.setNumber === log.setNumber);
        if (!rallies.success || set === undefined) return [];
        const home = rallies.data.filter((rally) => rally.side === 'HOME').length;
        return home === set.homeScore && rallies.data.length - home === set.awayScore ? [{ setNumber: log.setNumber, rallies: rallies.data }] : [];
      });
      return { match, context: scorer, timezone: tournament[0]!.timezone, shuttlesUsed: row.shuttlesUsed, games };
    },

    async getForScorer(id: string, principal: Principal) {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row);
      return scorerDetail(row);
    },

    start(id: string, expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'startMatch' }, expectedRevision, principal, undefined, undefined, true, device);
    },
    startSet(id: string, expectedRevision: number | undefined, principal: Principal, device?: string, intendedSetNumber?: number) {
      // A replayed start of a set that already exists has nothing left to do.
      const guard = intendedSetNumber === undefined ? undefined : (_row: unknown, sets: { setNumber: number }[]) => (sets.some((set) => set.setNumber === intendedSetNumber) ? 'noop' as const : undefined);
      return command(id, { type: 'startSet' }, expectedRevision, principal, undefined, undefined, true, device, guard);
    },
    /**
     * The court phone's live score for the set in play. The same score twice is one
     * change, and it lands only while the server still holds the score this phone last
     * synced: anything else means an organiser corrected it, and the server wins.
     */
    syncScore(id: string, setNumber: number, input: { homeScore: number; awayScore: number; previousHomeScore: number; previousAwayScore: number; serviceState?: ServiceState | null }, principal: Principal, device?: string) {
      return command(id, { type: 'updateSetScore', setNumber, homeScore: input.homeScore, awayScore: input.awayScore }, undefined, principal, setNumber, undefined, true, device, (row, sets) => {
        const set = sets.find((candidate) => candidate.setNumber === setNumber);
        if (set === undefined) return undefined;
        if (set.homeScore === input.homeScore && set.awayScore === input.awayScore) return 'noop';
        if (set.status === 'IN_PROGRESS' && (set.homeScore !== input.previousHomeScore || set.awayScore !== input.previousAwayScore)) {
          fail('SCORE_CONFLICT', `Skor gim ${setNumber} di server sudah diubah (${set.homeScore}-${set.awayScore}), kemungkinan dikoreksi panitia. Skor di HP disesuaikan dengan server.`, { setNumber, server: { homeScore: set.homeScore, awayScore: set.awayScore }, revision: row.revision });
        }
        return undefined;
      }, input.serviceState);
    },
    async setService(id: string, setNumber: number, state: ServiceState, previous: { home: number; away: number }, principal: Principal, device?: string) {
      const current = await loadMatch(id);
      await assertScorerAccess(principal, current);
      const updated = await context.db.transaction(async (transaction) => {
        const row = await lockMatchById(transaction, id);
        if (!row || row.status !== 'IN_PROGRESS' || row.kind === 'TIE') fail('INVALID_MATCH_TRANSITION', 'Servis hanya bisa diatur saat pertandingan berlangsung');
        assertDeviceMayScore(row, device);
        const set = (await transaction.select().from(matchSets).where(and(eq(matchSets.matchId, id), eq(matchSets.setNumber, setNumber))).for('update'))[0];
        if (!set || set.status !== 'IN_PROGRESS') fail('INVALID_SCORE', 'Gim ini tidak sedang berjalan');
        const servingTeamId = state.side === 'HOME' ? row.homeTeamId : row.awayTeamId;
        const lineup = row.kind === 'RUBBER' ? lineupOf(state.side === 'HOME' ? row.homeLineup : row.awayLineup) : null;
        const memberCount = lineup?.length ?? (servingTeamId ? (await transaction.select({ id: teamMembers.id }).from(teamMembers).where(eq(teamMembers.teamId, servingTeamId))).length : 0);
        if (state.playerIndex >= Math.max(1, memberCount)) fail('VALIDATION_FAILED', 'Pemain servis tidak ada dalam pasangan ini');
        const existing = serviceStateSchema.safeParse(set.serviceState);
        if (existing.success && existing.data.side === state.side && existing.data.playerIndex === state.playerIndex && existing.data.homeRight === state.homeRight && existing.data.awayRight === state.awayRight) return row;
        if (set.homeScore !== previous.home || set.awayScore !== previous.away) fail('SCORE_CONFLICT', 'Skor berubah sebelum servis disimpan. Muat ulang dan periksa server.', { setNumber });
        await claimForDevice(transaction, row, device);
        await transaction.update(matchSets).set({ serviceState: state }).where(eq(matchSets.id, set.id));
        const [next] = await transaction.update(matches).set({ revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() }).where(eq(matches.id, id)).returning();
        return next!;
      });
      await context.realtime.matchChanged(id);
      return scorerDetail(updated);
    },
    updateScore(id: string, setNumber: number, homeScore: number, awayScore: number, expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'updateSetScore', setNumber, homeScore, awayScore }, expectedRevision, principal, setNumber, undefined, true, device);
    },
    point(id: string, setNumber: number, side: 'HOME' | 'AWAY', expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'recordPoint', side }, expectedRevision, principal, setNumber, undefined, true, device);
    },
    undo(id: string, setNumber: number, expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'undoLastPoint' }, expectedRevision, principal, setNumber, undefined, true, device);
    },
    completeSet(id: string, setNumber: number, expectedRevision: number | undefined, principal: Principal, device?: string) {
      // A replayed completion of a set that already finished has nothing left to do.
      return command(id, { type: 'completeSet' }, expectedRevision, principal, setNumber, undefined, true, device, (_row, sets) => (sets.some((set) => set.setNumber === setNumber && set.status === 'COMPLETED') ? 'noop' : undefined));
    },
    complete(id: string, expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'completeMatch' }, expectedRevision, principal, undefined, undefined, true, device, (row) => (row.status === 'COMPLETED' ? 'noop' : undefined));
    },
    walkover(id: string, teamId: string, expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'reportWalkover', walkoverAgainstTeamId: teamId }, expectedRevision, principal, undefined, undefined, true, device);
    },
    /**
     * A walkover recorded at the match desk, for a side that never came to court: the
     * referee does not go on court then, so the desk settles it. Only before play starts;
     * a match under way is the court phone's to end.
     */
    async walkoverAtDesk(id: string, teamId: string, expectedRevision: number | undefined, principal: Principal, requestId?: string) {
      const row = await loadMatch(id);
      if (row.kind === 'RUBBER') fail('INVALID_MATCH_TRANSITION', 'Catat walkover di pertandingan beregunya, bukan partainya');
      if (row.status !== 'SCHEDULED' && row.status !== 'READY') fail('INVALID_MATCH_TRANSITION', 'Pertandingan ini sudah dimulai atau selesai. Walkover saat bermain dicatat dari HP wasit.');
      // A relay has no games: its walkover is one of its own commands.
      const [relay] = await context.db.select({ matchId: relayStates.matchId }).from(relayStates).where(eq(relayStates.matchId, id));
      if (relay) {
        if (teamId !== row.homeTeamId && teamId !== row.awayTeamId) fail('VALIDATION_FAILED', 'Tim ini tidak bermain di pertandingan ini');
        return this.relayCommand(id, { command: { type: 'WALKOVER', side: teamId === row.homeTeamId ? 'HOME' : 'AWAY' }, expectedRevision: expectedRevision ?? row.revision, reason: 'Walkover dari meja panggil' }, principal, true, requestId);
      }
      return command(id, { type: 'reportWalkover', walkoverAgainstTeamId: teamId }, expectedRevision, principal, undefined, { action: 'WALKOVER', reason: 'Walkover dari meja panggil', requestId });
    },
    retire(id: string, teamId: string, expectedRevision: number | undefined, principal: Principal, device?: string) {
      return command(id, { type: 'reportRetirement', retiredTeamId: teamId }, expectedRevision, principal, undefined, undefined, true, device);
    },
    /** A card, an injury, or play stopped and resumed. A resend changes nothing. */
    recordIncident(id: string, input: RecordIncidentRequest, principal: Principal, device?: string) {
      return changeIncidents(id, principal, device, async (transaction, row) => {
        const known = await transaction.select({ matchId: matchIncidents.matchId }).from(matchIncidents).where(eq(matchIncidents.id, input.id));
        if (known[0] !== undefined) {
          if (known[0].matchId !== id) fail('VALIDATION_FAILED', 'ID catatan sudah dipakai pertandingan lain');
          return false;
        }
        if (row.status !== 'IN_PROGRESS') fail('INVALID_MATCH_TRANSITION', 'Kartu dan kejadian hanya bisa dicatat saat pertandingan berlangsung');
        return insertIncident(transaction, id, input, principal);
      });
    },
    /** Takes back one noted by mistake. The score stays: a red card's point comes off like any other. */
    removeIncident(id: string, incidentId: string, principal: Principal, device?: string, requestId?: string) {
      return changeIncidents(id, principal, device, async (transaction, row) => {
        const [removed] = await transaction.select().from(matchIncidents).where(and(eq(matchIncidents.id, incidentId), eq(matchIncidents.matchId, id)));
        if (removed === undefined) return false;
        if (row.status !== 'IN_PROGRESS') fail('INVALID_MATCH_TRANSITION', 'Catatan hanya bisa dihapus saat pertandingan berlangsung');
        await transaction.delete(matchIncidents).where(eq(matchIncidents.id, incidentId));
        await writeAudit(context, transaction, principal, { action: 'REMOVE_INCIDENT', entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId, beforeState: removed, reason: 'Dihapus wasit dari HP lapangan', requestId });
        return true;
      });
    },
    /** A black card: noted, and the match ends for the other side. */
    async disqualify(id: string, input: DisqualifyRequest, principal: Principal, device?: string, requestId?: string) {
      const row = await loadMatch(id);
      const teamId = input.incident.side === 'HOME' ? row.homeTeamId : row.awayTeamId;
      if (row.status !== 'IN_PROGRESS' || teamId === null) fail('INVALID_MATCH_TRANSITION', 'Diskualifikasi hanya bisa dicatat saat pertandingan berlangsung');
      return command(
        id,
        { type: 'reportDisqualification', disqualifiedTeamId: teamId },
        input.expectedRevision,
        principal,
        undefined,
        { action: 'DISQUALIFY', reason: `Kartu hitam: ${input.incident.playerName}`, requestId },
        true,
        device,
        undefined,
        undefined,
        (transaction) => insertIncident(transaction, id, { ...input.incident, kind: 'DISQUALIFICATION' }, principal),
      );
    },

    async schedule(id: string, input: ScheduleMatchRequest) {
      const before = await loadMatch(id);
      if (before.kind === 'RUBBER') fail('INVALID_MATCH_TRANSITION', 'Partai mengikuti jadwal dan lapangan pertandingan beregunya; atur jadwal di pertandingan beregu');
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
      const { rows, rubberIds } = await context.db.transaction(async (transaction) => {
        const updatedRows = await transaction.update(matches).set({ ...input, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, id)).returning();
        // A tie's rubbers are played on its court; their time is the tie's.
        const timing = {
          ...(input.courtId === undefined ? {} : { courtId: input.courtId }),
          ...(input.scheduledAt === undefined ? {} : { scheduledAt: input.scheduledAt }),
          ...(input.scheduledDay === undefined ? {} : { scheduledDay: input.scheduledDay }),
          ...(input.turn === undefined ? {} : { turn: input.turn }),
        };
        const cascaded = before.kind === 'TIE' && Object.keys(timing).length > 0 ? await cascadeToRubbers(transaction, id, timing) : [];
        return { rows: updatedRows, rubberIds: cascaded };
      });
      await context.realtime.matchChanged(id);
      for (const rubberId of rubberIds) await context.realtime.matchChanged(rubberId);
      return detail(rows[0] ?? before, true);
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
        const gender = row.rubberGender as 'MALE' | 'FEMALE' | 'MIXED' | null;
        const players = await lineupPlayersOf(transaction, row.tournamentId, [...input.homePlayerIds, ...input.awayPlayerIds]);
        const homeLineup = unwrapDomain(validateLineup({ discipline, gender, players, rosterPlayerIds: homeRoster, playerIds: input.homePlayerIds }));
        const awayLineup = unwrapDomain(validateLineup({ discipline, gender, players, rosterPlayerIds: awayRoster, playerIds: input.awayPlayerIds }));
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

    /** "Kosongkan hasil": one played match, tie or partai back to not played. */
    async resetResult(id: string, reason: string, actor: Principal, requestId?: string) {
      const current = await loadMatch(id);
      const category = await loadCategory(current.categoryId);
      const touched = new Set<string>();
      const updated = await context.db.transaction(async (transaction) => {
        // Tie before rubber, as every other write locks them.
        const tie = current.parentMatchId === null ? undefined : await lockMatchById(transaction, current.parentMatchId);
        const row = await lockMatchById(transaction, id);
        if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan');
        if (!(PLAYED_STATUSES as readonly string[]).includes(row.status)) fail('INVALID_MATCH_TRANSITION', 'Partai ini belum dimainkan, tidak ada hasil yang perlu dikosongkan');
        if (row.groupId !== null) await assertKnockoutUnplayed(transaction, row.categoryId);
        if (tie === undefined) await resetFixture(transaction, row, category.scheduleSource === 'IMPORT', actor, reason, touched, requestId);
        else await resetRubber(transaction, tie, row, actor, reason, touched, requestId);
        await finishReset(transaction, category);
        return (await transaction.select().from(matches).where(eq(matches.id, id)))[0]!;
      });
      for (const changed of touched) await context.realtime.matchChanged(changed);
      await context.realtime.categoryChanged(current.categoryId);
      return detail(updated, true);
    },

    /** "Kosongkan semua hasil": every played match of a category back to not played. */
    async resetCategoryResults(categoryId: string, reason: string, actor: Principal, requestId?: string) {
      const category = await loadCategory(categoryId);
      const touched = new Set<string>();
      const reset = await context.db.transaction(async (transaction) => {
        // Locked in id order, like every other multi-match write, so it cannot deadlock a scorer.
        const rows = await transaction.select().from(matches)
          .where(eq(matches.categoryId, categoryId))
          .orderBy(asc(matches.id))
          .for('update');
        // A tie counts as played if it or one of its partai is; squads that have left keep their results.
        const played = new Set(rows.filter((row) => (PLAYED_STATUSES as readonly string[]).includes(row.status)).map((row) => row.parentMatchId ?? row.id));
        const gone = new Set((await transaction.select({ id: teams.id }).from(teams)
          .where(and(eq(teams.categoryId, categoryId), inArray(teams.status, ['WITHDRAWN', 'DISQUALIFIED'])))).map((team) => team.id));
        const fixtures = rows
          .filter((row) => played.has(row.id) && row.homeTeamId !== null && row.awayTeamId !== null && !gone.has(row.homeTeamId) && !gone.has(row.awayTeamId))
          // The knockout first, last round first, so no result is taken from under a later one.
          .sort((a, b) => Number(b.bracketId !== null) - Number(a.bracketId !== null) || b.roundNumber - a.roundNumber);
        if (fixtures.length === 0) return 0;
        for (const fixture of fixtures) {
          // Read again: a later round may just have changed this one.
          const [row] = await transaction.select().from(matches).where(eq(matches.id, fixture.id));
          await resetFixture(transaction, row!, category.scheduleSource === 'IMPORT', actor, reason, touched, requestId);
        }
        await finishReset(transaction, category);
        return fixtures.length;
      });
      for (const id of touched) await context.realtime.matchChanged(id);
      await context.realtime.categoryChanged(categoryId);
      return { reset };
    },

    /** "Hapus partai": one imported match that has not started, e.g. a row of a wrong file. */
    async removeMatch(id: string, reason: string, actor: Principal, requestId?: string) {
      const current = await loadMatch(id);
      await assertImportedCategory(current.categoryId);
      if (current.externalRef === null || current.kind !== 'SINGLE') fail('INVALID_MATCH_TRANSITION', 'Hanya partai hasil impor yang bisa dihapus');
      if (!(REMOVABLE_STATUSES as readonly string[]).includes(current.status)) {
        fail('INVALID_MATCH_TRANSITION', 'Partai yang sudah dimulai atau selesai tidak bisa dihapus. Kosongkan hasilnya dulu, baru hapus.');
      }
      const rows = await context.db.transaction((transaction) => removeUnstartedImported(context, transaction, actor, [id], reason, requestId));
      if (rows.length === 0) fail('INVALID_MATCH_TRANSITION', 'Partai ini baru saja dimulai, jadi tidak dihapus. Kosongkan hasilnya dulu, baru hapus.');
      await publishRemoved(context, rows);
      return { removed: rows.length };
    },

    /** "Hapus semua yang belum dimainkan": every unstarted imported match of a category, to start over from the next import. */
    async removeUnplayed(categoryId: string, reason: string, actor: Principal, requestId?: string) {
      await assertImportedCategory(categoryId);
      const rows = await context.db.transaction(async (transaction) => {
        const ids = await transaction.select({ id: matches.id }).from(matches)
          .where(and(eq(matches.categoryId, categoryId), isNotNull(matches.externalRef), eq(matches.kind, 'SINGLE'), inArray(matches.status, [...REMOVABLE_STATUSES])));
        return removeUnstartedImported(context, transaction, actor, ids.map((row) => row.id), reason, requestId);
      });
      await publishRemoved(context, rows);
      return { removed: rows.length };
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

    async autoSchedule(categoryId: string, input: AutoScheduleRequest) {
      const category = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, categoryId) });
      if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      // Fixtures only: a tie's rubbers take its court with it.
      const rows = await context.db.select().from(matches).where(and(eq(matches.categoryId, categoryId), eq(matches.status, 'SCHEDULED'), ne(matches.kind, 'RUBBER'))).orderBy(asc(matches.matchNumber));
      const courtRows = await context.db.select({ id: courts.id }).from(courts).where(and(eq(courts.tournamentId, category.tournamentId), inArray(courts.id, input.courtIds), isNull(courts.deletedAt)));
      if (courtRows.length !== new Set(input.courtIds).size) fail('NOT_FOUND', 'Satu atau lebih lapangan bukan milik turnamen ini');
      for (const courtId of new Set(input.courtIds)) await assertCourtUsable(context.db, courtId);
      const interval = (input.matchDurationMinutes + input.bufferMinutes) * 60 * 1000;
      const rubberIds = await context.db.transaction(async (transaction) => {
        const cascaded: string[] = [];
        for (const [index, row] of rows.entries()) {
          const courtId = input.courtIds[index % input.courtIds.length];
          if (courtId === undefined) continue;
          const slot = Math.floor(index / input.courtIds.length);
          const scheduledAt = new Date(new Date(input.startAt).getTime() + slot * interval).toISOString();
          // This category's own matches are being re-laid out, so only other categories' bookings count.
          await assertNoScheduleClash(transaction, { matchId: null, tournamentId: category.tournamentId, courtId, scheduledAt, teamIds: [], ignoreCategoryId: categoryId });
          await transaction.update(matches).set({ courtId, scheduledAt, revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() }).where(eq(matches.id, row.id));
          if (row.kind === 'TIE') cascaded.push(...await cascadeToRubbers(transaction, row.id, { courtId, scheduledAt }));
        }
        return cascaded;
      });
      await Promise.all([...rows.map((row) => row.id), ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      const updated = await context.db.select().from(matches).where(and(eq(matches.categoryId, categoryId), ne(matches.kind, 'RUBBER'))).orderBy(asc(matches.scheduledAt), asc(matches.matchNumber));
      return Promise.all(updated.map((row) => matchSummaryWithRelay(context.db, row)));
    },

    /**
     * Schedules the open matches of several categories over the chosen courts in one
     * go (see schedule-planner). `save: false` only reports the plan.
     */
    async autoScheduleTournament(tournamentId: string, input: AutoScheduleTournamentOptions, save: boolean) {
      const categoryRows = await context.db.select({ id: tournamentCategories.id, name: tournamentCategories.name }).from(tournamentCategories).where(and(eq(tournamentCategories.tournamentId, tournamentId), inArray(tournamentCategories.id, input.categoryIds)));
      if (categoryRows.length !== input.categoryIds.length) fail('NOT_FOUND', 'Satu atau lebih kategori bukan milik turnamen ini');
      // Every chosen category needs a session to play in.
      const homeless = categoryRows.filter((category) =>
        input.sessions.every((session) => session.categoryIds !== undefined && !session.categoryIds.includes(category.id)));
      if (homeless.length > 0) {
        fail('VALIDATION_FAILED', `Kategori ${homeless.map((category) => category.name).join(', ')} belum dipasang di hari main mana pun. Centang kategorinya di salah satu hari.`);
      }
      const courtRows = await context.db.select({ id: courts.id }).from(courts).where(and(eq(courts.tournamentId, tournamentId), inArray(courts.id, input.courtIds), isNull(courts.deletedAt)));
      if (courtRows.length !== input.courtIds.length) fail('NOT_FOUND', 'Satu atau lebih lapangan bukan milik turnamen ini');
      for (const courtId of input.courtIds) await assertCourtUsable(context.db, courtId);

      // Every open, bookable match of the tournament: the ones to place, and the rest
      // as fixed bookings the plan must work around.
      const openRows = await context.db
        .select({ match: matches, stageSequence: stages.sequence, stageType: stages.type })
        .from(matches)
        .leftJoin(stages, eq(stages.id, matches.stageId))
        .where(and(eq(matches.tournamentId, tournamentId), ne(matches.kind, 'RUBBER'), inArray(matches.status, [...OPEN_STATUSES])));
      const chosen = new Set(input.categoryIds);
      const toPlace = openRows.filter(({ match }) =>
        chosen.has(match.categoryId) &&
        match.status !== 'IN_PROGRESS' &&
        (input.scope === 'ALL_OPEN' || match.scheduledAt === null));
      const placing = new Set(toPlace.map(({ match }) => match.id));

      const teamIds = [...new Set(openRows.flatMap(({ match }) => [match.homeTeamId, match.awayTeamId]).filter((id): id is string => id !== null))];
      const [pairMembers, rosterMembers] = teamIds.length === 0
        ? [[], []]
        : await Promise.all([
          context.db.select({ teamId: teamMembers.teamId, playerId: teamMembers.playerId }).from(teamMembers).where(inArray(teamMembers.teamId, teamIds)),
          context.db.select({ teamId: teamRosterMembers.teamId, playerId: teamRosterMembers.playerId }).from(teamRosterMembers).where(inArray(teamRosterMembers.teamId, teamIds)),
        ]);
      const playersOf = new Map<string, string[]>();
      for (const member of [...pairMembers, ...rosterMembers]) {
        playersOf.set(member.teamId, [...(playersOf.get(member.teamId) ?? []), member.playerId]);
      }
      // A team without known players still must not clash with itself.
      const people = (row: typeof matches.$inferSelect) => [...new Set([row.homeTeamId, row.awayTeamId]
        .filter((id): id is string => id !== null)
        .flatMap((id) => playersOf.get(id) ?? [`team:${id}`]))];
      const phaseOf = (sequence: number | null, type: string | null, roundNumber: number | null) =>
        (sequence ?? 0) * 1000 + (type === 'KNOCKOUT' ? (roundNumber ?? 0) : 0);

      const durationMs = input.matchDurationMinutes * 60_000;
      const plan = planSchedule({
        matches: toPlace.map(({ match, stageSequence, stageType }) => ({
          id: match.id,
          categoryId: match.categoryId,
          matchNumber: match.matchNumber,
          phase: phaseOf(stageSequence, stageType, match.roundNumber),
          playerIds: people(match),
        })),
        categoryIds: input.categoryIds,
        courtIds: input.courtIds,
        sessions: input.sessions.map((session) => ({
          startMs: Date.parse(session.startAt),
          endMs: Date.parse(session.endAt),
          ...(session.categoryIds === undefined ? {} : { categoryIds: session.categoryIds }),
        })),
        durationMs,
        bufferMs: input.bufferMinutes * 60_000,
        restSlots: input.restSlots,
        mode: input.mode,
        external: openRows
          .filter(({ match }) => !placing.has(match.id) && match.scheduledAt !== null)
          .map(({ match, stageSequence, stageType }) => ({
            courtId: match.courtId,
            categoryId: match.categoryId,
            phase: phaseOf(stageSequence, stageType, match.roundNumber),
            startMs: new Date(match.scheduledAt!).getTime(),
            playerIds: people(match),
          })),
      });
      if (plan.unplaced.length > 0) fail('COURT_OCCUPIED',`${plan.unplaced.length} dari ${toPlace.length} pertandingan tidak muat di sesi yang dipilih. Tambah hari atau perpanjang jam main, tambah lapangan, atau kurangi jeda istirahat.`);

      const byId = new Map(toPlace.map(({ match }) => [match.id, match]));
      const assignments = plan.assignments.map((slot) => {
        const match = byId.get(slot.matchId)!;
        return { matchId: slot.matchId, categoryId: match.categoryId, matchNumber: match.matchNumber, courtId: slot.courtId, scheduledAt: new Date(slot.startMs).toISOString() };
      });
      const summary = {
        assignments,
        categories: input.categoryIds.map((categoryId) => {
          const own = assignments.filter((item) => item.categoryId === categoryId).map((item) => item.scheduledAt).sort();
          return { categoryId, matchCount: own.length, firstAt: own[0] ?? null, lastAt: own.at(-1) ?? null };
        }),
        endsAt: plan.assignments.length === 0 ? null : new Date(Math.max(...plan.assignments.map((slot) => slot.startMs)) + durationMs).toISOString(),
        saved: save,
      };
      if (!save) return summary;

      const rubberIds = await context.db.transaction(async (transaction) => {
        // Clash checks measure bookings by this length, so it has to match the plan.
        await transaction.update(tournaments).set({ matchDurationMinutes: input.matchDurationMinutes, updatedAt: context.now().toISOString() }).where(eq(tournaments.id, tournamentId));
        const cascaded: string[] = [];
        for (const item of assignments) {
          await transaction.update(matches).set({ courtId: item.courtId, scheduledAt: item.scheduledAt, revision: sql`${matches.revision} + 1`, updatedAt: context.now().toISOString() }).where(eq(matches.id, item.matchId));
          if (byId.get(item.matchId)?.kind === 'TIE') cascaded.push(...await cascadeToRubbers(transaction, item.matchId, { courtId: item.courtId, scheduledAt: item.scheduledAt }));
        }
        return cascaded;
      });
      await Promise.all([...assignments.map((item) => item.matchId), ...rubberIds].map((matchId) => context.realtime.matchChanged(matchId)));
      return summary;
    },
  };

  /** Applies a tie's court, time or scorer to its rubbers that are not finished yet. */
  async function cascadeToRubbers(transaction: Transaction, tieId: string, values: { courtId?: string | null; scheduledAt?: string | null; scheduledDay?: string | null; turn?: number | null; assignedScorerId?: string | null }) {
    const rows = await transaction.update(matches)
      .set({ ...values, updatedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` })
      .where(and(eq(matches.parentMatchId, tieId), inArray(matches.status, [...OPEN_STATUSES])))
      .returning({ id: matches.id });
    return rows.map((row) => row.id);
  }
}

export type MatchService = ReturnType<typeof createMatchService>;
