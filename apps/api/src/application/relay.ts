import { players, readRelayState, teamRosterMembers, type Database, type Transaction, type matches } from '@tournament/database';
import { lineupPlayersOf } from './team-tie.js';
import { relayProgress } from '@tournament/domain';
import { eq, inArray } from 'drizzle-orm';
import { readSnapshot } from './player-directory-service.js';

/** `genders` is for those who pick lineups: a player's gender is otherwise the community's own record. */
export async function relayProjection(db: Database | Transaction, row: typeof matches.$inferSelect, { genders = false } = {}) {
  const state = await readRelayState(db, row);
  if (!state) return null;
  const ids = [row.homeTeamId, row.awayTeamId].filter((id): id is string => id !== null);
  const roster = ids.length ? await db.select({ teamId: teamRosterMembers.teamId, id: players.id, fullName: players.fullName, gradeLabel: players.gradeLabel, snapshot: teamRosterMembers.snapshot }).from(teamRosterMembers).innerJoin(players, eq(players.id, teamRosterMembers.playerId)).where(inArray(teamRosterMembers.teamId, ids)) : [];
  const known = genders && state.configuration.segments?.some((segment) => segment.gender)
    ? await lineupPlayersOf(db, row.tournamentId, roster.map((entry) => entry.id))
    : null;
  const names = (teamId: string | null) => roster.filter((entry) => entry.teamId === teamId).map((entry) => {
    const snapshot = readSnapshot(entry.snapshot);
    // The level is the player record's own, so a correction made there shows at once; the registration snapshot is the fallback.
    const player = { id: entry.id, name: snapshot?.displayName ?? snapshot?.fullName ?? entry.fullName, gradeLabel: entry.gradeLabel ?? snapshot?.gradeLabel ?? null };
    return known === null ? player : { ...player, gender: (known.get(entry.id)?.gender ?? null) as 'MALE' | 'FEMALE' | 'OTHER' | null };
  });
  const ready = row.homeTeamId !== null && row.awayTeamId !== null;
  const progress = relayProgress(state);
  return { state, ...progress, canStartSegment: ready && progress.canStartSegment, rosters: { home: names(row.homeTeamId), away: names(row.awayTeamId) } };
}
