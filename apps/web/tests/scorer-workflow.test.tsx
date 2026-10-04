import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AssignedMatchesView } from '@/components/scorer/assigned-matches-view';
import { ScorerMatchView } from '@/components/scorer/scorer-match-view';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';

import { assignedMatch, collection, liveMatch, renderAsScorer, scheduledMatch } from './scorer-support';

describe('scorer workflow', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists assigned matches with context and an open-match action', async () => {
    vi.spyOn(scorerApi, 'assigned').mockResolvedValue(collection([assignedMatch]));
    renderAsScorer(<AssignedMatchesView />);
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Lapangan 1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka pertandingan' })).toHaveAttribute('href', '/scorer/matches/match-1');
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
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const completeSet = vi.spyOn(scorerApi, 'completeSet').mockResolvedValue({ ...liveMatch, revision: 3, sets: [{ ...liveMatch.sets[0]!, status: 'COMPLETED', winner: 'HOME' }] });
    const complete = vi.spyOn(scorerApi, 'complete').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', revision: 4 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan gim' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(completeSet).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Selesaikan pertandingan' }));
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
    expect(screen.getByText(/Revisi\s*8/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('9');
  });

  it('keeps the score visible when the server rejects an invalid transition', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    vi.spyOn(scorerApi, 'completeSet').mockRejectedValue(new ApiClientError(409, { code: 'INVALID_MATCH_TRANSITION', message: 'Set is not complete' }, 'request-2'));
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan gim' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    expect(await screen.findByText('Set is not complete')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toHaveTextContent('4');
  });

  it('applies an exact score correction with the current revision', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const correction = vi.spyOn(scorerApi, 'updateScore').mockResolvedValue({ ...liveMatch, revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.change(await screen.findByLabelText('Koreksi skor kandang'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Koreksi skor tamu'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Terapkan koreksi' }));
    await waitFor(() => expect(correction).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, 6, 4, 2));
  });

  it('labels and confirms the V1 approximate undo behavior', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const undo = vi.spyOn(scorerApi, 'undo').mockResolvedValue({ ...liveMatch, revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Batalkan 1 poin (perkiraan)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Riwayat poin tidak disimpan/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith(expect.anything(), 'match-1', 1, 2));
  });

  it('confirms a walkover without synthesizing rally scores', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const walkover = vi.spyOn(scorerApi, 'walkover').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: 'team-b', walkoverAgainstTeamId: 'team-a', revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Catat walkover' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Alpha' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi hasil' }));
    await waitFor(() => expect(walkover).toHaveBeenCalledWith(expect.anything(), 'match-1', 'team-a', 2));
  });

  it('confirms a retirement against the selected team', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(liveMatch);
    const retire = vi.spyOn(scorerApi, 'retire').mockResolvedValue({ ...liveMatch, status: 'COMPLETED', resultType: 'RETIREMENT', winnerTeamId: 'team-a', retiredTeamId: 'team-b', revision: 3 });
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Catat mundur' }));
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
