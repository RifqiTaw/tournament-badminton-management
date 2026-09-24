import { and, desc, eq, isNull, max } from 'drizzle-orm';
import type { TournamentConfiguration } from '@tournament/domain';
import type { Database } from '../connection.js';
import {
  configurationDocuments,
  configurationFromRow,
} from '../mappers/configuration.js';
import { tournamentConfigurations } from '../schema.js';
import { lockConfigurationScope } from '../transaction.js';

export interface CreateConfigurationVersionInput {
  readonly id: string;
  readonly tournamentId: string;
  readonly categoryId: string | null;
  readonly configuration: TournamentConfiguration;
  readonly now: string;
}

export async function createConfigurationVersion(
  database: Database,
  input: CreateConfigurationVersionInput,
): Promise<TournamentConfiguration> {
  return database.transaction(async (transaction) => {
    await lockConfigurationScope(transaction, input.tournamentId, input.categoryId);
    const scope =
      input.categoryId === null
        ? and(
            eq(tournamentConfigurations.tournamentId, input.tournamentId),
            isNull(tournamentConfigurations.categoryId),
          )
        : eq(tournamentConfigurations.categoryId, input.categoryId);

    const versions = await transaction
      .select({ highest: max(tournamentConfigurations.version) })
      .from(tournamentConfigurations)
      .where(scope);
    const version = (versions[0]?.highest ?? 0) + 1;

    await transaction
      .update(tournamentConfigurations)
      .set({ isCurrent: false, supersededAt: input.now })
      .where(and(scope, eq(tournamentConfigurations.isCurrent, true)));

    const inserted = await transaction
      .insert(tournamentConfigurations)
      .values({
        id: input.id,
        tournamentId: input.tournamentId,
        categoryId: input.categoryId,
        version,
        isCurrent: true,
        ...configurationDocuments(input.configuration),
      })
      .returning();
    const row = inserted[0];
    if (row === undefined) throw new Error('Configuration version insert returned no row');
    return configurationFromRow(row);
  });
}

export async function loadEffectiveConfiguration(
  database: Database,
  tournamentId: string,
  categoryId: string,
): Promise<TournamentConfiguration | undefined> {
  const categoryRows = await database
    .select()
    .from(tournamentConfigurations)
    .where(
      and(
        eq(tournamentConfigurations.categoryId, categoryId),
        eq(tournamentConfigurations.isCurrent, true),
      ),
    )
    .orderBy(desc(tournamentConfigurations.version))
    .limit(1);
  const categoryRow = categoryRows[0];
  if (categoryRow !== undefined) return configurationFromRow(categoryRow);

  const defaultRows = await database
    .select()
    .from(tournamentConfigurations)
    .where(
      and(
        eq(tournamentConfigurations.tournamentId, tournamentId),
        isNull(tournamentConfigurations.categoryId),
        eq(tournamentConfigurations.isCurrent, true),
      ),
    )
    .limit(1);
  const defaultRow = defaultRows[0];
  return defaultRow === undefined ? undefined : configurationFromRow(defaultRow);
}
