import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScorerMatch } from '@tournament/contracts';
import { RelaySegmentsEditor } from '@/components/admin/relay-segments-editor';
import { TieRubbersEditor } from '@/components/admin/tie-rubbers-editor';
import { RelayPanel } from '@/components/relay-panel';
import { RelayScoreboard } from '@/components/public/relay-scoreboard';
import { ScorerMatchView } from '@/components/scorer/scorer-match-view';
import { scorerApi } from '@/lib/api/scorer';
import { ApiClientError } from '@/lib/api/client';
import { liveScoreFields } from '@/lib/live-score';
import { scoreOf, showsScore } from '@/lib/team-tie';
import { renderAsScorer, scheduledMatch } from './scorer-support';

vi.mock('@/hooks/use-realtime-invalidation', () => ({ useRealtimeInvalidation: vi.fn() }));
const ready: ScorerMatch = { ...scheduledMatch, relay: {
  state: { configuration: { checkpoints: [2, 4] }, status: 'READY', segments: [], resultType: null, winner: null, forfeitingSide: null },
  homeScore: 0, awayScore: 0, activeSegment: 1, checkpoint: 2, canScore: false, canStartSegment: true, canCorrect: false,
  rosters: { home: [{ id: 'h1', name: 'Home One' }, { id: 'h2', name: 'Home Two' }, { id: 'h3', name: 'Home Three' }], away: [{ id: 'a1', name: 'Away One' }, { id: 'a2', name: 'Away Two' }] },
} };
const live: ScorerMatch = { ...ready, status: 'IN_PROGRESS', revision: 1, relay: { ...ready.relay!, homeScore: 1, canScore: true, canStartSegment: false, canCorrect: true, state: { ...ready.relay!.state, status: 'IN_PROGRESS', segments: [{ segmentNumber: 1, homeLineup: ['h1', 'h2'], awayLineup: ['a1', 'a2'], homeScore: 1, awayScore: 0, serviceState: { side: 'HOME', playerIndex: 0, homeRight: 0, awayRight: 0 } }] } } };
afterEach(() => vi.restoreAllMocks());
describe('relay UI', () => {
  it('gates points on roster lineups and submits the selected doubles', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    render(<RelayPanel match={ready} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
    for (const [label, value] of [['Alpha pemain 1', 'h1'], ['Alpha pemain 2', 'h2'], ['Bravo pemain 1', 'a1'], ['Bravo pemain 2', 'a2']]) fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Mulai segmen' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'START_SEGMENT', homeLineup: ['h1', 'h2'], awayLineup: ['a1', 'a2'] }, undefined));
  });
  it('asks for one player in a singles segment and offers only the right gender', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const singles: ScorerMatch = { ...ready, relay: { ...ready.relay!,
      state: { ...ready.relay!.state, configuration: { checkpoints: [2, 4], segments: [{ discipline: 'SINGLES', gender: 'FEMALE' }, { discipline: 'DOUBLES' }] } },
      rosters: {
        home: [{ id: 'h1', name: 'Home Man', gender: 'MALE' }, { id: 'h2', name: 'Home Woman', gender: 'FEMALE' }, { id: 'h3', name: 'Home Unknown' }],
        away: [{ id: 'a1', name: 'Away Woman', gender: 'FEMALE' }],
      },
    } };
    render(<RelayPanel match={singles} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.getByText(/Segmen 1 · Tunggal Putri · Target 2/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Alpha pemain 2')).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Home Man' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Home Unknown (jenis kelamin belum diisi)' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Alpha pemain 1'), { target: { value: 'h2' } });
    fireEvent.change(screen.getByLabelText('Bravo pemain 1'), { target: { value: 'a1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mulai segmen' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'START_SEGMENT', homeLineup: ['h2'], awayLineup: ['a1'] }, undefined));
  });
  it('puts three players a side in the last segment, each with their level to pick by', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const squad = (side: string) => ['B', 'C', 'D'].map((level) => ({ id: `${side}-${level}`, name: `${side} ${level} player`, gradeLabel: level }));
    const triples: ScorerMatch = { ...ready, relay: { ...ready.relay!,
      state: { ...ready.relay!.state, configuration: { checkpoints: [2, 4], segments: [{ discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }] }, status: 'IN_PROGRESS',
        segments: [{ segmentNumber: 1, homeLineup: ['h-B', 'h-C'], awayLineup: ['a-B', 'a-D'], homeScore: 2, awayScore: 1 }] },
      homeScore: 2, awayScore: 1, activeSegment: 2, checkpoint: 4, canScore: false, canStartSegment: true,
      rosters: { home: squad('h'), away: squad('a') },
    } };
    render(<RelayPanel match={triples} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.getByText(/Segmen 2 · Tiga lawan tiga · Target 4/)).toBeInTheDocument();
    // Three selects a side, and the level sits beside every name.
    for (const team of ['Alpha', 'Bravo']) for (const place of [1, 2, 3]) expect(screen.getByLabelText(`${team} pemain ${place}`)).toBeInTheDocument();
    expect(screen.queryByLabelText('Alpha pemain 4')).not.toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: 'h C player · C' })).toHaveLength(3);
    // Who played the segment before is written with their level.
    expect(screen.getByText('Alpha: h B player (B) / h C player (C)')).toBeInTheDocument();
    const homeIds = ['h-B', 'h-C', 'h-D'];
    const awayIds = ['a-B', 'a-C', 'a-D'];
    for (const [index, id] of homeIds.entries()) fireEvent.change(screen.getByLabelText(`Alpha pemain ${index + 1}`), { target: { value: id } });
    for (const [index, id] of awayIds.entries()) fireEvent.change(screen.getByLabelText(`Bravo pemain ${index + 1}`), { target: { value: id } });
    fireEvent.click(screen.getByRole('button', { name: 'Mulai segmen' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'START_SEGMENT', homeLineup: homeIds, awayLineup: awayIds }, undefined));
  });
  it('offers three a side for a relay segment, but never for a partai of a tie', () => {
    const { unmount } = render(<RelaySegmentsEditor checkpoints={[15, 30, 45, 60]} value={[]} onChange={vi.fn()} />);
    expect(screen.getAllByRole('option', { name: 'Tiga lawan tiga bebas' })).toHaveLength(4);
    expect(screen.queryByText(/minimal 3 pemain/)).not.toBeInTheDocument();
    unmount();
    const onChange = vi.fn();
    const second = render(<RelaySegmentsEditor checkpoints={[15, 30]} value={[{ discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }]} onChange={onChange} />);
    expect(screen.getByText(/minimal 3 pemain/)).toBeInTheDocument();
    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'TRIPLES:' } });
    expect(onChange).toHaveBeenCalledWith([{ discipline: 'TRIPLES' }, { discipline: 'TRIPLES' }]);
    second.unmount();
    render(<TieRubbersEditor value={[{ discipline: 'DOUBLES' }]} onChange={vi.fn()} />);
    expect(screen.queryByRole('option', { name: 'Tiga lawan tiga bebas' })).not.toBeInTheDocument();
  });
  it('shows cumulative points and gates the next checkpoint using server capabilities', () => {
    const next = { ...live, relay: { ...live.relay!, homeScore: 2, activeSegment: 2, checkpoint: 4, canScore: false, canStartSegment: true } };
    render(<RelayPanel match={next} home="Alpha" away="Bravo" onCommand={vi.fn()} />);
    expect(screen.getByTestId('relay-home-score')).toHaveTextContent('2');
    expect(screen.getByText(/Segmen 2 · Target 4/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
    expect(scoreOf(next)).toEqual({ home: 2, away: 0 }); expect(showsScore(next)).toBe(true);
  });
  it('prevents duplicate points while a request is pending', async () => {
    let resolve!: () => void;
    const send = vi.fn(() => new Promise<void>((done) => { resolve = done; }));
    render(<RelayPanel match={live} home="Alpha" away="Bravo" onCommand={send} />);
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Alpha' })); fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    expect(send).toHaveBeenCalledTimes(1); resolve();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Poin untuk Alpha' })).toBeEnabled());
  });
  it('takes back a point with one tap', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    render(<RelayPanel match={live} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.getByRole('button', { name: 'Kurangi satu poin Bravo' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Kurangi satu poin Alpha' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 0, awayScore: 0 }, 'Batalkan poin'));
  });
  it('holds the point that ends the match until it is confirmed, with no browser alert', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm');
    render(<RelayPanel match={{ ...live, relay: { ...live.relay!, homeScore: 3 } }} home="Alpha" away="Bravo" onCommand={send} />);
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    expect(screen.getByTestId('relay-home-score')).toHaveTextContent('4');
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Urungkan poin terakhir' }));
    expect(screen.getByTestId('relay-home-score')).toHaveTextContent('3');
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Konfirmasi hasil pertandingan' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'POINT', side: 'HOME' }), undefined));
    expect(confirm).not.toHaveBeenCalled();
  });
  it('asks who serves before the first point, server then receiver', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const fresh: ScorerMatch = { ...live, relay: { ...live.relay!, homeScore: 0, state: { ...live.relay!.state, segments: [{ ...live.relay!.state.segments[0]!, homeScore: 0, serviceState: null }] } } };
    render(<RelayPanel match={fresh} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.queryByRole('button', { name: 'Poin untuk Alpha' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Servis Away Two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Penerima Home One' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'SET_SERVICE', serviceState: { side: 'AWAY', playerIndex: 1, homeRight: 0, awayRight: 1 } }, undefined));
  });
  it('sends the new service with a point and shows who serves', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    render(<RelayPanel match={live} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.getByRole('img', { name: /Servis dari/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Bravo' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'POINT', side: 'AWAY', serviceState: { side: 'AWAY', playerIndex: 1, homeRight: 0, awayRight: 0 } }, undefined));
  });
  it('serves three a side in turn and marks the server red', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const squad = (side: string) => [1, 2, 3].map((n) => ({ id: `${side}${n}`, name: `${side.toUpperCase()} ${n}` }));
    const trio: ScorerMatch = { ...live, relay: { ...live.relay!, rosters: { home: squad('h'), away: squad('a') },
      state: { ...live.relay!.state, segments: [{ segmentNumber: 1, homeLineup: ['h1', 'h2', 'h3'], awayLineup: ['a1', 'a2', 'a3'], homeScore: 1, awayScore: 0,
        serviceState: { side: 'HOME', playerIndex: 2, homeRight: 0, awayRight: 0, turns: { home: 2, away: 1 } } }] } } };
    render(<RelayPanel match={trio} home="Alpha" away="Bravo" onCommand={send} />);
    expect(screen.getByRole('button', { name: 'Poin untuk Alpha' }).querySelector('[data-role="server"]')).toHaveTextContent('H 3');
    fireEvent.click(screen.getByRole('button', { name: 'Poin untuk Bravo' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'POINT', side: 'AWAY', serviceState: { side: 'AWAY', playerIndex: 2, homeRight: 0, awayRight: 0, turns: { home: 2, away: 2 } } }, undefined));
  });
  it('shows the public the running total, who is on court and what each segment added', () => {
    render(<RelayScoreboard match={{ ...live, relay: { ...live.relay!, homeScore: 1 } }} home="Alpha" away="Bravo" />);
    expect(screen.getByRole('status', { name: 'Skor estafet' })).toHaveTextContent('Alpha: 1');
    expect(screen.getByText('Target 2')).toBeInTheDocument();
    expect(screen.getAllByText('Home One')).toHaveLength(2);
    expect(screen.getByText('+1 / +0')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
  it('sends latest-segment correction with a required reason', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    render(<RelayPanel match={live} home="Alpha" away="Bravo" onCommand={send} />);
    fireEvent.click(screen.getByText('Koreksi segmen terakhir'));
    fireEvent.change(screen.getByLabelText('Skor kumulatif kandang'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Alasan koreksi'), { target: { value: 'Salah sentuh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan koreksi estafet' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 0, awayScore: 0 }, 'Salah sentuh'));
  });
  it('counts a relay in points on the public match list, never in games', () => {
    expect(liveScoreFields({ ...live, relay: { ...live.relay!, homeScore: 7, awayScore: 5 } })).toMatchObject({ score: '7–5 poin', sets: [] });
  });
  it('public view has named lineups and terminal winners without scoring controls', () => {
    const completed = { ...live, status: 'COMPLETED' as const, winnerTeamId: live.homeTeamId, relay: { ...live.relay!, activeSegment: null, canScore: false, canStartSegment: false, canCorrect: false, state: { ...live.relay!.state, status: 'COMPLETED' as const } } };
    render(<RelayPanel match={completed} home="Alpha" away="Bravo" />);
    expect(screen.getByText('Pemenang: Alpha')).toBeInTheDocument(); expect(screen.getByText('Alpha: Home One / Home Two')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
  it('scorer uses the relay endpoint and sends the owning revision', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(live); const send = vi.spyOn(scorerApi, 'relay').mockResolvedValue(live);
    renderAsScorer(<ScorerMatchView matchId={live.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.anything(), live.id, { expectedRevision: 1, command: { type: 'POINT', side: 'HOME', serviceState: { side: 'HOME', playerIndex: 0, homeRight: 1, awayRight: 0 } } }));
    expect(screen.queryByRole('button', { name: 'Mulai pertandingan' })).not.toBeInTheDocument();
  });
  it('refetches authoritative state on a stale revision', async () => {
    const get = vi.spyOn(scorerApi, 'get').mockResolvedValue(live);
    vi.spyOn(scorerApi, 'relay').mockRejectedValue(new ApiClientError(409, { code: 'STALE_REVISION', message: 'Conflict', details: {} }, 'request'));
    renderAsScorer(<ScorerMatchView matchId={live.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poin untuk Alpha' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Skor terbaru sudah dimuat/)).toBeInTheDocument();
  });
});
