import type { AdminMatchDetail, AdminTeam, Court, MatchSummary } from '@tournament/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MatchDetailView } from '@/components/admin/match-detail-view';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { communitiesApi } from '@/lib/api/communities';

import { SINGLE_MATCH, category, collection, renderAsAdmin, tournament } from './admin-support';

const member = { id: 'player-1', fullName: 'A', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };
const alpha: AdminTeam = { id: 'team-a', categoryId: 'category-1', displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player: member }], roster: null, withdrawnAt: null, withdrawalReason: null, registrationId: null };
const bravo: AdminTeam = { ...alpha, id: 'team-b', displayName: 'Bravo', seed: 2 };

const match: AdminMatchDetail = {
  id: 'match-1', categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null,
  roundNumber: 1, roundLabel: 'Putaran 1', homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: null,
  scheduledAt: null, status: 'SCHEDULED', resultType: null, winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0,
  revision: 0, sets: [], walkoverAgainstTeamId: null, retiredTeamId: null, startedAt: null, completedAt: null,
  scoringRules: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' },
  assignedScorerId: null, ...SINGLE_MATCH, homeLineup: null, awayLineup: null,
};

const court = (id: string, name: string, status: Court['status'] = 'AVAILABLE'): Court => ({ id, name, displayOrder: 0, status });
const booking = (id: string, overrides: Partial<MatchSummary>): MatchSummary => ({
  id, categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null, roundNumber: 1, roundLabel: 'Putaran 1',
  homeTeamId: 'team-x', awayTeamId: 'team-y', courtId: null, scheduledAt: null, status: 'SCHEDULED', resultType: null,
  winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision: 0, ...SINGLE_MATCH, ...overrides,
});

/** `datetime-local` text for a local wall-clock time, matching what the page shows. */
function localInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function mockMatchPage({ courts = [] as Court[], bookings = [] as MatchSummary[], detail = match } = {}) {
  vi.spyOn(adminApi.matches, 'get').mockResolvedValue(detail);
  vi.spyOn(communitiesApi.members, 'list').mockResolvedValue(collection([]));
  vi.spyOn(adminApi.categories, 'get').mockResolvedValue(category);
  vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
  vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection(courts));
  vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([alpha, bravo]));
  vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection(bookings));
  vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, matchDurationMinutes: 30 });
}

describe('admin match operations', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names teams, category and court instead of ids, and loads courts from the match itself', async () => {
    mockMatchPage({ courts: [court('court-1', 'Lapangan 1')], detail: { ...match, courtId: 'court-1' } });
    renderAsAdmin(<MatchDetailView matchId={match.id} />);

    expect(await screen.findByRole('heading', { name: 'Alpha vs Bravo' })).toBeInTheDocument();
    expect(screen.getByText(/Open Singles · kelola pertandingan/)).toBeInTheDocument();
    expect(screen.getByText(/Lapangan 1$/)).toBeInTheDocument();
    expect(screen.queryByText('team-a')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Lapangan 1 — tersedia' })).toBeInTheDocument();
  });

  it('greys out closed courts and courts already booked at the chosen time, with the reason', async () => {
    const start = new Date(2026, 9, 10, 10, 0);
    const twentyMinutesLater = new Date(start.getTime() + 20 * 60_000).toISOString();
    mockMatchPage({
      courts: [court('court-1', 'Lapangan 1'), court('court-2', 'Lapangan 2'), court('court-3', 'Lapangan 3', 'UNAVAILABLE')],
      bookings: [
        booking('match-2', { courtId: 'court-1', scheduledAt: twentyMinutesLater }),
        // Finished matches no longer hold their court.
        booking('match-3', { courtId: 'court-2', scheduledAt: start.toISOString(), status: 'COMPLETED' }),
      ],
    });
    renderAsAdmin(<MatchDetailView matchId={match.id} />);
    fireEvent.change(await screen.findByLabelText('Jam main'), { target: { value: localInput(start) } });

    expect(screen.getByRole('option', { name: /^Lapangan 1 — terpakai/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Lapangan 2 — kosong di jam ini' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Lapangan 3 — ditutup' })).toBeDisabled();
    expect(screen.getByText('1 dari 3 lapangan bisa dipakai di jam ini.')).toBeInTheDocument();
  });

  it('warns when one of the teams is already scheduled at an overlapping time', async () => {
    const start = new Date(2026, 9, 10, 10, 0);
    mockMatchPage({ bookings: [booking('match-2', { homeTeamId: 'team-a', scheduledAt: new Date(start.getTime() + 10 * 60_000).toISOString() })] });
    renderAsAdmin(<MatchDetailView matchId={match.id} />);
    fireEvent.change(await screen.findByLabelText('Jam main'), { target: { value: localInput(start) } });
    expect(screen.getByText(/Salah satu tim sudah dijadwalkan main pukul/)).toBeInTheDocument();
  });

  it('shows the scheduling conflict message returned by the API, without the raw error code', async () => {
    mockMatchPage();
    vi.spyOn(adminApi.matches, 'schedule').mockRejectedValue(new ApiClientError(409, { code: 'COURT_OCCUPIED', message: 'Lapangan 1 sudah dipakai pertandingan #3 pukul 10.00–10.30.' }, 'request-1'));
    renderAsAdmin(<MatchDetailView matchId={match.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Simpan jadwal' }));

    expect(await screen.findByText(/Lapangan 1 sudah dipakai pertandingan #3/)).toBeInTheDocument();
    expect(screen.queryByText(/COURT_OCCUPIED/)).not.toBeInTheDocument();
  });
});
