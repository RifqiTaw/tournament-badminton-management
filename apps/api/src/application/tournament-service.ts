import { randomInt } from 'node:crypto';

import { tournamentConfigurationSchema } from '@tournament/contracts';
import type {
  ApplyScoringResult,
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
  bracketSlots,
  brackets,
  courts,
  externalLinks,
  groupMemberships,
  groups,
  matches,
  registrations,
  standingsSnapshots,
  stages,
  teamRosterMembers,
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
  validateRelayConfiguration,
  validateStructure,
  validateTieRubbers,
  type TieRubberDefinition,
  type TournamentConfiguration,
} from '@tournament/domain';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, max, ne, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { renumberGroupFixtures } from './group-fixture-order.js';
import { refreshImportedRules } from './schedule-import/imported-rules.js';
import { writeAudit } from './persistence.js';
import { relayMinimumSquad } from './team-tie.js';

/** A new squad size range must suit the category's format and every squad already registered. */
async function assertSquadsFit(transaction: Transaction, category: typeof tournamentCategories.$inferSelect, input: UpdateCategoryRequest) {
  const min = input.rosterSize ?? category.rosterSize ?? 1;
  const max = input.rosterMaxSize === undefined ? category.rosterMaxSize : input.rosterMaxSize;
  if (max !== null && max < min) fail('VALIDATION_FAILED', 'Maksimal pemain per tim tidak boleh kurang dari minimalnya');
  if (category.teamMatchFormat === 'RELAY' && min < 2) fail('VALIDATION_FAILED', 'Estafet membutuhkan minimal dua pemain per skuad');
  const squads = await transaction
    .select({ name: teams.displayName, size: count(teamRosterMembers.id) })
    .from(teams)
    .leftJoin(teamRosterMembers, eq(teamRosterMembers.teamId, teams.id))
    .where(and(eq(teams.categoryId, category.id), eq(teams.status, 'ACTIVE')))
    .groupBy(teams.id, teams.displayName);
  const outside = squads.find((squad) => Number(squad.size) < min || (max !== null && Number(squad.size) > max));
  if (outside !== undefined) fail('VALIDATION_FAILED', `Skuad "${outside.name}" berisi ${Number(outside.size)} pemain, di luar batas baru`);
}

/** Tournament statuses in which categories may still be added. */
/** Key order differs between stored JSON and a request, so values are compared canonically. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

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

export function configurationFromRow(row: typeof tournamentConfigurations.$inferSelect): TournamentConfiguration {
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

/** A category's current configuration, or the tournament's when it has none of its own. */
export async function loadEffectiveConfiguration(db: ApplicationContext['db'] | Transaction, tournamentId: string, categoryId: string) {
  const rows = await db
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
  if (row === undefined) fail('NOT_FOUND', 'Kategori ini belum punya pengaturan');
  return configurationFromRow(row);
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
    competitionMode: row.competitionMode,
    format: row.format,
    status: row.status,
    displayOrder: row.displayOrder,
  };
}

const BRACKET_SIZE_TEXT: Record<TournamentConfiguration['knockout']['bracketSizePolicy'], string> = {
  NEXT_POWER_OF_TWO: 'bagan dibulatkan ke 2/4/8/16',
  EXACT: 'bagan harus pas 2/4/8/16',
  PRELIMINARY_ROUND: 'bagan dengan babak penyisihan',
};

/** The rules in force, worded for organisers and the public (Indonesian). */
function formatSummary(configuration: TournamentConfiguration) {
  const { scoring, groupStage, qualification, knockout } = configuration;
  const cap = scoring.maxPoints === null ? '' : `, maks ${scoring.maxPoints}`;
  return {
    scoring: `Best of ${scoring.bestOf}, gim sampai ${scoring.pointsToWin} poin, selisih ${scoring.winBy}${cap}`,
    groupStage: groupStage.enabled
      ? `${groupStage.groupCount} grup${knockout.enabled ? `, ${qualification.topNPerGroup} teratas lolos` : ', juara dari klasemen'}`
      : null,
    knockout: knockout.enabled
      ? `${BRACKET_SIZE_TEXT[knockout.bracketSizePolicy]}${knockout.thirdPlaceMatch ? ', ada perebutan juara 3' : ''}`
      : null,
  };
}

export function createTournamentService(context: ApplicationContext) {
  async function loadTournament(id: string) {
    const row = await context.db.query.tournaments.findFirst({
      where: (table, operators) => operators.eq(table.id, id),
    });
    if (row === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan', { id });
    return row;
  }

  async function loadCategory(id: string) {
    const row = await context.db.query.tournamentCategories.findFirst({
      where: (table, operators) => operators.eq(table.id, id),
    });
    if (row === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan', { id });
    return row;
  }

  const effectiveConfiguration = (tournamentId: string, categoryId: string) =>
    loadEffectiveConfiguration(context.db, tournamentId, categoryId);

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
      matchDurationMinutes: row.matchDurationMinutes,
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
      rosterSize: row.rosterSize,
      rosterMaxSize: row.rosterMaxSize,
      teamMatchFormat: row.teamMatchFormat,
      relayCheckpoints: row.relayCheckpoints,
      relaySegments: row.relaySegments as TieRubberDefinition[] | null,
      tieRubbers: row.tieRubbers as TieRubberDefinition[] | null,
      scheduleSource: row.scheduleSource as 'APP' | 'IMPORT',
      confirmedTeams: confirmed[0]?.value ?? 0,
      formatSummary: { ...formatSummary(configuration), ...(row.teamMatchFormat === 'RELAY' ? { scoring: 'Estafet: ' + (row.relayCheckpoints?.join(' / ') ?? 'checkpoint belum diatur') } : {}) },
    };
    return admin
      ? {
          ...base,
          formatChosen: row.formatChosen,
          configuration,
          // An imported schedule has no draw, groups or bracket of its own here; only the
          // rules its matches are scored and ranked by stay editable.
          configurationLockedSections: row.scheduleSource === 'IMPORT'
            ? ['groupStage', 'qualification', 'knockout', 'draw']
            : activeStages.length === 0 ? [] : ['groupStage', 'qualification', 'knockout', 'scoring', 'standings', 'draw'],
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
    if (row === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan pengaturan');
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
      if (row === undefined) fail('NOT_FOUND', 'Turnamen yang dipublikasikan tidak ditemukan', { slug });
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
      if (row === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan turnamen');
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
      if (before.status === 'COMPLETED') fail('TOURNAMENT_COMPLETED', 'Turnamen yang sudah selesai tidak bisa diubah');
      const rows = await context.db.transaction(async (transaction) => {
        const changed = await transaction.update(tournaments).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(tournaments.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
        await writeAudit(context, transaction, actor, { action: 'UPDATE', entityType: 'TOURNAMENT', entityId: id, tournamentId: id, beforeState: before, afterState: after, requestId });
        return after;
      });
      await context.realtime.tournamentChanged(id);
      return detail(rows, true);
    },

    async deleteTournament(id: string) {
      const row = await loadTournament(id);
      if (row.status !== 'DRAFT') fail('INVALID_STATE_TRANSITION', 'Hanya turnamen berstatus draf yang bisa dihapus');
      await context.db.delete(tournaments).where(eq(tournaments.id, id));
      await context.realtime.tournamentChanged(id);
    },

    /**
     * "Hapus permanen": a CANCELLED tournament and everything in it. Cancelling first
     * is the deliberate step; this is the second. The matches go first, explicitly, so
     * their references to courts, teams and bracket slots never block the cascade.
     */
    async purgeTournament(id: string, reason: string, actor: Principal, requestId?: string) {
      await loadTournament(id);
      await context.db.transaction(async (transaction) => {
        const [locked] = await transaction.select().from(tournaments).where(eq(tournaments.id, id)).for('update');
        if (locked === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
        if (locked.status !== 'CANCELLED') fail('INVALID_STATE_TRANSITION', 'Hanya turnamen yang sudah dibatalkan yang bisa dihapus permanen. Batalkan turnamennya dulu.');
        const [categoryCount, teamCount, matchCount] = await Promise.all([
          transaction.select({ value: count() }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, id)),
          transaction.select({ value: count() }).from(teams).innerJoin(tournamentCategories, eq(tournamentCategories.id, teams.categoryId)).where(eq(tournamentCategories.tournamentId, id)),
          transaction.select({ value: count() }).from(matches).where(eq(matches.tournamentId, id)),
        ]);
        await writeAudit(context, transaction, actor, {
          action: 'PURGE',
          entityType: 'TOURNAMENT',
          entityId: id,
          tournamentId: id,
          beforeState: { name: locked.name, slug: locked.slug, status: locked.status, categories: categoryCount[0]?.value ?? 0, teams: teamCount[0]?.value ?? 0, matches: matchCount[0]?.value ?? 0 },
          reason,
          requestId,
        });
        // Rows that point at teams, courts or each other with RESTRICT would block the
        // cascade depending on the order the database visits them: clear them first.
        const categoryIds = (await transaction.select({ id: tournamentCategories.id }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, id))).map((category) => category.id);
        await transaction.delete(matches).where(eq(matches.tournamentId, id));
        if (categoryIds.length > 0) {
          await transaction.update(bracketSlots).set({ feedsIntoSlotId: null }).where(inArray(bracketSlots.categoryId, categoryIds));
          await transaction.delete(bracketSlots).where(inArray(bracketSlots.categoryId, categoryIds));
          await transaction.delete(brackets).where(inArray(brackets.categoryId, categoryIds));
          await transaction.delete(groupMemberships).where(inArray(groupMemberships.categoryId, categoryIds));
          await transaction.delete(groups).where(inArray(groups.categoryId, categoryIds));
          await transaction.delete(registrations).where(inArray(registrations.categoryId, categoryIds));
        }
        await transaction.delete(tournaments).where(eq(tournaments.id, id));
      });
      await context.realtime.tournamentChanged(id);
    },

    async transitionTournament(id: string, action: 'publish' | 'close-registration' | 'start' | 'complete' | 'cancel' | 'reopen', reason: string | undefined, actor: Principal, requestId?: string) {
      const changed = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(tournaments).where(eq(tournaments.id, id)).for('update');
        const before = locked[0];
        if (before === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
        const categoryRows = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, id));
        const teamCounts = await transaction.select({ categoryId: teams.categoryId, value: count() }).from(teams).where(and(inArray(teams.categoryId, categoryRows.map((category) => category.id)), eq(teams.status, 'ACTIVE'))).groupBy(teams.categoryId);
        const countByCategory = new Map(teamCounts.map((item) => [item.categoryId, item.value]));
        const command = action === 'publish' ? { type: 'openRegistration' as const }
          : action === 'close-registration' ? { type: 'closeRegistration' as const }
          : action === 'start' ? { type: 'start' as const }
          : action === 'complete' ? { type: 'complete' as const }
          : action === 'cancel' ? { type: 'cancel' as const, reason: reason ?? '' }
          : { type: 'reopen' as const, reason: reason ?? '' };
        // An imported order of play has no stage to close in this app (draws and standings
        // live in Tournament Planner), so such a category is over once its matches are.
        const finishedImports: string[] = [];
        if (action === 'complete' && before.status === 'IN_PROGRESS') {
          const imported = categoryRows.filter((category) => category.scheduleSource === 'IMPORT' && category.status !== 'COMPLETED');
          const tallies = imported.length === 0 ? [] : await transaction
            .select({ categoryId: matches.categoryId, status: matches.status, value: count() })
            .from(matches)
            .where(inArray(matches.categoryId, imported.map((category) => category.id)))
            .groupBy(matches.categoryId, matches.status);
          const unfinished: string[] = [];
          for (const category of imported) {
            const own = tallies.filter((tally) => tally.categoryId === category.id);
            const open = own.reduce((total, tally) => total + (tally.status === 'COMPLETED' || tally.status === 'CANCELLED' ? 0 : tally.value), 0);
            if (open > 0) unfinished.push(`${category.name} (${open} partai)`);
            else if (own.length > 0) finishedImports.push(category.id);
          }
          if (unfinished.length > 0) fail('INVALID_STATE_TRANSITION', `Masih ada partai yang belum selesai: ${unfinished.join(', ')}`);
        }
        const status = unwrapDomain(transitionTournament(before.status, command, {
          categoryCount: categoryRows.length,
          allCategoriesComplete: categoryRows.every((category) => category.status === 'COMPLETED' || finishedImports.includes(category.id)),
          allCategoriesMeetMinimumTeams: categoryRows.every((category) => (countByCategory.get(category.id) ?? 0) >= category.minTeams),
        }));
        const changed = await transaction.update(tournaments).set({
          status,
          ...(action === 'publish' ? { publishedAt: context.now().toISOString() } : {}),
          ...(action === 'reopen' ? { hasBeenReopened: true } : {}),
          updatedAt: context.now().toISOString(),
        }).where(eq(tournaments.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Gagal memperbarui turnamen');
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
        if (finishedImports.length > 0) {
          await transaction.update(tournamentCategories).set({ status: 'COMPLETED', updatedAt: context.now().toISOString() }).where(inArray(tournamentCategories.id, finishedImports));
        }
        // A reopened tournament takes new files again, so its imported categories open up too.
        const reopened = action === 'reopen' ? categoryRows.filter((category) => category.scheduleSource === 'IMPORT' && category.status === 'COMPLETED') : [];
        if (reopened.length > 0) {
          await transaction.update(tournamentCategories).set({ status: 'REGISTRATION', updatedAt: context.now().toISOString() }).where(inArray(tournamentCategories.id, reopened.map((category) => category.id)));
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
        if (owner === undefined) fail('NOT_FOUND', 'Kategori yang dipublikasikan tidak ditemukan', { id });
      }
      return categoryDetail(category, admin);
    },

    /**
     * Inserts a category (with its configuration and audit row) inside the caller's
     * transaction. The caller checks the tournament still accepts categories and
     * publishes realtime changes after commit.
     */
    async insertCategory(transaction: Transaction, tournamentId: string, input: CreateCategoryRequest, actor: Principal, requestId?: string) {
      // Without a format the category gets a placeholder configuration and stays
      // unchosen: the draw is refused until the organiser saves a format.
      const formatChosen = input.format !== undefined || input.configuration !== undefined;
      const configuration = input.configuration ?? defaultForFormat(input.format ?? 'GROUP_KNOCKOUT');
      unwrapDomain(validateStructure(configuration));
      const id = context.id();
      const inserted = await transaction.insert(tournamentCategories).values({
          id,
          tournamentId,
          name: input.name,
          code: input.code,
          discipline: input.discipline,
          competitionMode: input.competitionMode,
          rosterSize: input.rosterSize ?? null,
          rosterMaxSize: input.rosterMaxSize ?? null,
          teamMatchFormat: input.competitionMode === 'TEAM' ? input.teamMatchFormat ?? 'NORMAL' : null,
          tieRubbers: input.tieRubbers ?? null,
          relayCheckpoints: input.relayCheckpoints ?? null,
          relaySegments: input.relaySegments ?? null,
          format: configuration.format,
          formatChosen,
          minTeams: input.minTeams,
          maxTeams: input.maxTeams,
          displayOrder: input.displayOrder ?? 0,
      }).returning();
      const created = inserted[0];
      if (created === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan kategori');
      await createConfigurationVersion(transaction, tournamentId, id, configuration);
      await writeAudit(context, transaction, actor, { action: 'CREATE', entityType: 'CATEGORY', entityId: id, tournamentId, categoryId: id, afterState: created, requestId });
      return created;
    },

    async createCategory(tournamentId: string, input: CreateCategoryRequest, actor: Principal, requestId?: string) {
      const tournament = await loadTournament(tournamentId);
      if (!acceptsCategories(tournament.status)) fail('INVALID_STATE_TRANSITION', 'Kategori hanya bisa dibuat sebelum pendaftaran ditutup');
      const row = await context.db.transaction((transaction) => service.insertCategory(transaction, tournamentId, input, actor, requestId));
      await context.realtime.categoryChanged(row.id);
      return categoryDetail(row, true);
    },

    async updateCategory(id: string, input: UpdateCategoryRequest, actor: Principal, requestId?: string) {
      const before = await loadCategory(id);
      if (before.status !== 'DRAFT' && before.status !== 'REGISTRATION') fail('CONFIGURATION_LOCKED', 'Data kategori sudah terkunci karena undian sudah dilakukan');
      if (input.relayCheckpoints !== undefined && before.teamMatchFormat !== 'RELAY') fail('VALIDATION_FAILED', 'Checkpoint hanya untuk estafet');
      if (input.relaySegments !== undefined && before.teamMatchFormat !== 'RELAY') fail('VALIDATION_FAILED', 'Jenis segmen hanya untuk estafet');
      if (input.relayCheckpoints !== undefined || input.relaySegments !== undefined) {
        // Checked as they will be together: there is one segment kind per checkpoint.
        const checkpoints = input.relayCheckpoints ?? before.relayCheckpoints;
        const segments = input.relaySegments === undefined ? before.relaySegments as TieRubberDefinition[] | null : input.relaySegments;
        if (checkpoints !== null) unwrapDomain(validateRelayConfiguration({ checkpoints, ...(segments === null ? {} : { segments }) }));
        else if (segments !== null) fail('VALIDATION_FAILED', 'Isi checkpoint estafet dulu');
      }
      if (before.teamMatchFormat === 'RELAY' && (input.rosterSize !== undefined || input.relaySegments !== undefined)) {
        // The squad size and the segments are checked as they will be together, like the checkpoints above.
        const segments = input.relaySegments === undefined ? before.relaySegments as TieRubberDefinition[] | null : input.relaySegments;
        if ((input.rosterSize ?? before.rosterSize ?? 0) < relayMinimumSquad(segments)) fail('INVALID_CONFIGURATION', 'Segmen tiga lawan tiga membutuhkan minimal tiga pemain per skuad');
      }
      if (input.tieRubbers !== undefined && before.teamMatchFormat !== 'NORMAL') fail('VALIDATION_FAILED', 'Susunan partai hanya untuk kategori beregu format normal');
      if (input.tieRubbers !== undefined) unwrapDomain(validateTieRubbers(input.tieRubbers));
      const resizing = input.rosterSize !== undefined || input.rosterMaxSize !== undefined;
      if (resizing && before.competitionMode !== 'TEAM') fail('VALIDATION_FAILED', 'Jumlah pemain per tim hanya untuk kategori beregu');
      const rows = await context.db.transaction(async (transaction) => {
        const [locked] = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, id)).for('update');
        if (!locked || !['DRAFT', 'REGISTRATION'].includes(locked.status)) fail('CONFIGURATION_LOCKED', 'Data kategori sudah terkunci');
        if (resizing) await assertSquadsFit(transaction, locked, input);
        const changed = await transaction.update(tournamentCategories).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
        await writeAudit(context, transaction, actor, { action: 'UPDATE', entityType: 'CATEGORY', entityId: id, tournamentId: before.tournamentId, categoryId: id, beforeState: before, afterState: after, requestId });
        return after;
      });
      await context.realtime.categoryChanged(id);
      return categoryDetail(rows, true);
    },

    async deleteCategory(id: string) {
      const row = await loadCategory(id);
      if (row.status !== 'DRAFT') fail('INVALID_STATE_TRANSITION', 'Hanya kategori berstatus draf yang bisa dihapus');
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
      // The format decides which stages exist. It can change only while no stage has
      // started; a stage plan made for the old format is then discarded and rebuilt.
      const structureChanged = current.format !== input.configuration.format
        || current.groupStage.enabled !== input.configuration.groupStage.enabled
        || current.knockout.enabled !== input.configuration.knockout.enabled;
      if (structureChanged && stageRows.some((stage) => stage.status !== 'PENDING')) {
        fail('CONFIGURATION_LOCKED', 'Format tidak bisa diubah setelah babak pertama dimulai');
      }
      const sectionNames = ['groupStage', 'qualification', 'knockout', 'scoring', 'standings', 'draw'] as const;
      // The group play order is a scheduling choice, not a competition rule: it may
      // change while the group stage runs, so it never counts as editing a locked section.
      const comparable = (configuration: TournamentConfiguration, section: (typeof sectionNames)[number]) =>
        JSON.stringify(canonical(section === 'groupStage' ? { ...configuration.groupStage, orderingMethod: null } : configuration[section]));
      const changedSections = sectionNames.filter(
        (section) => comparable(current, section) !== comparable(input.configuration, section),
      );
      const orderingChanged = current.groupStage.orderingMethod !== input.configuration.groupStage.orderingMethod;
      const accepted = unwrapDomain(applyConfigurationChange(
        current,
        {
          sections: changedSections,
          next: input.configuration,
          ...(override && reason !== undefined ? { overrideReason: reason } : {}),
        },
        { stages: stageRows, tournamentCompleted: tournament.status === 'COMPLETED' },
      ));
      const refreshed: string[] = [];
      const created = await context.db.transaction(async (transaction) => {
        const created = await createConfigurationVersion(transaction, category.tournamentId, id, accepted);
        // Imported matches not started yet play by the rules just saved.
        if (category.scheduleSource === 'IMPORT') refreshed.push(...await refreshImportedRules(transaction, id, accepted, context.now().toISOString()));
        if (structureChanged) await transaction.delete(stages).where(and(eq(stages.categoryId, id), eq(stages.status, 'PENDING')));
        if (!category.formatChosen || category.format !== accepted.format) {
          await transaction.update(tournamentCategories).set({ format: accepted.format, formatChosen: true, updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, id));
        }
        if (override) await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, id));
        if (orderingChanged) {
          // A running group stage reads its frozen snapshot, so the new play order goes
          // there too; switching back to automatic re-interleaves the rounds at once.
          const running = await transaction.select({ id: stages.id, snapshot: stages.configSnapshot }).from(stages)
            .where(and(eq(stages.categoryId, id), eq(stages.type, 'GROUP'), eq(stages.status, 'ACTIVE')));
          for (const stage of running) {
            if (stage.snapshot === null) continue;
            const snapshot = stage.snapshot as TournamentConfiguration;
            await transaction.update(stages).set({
              configSnapshot: { ...snapshot, groupStage: { ...snapshot.groupStage, orderingMethod: accepted.groupStage.orderingMethod } },
              updatedAt: context.now().toISOString(),
            }).where(eq(stages.id, stage.id));
            if (accepted.groupStage.orderingMethod !== 'MANUAL') await renumberGroupFixtures(transaction, stage.id, context.now().toISOString());
          }
        }
        await writeAudit(context, transaction, actor, { action: override ? 'OVERRIDE_CONFIGURATION' : 'REPLACE_CONFIGURATION', entityType: 'CATEGORY', entityId: id, tournamentId: category.tournamentId, categoryId: id, afterState: created, reason, requestId });
        return created;
      });
      await context.realtime.categoryChanged(id);
      for (const matchId of refreshed) await context.realtime.matchChanged(matchId);
      return created;
    },

    /**
     * Copies one category's main scoring rules to the tournament's other categories. Each
     * keeps its own format, groups, bracket and its own rules per round: round numbers
     * differ between categories (an imported schedule numbers its rounds from 101, an app
     * bracket from 1, and brackets have different lengths), so copying them would leave
     * rules pointing at rounds that do not exist. A category whose draw is already running
     * here is left alone; matches being played or finished keep the rules they started with.
     */
    async applyScoringToAll(sourceId: string, actor: Principal, requestId?: string): Promise<ApplyScoringResult> {
      const source = await loadCategory(sourceId);
      const tournament = await loadTournament(source.tournamentId);
      if (tournament.status === 'COMPLETED' || tournament.status === 'CANCELLED') fail('CONFIGURATION_LOCKED', 'Turnamen ini sudah selesai atau dibatalkan');
      if (!source.formatChosen && source.scheduleSource !== 'IMPORT') fail('INVALID_CONFIGURATION', 'Pilih format dan simpan aturan kategori ini dulu, baru diterapkan ke kategori lain');
      const wanted = await effectiveConfiguration(source.tournamentId, sourceId);
      const targets = await context.db.select().from(tournamentCategories)
        .where(and(eq(tournamentCategories.tournamentId, source.tournamentId), ne(tournamentCategories.id, sourceId)))
        .orderBy(asc(tournamentCategories.displayOrder), asc(tournamentCategories.name));
      const started = new Set(targets.length === 0 ? [] : (await context.db.select({ categoryId: stages.categoryId }).from(stages)
        .where(and(inArray(stages.categoryId, targets.map((target) => target.id)), ne(stages.status, 'PENDING')))).map((row) => row.categoryId));

      const result: ApplyScoringResult = { updated: [], unchanged: [], skipped: [] };
      const planned: { category: (typeof targets)[number]; next: TournamentConfiguration }[] = [];
      for (const category of targets) {
        const skip = (reason: string) => result.skipped.push({ name: category.name, reason });
        if (category.teamMatchFormat === 'RELAY') { skip('Estafet memakai checkpoint, bukan skor per gim'); continue; }
        if (category.scheduleSource !== 'IMPORT' && started.has(category.id)) { skip('Undiannya sudah berjalan; ubah di kategori itu sendiri bila perlu'); continue; }
        const current = await effectiveConfiguration(source.tournamentId, category.id);
        const next: TournamentConfiguration = { ...current, scoring: wanted.scoring };
        if (sameJson(current.scoring, next.scoring)) { result.unchanged.push(category.name); continue; }
        const parsed = tournamentConfigurationSchema.safeParse(next);
        if (!parsed.success) { skip(parsed.error.issues[0]?.message ?? 'Aturan tidak cocok dengan pengaturan kategori ini'); continue; }
        const structure = validateStructure(parsed.data);
        if (!structure.ok) { skip(structure.error.message); continue; }
        planned.push({ category, next: { ...parsed.data, version: current.version + 1 } });
      }

      const refreshed: string[] = [];
      await context.db.transaction(async (transaction) => {
        for (const { category, next } of planned) {
          const created = await createConfigurationVersion(transaction, source.tournamentId, category.id, next);
          if (category.scheduleSource === 'IMPORT') refreshed.push(...await refreshImportedRules(transaction, category.id, next, context.now().toISOString()));
          await writeAudit(context, transaction, actor, { action: 'REPLACE_CONFIGURATION', entityType: 'CATEGORY', entityId: category.id, tournamentId: source.tournamentId, categoryId: category.id, afterState: created, reason: `Aturan skor disalin dari ${source.name}`, requestId });
          result.updated.push(category.name);
        }
      });
      for (const { category } of planned) await context.realtime.categoryChanged(category.id);
      for (const matchId of refreshed) await context.realtime.matchChanged(matchId);
      return result;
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
      if (row === undefined) fail('INTERNAL_ERROR', 'Gagal menyimpan lapangan');
      await context.realtime.tournamentChanged(tournamentId);
      return { id: row.id, name: row.name, displayOrder: row.displayOrder, status: row.status };
    },

    async updateCourt(id: string, input: UpdateCourtRequest) {
      const rows = await context.db.update(courts).set({ ...input, updatedAt: context.now().toISOString() }).where(and(eq(courts.id, id), isNull(courts.deletedAt))).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Lapangan tidak ditemukan');
      await context.realtime.tournamentChanged(row.tournamentId);
      return { id: row.id, name: row.name, displayOrder: row.displayOrder, status: row.status };
    },

    async deleteCourt(id: string) {
      const referenced = await context.db.select({ value: count() }).from(matches).where(and(eq(matches.courtId, id), inArray(matches.status, ['SCHEDULED', 'READY', 'IN_PROGRESS'])));
      if ((referenced[0]?.value ?? 0) > 0) fail('COURT_OCCUPIED', 'Lapangan masih dipakai pertandingan yang belum selesai');
      const rows = await context.db.update(courts).set({ deletedAt: context.now().toISOString() }).where(and(eq(courts.id, id), isNull(courts.deletedAt))).returning({ id: courts.id, tournamentId: courts.tournamentId });
      if (rows.length === 0) fail('NOT_FOUND', 'Lapangan tidak ditemukan');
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

