import { hideLiveScore, type MatchDetail, type MatchSummary, type Team } from '@tournament/contracts';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { PublicMatches } from '@/components/public/public-views';
import { backoffDelayMs } from '@/hooks/use-live-matches';
import { ApiClientError } from '@/lib/api/client';
import { publicApi } from '@/lib/api/public';

// A signed-out visitor in polling mode: no realtime connection at all, on purpose.
vi.mock('@/components/realtime/realtime-provider', () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => children,
  useRealtime: () => ({
    status: 'disconnected',
    mode: 'polling',
    subscribe: () => () => undefined,
    onReconnect: () => () => undefined,
  }),
}));

const player = (id: string, fullName: string) => ({ id, fullName, displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null });
const teams: Team[] = [
  { id: 'team-a', categoryId: 'category-1', displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player: player('player-a', 'Alice') }], roster: null },
  { id: 'team-b', categoryId: 'category-1', displayName: 'Bravo', status: 'ACTIVE', seed: 2, clubName: null, members: [{ position: 1, player: player('player-b', 'Bob') }], roster: null },
];
const match = (id: string, courtId: string, homeScore: number, revision: number, status: MatchSummary['status'] = 'IN_PROGRESS'): MatchSummary => ({
  id, categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null, roundNumber: 1, roundLabel: 'Round 1',
  homeTeamId: 'team-a', awayTeamId: 'team-b', courtId, scheduledAt: '2026-10-01T09:00:00.000Z', status, resultType: null,
  winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision, kind: 'SINGLE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null,
  homeRubbersWon: 0, awayRubbersWon: 0, sets: [{ setNumber: 1, homeScore, awayScore: 3, status: 'IN_PROGRESS', winner: null }],
});
const courts = [{ id: 'court-1', name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' as const }, { id: 'court-2', name: 'Court 2', displayOrder: 1, status: 'AVAILABLE' as const }];

function renderSchedule(matches: MatchSummary[]) {
  return render(
    <AuthProvider initialSession={null}>
      <PublicMatches matches={matches} teams={teams} courts={courts} slug="city-open" categories={[{ id: 'category-1', name: 'Open Singles' }]} />
    </AuthProvider>,
  );
}
const followed = (matches: MatchDetail[], pollSeconds: number | null = null) => ({ matches, pollSeconds });
const comeBack = () => act(() => { window.dispatchEvent(new Event('focus')); });

describe('public live scores without a realtime connection (polling mode)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads every live match of the tournament in one request, with no "disconnected" banner', async () => {
    const fetchLive = vi.spyOn(publicApi, 'followLive').mockResolvedValue(followed([
      match('match-1', 'court-1', 9, 11) as MatchDetail,
      match('match-2', 'court-2', 12, 21) as MatchDetail,
    ]));
    const fetchMatch = vi.spyOn(publicApi, 'followMatch');
    renderSchedule([match('match-1', 'court-1', 5, 10), match('match-2', 'court-2', 4, 20)]);
    comeBack();
    await waitFor(() => expect(screen.getAllByLabelText('Gim 1 (berlangsung): 12 poin', { exact: false }).length).toBeGreaterThan(0));
    expect(screen.getAllByLabelText('Gim 1 (berlangsung): 9 poin', { exact: false }).length).toBeGreaterThan(0);
    expect(fetchLive).toHaveBeenCalledTimes(1);
    expect(fetchLive).toHaveBeenCalledWith(expect.anything(), 'city-open');
    expect(fetchMatch).not.toHaveBeenCalled();
    expect(screen.queryByText(/Live terputus/)).not.toBeInTheDocument();
  });

  it('reads a match that left the live list once for its final score, then stops polling it', async () => {
    vi.spyOn(publicApi, 'followLive').mockResolvedValue(followed([match('match-2', 'court-2', 12, 21) as MatchDetail]));
    const fetchMatch = vi.spyOn(publicApi, 'followMatch').mockResolvedValue({ match: match('match-1', 'court-1', 21, 30, 'COMPLETED') as MatchDetail, pollSeconds: null });
    renderSchedule([match('match-1', 'court-1', 5, 10), match('match-2', 'court-2', 4, 20)]);
    comeBack();
    await waitFor(() => expect(fetchMatch).toHaveBeenCalledTimes(1));
    comeBack();
    await waitFor(() => expect(publicApi.followLive).toHaveBeenCalledTimes(2));
    expect(fetchMatch).toHaveBeenCalledTimes(1);
  });
});

describe('leaving a struggling server alone', () => {
  afterEach(() => vi.restoreAllMocks());

  const busy = (retryAfter?: number) =>
    new ApiClientError(429, { code: 'RATE_LIMITED', message: 'Terlalu banyak permintaan.', ...(retryAfter === undefined ? {} : { details: { retryAfter } }) }, 'request-1');

  it('waits longer after each failure in a row, up to a minute, never sooner than the server asks', () => {
    const none = () => 0;
    expect([1, 2, 3, 4, 5, 9].map((failures) => backoffDelayMs(failures, new Error('500'), none))).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    expect(backoffDelayMs(1, busy(30), none)).toBe(30_000);
    expect(backoffDelayMs(1, busy(600), none)).toBe(60_000);
    // Spread out: up to a quarter more, never less.
    expect(backoffDelayMs(1, new Error('500'), () => 0.999)).toBeLessThanOrEqual(6_250);
    expect(backoffDelayMs(1, new Error('500'), () => 0.999)).toBeGreaterThan(5_000);
  });

  it('asks nothing while paused after a "too many requests", then resumes and keeps the normal pace', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchLive = vi.spyOn(publicApi, 'followLive')
      .mockRejectedValueOnce(busy(30))
      .mockResolvedValue(followed([match('match-1', 'court-1', 9, 11) as MatchDetail]));
    renderSchedule([match('match-1', 'court-1', 5, 10)]);
    comeBack();
    await waitFor(() => expect(screen.getByText('Server sedang sibuk')).toBeInTheDocument());
    expect(fetchLive).toHaveBeenCalledTimes(1);

    now += 20_000; // still inside the 30s the server asked for
    comeBack();
    expect(fetchLive).toHaveBeenCalledTimes(1);

    now += 20_000; // past it (even with the random extra)
    comeBack();
    await waitFor(() => expect(screen.getAllByLabelText('Gim 1 (berlangsung): 9 poin', { exact: false }).length).toBeGreaterThan(0));
    expect(screen.queryByText('Server sedang sibuk')).not.toBeInTheDocument();

    comeBack(); // success cleared the pause
    await waitFor(() => expect(fetchLive).toHaveBeenCalledTimes(3));
  });
});

describe("the organisers' emergency switch, as viewers see it", () => {
  afterEach(() => vi.restoreAllMocks());

  const paused = () =>
    new ApiClientError(503, { code: 'LIVE_PAUSED', message: 'Skor live dihentikan sementara oleh panitia.', details: { retryAfter: 60 } }, 'request-1');

  it('says the organisers paused live scores (not a fault), asks nothing for a minute, then picks up again', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchLive = vi
      .spyOn(publicApi, 'followLive')
      .mockRejectedValueOnce(paused())
      .mockResolvedValue(followed([match('match-1', 'court-1', 9, 11) as MatchDetail]));
    renderSchedule([match('match-1', 'court-1', 5, 10)]);
    comeBack();
    expect(await screen.findByText('Skor live dihentikan sementara oleh panitia')).toBeInTheDocument();
    expect(screen.queryByText(/Server sedang/)).not.toBeInTheDocument();

    now += 50_000;
    comeBack();
    expect(fetchLive).toHaveBeenCalledTimes(1);

    now += 30_000;
    comeBack();
    await waitFor(() => expect(screen.getAllByLabelText('Gim 1 (berlangsung): 9 poin', { exact: false }).length).toBeGreaterThan(0));
    expect(screen.queryByText('Skor live dihentikan sementara oleh panitia')).not.toBeInTheDocument();
  });

  it('takes the score already on screen away, and brings it back when scores resume', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(publicApi, 'followLive')
      .mockRejectedValueOnce(paused())
      .mockResolvedValue(followed([match('match-1', 'court-1', 9, 11) as MatchDetail]));
    const shown = (points: number) => screen.queryAllByLabelText(`Gim 1 (berlangsung): ${points} poin`, { exact: false });
    renderSchedule([match('match-1', 'court-1', 5, 10)]);
    expect(shown(5).length).toBeGreaterThan(0);
    comeBack();
    await screen.findByText('Skor live dihentikan sementara oleh panitia');
    expect(shown(5)).toHaveLength(0);

    now += 80_000;
    comeBack();
    await waitFor(() => expect(shown(9).length).toBeGreaterThan(0));
  });

  it('shows a page loaded during the stop without a score, then the real one although no point was played since', async () => {
    vi.spyOn(publicApi, 'followLive').mockResolvedValue(followed([match('match-1', 'court-1', 9, 11) as MatchDetail]));
    renderSchedule([hideLiveScore(match('match-1', 'court-1', 5, 11))]);
    expect(screen.queryAllByLabelText('Gim 1 (berlangsung)', { exact: false })).toHaveLength(0);
    comeBack();
    await waitFor(() => expect(screen.getAllByLabelText('Gim 1 (berlangsung): 9 poin', { exact: false }).length).toBeGreaterThan(0));
  });

  it('polls at the slower pace the organisers asked for', async () => {
    const every = vi.spyOn(window, 'setInterval');
    vi.spyOn(publicApi, 'followLive').mockResolvedValue(followed([match('match-1', 'court-1', 9, 11) as MatchDetail], 30));
    renderSchedule([match('match-1', 'court-1', 5, 10)]);
    comeBack();
    await waitFor(() => expect(every.mock.calls.some(([, delay]) => delay === 30_000)).toBe(true));
  });
});
