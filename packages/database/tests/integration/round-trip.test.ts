import { randomUUID } from 'node:crypto';
import {
  DEFAULT_EXAMPLE_CONFIGURATION,
  generateBracketStructure,
  MatchResultType,
  MatchStatus,
  SetStatus,
  type Match,
} from '@tournament/domain';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bracketRoundKey } from '../../src/mappers/bracket.js';
import { loadBracket, saveBracket } from '../../src/repositories/bracket-repository.js';
import { loadMatch, saveMatch } from '../../src/repositories/match-repository.js';
import { stages } from '../../src/schema.js';
import { connection, insertBaseRecords, resetDatabase } from './support.js';

beforeEach(resetDatabase);
afterAll(() => connection.client.end());

describe('domain persistence round trips', () => {
  it('persists and reconstructs a Match losslessly', async () => {
    const base = await insertBaseRecords();
    const match: Match = {
      id: randomUUID(),
      stageId: base.stageId,
      groupId: base.groupId,
      roundNumber: 1,
      roundLabel: 'Round 1',
      homeTeamId: base.homeTeamId,
      awayTeamId: base.awayTeamId,
      status: MatchStatus.COMPLETED,
      resultType: MatchResultType.NORMAL,
      winnerTeamId: base.homeTeamId,
      walkoverAgainstTeamId: null,
      retiredTeamId: null,
      sets: [
        {
          setNumber: 1,
          homeScore: 21,
          awayScore: 15,
          status: SetStatus.COMPLETED,
          winner: 'HOME',
        },
        {
          setNumber: 2,
          homeScore: 21,
          awayScore: 18,
          status: SetStatus.COMPLETED,
          winner: 'HOME',
        },
      ],
      scoringRules: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
      startedAt: '2026-09-24T01:00:00.000Z',
      completedAt: '2026-09-24T01:30:00.000Z',
    };

    await saveMatch(connection.db, match, {
      tournamentId: base.tournamentId,
      categoryId: base.categoryId,
      matchNumber: 1,
      revision: 4,
      setIds: new Map([
        [1, randomUUID()],
        [2, randomUUID()],
      ]),
    });

    await expect(loadMatch(connection.db, match.id)).resolves.toEqual(match);
  });

  it('preserves structural bracket ids and third-place rounds', async () => {
    const base = await insertBaseRecords();
    const knockoutStageId = randomUUID();
    await connection.db.insert(stages).values({
      id: knockoutStageId,
      categoryId: base.categoryId,
      sequence: 2,
      name: 'Knockout',
      type: 'KNOCKOUT',
    });

    const generated = generateBracketStructure(4, { thirdPlaceMatch: true });
    expect(generated.ok).toBe(true);
    if (!generated.ok) return;
    const bracket = generated.value;
    const roundIds = new Map(
      bracket.rounds.map((round) => [bracketRoundKey(round), randomUUID()]),
    );
    const slotIds = new Map(bracket.slots.map((slot) => [slot.id, randomUUID()]));

    await saveBracket(connection.db, bracket, {
      bracketId: randomUUID(),
      stageId: knockoutStageId,
      categoryId: base.categoryId,
      seedingStrategy: 'CROSS_GROUP',
      roundIds,
      slotIds,
    });

    const persistedBracketId = await connection.db.query.brackets.findFirst({
      columns: { id: true },
    });
    expect(persistedBracketId).toBeDefined();
    await expect(loadBracket(connection.db, persistedBracketId!.id)).resolves.toEqual(bracket);
  });
});
