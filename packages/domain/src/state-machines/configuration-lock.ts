import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { deepClone } from '../support/collections.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import type { TournamentConfiguration } from '../config/tournament-configuration.js';
import { StageStatus, StageType } from '../types/enums.js';

/**
 * Stage-scoped configuration locking (tournament-rules.md §9, ADR-005).
 *
 * Locking is per stage, not global: knockout settings stay editable while the group
 * stage is running. A global flag would be too coarse for a multi-category event.
 *
 * Two mechanisms make this work, and both live here:
 *
 *   1. Activating a stage FREEZES a snapshot of the configuration. The stage reads
 *      its snapshot forever after, so later edits cannot rewrite what already happened.
 *   2. Editing a locked section is refused unless the caller passes an explicit,
 *      reasoned override — the loud, audited escape hatch for real-world mistakes.
 */

/** The configuration sections that lock independently. */
export const ConfigurationSection = {
  GROUP_STAGE: 'groupStage',
  QUALIFICATION: 'qualification',
  KNOCKOUT: 'knockout',
  SCORING: 'scoring',
  STANDINGS: 'standings',
  DRAW: 'draw',
} as const;
export type ConfigurationSection =
  (typeof ConfigurationSection)[keyof typeof ConfigurationSection];

/** How a section is named to organisers (Indonesian), e.g. in a lock refusal. */
const SECTION_LABEL: Readonly<Record<ConfigurationSection, string>> = {
  groupStage: 'fase grup',
  qualification: 'kualifikasi',
  knockout: 'sistem gugur',
  scoring: 'penilaian',
  standings: 'klasemen',
  draw: 'undian grup',
};

export interface StageSnapshotState {
  readonly type: StageType;
  readonly status: StageStatus;
}

export interface LockContext {
  /** Every stage of the category, in sequence order. */
  readonly stages: readonly StageSnapshotState[];
  readonly tournamentCompleted: boolean;
}

/**
 * Whether a section may currently be edited.
 *
 * Group and draw settings lock when the group stage activates; qualification locks
 * when the group stage completes, because that is when it starts to matter; knockout
 * settings stay open until the knockout stage itself activates.
 */
export function isSectionLocked(
  section: ConfigurationSection,
  context: LockContext,
): boolean {
  if (context.tournamentCompleted) return true;

  const groupStage = context.stages.find((stage) => stage.type === StageType.GROUP);
  const knockoutStage = context.stages.find((stage) => stage.type === StageType.KNOCKOUT);

  const groupStarted =
    groupStage !== undefined && groupStage.status !== StageStatus.PENDING;
  const groupCompleted =
    groupStage !== undefined && groupStage.status === StageStatus.COMPLETED;
  const knockoutStarted =
    knockoutStage !== undefined && knockoutStage.status !== StageStatus.PENDING;

  switch (section) {
    case ConfigurationSection.GROUP_STAGE:
    case ConfigurationSection.DRAW:
      return groupStarted;

    case ConfigurationSection.QUALIFICATION:
      return groupCompleted || knockoutStarted;

    case ConfigurationSection.KNOCKOUT:
      return knockoutStarted;

    // Scoring and standings rules lock for EXISTING matches through the per-match
    // snapshot, so the section itself only hard-locks once every stage is under way.
    case ConfigurationSection.SCORING:
    case ConfigurationSection.STANDINGS:
      return groupStarted && knockoutStarted;

    default:
      return false;
  }
}

export interface ConfigurationChange {
  readonly sections: readonly ConfigurationSection[];
  readonly next: TournamentConfiguration;
  /** A written reason, required to force a change to a locked section. */
  readonly overrideReason?: string;
}

/**
 * Applies a configuration change, respecting locks.
 *
 * The version is bumped on every accepted change: an edit made after a stage was
 * activated applies only to stages activated afterwards.
 */
export function applyConfigurationChange(
  current: TournamentConfiguration,
  change: ConfigurationChange,
  context: LockContext,
): Result<TournamentConfiguration, DomainError> {
  const locked = change.sections.filter((section) => isSectionLocked(section, context));

  if (locked.length > 0) {
    const reason = change.overrideReason?.trim() ?? '';
    if (reason.length === 0) {
      return err(
        domainError(
          DomainErrorCode.CONFIGURATION_LOCKED,
          `Bagian pengaturan ini sudah terkunci karena babaknya sudah berjalan: ${locked.map((section) => SECTION_LABEL[section]).join(', ')}`,
          { lockedSections: locked },
        ),
      );
    }
    // The override is permitted, but the caller now owns the consequences: it must
    // audit the change and recompute every derived artefact affected by it.
  }

  return ok({ ...change.next, version: current.version + 1 });
}

/**
 * Freezes the configuration a stage is activated with.
 *
 * The returned snapshot is what the stage reads from then on, which is why a later
 * edit — even a forced one — cannot retroactively change a played match.
 */
export function freezeStageConfiguration(
  configuration: TournamentConfiguration,
): TournamentConfiguration {
  // A deep clone keeps the snapshot independent of any later mutation of the live
  // configuration object by the caller.
  return deepClone(configuration);
}
