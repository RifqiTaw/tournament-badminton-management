import {
  DEFAULT_EXAMPLE_CONFIGURATION,
  validateAgainstTeamCount,
  type TournamentConfiguration,
} from '@tournament/domain';
import { eq } from 'drizzle-orm';
import { createDatabase } from './connection.js';
import { configurationDocuments } from './mappers/configuration.js';
import {
  communities,
  stages,
  teams,
  tournamentCategories,
  tournamentConfigurations,
  tournaments,
} from './schema.js';

const ids = {
  community: '01990000-0000-7000-8000-000000000000',
  tournament: '01990000-0000-7000-8000-000000000001',
  category: '01990000-0000-7000-8000-000000000002',
  configuration: '01990000-0000-7000-8000-000000000003',
  groupStage: '01990000-0000-7000-8000-000000000004',
  knockoutStage: '01990000-0000-7000-8000-000000000005',
  teams: [
    '01990000-0000-7000-8000-000000000011',
    '01990000-0000-7000-8000-000000000012',
    '01990000-0000-7000-8000-000000000013',
    '01990000-0000-7000-8000-000000000014',
  ],
} as const;

const seedConfiguration: TournamentConfiguration = {
  ...DEFAULT_EXAMPLE_CONFIGURATION,
  version: 1,
  groupStage: {
    ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage,
    groupCount: 1,
    teamsPerGroup: 4,
  },
  draw: {
    ...DEFAULT_EXAMPLE_CONFIGURATION.draw,
    seedCount: 2,
  },
};

async function seed(): Promise<void> {
  const validation = validateAgainstTeamCount(seedConfiguration, ids.teams.length);
  if (!validation.ok) {
    throw new Error(`Development seed configuration is invalid: ${validation.error.message}`);
  }

  const connection = createDatabase();
  try {
    const existing = await connection.db
      .select({ id: tournaments.id })
      .from(tournaments)
      .where(eq(tournaments.id, ids.tournament));
    if (existing.length > 0) return;

    await connection.db.transaction(async (transaction) => {
      await transaction
        .insert(communities)
        .values({ id: ids.community, name: 'Development Community', slug: 'development' })
        .onConflictDoNothing();
      await transaction.insert(tournaments).values({
        id: ids.tournament,
        communityId: ids.community,
        slug: 'development-open',
        name: 'Development Open',
        description: 'Generic local seed tournament for persistence and UI development.',
        status: 'DRAFT',
        timezone: 'Asia/Makassar',
        drawSeed: 20260924,
      });
      await transaction.insert(tournamentCategories).values({
        id: ids.category,
        tournamentId: ids.tournament,
        name: 'Open Doubles',
        code: 'OD',
        discipline: 'DOUBLES',
        format: 'GROUP_KNOCKOUT',
        maxTeams: 16,
      });
      await transaction.insert(tournamentConfigurations).values({
        id: ids.configuration,
        tournamentId: ids.tournament,
        categoryId: ids.category,
        version: 1,
        ...configurationDocuments(seedConfiguration),
      });
      await transaction.insert(stages).values([
        {
          id: ids.groupStage,
          categoryId: ids.category,
          sequence: 1,
          name: 'Group Stage',
          type: 'GROUP',
        },
        {
          id: ids.knockoutStage,
          categoryId: ids.category,
          sequence: 2,
          name: 'Knockout Stage',
          type: 'KNOCKOUT',
        },
      ]);
      await transaction.insert(teams).values(
        ids.teams.map((id, index) => ({
          id,
          categoryId: ids.category,
          displayName: `Development Team ${index + 1}`,
          seed: index + 1,
          clubName: `Club ${String.fromCharCode(65 + index)}`,
        })),
      );
    });
  } finally {
    await connection.client.end();
  }
}

await seed();
