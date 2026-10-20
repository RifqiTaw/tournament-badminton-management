import type { RecordTieBreakRequest } from '@tournament/contracts';
import {
  bracketRounds,
  brackets,
  bracketSlots,
  groups,
  groupMemberships,
  matchFromPersistence,
  matches,
  matchSets,
  relaySegments,
  relayStates,
  standingsSnapshots,
  stages,
  teams,
  tieBreakDecisions,
  tournamentConfigurations,
} from '@tournament/database';
import {
  computeStandings,
  createSeededRng,
  deriveSeed,
  resolveQualifiers,
  tieAsStandingsMatch,
  type StandingsTable,
  type Team,
  type TournamentConfiguration,
} from '@tournament/domain';
import { and, asc, desc, eq, inArray, max } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail } from './errors.js';
import { matchSummaryWithRelay } from './match-service.js';
import { writeAudit } from './persistence.js';

function configurationFromRow(row: typeof tournamentConfigurations.$inferSelect): TournamentConfiguration {
  return {
    version: row.version,
    format: row.format,
    groupStage: row.groupStage as TournamentConfiguration['groupStage'],
    qualification: row.qualification as TournamentConfiguration['qualification'],
    knockout: row.knockout as TournamentConfiguration['knockout'],
    scoring: row.scoring as TournamentConfiguration['scoring'],
    standings: row.standings as TournamentConfiguration['standings'],
    draw: row.draw as TournamentConfiguration['draw'],
  };
}

export function createStandingsService(context: ApplicationContext) {
  async function loadCategory(id: string) {
    const category = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (category === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan', { id });
    return category;
  }

  async function loadConfiguration(categoryId: string) {
    const category = await loadCategory(categoryId);
    const rows = await context.db.select().from(tournamentConfigurations).where(and(eq(tournamentConfigurations.categoryId, categoryId), eq(tournamentConfigurations.isCurrent, true))).orderBy(desc(tournamentConfigurations.version)).limit(1);
    const row = rows[0];
    if (row === undefined) fail('NOT_FOUND', 'Pengaturan kategori tidak ditemukan');
    return { category, configuration: configurationFromRow(row) };
  }

  async function tableFor(group: typeof groups.$inferSelect, configuration: TournamentConfiguration, drawSeed: number): Promise<StandingsTable> {
    const memberships = await context.db.select().from(groupMemberships).where(eq(groupMemberships.groupId, group.id)).orderBy(asc(groupMemberships.position));
    const teamRows = memberships.length === 0 ? [] : await context.db.select().from(teams).where(inArray(teams.id, memberships.map((membership) => membership.teamId)));
    // Group fixtures only: rubbers carry no group, so a TEAM table holds its ties alone.
    const matchRows = await context.db.select().from(matches).where(eq(matches.groupId, group.id)).orderBy(asc(matches.roundNumber), asc(matches.matchNumber));
    const tieIds = matchRows.filter((match) => match.kind === 'TIE').map((match) => match.id);
    const rubberRows = tieIds.length === 0 ? [] : await context.db.select().from(matches).where(inArray(matches.parentMatchId, tieIds));
    const scoredIds = [...matchRows, ...rubberRows].map((match) => match.id);
    const setRows = scoredIds.length === 0 ? [] : await context.db.select().from(matchSets).where(inArray(matchSets.matchId, scoredIds)).orderBy(asc(matchSets.setNumber));
    const snapshots = scoredIds.length ? await context.db.select().from(relayStates).where(inArray(relayStates.matchId, scoredIds)) : [];
    const segments = snapshots.length ? await context.db.select().from(relaySegments).where(inArray(relaySegments.matchId, snapshots.map((row) => row.matchId))).orderBy(asc(relaySegments.segmentNumber)) : [];
    const relayPoints = (id: string) => {
      const last = segments.filter((segment) => segment.matchId === id).at(-1);
      return { homeScore: last?.homeScore ?? 0, awayScore: last?.awayScore ?? 0 };
    };
    const domainOf = (match: typeof matches.$inferSelect) => matchFromPersistence(match, setRows.filter((set) => set.matchId === match.id));
    const decisionRows = await context.db.select().from(tieBreakDecisions).where(and(eq(tieBreakDecisions.groupId, group.id), eq(tieBreakDecisions.isActive, true)));
    const domainTeams: Team[] = teamRows.map((team) => ({
      id: team.id,
      displayName: team.displayName,
      status: team.status,
      ...(team.seed === null ? {} : { seed: team.seed }),
      ...(team.clubName === null ? {} : { clubName: team.clubName }),
    }));
    return computeStandings({
      groupId: group.id,
      teams: domainTeams,
      // A tie's win comes from the tie; its games and points are its rubbers' real games,
      // never its rubber wins (see `tieAsStandingsMatch`).
      matches: matchRows.map((match) => match.kind === 'TIE'
        ? tieAsStandingsMatch(domainOf(match), rubberRows.filter((rubber) => rubber.parentMatchId === match.id).map(domainOf))
        : snapshots.some((snapshot) => snapshot.matchId === match.id) ? { ...domainOf(match), relayScore: relayPoints(match.id) } : domainOf(match)),
      standingsRules: configuration.standings,
      decisions: decisionRows.map((decision) => ({ tieGroupId: decision.tieGroupId, orderedTeamIds: decision.orderedTeamIds, method: decision.method, reason: decision.reason })),
      topNPerGroup: configuration.qualification.topNPerGroup,
      rng: createSeededRng(deriveSeed(drawSeed, group.id)),
    });
  }

  async function allTables(categoryId: string) {
    const { category, configuration } = await loadConfiguration(categoryId);
    const tournament = await context.db.query.tournaments.findFirst({ where: (table, operators) => operators.eq(table.id, category.tournamentId) });
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    const groupRows = await context.db.select({ group: groups }).from(groups).innerJoin(stages, eq(groups.stageId, stages.id)).where(eq(stages.categoryId, categoryId)).orderBy(asc(groups.displayOrder));
    const tables = await Promise.all(groupRows.map(({ group }) => tableFor(group, configuration, tournament.drawSeed)));
    return { category, configuration, groupRows: groupRows.map(({ group }) => group), tables };
  }

  return {
    async recordTieBreak(groupId: string, input: RecordTieBreakRequest, actor: Principal, requestId?: string) {
      const group = await context.db.query.groups.findFirst({ where: (table, operators) => operators.eq(table.id, groupId) });
      if (group === undefined) fail('NOT_FOUND', 'Grup tidak ditemukan');
      const { category, tables } = await allTables(group.categoryId);
      const table = tables.find((candidate) => candidate.groupId === groupId);
      const tie = table?.unresolvedTies.find((candidate) => candidate.tieGroupId === input.tieGroupId);
      if (tie === undefined) fail('UNRESOLVED_TIE', 'Hasil seri yang dimaksud tidak ditemukan');
      if (new Set(tie.teamIds).size !== new Set(input.orderedTeamIds).size || input.orderedTeamIds.some((id) => !tie.teamIds.includes(id))) {
        fail('INVALID_QUALIFICATION', 'Urutan harus berisi tepat tim-tim yang seri');
      }
      const row = await context.db.transaction(async (transaction) => {
        await transaction.update(tieBreakDecisions).set({ isActive: false }).where(and(eq(tieBreakDecisions.groupId, groupId), eq(tieBreakDecisions.tieGroupId, input.tieGroupId), eq(tieBreakDecisions.isActive, true)));
        const rows = await transaction.insert(tieBreakDecisions).values({
          id: context.id(), groupId, categoryId: group.categoryId, tieGroupId: input.tieGroupId,
          orderedTeamIds: input.orderedTeamIds, method: input.method, reason: input.reason, decidedBy: actor.id,
        }).returning();
        const created = rows[0];
        if (created === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan keputusan hasil seri');
        await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, group.categoryId));
        await writeAudit(context, transaction, actor, { action: 'TIE_BREAK', entityType: 'GROUP', entityId: groupId, tournamentId: category.tournamentId, categoryId: group.categoryId, afterState: created, reason: input.reason, ...(requestId === undefined ? {} : { requestId }) });
        return created;
      });
      await context.realtime.categoryChanged(group.categoryId);
      return { id: row.id, groupId: row.groupId, tieGroupId: row.tieGroupId, orderedTeamIds: row.orderedTeamIds, method: row.method, reason: row.reason, decidedBy: row.decidedBy, decidedAt: toIsoString(row.decidedAt), isActive: row.isActive };
    },

    async standings(categoryId: string) {
      const { groupRows, tables } = await allTables(categoryId);
      const computed = await context.db.select({ value: max(standingsSnapshots.computedAt) }).from(standingsSnapshots).where(eq(standingsSnapshots.categoryId, categoryId));
      return {
        categoryId,
        tables: tables.map((table) => ({
          ...table,
          groupName: groupRows.find((group) => group.id === table.groupId)?.name ?? table.groupId,
        })),
        computedAt: toIsoStringOrNull(computed[0]?.value ?? null),
      };
    },

    async recompute(categoryId: string) {
      const { configuration, tables } = await allTables(categoryId);
      const now = context.now().toISOString();
      await context.db.transaction(async (transaction) => {
        await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, categoryId));
        const rows = tables.flatMap((table) => table.rows.map((row) => ({
          id: context.id(),
          groupId: table.groupId,
          teamId: row.teamId,
          categoryId,
          rank: row.rank,
          played: row.played,
          wins: row.wins,
          losses: row.losses,
          setsWon: row.setsWon,
          setsLost: row.setsLost,
          pointsFor: row.pointsFor,
          pointsAgainst: row.pointsAgainst,
          matchPoints: row.matchPoints,
          walkoversAgainst: row.walkoversAgainst,
          isTied: row.isTied,
          tieGroupId: row.tieGroupId,
          qualificationStatus: row.qualificationStatus,
          computedAt: now,
          configVersion: configuration.version,
          sourceRevision: 0,
        })));
        if (rows.length > 0) await transaction.insert(standingsSnapshots).values(rows);
      });
      await context.realtime.categoryChanged(categoryId);
      const computed = await context.db.select({ value: max(standingsSnapshots.computedAt) }).from(standingsSnapshots).where(eq(standingsSnapshots.categoryId, categoryId));
      const { groupRows } = await allTables(categoryId);
      return {
        categoryId,
        tables: tables.map((table) => ({ ...table, groupName: groupRows.find((group) => group.id === table.groupId)?.name ?? table.groupId })),
        computedAt: toIsoStringOrNull(computed[0]?.value ?? null),
      };
    },

    async qualification(categoryId: string) {
      const { configuration, tables } = await allTables(categoryId);
      if (!configuration.groupStage.enabled) {
        const teamRows = await context.db.select().from(teams).where(and(eq(teams.categoryId, categoryId), eq(teams.status, 'ACTIVE'))).orderBy(asc(teams.seed), asc(teams.displayName));
        if (teamRows.length < 2) return { status: 'BLOCKED' as const, reason: 'INSUFFICIENT_TEAMS' as const, message: 'Dibutuhkan minimal dua tim aktif' };
        return {
          status: 'RESOLVED' as const,
          qualifiers: teamRows.map((team, index) => ({ teamId: team.id, groupId: categoryId, groupRank: index + 1, seed: index + 1, viaBestThird: false })),
          warnings: [],
        };
      }
      const result = resolveQualifiers({ tables, qualification: configuration.qualification });
      if (!result.ok) {
        return {
          status: 'BLOCKED' as const,
          reason: result.error.code,
          message: result.error.message,
          ...(result.error.details === undefined ? {} : { blockedBy: result.error.details }),
        };
      }
      return { status: 'RESOLVED' as const, ...result.value };
    },

    async bracket(categoryId: string) {
      await loadCategory(categoryId);
      const bracketRows = await context.db.select().from(brackets).where(eq(brackets.categoryId, categoryId)).limit(1);
      const bracketRow = bracketRows[0];
      if (bracketRow === undefined) fail('NOT_FOUND', 'Bagan tidak ditemukan');
      const [roundRows, slotRows, matchRows] = await Promise.all([
        context.db.select().from(bracketRounds).where(eq(bracketRounds.bracketId, bracketRow.id)).orderBy(asc(bracketRounds.roundNumber)),
        context.db.select().from(bracketSlots).where(eq(bracketSlots.bracketId, bracketRow.id)).orderBy(asc(bracketSlots.slotIndex)),
        context.db.select().from(matches).where(eq(matches.bracketId, bracketRow.id)).orderBy(asc(matches.roundNumber), asc(matches.matchNumber)),
      ]);
      const roundById = new Map(roundRows.map((round) => [round.id, round]));
      const slotKeyById = new Map(slotRows.map((slot) => [slot.id, slot.structuralKey]));
      const bracket = {
        id: bracketRow.id,
        stageId: bracketRow.stageId,
        size: bracketRow.size,
        roundCount: bracketRow.roundCount,
        seedingStrategy: bracketRow.seedingStrategy as 'RANDOM' | 'MANUAL' | 'CROSS_GROUP' | 'STANDARD_SEEDED',
        thirdPlaceMatch: bracketRow.thirdPlaceMatch,
        rounds: roundRows.map((round) => ({ roundNumber: round.roundNumber, name: round.name, section: round.section, slotCount: round.slotCount, hasMatches: round.hasMatches })),
        slots: slotRows.map((slot) => ({
          id: slot.id,
          roundNumber: roundById.get(slot.roundId)?.roundNumber ?? 1,
          slotIndex: slot.slotIndex,
          section: roundById.get(slot.roundId)?.section ?? 'MAIN',
          teamId: slot.teamId,
          sourceType: slot.sourceType,
          sourceRef: slot.sourceRef as Record<string, unknown> | null,
          feedsIntoSlotId: slot.feedsIntoSlotId,
          isBye: slot.isBye,
          seedNumber: slot.seedNumber,
        })),
      };
      const finalSlot = slotRows.find((slot) => slot.feedsIntoSlotId === null && roundById.get(slot.roundId)?.section === 'MAIN');
      return {
        categoryId,
        bracket,
        // Bracket fixtures only: rubbers carry no bracket, so only ties occupy slots.
        matches: await Promise.all(matchRows.map((row) => matchSummaryWithRelay(context.db, row))),
        championTeamId: finalSlot?.teamId ?? null,
        structuralKeyByUuid: slotKeyById,
      };
    },

    async champion(categoryId: string) {
      const bracketRows = await context.db.select().from(brackets).where(eq(brackets.categoryId, categoryId)).limit(1);
      const bracketRow = bracketRows[0];
      if (bracketRow === undefined) fail('NOT_FOUND', 'Bagan tidak ditemukan');
      const [slotRows, matchRows, roundRows] = await Promise.all([
        context.db.select().from(bracketSlots).where(eq(bracketSlots.bracketId, bracketRow.id)),
        context.db.select().from(matches).where(eq(matches.bracketId, bracketRow.id)),
        context.db.select().from(bracketRounds).where(eq(bracketRounds.bracketId, bracketRow.id)),
      ]);
      const roundById = new Map(roundRows.map((round) => [round.id, round]));
      const slotById = new Map(slotRows.map((slot) => [slot.id, slot]));
      const finalSlot = slotRows.find((slot) => slot.feedsIntoSlotId === null && roundById.get(slot.roundId)?.section === 'MAIN');
      const championTeamId = finalSlot?.teamId ?? null;
      if (championTeamId === null) fail('NOT_FOUND', 'Juara belum ditentukan');
      const finalMatch = [...matchRows].sort((left, right) => right.roundNumber - left.roundNumber).find((match) => match.resultType !== null);
      const thirdPlaceMatch = matchRows.find((match) => {
        const slot = match.bracketSlotId === null ? undefined : slotById.get(match.bracketSlotId);
        return slot !== undefined && roundById.get(slot.roundId)?.section === 'THIRD_PLACE' && match.status === 'COMPLETED';
      });
      return {
        categoryId,
        championTeamId,
        runnerUpTeamId: finalMatch === undefined ? null : finalMatch.homeTeamId === championTeamId ? finalMatch.awayTeamId : finalMatch.homeTeamId,
        thirdPlaceTeamId: thirdPlaceMatch?.winnerTeamId ?? null,
      };
    },
  };
}

export type StandingsService = ReturnType<typeof createStandingsService>;
