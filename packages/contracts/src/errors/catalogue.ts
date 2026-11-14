import { API_ERROR_CODES } from './codes.js';
import type { ApiErrorCode } from './codes.js';

/**
 * The API error catalogue: every code mapped to an HTTP status.
 *
 * The mapping is **exhaustive by construction**. `ApiErrorCatalogue` is a
 * `Record<ApiErrorCode, ApiErrorMapping>`, so omitting a code is a typecheck failure
 * naming the missing key — no test run required to discover it.
 *
 * Status choices follow api-design.md §7, in particular the 409/422 split:
 *
 *   - **409 Conflict** means *"not now"* — the current state forbids the action.
 *   - **422 Unprocessable** means *"not like that"* — the payload violates a rule.
 *
 * The engine does not know about HTTP; this file is the only place the translation
 * happens.
 */

/** Broad grouping, useful for logging and for client-side handling strategy. */
export const ErrorCategory = {
  /** The request was malformed. Fix the payload and retry. */
  VALIDATION: 'VALIDATION',
  /** The caller is not allowed to do this. */
  AUTHORIZATION: 'AUTHORIZATION',
  /** The target does not exist, or is invisible to this caller. */
  NOT_FOUND: 'NOT_FOUND',
  /** The current state forbids the action. Retry after the state changes. */
  STATE_CONFLICT: 'STATE_CONFLICT',
  /** A tournament rule rejected the request. */
  RULE_VIOLATION: 'RULE_VIOLATION',
  /** The engine refused to guess and needs an explicit human decision. */
  NEEDS_DECISION: 'NEEDS_DECISION',
  /** The feature exists in the contract but is not implemented in V1. */
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  /** Something unexpected. */
  INTERNAL: 'INTERNAL',
} as const;
export type ErrorCategory = (typeof ErrorCategory)[keyof typeof ErrorCategory];

export interface ApiErrorMapping {
  readonly status: number;
  readonly category: ErrorCategory;
  /** Why this code maps to this status. Kept short; the docs carry the detail. */
  readonly summary: string;
  /**
   * Whether an unchanged retry could plausibly succeed later.
   * False for everything the caller must change something to fix.
   */
  readonly retryable: boolean;
}

type ApiErrorCatalogue = Readonly<Record<ApiErrorCode, ApiErrorMapping>>;

export const API_ERROR_CATALOGUE: ApiErrorCatalogue = {
  // -------------------------------------------------------------------------
  // Configuration
  // -------------------------------------------------------------------------
  INVALID_CONFIGURATION: {
    status: 422,
    category: ErrorCategory.VALIDATION,
    summary: 'The configuration failed structural or contextual validation',
    retryable: false,
  },
  CONFIGURATION_LOCKED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The governing stage has been activated, so this section is frozen',
    retryable: false,
  },

  // -------------------------------------------------------------------------
  // Scoring — rule violations describe a payload the rules reject
  // -------------------------------------------------------------------------
  INVALID_SCORE: {
    status: 422,
    category: ErrorCategory.RULE_VIOLATION,
    summary: 'The score is not a legal value under the match scoring rules',
    retryable: false,
  },
  SET_NOT_WON: {
    status: 422,
    category: ErrorCategory.RULE_VIOLATION,
    summary: 'The set score does not satisfy the win condition',
    retryable: false,
  },
  SCORE_EXCEEDS_CAP: {
    status: 422,
    category: ErrorCategory.RULE_VIOLATION,
    summary: 'The score exceeds the configured maximum for a set',
    retryable: false,
  },
  MATCH_ALREADY_COMPLETED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The match is terminal; changing it requires an audited correction',
    retryable: false,
  },
  SET_ALREADY_COMPLETED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The set is completed and cannot be edited as a live set',
    retryable: false,
  },
  TOO_MANY_SETS: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The match is decided or has reached its bestOf limit',
    retryable: false,
  },

  // -------------------------------------------------------------------------
  // State machines
  // -------------------------------------------------------------------------
  INVALID_MATCH_TRANSITION: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The command is not legal from the match current state',
    retryable: false,
  },
  INVALID_STATE_TRANSITION: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The command is not legal from the entity current state',
    retryable: false,
  },
  INVALID_LINEUP: {
    status: 422,
    category: ErrorCategory.VALIDATION,
    summary: 'The rubber lineup does not fit its discipline or the squad roster',
    retryable: false,
  },
  INVALID_TEAM_STATE: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The team status forbids this action',
    retryable: false,
  },

  // -------------------------------------------------------------------------
  // Draw
  // -------------------------------------------------------------------------
  INVALID_DRAW: {
    status: 422,
    category: ErrorCategory.VALIDATION,
    summary: 'The draw input is incomplete or inconsistent',
    retryable: false,
  },
  INSUFFICIENT_TEAMS: {
    status: 422,
    category: ErrorCategory.RULE_VIOLATION,
    summary: 'Not enough teams for the configured structure',
    retryable: false,
  },
  DRAW_ALREADY_EXECUTED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The draw has already run; re-drawing is a separate audited action',
    retryable: false,
  },

  // -------------------------------------------------------------------------
  // Standings & qualification
  // -------------------------------------------------------------------------
  UNRESOLVED_TIE: {
    status: 409,
    category: ErrorCategory.NEEDS_DECISION,
    summary: 'A tie survived every configured tie breaker',
    retryable: false,
  },
  UNRESOLVED_TIE_BLOCKS_QUALIFICATION: {
    status: 409,
    category: ErrorCategory.NEEDS_DECISION,
    summary: 'An unresolved tie straddles the qualification cut-off',
    retryable: false,
  },
  INVALID_QUALIFICATION: {
    status: 422,
    category: ErrorCategory.VALIDATION,
    summary: 'The qualification configuration cannot be satisfied by these results',
    retryable: false,
  },
  INSUFFICIENT_QUALIFIERS: {
    status: 422,
    category: ErrorCategory.RULE_VIOLATION,
    summary: 'Fewer than two qualifiers resolved, so no bracket can be built',
    retryable: false,
  },
  STAGE_NOT_COMPLETE: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The stage still has matches that are not terminal',
    retryable: true,
  },

  // -------------------------------------------------------------------------
  // Knockout
  // -------------------------------------------------------------------------
  INVALID_BRACKET_STATE: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The bracket is not in a state that permits this operation',
    retryable: false,
  },
  INVALID_BRACKET_SIZE: {
    status: 422,
    category: ErrorCategory.VALIDATION,
    summary: 'The requested bracket size is not valid for the qualifier count',
    retryable: false,
  },
  SLOT_ALREADY_RESOLVED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The target slot is already occupied by a different team',
    retryable: false,
  },
  PROPAGATION_BLOCKED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The source match has no winner, so nothing can advance',
    retryable: false,
  },

  // -------------------------------------------------------------------------
  // Generic engine codes
  // -------------------------------------------------------------------------
  NOT_FOUND: {
    status: 404,
    category: ErrorCategory.NOT_FOUND,
    summary: 'The referenced entity does not exist',
    retryable: false,
  },
  UNSUPPORTED_STRATEGY: {
    status: 422,
    category: ErrorCategory.NOT_IMPLEMENTED,
    summary: 'The requested strategy is reserved but not implemented in V1',
    retryable: false,
  },

  // -------------------------------------------------------------------------
  // Transport codes
  // -------------------------------------------------------------------------
  VALIDATION_FAILED: {
    status: 400,
    category: ErrorCategory.VALIDATION,
    summary: 'The request body or query failed schema validation',
    retryable: false,
  },
  UNAUTHORIZED: {
    status: 401,
    category: ErrorCategory.AUTHORIZATION,
    summary: 'Missing or invalid credentials',
    retryable: false,
  },
  FORBIDDEN: {
    status: 403,
    category: ErrorCategory.AUTHORIZATION,
    summary: 'Authenticated, but not permitted for this role or assignment',
    retryable: false,
  },
  STALE_REVISION: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The supplied revision does not match the stored one',
    retryable: true,
  },
  DOWNSTREAM_MATCHES_PLAYED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The correction would rewrite matches that have already been played',
    retryable: false,
  },
  COURT_OCCUPIED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The court is booked at an overlapping time or hosts an in-progress match',
    retryable: true,
  },
  COURT_UNAVAILABLE: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The court is marked unavailable and cannot take matches',
    retryable: true,
  },
  TEAM_ALREADY_PLAYING: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'A team is already in another in-progress match',
    retryable: true,
  },
  SCHEDULE_CONFLICT: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The schedule change breaks a match-order, rest, session or court-availability rule',
    retryable: false,
  },
  SCHEDULE_LOCKED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The booking is schedule-locked; unlock it before moving it',
    retryable: false,
  },
  SCHEDULE_RUN_APPLIED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The schedule run has already been applied',
    retryable: false,
  },
  SCHEDULE_RUN_DISCARDED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The schedule run has been discarded',
    retryable: false,
  },
  SCHEDULE_RUN_PARTIAL: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The schedule run leaves fixtures unscheduled and is not applied',
    retryable: false,
  },
  SCHEDULE_RUN_STALE: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The schedule changed after the run was planned; generate a new run',
    retryable: false,
  },
  SCHEDULE_RUN_NEEDS_CONFIRMATION: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The schedule run has advisories that must be acknowledged before it is applied',
    retryable: false,
  },
  TOURNAMENT_COMPLETED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The tournament is complete; reopen it before making changes',
    retryable: false,
  },
  REASON_REQUIRED: {
    status: 400,
    category: ErrorCategory.VALIDATION,
    summary: 'This action is audited and requires a written reason',
    retryable: false,
  },
  INTEGRATION_NOT_CONFIGURED: {
    status: 409,
    category: ErrorCategory.STATE_CONFLICT,
    summary: 'The external integration is not configured on this server',
    retryable: false,
  },
  INTEGRATION_FAILED: {
    status: 500,
    category: ErrorCategory.INTERNAL,
    summary: 'The external system failed or returned unreadable data',
    retryable: true,
  },
  RATE_LIMITED: {
    status: 429,
    category: ErrorCategory.INTERNAL,
    summary: 'Too many requests',
    retryable: true,
  },
  INTERNAL_ERROR: {
    status: 500,
    category: ErrorCategory.INTERNAL,
    summary: 'An unexpected failure',
    retryable: true,
  },
};

/** The HTTP status for a code. */
export function httpStatusFor(code: ApiErrorCode): number {
  return API_ERROR_CATALOGUE[code].status;
}

/** The mapping for a code. */
export function mappingFor(code: ApiErrorCode): ApiErrorMapping {
  return API_ERROR_CATALOGUE[code];
}

/**
 * Whether a string is a known API error code.
 *
 * Useful at the boundary, where an error may arrive as an unvalidated string.
 */
export function isApiErrorCode(value: string): value is ApiErrorCode {
  return (API_ERROR_CODES as readonly string[]).includes(value);
}
