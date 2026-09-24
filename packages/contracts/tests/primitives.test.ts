import { describe, expect, it } from 'vitest';

import {
  apiErrorSchema,
  collectionResponse,
  entityIdSchema,
  errorResponseSchema,
  isoDateSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  paginationMetaSchema,
  paginationQuerySchema,
  reasonSchema,
  revisionSchema,
  slugSchema,
  successResponse,
  apiResponse,
} from '../src/index.js';
import { z } from 'zod';

describe('entityIdSchema', () => {
  it('accepts an opaque id', () => {
    expect(entityIdSchema.safeParse('01J8XQ2M4N5P6R7S8T9V0W1X2Y').success).toBe(true);
  });

  it('accepts a structural bracket slot id', () => {
    // Bracket slot ids are structural keys, not UUIDs (ADR-020). A UUID-shaped
    // schema here would reject valid bracket references.
    expect(entityIdSchema.safeParse('r2s1').success).toBe(true);
    expect(entityIdSchema.safeParse('tp-s1').success).toBe(true);
  });

  it('rejects an empty id', () => {
    expect(entityIdSchema.safeParse('').success).toBe(false);
  });

  it('rejects an id beyond the length bound', () => {
    expect(entityIdSchema.safeParse('a'.repeat(128)).success).toBe(true);
    expect(entityIdSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });

  it('rejects a non-string', () => {
    expect(entityIdSchema.safeParse(42).success).toBe(false);
  });
});

describe('slugSchema', () => {
  it.each(['wbh-smash-battle', 'open-2026', 'a', 'a1-b2-c3'])('accepts %s', (slug) => {
    expect(slugSchema.safeParse(slug).success).toBe(true);
  });

  it.each([
    ['WBH-Smash', 'uppercase'],
    ['double--hyphen', 'consecutive hyphens'],
    ['-leading', 'leading hyphen'],
    ['trailing-', 'trailing hyphen'],
    ['has space', 'whitespace'],
    ['under_score', 'underscore'],
    ['', 'empty'],
  ])('rejects %s (%s)', (slug) => {
    expect(slugSchema.safeParse(slug).success).toBe(false);
  });
});

describe('isoDateTimeSchema', () => {
  it.each([
    '2026-09-20T09:15:00Z',
    '2026-09-20T09:15:00.000Z',
    '2026-09-20T09:15:00.123456Z',
    '2026-09-20T09:15:00+07:00',
    '2026-09-20T09:15:00-05:00',
  ])('accepts %s', (value) => {
    expect(isoDateTimeSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    '2026-09-20',
    '2026-09-20 09:15:00',
    '20/09/2026',
    '2026-09-20T09:15Z',
    'not-a-date',
    '',
  ])('rejects %s', (value) => {
    expect(isoDateTimeSchema.safeParse(value).success).toBe(false);
  });
});

describe('isoDateSchema', () => {
  it('accepts a plain calendar date', () => {
    expect(isoDateSchema.safeParse('2026-09-20').success).toBe(true);
  });

  it('rejects a date-time', () => {
    expect(isoDateSchema.safeParse('2026-09-20T09:15:00Z').success).toBe(false);
  });
});

describe('nonEmptyTextSchema', () => {
  it('accepts real text', () => {
    expect(nonEmptyTextSchema.safeParse('Men’s Doubles').success).toBe(true);
  });

  it('rejects blank and whitespace-only text', () => {
    expect(nonEmptyTextSchema.safeParse('').success).toBe(false);
    expect(nonEmptyTextSchema.safeParse('   ').success).toBe(false);
  });

  it('trims before validating', () => {
    const result = nonEmptyTextSchema.safeParse('  padded  ');
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toBe('padded');
  });
});

describe('reasonSchema', () => {
  it('rejects a reason that is not really a reason', () => {
    // An audit trail of "x" is worthless.
    expect(reasonSchema.safeParse('x').success).toBe(false);
    expect(reasonSchema.safeParse('  ').success).toBe(false);
  });

  it('accepts a real reason at the boundary', () => {
    expect(reasonSchema.safeParse('abc').success).toBe(true);
    expect(reasonSchema.safeParse('a'.repeat(1000)).success).toBe(true);
    expect(reasonSchema.safeParse('a'.repeat(1001)).success).toBe(false);
  });
});

describe('revisionSchema', () => {
  it('accepts zero and positive integers', () => {
    expect(revisionSchema.safeParse(0).success).toBe(true);
    expect(revisionSchema.safeParse(42).success).toBe(true);
  });

  it('rejects negatives and fractions', () => {
    expect(revisionSchema.safeParse(-1).success).toBe(false);
    expect(revisionSchema.safeParse(1.5).success).toBe(false);
  });
});

describe('paginationQuerySchema', () => {
  it('applies defaults when nothing is supplied', () => {
    const result = paginationQuerySchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual({ page: 1, pageSize: 50 });
  });

  it('coerces string query parameters', () => {
    const result = paginationQuerySchema.safeParse({ page: '3', pageSize: '25' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual({ page: 3, pageSize: 25 });
  });

  it('enforces boundaries', () => {
    expect(paginationQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ pageSize: 0 }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ pageSize: 200 }).success).toBe(true);
    expect(paginationQuerySchema.safeParse({ pageSize: 201 }).success).toBe(false);
  });
});

describe('response envelopes', () => {
  const payload = z.object({ id: entityIdSchema });

  it('accepts a well-formed success envelope', () => {
    const result = successResponse(payload).safeParse({
      data: { id: 't1' },
      meta: { requestId: 'req_1', timestamp: '2026-09-20T09:15:00.000Z' },
    });
    expect(result.success).toBe(true);
  });

  it('requires a requestId', () => {
    expect(
      successResponse(payload).safeParse({ data: { id: 't1' }, meta: {} }).success,
    ).toBe(false);
  });

  it('validates the wrapped payload', () => {
    expect(
      successResponse(payload).safeParse({
        data: { id: '' },
        meta: { requestId: 'req_1' },
      }).success,
    ).toBe(false);
  });

  it('accepts a collection envelope with pagination', () => {
    const result = collectionResponse(payload).safeParse({
      data: [{ id: 't1' }, { id: 't2' }],
      meta: {
        requestId: 'req_1',
        pagination: { page: 1, pageSize: 50, total: 2, totalPages: 1 },
      },
    });
    expect(result.success).toBe(true);
  });

  it('requires pagination on a collection', () => {
    expect(
      collectionResponse(payload).safeParse({
        data: [],
        meta: { requestId: 'req_1' },
      }).success,
    ).toBe(false);
  });

  it('accepts an error envelope with structured details', () => {
    const result = errorResponseSchema.safeParse({
      error: {
        code: 'SET_NOT_WON',
        message: 'Set score 21-20 does not satisfy the win-by-2 requirement',
        details: { homeScore: 21, awayScore: 20, winBy: 2 },
      },
      meta: { requestId: 'req_1' },
    });
    expect(result.success).toBe(true);
  });

  it('accepts an error with no details', () => {
    expect(
      apiErrorSchema.safeParse({ code: 'NOT_FOUND', message: 'Missing' }).success,
    ).toBe(true);
  });

  it('rejects an unknown error code', () => {
    expect(
      apiErrorSchema.safeParse({ code: 'MADE_UP', message: 'Missing' }).success,
    ).toBe(false);
  });

  it('rejects an empty error message', () => {
    expect(apiErrorSchema.safeParse({ code: 'NOT_FOUND', message: '' }).success).toBe(false);
  });
});

describe('paginationMetaSchema', () => {
  it('accepts a zero-result page', () => {
    expect(
      paginationMetaSchema.safeParse({ page: 1, pageSize: 50, total: 0, totalPages: 0 })
        .success,
    ).toBe(true);
  });

  it('rejects a zero page number', () => {
    expect(
      paginationMetaSchema.safeParse({ page: 0, pageSize: 50, total: 0, totalPages: 0 })
        .success,
    ).toBe(false);
  });
});

describe('apiResponse union', () => {
  const payload = z.object({ id: entityIdSchema });

  it('accepts a success shape', () => {
    expect(
      apiResponse(payload).safeParse({
        data: { id: 't1' },
        meta: { requestId: 'req_1' },
      }).success,
    ).toBe(true);
  });

  it('accepts an error shape', () => {
    expect(
      apiResponse(payload).safeParse({
        error: { code: 'NOT_FOUND', message: 'Missing' },
        meta: { requestId: 'req_1' },
      }).success,
    ).toBe(true);
  });

  it('rejects a shape that is neither', () => {
    expect(apiResponse(payload).safeParse({ meta: { requestId: 'req_1' } }).success).toBe(false);
  });
});
