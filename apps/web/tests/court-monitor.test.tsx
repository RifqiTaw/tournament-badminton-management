import type { RealtimeChangeEvent, ScorerMatchSummary } from '@tournament/contracts';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { Scoreboard } from '@/components/monitor/court-monitor';
import { scorerApi } from '@/lib/api/scorer';
import { publishLocalScore } from '@/lib/scorer/local-channel';

import { collection, liveMatch, scheduledMatch, scorerUser } from './scorer-support';

const realtime = vi.hoisted(() => ({
  listeners: [] as Array<(event: RealtimeChangeEvent) => void>,
}));
vi.mock('@/components/realtime/realtime-provider', () => ({
  RealtimeProvider: ({ children }: { children: ReactNode }) => children,
  useRealtime: () => ({
    status: 'connected',
    subscribe: (_subscription: unknown, listener: (event: RealtimeChangeEvent) => void) => {
      realtime.listeners.push(listener);
      return () => undefined;
    },
    onReconnect: () => () => undefined,
  }),
}));

const playing: ScorerMatchSummary = { ...liveMatch, matchNumber: 7 };
const nextUp: ScorerMatchSummary = {
  ...scheduledMatch,
  id: 'match-2',
  matchNumber: 8,
  context: { ...scheduledMatch.context, homeTeam: { id: 'team-c', displayName: 'Charlie' }, awayTeam: { id: 'team-d', displayName: 'Delta' } },
};

const scored = (revision: number, home: number, away: number, status: 'IN_PROGRESS' | 'COMPLETED' = 'IN_PROGRESS'): RealtimeChangeEvent => ({
  version: 1, type: 'match.changed', tournamentId: 'tournament-1', categoryId: 'category-1', matchId: 'match-1', revision,
  occurredAt: '2026-10-01T09:10:00.000Z',
  score: {
    status, courtId: 'court-1', homeSetsWon: status === 'COMPLETED' ? 1 : 0, awaySetsWon: 0,
    winnerTeamId: status === 'COMPLETED' ? 'team-a' : null, updatedAt: '2026-10-01T09:10:00.000Z',
    sets: [{ setNumber: 1, homeScore: home, awayScore: away, status: status === 'COMPLETED' ? 'COMPLETED' : 'IN_PROGRESS' }],
  },
});

function renderBoard() {
  return render(
    <AuthProvider initialSession={{ accessToken: 'token', user: scorerUser }}>
      <Scoreboard tournamentId="tournament-1" courtId="court-1" />
    </AuthProvider>,
  );
}

const points = (team: string) => screen.getByLabelText(`Poin ${team}`);

describe('court monitor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    realtime.listeners.length = 0;
  });

  it('shows the match on court with its score, and what plays next', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));
    expect(points('Bravo')).toHaveTextContent('3');
    expect(screen.getByText(/Berikutnya · #8/)).toBeInTheDocument();
    expect(screen.getByText('Charlie')).toBeInTheDocument();
  });

  it('applies the score carried by a realtime event without asking the server again', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    const get = vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));
    const asked = get.mock.calls.length;

    act(() => realtime.listeners.forEach((listener) => listener(scored(5, 5, 3))));
    expect(points('Alpha')).toHaveTextContent('5');
    expect(get.mock.calls.length).toBe(asked);

    // An older event arriving late never moves the score back.
    act(() => realtime.listeners.forEach((listener) => listener(scored(4, 4, 3))));
    expect(points('Alpha')).toHaveTextContent('5');
  });

  it('keeps a finished match up with its result until the next one starts', async () => {
    const queue = vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));

    queue.mockResolvedValue(collection([nextUp]));
    act(() => realtime.listeners.forEach((listener) => listener(scored(9, 21, 15, 'COMPLETED'))));
    expect(await screen.findByText('Pertandingan selesai')).toBeInTheDocument();
    expect(points('Alpha')).toHaveTextContent('1');
    expect(screen.getByText(/Berikutnya · #8/)).toBeInTheDocument();
  });

  it('takes the score straight from the scorer screen on the same device', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));

    publishLocalScore({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: 9 }] });
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('9'));
    expect(screen.getByText('Langsung dari HP wasit')).toBeInTheDocument();
  });

  it('marks the serving player from the live score on the court monitor', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([{ ...playing, context: { ...playing.context, players: { home: ['Alice', 'Anya'], away: ['Bob', 'Bima'] } } }]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue({
      ...liveMatch,
      context: { ...liveMatch.context, players: { home: ['Alice', 'Anya'], away: ['Bob', 'Bima'] } },
      sets: [{ ...liveMatch.sets[0]!, serviceState: { side: 'HOME', playerIndex: 1, homeRight: 1, awayRight: 0 } }],
    });
    renderBoard();
    expect(await screen.findByLabelText('Anya sedang servis')).toBeInTheDocument();
  });
});
