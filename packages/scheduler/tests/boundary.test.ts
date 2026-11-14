import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { validateSchedule } from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? sources(full) : entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('package boundary', () => {
  it('declares no runtime dependencies', () => {
    const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    expect(manifest.dependencies ?? {}).toEqual({});
  });

  it('imports nothing but its own modules', () => {
    for (const file of sources(path.join(root, 'src'))) {
      const specifiers = [...readFileSync(file, 'utf8').matchAll(/\bfrom\s+'([^']+)'/g)].map((match) => match[1]!);
      for (const specifier of specifiers) expect(specifier, `${path.relative(root, file)} imports ${specifier}`).toMatch(/^\.\//);
    }
  });

  it('schedules a non-sports problem with no tournament vocabulary at all', () => {
    // Exam timetabling: rooms are resources, students are participants.
    const result = validateSchedule({
      resources: [{ id: 'room-101' }, { id: 'room-102' }],
      items: [
        { id: 'maths', resourceId: 'room-101', interval: { start: '2026-06-01T09:00:00+02:00', end: '2026-06-01T11:00:00+02:00' }, participantIds: ['alice', 'bob'] },
        { id: 'physics', resourceId: 'room-102', interval: { start: '2026-06-01T10:00:00+02:00', end: '2026-06-01T12:00:00+02:00' }, participantIds: ['bob'] },
      ],
    });
    expect(result.violations).toEqual([expect.objectContaining({ code: 'PARTICIPANT_OVERLAP', participantIds: ['bob'] })]);
  });
});
