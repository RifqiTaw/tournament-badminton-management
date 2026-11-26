import type { MatchDetail, MatchSummary, RealtimeChangeEvent, Team } from '@tournament/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { PublicMatches } from '@/components/public/public-views';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { publicApi } from '@/lib/api/public';

const realtime = vi.hoisted(() => ({
  listeners: [] as Array<{ id: string; listener: (event: RealtimeChangeEvent) => void }>,
}));
vi.mock('@/components/realtime/realtime-provider', () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => children,
  useRealtime: () => ({
    status: 'connected',
    subscribe: (subscription: { id: string }, listener: (event: RealtimeChangeEvent) => void) => {
      realtime.listeners.push({ id: subscription.id, listener });
      return () => undefined;
    },
    onReconnect: () => () => undefined,
  }),
}));

const player = (id: string, fullName: string) => ({ id, fullName, displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null });
const teams: Team[] = [
  { id: 'team-a', categoryId: 'category-1', displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player: player('player-a', 'Alice') }], roster: null },
  { id: 'team-b', categoryId: 'category-1', displayName: 'Bravo', status: 'ACTIVE', seed: 2, clubName: null, members: [{ position: 1, player: player('player-b', 'Bob') }], roster: null },
];
const live: MatchSummary = {
  id: 'match-1', categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null, roundNumber: 1, roundLabel: 'Round 1',
  homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: 'court-1', scheduledAt: '2026-10-01T09:00:00.000Z', status: 'IN_PROGRESS', resultType: null,
  winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision: 10, kind: 'SINGLE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null,
  homeRubbersWon: 0, awayRubbersWon: 0, sets: [{ setNumber: 1, homeScore: 17, awayScore: 16, status: 'IN_PROGRESS', winner: null }],
};
const event = (revision: number): RealtimeChangeEvent => ({ version: 1, type: 'match.changed', tournamentId: 'event-1', categoryId: 'category-1', matchId: 'match-1', revision } as RealtimeChangeEvent);

function renderSchedule(matches: MatchSummary[]) {
  return render(
    <AuthProvider initialSession={null}>
      <PublicMatches matches={matches} teams={teams} courts={[{ id: 'court-1', name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' }]} slug="city-open" categories={[{ id: 'category-1', name: 'Open Singles' }]} />
    </AuthProvider>,
  );
}

const awayPoints = () => screen.getByLabelText('Gim 1 (berlangsung): 16 poin', { exact: false });

describe('public live score cards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    realtime.listeners.length = 0;
  });

  it('shows the current server beside the player in both list and grid and updates it live', async () => {
    const opening = { side: 'HOME' as const, playerIndex: 0, homeRight: 0, awayRight: 0 };
    const switched = { side: 'AWAY' as const, playerIndex: 0, homeRight: 0, awayRight: 0 };
    vi.spyOn(publicApi, 'followMatch').mockResolvedValue({ match: { ...live, revision: 11, sets: [{ ...live.sets![0]!, serviceState: switched }] } as MatchDetail, pollSeconds: null });
    renderSchedule([{ ...live, sets: [{ ...live.sets![0]!, serviceState: opening }] }]);
    expect(screen.getByLabelText('Alice sedang servis')).toBeInTheDocument();
    act(() => realtime.listeners.find((entry) => entry.id === 'category-1')!.listener(event(11)));
    await waitFor(() => expect(screen.getByLabelText('Bob sedang servis')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
    expect(screen.getByLabelText('Bob sedang servis')).toBeInTheDocument();
  });

  it('patches the changed card from the browser without waiting for a page refresh', async () => {
    const latest: MatchDetail = { ...live, revision: 11, sets: [{ setNumber: 1, homeScore: 17, awayScore: 17, status: 'IN_PROGRESS', winner: null }] } as MatchDetail;
    const fetchMatch = vi.spyOn(publicApi, 'followMatch').mockResolvedValue({ match: latest, pollSeconds: null });
    renderSchedule([live]);
    expect(awayPoints()).toBeInTheDocument();

    act(() => realtime.listeners.find((entry) => entry.id === 'category-1')!.listener(event(11)));

    await waitFor(() => expect(screen.getAllByLabelText('Gim 1 (berlangsung): 17 poin')).toHaveLength(2));
    expect(fetchMatch).toHaveBeenCalledWith(expect.anything(), 'match-1', 11);
  });

  it('refetches live matches when the screen comes back, and says when the server cannot be reached', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchMatch = vi.spyOn(publicApi, 'followMatch').mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    renderSchedule([live]);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(fetchMatch).toHaveBeenCalledWith(expect.anything(), 'match-1'));
    expect(await screen.findByText('Server tidak bisa dihubungi')).toBeInTheDocument();

    fetchMatch.mockRejectedValue(new ApiClientError(503, { code: 'INTERNAL_ERROR', message: 'Gagal' } as never, 'request-1'));
    now += 10_000; // after a failure the server is left alone for a few seconds
    act(() => window.dispatchEvent(new Event('focus')));
    expect(await screen.findByText('Server sedang bermasalah')).toBeInTheDocument();
  });

  it('ignores events the page already shows, and never lets an older answer overwrite a newer one', async () => {
    const fetchMatch = vi.spyOn(publicApi, 'followMatch').mockResolvedValue({ match: { ...live, revision: 9 } as MatchDetail, pollSeconds: null });
    renderSchedule([live]);
    act(() => realtime.listeners[0]!.listener(event(10)));
    expect(fetchMatch).not.toHaveBeenCalled();

    act(() => realtime.listeners[0]!.listener(event(12)));
    await waitFor(() => expect(fetchMatch).toHaveBeenCalledTimes(1));
    expect(awayPoints()).toBeInTheDocument();
  });
});
