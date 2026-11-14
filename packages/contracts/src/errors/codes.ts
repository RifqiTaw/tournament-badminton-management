import { z } from 'zod';
import type { DomainErrorCode } from '@tournament/domain';
import type { Equals, Expect } from '../common/type-assert.js';

/**
 * API error codes.
 *
 * Two families, deliberately kept distinct:
 *
 *  - **Domain codes** are raised by the engine and re-exported unchanged, so a client
 *    branching on `SET_NOT_WON` sees the engine's own vocabulary.
 *  - **Transport codes** are raised by layers the engine knows nothing about: auth,
 *    validation, concurrency, and the scheduling invariants the database enforces.
 *
 * `code` is the stable contract. Clients branch on it and never on `message`.
 */

/**
 * Every code the engine can emit, mirrored from `DomainErrorCode`.
 *
 * Written out rather than imported at runtime so this package stays free of a runtime
 * dependency on the engine. The `_AssertDomainCoverage` line below fails to compile
 * if the two ever diverge, and `tests/errors.test.ts` additionally checks the real
 * runtime values.
 */
export const DOMAIN_ERROR_CODES = [
  // Configuration
  'INVALID_CONFIGURATION',
  'CONFIGURATION_LOCKED',
  // Scoring
  'INVALID_SCORE',
  'SET_NOT_WON',
  'SCORE_EXCEEDS_CAP',
  'MATCH_ALREADY_COMPLETED',
  'SET_ALREADY_COMPLETED',
  'TOO_MANY_SETS',
  // State machines
  'INVALID_MATCH_TRANSITION',
  'INVALID_STATE_TRANSITION',
  'INVALID_TEAM_STATE',
  'INVALID_LINEUP',
  // Draw
  'INVALID_DRAW',
  'INSUFFICIENT_TEAMS',
  'DRAW_ALREADY_EXECUTED',
  // Standings & qualification
  'UNRESOLVED_TIE',
  'UNRESOLVED_TIE_BLOCKS_QUALIFICATION',
  'INVALID_QUALIFICATION',
  'INSUFFICIENT_QUALIFIERS',
  'STAGE_NOT_COMPLETE',
  // Knockout
  'INVALID_BRACKET_STATE',
  'INVALID_BRACKET_SIZE',
  'SLOT_ALREADY_RESOLVED',
  'PROPAGATION_BLOCKED',
  // Generic
  'NOT_FOUND',
  'UNSUPPORTED_STRATEGY',
] as const;

export const domainErrorCodeSchema = z.enum(DOMAIN_ERROR_CODES);
export type ContractDomainErrorCode = z.infer<typeof domainErrorCodeSchema>;

/**
 * Codes raised outside the engine.
 *
 * These appear in api-design.md §7 but have no `DomainErrorCode` counterpart, because
 * the engine has no concept of authentication, HTTP payload shape, row revisions, or
 * court occupancy.
 */
export const TRANSPORT_ERROR_CODES = [
  /** Request body or query failed schema validation. */
  'VALIDATION_FAILED',
  /** Missing or invalid credentials. */
  'UNAUTHORIZED',
  /** Authenticated, but not permitted for this role or assignment. */
  'FORBIDDEN',
  /** `expectedRevision` did not match the stored revision. */
  'STALE_REVISION',
  /** A knockout correction would rewrite matches that have already been played. */
  'DOWNSTREAM_MATCHES_PLAYED',
  /** The court is booked at an overlapping time, or already hosts an in-progress match. */
  'COURT_OCCUPIED',
  /** The court is marked unavailable (closed) and cannot take matches. */
  'COURT_UNAVAILABLE',
  /** A team is already in another in-progress match. */
  'TEAM_ALREADY_PLAYING',
  /**
   * A schedule change breaks an ordering or rest rule: a knockout match booked before
   * the matches that decide its players have a time, or before they finish.
   */
  'SCHEDULE_CONFLICT',
  /** The match's booking is schedule-locked: unlock it before moving it (Phase S2). */
  'SCHEDULE_LOCKED',
  /** The schedule run was already applied; an applied run is a record (Phase S4). */
  'SCHEDULE_RUN_APPLIED',
  /** The schedule run was discarded and can no longer be applied (Phase S4). */
  'SCHEDULE_RUN_DISCARDED',
  /** The schedule run leaves fixtures unscheduled; partial runs are not applied (Phase S4). */
  'SCHEDULE_RUN_PARTIAL',
  /** The run was planned from scheduling inputs that have since changed: generate a new one (Phase S4). */
  'SCHEDULE_RUN_STALE',
  /** The run has advisories (possible knockout-winner clashes) that must be acknowledged to apply it (Phase S4). */
  'SCHEDULE_RUN_NEEDS_CONFIRMATION',
  /** The tournament is complete and functionally immutable. */
  'TOURNAMENT_COMPLETED',
  /** An audited action was attempted without a written reason. */
  'REASON_REQUIRED',
  /** An external integration (e.g. the TMS registration app) is not configured on this server. */
  'INTEGRATION_NOT_CONFIGURED',
  /** An external integration did not answer, or answered with data that could not be read. */
  'INTEGRATION_FAILED',
  /** Too many requests. */
  'RATE_LIMITED',
  /** Anything unanticipated. */
  'INTERNAL_ERROR',
] as const;

export const transportErrorCodeSchema = z.enum(TRANSPORT_ERROR_CODES);
export type TransportErrorCode = z.infer<typeof transportErrorCodeSchema>;

/** The complete API error vocabulary. */
export const API_ERROR_CODES = [...DOMAIN_ERROR_CODES, ...TRANSPORT_ERROR_CODES] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

/**
 * The guard that matters.
 *
 * Adding a value to `DomainErrorCode` in the engine without adding it here breaks the
 * build: the two string unions stop being equal and this assertion stops compiling.
 */
type _AssertDomainCoverage = Expect<Equals<ContractDomainErrorCode, DomainErrorCode>>;

export type ErrorCodeAssertions = [_AssertDomainCoverage];
