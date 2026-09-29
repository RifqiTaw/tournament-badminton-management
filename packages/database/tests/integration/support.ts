import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../../src/connection.js';
import { testDatabaseUrl } from '../../src/config.js';
import {
  communities,
  courts,
  groups,
  stages,
  teams,
  tournamentCategories,
  tournaments,
  users,
} from '../../src/schema.js';

export const connection = createDatabase(testDatabaseUrl());

export async function resetDatabase(): Promise<void> {
  await connection.db.execute(sql`
    truncate table
      idempotency_records,
      refresh_sessions,
      audit_log,
      scorer_assignments,
      tie_break_decisions,
      standings_snapshots,
      match_sets,
      matches,
      bracket_slots,
      bracket_rounds,
      brackets,
      group_memberships,
      groups,
      stages,
      team_members,
      registrations,
      teams,
      player_affiliations,
      clubs,
      player_stewardships,
      community_player_profiles,
      players,
      tournament_configurations,
      tournament_categories,
      courts,
      tournaments,
      community_invitations,
      community_memberships,
      communities,
      users
    restart identity cascade
  `);
}

export interface BaseRecords {
  readonly communityId: string;
  readonly adminId: string;
  readonly scorerId: string;
  readonly tournamentId: string;
  readonly otherTournamentId: string;
  readonly categoryId: string;
  readonly otherCategoryId: string;
  readonly stageId: string;
  readonly otherStageId: string;
  readonly groupId: string;
  readonly courtId: string;
  readonly homeTeamId: string;
  readonly awayTeamId: string;
  readonly otherTeamId: string;
}

export async function insertBaseRecords(): Promise<BaseRecords> {
  const records: BaseRecords = {
    communityId: randomUUID(),
    adminId: randomUUID(),
    scorerId: randomUUID(),
    tournamentId: randomUUID(),
    otherTournamentId: randomUUID(),
    categoryId: randomUUID(),
    otherCategoryId: randomUUID(),
    stageId: randomUUID(),
    otherStageId: randomUUID(),
    groupId: randomUUID(),
    courtId: randomUUID(),
    homeTeamId: randomUUID(),
    awayTeamId: randomUUID(),
    otherTeamId: randomUUID(),
  };

  await connection.db.insert(users).values([
    {
      id: records.adminId,
      email: `${records.adminId}@example.test`,
      passwordHash: 'test-only',
      fullName: 'Test Admin',
    },
    {
      id: records.scorerId,
      email: `${records.scorerId}@example.test`,
      passwordHash: 'test-only',
      fullName: 'Test Scorer',
    },
  ]);
  await connection.db.insert(communities).values({
    id: records.communityId,
    name: 'Integration Community',
    slug: `c-${records.communityId}`,
    createdBy: records.adminId,
  });
  await connection.db.insert(tournaments).values([
    {
      id: records.tournamentId,
      communityId: records.communityId,
      slug: `t-${records.tournamentId}`,
      name: 'Integration Tournament',
      drawSeed: 42,
      createdBy: records.adminId,
    },
    {
      id: records.otherTournamentId,
      communityId: records.communityId,
      slug: `t-${records.otherTournamentId}`,
      name: 'Other Tournament',
      drawSeed: 84,
      createdBy: records.adminId,
    },
  ]);
  await connection.db.insert(tournamentCategories).values([
    {
      id: records.categoryId,
      tournamentId: records.tournamentId,
      name: 'Open Doubles',
      code: 'OD',
      discipline: 'DOUBLES',
      format: 'GROUP_KNOCKOUT',
    },
    {
      id: records.otherCategoryId,
      tournamentId: records.otherTournamentId,
      name: 'Other Singles',
      code: 'OS',
      discipline: 'SINGLES',
      format: 'SINGLE_ELIMINATION',
    },
  ]);
  await connection.db.insert(teams).values([
    {
      id: records.homeTeamId,
      categoryId: records.categoryId,
      displayName: 'Home Team',
      seed: 1,
    },
    {
      id: records.awayTeamId,
      categoryId: records.categoryId,
      displayName: 'Away Team',
      seed: 2,
    },
    {
      id: records.otherTeamId,
      categoryId: records.otherCategoryId,
      displayName: 'Other Team',
      seed: 1,
    },
  ]);
  await connection.db.insert(stages).values([
    {
      id: records.stageId,
      categoryId: records.categoryId,
      sequence: 1,
      name: 'Group Stage',
      type: 'GROUP',
    },
    {
      id: records.otherStageId,
      categoryId: records.otherCategoryId,
      sequence: 1,
      name: 'Knockout',
      type: 'KNOCKOUT',
    },
  ]);
  await connection.db.insert(groups).values({
    id: records.groupId,
    stageId: records.stageId,
    categoryId: records.categoryId,
    name: 'A',
    displayOrder: 0,
  });
  await connection.db.insert(courts).values({
    id: records.courtId,
    tournamentId: records.tournamentId,
    name: 'Court 1',
  });

  return records;
}

export async function expectDatabaseError(
  operation: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await operation;
    throw new Error(`Expected PostgreSQL error ${code}`);
  } catch (error) {
    let candidate: unknown = error;
    while (typeof candidate === 'object' && candidate !== null) {
      if ('code' in candidate && candidate.code === code) return;
      candidate = 'cause' in candidate ? candidate.cause : undefined;
    }
    throw error;
  }
}
