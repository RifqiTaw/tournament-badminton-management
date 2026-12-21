import {
  communityPlayerProfiles,
  lockMatchById,
  matches,
  players,
  teamRosterMembers,
  tournamentCategories,
  tournaments,
  type Database,
  type Transaction,
} from '@tournament/database';
import {
  Side,
  computeTieOutcome,
  overlappingPlayers,
  validateTieRubbers,
  validateRelayConfiguration,
  type LineupPlayer,
  type TieRubberDefinition,
} from '@tournament/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { fail, unwrapDomain } from './errors.js';

/**
 * TEAM NORMAL ties (Phase 12.5): the persistence side of a parent tie and its rubbers.
 *
 * The tie is the row that occupies a group fixture or bracket slot, so standings,
 * bracket advancement and the champion read it exactly as they read any match. Its
 * rubbers are ordinary matches scored by the unchanged engine. Lock order is always
 * tie before rubber, on every path, so concurrent rubber and tie writes cannot deadlock.
 */

type Queryable = Database | Transaction;
type MatchRow = typeof matches.$inferSelect;
type MatchInsert = typeof matches.$inferInsert;

export const OPEN_MATCH_STATUSES = ['SCHEDULED', 'READY', 'IN_PROGRESS'] as const;

/** The fewest players a relay squad needs: a three-a-side segment puts the whole squad of three on court. */
export function relayMinimumSquad(segments: readonly { readonly discipline: string }[] | null | undefined): number {
  return segments?.some((segment) => segment.discipline === 'TRIPLES') ? 3 : 2;
}

export function isTerminalStatus(status: MatchRow['status']): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED';
}

/**
 * The rubbers every fixture of this category expands into, or null for a category
 * whose fixtures are ordinary matches. Refuses what cannot be played yet.
 */
export async function tieRubbersFor(db: Queryable, categoryId: string): Promise<readonly TieRubberDefinition[] | null> {
  const category = (await db.select({
    competitionMode: tournamentCategories.competitionMode,
    teamMatchFormat: tournamentCategories.teamMatchFormat,
    tieRubbers: tournamentCategories.tieRubbers,
    relayCheckpoints: tournamentCategories.relayCheckpoints,
    relaySegments: tournamentCategories.relaySegments,
    rosterSize: tournamentCategories.rosterSize,
  }).from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)).limit(1))[0];
  if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan', { id: categoryId });
  if (category.competitionMode !== 'TEAM') return null;
  if (category.teamMatchFormat === 'RELAY') {
    const needed = relayMinimumSquad(category.relaySegments as TieRubberDefinition[] | null);
    if ((category.rosterSize ?? 0) < needed) fail('INVALID_CONFIGURATION', needed === 3 ? 'Segmen tiga lawan tiga membutuhkan minimal tiga pemain per skuad' : 'Estafet membutuhkan minimal dua pemain per skuad');
    unwrapDomain(validateRelayConfiguration({
      checkpoints: category.relayCheckpoints ?? [],
      ...(category.relaySegments === null ? {} : { segments: category.relaySegments as TieRubberDefinition[] }),
    }));
    return null;
  }
  if (category.tieRubbers === null) fail('INVALID_CONFIGURATION', 'Atur susunan partai kategori beregu ini dulu sebelum undian atau pembuatan bagan');
  return unwrapDomain(validateTieRubbers(category.tieRubbers as TieRubberDefinition[]));
}

/** Each fixture becomes a tie followed by its rubbers, which inherit its squads and court. */
export function expandFixtures(rows: readonly MatchInsert[], rubbers: readonly TieRubberDefinition[] | null, newId: () => string): MatchInsert[] {
  if (rubbers === null) return [...rows];
  return rows.flatMap((row) => [
    { ...row, kind: 'TIE' as const },
    ...rubbers.map((rubber, index): MatchInsert => ({
      id: newId(),
      tournamentId: row.tournamentId,
      categoryId: row.categoryId,
      stageId: row.stageId,
      kind: 'RUBBER',
      parentMatchId: row.id,
      rubberNumber: index + 1,
      rubberDiscipline: rubber.discipline,
      rubberGender: rubber.gender ?? null,
      roundNumber: row.roundNumber,
      roundLabel: `${row.roundLabel} · Partai ${index + 1}`,
      matchNumber: row.matchNumber,
      homeTeamId: row.homeTeamId ?? null,
      awayTeamId: row.awayTeamId ?? null,
      courtId: row.courtId ?? null,
      scoringRulesSnapshot: row.scoringRulesSnapshot,
    })),
  ]);
}

/** Keeps a tie's rubbers on the tie's squads when the bracket fills or clears a side. */
export async function syncRubberSides(transaction: Transaction, tieId: string, sides: { homeTeamId?: string | null; awayTeamId?: string | null }, now: string) {
  await transaction.update(matches).set({ ...sides, updatedAt: now }).where(eq(matches.parentMatchId, tieId));
}

/** Cancels the tie's rubbers that are still in one of `statuses`; returns their ids. */
export async function cancelRubbers(transaction: Transaction, tieId: string, statuses: readonly MatchRow['status'][], now: string): Promise<string[]> {
  const rows = await transaction.update(matches)
    .set({ status: 'CANCELLED', completedAt: now, revision: sql`${matches.revision} + 1`, updatedAt: now })
    .where(and(eq(matches.parentMatchId, tieId), inArray(matches.status, [...statuses])))
    .returning({ id: matches.id });
  return rows.map((row) => row.id);
}

export interface SettledTie {
  /** The tie as it was before this settlement — what bracket propagation reads. */
  readonly before: MatchRow;
  readonly changed: boolean;
  /** The tie reached its winner in this settlement, and nowhere else. */
  readonly completed: boolean;
  readonly winnerTeamId: string | null;
  readonly cancelledRubberIds: readonly string[];
}

/**
 * Re-derives a tie from its rubbers. A tie completes exactly once — the first time a
 * squad holds a majority — and its unstarted rubbers are then cancelled as dead. A
 * rubber already in play when that happens may still be finished; it updates the
 * rubber tally but can never change the winner of a tie that is already decided.
 */
export async function settleTie(transaction: Transaction, tieId: string, now: string): Promise<SettledTie> {
  const tie = await lockMatchById(transaction, tieId);
  if (tie === undefined || tie.kind !== 'TIE') fail('INTERNAL_ERROR', 'Pertandingan beregu induk tidak ditemukan', { tieId });
  const rubbers = await transaction.select().from(matches).where(eq(matches.parentMatchId, tieId)).orderBy(asc(matches.rubberNumber));
  const outcome = computeTieOutcome(rubbers.map((rubber) => ({
    status: rubber.status,
    winner: rubber.winnerTeamId === null ? null : rubber.winnerTeamId === tie.homeTeamId ? Side.HOME : Side.AWAY,
  })), rubbers.length);

  const updates: Partial<MatchInsert> = {};
  if (outcome.homeRubbersWon !== tie.homeRubbersWon) updates.homeRubbersWon = outcome.homeRubbersWon;
  if (outcome.awayRubbersWon !== tie.awayRubbersWon) updates.awayRubbersWon = outcome.awayRubbersWon;
  let completed = false;
  let winnerTeamId: string | null = null;
  let cancelledRubberIds: string[] = [];
  if (!isTerminalStatus(tie.status)) {
    if (outcome.winner !== null) {
      winnerTeamId = outcome.winner === Side.HOME ? tie.homeTeamId : tie.awayTeamId;
      Object.assign(updates, { status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId, startedAt: tie.startedAt ?? now, completedAt: now });
      completed = true;
      cancelledRubberIds = await cancelRubbers(transaction, tieId, ['SCHEDULED', 'READY'], now);
    } else if (tie.status !== 'IN_PROGRESS' && rubbers.some((rubber) => rubber.status === 'IN_PROGRESS' || rubber.status === 'COMPLETED')) {
      Object.assign(updates, { status: 'IN_PROGRESS', startedAt: tie.startedAt ?? now });
    }
  }
  const changed = Object.keys(updates).length > 0;
  if (changed) {
    await transaction.update(matches).set({ ...updates, revision: sql`${matches.revision} + 1`, updatedAt: now }).where(eq(matches.id, tieId));
  }
  return { before: tie, changed, completed, winnerTeamId, cancelledRubberIds };
}

/** Roster player ids of one squad. */
export async function rosterOf(db: Queryable, teamId: string): Promise<string[]> {
  const rows = await db.select({ playerId: teamRosterMembers.playerId }).from(teamRosterMembers).where(eq(teamRosterMembers.teamId, teamId));
  return rows.map((row) => row.playerId);
}

/** Each player's name and gender, as the community running this tournament records it. */
export async function lineupPlayersOf(db: Queryable, tournamentId: string, playerIds: readonly string[]): Promise<Map<string, LineupPlayer>> {
  if (playerIds.length === 0) return new Map();
  const rows = await db.select({ id: players.id, name: players.fullName, gender: communityPlayerProfiles.gender })
    .from(players)
    .innerJoin(tournaments, eq(tournaments.id, tournamentId))
    .leftJoin(communityPlayerProfiles, and(eq(communityPlayerProfiles.playerId, players.id), eq(communityPlayerProfiles.communityId, tournaments.communityId)))
    .where(inArray(players.id, [...playerIds]));
  return new Map(rows.map((row) => [row.id, { name: row.name, gender: row.gender }]));
}

export function lineupOf(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : null;
}

/**
 * A rubber may start only with both lineups set, and only if none of its players is
 * on court in another live rubber of the same tie. Players may play several rubbers,
 * one at a time. (A squad's players play only for that squad, so other ties of the
 * category are already covered by the squad-level live-match check.)
 */
export async function assertRubberCanStart(transaction: Transaction, rubber: MatchRow) {
  const home = lineupOf(rubber.homeLineup);
  const away = lineupOf(rubber.awayLineup);
  if (home === null || away === null) fail('INVALID_LINEUP', 'Pasang pemain kedua tim untuk partai ini dulu sebelum memulai');
  if (rubber.parentMatchId === null) return;
  const live = await transaction.select({ homeLineup: matches.homeLineup, awayLineup: matches.awayLineup }).from(matches)
    .where(and(eq(matches.parentMatchId, rubber.parentMatchId), eq(matches.status, 'IN_PROGRESS')));
  const busy = overlappingPlayers([...home, ...away], live.flatMap((row) => [lineupOf(row.homeLineup) ?? [], lineupOf(row.awayLineup) ?? []]));
  if (busy.length > 0) fail('TEAM_ALREADY_PLAYING', 'Ada pemain partai ini yang sedang bermain di partai lain yang masih berlangsung', { playerIds: busy });
}
