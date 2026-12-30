import type {
  CreateStagePlanRequest,
  ExecuteDrawRequest,
  GenerateBracketRequest,
  ReorderGroupFixturesRequest,
  ResetStageRequest,
  UpdateBracketSlotRequest,
  UpdateGroupMembershipsRequest,
} from '@tournament/contracts';
import {
  bracketRoundKey,
  bracketFromPersistence,
  bracketRounds,
  bracketSlots,
  bracketToPersistence,
  brackets,
  groupMemberships,
  groups,
  matches,
  matchFromPersistence,
  matchSets,
  relayStates,
  standingsSnapshots,
  type Transaction,
  stages,
  teams,
  tournamentCategories,
  tournamentConfigurations,
} from '@tournament/database';
import {
  activateBracket,
  createSeededRng,
  deriveSeed,
  executeGroupDraw,
  freezeStageConfiguration,
  generateBracketStructure,
  generateGroupFixtures,
  matchSourceSlots,
  placeParticipants,
  recomputeBracket as rebuildBracket,
  resolveRoundScoring,
  transitionStage,
  type SeedPlacement,
  type Team,
  type TournamentConfiguration,
} from '@tournament/domain';
import { and, asc, count, eq, inArray, max, ne, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { renumberGroupFixtures as renumberFixtures } from './group-fixture-order.js';
import { writeAudit } from './persistence.js';
import type { StandingsService } from './standings-service.js';
import { expandFixtures, tieRubbersFor } from './team-tie.js';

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

function stageDto(row: typeof stages.$inferSelect, admin = true) {
  const base = {
    id: row.id,
    categoryId: row.categoryId,
    sequence: row.sequence,
    name: row.name,
    type: row.type,
    status: row.status,
    activatedAt: toIsoStringOrNull(row.activatedAt),
    completedAt: toIsoStringOrNull(row.completedAt),
  };
  return admin ? { ...base, configSnapshot: row.configSnapshot as TournamentConfiguration | null } : base;
}

export function createStageService(context: ApplicationContext, standings: StandingsService) {
  async function loadStage(id: string) {
    const row = await context.db.query.stages.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Babak tidak ditemukan', { id });
    return row;
  }

  const renumberGroupFixtures = (transaction: Transaction, stageId: string, order?: readonly string[]) =>
    renumberFixtures(transaction, stageId, context.now().toISOString(), order);

  /** Draws and brackets of an imported schedule are made in Tournament Planner, not here. */
  async function assertAppSchedule(categoryId: string) {
    const category = await loadCategory(categoryId);
    if (category.scheduleSource === 'IMPORT') {
      fail('INVALID_STATE_TRANSITION', 'Jadwal kategori ini diimpor dari Tournament Planner; undian dan bagannya dibuat di sana, lalu diimpor ulang.');
    }
  }

  async function loadCategory(id: string) {
    const row = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan', { id });
    return row;
  }

  async function loadConfiguration(categoryId: string) {
    const rows = await context.db.select().from(tournamentConfigurations).where(and(eq(tournamentConfigurations.categoryId, categoryId), eq(tournamentConfigurations.isCurrent, true))).limit(1);
    const row = rows[0];
    if (row === undefined) fail('NOT_FOUND', 'Pengaturan kategori tidak ditemukan');
    return configurationFromRow(row);
  }

  async function insertFixtures(transaction: Transaction, rows: Array<typeof matches.$inferInsert>) {
    if (!rows.length) return;
    const [category] = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, rows[0]!.categoryId)).for('update');
    await tieRubbersFor(transaction, rows[0]!.categoryId);
    await transaction.insert(matches).values(rows);
    if (category?.teamMatchFormat === 'RELAY') {
      await transaction.insert(relayStates).values(rows.map((row) => ({ matchId: row.id, checkpoints: category.relayCheckpoints!, segmentKinds: category.relaySegments })));
    }
  }

  async function draw(stageId: string, input: ExecuteDrawRequest) {
    const stage = await loadStage(stageId);
    if (stage.type !== 'GROUP') fail('INVALID_DRAW', 'Undian grup hanya untuk fase grup');
    await assertAppSchedule(stage.categoryId);
    const [category, configuration, teamRows] = await Promise.all([
      loadCategory(stage.categoryId),
      loadConfiguration(stage.categoryId),
      context.db.select().from(teams).where(and(eq(teams.categoryId, stage.categoryId), eq(teams.status, 'ACTIVE'))).orderBy(asc(teams.seed), asc(teams.displayName)),
    ]);
    // Validate team configuration before creating NORMAL ties or RELAY fixtures.
    const rubbers = await tieRubbersFor(context.db, stage.categoryId);
    const tournament = await context.db.query.tournaments.findFirst({ where: (table, operators) => operators.eq(table.id, category.tournamentId) });
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    const seed = input.drawSeed ?? deriveSeed(tournament.drawSeed, stage.id);
    const domainTeams: Team[] = teamRows.map((team) => ({
      id: team.id,
      displayName: team.displayName,
      status: team.status,
      ...(team.seed === null ? {} : { seed: team.seed }),
      ...(team.clubName === null ? {} : { clubName: team.clubName }),
    }));
    const result = unwrapDomain(executeGroupDraw({
      teams: domainTeams,
      groupStage: configuration.groupStage,
      draw: input.method === undefined ? configuration.draw : { ...configuration.draw, method: input.method },
      rng: createSeededRng(seed),
      ...(input.manualPlacement === undefined ? {} : { manualPlacement: new Map(Object.entries(input.manualPlacement)) }),
    }));
    return { stage, category, configuration, rubbers, result: { ...result, seed } };
  }

  async function bracketPlan(stageId: string, input: GenerateBracketRequest) {
    const stage = await loadStage(stageId);
    if (stage.type !== 'KNOCKOUT') fail('INVALID_BRACKET_STATE', 'Hanya babak gugur yang punya bagan');
    await assertAppSchedule(stage.categoryId);
    const category = await loadCategory(stage.categoryId);
    const rubbers = await tieRubbersFor(context.db, stage.categoryId);
    const configuration = stage.configSnapshot === null
      ? await loadConfiguration(stage.categoryId)
      : stage.configSnapshot as TournamentConfiguration;
    const qualification = await standings.qualification(stage.categoryId);
    if (qualification.status === 'BLOCKED') fail(qualification.reason, qualification.message, qualification.blockedBy);
    const sizing = await import('@tournament/domain').then(({ calculateBracketSize }) => unwrapDomain(calculateBracketSize(qualification.qualifiers.length, configuration.knockout.bracketSizePolicy)));
    const strategy = input.seedingStrategy ?? configuration.knockout.seedingStrategy;
    const tournament = await context.db.query.tournaments.findFirst({ where: (table, operators) => operators.eq(table.id, category.tournamentId) });
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    const seed = input.drawSeed ?? deriveSeed(tournament.drawSeed, stage.id);
    const placements = unwrapDomain(placeParticipants({
      qualifiers: qualification.qualifiers,
      size: sizing.size,
      strategy,
      rng: createSeededRng(seed),
      byePolicy: input.byePolicy ?? configuration.knockout.byePolicy,
      ...(input.byeTeamIds === undefined ? {} : { byeTeamIds: input.byeTeamIds }),
      ...(input.manualPlacement === undefined ? {} : { manualPlacement: new Map(Object.entries(input.manualPlacement).map(([slot, teamId]) => [Number(slot), teamId])) }),
    }));
    const structure = unwrapDomain(generateBracketStructure(sizing.size, { thirdPlaceMatch: configuration.knockout.thirdPlaceMatch }));
    const bracket = unwrapDomain(activateBracket(structure, placements.placements));
    return { stage, category, configuration, sizing, strategy, placements, bracket, rubbers };
  }

  return {
    async listStages(categoryId: string, admin = true) {
      await loadCategory(categoryId);
      const rows = await context.db.select().from(stages).where(eq(stages.categoryId, categoryId)).orderBy(asc(stages.sequence));
      return rows.map((row) => stageDto(row, admin));
    },

    async createStagePlan(categoryId: string, input: CreateStagePlanRequest) {
      const category = await loadCategory(categoryId);
      if (!category.formatChosen) fail('INVALID_CONFIGURATION', 'Pilih dan simpan format pertandingan di tab Format & aturan sebelum membuat babak');
      const existing = await context.db.select().from(stages).where(eq(stages.categoryId, categoryId)).orderBy(asc(stages.sequence));
      if (existing.length > 0) return existing.map((row) => stageDto(row));
      const configuration = await loadConfiguration(categoryId);
      const plan = input.stages ?? [
        ...(configuration.groupStage.enabled ? [{ sequence: 1, name: 'Fase Grup', type: 'GROUP' as const }] : []),
        ...(configuration.knockout.enabled ? [{ sequence: configuration.groupStage.enabled ? 2 : 1, name: 'Sistem Gugur', type: 'KNOCKOUT' as const }] : []),
      ];
      if (plan.length === 0) fail('INVALID_CONFIGURATION', 'Pengaturan tidak mengaktifkan babak apa pun');
      const rows = await context.db.insert(stages).values(plan.map((stage) => ({ id: context.id(), categoryId, ...stage }))).returning();
      await context.realtime.categoryChanged(categoryId);
      return rows.sort((left, right) => left.sequence - right.sequence).map((row) => stageDto(row));
    },

    async previewDraw(stageId: string, input: ExecuteDrawRequest) {
      return (await draw(stageId, input)).result;
    },

    async activate(stageId: string, input: ExecuteDrawRequest, actor: Principal, requestId?: string) {
      const target = await loadStage(stageId);
      if (target.type === 'KNOCKOUT') {
        if ((await loadCategory(target.categoryId)).teamMatchFormat === 'RELAY') await tieRubbersFor(context.db, target.categoryId);
        const [configuration, category] = await Promise.all([
          loadConfiguration(target.categoryId),
          loadCategory(target.categoryId),
        ]);
        const result = await context.db.transaction(async (transaction) => {
          const locked = await transaction.select().from(stages).where(eq(stages.id, stageId)).for('update');
          const before = locked[0];
          if (before === undefined) fail('NOT_FOUND', 'Babak tidak ditemukan');
          const previous = await transaction.select().from(stages).where(and(eq(stages.categoryId, before.categoryId), eq(stages.sequence, before.sequence - 1))).limit(1);
          const status = unwrapDomain(transitionStage(before.status, { type: 'activate' }, {
            previousStageComplete: previous.length === 0 || previous[0]?.status === 'COMPLETED',
            configurationValid: true,
            allMatchesTerminal: false,
            hasCompletedMatches: false,
          }));
          const snapshot = freezeStageConfiguration(configuration);
          const changed = await transaction.update(stages).set({ status, configSnapshot: snapshot, activatedAt: context.now().toISOString(), updatedAt: context.now().toISOString() }).where(eq(stages.id, stageId)).returning();
          const after = changed[0];
          if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui babak');
          await transaction.update(tournamentCategories).set({ status: 'KNOCKOUT_STAGE', updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, before.categoryId));
          await writeAudit(context, transaction, actor, { action: 'ACTIVATE', entityType: 'STAGE', entityId: stageId, tournamentId: category.tournamentId, categoryId: before.categoryId, beforeState: before, afterState: after, requestId });
          return { stage: stageDto(after), draw: null };
        });
        await context.realtime.categoryChanged(target.categoryId);
        return result;
      }
      const planned = await draw(stageId, input);
      const result = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(stages).where(eq(stages.id, stageId)).for('update');
        const before = locked[0];
        if (before === undefined) fail('NOT_FOUND', 'Babak tidak ditemukan');
        const previous = await transaction.select().from(stages).where(and(eq(stages.categoryId, before.categoryId), eq(stages.sequence, before.sequence - 1))).limit(1);
        const status = unwrapDomain(transitionStage(before.status, { type: 'activate' }, {
          previousStageComplete: previous.length === 0 || previous[0]?.status === 'COMPLETED',
          configurationValid: true,
          allMatchesTerminal: false,
          hasCompletedMatches: false,
        }));
        const snapshot = freezeStageConfiguration(planned.configuration);
        const changed = await transaction.update(stages).set({ status, configSnapshot: snapshot, activatedAt: context.now().toISOString(), updatedAt: context.now().toISOString() }).where(eq(stages.id, stageId)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui babak');

        let matchNumber = 1;
        for (const drawnGroup of planned.result.groups) {
          const groupId = context.id();
          await transaction.insert(groups).values({ id: groupId, stageId, categoryId: before.categoryId, name: `Grup ${drawnGroup.name}`, displayOrder: drawnGroup.displayOrder });
          const memberships = drawnGroup.members.map((member) => ({ id: context.id(), groupId, teamId: member.teamId, stageId, categoryId: before.categoryId, position: member.position, assignmentMethod: member.assignmentMethod, assignedBy: actor.id }));
          await transaction.insert(groupMemberships).values(memberships);
          const fixtures = unwrapDomain(generateGroupFixtures(groupId, memberships.map((member) => ({ groupId, teamId: member.teamId, position: member.position, assignmentMethod: member.assignmentMethod })), { matchesPerOpponent: snapshot.groupStage.matchesPerOpponent }));
          if (fixtures.length > 0) {
            await insertFixtures(transaction, expandFixtures(fixtures.map((fixture) => ({
              id: context.id(),
              tournamentId: planned.category.tournamentId,
              categoryId: before.categoryId,
              stageId,
              groupId,
              roundNumber: fixture.roundNumber,
              roundLabel: `Putaran ${fixture.roundNumber}`,
              matchNumber: matchNumber++,
              homeTeamId: fixture.homeTeamId,
              awayTeamId: fixture.awayTeamId,
              scoringRulesSnapshot: snapshot.scoring,
            })), planned.rubbers, context.id));
          }
        }
        // Both orderings start round by round; a manual order is then the organiser's edit.
        await renumberGroupFixtures(transaction, stageId);
        await transaction.update(tournamentCategories).set({ status: 'GROUP_STAGE', updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, before.categoryId));
        await writeAudit(context, transaction, actor, { action: 'ACTIVATE', entityType: 'STAGE', entityId: stageId, tournamentId: planned.category.tournamentId, categoryId: before.categoryId, beforeState: before, afterState: after, requestId });
        return { stage: stageDto(after), draw: planned.result };
      });
      await context.realtime.categoryChanged(target.categoryId);
      return result;
    },

    async complete(stageId: string, actor: Principal, requestId?: string) {
      const target = await loadStage(stageId);
      const result = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(stages).where(eq(stages.id, stageId)).for('update');
        const before = locked[0];
        if (before === undefined) fail('NOT_FOUND', 'Babak tidak ditemukan');
        const matchRows = await transaction.select({ status: matches.status }).from(matches).where(eq(matches.stageId, stageId));
        const status = unwrapDomain(transitionStage(before.status, { type: 'complete' }, {
          previousStageComplete: true,
          configurationValid: true,
          allMatchesTerminal: matchRows.every((match) => match.status === 'COMPLETED' || match.status === 'CANCELLED'),
          hasCompletedMatches: matchRows.some((match) => match.status === 'COMPLETED'),
        }));
        const changed = await transaction.update(stages).set({ status, completedAt: context.now().toISOString(), updatedAt: context.now().toISOString() }).where(eq(stages.id, stageId)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui babak');
        const category = await loadCategory(before.categoryId);
        const laterStages = await transaction.select({ id: stages.id }).from(stages).where(and(eq(stages.categoryId, before.categoryId), sql`${stages.sequence} > ${before.sequence}`)).limit(1);
        if (laterStages.length === 0) {
          await transaction.update(tournamentCategories).set({ status: 'COMPLETED', updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, before.categoryId));
        }
        await writeAudit(context, transaction, actor, { action: 'COMPLETE', entityType: 'STAGE', entityId: stageId, tournamentId: category.tournamentId, categoryId: before.categoryId, beforeState: before, afterState: after, requestId });
        return stageDto(after);
      });
      await context.realtime.categoryChanged(target.categoryId);
      return result;
    },

    async reset(stageId: string, input: ResetStageRequest, actor: Principal, requestId?: string) {
      const target = await loadStage(stageId);
      const result = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(stages).where(eq(stages.id, stageId)).for('update');
        const before = locked[0];
        if (before === undefined) fail('NOT_FOUND', 'Babak tidak ditemukan');
        const others = await transaction.select({ sequence: stages.sequence, type: stages.type, status: stages.status }).from(stages).where(and(eq(stages.categoryId, before.categoryId), ne(stages.id, stageId)));
        // A later stage is drawn from this one's results, so it goes first.
        if (others.some((stage) => stage.sequence > before.sequence && stage.status !== 'PENDING')) fail('INVALID_STATE_TRANSITION', 'Reset dulu babak sesudahnya, baru babak ini');
        const matchRows = await transaction.select({ status: matches.status }).from(matches).where(eq(matches.stageId, stageId));
        const status = unwrapDomain(transitionStage(before.status, { type: 'reset', reason: input.reason, force: input.force }, {
          previousStageComplete: true,
          configurationValid: true,
          allMatchesTerminal: matchRows.every((match) => match.status === 'COMPLETED' || match.status === 'CANCELLED'),
          hasCompletedMatches: matchRows.some((match) => match.status === 'COMPLETED'),
        }));
        await transaction.delete(matches).where(eq(matches.stageId, stageId));
        await transaction.delete(groups).where(eq(groups.stageId, stageId));
        await transaction.delete(brackets).where(eq(brackets.stageId, stageId));
        const changed = await transaction.update(stages).set({ status, configSnapshot: null, activatedAt: null, completedAt: null, updatedAt: context.now().toISOString() }).where(eq(stages.id, stageId)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui babak');
        await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, before.categoryId));
        // Back to where the category was before this stage, so it can be edited and drawn again.
        const earlier = others.find((stage) => stage.status !== 'PENDING');
        const categoryStatus = earlier === undefined ? 'REGISTRATION' : earlier.type === 'GROUP' ? 'GROUP_STAGE' : 'KNOCKOUT_STAGE';
        await transaction.update(tournamentCategories).set({ status: categoryStatus, updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, before.categoryId));
        const category = await loadCategory(before.categoryId);
        await writeAudit(context, transaction, actor, { action: 'RESET', entityType: 'STAGE', entityId: stageId, tournamentId: category.tournamentId, categoryId: before.categoryId, beforeState: before, afterState: after, reason: input.reason, requestId });
        return stageDto(after);
      });
      await context.realtime.categoryChanged(target.categoryId);
      return result;
    },

    async groups(stageId: string) {
      await loadStage(stageId);
      const groupRows = await context.db.select().from(groups).where(eq(groups.stageId, stageId)).orderBy(asc(groups.displayOrder));
      const memberships = groupRows.length === 0 ? [] : await context.db.select().from(groupMemberships).where(inArray(groupMemberships.groupId, groupRows.map((group) => group.id))).orderBy(asc(groupMemberships.position));
      return groupRows.map((group) => ({
        id: group.id,
        stageId: group.stageId,
        name: group.name,
        displayOrder: group.displayOrder,
        status: group.status,
        memberships: memberships.filter((membership) => membership.groupId === group.id).map((membership) => ({ teamId: membership.teamId, position: membership.position, assignmentMethod: membership.assignmentMethod })),
      }));
    },

    async updateMemberships(groupId: string, input: UpdateGroupMembershipsRequest, actor: Principal, requestId?: string) {
      const group = await context.db.query.groups.findFirst({ where: (table, operators) => operators.eq(table.id, groupId) });
      if (group === undefined) fail('NOT_FOUND', 'Grup tidak ditemukan');
      const played = await context.db.select({ value: count() }).from(matches).where(and(eq(matches.groupId, groupId), ne(matches.status, 'SCHEDULED')));
      if ((played[0]?.value ?? 0) > 0) fail('INVALID_STATE_TRANSITION', 'Isi grup tidak bisa diubah setelah pertandingan grup dimulai');
      const [category, stage] = await Promise.all([loadCategory(group.categoryId), loadStage(group.stageId)]);
      const configuration = stage.configSnapshot === null ? await loadConfiguration(group.categoryId) : stage.configSnapshot as TournamentConfiguration;
      const rubbers = await tieRubbersFor(context.db, group.categoryId);
      await context.db.transaction(async (transaction) => {
        // Deleting a tie deletes its rubbers with it (parent_match_id cascades).
        await transaction.delete(matches).where(eq(matches.groupId, groupId));
        await transaction.delete(groupMemberships).where(eq(groupMemberships.groupId, groupId));
        const replacementMemberships = input.memberships.map((membership) => ({ id: context.id(), groupId, stageId: group.stageId, categoryId: group.categoryId, teamId: membership.teamId, position: membership.position, assignmentMethod: 'REPLACEMENT' as const, assignedBy: actor.id }));
        await transaction.insert(groupMemberships).values(replacementMemberships);
        const fixtures = unwrapDomain(generateGroupFixtures(groupId, replacementMemberships.map((membership) => ({ groupId, teamId: membership.teamId, position: membership.position, assignmentMethod: membership.assignmentMethod })), { matchesPerOpponent: configuration.groupStage.matchesPerOpponent }));
        const highest = await transaction.select({ value: max(matches.matchNumber) }).from(matches).where(eq(matches.categoryId, group.categoryId));
        let matchNumber = (highest[0]?.value ?? 0) + 1;
        if (fixtures.length > 0) await insertFixtures(transaction, expandFixtures(fixtures.map((fixture) => ({
          id: context.id(), tournamentId: category.tournamentId, categoryId: group.categoryId, stageId: group.stageId, groupId,
          roundNumber: fixture.roundNumber, roundLabel: `Putaran ${fixture.roundNumber}`, matchNumber: matchNumber++,
          homeTeamId: fixture.homeTeamId, awayTeamId: fixture.awayTeamId, scoringRulesSnapshot: configuration.scoring,
        })), rubbers, context.id));
        // Automatic order re-interleaves the regenerated group; a manual order keeps the
        // organiser's sequence and appends the new fixtures for them to place.
        if (configuration.groupStage.orderingMethod !== 'MANUAL') await renumberGroupFixtures(transaction, group.stageId);
        await writeAudit(context, transaction, actor, { action: 'UPDATE_MEMBERSHIPS', entityType: 'GROUP', entityId: groupId, tournamentId: category.tournamentId, categoryId: group.categoryId, afterState: input.memberships, reason: input.reason, requestId });
      });
      await context.realtime.categoryChanged(group.categoryId);
      return this.groups(group.stageId);
    },

    /** Sets the play order of a manually ordered group stage's fixtures. */
    async reorderFixtures(stageId: string, input: ReorderGroupFixturesRequest, actor: Principal, requestId?: string) {
      const stage = await loadStage(stageId);
      if (stage.type !== 'GROUP') fail('INVALID_STATE_TRANSITION', 'Urutan pertandingan hanya untuk fase grup');
      if (stage.status !== 'ACTIVE') fail('INVALID_STATE_TRANSITION', 'Aktifkan fase grup dulu; urutan disusun dari pertandingan yang sudah dibuat');
      const configuration = stage.configSnapshot as TournamentConfiguration | null;
      if (configuration?.groupStage.orderingMethod !== 'MANUAL') {
        fail('INVALID_STATE_TRANSITION', 'Urutan jadwal grup kategori ini "Otomatis". Ubah ke "Manual" di Format & aturan untuk menyusunnya sendiri.');
      }
      const category = await loadCategory(stage.categoryId);
      await context.db.transaction(async (transaction) => {
        await transaction.select({ id: stages.id }).from(stages).where(eq(stages.id, stageId)).for('update');
        const fixtures = await transaction.select({ id: matches.id }).from(matches).where(and(eq(matches.stageId, stageId), ne(matches.kind, 'RUBBER')));
        const known = new Set(fixtures.map((fixture) => fixture.id));
        if (input.matchIds.length !== known.size || input.matchIds.some((id) => !known.has(id))) {
          fail('VALIDATION_FAILED', 'Urutan harus memuat setiap pertandingan fase grup tepat sekali. Muat ulang lalu susun lagi.', { expected: known.size, received: input.matchIds.length });
        }
        await renumberGroupFixtures(transaction, stageId, input.matchIds);
        await writeAudit(context, transaction, actor, { action: 'REORDER_FIXTURES', entityType: 'STAGE', entityId: stageId, tournamentId: category.tournamentId, categoryId: stage.categoryId, afterState: input.matchIds, requestId });
      });
      await context.realtime.categoryChanged(stage.categoryId);
      return { reordered: input.matchIds.length };
    },

    async previewBracket(stageId: string, input: GenerateBracketRequest) {
      const planned = await bracketPlan(stageId, input);
      const firstRound = planned.bracket.slots.filter((slot) => slot.section === 'MAIN' && slot.roundNumber === 1).sort((left, right) => left.slotIndex - right.slotIndex);
      return {
        size: planned.sizing.size,
        roundCount: planned.sizing.roundCount,
        byeCount: planned.sizing.byeCount,
        firstRoundPairings: Array.from({ length: firstRound.length / 2 }, (_, index) => ({
          slotIndexA: firstRound[index * 2]?.slotIndex ?? index * 2 + 1,
          slotIndexB: firstRound[index * 2 + 1]?.slotIndex ?? index * 2 + 2,
          teamIdA: firstRound[index * 2]?.teamId ?? null,
          teamIdB: firstRound[index * 2 + 1]?.teamId ?? null,
        })),
        warnings: planned.placements.warnings,
      };
    },

    async generateBracket(stageId: string, input: GenerateBracketRequest, actor: Principal, requestId?: string) {
      const planned = await bracketPlan(stageId, input);
      if (planned.stage.status !== 'ACTIVE') fail('INVALID_BRACKET_STATE', 'Aktifkan babak gugur dulu sebelum membuat bagan');
      const existing = await context.db.select({ id: brackets.id }).from(brackets).where(eq(brackets.stageId, stageId)).limit(1);
      if (existing.length > 0) fail('DRAW_ALREADY_EXECUTED', 'Bagan untuk babak ini sudah ada');
      const bracketId = context.id();
      const roundIds = new Map(planned.bracket.rounds.map((round) => [bracketRoundKey(round), context.id()]));
      const slotIds = new Map(planned.bracket.slots.map((slot) => [slot.id, context.id()]));
      const records = bracketToPersistence(planned.bracket, { bracketId, stageId, categoryId: planned.stage.categoryId, seedingStrategy: planned.strategy, roundIds, slotIds });
      await context.db.transaction(async (transaction) => {
        await transaction.insert(brackets).values(records.bracket);
        await transaction.insert(bracketRounds).values([...records.rounds]);
        await transaction.insert(bracketSlots).values([...records.slots]);
        // Knockout numbering continues after the group stage, so "Partai #1" never
        // names two different matches of the same category.
        const numbered = await transaction.select({ value: max(matches.matchNumber) }).from(matches).where(eq(matches.categoryId, planned.stage.categoryId));
        let matchNumber = (numbered[0]?.value ?? 0) + 1;
        const matchRows: Array<typeof matches.$inferInsert> = [];
        for (let roundNumber = 1; roundNumber <= planned.bracket.roundCount; roundNumber += 1) {
          const sourceIds = matchSourceSlots(planned.bracket, roundNumber);
          for (const structuralSourceId of sourceIds) {
            const source = planned.bracket.slots.find((slot) => slot.id === structuralSourceId);
            const opponent = planned.bracket.slots.find((slot) => slot.section === source?.section && slot.roundNumber === roundNumber && slot.slotIndex === (source?.slotIndex ?? 0) + 1);
            if (source === undefined || opponent === undefined) continue;
            if (roundNumber === 1 && (source.teamId === null || opponent.teamId === null)) continue;
            // A later pairing fed by two empty positions (possible with manual placement)
            // is a bye too: its team already moved on, so there is nothing to play.
            if (source.isBye || opponent.isBye) continue;
            matchRows.push({
              id: context.id(),
              tournamentId: planned.category.tournamentId,
              categoryId: planned.stage.categoryId,
              stageId,
              bracketId,
              bracketSlotId: slotIds.get(structuralSourceId),
              roundNumber,
              roundLabel: planned.bracket.rounds.find((round) => round.section === source.section && round.roundNumber === roundNumber)?.name ?? `Babak ${roundNumber}`,
              matchNumber: matchNumber++,
              homeTeamId: source.teamId,
              awayTeamId: opponent.teamId,
              // Phase 12.1: a round-specific override, when one exists for this round
              // number, applied on top of the category default — then frozen exactly
              // like the default always was (ADR-004). `recomputeBracket` never
              // touches this field, so a later recompute cannot disturb it.
              scoringRulesSnapshot: resolveRoundScoring(planned.configuration.scoring, planned.configuration.knockout.roundOverrides, roundNumber),
            });
          }
        }
        // Every rubber of a later-round tie starts without squads, like its tie, and is
        // filled in by the same propagation that fills the tie.
        if (matchRows.length > 0) await insertFixtures(transaction, expandFixtures(matchRows, planned.rubbers, context.id));
        await transaction.update(tournamentCategories).set({ status: 'KNOCKOUT_STAGE', updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, planned.stage.categoryId));
        await writeAudit(context, transaction, actor, { action: 'GENERATE_BRACKET', entityType: 'BRACKET', entityId: bracketId, tournamentId: planned.category.tournamentId, categoryId: planned.stage.categoryId, afterState: { size: planned.bracket.size, strategy: planned.strategy }, requestId });
      });
      await context.realtime.categoryChanged(planned.stage.categoryId);
      return standings.bracket(planned.stage.categoryId);
    },

    async updateBracketSlot(id: string, input: UpdateBracketSlotRequest, actor: Principal, requestId?: string) {
      const rows = await context.db.select({ slot: bracketSlots, bracket: brackets }).from(bracketSlots).innerJoin(brackets, eq(bracketSlots.bracketId, brackets.id)).where(eq(bracketSlots.id, id)).limit(1);
      const found = rows[0];
      if (found === undefined) fail('NOT_FOUND', 'Posisi bagan tidak ditemukan');
      if ((await loadCategory(found.bracket.categoryId)).teamMatchFormat === 'RELAY') fail('INVALID_BRACKET_STATE', 'Posisi estafet dikunci setelah bagan dibuat; atur unggulan sebelum membuat bagan');
      if (found.bracket.seedingStrategy !== 'MANUAL') fail('INVALID_BRACKET_STATE', 'Posisi hanya bisa diatur di bagan manual');
      const played = await context.db.select({ value: count() }).from(matches).where(and(eq(matches.bracketId, found.bracket.id), ne(matches.status, 'SCHEDULED')));
      if ((played[0]?.value ?? 0) > 0) fail('DOWNSTREAM_MATCHES_PLAYED', 'Posisi bagan tidak bisa diubah setelah pertandingan dimulai');
      const category = await loadCategory(found.bracket.categoryId);
      await context.db.transaction(async (transaction) => {
        await transaction.update(bracketSlots).set({ teamId: input.teamId }).where(eq(bracketSlots.id, id));
        await writeAudit(context, transaction, actor, { action: 'UPDATE_SLOT', entityType: 'BRACKET_SLOT', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: found.slot, afterState: { ...found.slot, teamId: input.teamId }, reason: input.reason, requestId });
      });
      await context.realtime.categoryChanged(category.id);
      return standings.bracket(category.id);
    },

    async recomputeBracket(id: string, reason: string | undefined, actor: Principal, requestId?: string) {
      const bracketRows = await context.db.select().from(brackets).where(eq(brackets.id, id)).limit(1);
      const bracketRow = bracketRows[0];
      if (bracketRow === undefined) fail('NOT_FOUND', 'Bagan tidak ditemukan');
      // Generic recompute reads unlocked snapshots; relay results must only advance atomically.
      if ((await loadCategory(bracketRow.categoryId)).teamMatchFormat === 'RELAY') fail('INVALID_BRACKET_STATE', 'Bagan estafet mengikuti hasil pertandingan dan tidak dapat ditulis ulang');
      const [roundRows, slotRows, matchRows] = await Promise.all([
        context.db.select().from(bracketRounds).where(eq(bracketRounds.bracketId, id)),
        context.db.select().from(bracketSlots).where(eq(bracketSlots.bracketId, id)),
        context.db.select().from(matches).where(eq(matches.bracketId, id)).orderBy(asc(matches.roundNumber), asc(matches.matchNumber)),
      ]);
      const setRows = matchRows.length === 0 ? [] : await context.db.select().from(matchSets).where(inArray(matchSets.matchId, matchRows.map((match) => match.id)));
      const persisted = bracketFromPersistence(bracketRow, roundRows, slotRows);
      const empty = unwrapDomain(generateBracketStructure(bracketRow.size, { thirdPlaceMatch: bracketRow.thirdPlaceMatch }));
      const firstRound = persisted.slots.filter((slot) => slot.section === 'MAIN' && slot.roundNumber === 1);
      const placements: SeedPlacement[] = Array.from({ length: bracketRow.size }, (_, index) => {
        const slot = firstRound.find((candidate) => candidate.slotIndex === index + 1);
        return {
          slotIndex: index + 1,
          seedNumber: slot?.seedNumber ?? null,
          qualifier: slot?.teamId === null || slot?.teamId === undefined ? null : {
            teamId: slot.teamId,
            groupId: bracketRow.categoryId,
            groupRank: slot.seedNumber ?? index + 1,
            seed: slot.seedNumber ?? index + 1,
            viaBestThird: false,
          },
        };
      });
      const activated = unwrapDomain(activateBracket(empty, placements));
      const structuralByUuid = new Map(slotRows.map((slot) => [slot.id, slot.structuralKey]));
      const recomputed = unwrapDomain(rebuildBracket(
        activated,
        placements,
        matchRows.map((match) => {
          const structural = match.bracketSlotId === null ? undefined : structuralByUuid.get(match.bracketSlotId);
          if (structural === undefined) fail('INVALID_BRACKET_STATE', 'Pertandingan merujuk ke posisi bagan yang tidak dikenal');
          return { match: matchFromPersistence(match, setRows.filter((set) => set.matchId === match.id), structural), sourceSlotId: structural };
        }),
      ));
      const category = await loadCategory(bracketRow.categoryId);
      await context.db.transaction(async (transaction) => {
        for (const slot of recomputed.slots) {
          const databaseSlot = slotRows.find((row) => row.structuralKey === slot.id);
          if (databaseSlot !== undefined) await transaction.update(bracketSlots).set({ teamId: slot.teamId }).where(eq(bracketSlots.id, databaseSlot.id));
        }
        await writeAudit(context, transaction, actor, { action: 'RECOMPUTE', entityType: 'BRACKET', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: persisted, afterState: recomputed, reason, requestId });
      });
      await context.realtime.categoryChanged(category.id);
      return standings.bracket(category.id);
    },
  };
}

export type StageService = ReturnType<typeof createStageService>;
