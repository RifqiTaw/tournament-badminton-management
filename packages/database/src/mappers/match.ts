import type { Match, MatchSet, ScoringRules } from '@tournament/domain';
import type { MatchRow, MatchSetRow, matches, matchSets } from '../schema.js';

export interface MatchPersistenceContext {
  readonly tournamentId: string;
  readonly categoryId: string;
  readonly matchNumber: number;
  readonly revision: number;
  readonly courtId?: string | null;
  readonly assignedScorerId?: string | null;
  readonly bracketId?: string;
  readonly bracketSlotIds?: ReadonlyMap<string, string>;
  readonly setIds: ReadonlyMap<number, string>;
}

export interface MatchPersistenceRecords {
  readonly match: typeof matches.$inferInsert;
  readonly sets: readonly (typeof matchSets.$inferInsert)[];
}

function persistedBracketSlotId(match: Match, context: MatchPersistenceContext): string | null {
  if (match.bracketSlotId === undefined) return null;
  const id = context.bracketSlotIds?.get(match.bracketSlotId);
  if (id === undefined) {
    throw new Error(`No database UUID supplied for bracket slot ${match.bracketSlotId}`);
  }
  return id;
}

export function matchToPersistence(
  match: Match,
  context: MatchPersistenceContext,
): MatchPersistenceRecords {
  const bracketSlotId = persistedBracketSlotId(match, context);
  if ((bracketSlotId === null) !== (context.bracketId === undefined)) {
    throw new Error('A bracket match requires both a bracket UUID and a structural-slot mapping');
  }

  const sets = match.sets.map((set) => {
    const id = context.setIds.get(set.setNumber);
    if (id === undefined) throw new Error(`No database UUID supplied for set ${set.setNumber}`);
    return {
      id,
      matchId: match.id,
      setNumber: set.setNumber,
      homeScore: set.homeScore,
      awayScore: set.awayScore,
      status: set.status,
      winner: set.winner,
    } satisfies typeof matchSets.$inferInsert;
  });

  return {
    match: {
      id: match.id,
      tournamentId: context.tournamentId,
      categoryId: context.categoryId,
      stageId: match.stageId,
      groupId: match.groupId ?? null,
      bracketId: context.bracketId ?? null,
      bracketSlotId,
      roundNumber: match.roundNumber,
      roundLabel: match.roundLabel,
      matchNumber: context.matchNumber,
      homeTeamId: match.homeTeamId,
      awayTeamId: match.awayTeamId,
      courtId: context.courtId ?? null,
      scheduledAt: null,
      startedAt: match.startedAt ?? null,
      completedAt: match.completedAt ?? null,
      status: match.status,
      resultType: match.resultType,
      winnerTeamId: match.winnerTeamId,
      walkoverAgainstTeamId: match.walkoverAgainstTeamId ?? null,
      retiredTeamId: match.retiredTeamId ?? null,
      homeSetsWon: match.sets.filter((set) => set.winner === 'HOME').length,
      awaySetsWon: match.sets.filter((set) => set.winner === 'AWAY').length,
      scoringRulesSnapshot: match.scoringRules,
      assignedScorerId: context.assignedScorerId ?? null,
      revision: context.revision,
    },
    sets,
  };
}

function matchSetFromRow(row: MatchSetRow): MatchSet {
  return {
    setNumber: row.setNumber,
    homeScore: row.homeScore,
    awayScore: row.awayScore,
    status: row.status,
    winner: row.winner,
  };
}

function isoTimestamp(value: string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export function matchFromPersistence(
  row: MatchRow,
  setRows: readonly MatchSetRow[],
  structuralBracketSlotId?: string,
): Match {
  if ((row.bracketSlotId === null) !== (structuralBracketSlotId === undefined)) {
    throw new Error('Persisted bracket UUID and structural bracket key must be supplied together');
  }

  return {
    id: row.id,
    stageId: row.stageId,
    ...(row.groupId === null ? {} : { groupId: row.groupId }),
    ...(structuralBracketSlotId === undefined
      ? {}
      : { bracketSlotId: structuralBracketSlotId }),
    roundNumber: row.roundNumber,
    roundLabel: row.roundLabel,
    homeTeamId: row.homeTeamId,
    awayTeamId: row.awayTeamId,
    status: row.status,
    resultType: row.resultType,
    winnerTeamId: row.winnerTeamId,
    walkoverAgainstTeamId: row.walkoverAgainstTeamId,
    retiredTeamId: row.retiredTeamId,
    sets: [...setRows]
      .sort((left, right) => left.setNumber - right.setNumber)
      .map(matchSetFromRow),
    scoringRules: row.scoringRulesSnapshot as ScoringRules,
    startedAt: isoTimestamp(row.startedAt),
    completedAt: isoTimestamp(row.completedAt),
  };
}
