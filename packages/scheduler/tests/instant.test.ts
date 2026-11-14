import { describe, expect, it } from 'vitest';

import { parseInstant } from '../src/index.js';

describe('parseInstant', () => {
  it('reads UTC and offset instants as the same epoch milliseconds the platform would', () => {
    for (const text of ['2026-11-04T02:00:00.000Z', '2026-11-04T09:00:00+07:00', '2026-11-03T21:30:00-04:30', '1970-01-01T00:00:00Z', '2000-02-29T23:59:59.999Z', '1969-12-31T23:59:59Z']) {
      expect(parseInstant(text), text).toBe(Date.parse(text));
    }
  });

  it('accepts minutes-only precision and truncates sub-millisecond fractions', () => {
    expect(parseInstant('2026-11-04T02:00Z')).toBe(Date.parse('2026-11-04T02:00:00Z'));
    expect(parseInstant('2026-11-04T02:00:00.123456789Z')).toBe(Date.parse('2026-11-04T02:00:00.123Z'));
  });

  it('rejects text without an explicit offset, so the host timezone can never leak in', () => {
    expect(parseInstant('2026-11-04T02:00:00')).toBeNull();
    expect(parseInstant('2026-11-04')).toBeNull();
  });

  it('rejects impossible dates and times instead of rolling them over', () => {
    for (const text of ['2026-02-29T00:00:00Z', '2026-13-01T00:00:00Z', '2026-04-31T00:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T00:60:00Z', '2026-01-01T00:00:60Z', '2026-01-01T00:00:00+24:00']) {
      expect(parseInstant(text), text).toBeNull();
    }
  });
});
