import { describe, expect, it } from 'vitest';
import { DomainErrorCode } from '@tournament/domain';
import type { DomainErrorCode as DomainErrorCodeType } from '@tournament/domain';

import {
  API_ERROR_CATALOGUE,
  API_ERROR_CODES,
  DOMAIN_ERROR_CODES,
  ErrorCategory,
  TRANSPORT_ERROR_CODES,
  apiErrorCodeSchema,
  domainErrorCodeSchema,
  httpStatusFor,
  isApiErrorCode,
  mappingFor,
} from '../src/index.js';
import type { ApiErrorCode, Equals, Expect } from '../src/index.js';

/**
 * The error contract is the one place where a gap is silent and expensive: an
 * unmapped code reaches a client as an opaque 500. These tests, plus the
 * compile-time guards in `src/errors/codes.ts`, make that gap impossible.
 */

/** Every code the engine actually exports, read at runtime rather than assumed. */
const ENGINE_CODES = Object.values(DomainErrorCode);

describe('domain error code coverage', () => {
  it('mirrors every code the engine exports', () => {
    expect([...DOMAIN_ERROR_CODES].sort()).toEqual([...ENGINE_CODES].sort());
  });

  it('mirrors exactly the number of codes the engine exports', () => {
    expect(DOMAIN_ERROR_CODES).toHaveLength(ENGINE_CODES.length);
  });

  it('includes the five codes missing from the Phase 0 catalogue', () => {
    // These were identified in the Phase 1 report as absent from api-design.md §7.
    for (const code of [
      'SLOT_ALREADY_RESOLVED',
      'PROPAGATION_BLOCKED',
      'TOO_MANY_SETS',
      'SET_ALREADY_COMPLETED',
      'STAGE_NOT_COMPLETE',
    ]) {
      expect(DOMAIN_ERROR_CODES).toContain(code);
      expect(API_ERROR_CATALOGUE).toHaveProperty(code);
    }
  });

  it('maps every engine code to an HTTP status', () => {
    const unmapped = ENGINE_CODES.filter((code) => !(code in API_ERROR_CATALOGUE));
    expect(unmapped).toEqual([]);
  });

  it('accepts every engine code through the schema', () => {
    for (const code of ENGINE_CODES) {
      expect(domainErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it('rejects a code the engine does not define', () => {
    expect(domainErrorCodeSchema.safeParse('NOT_A_REAL_CODE').success).toBe(false);
  });
});

describe('catalogue completeness and shape', () => {
  it('covers every API error code', () => {
    expect(Object.keys(API_ERROR_CATALOGUE).sort()).toEqual([...API_ERROR_CODES].sort());
  });

  it('has no catalogue entry without a declared code', () => {
    const declared = new Set<string>(API_ERROR_CODES);
    const orphans = Object.keys(API_ERROR_CATALOGUE).filter((key) => !declared.has(key));
    expect(orphans).toEqual([]);
  });

  it('keeps domain and transport codes disjoint', () => {
    const overlap = DOMAIN_ERROR_CODES.filter((code) =>
      (TRANSPORT_ERROR_CODES as readonly string[]).includes(code),
    );
    expect(overlap).toEqual([]);
  });

  it('gives every entry a valid HTTP status and a non-empty summary', () => {
    for (const [code, mapping] of Object.entries(API_ERROR_CATALOGUE)) {
      expect(mapping.status, code).toBeGreaterThanOrEqual(400);
      expect(mapping.status, code).toBeLessThan(600);
      expect(mapping.summary.length, code).toBeGreaterThan(0);
      expect(Object.values(ErrorCategory), code).toContain(mapping.category);
    }
  });

  it('uses only the statuses documented in api-design.md §7', () => {
    const documented = new Set([400, 401, 403, 404, 409, 422, 429, 500, 503]);
    for (const [code, mapping] of Object.entries(API_ERROR_CATALOGUE)) {
      expect(documented.has(mapping.status), `${code} -> ${mapping.status}`).toBe(true);
    }
  });
});

describe('the 409 / 422 split', () => {
  // api-design.md §7: 409 means "not now", 422 means "not like that".

  it('maps state conflicts to 409', () => {
    for (const code of [
      'MATCH_ALREADY_COMPLETED',
      'SET_ALREADY_COMPLETED',
      'TOO_MANY_SETS',
      'CONFIGURATION_LOCKED',
      'INVALID_MATCH_TRANSITION',
      'INVALID_STATE_TRANSITION',
      'SLOT_ALREADY_RESOLVED',
      'PROPAGATION_BLOCKED',
      'STAGE_NOT_COMPLETE',
      'DRAW_ALREADY_EXECUTED',
    ] as const) {
      expect(httpStatusFor(code), code).toBe(409);
    }
  });

  it('maps rule violations to 422', () => {
    for (const code of [
      'SET_NOT_WON',
      'INVALID_SCORE',
      'SCORE_EXCEEDS_CAP',
      'INSUFFICIENT_TEAMS',
      'INSUFFICIENT_QUALIFIERS',
    ] as const) {
      expect(httpStatusFor(code), code).toBe(422);
    }
  });

  it('maps a tie needing a human decision to 409, not 422', () => {
    // The payload is fine; the engine simply will not guess. That is "not now".
    expect(httpStatusFor('UNRESOLVED_TIE_BLOCKS_QUALIFICATION')).toBe(409);
    expect(mappingFor('UNRESOLVED_TIE_BLOCKS_QUALIFICATION').category).toBe(
      ErrorCategory.NEEDS_DECISION,
    );
  });

  it('maps NOT_FOUND to 404 and auth failures to 401 / 403', () => {
    expect(httpStatusFor('NOT_FOUND')).toBe(404);
    expect(httpStatusFor('UNAUTHORIZED')).toBe(401);
    expect(httpStatusFor('FORBIDDEN')).toBe(403);
  });

  it('maps schema failures to 400', () => {
    expect(httpStatusFor('VALIDATION_FAILED')).toBe(400);
    expect(httpStatusFor('REASON_REQUIRED')).toBe(400);
  });

  it('marks only genuinely transient failures retryable', () => {
    expect(mappingFor('STALE_REVISION').retryable).toBe(true);
    expect(mappingFor('COURT_OCCUPIED').retryable).toBe(true);
    expect(mappingFor('RATE_LIMITED').retryable).toBe(true);

    expect(mappingFor('SET_NOT_WON').retryable).toBe(false);
    expect(mappingFor('FORBIDDEN').retryable).toBe(false);
    expect(mappingFor('DOWNSTREAM_MATCHES_PLAYED').retryable).toBe(false);
  });

  it('treats an unimplemented V1 strategy as a 422, not a 500', () => {
    expect(httpStatusFor('UNSUPPORTED_STRATEGY')).toBe(422);
    expect(mappingFor('UNSUPPORTED_STRATEGY').category).toBe(ErrorCategory.NOT_IMPLEMENTED);
  });
});

describe('isApiErrorCode', () => {
  it('recognises every declared code', () => {
    for (const code of API_ERROR_CODES) expect(isApiErrorCode(code)).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isApiErrorCode('NOPE')).toBe(false);
    expect(isApiErrorCode('')).toBe(false);
    expect(isApiErrorCode('not_found')).toBe(false);
  });

  it('accepts every code through the API schema', () => {
    for (const code of API_ERROR_CODES) {
      expect(apiErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });
});

describe('compile-time guards', () => {
  /**
   * The runtime tests above catch a code the engine adds today. These type-level
   * checks are what make the build fail *before* the tests run.
   *
   * `Equals` is symmetric, so it fires in both directions: a code added to the engine
   * and a code removed from the contract both make the two unions unequal.
   */
  it('proves the contract union equals the engine union', () => {
    type Check = Expect<
      Equals<(typeof DOMAIN_ERROR_CODES)[number], DomainErrorCodeType>
    >;
    const proof: Check = true;
    expect(proof).toBe(true);
  });

  it('proves a widened engine union would be detected', () => {
    // Simulates the engine gaining a code that the contract does not mirror.
    type WidenedEngineUnion = DomainErrorCodeType | 'A_BRAND_NEW_CODE';
    type WouldStillMatch = Equals<
      (typeof DOMAIN_ERROR_CODES)[number],
      WidenedEngineUnion
    >;

    // If this were `true`, the guard would be vacuous and a new code could slip past.
    const wouldStillMatch: WouldStillMatch = false;
    expect(wouldStillMatch).toBe(false);
  });

  it('proves every catalogue key is an ApiErrorCode', () => {
    type CatalogueKey = keyof typeof API_ERROR_CATALOGUE;
    type Check = Expect<Equals<CatalogueKey, ApiErrorCode>>;
    const proof: Check = true;
    expect(proof).toBe(true);
  });
});
