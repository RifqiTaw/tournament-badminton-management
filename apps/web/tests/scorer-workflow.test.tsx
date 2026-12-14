import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CourtQueueView } from '@/components/scorer/court-queue-view';
import { ScorerMatchView } from '@/components/scorer/scorer-match-view';
import { formatDuration } from '@/components/match-clock';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';

import { assignedMatch, collection, liveMatch, onCourtOne, renderAsScorer, scheduledMatch, scorerCourts } from './scorer-support';

/**
 * Taps a referee makes are far apart; the screen ignores a second tap on one card within
 * a fraction of a second (a bounce of the finger). Tests that tap one card several times
 * in a row move the clock between taps, as real taps would.
 */
function tapClock() {
  vi.useFakeTimers({ toFake: ['Date'] });
  return (element: HTMLElement) => {
    vi.setSystemTime(Date.now() + 400);
    fireEvent.click(element);
  };
}

describe('scorer workflow', () => {
  afterEach(() => {
    // Close the screens first: until then a phone's sync engine may still write its
    // queue or call the API, which would leak into the next test.
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('asks a new phone for its court, then remembers the choice', async () => {
    window.localStorage.clear();
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    const queue = vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([assignedMatch]));
    renderAsScorer(<CourtQueueView />);
    fireEvent.click(await screen.findByRole('button', { name: /Lapangan 1/ }));
    expect(await screen.findByRole('button', { name: 'Mulai' })).toBeInTheDocument();
    expect(queue).toHaveBeenCalledWith(expect.anything(), 'tournament-1', 'court-1');
    expect(JSON.parse(window.localStorage.getItem('scorer-court')!)).toEqual({ tournamentId: 'tournament-1', courtId: 'court-1' });
  });

  it('opened while the server cannot be reached, comes up by itself once it can', async () => {
    onCourtOne();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reachable = false;
    vi.spyOn(scorerApi, 'courts').mockImplementation(async () => {
      if (!reachable) throw new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi.');
      return collection(scorerCourts);
    });
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([assignedMatch]));
    renderAsScorer(<CourtQueueView />);
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(screen.getByText('Lapangan tidak bisa dimuat')).toBeInTheDocument();
    reachable = true;
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    expect(screen.getByRole('button', { name: 'Mulai' })).toBeInTheDocument();
  });

  it('opens a relay to pick its players instead of starting it as games', async () => {
    window.localStorage.setItem('scorer-court', JSON.stringify({ tournamentId: 'tournament-1', courtId: 'court-1' }));
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    const relay = { state: { configuration: { checkpoints: [5, 10] }, status: 'READY' as const, segments: [], resultType: null, winner: null, forfeitingSide: null }, homeScore: 0, awayScore: 0, activeSegment: 1, checkpoint: 5, canScore: false, canStartSegment: true, canCorrect: false, rosters: { home: [], away: [] } };
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([{ ...assignedMatch, relay }]));
    renderAsScorer(<CourtQueueView />);
    expect(await screen.findByRole('link', { name: 'Isi susunan pemain' })).toHaveAttribute('href', '/scorer/matches/match-1');
    expect(screen.queryByRole('button', { name: 'Mulai' })).not.toBeInTheDocument();
  });

  it("starts the court's next match with one tap and lists what follows", async () => {
    onCourtOne();
    const later = { ...assignedMatch, id: 'match-2', scheduledAt: '2026-10-01T10:00:00.000Z', context: { ...assignedMatch.context, homeTeam: { id: 'team-c', displayName: 'Charlie' }, awayTeam: { id: 'team-d', displayName: 'Delta' } } };
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([assignedMatch, later]));
    const start = vi.spyOn(scorerApi, 'start').mockResolvedValue({ ...scheduledMatch, status: 'IN_PROGRESS', revision: 1 });
    renderAsScorer(<CourtQueueView />);
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Charlie vs Delta')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Mulai' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mulai' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.anything(), 'match-1', 0));
  });


  it('keeps scoring on the phone while the server cannot be reached, and sends it when it can', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const sync = vi.spyOn(scorerApi, 'syncScore').mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    fireEvent.click(alpha);
    // The point is on screen at once; the referee is never held up.
    expect(alpha).toHaveTextContent('5');
    expect(alpha).toBeEnabled();
    const waiting = await screen.findByRole('button', { name: /Koneksi lambat · 1 perubahan menunggu/ });
    sync.mockResolvedValue({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: 5, awayScore: 3 }] } as never);
    fireEvent.click(waiting);
    expect(await screen.findByText('Tersinkron')).toBeInTheDocument();
    expect(sync).toHaveBeenLastCalledWith(expect.anything(), 'match-1', 1, { home: 5, away: 3 }, { home: 4, away: 3 });
  });

  it('lets the referee choose a doubles server and receiver, then rotates service with points', async () => {
    const doubles = {
      ...liveMatch,
      context: { ...liveMatch.context, players: { home: ['Alice', 'Anya'], away: ['Bob', 'Bima'] } },
      sets: [{ ...liveMatch.sets[0]!, homeScore: 0, awayScore: 0 }],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(doubles);
    vi.spyOn(scorerApi, 'setService').mockImplementation(async (_api, _id, _set, state) => ({ ...doubles, sets: [{ ...doubles.sets[0]!, serviceState: state }] }) as never);
    const sync = vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...doubles, sets: [{ ...doubles.sets[0]!, homeScore: score.home, awayScore: score.away, serviceState: score.serviceState }] }) as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    // Nothing can be scored until the first server is chosen: tap the server, then the receiver.
    fireEvent.click(await screen.findByRole('button', { name: 'Servis Alice' }));
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
    expect(screen.getByText('Ketuk penerima servis')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Penerima Anya' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Penerima Bob' }));
    await waitFor(() => expect(screen.getByLabelText('Poin untuk Alpha')).toHaveTextContent('Alice'));
    const opening = { side: 'HOME', playerIndex: 0, homeRight: 0, awayRight: 0 };
    // Drawn as a court: Alice serves from Alpha's right court, Bob receives in Bravo's right
    // court. Alpha is on the left half, so its right court is the lower box; Bravo's is the upper.
    const alphaCard = screen.getByRole('button', { name: 'Poin untuk Alpha' });
    const bravoCard = screen.getByRole('button', { name: 'Poin untuk Bravo' });
    const boxes = (card: HTMLElement) => [...card.querySelectorAll('[data-court]')].map((box) => [box.getAttribute('data-court'), box.getAttribute('data-role'), box.textContent?.replace(/kanan|kiri/, '')]);
    expect(boxes(alphaCard)).toEqual([['left', null, 'Anya'], ['right', 'server', 'Alice']]);
    expect(boxes(bravoCard)).toEqual([['right', 'receiver', 'Bob'], ['left', null, 'Bima']]);
    expect(within(alphaCard).getByRole('img', { name: 'Servis dari kotak kanan' })).toBeInTheDocument();
    expect(scorerApi.setService).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, opening, { home: 0, away: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    await waitFor(() => expect(sync).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, { home: 1, away: 0, serviceState: { ...opening, homeRight: 1 } }, { home: 0, away: 0 }));

    // A point given to the wrong side comes off without choosing the server again: service
    // is worked out as if that rally had never been played.
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Bravo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kurangi satu poin Alpha' }));
    expect(screen.queryByText('Ketuk pemain yang servis')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Bravo' })).toHaveTextContent('1');
    await waitFor(() => expect(sync).toHaveBeenLastCalledWith(expect.anything(), 'match-1', 1, { home: 0, away: 1, serviceState: { side: 'AWAY', playerIndex: 1, homeRight: 0, awayRight: 0 } }, expect.anything()));
  });

  it('writes the running game under the buttons as on the scoresheet, and can be hidden', async () => {
    const tap = tapClock();
    const doubles = {
      ...liveMatch,
      context: { ...liveMatch.context, players: { home: ['Alice', 'Anya'], away: ['Bob', 'Bima'] } },
      sets: [{ ...liveMatch.sets[0]!, homeScore: 0, awayScore: 0 }],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(doubles);
    vi.spyOn(scorerApi, 'setService').mockImplementation(async (_api, _id, _set, state) => ({ ...doubles, sets: [{ ...doubles.sets[0]!, serviceState: state }] }) as never);
    vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...doubles, sets: [{ ...doubles.sets[0]!, homeScore: score.home, awayScore: score.away, serviceState: score.serviceState }] }) as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Servis Alice' }));
    fireEvent.click(screen.getByRole('button', { name: 'Penerima Bob' }));
    const strip = await screen.findByRole('region', { name: 'Lembar skor gim 1' });
    expect(within(strip).getByText(/Belum ada poin/)).toBeInTheDocument();

    tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    tap(screen.getByRole('button', { name: 'Poin untuk Bravo' }));
    // Alice serves and wins two; Bravo wins the third and Bima, in the left court at 1, serves.
    // (Blank boxes follow, as on the paper form.)
    const rows = () => within(screen.getByRole('region', { name: 'Lembar skor gim 1' })).getAllByRole('row').map((row) => [...row.children].slice(0, 6).map((cell) => cell.textContent));
    await waitFor(() => expect(rows()).toEqual([
      ['Alice', 'S', '0', '1', '2', ''],
      ['Anya', '', '', '', '', ''],
      ['Bob', 'R', '0', '', '', ''],
      ['Bima', '', '', '', '', '1'],
    ]));

    fireEvent.click(within(strip).getByRole('button', { name: /Sembunyikan/ }));
    expect(within(screen.getByRole('region', { name: 'Lembar skor gim 1' })).queryByRole('table')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('scorer-rally-strip.hidden')).toBe('1');
  });

  it('says so, without guessing, when the phone did not see the game from 0-0', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const strip = await screen.findByRole('region', { name: 'Lembar skor gim 1' });
    expect(within(strip).getByText(/tidak terekam lengkap di HP ini/)).toBeInTheDocument();
    expect(within(strip).queryByRole('table')).not.toBeInTheDocument();
  });

  it('keeps a very long player name inside its service court, whole in the tooltip', async () => {
    const long = 'Muhammad Ridho Kurniawan Prasetyo Wibisono';
    const doubles = {
      ...liveMatch,
      context: { ...liveMatch.context, players: { home: [long, 'Anya'], away: ['Bob', 'Bima'] } },
      sets: [{ ...liveMatch.sets[0]!, homeScore: 2, awayScore: 0, serviceState: { side: 'HOME' as const, playerIndex: 0, homeRight: 0 as const, awayRight: 0 as const } }],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(doubles);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const card = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    const name = within(card).getByTitle(long);
    expect(name).toHaveTextContent(long);
    // The box clips what does not fit, and the name wraps (at most three lines) instead of widening it.
    expect(name.className).toMatch(/line-clamp-3/);
    expect(name.closest('[data-court]')!.className).toMatch(/overflow-hidden/);
  });

  it('writes "game over" in the order the teams stand on screen, also after swapping sides', async () => {
    window.localStorage.removeItem('scorer-sides.v1.match-1');
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: 23, awayScore: 25 }] });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByRole('button', { name: 'Konfirmasi hasil gim' })).toHaveTextContent('Gim selesai · 23–25');
    fireEvent.click(screen.getByRole('button', { name: 'Tukar sisi lapangan' }));
    // Bravo (25) is now on the left: the button reads left to right, like the court.
    expect(screen.getByRole('button', { name: 'Konfirmasi hasil gim' })).toHaveTextContent('Gim selesai · 25–23');
    fireEvent.click(screen.getByRole('button', { name: 'Tukar sisi lapangan' }));
  });

  it('runs a match clock from the start of the match, like the BWF scoreboard', async () => {
    const startedAt = new Date(Date.now() - (12 * 60 + 5) * 1000).toISOString();
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, startedAt });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const clock = await screen.findByRole('timer');
    expect(clock).toHaveAccessibleName(/^Durasi pertandingan 12:0[5-6]$/);
  });

  it('swaps the teams left and right when they change ends, and remembers it for this match', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const order = () => screen.getAllByRole('button', { name: /^Poin untuk / }).map((card) => card.getAttribute('aria-label'));
    const first = renderAsScorer(<ScorerMatchView matchId="match-1" />);
    await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    expect(order()).toEqual(['Poin untuk Alpha', 'Poin untuk Bravo']);
    fireEvent.click(screen.getByRole('button', { name: 'Tukar sisi lapangan' }));
    expect(order()).toEqual(['Poin untuk Bravo', 'Poin untuk Alpha']);
    expect(screen.getByRole('button', { name: 'Tukar sisi lapangan' })).toHaveAttribute('aria-pressed', 'true');
    first.unmount();

    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    await waitFor(() => expect(order()).toEqual(['Poin untuk Bravo', 'Poin untuk Alpha']));
    fireEvent.click(screen.getByRole('button', { name: 'Tukar sisi lapangan' }));
    expect(order()).toEqual(['Poin untuk Alpha', 'Poin untuk Bravo']);
  });

  it('turns the screen round by itself at a new game, and the winner of the last game serves (singles)', async () => {
    const singles = {
      ...liveMatch,
      homeSetsWon: 1,
      context: { ...liveMatch.context, players: { home: ['Alice'], away: ['Bob'] } },
      sets: [
        { setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED' as const, winner: 'HOME' as const },
        { setNumber: 2, homeScore: 0, awayScore: 0, status: 'IN_PROGRESS' as const, winner: null },
      ],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(singles);
    const service = vi.spyOn(scorerApi, 'setService').mockImplementation(async (_api, _id, _set, state) => ({ ...singles, sets: [singles.sets[0]!, { ...singles.sets[1]!, serviceState: state }] }) as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    // Players changed ends after game 1: Bravo is now on the left, with no tap of the referee.
    const order = () => screen.getAllByRole('button', { name: /^Poin untuk / }).map((card) => card.getAttribute('aria-label'));
    expect(order()).toEqual(['Poin untuk Bravo', 'Poin untuk Alpha']);
    expect(screen.getByRole('button', { name: 'Tukar sisi lapangan' })).toHaveAttribute('aria-pressed', 'false');
    // Alpha won game 1, so Alice serves: nothing to choose.
    expect(screen.queryByText('Ketuk pemain yang servis')).not.toBeInTheDocument();
    await waitFor(() => expect(service).toHaveBeenCalledWith(expect.anything(), 'match-1', 2, { side: 'HOME', playerIndex: 0, homeRight: 0, awayRight: 0 }, { home: 0, away: 0 }));
  });

  it('in doubles, only the pair that won the last game can be picked to serve first', async () => {
    const doubles = {
      ...liveMatch,
      awaySetsWon: 1,
      context: { ...liveMatch.context, players: { home: ['Alice', 'Anya'], away: ['Bob', 'Bima'] } },
      sets: [
        { setNumber: 1, homeScore: 18, awayScore: 21, status: 'COMPLETED' as const, winner: 'AWAY' as const },
        { setNumber: 2, homeScore: 0, awayScore: 0, status: 'IN_PROGRESS' as const, winner: null },
      ],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(doubles);
    const service = vi.spyOn(scorerApi, 'setService');
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByText('Bravo menang gim 1, servis duluan: ketuk pemain yang servis')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Servis Alice' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Servis Bima' })).toBeEnabled();
    expect(service).not.toHaveBeenCalled();
  });

  it('marks the interval when the leader reaches 8 in a game to 15, and changes ends there in the deciding game', async () => {
    const rules = { ...liveMatch.scoringRules, pointsToWin: 15, maxPoints: 21 };
    const deciding = {
      ...liveMatch,
      scoringRules: rules,
      homeSetsWon: 1,
      awaySetsWon: 1,
      sets: [
        { setNumber: 1, homeScore: 15, awayScore: 10, status: 'COMPLETED' as const, winner: 'HOME' as const },
        { setNumber: 2, homeScore: 9, awayScore: 15, status: 'COMPLETED' as const, winner: 'AWAY' as const },
        { setNumber: 3, homeScore: 7, awayScore: 5, status: 'IN_PROGRESS' as const, winner: null },
      ],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(deciding);
    vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...deciding, sets: [deciding.sets[0]!, deciding.sets[1]!, { ...deciding.sets[2]!, homeScore: score.home, awayScore: score.away }] }) as never);
    const tap = tapClock();
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const order = () => screen.getAllByRole('button', { name: /^Poin untuk / }).map((card) => card.getAttribute('aria-label'));
    await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    // Two changes of ends so far (after games 1 and 2): back as in game 1.
    expect(order()).toEqual(['Poin untuk Alpha', 'Poin untuk Bravo']);
    expect(screen.queryByText(/^Interval/)).not.toBeInTheDocument();

    tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    // A pop-up over the court, until the referee closes it; taking the point off does too.
    let popup = await screen.findByRole('dialog', { name: 'Interval' });
    expect(within(popup).getByText('5 – 8')).toBeInTheDocument();
    expect(within(popup).getByText('Pindah tempat')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Poin untuk / })).not.toBeInTheDocument();
    fireEvent.keyDown(popup, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Interval' })).toBeInTheDocument();
    const undo = within(popup).getByRole('button', { name: 'Urungkan poin terakhir' });
    // The bounce of the scoring tap does nothing.
    expect(undo).toBeDisabled();
    await waitFor(() => expect(undo).toBeEnabled(), { timeout: 2000 });
    fireEvent.click(undo);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(order()).toEqual(['Poin untuk Alpha', 'Poin untuk Bravo']);

    tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    popup = await screen.findByRole('dialog', { name: 'Interval' });
    const resume = within(popup).getByRole('button', { name: 'Lanjutkan main' });
    await waitFor(() => expect(resume).toBeEnabled(), { timeout: 2000 });
    fireEvent.click(resume);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Interval · 8–5')).toBeInTheDocument();
    expect(screen.getByText('Pindah tempat. Sisi di layar sudah ditukar otomatis.')).toBeInTheDocument();
    expect(order()).toEqual(['Poin untuk Bravo', 'Poin untuk Alpha']);

    // Play goes on: the interval is over, the ends stay changed.
    tap(screen.getByRole('button', { name: 'Poin untuk Bravo' }));
    expect(screen.queryByText(/^Interval/)).not.toBeInTheDocument();
    expect(order()).toEqual(['Poin untuk Bravo', 'Poin untuk Alpha']);
  });

  it('calls the tournament referee with a reason from a small button off the cards, and can take it back', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const call = vi.spyOn(scorerApi, 'callReferee').mockResolvedValue({ reason: 'SHUTTLES', calledAt: new Date().toISOString() });
    const cancel = vi.spyOn(scorerApi, 'cancelRefereeCall').mockResolvedValue(null);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    await screen.findByRole('button', { name: 'Poin untuk Alpha' });

    fireEvent.click(screen.getByRole('button', { name: 'Referee dan kartu' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Kok habis' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith(expect.anything(), 'match-1', 'SHUTTLES'));
    const lit = await screen.findByRole('button', { name: 'Referee dipanggil: Kok habis' });

    fireEvent.click(lit);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Batalkan panggilan' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(expect.anything(), 'match-1'));
    expect(await screen.findByRole('button', { name: 'Referee dan kartu' })).toBeInTheDocument();
  });

  /** A server that keeps the score and the incidents it is sent. */
  function incidentServer(start: typeof liveMatch = liveMatch) {
    let state = start;
    vi.spyOn(scorerApi, 'get').mockImplementation(async () => state);
    const score = vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, next) => {
      state = { ...state, revision: state.revision + 1, sets: [{ ...state.sets[0]!, homeScore: next.home, awayScore: next.away }] };
      return state as never;
    });
    const record = vi.spyOn(scorerApi, 'recordIncident').mockImplementation(async (_api, _id, incident) => {
      state = { ...state, revision: state.revision + 1, incidents: [...(state.incidents ?? []), incident] };
      return state;
    });
    const remove = vi.spyOn(scorerApi, 'removeIncident').mockImplementation(async (_api, _id, incidentId) => {
      state = { ...state, revision: state.revision + 1, incidents: (state.incidents ?? []).filter((incident) => incident.id !== incidentId) };
      return state as never;
    });
    return { score, record, remove };
  }
  const openReferee = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Referee dan kartu' }));
    return within(await screen.findByRole('dialog'));
  };

  it('notes a yellow card without touching the score, and can take it back', async () => {
    const { score, record, remove } = incidentServer();
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    let dialog = await openReferee();
    fireEvent.click(dialog.getByRole('button', { name: 'Kartu kuning' }));
    // Nothing is noted before the player is picked.
    expect(dialog.getByRole('button', { name: 'Catat kartu kuning' })).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: 'Bravo' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Catat kartu kuning' }));
    await waitFor(() => expect(record).toHaveBeenCalledWith(expect.anything(), 'match-1', expect.objectContaining({ kind: 'WARNING', side: 'AWAY', playerName: 'Bravo', setNumber: 1, homeScore: 4, awayScore: 3 })));
    expect(score).not.toHaveBeenCalled();
    dialog = await openReferee();
    expect(dialog.getByText('Gim 1 · 4–3', { exact: false })).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Hapus Kartu kuning Bravo' }));
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(dialog.queryByRole('list')).not.toBeInTheDocument());
  });

  it('gives the other side a point with a red card', async () => {
    const { score, record } = incidentServer();
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const dialog = await openReferee();
    fireEvent.click(dialog.getByRole('button', { name: 'Kartu merah' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Bravo' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Catat kartu merah' }));
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('5');
    await waitFor(() => expect(record).toHaveBeenCalledWith(expect.anything(), 'match-1', expect.objectContaining({ kind: 'FAULT', side: 'AWAY', homeScore: 4, awayScore: 3 })));
    expect(score).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, expect.objectContaining({ home: 5, away: 3 }), { home: 4, away: 3 });
  });

  it('ends the match with a black card', async () => {
    incidentServer();
    const disqualify = vi.spyOn(scorerApi, 'disqualify').mockResolvedValue({ ...liveMatch, revision: 9, status: 'COMPLETED', resultType: 'DISQUALIFICATION', winnerTeamId: 'team-a', retiredTeamId: 'team-b' });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const dialog = await openReferee();
    fireEvent.click(dialog.getByRole('button', { name: 'Kartu hitam' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Bravo' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Diskualifikasi' }));
    await waitFor(() => expect(disqualify).toHaveBeenCalledWith(expect.anything(), 'match-1', expect.objectContaining({ side: 'AWAY', playerName: 'Bravo' })));
    expect(await screen.findByText(/Pemenang: Alpha · Diskualifikasi/)).toBeInTheDocument();
  });

  it('stops play, taking no points until it goes on', async () => {
    const { record } = incidentServer();
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const dialog = await openReferee();
    fireEvent.click(dialog.getByRole('button', { name: 'Hentikan laga sementara' }));
    expect(await screen.findByText('Laga dihentikan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Lanjutkan' }));
    expect(screen.queryByText('Laga dihentikan')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled();
    await waitFor(() => expect(record.mock.calls.map((call) => call[2].kind)).toEqual(['SUSPENSION', 'RESUME']));
  });

  it('keeps an incident noted offline and sends the same one when the server can be reached', async () => {
    const { record } = incidentServer();
    record.mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const dialog = await openReferee();
    fireEvent.click(dialog.getByRole('button', { name: 'Cedera' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Alpha' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Catat cedera' }));
    fireEvent.click(await screen.findByRole('button', { name: /1 perubahan menunggu/ }));
    await waitFor(() => expect(record).toHaveBeenCalledTimes(2));
    expect(record.mock.calls[1]![2].id).toBe(record.mock.calls[0]![2].id);
  });

  it('says "Pindah bola" when the receiving side wins the rally, until the next one', async () => {
    incidentServer();
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    const bravo = screen.getByRole('button', { name: 'Poin untuk Bravo' });
    const tap = tapClock();
    tap(alpha);
    // Who served before the first tap is not known here: nothing is claimed.
    expect(screen.queryByText('PINDAH BOLA')).not.toBeInTheDocument();
    tap(bravo);
    expect(screen.getByText('PINDAH BOLA')).toBeInTheDocument();
    tap(bravo);
    expect(screen.queryByText('PINDAH BOLA')).not.toBeInTheDocument();
    tap(alpha);
    expect(screen.getByText('PINDAH BOLA')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan poin terakhir' }));
    expect(screen.queryByText('PINDAH BOLA')).not.toBeInTheDocument();
  });

  it('shows the umpire the opening words right above "Mulai", by where the sides stand', async () => {
    onCourtOne();
    const context = { ...assignedMatch.context, players: { home: ['Alice'], away: ['Bob'] }, clubs: { home: ['PB Happy'], away: ['Reborn BC'] } };
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([{ ...assignedMatch, context }]));
    renderAsScorer(<CourtQueueView />);
    const script = await screen.findByRole('region', { name: 'Teks pembuka wasit' });
    // Alpha on the screen's left is on the umpire's left.
    expect(script).toHaveTextContent('Hadirin sekalian, di sebelah kanan saya, Bob dari Reborn BC; di sebelah kiri saya, Alice dari PB Happy.');
    expect(script.compareDocumentPosition(screen.getByRole('button', { name: 'Mulai' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The scoring screen opens with the same sides.
    fireEvent.click(within(script).getByRole('button', { name: 'Tukar sisi' }));
    expect(script).toHaveTextContent('di sebelah kanan saya, Alice dari PB Happy; di sebelah kiri saya, Bob dari Reborn BC');
    expect(window.localStorage.getItem('scorer-sides.v2.match-1')).toBe('1');
  });

  it('keeps the opening words above the start button of the match screen too', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(scheduledMatch);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByRole('region', { name: 'Teks pembuka wasit' })).toHaveTextContent('di sebelah kanan saya, Bravo; di sebelah kiri saya, Alpha.');
  });

  it('shows who serves to whom before the first rally, and no more after it', async () => {
    const opening = {
      ...liveMatch,
      context: { ...liveMatch.context, players: { home: ['Alice'], away: ['Bob'] }, clubs: { home: ['PB Happy'], away: ['Reborn BC'] } },
      sets: [{ ...liveMatch.sets[0]!, homeScore: 0, awayScore: 0, serviceState: { side: 'AWAY' as const, playerIndex: 0, homeRight: 0 as const, awayRight: 0 as const } }],
    };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(opening);
    vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...opening, sets: [{ ...opening.sets[0]!, homeScore: score.home, awayScore: score.away }] }) as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const script = await screen.findByRole('region', { name: 'Teks servis wasit' });
    expect(script.querySelector('p')!.textContent).toBe('Bob dari Reborn BC servis ke Alice dari PB Happy.\nKosong sama, main!');
    expect(script).not.toHaveTextContent('Hadirin');
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Bravo' }));
    expect(screen.queryByRole('region', { name: 'Teks servis wasit' })).not.toBeInTheDocument();
  });

  it('locks scoring on a phone that is not the one scoring the live match, until it takes over', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, scorerDeviceId: 'another-phone' });
    const claim = vi.spyOn(scorerApi, 'claim').mockResolvedValue({ ...liveMatch, scorerDeviceId: null });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByText('Dicatat dari HP lain')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ambil alih di HP ini' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(claim).toHaveBeenCalledWith(expect.anything(), 'match-1'));
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toBeInTheDocument();
  });

  it('starts a match with its current revision', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(scheduledMatch);
    const start = vi.spyOn(scorerApi, 'start').mockResolvedValue({ ...scheduledMatch, status: 'IN_PROGRESS', revision: 1 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mulai pertandingan' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.anything(), 'match-1', 0));
  });


  it('keeps unsent points through a reload, even while the server is unreachable', async () => {
    const get = vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    vi.spyOn(scorerApi, 'syncScore').mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    const tap = tapClock();
    const first = renderAsScorer(<ScorerMatchView matchId="match-1" />);
    tap(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    first.unmount();

    get.mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' }, { timeout: 8000 })).toHaveTextContent('6');
    expect(await screen.findByRole('button', { name: /perubahan menunggu/ })).toBeInTheDocument();
  }, 15_000);

  it('stops a closed screen\'s engine, so its late answer cannot empty the queue the next screen relies on', async () => {
    const get = vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    let rejectFirst!: (error: unknown) => void;
    const sync = vi.spyOn(scorerApi, 'syncScore').mockReturnValueOnce(new Promise((_resolve, reject) => { rejectFirst = reject; }));
    const tap = tapClock();
    const first = renderAsScorer(<ScorerMatchView matchId="match-1" />);
    tap(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    first.unmount();

    // The old send now comes back refused; the closed screen must not act on it.
    rejectFirst(new ApiClientError(409, { code: 'SCORE_CONFLICT', message: 'Skor berubah.' }, 'request-9'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    get.mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    sync.mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' }, { timeout: 5000 })).toHaveTextContent('6');
    expect(await screen.findByRole('button', { name: /perubahan menunggu/ }, { timeout: 5000 })).toBeInTheDocument();
  }, 15_000);

  it('shows each tap at once and sends the set score, merging taps made while a send is on its way', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    let resolveFirst!: (value: typeof liveMatch) => void;
    const sync = vi.spyOn(scorerApi, 'syncScore')
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValue({ ...liveMatch, revision: 4, sets: [{ ...liveMatch.sets[0]!, homeScore: 7, awayScore: 3 }] });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const tap = tapClock();
    const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    tap(alpha);
    tap(alpha);
    tap(alpha);
    expect(alpha).toHaveTextContent('7');
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, { home: 5, away: 3 }, { home: 4, away: 3 });
    resolveFirst({ ...liveMatch, revision: 3, sets: [{ ...liveMatch.sets[0]!, homeScore: 5, awayScore: 3 }] });
    // The two taps made meanwhile go up as one score, built on the one just confirmed.
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    expect(sync).toHaveBeenLastCalledWith(expect.anything(), 'match-1', 1, { home: 7, away: 3 }, { home: 5, away: 3 });
    expect(await screen.findByText('Tersinkron')).toBeInTheDocument();
  });

  it('takes back the last point, or one point from a side, without asking the server first', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const sync = vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: score.home, awayScore: score.away }] }) as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    const bravo = screen.getByRole('button', { name: 'Poin untuk Bravo' });
    expect(screen.getByRole('button', { name: 'Batalkan poin terakhir' })).toBeDisabled();
    fireEvent.click(bravo);
    expect(bravo).toHaveTextContent('4');
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan poin terakhir' }));
    expect(bravo).toHaveTextContent('3');
    fireEvent.click(screen.getByRole('button', { name: 'Opsi pertandingan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kurangi satu poin Alpha' }));
    expect(alpha).toHaveTextContent('3');
    await waitFor(() => expect(sync).toHaveBeenLastCalledWith(expect.anything(), 'match-1', 1, { home: 3, away: 3 }, expect.anything()));
  });


  it('finishes the deciding game on the phone and holds the next match until the result is synced', async () => {
    const decidingGame = { ...liveMatch, homeSetsWon: 1, sets: [{ setNumber: 1, homeScore: 21, awayScore: 10, status: 'COMPLETED' as const, winner: 'HOME' as const }, { setNumber: 2, homeScore: 21, awayScore: 19, status: 'IN_PROGRESS' as const, winner: null }] };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(decidingGame);
    let resolveComplete!: (value: typeof liveMatch) => void;
    const completeSet = vi.spyOn(scorerApi, 'completeSetReplayable').mockReturnValue(new Promise((resolve) => { resolveComplete = resolve; }));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    // One tap on the green bar finishes the game; there is no dialog in between.
    fireEvent.click(await screen.findByRole('button', { name: 'Konfirmasi hasil gim' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(completeSet).toHaveBeenCalledWith(expect.anything(), 'match-1', 2));
    expect(await screen.findByRole('button', { name: /Hasil akhir menunggu sinkron/ })).toBeDisabled();
    resolveComplete({ ...decidingGame, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, revision: 5, sets: [decidingGame.sets[0]!, { ...decidingGame.sets[1]!, status: 'COMPLETED', winner: 'HOME' }] });
    expect(await screen.findByRole('link', { name: /Pertandingan berikutnya/ })).toBeInTheDocument();
  });


  it('defers to an organiser correction made on the server and says so', async () => {
    const corrected = { ...liveMatch, revision: 8, sets: [{ ...liveMatch.sets[0]!, homeScore: 9 }] };
    vi.spyOn(scorerApi, 'get').mockResolvedValueOnce(liveMatch).mockResolvedValue(corrected);
    vi.spyOn(scorerApi, 'syncScore').mockRejectedValue(new ApiClientError(409, { code: 'SCORE_CONFLICT', message: 'Skor gim 1 di server sudah diubah (9-3), kemungkinan dikoreksi panitia.' }, 'request-2'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    expect(await screen.findByText(/dikoreksi panitia/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('9'));
  });


  it('keeps the server score on screen when the server refuses a step', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19 }] });
    vi.spyOn(scorerApi, 'completeSetReplayable').mockRejectedValue(new ApiClientError(409, { code: 'INVALID_MATCH_TRANSITION', message: 'Set is not complete' }, 'request-2'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Konfirmasi hasil gim' }));
    expect(await screen.findByText(/Set is not complete/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('21');
  });


  it('applies an exact score correction on the phone and syncs it', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const sync = vi.spyOn(scorerApi, 'syncScore').mockResolvedValue({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: 6, awayScore: 4 }] } as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Opsi pertandingan' }));
    fireEvent.change(await screen.findByLabelText('Koreksi skor kandang'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Koreksi skor tamu'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Terapkan koreksi' }));
    await waitFor(() => expect(sync).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, { home: 6, away: 4 }, { home: 4, away: 3 }));
  });

  it('keeps secondary controls closed and removes approximate undo', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled();
    expect(screen.queryByLabelText('Koreksi skor kandang')).not.toBeInTheDocument();
    expect(screen.queryByText('Riwayat gim')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit hasil pertandingan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Konfirmasi hasil gim' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Opsi pertandingan' }));
    expect(screen.getByLabelText('Koreksi skor kandang')).toBeInTheDocument();
    expect(screen.getByText('Riwayat gim')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Batalkan 1 poin/ })).not.toBeInTheDocument();
  });

  it.each([
    { home: 20, away: 20, ready: false },
    { home: 21, away: 20, ready: false },
    { home: 22, away: 20, ready: true },
    { home: 30, away: 29, ready: true },
  ])('offers confirmation at $home–$away only when the game is won', async ({ home, away, ready }) => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: home, awayScore: away }] });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const point = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    if (ready) {
      expect(point).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Konfirmasi hasil gim' })).toBeEnabled();
    } else {
      expect(point).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Konfirmasi hasil gim' })).not.toBeInTheDocument();
    }
  });

  it('uses deciding-game rules and restores scoring after an exact correction', async () => {
    const deciding = { ...liveMatch, homeSetsWon: 1, awaySetsWon: 1, scoringRules: { ...liveMatch.scoringRules, decidingSetRules: { pointsToWin: 11, winBy: 1, maxPoints: 11 } }, sets: [{ ...liveMatch.sets[0]!, setNumber: 3, homeScore: 11, awayScore: 10 }] };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(deciding);
    vi.spyOn(scorerApi, 'updateScore').mockResolvedValue({ ...deciding, revision: 3, sets: [{ ...deciding.sets[0]!, homeScore: 10 }] });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByRole('button', { name: 'Konfirmasi hasil gim' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Opsi pertandingan' }));
    fireEvent.change(screen.getByLabelText('Koreksi skor kandang'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Terapkan koreksi' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Konfirmasi hasil gim' })).not.toBeInTheDocument();
  });


  it('starts the next game on the phone at once and syncs it', async () => {
    const between = { ...liveMatch, homeSetsWon: 1, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19, status: 'COMPLETED' as const, winner: 'HOME' as const }] };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(between);
    const startSet = vi.spyOn(scorerApi, 'startSetNumbered').mockResolvedValue({ ...between, revision: 3, sets: [...between.sets, { setNumber: 2, homeScore: 0, awayScore: 0, status: 'IN_PROGRESS', winner: null }] });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    // One small card between games: the game just played, games won, and the button in it.
    const pause = await screen.findByRole('region', { name: 'Jeda antar gim' });
    expect(pause).toHaveTextContent('Gim 1 selesai · dimenangkan Alpha (21–19)');
    expect(within(pause).getByRole('status', { name: 'Gim dimenangkan: Alpha 1, Bravo 0' })).toBeInTheDocument();
    fireEvent.click(within(pause).getByRole('button', { name: 'Mulai gim berikutnya' }));
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled();
    await waitFor(() => expect(startSet).toHaveBeenCalledWith(expect.anything(), 'match-1', 2));
    expect(screen.queryByRole('button', { name: 'Submit hasil pertandingan' })).not.toBeInTheDocument();
  });

  it('confirms a walkover without synthesizing rally scores', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const walkover = vi.spyOn(scorerApi, 'walkover').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: 'team-b', walkoverAgainstTeamId: 'team-a', revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Opsi pertandingan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Catat walkover' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Alpha' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi hasil' }));
    await waitFor(() => expect(walkover).toHaveBeenCalledWith(expect.anything(), 'match-1', 'team-a', 2));
  });

  it('confirms a retirement against the selected team', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const retire = vi.spyOn(scorerApi, 'retire').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'RETIREMENT', winnerTeamId: 'team-a', retiredTeamId: 'team-b', revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Opsi pertandingan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Catat mundur' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bravo' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi hasil' }));
    await waitFor(() => expect(retire).toHaveBeenCalledWith(expect.anything(), 'match-1', 'team-b', 2));
  });

  it('shows unauthorized access and supports retry after a network failure', async () => {
    const get = vi.spyOn(scorerApi, 'get')
      .mockRejectedValueOnce(new ApiClientError(403, { code: 'FORBIDDEN', message: 'Not assigned' }, 'request-1'))
      // A dropped connection is retried quietly; only one that stays down is shown.
      .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'API unreachable'))
      .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'API unreachable'))
      .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'API unreachable'))
      .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'API unreachable'))
      .mockResolvedValueOnce(scheduledMatch);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByText('Not assigned')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(await screen.findByText(/API unreachable/, undefined, { timeout: 8000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(await screen.findByRole('button', { name: 'Mulai pertandingan' })).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(6);
  }, 15_000);

  describe('the scoring screen', () => {
    const finishedGame = (setNumber: number, winner: 'HOME' | 'AWAY') => ({
      setNumber, homeScore: winner === 'HOME' ? 21 : 15, awayScore: winner === 'HOME' ? 15 : 21, status: 'COMPLETED' as const, winner,
    });
    const running = (setNumber: number, homeScore: number, awayScore: number) => ({ setNumber, homeScore, awayScore, status: 'IN_PROGRESS' as const, winner: null });
    /** The server answers each score with the match as it is now: the running game at the sent score, other games as they were. */
    const sync = (base: typeof liveMatch = liveMatch) => vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...base, sets: base.sets.map((set) => (set.status === 'IN_PROGRESS' ? { ...set, homeScore: score.home, awayScore: score.away } : set)) }) as never);

    it('turns the card of the side that just won a point green, the same for both sides', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
      sync();
      const tap = tapClock();
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
      const bravo = screen.getByRole('button', { name: 'Poin untuk Bravo' });
      // No rally yet: neither card is lit.
      expect([alpha.dataset.scored, bravo.dataset.scored]).toEqual(['false', 'false']);
      tap(bravo);
      expect([alpha.dataset.scored, bravo.dataset.scored]).toEqual(['false', 'true']);
      tap(alpha);
      expect([alpha.dataset.scored, bravo.dataset.scored]).toEqual(['true', 'false']);
      // One colour for whoever scored, whichever side it is.
      expect(alpha.className).toContain('border-brand-300');
      expect(bravo.className).not.toContain('border-brand-300');
      expect(`${alpha.className} ${bravo.className}`).not.toMatch(/sky|orange/);
      // Undoing lights whoever won the rally before.
      fireEvent.click(screen.getByRole('button', { name: 'Batalkan poin terakhir' }));
      expect([alpha.dataset.scored, bravo.dataset.scored]).toEqual(['false', 'true']);
    });

    it('opened mid-game (scored elsewhere), still lights the last rally winner and keeps undo working after the server answers', async () => {
      // 13-15 with Alpha serving: Alpha won the last rally, but this phone tapped none of it.
      const midGame = {
        ...liveMatch,
        context: { ...liveMatch.context, players: { home: ['Alice', 'Anya'], away: ['Bob', 'Bima'] } },
        sets: [{ ...running(1, 13, 15), serviceState: { side: 'HOME' as const, playerIndex: 0, homeRight: 1 as const, awayRight: 0 as const } }],
      };
      vi.spyOn(scorerApi, 'get').mockResolvedValue(midGame);
      const syncScore = sync(midGame);
      const tap = tapClock();
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
      const bravo = screen.getByRole('button', { name: 'Poin untuk Bravo' });
      expect([alpha.dataset.scored, bravo.dataset.scored]).toEqual(['true', 'false']);
      expect(screen.getByRole('button', { name: 'Batalkan poin terakhir' })).toBeDisabled();

      tap(bravo);
      expect([alpha.dataset.scored, bravo.dataset.scored]).toEqual(['false', 'true']);
      await waitFor(() => expect(syncScore).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, expect.objectContaining({ home: 13, away: 16 }), { home: 13, away: 15 }));
      // The server's answer used to wipe the history here (it did not add up from 0-0).
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(screen.getByRole('button', { name: 'Poin untuk Bravo' })).toHaveTextContent('16');
      expect(screen.getByRole('button', { name: 'Poin untuk Bravo' }).dataset.scored).toBe('true');
      expect(screen.getByRole('button', { name: 'Batalkan poin terakhir' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Batalkan poin terakhir' }));
      expect(screen.getByRole('button', { name: 'Poin untuk Bravo' })).toHaveTextContent('15');
    });

    it('shows which service box the server uses from the server\'s own score', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [running(1, 4, 3)] });
      sync();
      const tap = tapClock();
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      tap(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
      expect(screen.getByRole('img', { name: 'Servis dari kotak kiri' })).toBeInTheDocument();
      tap(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
      expect(screen.getByRole('img', { name: 'Servis dari kotak kanan' })).toBeInTheDocument();
    });

    it('marks game point, match point and deuce without words to read', async () => {
      const gameOne = { ...liveMatch, sets: [running(1, 20, 10)] };
      vi.spyOn(scorerApi, 'get').mockResolvedValue(gameOne);
      const first = renderAsScorer(<ScorerMatchView matchId="match-1" />);
      expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('GP');
      expect(screen.getByRole('button', { name: 'Poin untuk Bravo' })).not.toHaveTextContent('GP');
      first.unmount();

      vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, homeSetsWon: 1, sets: [finishedGame(1, 'HOME'), running(2, 20, 18)] });
      const second = renderAsScorer(<ScorerMatchView matchId="match-1" />);
      expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('MP');
      second.unmount();

      vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [running(1, 20, 20)] });
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      expect(await screen.findByText('DEUCE')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).not.toHaveTextContent(/GP|MP/);
    });

    it('draws the games as dots with their scores, instead of words', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, homeSetsWon: 1, sets: [finishedGame(1, 'HOME'), running(2, 3, 4)] });
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const tracker = await screen.findByRole('img', { name: 'Gim 2 dari 3. Alpha menang 1, Bravo menang 0' });
      expect(tracker).toHaveTextContent('21–15');
      expect(tracker.querySelector('.bg-brand-700')).not.toBeNull();
    });

    it('takes a point off a side straight from the scoring screen', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [running(1, 0, 4)] });
      sync();
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      expect(await screen.findByRole('button', { name: 'Kurangi satu poin Alpha' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Kurangi satu poin Bravo' }));
      expect(screen.getByRole('button', { name: 'Poin untuk Bravo' })).toHaveTextContent('3');
    });

    it('keeps the next step above the shuttle counter, between games and once the match is over', async () => {
      vi.spyOn(scorerApi, 'shuttles').mockResolvedValue({ enabled: true, used: 1, freePerMatch: 2, verified: false });
      const before = (first: HTMLElement, second: HTMLElement) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

      const between = { ...liveMatch, homeSetsWon: 1, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19, status: 'COMPLETED' as const, winner: 'HOME' as const }] };
      vi.spyOn(scorerApi, 'get').mockResolvedValue(between);
      const first = renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const start = await screen.findByRole('button', { name: 'Mulai gim berikutnya' });
      const counter = await screen.findByRole('region', { name: 'Kok' });
      expect(before(start, counter)).toBe(true);
      first.unmount();

      vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, revision: 6 });
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const next = await screen.findByRole('link', { name: /Pertandingan berikutnya/ });
      expect(before(next, await screen.findByRole('region', { name: 'Kok' }))).toBe(true);
    });

    it('counts shuttles, flags the paid ones, and keeps a count made offline until it goes out', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
      vi.spyOn(scorerApi, 'shuttles').mockResolvedValue({ enabled: true, used: 2, freePerMatch: 2, verified: false });
      const send = vi.spyOn(scorerApi, 'setShuttles')
        .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Koneksi terputus.'))
        .mockResolvedValue({ enabled: true, used: 3, freePerMatch: 2, verified: false });
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const counter = await screen.findByRole('region', { name: 'Kok' });
      expect(counter).toHaveTextContent('Gratis 2 per partai');

      fireEvent.click(within(counter).getByRole('button', { name: 'Tambah kok' }));
      expect(counter).toHaveTextContent('Kok 3');
      expect(counter).toHaveTextContent('1 berbayar');
      await waitFor(() => expect(send).toHaveBeenCalledWith(expect.anything(), 'match-1', 3));
      expect(await within(counter).findByText('Belum terkirim')).toBeInTheDocument();
      // Kept on the phone, and sent again once the connection is back.
      expect(window.localStorage.getItem('scorer-shuttles.v1.match-1')).toBe('3');
      window.dispatchEvent(new Event('online'));
      await waitFor(() => expect(within(counter).queryByText('Belum terkirim')).not.toBeInTheDocument());
      expect(send).toHaveBeenCalledTimes(2);
      expect(window.localStorage.getItem('scorer-shuttles.v1.match-1')).toBeNull();
    });

    it('stops the referee changing a shuttle count the desk has validated', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
      vi.spyOn(scorerApi, 'shuttles').mockResolvedValue({ enabled: true, used: 4, freePerMatch: 2, verified: true });
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const counter = await screen.findByRole('region', { name: 'Kok' });
      expect(counter).toHaveTextContent('Sudah divalidasi meja');
      expect(within(counter).queryByRole('button', { name: 'Tambah kok' })).not.toBeInTheDocument();
    });

    it('ignores a second tap on the same card that comes right after the first', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
      const syncScore = sync();
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      const alpha = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
      const bravo = screen.getByRole('button', { name: 'Poin untuk Bravo' });
      fireEvent.click(alpha);
      fireEvent.click(alpha);
      expect(alpha).toHaveTextContent('5');
      expect(alpha).not.toHaveTextContent('6');
      // The other card is not held back by it.
      fireEvent.click(bravo);
      expect(bravo).toHaveTextContent('4');
      await waitFor(() => expect(syncScore).toHaveBeenCalled());
    });

    it('chooses the first server of a singles rubber with a single tap', async () => {
      const singles = { ...liveMatch, context: { ...liveMatch.context, players: { home: ['Alice'], away: ['Bob'] } }, sets: [running(1, 0, 0)] };
      vi.spyOn(scorerApi, 'get').mockResolvedValue(singles);
      const setService = vi.spyOn(scorerApi, 'setService').mockImplementation(async (_api, _id, _set, state) => ({ ...singles, sets: [{ ...singles.sets[0]!, serviceState: state }] }) as never);
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Servis Bob' }));
      await waitFor(() => expect(setService).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, { side: 'AWAY', playerIndex: 0, homeRight: 0, awayRight: 0 }, { home: 0, away: 0 }));
      expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled();
    });

    it('keeps the sync status quiet while all is well and spells it out only when it is not', async () => {
      vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
      renderAsScorer(<ScorerMatchView matchId="match-1" />);
      await screen.findByRole('button', { name: 'Poin untuk Alpha' });
      expect(screen.getByText('Tersinkron')).toHaveClass('sr-only');
      // The live connection is an icon, its words only for screen readers.
      expect(screen.getByText(/^Live (tersambung|terputus)$/)).toHaveClass('sr-only');
      expect(screen.queryByText(/dimenangkan/)).not.toBeInTheDocument();
    });
  });

  it('shows a server-derived final result without normal scoring controls', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, revision: 6, completedAt: '2026-10-01T09:40:00.000Z' });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByText('Hasil akhir')).toBeInTheDocument();
    expect(screen.getByText(/Pemenang: Alpha/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
  });
});

describe('match clock', () => {
  it('shows minutes and seconds, and hours once past one', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65_000)).toBe('1:05');
    expect(formatDuration((59 * 60 + 59) * 1000)).toBe('59:59');
    expect(formatDuration((62 * 60 + 10) * 1000)).toBe('1:02:10');
    expect(formatDuration(-5_000)).toBe('0:00');
  });
});
