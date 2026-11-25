import type { MatchDetail, MatchSummary, Team } from '@tournament/contracts';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { PublicMatches } from '@/components/public/public-views';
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
const comeBack = () => act(() => { window.dispatchEvent(new Event('focus')); });

describe('public live scores without a realtime connection (polling mode)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads every live match of the tournament in one request, with no "disconnected" banner', async () => {
    const fetchLive = vi.spyOn(publicApi, 'live').mockResolvedValue([
      match('match-1', 'court-1', 9, 11) as MatchDetail,
      match('match-2', 'court-2', 12, 21) as MatchDetail,
    ]);
    const fetchMatch = vi.spyOn(publicApi, 'match');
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
    vi.spyOn(publicApi, 'live').mockResolvedValue([match('match-2', 'court-2', 12, 21) as MatchDetail]);
    const fetchMatch = vi.spyOn(publicApi, 'match').mockResolvedValue({ ...match('match-1', 'court-1', 21, 30, 'COMPLETED') } as MatchDetail);
    renderSchedule([match('match-1', 'court-1', 5, 10), match('match-2', 'court-2', 4, 20)]);
    comeBack();
    await waitFor(() => expect(fetchMatch).toHaveBeenCalledTimes(1));
    comeBack();
    await waitFor(() => expect(publicApi.live).toHaveBeenCalledTimes(2));
    expect(fetchMatch).toHaveBeenCalledTimes(1);
  });
});
