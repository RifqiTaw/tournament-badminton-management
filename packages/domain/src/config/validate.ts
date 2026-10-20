import { invalidConfiguration } from '../errors/constructors.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { allDistinct, nextPowerOfTwo } from '../support/collections.js';
import { TournamentFormat } from '../types/enums.js';
import { resolveRoundScoring, WalkoverPolicy } from './scoring-rules.js';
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
        issue('groupStage.enabled', 'Format sistem gugur saja tidak memakai fase grup'),
      );
    }
    if (!knockout.enabled) {
      issues.push(
        issue('knockout.enabled', 'Format sistem gugur saja wajib memakai babak gugur'),
      );
    }
  }

  if (config.format === TournamentFormat.GROUP_KNOCKOUT && !groupStage.enabled) {
    issues.push(
      issue('groupStage.enabled', 'Format dengan fase grup wajib memakai fase grup'),
    );
  }

  if (groupStage.enabled) {
    if (!Number.isInteger(groupStage.groupCount) || groupStage.groupCount < 1) {
      issues.push(issue('groupStage.groupCount', 'Jumlah grup harus bilangan bulat minimal 1'));
    }
    if (!Number.isInteger(groupStage.teamsPerGroup) || groupStage.teamsPerGroup < 2) {
      issues.push(issue('groupStage.teamsPerGroup', 'Tim per grup harus bilangan bulat minimal 2'));
    }
    if (
      !Number.isInteger(groupStage.matchesPerOpponent) ||
      groupStage.matchesPerOpponent < 1
    ) {
      issues.push(
        issue('groupStage.matchesPerOpponent', 'Jumlah bertemu tiap lawan harus bilangan bulat minimal 1'),
      );
    }

    if (!Number.isInteger(qualification.topNPerGroup) || qualification.topNPerGroup < 1) {
      issues.push(issue('qualification.topNPerGroup', 'Jumlah lolos per grup harus bilangan bulat minimal 1'));
    }
    if (qualification.topNPerGroup > groupStage.teamsPerGroup) {
      issues.push(
        issue(
          'qualification.topNPerGroup',
          `Lolos per grup (${qualification.topNPerGroup}) tidak boleh lebih dari tim per grup (${groupStage.teamsPerGroup})`,
        ),
      );
    }
    if (qualification.includeBestThirds && qualification.bestThirdCount < 1) {
      issues.push(
        issue(
          'qualification.bestThirdCount',
          'Jumlah peringkat ketiga terbaik minimal 1 jika opsi itu aktif',
        ),
      );
    }
    if (!qualification.includeBestThirds && qualification.bestThirdCount !== 0) {
      issues.push(
        issue(
          'qualification.bestThirdCount',
          'Jumlah peringkat ketiga terbaik harus 0 jika opsi itu tidak aktif',
        ),
      );
    }
    if (qualification.bestThirdCount > groupStage.groupCount) {
      issues.push(
        issue(
          'qualification.bestThirdCount',
          `Jumlah peringkat ketiga terbaik (${qualification.bestThirdCount}) tidak boleh lebih dari jumlah grup (${groupStage.groupCount})`,
        ),
      );
    }
    if (qualification.bestThirdComparison.includes(TieBreakerId.HEAD_TO_HEAD)) {
      issues.push(
        issue(
          'qualification.bestThirdComparison',
          'Pertemuan langsung tidak bisa dipakai untuk membandingkan tim antar grup',
        ),
      );
    }
    for (const id of qualification.bestThirdComparison) {
      if (!KNOWN_TIE_BREAKERS.has(id)) {
        issues.push(
          issue('qualification.bestThirdComparison', `Penentu peringkat tidak dikenal: "${String(id)}"`),
        );
      }
    }
  }

  if (knockout.enabled && knockout.bracketSizePolicy === BracketSizePolicy.PRELIMINARY_ROUND) {
    issues.push(
      issue(
        'knockout.bracketSizePolicy',
        'Ukuran bagan dengan babak penyisihan belum tersedia',
      ),
    );
  }

  issues.push(...validateRoundOverrides(config));

  if (standings.tieBreakers.length === 0) {
    issues.push(issue('standings.tieBreakers', 'Pilih minimal satu penentu peringkat'));
  }
  if (!allDistinct(standings.tieBreakers)) {
    issues.push(issue('standings.tieBreakers', 'Penentu peringkat tidak boleh dobel'));
  }
  for (const id of standings.tieBreakers) {
    if (!KNOWN_TIE_BREAKERS.has(id)) {
      issues.push(issue('standings.tieBreakers', `Penentu peringkat tidak dikenal: "${String(id)}"`));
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
        'Aturan walkover "menang skor penuh" memberi poin buatan, jadi "Hitung poin walkover" harus aktif',
      ),
    );
  }

  if (draw.useSeeds && (!Number.isInteger(draw.seedCount) || draw.seedCount < 0)) {
    issues.push(issue('draw.seedCount', 'Jumlah unggulan harus bilangan bulat 0 atau lebih'));
  }

  if (issues.length > 0) {
    return err(
      invalidConfiguration(`Pengaturan tidak valid: ${issues.map((entry) => entry.message).join('; ')}`, {
        issues,
      }),
    );
  }
  return ok(config);
}

function validateScoring(scoring: ScoringRules): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!Number.isInteger(scoring.bestOf) || scoring.bestOf < 1) {
    issues.push(issue('scoring.bestOf', 'Jumlah gim (best of) harus bilangan bulat minimal 1'));
  } else if (scoring.bestOf % 2 === 0) {
    issues.push(issue('scoring.bestOf', `Jumlah gim (best of) harus ganjil, bukan ${scoring.bestOf}`));
  }

  issues.push(...validateSetRuleShape('scoring', scoring));

  if (scoring.decidingSetRules !== null) {
    issues.push(...validateSetRuleShape('scoring.decidingSetRules', scoring.decidingSetRules));
  }

  return issues;
}

/**
 * Validates every round override by resolving its effective rules against the
 * category default and checking that result with the same `validateSetRuleShape`
 * every category-level `scoring` document is held to — an override cannot produce an
 * effective configuration the engine would otherwise reject (requirement 6).
 */
function validateRoundOverrides(config: TournamentConfiguration): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seenRounds = new Set<number>();

  config.knockout.roundOverrides.forEach((override, index) => {
    const prefix = `knockout.roundOverrides[${index}]`;

    if (!Number.isInteger(override.roundNumber) || override.roundNumber < 1) {
      issues.push(issue(`${prefix}.roundNumber`, 'Nomor babak harus bilangan bulat minimal 1'));
    } else if (seenRounds.has(override.roundNumber)) {
      issues.push(
        issue(`${prefix}.roundNumber`, `Babak ${override.roundNumber} punya lebih dari satu aturan skor`),
      );
    } else {
      seenRounds.add(override.roundNumber);
    }

    const resolved = resolveRoundScoring(config.scoring, [override], override.roundNumber);
    if (override.bestOf !== undefined) {
      if (!Number.isInteger(resolved.bestOf) || resolved.bestOf < 1) {
        issues.push(issue(`${prefix}.bestOf`, 'Jumlah gim (best of) harus bilangan bulat minimal 1'));
      } else if (resolved.bestOf % 2 === 0) {
        issues.push(issue(`${prefix}.bestOf`, `Jumlah gim (best of) harus ganjil, bukan ${resolved.bestOf}`));
      }
    }
    issues.push(...validateSetRuleShape(prefix, resolved));
  });

  return issues;
}

function validateSetRuleShape(
  prefix: string,
  rules: { pointsToWin: number; winBy: number; maxPoints: number | null },
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!Number.isInteger(rules.pointsToWin) || rules.pointsToWin < 1) {
    issues.push(issue(`${prefix}.pointsToWin`, 'Poin untuk menang harus bilangan bulat minimal 1'));
  }
  if (!Number.isInteger(rules.winBy) || rules.winBy < 1) {
    issues.push(issue(`${prefix}.winBy`, 'Selisih menang harus bilangan bulat minimal 1'));
  }
  if (rules.maxPoints !== null) {
    if (!Number.isInteger(rules.maxPoints)) {
      issues.push(issue(`${prefix}.maxPoints`, 'Poin maksimal harus bilangan bulat atau dikosongkan'));
    } else if (rules.maxPoints < rules.pointsToWin) {
      issues.push(
        issue(
          `${prefix}.maxPoints`,
          `Poin maksimal (${rules.maxPoints}) tidak boleh kurang dari poin untuk menang (${rules.pointsToWin})`,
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
      invalidConfiguration('Dibutuhkan minimal 2 tim', {
        issues: [issue('teamCount', 'Jumlah tim harus bilangan bulat minimal 2')],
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
          `Aturan ukuran grup "ketat" butuh tepat ${capacity} tim (${groupStage.groupCount} × ${groupStage.teamsPerGroup}), sekarang ${teamCount}`,
        ),
      );
    }
    if (teamCount > capacity) {
      issues.push(
        issue(
          'groupStage.groupCount',
          `Kapasitas ${capacity} tim, tetapi ada ${teamCount} tim`,
        ),
      );
    }
    if (teamCount < groupStage.groupCount * 2) {
      issues.push(
        issue(
          'groupStage.groupCount',
          `${groupStage.groupCount} grup butuh minimal ${groupStage.groupCount * 2} tim, sekarang ${teamCount}`,
        ),
      );
    }

    groupSizes = computeGroupSizes(teamCount, groupStage.groupCount, groupStage.groupSizePolicy);

    const smallestGroup = Math.min(...groupSizes);
    if (groupSizes.length > 0 && qualification.topNPerGroup > smallestGroup) {
      issues.push(
        issue(
          'qualification.topNPerGroup',
          `Lolos per grup (${qualification.topNPerGroup}) lebih dari ukuran grup terkecil (${smallestGroup})`,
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
        issue('qualification', `Bagan butuh minimal 2 tim lolos, rencana ini hanya ${totalQualifiers}`),
      );
    } else if (knockout.bracketSizePolicy === BracketSizePolicy.EXACT) {
      bracketSize = totalQualifiers;
      if ((bracketSize & (bracketSize - 1)) !== 0) {
        issues.push(
          issue(
            'knockout.bracketSizePolicy',
            `Ukuran bagan "harus pas" butuh jumlah tim lolos 2/4/8/16, rencana ini ${totalQualifiers}`,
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
      invalidConfiguration(`Pengaturan tidak cocok untuk ${teamCount} tim: ${issues.map((entry) => entry.message).join('; ')}`, {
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
