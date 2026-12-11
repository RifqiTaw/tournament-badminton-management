import type { AdminMatchDetail, AdminTeam, Court, MatchSummary } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AutoSchedulePanel } from '@/components/admin/auto-schedule-panel';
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

describe('tournament auto scheduling', () => {
  afterEach(() => vi.restoreAllMocks());

  it('previews a plan for the chosen categories and courts, then saves exactly that', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, matchDurationMinutes: 30, startDate: '2026-12-01', endDate: '2026-12-02' });
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([court('court-1', 'Lapangan 1'), court('court-2', 'Lapangan 2', 'UNAVAILABLE')]));
    const plan = {
      assignments: [{ matchId: 'match-1', categoryId: category.id, matchNumber: 1, courtId: 'court-1', scheduledAt: '2026-12-01T01:00:00.000Z' }],
      categories: [{ categoryId: category.id, matchCount: 1, firstAt: '2026-12-01T01:00:00.000Z', lastAt: '2026-12-01T01:00:00.000Z' }],
      endsAt: '2026-12-01T01:30:00.000Z',
      saved: false,
    };
    const schedule = vi.spyOn(adminApi.matches, 'autoScheduleTournament').mockImplementation(async (_api, _id, _body, save) => ({ ...plan, saved: save }));
    const saved = vi.fn();
    renderAsAdmin(<AutoSchedulePanel tournamentId={tournament.id} onSaved={saved} />);

    fireEvent.click(screen.getByRole('button', { name: /Jadwalkan otomatis/ }));
    // A closed court cannot be picked.
    expect(await screen.findByRole('checkbox', { name: /Lapangan 2/ })).toBeDisabled();
    // One session per tournament day; day 2 starts later and ends earlier.
    fireEvent.change(screen.getAllByLabelText('Mulai')[1]!, { target: { value: '10:00' } });
    fireEvent.change(screen.getAllByLabelText('Selesai')[1]!, { target: { value: '17:00' } });
    fireEvent.click(screen.getByRole('button', { name: /Lihat pratinjau/ }));

    expect(await screen.findByText(/1 pertandingan · selesai sekitar/)).toBeInTheDocument();
    const body = schedule.mock.calls[0]![2];
    expect(schedule.mock.calls[0]![3]).toBe(false);
    expect(body).toMatchObject({ categoryIds: [category.id], courtIds: ['court-1'], matchDurationMinutes: 30, bufferMinutes: 5, restSlots: 1, mode: 'SEQUENTIAL', scope: 'ALL_OPEN' });
    expect(body.sessions).toEqual([
      { startAt: new Date('2026-12-01T08:00').toISOString(), endAt: new Date('2026-12-01T22:00').toISOString() },
      { startAt: new Date('2026-12-02T10:00').toISOString(), endAt: new Date('2026-12-02T17:00').toISOString() },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Simpan jadwal' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(schedule.mock.calls[1]).toEqual([expect.anything(), tournament.id, body, true]);
  });

  it('adds a day after the last one and refuses overlapping or inverted hours', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, matchDurationMinutes: 30, startDate: '2026-12-01', endDate: '2026-12-01' });
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([court('court-1', 'Lapangan 1')]));
    renderAsAdmin(<AutoSchedulePanel tournamentId={tournament.id} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Jadwalkan otomatis/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Tambah hari/ }));
    const dates = screen.getAllByLabelText(/tanggal/) as HTMLInputElement[];
    expect(dates.map((input) => input.value)).toEqual(['2026-12-01', '2026-12-02']);

    // Shorter than one 30-minute match.
    fireEvent.change(screen.getAllByLabelText('Selesai')[1]!, { target: { value: '08:10' } });
    expect(screen.getByText(/harus cukup untuk minimal satu pertandingan/)).toBeInTheDocument();
    // An end time before the start runs past midnight (18:00–00:00), so it is accepted.
    fireEvent.change(screen.getAllByLabelText('Mulai')[1]!, { target: { value: '18:00' } });
    fireEvent.change(screen.getAllByLabelText('Selesai')[1]!, { target: { value: '00:00' } });
    expect(screen.queryByText(/harus cukup untuk minimal satu pertandingan/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Lihat pratinjau/ })).toBeEnabled();
    fireEvent.change(screen.getAllByLabelText('Mulai')[1]!, { target: { value: '08:00' } });
    fireEvent.change(screen.getAllByLabelText('Selesai')[1]!, { target: { value: '22:00' } });
    // Same date twice is a break, but the two sessions must not overlap.
    fireEvent.change(dates[1]!, { target: { value: '2026-12-01' } });
    expect(screen.getByText('Ada hari main yang jamnya tumpang tindih.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Lihat pratinjau/ })).toBeDisabled();
  });

  it('plays a category only on the days it is switched on for', async () => {
    const categoryE = { ...category, id: 'category-e', name: 'Kategori E' };
    const categoryD = { ...category, id: 'category-d', name: 'Kategori D' };
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, matchDurationMinutes: 30, startDate: '2026-12-01', endDate: '2026-12-02' });
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([categoryE, categoryD]));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([court('court-1', 'Lapangan 1')]));
    const schedule = vi.spyOn(adminApi.matches, 'autoScheduleTournament').mockResolvedValue({ assignments: [], categories: [], endsAt: null, saved: false });
    renderAsAdmin(<AutoSchedulePanel tournamentId={tournament.id} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Jadwalkan otomatis/ }));

    // Day 1: E only. Day 2: D only.
    const dayOne = await screen.findByRole('group', { name: 'Kategori hari 1' });
    const dayTwo = screen.getByRole('group', { name: 'Kategori hari 2' });
    fireEvent.click(within(dayOne).getByRole('button', { name: 'Kategori D' }));
    fireEvent.click(within(dayTwo).getByRole('button', { name: 'Kategori E' }));
    expect(within(dayOne).getByRole('button', { name: 'Kategori D' })).toHaveAttribute('aria-pressed', 'false');

    // Switching E off on day 1 too would leave it nowhere to play.
    fireEvent.click(within(dayOne).getByRole('button', { name: 'Kategori E' }));
    expect(screen.getByText(/Setiap hari main perlu minimal satu kategori/)).toBeInTheDocument();
    fireEvent.click(within(dayOne).getByRole('button', { name: 'Kategori E' }));

    fireEvent.click(screen.getByRole('button', { name: /Lihat pratinjau/ }));
    await waitFor(() => expect(schedule).toHaveBeenCalled());
    expect(schedule.mock.calls[0]![2].sessions.map((session) => session.categoryIds)).toEqual([['category-e'], ['category-d']]);
  });

  it('asks for a court before it can preview', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, matchDurationMinutes: 30 });
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([court('court-1', 'Lapangan 1')]));
    renderAsAdmin(<AutoSchedulePanel tournamentId={tournament.id} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Jadwalkan otomatis/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Lapangan 1/ }));
    expect(screen.getByText('Pilih minimal satu lapangan.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Lihat pratinjau/ })).toBeDisabled();
  });
});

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
    // The other bookings load separately from the form, so wait for the warning.
    expect(await screen.findByText(/Salah satu tim sudah dijadwalkan main pukul/, {}, { timeout: 5000 })).toBeInTheDocument();
  }, 15_000);

  it('shows the scheduling conflict message returned by the API, without the raw error code', async () => {
    mockMatchPage();
    vi.spyOn(adminApi.matches, 'schedule').mockRejectedValue(new ApiClientError(409, { code: 'COURT_OCCUPIED', message: 'Lapangan 1 sudah dipakai pertandingan #3 pukul 10.00–10.30.' }, 'request-1'));
    renderAsAdmin(<MatchDetailView matchId={match.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Simpan jadwal' }));

    expect(await screen.findByText(/Lapangan 1 sudah dipakai pertandingan #3/)).toBeInTheDocument();
    expect(screen.queryByText(/COURT_OCCUPIED/)).not.toBeInTheDocument();
  });

  it('corrects the score of a finished match, refusing one that has no winner', async () => {
    const finished = {
      ...match, status: 'COMPLETED' as const, resultType: 'NORMAL' as const, winnerTeamId: 'team-a', homeSetsWon: 2,
      sets: [1, 2].map((setNumber) => ({ setNumber, homeScore: 21, awayScore: 15, status: 'COMPLETED' as const, winner: 'HOME' as const })),
    };
    mockMatchPage({ detail: finished });
    const correct = vi.spyOn(adminApi.matches, 'correct').mockResolvedValue(finished);
    renderAsAdmin(<MatchDetailView matchId={match.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Koreksi hasil' }));
    const save = screen.getByRole('button', { name: 'Simpan koreksi' });
    fireEvent.change(screen.getByLabelText('Alasan koreksi'), { target: { value: 'Wasit salah ketuk' } });
    // Nothing changed yet.
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Gim 2 Alpha'), { target: { value: '19' } });
    expect(screen.getByText('Skor gim 2 belum menentukan pemenang.')).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Gim 2 Bravo'), { target: { value: '21' } });
    fireEvent.change(screen.getByLabelText('Gim 3 Alpha'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Gim 3 Bravo'), { target: { value: '21' } });
    expect(screen.getByText(/pemenang berubah/)).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(correct).toHaveBeenCalledWith(expect.anything(), match.id, {
      sets: [{ setNumber: 1, homeScore: 21, awayScore: 15 }, { setNumber: 2, homeScore: 19, awayScore: 21 }, { setNumber: 3, homeScore: 10, awayScore: 21 }],
      resultType: 'NORMAL',
      reason: 'Wasit salah ketuk',
    }));
  });
});
