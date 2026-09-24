import type { DomainError } from '../errors/domain-error.js';
import { notFound } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { sorted } from '../support/collections.js';
import type { GroupMembership, TeamId } from '../types/entities.js';
import { generateRoundRobin } from './circle-method.js';
import type { RoundRobinOptions } from './circle-method.js';

/**
 * Maps generated position fixtures onto actual teams.
 *
 * Kept separate from the circle method so that the scheduling algorithm stays
 * position-based and independently testable, while this thin layer owns the
 * (equally testable) mapping concern.
 */

export interface GroupFixture {
  readonly groupId: string;
  readonly roundNumber: number;
  readonly indexInRound: number;
  readonly homeTeamId: TeamId;
  readonly awayTeamId: TeamId;
}

export function generateGroupFixtures(
  groupId: string,
  memberships: readonly GroupMembership[],
  options: RoundRobinOptions,
): Result<GroupFixture[], DomainError> {
  const ordered = sorted(memberships, (a, b) => a.position - b.position);

  const generated = generateRoundRobin(ordered.length, options);
  if (!generated.ok) return generated;

  const byPosition = new Map<number, TeamId>();
  for (const membership of ordered) {
    byPosition.set(membership.position, membership.teamId);
  }

  const fixtures: GroupFixture[] = [];
  for (const fixture of generated.value) {
    // Positions are 1..n by construction, but the memberships supplied by the caller
    // may not be — a gap is a real data problem and is reported rather than ignored.
    const homeTeamId = byPosition.get(fixture.homePosition);
    const awayTeamId = byPosition.get(fixture.awayPosition);
    if (homeTeamId === undefined) {
      return err(notFound('GroupMembership at position', String(fixture.homePosition)));
    }
    if (awayTeamId === undefined) {
      return err(notFound('GroupMembership at position', String(fixture.awayPosition)));
    }

    fixtures.push({
      groupId,
      roundNumber: fixture.roundNumber,
      indexInRound: fixture.indexInRound,
      homeTeamId,
      awayTeamId,
    });
  }

  return ok(fixtures);
}
