import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CourtQueueView } from '@/components/scorer/court-queue-view';
import { ScorerMatchView } from '@/components/scorer/scorer-match-view';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';

import { assignedMatch, collection, liveMatch, onCourtOne, renderAsScorer, scheduledMatch, scorerCourts } from './scorer-support';

describe('scorer workflow', () => {
  afterEach(() => vi.restoreAllMocks());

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

  it('says a point was not saved, and why, when the server cannot be reached', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    vi.spyOn(scorerApi, 'point').mockRejectedValue(new ApiNetworkError('NETWORK', 'Koneksi terputus.'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    expect(await screen.findByText(/Belum tersimpan: server tidak bisa dihubungi/)).toBeInTheDocument();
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

  it('records a point and prevents duplicate submissions while pending', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    let resolvePoint!: (value: typeof liveMatch) => void;
    const point = vi.spyOn(scorerApi, 'point').mockReturnValue(new Promise((resolve) => { resolvePoint = resolve; }));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const button = await screen.findByRole('button', { name: 'Poin untuk Alpha' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(point).toHaveBeenCalledTimes(1);
    expect(point).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, 'HOME', 2);
    resolvePoint({ ...liveMatch, revision: 3, sets: [{ ...liveMatch.sets[0]!, homeScore: 5 }] });
    expect(await screen.findByText('Poin untuk Alpha dicatat.')).toBeInTheDocument();
  });

  it('completes a set and a match through confirmed server actions', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, homeSetsWon: 1, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19 }] });
    const completeSet = vi.spyOn(scorerApi, 'completeSet').mockResolvedValue({ ...liveMatch, revision: 3, homeSetsWon: 2, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19, status: 'COMPLETED', winner: 'HOME' }] });
    const complete = vi.spyOn(scorerApi, 'complete').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', revision: 4 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Konfirmasi hasil gim' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(completeSet).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Submit hasil pertandingan' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
  });

  it('recovers a stale revision by loading and displaying authoritative state', async () => {
    const latest = { ...liveMatch, revision: 8, sets: [{ ...liveMatch.sets[0]!, homeScore: 9 }] };
    vi.spyOn(scorerApi, 'get').mockResolvedValueOnce(liveMatch).mockResolvedValueOnce(latest);
    vi.spyOn(scorerApi, 'point').mockRejectedValue(new ApiClientError(409, { code: 'STALE_REVISION', message: 'Revision changed' }, 'request-2'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    expect(await screen.findByText(/diubah dari perangkat lain/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('9');
  });

  it('keeps the score visible when the server rejects an invalid transition', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19 }] });
    vi.spyOn(scorerApi, 'completeSet').mockRejectedValue(new ApiClientError(409, { code: 'INVALID_MATCH_TRANSITION', message: 'Set is not complete' }, 'request-2'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Konfirmasi hasil gim' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    expect(await screen.findByText('Set is not complete')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('21');
  });

  it('applies an exact score correction with the current revision', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const correction = vi.spyOn(scorerApi, 'updateScore').mockResolvedValue({ ...liveMatch, revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Opsi pertandingan' }));
    fireEvent.change(await screen.findByLabelText('Koreksi skor kandang'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Koreksi skor tamu'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Terapkan koreksi' }));
    await waitFor(() => expect(correction).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, 6, 4, 2));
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

  it('offers the next game instead of submitting before a match winner exists', async () => {
    const between = { ...liveMatch, homeSetsWon: 1, sets: [{ ...liveMatch.sets[0]!, homeScore: 21, awayScore: 19, status: 'COMPLETED' as const, winner: 'HOME' as const }] };
    vi.spyOn(scorerApi, 'get').mockResolvedValue(between);
    const startSet = vi.spyOn(scorerApi, 'startSet').mockResolvedValue({ ...between, revision: 3, sets: [...between.sets, { setNumber: 2, homeScore: 0, awayScore: 0, status: 'IN_PROGRESS', winner: null }] });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mulai gim berikutnya' }));
    await waitFor(() => expect(startSet).toHaveBeenCalledWith(expect.anything(), 'match-1', 2));
    expect(await screen.findByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled();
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
      .mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'API unreachable'))
      .mockResolvedValueOnce(scheduledMatch);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByText('Not assigned')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(await screen.findByText(/API unreachable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(await screen.findByRole('button', { name: 'Mulai pertandingan' })).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('shows a server-derived final result without normal scoring controls', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, revision: 6, completedAt: '2026-10-01T09:40:00.000Z' });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    expect(await screen.findByText('Hasil akhir')).toBeInTheDocument();
    expect(screen.getByText(/Pemenang: Alpha/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
  });
});
