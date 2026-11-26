import type { MatchSummary } from '@tournament/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MatchesView } from '@/components/admin/matches-view';
import { defaultDay, matchDays } from '@/components/admin/results-export';
import { adminApi } from '@/lib/api/admin';

import { SINGLE_MATCH, category, collection, renderAsAdmin, tournament } from './admin-support';

const params = vi.hoisted(() => ({ value: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => params.value,
  usePathname: () => '/admin/matches',
}));

// The tournament plays in Asia/Makassar (UTC+8): 22:00 UTC is 06:00 the next day there.
const match = (n: number, scheduledAt: string | null): MatchSummary => ({
  id: `match-${n}`, categoryId: category.id, stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null, roundNumber: 1, roundLabel: 'Putaran 1',
  matchNumber: n, homeTeamId: null, awayTeamId: null, courtId: null, scheduledAt, status: 'SCHEDULED', resultType: null, winnerTeamId: null,
  homeSetsWon: 0, awaySetsWon: 0, revision: 1, ...SINGLE_MATCH, externalRef: null, playOrder: n, calledAt: null,
} as MatchSummary);
const firstDay = Array.from({ length: 30 }, (_, i) => match(i + 1, `2020-02-29T${String(22 + Math.floor(i / 30)).padStart(2, '0')}:${String(i).padStart(2, '0')}:00.000Z`));
const secondDay = [31, 32, 33].map((n) => match(n, `2020-03-02T01:${n}:00.000Z`));
const unscheduled = [34, 35].map((n) => match(n, null));

const rows = () => screen.queryAllByRole('link', { name: /Kelola/ });
const daySelect = () => screen.getByLabelText('Hari') as HTMLSelectElement;

describe('match list by day', () => {
  beforeEach(() => {
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([...firstDay, ...secondDay, ...unscheduled]) as never);
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]) as never);
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([]) as never);
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]) as never);
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
  });
  afterEach(() => {
    params.value = new URLSearchParams();
    vi.restoreAllMocks();
  });

  it('opens on the most relevant day, and the results download follows the day shown', async () => {
    params.value = new URLSearchParams({ tournamentId: tournament.id });
    renderAsAdmin(<MatchesView />);
    // Both days are long past: the last one.
    await waitFor(() => expect(daySelect().value).toBe('2020-03-02'));
    expect(rows()).toHaveLength(3);
    expect(screen.getByRole('button', { name: /Unduh hasil Senin, 2 Maret 2020/ })).toBeEnabled();
    // Times in the tournament's own zone.
    expect(screen.getAllByText(/09\.31 WITA|09:31 WITA/).length).toBeGreaterThan(0);
  });

  it('opens the day an import pointed to, a page of 25 at a time', async () => {
    params.value = new URLSearchParams({ tournamentId: tournament.id, day: '2020-03-01' });
    renderAsAdmin(<MatchesView />);
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(daySelect().value).toBe('2020-03-01');
    expect(screen.getByText('Menampilkan 1–25 dari 30 pertandingan')).toBeInTheDocument();
    expect(screen.getByText('Halaman 1 dari 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sebelumnya/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Berikutnya/ }));
    expect(rows()).toHaveLength(5);
    expect(screen.getByText('Menampilkan 26–30 dari 30 pertandingan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Berikutnya/ })).toBeDisabled();
  });

  it('can show every day (no single-day download then) or only the unscheduled, starting again from page 1', async () => {
    params.value = new URLSearchParams({ tournamentId: tournament.id, day: '2020-03-01' });
    renderAsAdmin(<MatchesView />);
    await waitFor(() => expect(rows()).toHaveLength(25));
    fireEvent.click(screen.getByRole('button', { name: /Berikutnya/ }));

    fireEvent.change(daySelect(), { target: { value: 'all' } });
    expect(screen.getByText('Menampilkan 1–25 dari 35 pertandingan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unduh hasil (Excel)' })).toBeDisabled();
    expect(screen.getByText(/Pilih satu hari untuk mengunduh hasilnya/)).toBeInTheDocument();
    // Every day listed: each row says its date.
    expect(screen.getAllByText('Minggu, 1 Maret 2020').length).toBeGreaterThan(0);

    fireEvent.change(daySelect(), { target: { value: 'none' } });
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText(/Halaman/)).not.toBeInTheDocument();
  });
});

describe('days of a tournament', () => {
  it('lists the playing days in the tournament time zone', () => {
    expect(matchDays([...firstDay, ...secondDay, ...unscheduled], 'Asia/Makassar')).toEqual(['2020-03-01', '2020-03-02']);
    expect(matchDays(firstDay, 'UTC')).toEqual(['2020-02-29']);
  });

  it('picks today, else the next playing day, else the last', () => {
    const days = ['2026-01-01', '2026-01-03', '2026-01-05'];
    expect(defaultDay(days, '2026-01-03')).toBe('2026-01-03');
    expect(defaultDay(days, '2026-01-02')).toBe('2026-01-03');
    expect(defaultDay(days, '2025-12-01')).toBe('2026-01-01');
    expect(defaultDay(days, '2026-02-01')).toBe('2026-01-05');
    expect(defaultDay([], '2026-01-01')).toBeNull();
  });
});
