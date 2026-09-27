import type {
  AssignSeedsRequest,
  ConfirmRegistrationRequest,
  CreatePlayerRequest,
  CreateRegistrationRequest,
  ListRegistrationsQuery,
  RejectRegistrationRequest,
  SearchPlayersQuery,
  UpdatePlayerRequest,
  UpdateRegistrationRequest,
  UpdateTeamRequest,
  WithdrawTeamRequest,
} from '@tournament/contracts';
import {
  bracketRounds,
  bracketSlots,
  matches,
  players,
  registrations,
  standingsSnapshots,
  teamMembers,
  teams,
  tournamentCategories,
} from '@tournament/database';
import { MatchStatus, TeamStatus, WithdrawalPolicy, planWithdrawal, type Match, type Team } from '@tournament/domain';
import { and, asc, count, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail, unwrapDomain } from './errors.js';
import { writeAudit } from './persistence.js';

function playerAdmin(row: typeof players.$inferSelect) {
  return {
    id: row.id,
    fullName: row.fullName,
    displayName: row.displayName,
    club: row.club,
    city: row.city,
    country: row.country,
    gender: row.gender as 'MALE' | 'FEMALE' | 'OTHER' | null,
    birthDate: row.birthDate,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
  };
}

function domainMatch(row: typeof matches.$inferSelect, setRows: readonly never[] = []): Match {
  void setRows;
  return {
    id: row.id,
    stageId: row.stageId,
    ...(row.groupId === null ? {} : { groupId: row.groupId }),
    ...(row.bracketSlotId === null ? {} : { bracketSlotId: row.bracketSlotId }),
    roundNumber: row.roundNumber,
    roundLabel: row.roundLabel,
    homeTeamId: row.homeTeamId,
    awayTeamId: row.awayTeamId,
    status: row.status,
    resultType: row.resultType,
    winnerTeamId: row.winnerTeamId,
    walkoverAgainstTeamId: row.walkoverAgainstTeamId,
    retiredTeamId: row.retiredTeamId,
    sets: [],
    scoringRules: row.scoringRulesSnapshot as Match['scoringRules'],
    startedAt: toIsoStringOrNull(row.startedAt),
    completedAt: toIsoStringOrNull(row.completedAt),
  };
}

export function createRegistrationService(context: ApplicationContext) {
  async function loadCategory(id: string) {
    const row = await context.db.query.tournamentCategories.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Category was not found', { id });
    return row;
  }

  async function loadTeam(id: string) {
    const row = await context.db.query.teams.findFirst({ where: (table, operators) => operators.eq(table.id, id) });
    if (row === undefined) fail('NOT_FOUND', 'Team was not found', { id });
    return row;
  }

  async function playerMap(ids: readonly string[]) {
    if (ids.length === 0) return new Map<string, ReturnType<typeof playerAdmin>>();
    const rows = await context.db.select().from(players).where(inArray(players.id, [...ids]));
    return new Map(rows.map((row) => [row.id, playerAdmin(row)]));
  }

  async function registrationDtos(rows: readonly (typeof registrations.$inferSelect)[]) {
    const ids = rows.flatMap((row) => [row.playerOneId, ...(row.playerTwoId === null ? [] : [row.playerTwoId])]);
    const lookup = await playerMap(ids);
    return rows.map((row) => ({
      id: row.id,
      categoryId: row.categoryId,
      status: row.status,
      players: [lookup.get(row.playerOneId), ...(row.playerTwoId === null ? [] : [lookup.get(row.playerTwoId)])].filter((value): value is ReturnType<typeof playerAdmin> => value !== undefined),
      teamId: row.teamId,
      paymentStatus: row.paymentStatus,
      notes: row.notes,
      submittedAt: toIsoString(row.submittedAt),
      decidedAt: toIsoStringOrNull(row.decidedAt),
      decidedBy: row.decidedBy,
    }));
  }

  async function teamDtos(categoryId: string, admin: boolean) {
    const teamRows = await context.db.select().from(teams).where(eq(teams.categoryId, categoryId)).orderBy(asc(teams.seed), asc(teams.displayName));
    if (teamRows.length === 0) return [];
    const memberships = await context.db.select().from(teamMembers).where(inArray(teamMembers.teamId, teamRows.map((team) => team.id))).orderBy(asc(teamMembers.position));
    const lookup = await playerMap(memberships.map((member) => member.playerId));
    const registrationRows = admin
      ? await context.db.select({ teamId: registrations.teamId, id: registrations.id }).from(registrations).where(inArray(registrations.teamId, teamRows.map((team) => team.id)))
      : [];
    const registrationByTeam = new Map(registrationRows.flatMap((row) => row.teamId === null ? [] : [[row.teamId, row.id] as const]));
    return teamRows.map((team) => {
      const base = {
        id: team.id,
        categoryId: team.categoryId,
        displayName: team.displayName,
        status: team.status,
        seed: team.seed,
        clubName: team.clubName,
        members: memberships.filter((member) => member.teamId === team.id).map((member) => ({
          position: member.position as 1 | 2,
          player: lookup.get(member.playerId),
        })).filter((member): member is { position: 1 | 2; player: ReturnType<typeof playerAdmin> } => member.player !== undefined).map((member) => ({
          position: member.position,
          player: {
            id: member.player.id,
            fullName: member.player.fullName,
            displayName: member.player.displayName,
            club: member.player.club,
            city: member.player.city,
            country: member.player.country,
          },
        })),
      };
      return admin ? { ...base, withdrawnAt: toIsoStringOrNull(team.withdrawnAt), withdrawalReason: team.withdrawalReason, registrationId: registrationByTeam.get(team.id) ?? null } : base;
    });
  }

  return {
    async listPlayers(query: SearchPlayersQuery) {
      const filters = [
        isNull(players.deletedAt),
        ...(query.communityId === undefined ? [] : [eq(players.communityId, query.communityId)]),
        ...(query.q === undefined ? [] : [or(ilike(players.fullName, `%${query.q}%`), ilike(players.displayName, `%${query.q}%`))]),
        ...(query.club === undefined ? [] : [ilike(players.club, `%${query.club}%`)]),
      ];
      const rows = await context.db.select().from(players).where(and(...filters)).orderBy(asc(players.fullName));
      return rows.map(playerAdmin);
    },

    async createPlayer(input: CreatePlayerRequest) {
      const rows = await context.db.insert(players).values({ id: context.id(), ...input }).returning();
      const row = rows[0];
      if (row === undefined) fail('INTERNAL_ERROR', 'Player insert returned no row');
      return playerAdmin(row);
    },

    async updatePlayer(id: string, input: UpdatePlayerRequest) {
      const rows = await context.db.update(players).set({ ...input, updatedAt: context.now().toISOString() }).where(and(eq(players.id, id), isNull(players.deletedAt))).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Player was not found');
      return playerAdmin(row);
    },

    async listRegistrations(categoryId: string, query: ListRegistrationsQuery) {
      await loadCategory(categoryId);
      const rows = await context.db.select().from(registrations).where(and(eq(registrations.categoryId, categoryId), ...(query.status === undefined ? [] : [eq(registrations.status, query.status)]))).orderBy(asc(registrations.submittedAt));
      return registrationDtos(rows);
    },

    async createRegistration(categoryId: string, input: CreateRegistrationRequest) {
      const category = await loadCategory(categoryId);
      const requiredPlayers = category.discipline === 'SINGLES' ? 1 : 2;
      const actualPlayers = input.playerTwoId === undefined ? 1 : 2;
      if (actualPlayers !== requiredPlayers) fail('VALIDATION_FAILED', `${category.discipline} registrations require ${requiredPlayers} player(s)`);
      const playerIds = [input.playerOneId, ...(input.playerTwoId === undefined ? [] : [input.playerTwoId])];
      const found = await context.db.select({ id: players.id }).from(players).where(and(inArray(players.id, playerIds), isNull(players.deletedAt)));
      if (found.length !== playerIds.length) fail('NOT_FOUND', 'One or more players were not found');
      const rows = await context.db.insert(registrations).values({ id: context.id(), categoryId, ...input }).returning();
      const created = rows[0];
      if (created === undefined) fail('INTERNAL_ERROR', 'Registration insert returned no row');
      await context.realtime.categoryChanged(categoryId);
      return (await registrationDtos([created]))[0];
    },

    async updateRegistration(id: string, input: UpdateRegistrationRequest) {
      const rows = await context.db.update(registrations).set(input).where(eq(registrations.id, id)).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Registration was not found');
      await context.realtime.categoryChanged(row.categoryId);
      return (await registrationDtos([row]))[0];
    },

    async confirmRegistration(id: string, input: ConfirmRegistrationRequest, actor: Principal, requestId?: string) {
      const result = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(registrations).where(eq(registrations.id, id)).for('update');
        const registration = locked[0];
        if (registration === undefined) fail('NOT_FOUND', 'Registration was not found');
        if (registration.status === 'CONFIRMED') return (await registrationDtos([registration]))[0];
        if (registration.status === 'REJECTED' || registration.status === 'CANCELLED') fail('INVALID_STATE_TRANSITION', 'This registration cannot be confirmed');
        const categoryRows = await transaction.select().from(tournamentCategories).where(eq(tournamentCategories.id, registration.categoryId));
        const category = categoryRows[0];
        if (category === undefined) fail('NOT_FOUND', 'Category was not found');
        const activeCount = await transaction.select({ value: count() }).from(teams).where(and(eq(teams.categoryId, category.id), eq(teams.status, 'ACTIVE')));
        if (category.maxTeams !== null && (activeCount[0]?.value ?? 0) >= category.maxTeams) fail('INVALID_TEAM_STATE', 'Category has reached its team capacity');
        const playerIds = [registration.playerOneId, ...(registration.playerTwoId === null ? [] : [registration.playerTwoId])];
        const playerRows = await transaction.select().from(players).where(inArray(players.id, playerIds));
        const teamId = context.id();
        const displayName = input.teamDisplayName ?? playerIds.map((playerId) => playerRows.find((player) => player.id === playerId)?.displayName ?? playerRows.find((player) => player.id === playerId)?.fullName ?? 'Player').join(' / ');
        await transaction.insert(teams).values({ id: teamId, categoryId: category.id, displayName, clubName: playerRows[0]?.club ?? null });
        await transaction.insert(teamMembers).values(playerIds.map((playerId, index) => ({ id: context.id(), teamId, categoryId: category.id, playerId, position: index + 1 })));
        const changed = await transaction.update(registrations).set({ status: 'CONFIRMED', teamId, decidedAt: context.now().toISOString(), decidedBy: actor.id }).where(eq(registrations.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Registration update returned no row');
        await writeAudit(context, transaction, actor, { action: 'CONFIRM', entityType: 'REGISTRATION', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: registration, afterState: after, requestId });
        return (await registrationDtos([after]))[0];
      });
      if (result !== undefined) await context.realtime.categoryChanged(result.categoryId);
      return result;
    },

    async setRegistrationStatus(id: string, status: 'REJECTED' | 'WAITLISTED' | 'CANCELLED', actor: Principal, input?: RejectRegistrationRequest, requestId?: string) {
      const result = await context.db.transaction(async (transaction) => {
        const locked = await transaction.select().from(registrations).where(eq(registrations.id, id)).for('update');
        const before = locked[0];
        if (before === undefined) fail('NOT_FOUND', 'Registration was not found');
        if (before.status === 'CONFIRMED' && status !== 'CANCELLED') fail('INVALID_STATE_TRANSITION', 'A confirmed registration cannot be rejected or waitlisted');
        if (status === 'CANCELLED' && before.teamId !== null) {
          const played = await transaction.select({ value: count() }).from(matches).where(and(or(eq(matches.homeTeamId, before.teamId), eq(matches.awayTeamId, before.teamId)), inArray(matches.status, ['IN_PROGRESS', 'COMPLETED'])));
          if ((played[0]?.value ?? 0) > 0) fail('INVALID_TEAM_STATE', 'A registration cannot be cancelled after its team has played');
        }
        const changed = await transaction.update(registrations).set({
          status,
          notes: input?.reason ?? before.notes,
          decidedAt: context.now().toISOString(),
          decidedBy: actor.id,
          ...(status === 'CANCELLED' ? { teamId: null } : {}),
        }).where(eq(registrations.id, id)).returning();
        const after = changed[0];
        if (after === undefined) fail('INTERNAL_ERROR', 'Registration update returned no row');
        if (status === 'CANCELLED' && before.teamId !== null) await transaction.delete(teams).where(eq(teams.id, before.teamId));
        const category = await loadCategory(before.categoryId);
        await writeAudit(context, transaction, actor, { action: status, entityType: 'REGISTRATION', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: before, afterState: after, reason: input?.reason, requestId });
        return (await registrationDtos([after]))[0];
      });
      if (result !== undefined) await context.realtime.categoryChanged(result.categoryId);
      return result;
    },

    listTeams: teamDtos,

    async updateTeam(id: string, input: UpdateTeamRequest) {
      const rows = await context.db.update(teams).set({ ...input, updatedAt: context.now().toISOString() }).where(eq(teams.id, id)).returning();
      const row = rows[0];
      if (row === undefined) fail('NOT_FOUND', 'Team was not found');
      await context.realtime.categoryChanged(row.categoryId);
      return (await teamDtos(row.categoryId, true)).find((team) => team.id === id);
    },

    async assignSeeds(categoryId: string, input: AssignSeedsRequest) {
      await loadCategory(categoryId);
      await context.db.transaction(async (transaction) => {
        const ids = input.seeds.map((entry) => entry.teamId);
        const rows = await transaction.select({ id: teams.id }).from(teams).where(and(eq(teams.categoryId, categoryId), inArray(teams.id, ids))).for('update');
        if (rows.length !== ids.length) fail('NOT_FOUND', 'One or more teams were not found in the category');
        await transaction.update(teams).set({ seed: null }).where(eq(teams.categoryId, categoryId));
        for (const entry of input.seeds) await transaction.update(teams).set({ seed: entry.seed }).where(eq(teams.id, entry.teamId));
      });
      await context.realtime.categoryChanged(categoryId);
      return teamDtos(categoryId, true);
    },

    async withdrawTeam(id: string, input: WithdrawTeamRequest, actor: Principal, disqualify = false, requestId?: string) {
      const teamRow = await loadTeam(id);
      const matchRows = await context.db.select().from(matches).where(or(eq(matches.homeTeamId, id), eq(matches.awayTeamId, id)));
      const team: Team = { id: teamRow.id, displayName: teamRow.displayName, status: teamRow.status, ...(teamRow.seed === null ? {} : { seed: teamRow.seed }), ...(teamRow.clubName === null ? {} : { clubName: teamRow.clubName }) };
      const plan = unwrapDomain(planWithdrawal({ team, matches: matchRows.map((row) => domainMatch(row)), policy: WithdrawalPolicy.KEEP_PLAYED_RESULTS }));
      const category = await loadCategory(teamRow.categoryId);
      await context.db.transaction(async (transaction) => {
        const status = disqualify ? TeamStatus.DISQUALIFIED : TeamStatus.WITHDRAWN;
        await transaction.update(teams).set({ status, withdrawnAt: context.now().toISOString(), withdrawalReason: input.reason, updatedAt: context.now().toISOString() }).where(eq(teams.id, id));
        for (const item of plan.matchesToWalkover) {
          const changed = await transaction.update(matches).set({ status: MatchStatus.COMPLETED, resultType: 'WALKOVER', winnerTeamId: item.winnerTeamId, walkoverAgainstTeamId: item.walkoverAgainstTeamId, completedAt: context.now().toISOString(), revision: sql`${matches.revision} + 1` }).where(eq(matches.id, item.matchId)).returning();
          const match = changed[0];
          if (match?.bracketId !== null && match?.bracketSlotId !== null && match !== undefined) {
            const sources = await transaction.select().from(bracketSlots).where(eq(bracketSlots.id, match.bracketSlotId));
            const targetId = sources[0]?.feedsIntoSlotId;
            if (targetId !== undefined && targetId !== null) {
              const targets = await transaction.select({ slot: bracketSlots, round: bracketRounds }).from(bracketSlots).innerJoin(bracketRounds, eq(bracketSlots.roundId, bracketRounds.id)).where(eq(bracketSlots.id, targetId));
              const target = targets[0];
              if (target !== undefined) {
                await transaction.update(bracketSlots).set({ teamId: item.winnerTeamId }).where(eq(bracketSlots.id, targetId));
                const peers = await transaction.select().from(bracketSlots).where(and(eq(bracketSlots.bracketId, match.bracketId), eq(bracketSlots.roundId, target.slot.roundId)));
                const firstIndex = target.slot.slotIndex % 2 === 0 ? target.slot.slotIndex - 1 : target.slot.slotIndex;
                const first = peers.find((slot) => slot.slotIndex === firstIndex);
                if (first !== undefined) {
                  const field = target.slot.slotIndex % 2 === 1 ? 'homeTeamId' : 'awayTeamId';
                  await transaction.update(matches).set({ [field]: item.winnerTeamId }).where(and(eq(matches.bracketId, match.bracketId), eq(matches.bracketSlotId, first.id)));
                }
              }
            }
          }
        }
        await transaction.delete(standingsSnapshots).where(eq(standingsSnapshots.categoryId, teamRow.categoryId));
        await writeAudit(context, transaction, actor, { action: disqualify ? 'DISQUALIFY' : 'WITHDRAW', entityType: 'TEAM', entityId: id, tournamentId: category.tournamentId, categoryId: category.id, beforeState: teamRow, afterState: { status, plan }, reason: input.reason, requestId });
      });
      await Promise.all(plan.matchesToWalkover.map((match) => context.realtime.matchChanged(match.matchId)));
      await context.realtime.categoryChanged(teamRow.categoryId);
      return {
        teamId: id,
        matchesToWalkover: plan.matchesToWalkover,
        matchesLeftUnchanged: plan.matchesLeftUnchanged,
        warnings: plan.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
      };
    },
  };
}

export type RegistrationService = ReturnType<typeof createRegistrationService>;
