import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ScheduleGrid, type GridItem } from '@/components/admin/scheduling/schedule-grid';

describe('schedule grid at tournament scale', () => {
  it('renders 300 bookings over 8 courts in one pass, every one reachable', () => {
    const courts = Array.from({ length: 8 }, (_, index) => ({ id: `court-${index}`, name: `Lapangan ${index + 1}` }));
    // One day, 08.00–24.00 at UTC+7: 300 bookings of 30 or 90 minutes.
    const items: GridItem[] = Array.from({ length: 300 }, (_, index) => ({
      id: `m${index}`,
      courtId: `court-${index % 8}`,
      start: new Date(Date.parse('2026-11-04T01:00:00.000Z') + Math.floor(index / 8) * 25 * 60_000).toISOString(),
      durationMinutes: index % 10 === 0 ? 90 : 30,
      title: `#${index + 1} · MS`,
      detail: 'Putaran 1 · A vs B',
    }));
    const started = performance.now();
    render(<ScheduleGrid label="Papan besar" courts={courts} items={items} windows={[]} timeZone="Asia/Jakarta" onSelect={() => undefined} />);
    const elapsed = performance.now() - started;
    console.info(`schedule grid: 300 bookings rendered in ${elapsed.toFixed(0)} ms (jsdom)`);
    expect(within(screen.getByRole('region', { name: 'Papan besar' })).getAllByRole('button', { name: /^#\d+ · MS/ })).toHaveLength(300);
    expect(elapsed).toBeLessThan(3000);
  });
});
