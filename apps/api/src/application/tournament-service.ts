import { randomInt } from 'node:crypto';

import type {
  CreateCategoryRequest,
  CreateCourtRequest,
  CreateTournamentRequest,
  ListTournamentsQuery,
  OverrideConfigurationRequest,
  ReplaceConfigurationRequest,
  UpdateCategoryRequest,
  UpdateCourtRequest,
  UpdateTournamentRequest,
  ValidateCategoryRequest,
} from '@tournament/contracts';
import {
  auditLog,
  courts,
  externalLinks,
  matches,
  standingsSnapshots,
  stages,
  teams,
  tournamentCategories,
  tournamentConfigurations,
  tournaments,
} from '@tournament/database';
import type { Transaction } from '@tournament/database';
import {
  DEFAULT_EXAMPLE_CONFIGURATION,
  applyConfigurationChange,
  transitionCategory,
  transitionTournament,
  validateAgainstTeamCount,
  validateStructure,
  type TournamentConfiguration,
} from '@tournament/domain';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, max, ne, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';

/** Tournament statuses in which categories may still be added. */
export function acceptsCategories(status: typeof tournaments.$inferSelect['status']): boolean {
  return status === 'DRAFT' || status === 'REGISTRATION_OPEN';
}

function configurationDocuments(configuration: TournamentConfiguration) {
  return {
    format: configuration.format,
    groupStage: configuration.groupStage,
    qualification: configuration.qualification,
    knockout: configuration.knockout,
    scoring: configuration.scoring,
    standings: configuration.standings,
    draw: configuration.draw,
  };
}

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

function defaultForFormat(format: 'GROUP_KNOCKOUT' | 'SINGLE_ELIMINATION'): TournamentConfiguration {
  if (format === 'GROUP_KNOCKOUT') return DEFAULT_EXAMPLE_CONFIGURATION;
  return {
    ...DEFAULT_EXAMPLE_CONFIGURATION,
    format,
    groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
    qualification: {
      ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
      topNPerGroup: 1,
      includeBestThirds: false,
      bestThirdCount: 0,
    },
    knockout: { ...DEFAULT_EXAMPLE_CONFIGURATION.knockout, enabled: true },
  };
}

function tournamentSummary(row: typeof tournaments.$inferSelect) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    startDate: row.startDate,
    endDate: row.endDate,
    venue: row.venue,
    organizerName: row.organizerName,
    timezone: row.timezone,
  };
}

function categorySummary(row: typeof tournamentCategories.$inferSelect) {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    name: row.name,
    code: row.code,
    discipline: row.discipline,
    format: row.format,
    status: row.status,
    displayOrder: row.displayOrder,
  };
}

function formatSummary(configuration: TournamentConfiguration) {
  const cap = configuration.scoring.maxPoints === null ? '' : `, cap ${configuration.scoring.maxPoints}`;
  return {
    scoring: `Best of ${configuration.scoring.bestOf} to ${configuration.scoring.pointsToWin}, win by ${configuration.scoring.winBy}${cap}`,
    groupStage: configuration.groupStage.enabled
      ? `${configuration.groupStage.groupCount} groups, top ${configuration.qualification.topNPerGroup} advance`
      : null,
    knockout: configuration.knockout.enabled
      ? `${configuration.knockout.bracketSizePolicy.replaceAll('_', ' ').toLowerCase()} bracket`
      : null,
  };
}

export function createTournamentService(context: ApplicationContext) {
  async function loadTournament(id: string) {
    const row = await context.db.query.tournaments.findFirst({
      where: (table, operators) => operators.eq(table.id, id),
    });
    if (row === undefined) fail('NOT_FOUND', 'Tournament was not found', { id });
    return row;
  }

  async function loadCategory(id: string) {
    const row = await context.db.query.tournamentCategories.findFirst({
      where: (table, operators) => operators.eq(table.id, id),
    });
    if (row === undefined) fail('NOT_FOUND', 'Category was not found', { id });
    return row;
  }

  async function effectiveConfiguration(tournamentId: string, categoryId: string) {
    const rows = await context.db
      .select()
      .from(tournamentConfigurations)
      .where(
        and(
          eq(tournamentConfigurations.isCurrent, true),
          or(
            eq(tournamentConfigurations.categoryId, categoryId),
            and(eq(tournamentConfigurations.tournamentId, tournamentId), isNull(tournamentConfigurations.categoryId)),
          ),
        ),
      )
      .orderBy(asc(sql`${tournamentConfigurations.categoryId} is null`), desc(tournamentConfigurations.version))
      .limit(1);
    const row = rows[0];
    if (row === undefined) fail('NOT_FOUND', 'No effective configuration exists for the category');
    return configurationFromRow(row);
  }

  async function detail(row: typeof tournaments.$inferSelect, admin: boolean) {
    const [courtRows, categoryCounts] = await Promise.all([
      context.db.select().from(courts).where(and(eq(courts.tournamentId, row.id), isNull(courts.deletedAt))).orderBy(asc(courts.displayOrder)),
      context.db.select({ value: count() }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, row.id)),
    ]);
    const value = {
      ...tournamentSummary(row),
      description: row.description,
      publishedAt: toIsoStringOrNull(row.publishedAt),
      courts: courtRows.map((court) => ({ id: court.id, name: court.name, displayOrder: court.displayOrder, status: court.status })),
      categoryCount: categoryCounts[0]?.value ?? 0,
    };
    if (!admin) return value;
    const link = (await context.db.select({ externalId: externalLinks.externalId, lastSyncedAt: externalLinks.lastSyncedAt }).from(externalLinks).where(and(eq(externalLinks.entityType, 'EVENT'), eq(externalLinks.localId, row.id), eq(externalLinks.scopeId, row.communityId))).limit(1))[0];
    return {
      ...value,
      drawSeed: row.drawSeed,
      hasBeenReopened: row.hasBeenReopened,
      createdBy: row.createdBy,
      communityId: row.communityId,
      tms: link === undefined ? null : { eventId: Number(link.externalId), lastSyncedAt: toIsoString(link.lastSyncedAt) },
    };
  }

  async function categoryDetail(row: typeof tournamentCategories.$inferSelect, admin: boolean) {
    const [configuration, confirmed] = await Promise.all([
      effectiveConfiguration(row.tournamentId, row.id),
      context.db.select({ value: count() }).from(teams).where(and(eq(teams.categoryId, row.id), eq(teams.status, 'ACTIVE'))),
    ]);
    const activeStages = await context.db.select({ status: stages.status }).from(stages).where(and(eq(stages.categoryId, row.id), ne(stages.status, 'PENDING')));
    const base = {
      ...categorySummary(row),
      minTeams: row.minTeams,
      maxTeams: row.maxTeams,
      confirmedTeams: confirmed[0]?.value ?? 0,
      formatSummary: formatSummary(configuration),
    };
    return admin
      ? {
          ...base,
          configuration,
          configurationLockedSections: activeStages.length === 0 ? [] : ['groupStage', 'qualification', 'knockout', 'scoring', 'standings', 'draw'],
        }
      : base;
  }

  async function createConfigurationVersion(
    transaction: Parameters<Parameters<ApplicationContext['db']['transaction']>[0]>[0],
    tournamentId: string,
    categoryId: string | null,
    configuration: TournamentConfiguration,
  ) {
    const scope = categoryId === null
      ? and(eq(tournamentConfigurations.tournamentId, tournamentId), isNull(tournamentConfigurations.categoryId))
      : eq(tournamentConfigurations.categoryId, categoryId);
    const versions = await transaction.select({ highest: max(tournamentConfigurations.version) }).from(tournamentConfigurations).where(scope);
    const version = (versions[0]?.highest ?? 0) + 1;
    const now = context.now().toISOString();
    await transaction.update(tournamentConfigurations).set({ isCurrent: false, supersededAt: now }).where(and(scope, eq(tournamentConfigurations.isCurrent, true)));
    const rows = await transaction.insert(tournamentConfigurations).values({
      id: context.id(),
      tournamentId,
      categoryId,
      version,
      isCurrent: true,
      ...configurationDocuments({ ...configuration, version }),
    }).returning();
    const row = rows[0];
    if (row === undefined) fail('INTERNAL_ERROR', 'Configuration insert returned no row');
    return configurationFromRow(row);
  }

  const service = {
    async listTournaments(query: ListTournamentsQuery, publicOnly = false) {
      const filters = [
        ...(query.status === undefined ? [] : [eq(tournaments.status, query.status)]),
        ...(query.q === undefined ? [] : [ilike(tournaments.name, `%${query.q}%`)]),
        ...(publicOnly ? [isNotNull(tournaments.publishedAt)] : []),
        ...(query.communityId === undefined ? [] : [eq(tournaments.communityId, query.communityId)]),
      ];
      const rows = await context.db.select().from(tournaments).where(filters.length === 0 ? undefined : and(...filters)).orderBy(desc(tournaments.startDate), asc(tournaments.name));
      return rows.map(tournamentSummary);
    },

    async getTournamentById(id: string, admin = false) {
      return detail(await loadTournament(id), admin);
    },

    async getTournamentBySlug(slug: string) {
      const row = await context.db.query.tournaments.findFirst({
        where: (table, operators) => operators.and(operators.eq(table.slug, slug), operators.isNotNull(table.publishedAt)),
      });
      if (row === undefined) fail('NOT_FOUND', 'Published tournament was not found', { slug });
      return detail(row, false);
    },

    /**
     * Inserts a tournament (with its default configuration and audit row) inside the
     * caller's transaction. The caller publishes realtime changes after commit.
     */
    async insertTournament(transaction: Transaction, input: CreateTournamentRequest, actor: Principal, requestId?: string) {
      const id = context.id();
      const rows = await transaction.insert(tournaments).values({
          id,
          communityId: input.communityId,
          slug: input.slug,
          name: input.name,
          description: input.description,
          startDate: input.startDate,
          endDate: input.endDate,
          venue: input.venue,
          organizerName: input.organizerName,
          timezone: input.timezone,
          drawSeed: input.drawSeed ?? randomInt(0, 2_147_483_647),
          createdBy: actor.id,
      }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'Tournament insert returned no row');
      await createConfigurationVersion(transaction, id, null, DEFAULT_EXAMPLE_CONFIGURATION);
      await writeAudit(context, transaction, actor, { action: 'CREATE', entityType: 'TOURNAMENT', entityId: id, tournamentId: id, afterState: row, requestId });
      return row;
    },

    async createTournament(input: CreateTournamentRequest, actor: Principal, requestId?: string) {
      const created = await context.db.transaction(async (transaction) => detail(await service.insertTournament(transaction, input, actor, requestId), true));
      await context.realtime.tournamentChanged(created.id);
      return created;
    },

    async updateTournament(id: string, input: UpdateTournamentRequest, actor: Principal, requestId?: string) {
      const before = await loadTournament(id);
      if (before.status === 'COMPLETED') fail('TOURNAMENT_COMPLETED', 'Completed tournaments cannot be edited');
      const rows = await context.db.transaction(async (transaction) => {
        const changed = await transaction.update(tournaments).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(tournaments.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('NOT_FOUND', 'Tournament was not found');
        await writeAudit(context, transaction, actor, { action: 'UPDATE', entityType: 'TOURNAMENT', entityId: id, tournamentId: id, beforeState: before, afterState: after, requestId });
        return after;
      });
      await context.realtime.tournamentChanged(id);
      return detail(rows, true);
    },

    async deleteTournament(id: string) {
      const row = await loadTournament(id);
      if (row.status !== 'DRAFT') fail('INVALID_STATE_TRANSITION', 'Only a draft tournament can be deleted');
      await context.db.delete(tournaments).where(eq(tournaments.id, id));
      await context.realtime.tournamentChanged(id);
    },

    async transitionTournament(id: string, action: 'publish' | 'close-registration' | 'start' | 'complete' | 'cancel' | 'reopen', reason: string | undefined, actor: Principal, requestId?: string) {
      const changed = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(tournaments).where(eq(tournaments.id, id)).for('update');
        const before = locked[0];
        if (before === undefined) fail('NOT_FOUND', 'Tournament was not found');
        const categoryRows = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, id));
        const teamCounts = await transaction.select({ categoryId: teams.categoryId, value: count() }).from(teams).where(and(inArray(teams.categoryId, categoryRows.map((category) => category.id)), eq(teams.status, 'ACTIVE'))).groupBy(teams.categoryId);
        const countByCategory = new Map(teamCounts.map((item) => [item.categoryId, item.value]));
        const command = action === 'publish' ? { type: 'openRegistration' as const }
          : action === 'close-registration' ? { type: 'closeRegistration' as const }
          : action === 'start' ? { type: 'start' as const }
          : action === 'complete' ? { type: 'complete' as const }
          : action === 'cancel' ? { type: 'cancel' as const, reason: reason ?? '' }
          : { type: 'reopen' as const, reason: reason ?? '' };
        const status = unwrapDomain(transitionTournament(before.status, command, {
          categoryCount: categoryRows.length,
          allCategoriesComplete: categoryRows.every((category) => category.status === 'COMPLETED'),
          allCategoriesMeetMinimumTeams: categoryRows.every((category) => (countByCategory.get(category.id) ?? 0) >= category.minTeams),
        }));
        const changed = await transaction.update(tournaments).set({
          status,
          ...(action === 'publish' ? { publishedAt: context.now().toISOString() } : {}),
          ...(action === 'reopen' ? { hasBeenReopened: true } : {}),
          updatedAt: context.now().toISOString(),
        }).where(eq(tournaments.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Tournament update returned no row');
        if (action === 'publish') {
          for (const category of categoryRows) {
            if (category.status !== 'DRAFT') continue;
            const categoryStatus = unwrapDomain(transitionCategory(category.status, { type: 'openRegistration' }, {
              hasGroupStage: category.format === 'GROUP_KNOCKOUT',
              configurationValid: true,
              confirmedTeams: countByCategory.get(category.id) ?? 0,
              minTeams: category.minTeams,
              allGroupMatchesTerminal: false,
              qualificationResolved: false,
              championResolved: false,
            }));
            await transaction.update(tournamentCategories).set({ status: categoryStatus, updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, category.id));
          }
        }
        await writeAudit(context, transaction, actor, { action: action.toUpperCase().replace('-', '_'), entityType: 'TOURNAMENT', entityId: id, tournamentId: id, beforeState: before, afterState: after, reason, requestId });
        return detail(after, true);
      });
      await context.realtime.tournamentChanged(id);
      if (action === 'publish') {
        const categories = await context.db.select({ id: tournamentCategories.id }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, id));
        await Promise.all(categories.map((category) => context.realtime.categoryChanged(category.id)));
      }
      return changed;
    },

    async listCategories(tournamentId: string, admin = false) {
      await loadTournament(tournamentId);
      const rows = await context.db.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId)).orderBy(asc(tournamentCategories.displayOrder));
      return Promise.all(rows.map((row) => categoryDetail(row, admin)));
    },

    async getCategory(id: string, admin = false) {
      const category = await loadCategory(id);
      if (!admin) {
        const owner = await context.db.query.tournaments.findFirst({
          where: (table, operators) => operators.and(operators.eq(table.id, category.tournamentId), operators.isNotNull(table.publishedAt)),
        });
        if (owner === undefined) fail('NOT_FOUND', 'Published category was not found', { id });
      }
      return categoryDetail(category, admin);
    },

    /**
     * Inserts a category (with its configuration and audit row) inside the caller's
     * transaction. The caller checks the tournament still accepts categories and
     * publishes realtime changes after commit.
     */
    async insertCategory(transaction: Transaction, tournamentId: string, input: CreateCategoryRequest, actor: Principal, requestId?: string) {
      const configuration = input.configuration ?? defaultForFormat(input.format);
      unwrapDomain(validateStructure(configuration));
      const id = context.id();
      const inserted = await transaction.insert(tournamentCategories).values({
          id,
          tournamentId,
          name: input.name,
          code: input.code,
          discipline: input.discipline,
          format: input.format,
          minTeams: input.minTeams,
          maxTeams: input.maxTeams,
          displayOrder: input.displayOrder ?? 0,
      }).returning();
      const created = inserted[0];
      if (created === undefined) fail('INTERNAL_ERROR', 'Category insert returned no row');
      await createConfigurationVersion(transaction, tournamentId, id, configuration);
      await writeAudit(context, transaction, actor, { action: 'CREATE', entityType: 'CATEGORY', entityId: id, tournamentId, categoryId: id, afterState: created, requestId });
      return created;
    },

    async createCategory(tournamentId: string, input: CreateCategoryRequest, actor: Principal, requestId?: string) {
      const tournament = await loadTournament(tournamentId);
      if (!acceptsCategories(tournament.status)) fail('INVALID_STATE_TRANSITION', 'Categories can only be created before registration closes');
      const row = await context.db.transaction((transaction) => service.insertCategory(transaction, tournamentId, input, actor, requestId));
      await context.realtime.categoryChanged(row.id);
      return categoryDetail(row, true);
    },

    async updateCategory(id: string, input: UpdateCategoryRequest, actor: Principal, requestId?: string) {
      const before = await loadCategory(id);
      if (before.status !== 'DRAFT' && before.status !== 'REGISTRATION') fail('CONFIGURATION_LOCKED', 'Category structure is already locked');
      const rows = await context.db.transaction(async (transaction) => {
        const changed = await transaction.update(tournamentCategories).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('NOT_FOUND', 'Category was not found');
        await writeAudit(context, transaction, actor, { action: 'UPDATE', entityType: 'CATEGORY', entityId: id, tournamentId: before.tournamentId, categoryId: id, beforeState: before, afterState: after, requestId });
        return after;
      });
      await context.realtime.categoryChanged(id);
      return categoryDetail(rows, true);
    },

    async deleteCategory(id: string) {
      const row = await loadCategory(id);
      if (row.status !== 'DRAFT') fail('INVALID_STATE_TRANSITION', 'Only a draft category can be deleted');
      await context.db.delete(tournamentCategories).where(eq(tournamentCategories.id, id));
      await context.realtime.tournamentChanged(row.tournamentId);
    },

    async validateCategory(id: string, input: ValidateCategoryRequest) {
      const category = await loadCategory(id);
      const configuration = input.configuration ?? await effectiveConfiguration(category.tournamentId, id);
      const teamCount = input.teamCount ?? Number((await context.db.select({ value: count() }).from(teams).where(and(eq(teams.categoryId, id), eq(teams.status, 'ACTIVE'))))[0]?.value ?? 0);
      const structure = validateStructure(configuration);
      if (!structure.ok) return { valid: false, plan: null, errors: [{ field: 'configuration', message: structure.error.message }], warnings: [] };
      const plan = validateAgainstTeamCount(configuration, teamCount);
      if (!plan.ok) return { valid: false, plan: null, errors: [{ field: 'teamCount', message: plan.error.message }], warnings: [] };
      return { valid: true, plan: plan.value, errors: [], warnings: [] };
    },

    async getConfiguration(id: string) {
      const category = await loadCategory(id);
      return effectiveConfiguration(category.tournamentId, id);
    },

    async listConfigurationVersions(id: string) {
      await loadCategory(id);
      const rows = await context.db.select().from(tournamentConfigurations).where(eq(tournamentConfigurations.categoryId, id)).orderBy(desc(tournamentConfigurations.version));
      return rows.map(configurationFromRow);
    },

    async replaceConfiguration(id: string, input: ReplaceConfigurationRequest | OverrideConfigurationRequest, actor: Principal, override: boolean, requestId?: string) {
      const category = await loadCategory(id);
      unwrapDomain(validateStructure(input.configuration));
      const reason = 'reason' in input ? input.reason : undefined;
      const [current, stageRows, tournament] = await Promise.all([
        effectiveConfiguration(category.tournamentId, id),
        context.db.select({ type: stages.type, status: stages.status }).from(stages).where(eq(stages.categoryId, id)),
        loadTournament(category.tournamentId),
      ]);
      const sectionNames = ['groupStage', 'qualification', 'knockout', 'scoring', 'standings', 'draw'] as const;
      const changedSections = sectionNames.filter(
        (section) => JSON.stringify(current[section]) !== JSON.stringify(input.configuration[section]),
      );
      const accepted = unwrapDomain(applyConfigurationChange(
        current,
        {
          sections: changedSections,
          next: input.configuration,
          ...(override && reason !== undefined ? { overrideReason: reason } : {}),
        },
        { stages: stageRows, tournamentCompleted: tournament.status === 'COMPLETED' },
      ));
      const created = await context.db.transaction(async (transaction) => {
        const created = await createConfigurationVersion(transaction, category.tournamentId, id, accepted);
        if (override) await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, id));
        await writeAudit(context, transaction, actor, { action: override ? 'OVERRIDE_CONFIGURATION' : 'REPLACE_CONFIGURATION', entityType: 'CATEGORY', entityId: id, tournamentId: category.tournamentId, categoryId: id, afterState: created, reason, requestId });
        return created;
      });
      await context.realtime.categoryChanged(id);
      return created;
    },

    defaults() {
      return DEFAULT_EXAMPLE_CONFIGURATION;
    },

    async listCourts(tournamentId: string) {
      await loadTournament(tournamentId);
      return context.db.select({ id: courts.id, name: courts.name, displayOrder: courts.displayOrder, status: courts.status }).from(courts).where(and(eq(courts.tournamentId, tournamentId), isNull(courts.deletedAt))).orderBy(asc(courts.displayOrder));
    },

    async createCourt(tournamentId: string, input: CreateCourtRequest) {
      await loadTournament(tournamentId);
      const rows = await context.db.insert(courts).values({ id: context.id(), tournamentId, name: input.name, displayOrder: input.displayOrder ?? 0 }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'Court insert returned no row');
      await context.realtime.tournamentChanged(tournamentId);
      return { id: row.id, name: row.name, displayOrder: row.displayOrder, status: row.status };
    },

    async updateCourt(id: string, input: UpdateCourtRequest) {
      const rows = await context.db.update(courts).set({ ...input, updatedAt: context.now().toISOString() }).where(and(eq(courts.id, id), isNull(courts.deletedAt))).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Court was not found');
      await context.realtime.tournamentChanged(row.tournamentId);
      return { id: row.id, name: row.name, displayOrder: row.displayOrder, status: row.status };
    },

    async deleteCourt(id: string) {
      const referenced = await context.db.select({ value: count() }).from(matches).where(and(eq(matches.courtId, id), inArray(matches.status, ['SCHEDULED', 'READY', 'IN_PROGRESS'])));
      if ((referenced[0]?.value ?? 0) > 0) fail('COURT_OCCUPIED', 'Court is referenced by a non-terminal match');
      const rows = await context.db.update(courts).set({ deletedAt: context.now().toISOString() }).where(and(eq(courts.id, id), isNull(courts.deletedAt))).returning({ id: courts.id, tournamentId: courts.tournamentId });
      if (rows.length === 0) fail('NOT_FOUND', 'Court was not found');
      await context.realtime.tournamentChanged(rows[0]!.tournamentId);
    },

    async audit(query: { tournamentId?: string; entityType?: string; entityId?: string; actorId?: string; from?: string; to?: string }) {
      const filters = [
        ...(query.tournamentId === undefined ? [] : [eq(auditLog.tournamentId, query.tournamentId)]),
        ...(query.entityType === undefined ? [] : [eq(auditLog.entityType, query.entityType)]),
        ...(query.entityId === undefined ? [] : [eq(auditLog.entityId, query.entityId)]),
        ...(query.actorId === undefined ? [] : [eq(auditLog.actorId, query.actorId)]),
        ...(query.from === undefined ? [] : [gte(auditLog.occurredAt, query.from)]),
        ...(query.to === undefined ? [] : [lte(auditLog.occurredAt, query.to)]),
      ];
      return context.db.select().from(auditLog).where(filters.length === 0 ? undefined : and(...filters)).orderBy(desc(auditLog.occurredAt));
    },
  };
  return service;
}

export type TournamentService = ReturnType<typeof createTournamentService>;

