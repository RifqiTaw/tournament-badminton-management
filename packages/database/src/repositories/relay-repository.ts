import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { createRelay, transitionRelay, unwrap, type RelayCommand, type RelayService, type RelayState, type TieRubberDefinition } from '@tournament/domain';
import type { Database } from '../connection.js';
import { lockMatchById, type Transaction } from '../transaction.js';
import { matches, relaySegments, relayStates, teamRosterMembers, tournamentCategories } from '../schema.js';

export async function readRelayState(transaction: Database | Transaction, match: typeof matches.$inferSelect): Promise<RelayState | undefined> {
  const [snapshot] = await transaction.select().from(relayStates).where(eq(relayStates.matchId, match.id));
  if (!snapshot) return undefined;
  if (!['SCHEDULED', 'READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(match.status) ||
    (match.resultType !== null && !['NORMAL', 'RETIREMENT', 'WALKOVER'].includes(match.resultType))) throw new Error('Invalid persisted relay lifecycle');
  const segments = await transaction.select().from(relaySegments).where(eq(relaySegments.matchId, match.id)).orderBy(asc(relaySegments.segmentNumber));
  const forfeitingId = match.walkoverAgainstTeamId ?? match.retiredTeamId;
  return {
    configuration: {
      checkpoints: snapshot.checkpoints,
      ...(snapshot.segmentKinds === null ? {} : { segments: snapshot.segmentKinds as TieRubberDefinition[] }),
    },
    status: (match.status === 'SCHEDULED' ? 'READY' : match.status) as RelayState['status'],
    resultType: match.resultType as RelayState['resultType'],
    winner: match.winnerTeamId === null ? null : match.winnerTeamId === match.homeTeamId ? 'HOME' : 'AWAY',
    forfeitingSide: forfeitingId === null ? null : forfeitingId === match.homeTeamId ? 'HOME' : 'AWAY',
    segments: segments.map(({ segmentNumber, homeLineup, awayLineup, homeScore, awayScore, serviceState }) => ({ segmentNumber, homeLineup, awayLineup, homeScore, awayScore, serviceState: serviceState as RelayService | null })),
  };
}

/** Shared lock makes the match header and segment rows one consistent read. */
export async function loadRelay(database: Database, matchId: string) {
  return database.transaction(async (transaction) => {
    const [match] = await transaction.select().from(matches).where(eq(matches.id, matchId)).for('share');
    if (!match) return undefined;
    const state = await readRelayState(transaction, match);
    return state ? { matchId, revision: match.revision, state } : undefined;
  });
}

/** Null command initializes a scheduled/ready fixture from its category configuration.
 * Every mutation locks the aggregate root and checks its revision before touching children.
 * Caller must apply authorization and bracket-correction guards in Phase 12.8.
 */
export async function writeRelay(
  database: Database, matchId: string, expectedRevision: number, command: RelayCommand | null,
) {
  return database.transaction(async (transaction) => {
    const match = await lockMatchById(transaction, matchId);
    if (!match) throw new Error('Relay match not found');
    if (match.revision !== expectedRevision) throw new Error('Relay revision conflict');
    const [category] = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, match.categoryId));
    if (match.kind !== 'SINGLE' || category?.teamMatchFormat !== 'RELAY' || !match.homeTeamId || !match.awayTeamId) throw new Error('Relay requires one TEAM RELAY fixture with both squads');
    const previous = await readRelayState(transaction, match);
    let state: RelayState;
    if (command === null) {
      if (previous || !['SCHEDULED', 'READY'].includes(match.status) || !category.relayCheckpoints) throw new Error('Relay cannot be initialized');
      state = unwrap(createRelay({
        checkpoints: category.relayCheckpoints,
        ...(category.relaySegments === null ? {} : { segments: category.relaySegments as TieRubberDefinition[] }),
      }));
      await transaction.insert(relayStates).values({ matchId, checkpoints: [...state.configuration.checkpoints], segmentKinds: category.relaySegments });
    } else {
      if (!previous) throw new Error('Relay is not initialized');
      const roster = await transaction.select().from(teamRosterMembers).where(inArray(teamRosterMembers.teamId, [match.homeTeamId, match.awayTeamId]));
      state = unwrap(transitionRelay(previous, command, {
        home: roster.filter((row) => row.teamId === match.homeTeamId).map((row) => row.playerId),
        away: roster.filter((row) => row.teamId === match.awayTeamId).map((row) => row.playerId),
      }));
    }
    await persistRelayState(transaction, match, state);
    return { matchId, revision: match.revision + 1, state };
  });
}

/** Caller holds the owning match lock; can compose result propagation in this transaction. */
export async function persistRelayState(transaction: Transaction, match: typeof matches.$inferSelect, state: RelayState, timestamp?: string) {
  const matchId = match.id;
    // Replace only this aggregate's segments in the same transaction as its revision.
    await transaction.delete(relaySegments).where(eq(relaySegments.matchId, matchId));
    if (state.segments.length) await transaction.insert(relaySegments).values(state.segments.map((segment) => ({
      id: randomUUID(), matchId, ...segment, homeLineup: [...segment.homeLineup], awayLineup: [...segment.awayLineup],
    })));
    const forfeitingId = state.forfeitingSide === null ? null : state.forfeitingSide === 'HOME' ? match.homeTeamId : match.awayTeamId;
    const now = timestamp ?? new Date().toISOString();
    await transaction.update(matches).set({
      status: state.status, resultType: state.resultType,
      winnerTeamId: state.winner === null ? null : state.winner === 'HOME' ? match.homeTeamId : match.awayTeamId,
      walkoverAgainstTeamId: state.resultType === 'WALKOVER' ? forfeitingId : null,
      retiredTeamId: state.resultType === 'RETIREMENT' ? forfeitingId : null,
      startedAt: state.segments.length ? match.startedAt ?? now : null,
      completedAt: state.status === 'COMPLETED' || state.status === 'CANCELLED' ? now : null,
      revision: match.revision + 1, updatedAt: now,
    }).where(eq(matches.id, matchId));

}
