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
    `Skor gim ${homeScore}-${awayScore} belum memenuhi syarat menang gim`,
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
    `Skor gim ${homeScore}-${awayScore} melebihi batas maksimal ${maxPoints}`,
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
    `Aksi tidak bisa dilakukan: ${reason}`,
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
    `Tahap tidak bisa diubah: ${reason}`,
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
    `Tim belum cukup: ada ${actual}, dibutuhkan minimal ${required}`,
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
    `Ada hasil seri di batas lolos grup yang belum diputuskan`,
    { groupId, teamIds: [...teamIds], tieGroupId },
  );
}

export function insufficientQualifiers(actual: number, required: number): DomainError {
  return domainError(
    DomainErrorCode.INSUFFICIENT_QUALIFIERS,
    `Tim lolos belum cukup untuk membuat bagan: ada ${actual}, dibutuhkan minimal ${required}`,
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
  return domainError(DomainErrorCode.NOT_FOUND, `Data ${entity} tidak ditemukan`, {
    entity,
    id,
  });
}

export function unsupportedStrategy(kind: string, strategy: string): DomainError {
  return domainError(
    DomainErrorCode.UNSUPPORTED_STRATEGY,
    `Strategi ${kind} "${strategy}" belum tersedia`,
    { kind, strategy },
  );
}
