import { invalidConfiguration, insufficientTeams } from '../errors/constructors.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';

/**
 * Round-robin fixture generation by the circle method / Berger tables
 * (tournament-rules.md §6.1).
 *
 * The algorithm works on GROUP POSITIONS (1..n), never on team ids. That is what
 * makes the fixture list stable: re-creating a team, or renaming it, cannot change
 * the schedule. The caller maps positions to teams afterwards.
 *
 * Guarantees, all covered by tests:
 *   - every unordered pair meets exactly `matchesPerOpponent` times
 *   - no position appears twice in the same round
 *   - output is fully deterministic for a given (n, matchesPerOpponent)
 *   - odd counts are handled by an explicit virtual bye that is then discarded
 */

/** A generated fixture, expressed in group positions. */
export interface PositionFixture {
  readonly roundNumber: number;
  /** 1-based position within the group. */
  readonly homePosition: number;
  readonly awayPosition: number;
  /** Index of this fixture within its round, for stable ordering. */
  readonly indexInRound: number;
}

/** The sentinel used for the virtual opponent that pads an odd-sized group. */
const BYE_POSITION = -1;

export interface RoundRobinOptions {
  /** 1 = single round robin, 2 = double (home and away swapped), and so on. */
  readonly matchesPerOpponent: number;
}

/**
 * Generates the full fixture list for a group of `teamCount` positions.
 *
 * Returns `matchesPerOpponent * n * (n - 1) / 2` fixtures across
 * `matchesPerOpponent * (n - 1)` rounds (or `n` rounds per cycle when `n` is odd,
 * since one position rests each round).
 */
export function generateRoundRobin(
  teamCount: number,
  options: RoundRobinOptions,
): Result<PositionFixture[], DomainError> {
  if (!Number.isInteger(teamCount) || teamCount < 2) {
    return err(insufficientTeams(teamCount, 2));
  }
  if (!Number.isInteger(options.matchesPerOpponent) || options.matchesPerOpponent < 1) {
    return err(
      invalidConfiguration('Jumlah bertemu tiap lawan harus bilangan bulat minimal 1', {
        matchesPerOpponent: options.matchesPerOpponent,
      }),
    );
  }

  const singleCycle = generateSingleCycle(teamCount);
  const roundsPerCycle = teamCount % 2 === 0 ? teamCount - 1 : teamCount;

  const fixtures: PositionFixture[] = [];

  for (let cycle = 0; cycle < options.matchesPerOpponent; cycle += 1) {
    // Each additional cycle repeats the schedule with home and away swapped, so a
    // double round robin gives every pair one fixture on each side.
    const swap = cycle % 2 === 1;
    for (const fixture of singleCycle) {
      fixtures.push({
        roundNumber: fixture.roundNumber + cycle * roundsPerCycle,
        homePosition: swap ? fixture.awayPosition : fixture.homePosition,
        awayPosition: swap ? fixture.homePosition : fixture.awayPosition,
        indexInRound: fixture.indexInRound,
      });
    }
  }

  return ok(fixtures);
}

/**
 * One complete cycle: every pair meets exactly once.
 *
 * Standard circle method — position 1 is fixed and the remaining positions rotate.
 * An odd count is padded with a virtual bye whose fixtures are discarded, which is
 * how one real position comes to rest each round.
 */
function generateSingleCycle(teamCount: number): PositionFixture[] {
  const isOdd = teamCount % 2 === 1;
  const paddedCount = isOdd ? teamCount + 1 : teamCount;

  // Working ring: the fixed anchor followed by the rotating positions.
  // Positions are 1-based; the padding entry is BYE_POSITION.
  const ring: number[] = [];
  for (let position = 1; position <= teamCount; position += 1) ring.push(position);
  if (isOdd) ring.push(BYE_POSITION);

  const roundCount = paddedCount - 1;
  const half = paddedCount / 2;
  const fixtures: PositionFixture[] = [];

  for (let round = 0; round < roundCount; round += 1) {
    let indexInRound = 0;

    for (let pairing = 0; pairing < half; pairing += 1) {
      const first = ring[pairing] as number;
      const second = ring[paddedCount - 1 - pairing] as number;

      if (first === BYE_POSITION || second === BYE_POSITION) continue;

      // Sides are taken straight from the ring, which reproduces the documented
      // worked example (tournament-rules.md §6.1). Home and away carry no competitive
      // meaning in badminton; a double round robin swaps them on the second cycle.
      fixtures.push({
        roundNumber: round + 1,
        homePosition: first,
        awayPosition: second,
        indexInRound,
      });
      indexInRound += 1;
    }

    rotate(ring);
  }

  return fixtures;
}

/** Rotates every element except the first, which stays anchored. */
function rotate(ring: number[]): void {
  if (ring.length < 3) return;
  const last = ring[ring.length - 1] as number;
  for (let index = ring.length - 1; index > 1; index -= 1) {
    ring[index] = ring[index - 1] as number;
  }
  ring[1] = last;
}

/** Total fixtures a group of `teamCount` produces. */
export function countRoundRobinFixtures(
  teamCount: number,
  matchesPerOpponent: number,
): number {
  if (teamCount < 2) return 0;
  return (teamCount * (teamCount - 1) * matchesPerOpponent) / 2;
}
