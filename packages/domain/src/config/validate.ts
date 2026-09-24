import { invalidConfiguration } from '../errors/constructors.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { allDistinct, nextPowerOfTwo } from '../support/collections.js';
import { TournamentFormat } from '../types/enums.js';
import { WalkoverPolicy } from './scoring-rules.js';
import type { ScoringRules } from './scoring-rules.js';
import {
  BracketSizePolicy,
  GroupSizePolicy,
  TieBreakerId,
} from './tournament-configuration.js';
import type { TournamentConfiguration } from './tournament-configuration.js';

/**
 * Configuration validation in two tiers (tournament-rules.md §4).
 *
 * Tier 1 is structural and needs nothing but the configuration itself.
 * Tier 2 is contextual and needs the confirmed team count, so it can only run once
 * registration has produced one. Tier 2 problems are warnings while a tournament is
 * still being set up and hard errors at stage activation — the caller decides which,
 * by choosing which function to call.
 */

export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

export interface ConfigurationPlan {
  /** Actual group sizes the draw will produce, in group order. */
  readonly groupSizes: readonly number[];
  readonly totalQualifiers: number;
  readonly bracketSize: number;
  readonly byeCount: number;
  readonly matchesPerGroup: readonly number[];
  readonly totalGroupMatches: number;
  readonly totalKnockoutMatches: number;
}

const KNOWN_TIE_BREAKERS: ReadonlySet<string> = new Set(Object.values(TieBreakerId));

function issue(field: string, message: string): ValidationIssue {
  return { field, message };
}

/** Tier 1 — structural validation. Pure schema-level checks. */
export function validateStructure(
  config: TournamentConfiguration,
): Result<TournamentConfiguration, DomainError> {
  const issues: ValidationIssue[] = [];

  issues.push(...validateScoring(config.scoring));

  const { groupStage, qualification, knockout, standings, draw } = config;

  if (config.format === TournamentFormat.SINGLE_ELIMINATION) {
    if (groupStage.enabled) {
      issues.push(
        issue('groupStage.enabled', 'SINGLE_ELIMINATION requires groupStage.enabled = false'),
      );
    }
    if (!knockout.enabled) {
      issues.push(
        issue('knockout.enabled', 'SINGLE_ELIMINATION requires knockout.enabled = true'),
      );
    }
  }

  if (config.format === TournamentFormat.GROUP_KNOCKOUT && !groupStage.enabled) {
    issues.push(
      issue('groupStage.enabled', 'GROUP_KNOCKOUT requires groupStage.enabled = true'),
    );
  }

  if (groupStage.enabled) {
    if (!Number.isInteger(groupStage.groupCount) || groupStage.groupCount < 1) {
      issues.push(issue('groupStage.groupCount', 'groupCount must be an integer >= 1'));
    }
    if (!Number.isInteger(groupStage.teamsPerGroup) || groupStage.teamsPerGroup < 2) {
      issues.push(issue('groupStage.teamsPerGroup', 'teamsPerGroup must be an integer >= 2'));
    }
    if (
      !Number.isInteger(groupStage.matchesPerOpponent) ||
      groupStage.matchesPerOpponent < 1
    ) {
      issues.push(
        issue('groupStage.matchesPerOpponent', 'matchesPerOpponent must be an integer >= 1'),
      );
    }

    if (!Number.isInteger(qualification.topNPerGroup) || qualification.topNPerGroup < 1) {
      issues.push(issue('qualification.topNPerGroup', 'topNPerGroup must be an integer >= 1'));
    }
    if (qualification.topNPerGroup > groupStage.teamsPerGroup) {
      issues.push(
        issue(
          'qualification.topNPerGroup',
          `topNPerGroup (${qualification.topNPerGroup}) cannot exceed teamsPerGroup (${groupStage.teamsPerGroup})`,
        ),
      );
    }
    if (qualification.includeBestThirds && qualification.bestThirdCount < 1) {
      issues.push(
        issue(
          'qualification.bestThirdCount',
          'bestThirdCount must be >= 1 when includeBestThirds is true',
        ),
      );
    }
    if (!qualification.includeBestThirds && qualification.bestThirdCount !== 0) {
      issues.push(
        issue(
          'qualification.bestThirdCount',
          'bestThirdCount must be 0 when includeBestThirds is false',
        ),
      );
    }
    if (qualification.bestThirdCount > groupStage.groupCount) {
      issues.push(
        issue(
          'qualification.bestThirdCount',
          `bestThirdCount (${qualification.bestThirdCount}) cannot exceed groupCount (${groupStage.groupCount})`,
        ),
      );
    }
    if (qualification.bestThirdComparison.includes(TieBreakerId.HEAD_TO_HEAD)) {
      issues.push(
        issue(
          'qualification.bestThirdComparison',
          'HEAD_TO_HEAD is never valid across groups and must not be configured here',
        ),
      );
    }
    for (const id of qualification.bestThirdComparison) {
      if (!KNOWN_TIE_BREAKERS.has(id)) {
        issues.push(
          issue('qualification.bestThirdComparison', `Unknown tie breaker "${String(id)}"`),
        );
      }
    }
  }

  if (knockout.enabled && knockout.bracketSizePolicy === BracketSizePolicy.PRELIMINARY_ROUND) {
    issues.push(
      issue(
        'knockout.bracketSizePolicy',
        'PRELIMINARY_ROUND is a reserved extension point and is not implemented in V1',
      ),
    );
  }

  if (standings.tieBreakers.length === 0) {
    issues.push(issue('standings.tieBreakers', 'At least one tie breaker must be configured'));
  }
  if (!allDistinct(standings.tieBreakers)) {
    issues.push(issue('standings.tieBreakers', 'Tie breakers must not contain duplicates'));
  }
  for (const id of standings.tieBreakers) {
    if (!KNOWN_TIE_BREAKERS.has(id)) {
      issues.push(issue('standings.tieBreakers', `Unknown tie breaker "${String(id)}"`));
    }
  }

  // The two walkover switches must agree, or the table is quietly confusing
  // (scoring-rules.md §5.1).
  if (
    config.scoring.walkoverPolicy === WalkoverPolicy.CREDIT_FULL_SCORE &&
    !standings.countWalkoverPoints
  ) {
    issues.push(
      issue(
        'standings.countWalkoverPoints',
        'walkoverPolicy CREDIT_FULL_SCORE credits synthetic points, so countWalkoverPoints must be true',
      ),
    );
  }

  if (draw.useSeeds && (!Number.isInteger(draw.seedCount) || draw.seedCount < 0)) {
    issues.push(issue('draw.seedCount', 'seedCount must be a non-negative integer'));
  }

  if (issues.length > 0) {
    return err(
      invalidConfiguration('Configuration failed structural validation', {
        issues,
      }),
    );
  }
  return ok(config);
}

function validateScoring(scoring: ScoringRules): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!Number.isInteger(scoring.bestOf) || scoring.bestOf < 1) {
    issues.push(issue('scoring.bestOf', 'bestOf must be an integer >= 1'));
  } else if (scoring.bestOf % 2 === 0) {
    issues.push(issue('scoring.bestOf', `bestOf must be odd, received ${scoring.bestOf}`));
  }

  issues.push(...validateSetRuleShape('scoring', scoring));

  if (scoring.decidingSetRules !== null) {
    issues.push(...validateSetRuleShape('scoring.decidingSetRules', scoring.decidingSetRules));
  }

  return issues;
}

function validateSetRuleShape(
  prefix: string,
  rules: { pointsToWin: number; winBy: number; maxPoints: number | null },
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!Number.isInteger(rules.pointsToWin) || rules.pointsToWin < 1) {
    issues.push(issue(`${prefix}.pointsToWin`, 'pointsToWin must be an integer >= 1'));
  }
  if (!Number.isInteger(rules.winBy) || rules.winBy < 1) {
    issues.push(issue(`${prefix}.winBy`, 'winBy must be an integer >= 1'));
  }
  if (rules.maxPoints !== null) {
    if (!Number.isInteger(rules.maxPoints)) {
      issues.push(issue(`${prefix}.maxPoints`, 'maxPoints must be an integer or null'));
    } else if (rules.maxPoints < rules.pointsToWin) {
      issues.push(
        issue(
          `${prefix}.maxPoints`,
          `maxPoints (${rules.maxPoints}) must be >= pointsToWin (${rules.pointsToWin})`,
        ),
      );
    }
  }
  return issues;
}

/**
 * Tier 2 — contextual validation against a real team count.
 *
 * Returns the concrete plan the configuration will produce, which is what the admin
 * UI shows as a preview ("4 groups of 4, 8 qualifiers, bracket of 8, 0 byes") before
 * anything is committed.
 */
export function validateAgainstTeamCount(
  config: TournamentConfiguration,
  teamCount: number,
): Result<ConfigurationPlan, DomainError> {
  const structural = validateStructure(config);
  if (!structural.ok) return structural;

  const issues: ValidationIssue[] = [];
  const { groupStage, qualification, knockout } = config;

  if (!Number.isInteger(teamCount) || teamCount < 2) {
    return err(
      invalidConfiguration('At least 2 teams are required', {
        issues: [issue('teamCount', 'teamCount must be an integer >= 2')],
      }),
    );
  }

  let groupSizes: number[] = [];

  if (groupStage.enabled) {
    const capacity = groupStage.groupCount * groupStage.teamsPerGroup;

    if (groupStage.groupSizePolicy === GroupSizePolicy.STRICT && teamCount !== capacity) {
      issues.push(
        issue(
          'groupStage.groupSizePolicy',
          `STRICT requires exactly ${capacity} teams (${groupStage.groupCount} x ${groupStage.teamsPerGroup}), received ${teamCount}`,
        ),
      );
    }
    if (teamCount > capacity) {
      issues.push(
        issue(
          'groupStage.groupCount',
          `Capacity is ${capacity} teams but ${teamCount} were provided`,
        ),
      );
    }
    if (teamCount < groupStage.groupCount * 2) {
      issues.push(
        issue(
          'groupStage.groupCount',
          `${groupStage.groupCount} groups need at least ${groupStage.groupCount * 2} teams, received ${teamCount}`,
        ),
      );
    }

    groupSizes = computeGroupSizes(teamCount, groupStage.groupCount, groupStage.groupSizePolicy);

    const smallestGroup = Math.min(...groupSizes);
    if (groupSizes.length > 0 && qualification.topNPerGroup > smallestGroup) {
      issues.push(
        issue(
          'qualification.topNPerGroup',
          `topNPerGroup (${qualification.topNPerGroup}) exceeds the smallest group size (${smallestGroup})`,
        ),
      );
    }
  }

  const totalQualifiers = groupStage.enabled
    ? groupStage.groupCount * qualification.topNPerGroup + qualification.bestThirdCount
    : teamCount;

  let bracketSize = 0;
  let byeCount = 0;

  if (knockout.enabled) {
    if (totalQualifiers < 2) {
      issues.push(
        issue('qualification', `A bracket needs at least 2 qualifiers, plan yields ${totalQualifiers}`),
      );
    } else if (knockout.bracketSizePolicy === BracketSizePolicy.EXACT) {
      bracketSize = totalQualifiers;
      if ((bracketSize & (bracketSize - 1)) !== 0) {
        issues.push(
          issue(
            'knockout.bracketSizePolicy',
            `EXACT requires a power-of-two qualifier count, plan yields ${totalQualifiers}`,
          ),
        );
      }
    } else {
      bracketSize = nextPowerOfTwo(totalQualifiers);
      byeCount = bracketSize - totalQualifiers;
    }
  }

  if (issues.length > 0) {
    return err(
      invalidConfiguration('Configuration is not valid for this team count', {
        issues,
        teamCount,
      }),
    );
  }

  const matchesPerGroup = groupSizes.map(
    (size) => (size * (size - 1) * groupStage.matchesPerOpponent) / 2,
  );

  return ok({
    groupSizes,
    totalQualifiers,
    bracketSize,
    byeCount,
    matchesPerGroup,
    totalGroupMatches: matchesPerGroup.reduce((total, value) => total + value, 0),
    totalKnockoutMatches:
      bracketSize > 0 ? bracketSize - 1 + (knockout.thirdPlaceMatch ? 1 : 0) : 0,
  });
}

/**
 * Group sizes for a team count (tournament-rules.md §5.1).
 *
 * `BALANCED_REMAINDER` distributes as evenly as possible: the first `remainder`
 * groups get one extra team.
 */
export function computeGroupSizes(
  teamCount: number,
  groupCount: number,
  policy: GroupSizePolicy,
): number[] {
  if (groupCount < 1) return [];
  const base = Math.floor(teamCount / groupCount);
  const remainder = teamCount % groupCount;

  if (policy === GroupSizePolicy.STRICT && remainder !== 0) {
    // The caller has already been told this is invalid; report the even split so the
    // preview stays useful rather than throwing a second time.
    return Array.from({ length: groupCount }, () => base);
  }

  return Array.from({ length: groupCount }, (_unused, index) =>
    index < remainder ? base + 1 : base,
  );
}
