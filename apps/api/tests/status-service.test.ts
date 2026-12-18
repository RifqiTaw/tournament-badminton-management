import { describe, expect, it } from 'vitest';

import { judgeStatus } from '../src/application/status-service.js';
import { createViewerCounter } from '../src/realtime/viewers.js';

const GIB = 1024 ** 3;

function healthy(overrides: Record<string, unknown> = {}) {
  return {
    checkedAt: '2026-12-18T10:00:00.000Z',
    app: { uptimeSeconds: 100, memoryBytes: 200 * 1024 ** 2, nodeVersion: 'v22.0.0' },
    database: { ok: true, latencyMs: 3 },
    server: {
      cpuCount: 2, load1: 0.2, memoryTotalBytes: 4 * GIB, memoryAvailableBytes: 2 * GIB,
      diskTotalBytes: 80 * GIB, diskFreeBytes: 50 * GIB, systemUptimeSeconds: 1000,
    },
    backup: { lastAt: '2026-12-18T02:00:00.000Z', lastSizeBytes: 1000, ageHours: 8 },
    realtime: { viewers: 12 },
    ...overrides,
  } as Parameters<typeof judgeStatus>[0];
}

describe('judgeStatus', () => {
  it('finds nothing wrong with a healthy server', () => {
    expect(judgeStatus(healthy())).toEqual({ level: 'OK', problems: [] });
  });

  it('is critical when the database does not answer', () => {
    const result = judgeStatus(healthy({ database: { ok: false, latencyMs: null } }));
    expect(result.level).toBe('CRITICAL');
    expect(result.problems[0]).toMatch(/Database/);
  });

  it('warns about a slow database, a filling disk and low memory, worst first', () => {
    const result = judgeStatus(healthy({
      database: { ok: true, latencyMs: 900 },
      server: { ...healthy().server, diskFreeBytes: 2 * GIB, memoryAvailableBytes: 0.4 * GIB },
    }));
    expect(result.level).toBe('CRITICAL');
    expect(result.problems).toHaveLength(3);
    expect(result.problems[0]).toMatch(/Disk hampir penuh/);
    expect(result.problems.some((problem) => /lambat/.test(problem))).toBe(true);
    expect(result.problems.some((problem) => /Memori server menipis/.test(problem))).toBe(true);
  });

  it('judges the load per core, and ignores a host that reports none', () => {
    expect(judgeStatus(healthy({ server: { ...healthy().server, load1: 2 } })).level).toBe('OK');
    expect(judgeStatus(healthy({ server: { ...healthy().server, load1: 4 } })).level).toBe('WARN');
    expect(judgeStatus(healthy({ server: { ...healthy().server, load1: 7 } })).level).toBe('CRITICAL');
    expect(judgeStatus(healthy({ server: { ...healthy().server, load1: null } })).level).toBe('OK');
  });

  it('treats an old or missing backup as a problem', () => {
    expect(judgeStatus(healthy({ backup: { lastAt: null, lastSizeBytes: null, ageHours: 31 } })).level).toBe('WARN');
    expect(judgeStatus(healthy({ backup: { lastAt: null, lastSizeBytes: null, ageHours: 100 } })).level).toBe('CRITICAL');
    const none = judgeStatus(healthy({ backup: { lastAt: null, lastSizeBytes: null, ageHours: null } }));
    expect(none.level).toBe('WARN');
    expect(none.problems[0]).toMatch(/Tidak ada backup/);
  });
});

describe('viewer total', () => {
  it('sums the anonymous viewers over every tournament', () => {
    const viewers = createViewerCounter();
    viewers.join('a', 'room-1', 't1', true);
    viewers.join('b', 'room-1', 't1', true);
    viewers.join('c', 'room-2', 't2', true);
    viewers.join('admin', 'room-1', 't1', false);
    expect(viewers.total()).toBe(3);
    viewers.drop('a');
    expect(viewers.total()).toBe(2);
  });
});
