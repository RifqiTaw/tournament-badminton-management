/**
 * Stable, machine-readable error codes.
 *
 * The catalogue in api-design.md §7 is the shared contract; the codes below are the
 * subset the engine can produce, plus engine-specific rule violations. The API layer
 * maps these to HTTP statuses centrally — the engine never knows about HTTP.
 */
export const DomainErrorCode = {
  // Configuration
  INVALID_CONFIGURATION: 'INVALID_CONFIGURATION',
  CONFIGURATION_LOCKED: 'CONFIGURATION_LOCKED',

  // Scoring
  INVALID_SCORE: 'INVALID_SCORE',
  SET_NOT_WON: 'SET_NOT_WON',
  SCORE_EXCEEDS_CAP: 'SCORE_EXCEEDS_CAP',
  MATCH_ALREADY_COMPLETED: 'MATCH_ALREADY_COMPLETED',
  SET_ALREADY_COMPLETED: 'SET_ALREADY_COMPLETED',
  TOO_MANY_SETS: 'TOO_MANY_SETS',

  // State machines
  INVALID_MATCH_TRANSITION: 'INVALID_MATCH_TRANSITION',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  INVALID_TEAM_STATE: 'INVALID_TEAM_STATE',
  INVALID_LINEUP: 'INVALID_LINEUP',

  // Draw
  INVALID_DRAW: 'INVALID_DRAW',
  INSUFFICIENT_TEAMS: 'INSUFFICIENT_TEAMS',
  DRAW_ALREADY_EXECUTED: 'DRAW_ALREADY_EXECUTED',

  // Standings & qualification
  UNRESOLVED_TIE: 'UNRESOLVED_TIE',
  UNRESOLVED_TIE_BLOCKS_QUALIFICATION: 'UNRESOLVED_TIE_BLOCKS_QUALIFICATION',
  INVALID_QUALIFICATION: 'INVALID_QUALIFICATION',
  INSUFFICIENT_QUALIFIERS: 'INSUFFICIENT_QUALIFIERS',
  STAGE_NOT_COMPLETE: 'STAGE_NOT_COMPLETE',

  // Knockout
  INVALID_BRACKET_STATE: 'INVALID_BRACKET_STATE',
  INVALID_BRACKET_SIZE: 'INVALID_BRACKET_SIZE',
  SLOT_ALREADY_RESOLVED: 'SLOT_ALREADY_RESOLVED',
  PROPAGATION_BLOCKED: 'PROPAGATION_BLOCKED',

  // Generic
  NOT_FOUND: 'NOT_FOUND',
  UNSUPPORTED_STRATEGY: 'UNSUPPORTED_STRATEGY',
} as const;

export type DomainErrorCode = (typeof DomainErrorCode)[keyof typeof DomainErrorCode];

/**
 * A structured, serialisable domain failure.
 *
 * `details` carries enough context for the API layer to build a useful response
 * without re-deriving anything (e.g. which teams are tied, which sets were rejected).
 */
export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export function domainError(
  code: DomainErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError {
  return details === undefined ? { code, message } : { code, message, details };
}
