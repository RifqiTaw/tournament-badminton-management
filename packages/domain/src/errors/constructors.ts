import { DomainErrorCode, domainError } from './domain-error.js';
import type { DomainError } from './domain-error.js';

/**
 * Named constructors for the errors the engine raises most often.
 *
 * These exist so that error `details` stay consistent across call sites — the API
 * layer can rely on `details.teamIds` always meaning the same thing.
 */

export function invalidConfiguration(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(DomainErrorCode.INVALID_CONFIGURATION, message, details);
}

export function invalidScore(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(DomainErrorCode.INVALID_SCORE, message, details);
}

export function setNotWon(
  homeScore: number,
  awayScore: number,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(
    DomainErrorCode.SET_NOT_WON,
    `Set score ${homeScore}-${awayScore} does not satisfy the set win condition`,
    { homeScore, awayScore, ...details },
  );
}

export function scoreExceedsCap(
  homeScore: number,
  awayScore: number,
  maxPoints: number,
): DomainError {
  return domainError(
    DomainErrorCode.SCORE_EXCEEDS_CAP,
    `Set score ${homeScore}-${awayScore} exceeds the maximum of ${maxPoints}`,
    { homeScore, awayScore, maxPoints },
  );
}

export function invalidMatchTransition(
  from: string,
  command: string,
  reason: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(
    DomainErrorCode.INVALID_MATCH_TRANSITION,
    `Cannot apply "${command}" to a match in state "${from}": ${reason}`,
    { from, command, reason, ...details },
  );
}

export function invalidStateTransition(
  entity: string,
  from: string,
  to: string,
  reason: string,
): DomainError {
  return domainError(
    DomainErrorCode.INVALID_STATE_TRANSITION,
    `Cannot move ${entity} from "${from}" to "${to}": ${reason}`,
    { entity, from, to, reason },
  );
}

export function invalidDraw(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(DomainErrorCode.INVALID_DRAW, message, details);
}

export function insufficientTeams(actual: number, required: number): DomainError {
  return domainError(
    DomainErrorCode.INSUFFICIENT_TEAMS,
    `Not enough teams: ${actual} provided, at least ${required} required`,
    { actual, required },
  );
}

export function unresolvedTieBlocksQualification(
  groupId: string,
  teamIds: readonly string[],
  tieGroupId: string,
): DomainError {
  return domainError(
    DomainErrorCode.UNRESOLVED_TIE_BLOCKS_QUALIFICATION,
    `An unresolved tie in group "${groupId}" spans the qualification cut-off`,
    { groupId, teamIds: [...teamIds], tieGroupId },
  );
}

export function insufficientQualifiers(actual: number, required: number): DomainError {
  return domainError(
    DomainErrorCode.INSUFFICIENT_QUALIFIERS,
    `Not enough qualifiers to build a bracket: ${actual} resolved, at least ${required} required`,
    { actual, required },
  );
}

export function invalidBracketState(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(DomainErrorCode.INVALID_BRACKET_STATE, message, details);
}

export function invalidTeamState(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return domainError(DomainErrorCode.INVALID_TEAM_STATE, message, details);
}

export function notFound(entity: string, id: string): DomainError {
  return domainError(DomainErrorCode.NOT_FOUND, `${entity} "${id}" was not found`, {
    entity,
    id,
  });
}

export function unsupportedStrategy(kind: string, strategy: string): DomainError {
  return domainError(
    DomainErrorCode.UNSUPPORTED_STRATEGY,
    `${kind} strategy "${strategy}" is not implemented in V1`,
    { kind, strategy },
  );
}
