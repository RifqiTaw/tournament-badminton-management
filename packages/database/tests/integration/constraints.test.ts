import { randomUUID } from 'node:crypto';
import { DEFAULT_EXAMPLE_CONFIGURATION } from '@tournament/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  configurationDocuments,
  configurationSnapshotFromJson,
  configurationSnapshotToJson,
} from '../../src/mappers/configuration.js';
import {
  createConfigurationVersion,
  loadEffectiveConfiguration,
} from '../../src/repositories/configuration-repository.js';
import {
  bracketRounds,
  brackets,
  bracketSlots,
  groupMemberships,
  matches,
  players,
  scorerAssignments,
  stages,
  teamMembers,
  teams,
  tournamentConfigurations,
} from '../../src/schema.js';
import {
  connection,
  expectDatabaseError,
  insertBaseRecords,
  resetDatabase,
} from './support.js';

beforeEach(resetDatabase);
afterAll(() => connection.client.end());

describe('database guarantees', () => {
  it('rejects FK violations and duplicate seeds', async () => {
    const base = await insertBaseRecords();
    await expectDatabaseError(
      connection.db.insert(teams).values({
        id: randomUUID(),
        categoryId: randomUUID(),
        displayName: 'Orphan',
      }),
      '23503',
    );
    await expectDatabaseError(
      connection.db.insert(teams).values({
        id: randomUUID(),
        categoryId: base.categoryId,
        displayName: 'Duplicate Seed',
        seed: 1,
      }),
      '23505',
    );
  });

  it('rejects cross-category membership and scorer scopes', async () => {
    const base = await insertBaseRecords();
    await expectDatabaseError(
      connection.db.insert(groupMemberships).values({
        id: randomUUID(),
        groupId: base.groupId,
        stageId: base.stageId,
        categoryId: base.categoryId,
        teamId: base.otherTeamId,
        position: 1,
        assignmentMethod: 'MANUAL',
      }),
      '23503',
    );

    const playerId = randomUUID();
    await connection.db
      .insert(players)
      .values({ id: playerId, originCommunityId: base.communityId, fullName: 'Cross-category Player' });
    await expectDatabaseError(
      connection.db.insert(teamMembers).values({
        id: randomUUID(),
        teamId: base.otherTeamId,
        categoryId: base.categoryId,
        playerId,
        position: 1,
      }),
      '23503',
    );
    await expectDatabaseError(
      connection.db.insert(scorerAssignments).values({
        id: randomUUID(),
        userId: base.scorerId,
        tournamentId: base.tournamentId,
        categoryId: base.otherCategoryId,
      }),
      '23503',
    );
  });

  it('allows only one in-progress match per court', async () => {
    const base = await insertBaseRecords();
    const matchValues = {
      tournamentId: base.tournamentId,
      categoryId: base.categoryId,
      stageId: base.stageId,
      groupId: base.groupId,
      roundNumber: 1,
      roundLabel: 'Round 1',
      matchNumber: 1,
      homeTeamId: base.homeTeamId,
      awayTeamId: base.awayTeamId,
      courtId: base.courtId,
      status: 'IN_PROGRESS' as const,
      scoringRulesSnapshot: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
    };
    await connection.db.insert(matches).values({ id: randomUUID(), ...matchValues });
    await expectDatabaseError(
      connection.db.insert(matches).values({
        id: randomUUID(),
        ...matchValues,
        matchNumber: 2,
      }),
      '23505',
    );
  });

  it('treats nullable scorer scopes as equal for uniqueness', async () => {
    const base = await insertBaseRecords();
    await connection.db.insert(scorerAssignments).values({
      id: randomUUID(),
      userId: base.scorerId,
      tournamentId: base.tournamentId,
      courtId: null,
      categoryId: null,
    });
    await expectDatabaseError(
      connection.db.insert(scorerAssignments).values({
        id: randomUUID(),
        userId: base.scorerId,
        tournamentId: base.tournamentId,
        courtId: null,
        categoryId: null,
      }),
      '23505',
    );
  });

  it('enforces configuration ownership, versions, and one current row', async () => {
    const base = await insertBaseRecords();
    const documents = configurationDocuments(DEFAULT_EXAMPLE_CONFIGURATION);
    await expectDatabaseError(
      connection.db.insert(tournamentConfigurations).values({
        id: randomUUID(),
        tournamentId: base.tournamentId,
        categoryId: base.otherCategoryId,
        version: 1,
        ...documents,
      }),
      '23503',
    );

    const first = await createConfigurationVersion(connection.db, {
      id: randomUUID(),
      tournamentId: base.tournamentId,
      categoryId: base.categoryId,
      configuration: DEFAULT_EXAMPLE_CONFIGURATION,
      now: '2026-09-24T02:00:00.000Z',
    });
    const second = await createConfigurationVersion(connection.db, {
      id: randomUUID(),
      tournamentId: base.tournamentId,
      categoryId: base.categoryId,
      configuration: DEFAULT_EXAMPLE_CONFIGURATION,
      now: '2026-09-24T02:01:00.000Z',
    });
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);
    await expect(
      loadEffectiveConfiguration(connection.db, base.tournamentId, base.categoryId),
    ).resolves.toEqual({ ...DEFAULT_EXAMPLE_CONFIGURATION, version: 2 });

    const snapshot = configurationSnapshotToJson({
      ...DEFAULT_EXAMPLE_CONFIGURATION,
      version: 2,
    });
    await connection.db
      .update(stages)
      .set({ status: 'ACTIVE', configSnapshot: snapshot })
      .where(eq(stages.id, base.stageId));
    const stageRows = await connection.db
      .select({ configSnapshot: stages.configSnapshot })
      .from(stages)
      .where(eq(stages.id, base.stageId));
    expect(configurationSnapshotFromJson(stageRows[0]?.configSnapshot)).toEqual(snapshot);

    await expectDatabaseError(
      connection.db.insert(tournamentConfigurations).values({
        id: randomUUID(),
        tournamentId: base.tournamentId,
        categoryId: base.categoryId,
        version: 3,
        ...documents,
      }),
      '23505',
    );
  });

  it('supports third-place rounds but rejects cross-bracket feeds', async () => {
    const base = await insertBaseRecords();
    const secondStageId = randomUUID();
    await connection.db.insert(stages).values({
      id: secondStageId,
      categoryId: base.categoryId,
      sequence: 2,
      name: 'Second Knockout',
      type: 'KNOCKOUT',
    });
    const bracketA = randomUUID();
    const bracketB = randomUUID();
    await connection.db.insert(brackets).values([
      { id: bracketA, stageId: base.stageId, categoryId: base.categoryId, size: 4, roundCount: 2, seedingStrategy: 'CROSS_GROUP' },
      { id: bracketB, stageId: secondStageId, categoryId: base.categoryId, size: 4, roundCount: 2, seedingStrategy: 'CROSS_GROUP' },
    ]);
    const mainRoundId = randomUUID();
    const thirdRoundId = randomUUID();
    const otherRoundId = randomUUID();
    await connection.db.insert(bracketRounds).values([
      { id: mainRoundId, bracketId: bracketA, categoryId: base.categoryId, roundNumber: 2, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true },
      { id: thirdRoundId, bracketId: bracketA, categoryId: base.categoryId, roundNumber: 2, name: 'Third Place', section: 'THIRD_PLACE', slotCount: 2, hasMatches: true },
      { id: otherRoundId, bracketId: bracketB, categoryId: base.categoryId, roundNumber: 1, name: 'Semi Final', section: 'MAIN', slotCount: 4, hasMatches: true },
    ]);
    const otherSlotId = randomUUID();
    await connection.db.insert(bracketSlots).values({
      id: otherSlotId,
      bracketId: bracketB,
      roundId: otherRoundId,
      categoryId: base.categoryId,
      structuralKey: 'r1s1',
      slotIndex: 1,
      sourceType: 'QUALIFIER',
    });

    await expectDatabaseError(
      connection.db.insert(bracketSlots).values({
        id: randomUUID(),
        bracketId: bracketA,
        roundId: mainRoundId,
        categoryId: base.categoryId,
        structuralKey: 'r2s1',
        slotIndex: 1,
        sourceType: 'WINNER_OF',
        feedsIntoSlotId: otherSlotId,
      }),
      '23503',
    );
  });
});
