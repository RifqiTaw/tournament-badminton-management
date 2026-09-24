import { computeGroupSizes } from '../config/validate.js';
import { DrawMethod } from '../config/tournament-configuration.js';
import type { DrawConfiguration, GroupStageConfiguration } from '../config/tournament-configuration.js';
import { insufficientTeams, invalidDraw } from '../errors/constructors.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { sorted } from '../support/collections.js';
import type { SeededRng } from '../support/seeded-rng.js';
import { AssignmentMethod, TeamStatus } from '../types/enums.js';
import type { Team, TeamId } from '../types/entities.js';

/**
 * Group draw (tournament-rules.md §5).
 *
 * Every random choice consumes the injected `SeededRng` (ADR-009), so the same teams
 * plus the same seed always produce the same draw. That is what makes a draw
 * replayable in a test and defensible in a dispute.
 */

export interface DrawnGroup {
  /** "A", "B", ... derived from the group index. */
  readonly name: string;
  readonly displayOrder: number;
  readonly members: readonly DrawnMember[];
}

export interface DrawnMember {
  readonly teamId: TeamId;
  /** 1-based position within the group; drives fixture generation. */
  readonly position: number;
  readonly assignmentMethod: AssignmentMethod;
}

export interface DrawWarning {
  readonly code: 'CLUB_SEPARATION_NOT_SATISFIED' | 'UNEQUAL_GROUP_SIZES';
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface DrawResult {
  readonly groups: readonly DrawnGroup[];
  readonly warnings: readonly DrawWarning[];
  /** The seed actually consumed, recorded so the draw can be replayed. */
  readonly seed: number;
}

export interface GroupDrawInput {
  readonly teams: readonly Team[];
  readonly groupStage: GroupStageConfiguration;
  readonly draw: DrawConfiguration;
  readonly rng: SeededRng;
  /**
   * Explicit placement for `MANUAL` draws: team id -> zero-based group index.
   * Ignored by the other methods.
   */
  readonly manualPlacement?: ReadonlyMap<TeamId, number>;
}

/** Group names follow A, B, ... Z, AA, AB, ... so any group count is supported. */
export function groupName(index: number): string {
  let value = index;
  let name = '';
  do {
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return name;
}

export function executeGroupDraw(input: GroupDrawInput): Result<DrawResult, DomainError> {
  const { groupStage, draw, rng } = input;

  // Withdrawn teams never enter a draw; they are removed from the pool before sizing
  // (tournament-lifecycle.md §8.1).
  const eligible = input.teams.filter((team) => team.status === TeamStatus.ACTIVE);

  if (eligible.length < groupStage.groupCount * 2) {
    return err(insufficientTeams(eligible.length, groupStage.groupCount * 2));
  }

  const sizes = computeGroupSizes(
    eligible.length,
    groupStage.groupCount,
    groupStage.groupSizePolicy,
  );

  const warnings: DrawWarning[] = [];
  if (new Set(sizes).size > 1) {
    warnings.push({
      code: 'UNEQUAL_GROUP_SIZES',
      message:
        'Groups have unequal sizes; cross-group comparisons will be normalised to per-match averages',
      details: { sizes },
    });
  }

  const buckets: TeamId[][] = sizes.map(() => []);

  const placement =
    draw.method === DrawMethod.MANUAL
      ? placeManually(eligible, sizes, input.manualPlacement)
      : placeAutomatically(eligible, sizes, draw, rng, warnings);

  if (!placement.ok) return placement;

  for (const [groupIndex, teamIds] of placement.value.entries()) {
    const bucket = buckets[groupIndex];
    if (bucket) bucket.push(...teamIds);
  }

  const groups: DrawnGroup[] = buckets.map((teamIds, index) => ({
    name: groupName(index),
    displayOrder: index,
    members: teamIds.map((teamId, memberIndex) => ({
      teamId,
      position: memberIndex + 1,
      assignmentMethod:
        draw.method === DrawMethod.MANUAL
          ? AssignmentMethod.MANUAL
          : isSeededTeam(eligible, teamId, draw)
            ? AssignmentMethod.SEEDED
            : AssignmentMethod.RANDOM,
    })),
  }));

  return ok({ groups, warnings, seed: rng.seed });
}

function isSeededTeam(
  teams: readonly Team[],
  teamId: TeamId,
  draw: DrawConfiguration,
): boolean {
  if (!draw.useSeeds) return false;
  const team = teams.find((candidate) => candidate.id === teamId);
  return team?.seed !== undefined && team.seed <= draw.seedCount;
}

function placeManually(
  teams: readonly Team[],
  sizes: readonly number[],
  manualPlacement: ReadonlyMap<TeamId, number> | undefined,
): Result<TeamId[][], DomainError> {
  if (manualPlacement === undefined) {
    return err(invalidDraw('A MANUAL draw requires an explicit manualPlacement map'));
  }

  const buckets: TeamId[][] = sizes.map(() => []);

  for (const team of teams) {
    const groupIndex = manualPlacement.get(team.id);
    if (groupIndex === undefined) {
      return err(
        invalidDraw(`Team "${team.id}" has no manual group placement`, { teamId: team.id }),
      );
    }
    const bucket = buckets[groupIndex];
    if (bucket === undefined) {
      return err(
        invalidDraw(`Team "${team.id}" is placed in group index ${groupIndex}, which does not exist`, {
          teamId: team.id,
          groupIndex,
          groupCount: sizes.length,
        }),
      );
    }
    bucket.push(team.id);
  }

  // The engine validates a manual draw rather than repairing it: an admin who has
  // deliberately made groups uneven should be told, not silently overruled.
  for (const [index, bucket] of buckets.entries()) {
    if (bucket.length === 0) {
      return err(
        invalidDraw(`Group ${groupName(index)} is empty in the manual placement`, {
          groupIndex: index,
        }),
      );
    }
  }

  return ok(buckets);
}

function placeAutomatically(
  teams: readonly Team[],
  sizes: readonly number[],
  draw: DrawConfiguration,
  rng: SeededRng,
  warnings: DrawWarning[],
): Result<TeamId[][], DomainError> {
  const buckets: TeamId[][] = sizes.map(() => []);
  const clubsByGroup: Array<Set<string>> = sizes.map(() => new Set<string>());

  const seeded: Team[] = [];
  const unseeded: Team[] = [];

  if (draw.method === DrawMethod.RANDOM_SEEDED && draw.useSeeds) {
    for (const team of teams) {
      if (team.seed !== undefined && team.seed <= draw.seedCount) seeded.push(team);
      else unseeded.push(team);
    }
  } else {
    unseeded.push(...teams);
  }

  // Protected seeds are distributed first, in snake order, so the strongest teams
  // cannot meet in the group stage (tournament-rules.md §5.3).
  const orderedSeeds = sorted(seeded, (a, b) => (a.seed ?? 0) - (b.seed ?? 0));
  for (const [index, team] of orderedSeeds.entries()) {
    const groupIndex = snakeGroupIndex(index, sizes.length);
    const bucket = buckets[groupIndex];
    if (bucket === undefined || bucket.length >= (sizes[groupIndex] ?? 0)) {
      return err(
        invalidDraw(`Seeded team "${team.id}" cannot be placed: group is already full`, {
          teamId: team.id,
          groupIndex,
        }),
      );
    }
    bucket.push(team.id);
    if (team.clubName !== undefined) clubsByGroup[groupIndex]?.add(team.clubName);
  }

  // Remaining teams are shuffled with the seeded generator and dealt into the groups
  // that still have capacity.
  const pool = rng.shuffle(unseeded);

  for (const team of pool) {
    const candidates = buckets
      .map((bucket, index) => ({ bucket, index }))
      .filter(({ bucket, index }) => bucket.length < (sizes[index] ?? 0));

    if (candidates.length === 0) {
      return err(
        invalidDraw(`No group has capacity for team "${team.id}"`, { teamId: team.id }),
      );
    }

    // Club separation is a best-effort preference, never a hard constraint: a hard
    // one can make a draw unsatisfiable, which is worse than a documented compromise
    // (tournament-rules.md §5.4).
    let chosen = candidates;
    if (draw.separateSameClub && team.clubName !== undefined) {
      const withoutClash = candidates.filter(
        ({ index }) => !clubsByGroup[index]?.has(team.clubName as string),
      );
      if (withoutClash.length > 0) {
        chosen = withoutClash;
      } else {
        warnings.push({
          code: 'CLUB_SEPARATION_NOT_SATISFIED',
          message: `Team "${team.id}" from club "${team.clubName}" could not be separated from a club-mate`,
          details: { teamId: team.id, clubName: team.clubName },
        });
      }
    }

    // Prefer the emptiest group so the deal stays balanced; ties broken by the
    // generator, keeping the draw random but reproducible.
    const minSize = Math.min(...chosen.map(({ bucket }) => bucket.length));
    const emptiest = chosen.filter(({ bucket }) => bucket.length === minSize);
    const pick = emptiest[rng.nextInt(emptiest.length)];
    if (pick === undefined) {
      return err(invalidDraw(`Failed to select a group for team "${team.id}"`));
    }

    pick.bucket.push(team.id);
    if (team.clubName !== undefined) clubsByGroup[pick.index]?.add(team.clubName);
  }

  return ok(buckets);
}

/**
 * Serpentine ("snake") group index for the nth seed across `groupCount` groups:
 * 0,1,2,3 then 3,2,1,0 then 0,1,2,3 ...
 */
export function snakeGroupIndex(seedIndex: number, groupCount: number): number {
  const row = Math.floor(seedIndex / groupCount);
  const column = seedIndex % groupCount;
  return row % 2 === 0 ? column : groupCount - 1 - column;
}
