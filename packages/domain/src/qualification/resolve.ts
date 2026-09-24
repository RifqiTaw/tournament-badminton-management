import type {
  QualificationConfiguration,
  TieBreakerId,
} from '../config/tournament-configuration.js';
import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import {
  insufficientQualifiers,
  unresolvedTieBlocksQualification,
} from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { sorted } from '../support/collections.js';
import { QualificationStatus, TeamStatus } from '../types/enums.js';
import type { TeamId } from '../types/entities.js';
import { crossGroupMetric } from '../standings/tiebreakers/registry.js';
import type { StandingsRow, StandingsTable } from '../standings/types.js';

/**
 * Qualification: turning finished group tables into a seeded participant list
 * (knockout-rules.md §3.1, standings-and-tiebreakers.md §7).
 *
 * The engine either returns a complete, ordered list of qualifiers or it refuses.
 * It never returns a partially-valid list, because a caller could then accidentally
 * build a bracket from an ambiguous result.
 */

export interface Qualifier {
  readonly teamId: TeamId;
  readonly groupId: string;
  /** Position within the team's own group. */
  readonly groupRank: number;
  /** 1-based seed in the knockout bracket. */
  readonly seed: number;
  /** True when this team came in as one of the best teams below the cut-off. */
  readonly viaBestThird: boolean;
}

export interface QualificationWarning {
  readonly code: 'SEED_ORDER_TIE';
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface QualificationResult {
  readonly qualifiers: readonly Qualifier[];
  readonly warnings: readonly QualificationWarning[];
}

export interface QualificationInput {
  /** One table per group, in group display order. */
  readonly tables: readonly StandingsTable[];
  readonly qualification: QualificationConfiguration;
}

interface Candidate {
  readonly row: StandingsRow;
  readonly groupId: string;
  readonly groupIndex: number;
  readonly groupSize: number;
}

export function resolveQualifiers(
  input: QualificationInput,
): Result<QualificationResult, DomainError> {
  const { tables, qualification } = input;
  const { topNPerGroup } = qualification;

  if (tables.length === 0) {
    return err(
      domainError(DomainErrorCode.INVALID_QUALIFICATION, 'No group tables were supplied'),
    );
  }

  // A group whose matches are not all terminal cannot yield qualifiers.
  for (const table of tables) {
    if (!table.isComplete) {
      return err(
        domainError(
          DomainErrorCode.STAGE_NOT_COMPLETE,
          `Group "${table.groupId}" still has matches that are not terminal`,
          { groupId: table.groupId },
        ),
      );
    }
  }

  // An unresolved tie that straddles a cut-off blocks everything downstream. This is
  // the single most important gate in the system (tournament-lifecycle.md §3).
  for (const table of tables) {
    for (const tie of table.unresolvedTies) {
      if (tie.blocksQualification) {
        return err(
          unresolvedTieBlocksQualification(table.groupId, tie.teamIds, tie.tieGroupId),
        );
      }
    }
  }

  const warnings: QualificationWarning[] = [];

  // Group sizes differing makes raw totals incomparable across groups, so metrics are
  // normalised to per-match averages (§7 rule 2).
  const groupSizes = tables.map((table) => table.rows.length);
  const sizesDiffer = new Set(groupSizes).size > 1;
  const normalise = sizesDiffer && qualification.normaliseAcrossUnequalGroups;

  /**
   * Each group's eligible teams in finishing order.
   *
   * A withdrawn or disqualified team stays in the table but cannot advance
   * (tournament-lifecycle.md §8.1), so it is skipped and the next eligible team takes
   * the place. A withdrawal therefore costs that team its spot without shrinking the
   * bracket — which is what an organiser expects, and what keeps the qualifier count
   * predictable from the configuration.
   */
  const eligibleByGroup = tables.map((table, groupIndex) =>
    table.rows
      .filter(
        (row) =>
          row.teamStatus === TeamStatus.ACTIVE &&
          row.qualificationStatus !== QualificationStatus.TIE_UNRESOLVED,
      )
      .map<Candidate>((row) => ({
        row,
        groupId: table.groupId,
        groupIndex,
        groupSize: table.rows.length,
      })),
  );

  /** The teams occupying qualifying position `position` (0-based) in each group. */
  const candidatesAtPosition = (position: number): Candidate[] =>
    eligibleByGroup
      .map((group) => group[position])
      .filter((candidate): candidate is Candidate => candidate !== undefined);

  // Automatic qualifiers: positions 1..topNPerGroup, position-major so that all group
  // winners precede all runners-up (knockout-rules.md §3.1).
  const automatic: Candidate[] = [];
  for (let position = 0; position < topNPerGroup; position += 1) {
    const atPosition = candidatesAtPosition(position);
    const ordered = orderAcrossGroups(
      atPosition,
      qualification.bestThirdComparison,
      normalise,
      warnings,
      position + 1,
    );
    automatic.push(...ordered);
  }

  // Best teams from the rank immediately below the cut-off, used to top the bracket
  // up. With topNPerGroup = 2 that rank is third place, which is where the
  // configuration field's name comes from.
  const bestThirds: Candidate[] = [];
  if (qualification.includeBestThirds && qualification.bestThirdCount > 0) {
    const nextRank = topNPerGroup + 1;
    const pool = candidatesAtPosition(topNPerGroup);

    if (pool.length < qualification.bestThirdCount) {
      return err(
        domainError(
          DomainErrorCode.INVALID_QUALIFICATION,
          `Only ${pool.length} teams are available at rank ${nextRank}, but ${qualification.bestThirdCount} are required`,
          { available: pool.length, required: qualification.bestThirdCount, rank: nextRank },
        ),
      );
    }

    const ordered = orderAcrossGroups(
      pool,
      qualification.bestThirdComparison,
      normalise,
      warnings,
      nextRank,
    );

    // Selecting best thirds is a cut, so a tie spanning it genuinely blocks — unlike
    // a tie that only affects seed order (§7).
    const cutIndex = qualification.bestThirdCount;
    const lastIn = ordered[cutIndex - 1];
    const firstOut = ordered[cutIndex];
    if (
      lastIn !== undefined &&
      firstOut !== undefined &&
      compareCrossGroup(
        lastIn,
        firstOut,
        qualification.bestThirdComparison,
        normalise,
      ) === 0
    ) {
      const tiedTeamIds = ordered
        .filter(
          (candidate) =>
            compareCrossGroup(
              candidate,
              lastIn,
              qualification.bestThirdComparison,
              normalise,
            ) === 0,
        )
        .map((candidate) => candidate.row.teamId);

      return err(
        domainError(
          DomainErrorCode.UNRESOLVED_TIE_BLOCKS_QUALIFICATION,
          `Teams at rank ${nextRank} cannot be separated across groups for the final qualifying place`,
          { teamIds: tiedTeamIds, rank: nextRank },
        ),
      );
    }

    bestThirds.push(...ordered.slice(0, qualification.bestThirdCount));
  }

  const all = [...automatic, ...bestThirds];

  if (all.length < 2) {
    return err(insufficientQualifiers(all.length, 2));
  }

  const qualifiers: Qualifier[] = all.map((candidate, index) => ({
    teamId: candidate.row.teamId,
    groupId: candidate.groupId,
    groupRank: candidate.row.rank,
    seed: index + 1,
    viaBestThird: bestThirds.includes(candidate),
  }));

  return ok({ qualifiers, warnings });
}

/**
 * Orders teams that share a group rank, using the configured cross-group metrics.
 *
 * A tie here affects only seed order, not who qualifies, so it does not block. It is
 * settled by group display order — deterministic, explainable, and recorded as a
 * warning so an organiser can see it happened.
 */
function orderAcrossGroups(
  candidates: readonly Candidate[],
  metrics: readonly TieBreakerId[],
  normalise: boolean,
  warnings: QualificationWarning[],
  rank: number,
): Candidate[] {
  const ordered = sorted([...candidates], (a, b) => {
    const comparison = compareCrossGroup(a, b, metrics, normalise);
    if (comparison !== 0) return comparison;
    return a.groupIndex - b.groupIndex;
  });

  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1] as Candidate;
    const current = ordered[index] as Candidate;
    if (compareCrossGroup(previous, current, metrics, normalise) === 0) {
      warnings.push({
        code: 'SEED_ORDER_TIE',
        message: `Teams at rank ${rank} could not be separated on the configured metrics; seed order falls back to group order`,
        details: {
          rank,
          teamIds: [previous.row.teamId, current.row.teamId],
        },
      });
    }
  }

  return ordered;
}

/** Negative when `a` should rank ahead of `b`. */
function compareCrossGroup(
  a: Candidate,
  b: Candidate,
  metrics: readonly TieBreakerId[],
  normalise: boolean,
): number {
  for (const metric of metrics) {
    const scoreA = crossGroupMetric(metric, a.row, normalise);
    const scoreB = crossGroupMetric(metric, b.row, normalise);
    // A metric that is meaningless across groups (head-to-head) returns null and is
    // silently skipped, as §7 rule 4 requires.
    if (scoreA === null || scoreB === null) continue;
    if (scoreA !== scoreB) return scoreB - scoreA;
  }
  return 0;
}
