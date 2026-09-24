import type { TournamentConfiguration } from '@tournament/domain';
import type { TournamentConfigurationRow } from '../schema.js';

export interface ConfigurationDocuments {
  readonly format: TournamentConfiguration['format'];
  readonly groupStage: TournamentConfiguration['groupStage'];
  readonly qualification: TournamentConfiguration['qualification'];
  readonly knockout: TournamentConfiguration['knockout'];
  readonly scoring: TournamentConfiguration['scoring'];
  readonly standings: TournamentConfiguration['standings'];
  readonly draw: TournamentConfiguration['draw'];
}

/** Persistence owns the version; callers supply only rule documents. */
export function configurationDocuments(
  configuration: TournamentConfiguration,
): ConfigurationDocuments {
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

export function configurationFromRow(row: TournamentConfigurationRow): TournamentConfiguration {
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

export function configurationSnapshotToJson(
  configuration: TournamentConfiguration,
): TournamentConfiguration {
  return configuration;
}

export function configurationSnapshotFromJson(value: unknown): TournamentConfiguration {
  if (typeof value !== 'object' || value === null || !('version' in value)) {
    throw new Error('Configuration snapshot is missing or malformed');
  }
  return value as TournamentConfiguration;
}
