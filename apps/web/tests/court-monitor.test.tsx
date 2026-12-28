import type { RealtimeChangeEvent, ScorerMatchSummary } from '@tournament/contracts';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { Scoreboard, TournamentMonitor } from '@/components/monitor/court-monitor';
import { scorerApi } from '@/lib/api/scorer';
import { publishLocalScore } from '@/lib/scorer/local-channel';

import { collection, liveMatch, scheduledMatch, scorerCourts, scorerUser } from './scorer-support';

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

  it.each([1, 2, 3, 4])('displays %i simultaneous matches and excludes idle courts', async (count) => {
    const courts = Array.from({ length: count + 1 }, (_, index) => ({ id: `court-${index + 1}`, name: `Lapangan ${index + 1}`, status: 'AVAILABLE' as const }));
    const matches = courts.slice(0, count).map((court, index) => ({
      ...liveMatch, id: `match-${index + 1}`, courtId: court.id,
      context: { ...liveMatch.context, court },
      sets: [{ ...liveMatch.sets[0]!, homeScore: index + 10 }],
    }));
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection([{ ...scorerCourts[0], courts }]));
    vi.spyOn(scorerApi, 'queue').mockImplementation(async (_api, _tournament, courtId) => collection(matches.filter((match) => match.courtId === courtId)));
    vi.spyOn(scorerApi, 'get').mockImplementation(async (_api, id) => matches.find((match) => match.id === id)!);
    render(<AuthProvider initialSession={{ accessToken: 'token', user: scorerUser }}><TournamentMonitor tournamentId="tournament-1" /></AuthProvider>);
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Skor' })).toHaveLength(count));
    for (let index = 0; index < count; index++) {
      const board = screen.getByRole('region', { name: `Lapangan ${index + 1}` });
      expect(within(board).getByLabelText('Poin Alpha')).toHaveTextContent(String(index + 10));
    }
    expect(screen.queryByRole('region', { name: `Lapangan ${count + 1}` })).not.toBeInTheDocument();
    expect(await screen.findByText(`${count} layar pertandingan`)).toBeInTheDocument();
    // Three courts stack as strips, so the screen has no hole.
    expect(screen.getByLabelText('Semua lapangan').querySelectorAll('.tvb-strip')).toHaveLength(count === 3 ? 3 : 0);
  });

  it('adds a newly started court to an initially idle tournament monitor', async () => {
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    const queue = vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    render(<AuthProvider initialSession={{ accessToken: 'token', user: scorerUser }}><TournamentMonitor tournamentId="tournament-1" /></AuthProvider>);
    expect(await screen.findByText('Menunggu pertandingan')).toBeInTheDocument();
    queue.mockResolvedValue(collection([playing]));
    act(() => realtime.listeners.forEach((listener) => listener(scored(5, 5, 3))));
    expect(await screen.findByRole('region', { name: 'Lapangan 1' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Menunggu pertandingan')).not.toBeInTheDocument());
  });

  it('shows the tournament logos and the next match while the court waits', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([nextUp]));
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    vi.spyOn(scorerApi, 'logos').mockResolvedValue(collection([{ id: 'logo-1' }]));
    const logo = vi.spyOn(scorerApi, 'logo').mockResolvedValue({ id: 'logo-1', name: 'PBSI', dataUrl: 'data:image/png;base64,AAAA' });
    const { container } = renderBoard();
    const waiting = await screen.findByRole('region', { name: 'Layar tunggu' });
    expect(waiting).toHaveTextContent(/Lapangan 1 · Berikutnya · #8/);
    expect(waiting).toHaveTextContent('Charlie');
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,AAAA'));
    // Told of a change, it asks for the list again but not for a picture it has.
    vi.mocked(scorerApi.logos).mockResolvedValue(collection([]));
    act(() => realtime.listeners.forEach((listener) => listener({ version: 1, type: 'tournament.changed', tournamentId: 'tournament-1', occurredAt: '2026-10-01T09:10:00.000Z' })));
    await waitFor(() => expect(container.querySelector('img')).toBeNull());
    expect(logo).toHaveBeenCalledTimes(1);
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

  it('reads a relay again on every event, and shows the segment and its players', async () => {
    const relayed = (homeScore: number) => ({
      ...liveMatch, revision: homeScore, sets: [],
      relay: {
        state: { configuration: { checkpoints: [20, 40] }, status: 'IN_PROGRESS' as const, segments: [{ segmentNumber: 1, homeLineup: ['h1'], awayLineup: ['a1'], homeScore, awayScore: 3 }], resultType: null, winner: null, forfeitingSide: null },
        rosters: { home: [{ id: 'h1', name: 'Andi' }], away: [{ id: 'a1', name: 'Candra' }] },
        homeScore, awayScore: 3, activeSegment: 1, checkpoint: 20, canScore: true, canStartSegment: false, canCorrect: true,
      },
    });
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    const get = vi.spyOn(scorerApi, 'get').mockResolvedValue(relayed(4));
    renderBoard();
    // The queue has games of its own, so wait for what only the relay read brings.
    expect(await screen.findByText('SEGMEN 1 · TARGET 20')).toBeInTheDocument();
    expect(points('Alpha')).toHaveTextContent('4');
    expect(screen.getByText('Andi')).toBeInTheDocument();

    get.mockResolvedValue(relayed(9));
    const event = scored(9, 0, 0) as Extract<RealtimeChangeEvent, { type: 'match.changed' }>;
    act(() => realtime.listeners.forEach((listener) => listener({ ...event, score: { ...event.score!, sets: [], relay: true } })));
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('9'));
  });

  it('shows the squad big and the three players small when three play a side', async () => {
    const trio = {
      ...liveMatch, revision: 5, sets: [],
      relay: {
        state: { configuration: { checkpoints: [20, 40] }, status: 'IN_PROGRESS' as const, segments: [{ segmentNumber: 1, homeLineup: ['h1', 'h2', 'h3'], awayLineup: ['a1', 'a2', 'a3'], homeScore: 4, awayScore: 3 }], resultType: null, winner: null, forfeitingSide: null },
        rosters: { home: [{ id: 'h1', name: 'Andi' }, { id: 'h2', name: 'Budi' }, { id: 'h3', name: 'Citra' }], away: [{ id: 'a1', name: 'Dewi' }, { id: 'a2', name: 'Eka' }, { id: 'a3', name: 'Fajar' }] },
        homeScore: 4, awayScore: 3, activeSegment: 1, checkpoint: 20, canScore: true, canStartSegment: false, canCorrect: true,
      },
    };
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(trio);
    const { container } = renderBoard();
    expect(await screen.findByText('SEGMEN 1 · TARGET 20')).toBeInTheDocument();
    // The big line is the squad; the players are on the small line, one element each.
    const homeClub = container.querySelector('[data-club="home"]')!;
    expect(homeClub).toHaveClass('tvb-trio');
    expect([...homeClub.querySelectorAll('.tvb-player')].map((node) => node.textContent)).toEqual(['Andi', 'Budi', 'Citra']);
    expect(container.querySelector('.tvb-side.home .tvb-name')).toHaveTextContent('Alpha');
    expect([...container.querySelectorAll('[data-club="away"] .tvb-player')].map((node) => node.textContent)).toEqual(['Dewi', 'Eka', 'Fajar']);
  });

  it('keeps a finished match up with its result until the next one starts', async () => {
    const queue = vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));

    queue.mockResolvedValue(collection([nextUp]));
    act(() => realtime.listeners.forEach((listener) => listener(scored(9, 21, 15, 'COMPLETED'))));
    // The points of the last game stay up big, the header says it is over, and the winner is lit.
    expect(await screen.findByText('SELESAI')).toBeInTheDocument();
    expect(points('Alpha')).toHaveTextContent('21');
    expect(points('Bravo')).toHaveTextContent('15');
    expect(points('Alpha').closest('.tvb-side')).toHaveClass('on');
    expect(points('Bravo').closest('.tvb-side')).not.toHaveClass('on');
    expect(screen.getByText(/Berikutnya · #8/)).toBeInTheDocument();
  });

  it('names each side\'s club(s) in small type under the players, and nothing when there is none', async () => {
    const withClubs = { ...playing, context: { ...playing.context, clubs: { home: ['PB Bedahulu'], away: ['Happy BC', 'WBH'] } } };
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([withClubs, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));
    const clubs = [...document.querySelectorAll('[data-club]')].map((node) => [node.getAttribute('data-club'), node.textContent]);
    expect(clubs).toEqual([['home', 'PB Bedahulu'], ['away', 'Happy BC / WBH']]);
  });

  it('shows no club line when the match carries no club names', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([playing, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    await waitFor(() => expect(points('Alpha')).toHaveTextContent('4'));
    expect(document.querySelector('[data-club]')).toBeNull();
  });

  it('is the TV board: court and game in the header, a row per side, earlier games in their own columns, the side that served lit', async () => {
    const twoGames = {
      ...liveMatch,
      homeSetsWon: 1,
      context: { ...liveMatch.context, players: { home: ['Alice'], away: ['Bob'] } },
      sets: [
        { setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED' as const, winner: 'HOME' as const },
        { setNumber: 2, homeScore: 3, awayScore: 5, status: 'IN_PROGRESS' as const, winner: null, serviceState: { side: 'AWAY' as const, playerIndex: 0, homeRight: 0 as const, awayRight: 0 as const } },
      ],
    };
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([{ ...playing, context: { ...twoGames.context } }, nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(twoGames);
    renderBoard();
    await waitFor(() => expect(points('Bravo')).toHaveTextContent('5'));
    const board = screen.getByRole('region', { name: 'Lapangan 1' });
    expect(within(board).getByText('GIM 2')).toBeInTheDocument();
    // The earlier game is a small column on each row; the live game is the big box.
    const rows = [...board.querySelectorAll('.tvb-side')];
    expect(rows.map((row) => [row.classList[1], row.querySelector('.tvb-games')!.textContent, row.querySelector('.tvb-points')!.textContent])).toEqual([
      ['home', '21', '3'],
      ['away', '15', '5'],
    ]);
    // Bravo won the last rally (it serves): its row is lit.
    expect(rows[1]).toHaveClass('on');
    expect(rows[0]).not.toHaveClass('on');
    expect(screen.getByLabelText('Bob sedang servis')).toBeInTheDocument();
    expect(screen.getByText('Tersambung')).toBeInTheDocument();
  });

  it('shows what comes next, large, while nothing is on court', async () => {
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([nextUp]));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderBoard();
    expect(await screen.findByText(/Berikutnya · #8/)).toHaveClass('tvb-wait-label');
    expect(screen.getByText('Charlie')).toHaveClass('tvb-wait-team', 'home');
    expect(screen.getByText('Delta')).toHaveClass('tvb-wait-team', 'away');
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
