import { players, readRelayState, teamRosterMembers, type Database, type Transaction, type matches } from '@tournament/database';
import { relayProgress } from '@tournament/domain';
import { eq, inArray } from 'drizzle-orm';
import { readSnapshot } from './player-directory-service.js';

export async function relayProjection(db: Database | Transaction, row: typeof matches.$inferSelect) {
  const state = await readRelayState(db, row);
  if (!state) return null;
  const ids = [row.homeTeamId, row.awayTeamId].filter((id): id is string => id !== null);
  const roster = ids.length ? await db.select({ teamId: teamRosterMembers.teamId, id: players.id, fullName: players.fullName, snapshot: teamRosterMembers.snapshot }).from(teamRosterMembers).innerJoin(players, eq(players.id, teamRosterMembers.playerId)).where(inArray(teamRosterMembers.teamId, ids)) : [];
  const names = (teamId: string | null) => roster.filter((entry) => entry.teamId === teamId).map((entry) => {
    const snapshot = readSnapshot(entry.snapshot);
    return { id: entry.id, name: snapshot?.displayName ?? snapshot?.fullName ?? entry.fullName };
  });
  const ready = row.homeTeamId !== null && row.awayTeamId !== null;
  const progress = relayProgress(state);
  return { state, ...progress, canStartSegment: ready && progress.canStartSegment, rosters: { home: names(row.homeTeamId), away: names(row.awayTeamId) } };
}
