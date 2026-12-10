import type { Rally, ScorerMatch, Scoresheet } from '@tournament/contracts';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScoresheetPrint } from '@/components/print/scoresheet-print';
import { ScorerMatchView } from '@/components/scorer/scorer-match-view';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';
import { captureRallies, scheduleRallyUpload, type RallySource } from '@/lib/scorer/rally-log';
import { afterRally, chooseService } from '@/lib/scorer/service';
import { COLUMNS, matchNumberText, scoresheetBlocks, scoresheetPages } from '@/lib/scoresheet';

import { liveMatch, renderAsScorer } from './scorer-support';

const KEY = 'scorer-rallies.v1.match-1';
const api = {} as never;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const game = (homeScore: number, awayScore: number, status: 'IN_PROGRESS' | 'COMPLETED' = 'IN_PROGRESS'): ScorerMatch => ({
  ...liveMatch, sets: [{ setNumber: 1, homeScore, awayScore, status, winner: status === 'COMPLETED' ? 'HOME' : null }],
});
const source = (view: ScorerMatch, taps: ('HOME' | 'AWAY')[], base = { home: 0, away: 0 }): RallySource => ({ view, taps: { 1: taps }, tapBase: { 1: base } });
const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as { games: Record<string, { rallies: Rally[]; ready: boolean; sent: boolean }> } | null;

describe('rally log on the court phone', () => {
  it('keeps the rallies of a game, waits for its end, and drops what does not add up', () => {
    expect(captureRallies(source(game(2, 1), ['HOME', 'AWAY', 'HOME']))).toBe(false);
    expect(stored()!.games['1']!.rallies.map((rally) => rally.side)).toEqual(['HOME', 'AWAY', 'HOME']);
    expect(captureRallies(source(game(2, 1, 'COMPLETED'), ['HOME', 'AWAY', 'HOME']))).toBe(true);
    // Scoring drops its history after the game; this keeps it.
    expect(captureRallies({ view: game(2, 1, 'COMPLETED'), taps: {} })).toBe(true);
    // Joined mid-game, or the score was set by hand.
    expect(captureRallies(source(game(3, 1), ['HOME'], { home: 2, away: 1 }))).toBe(false);
    expect(stored()).toBeNull();
    // The result was emptied: nothing of the old match stays.
    captureRallies(source(game(1, 0), ['HOME']));
    captureRallies({ view: { ...liveMatch, status: 'SCHEDULED', sets: [] }, taps: {} });
    expect(stored()).toBeNull();
  });

  it('sends a finished game once, after a pause, and tries again when offline', async () => {
    vi.useFakeTimers();
    const save = vi.spyOn(scorerApi, 'saveRallies').mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'x')).mockResolvedValue(undefined);
    captureRallies(source(game(1, 0, 'COMPLETED'), ['HOME']));
    scheduleRallyUpload(api);
    scheduleRallyUpload(api);
    await vi.advanceTimersByTimeAsync(4000);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored()!.games['1']!.sent).toBe(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(stored()!.games['1']!.sent).toBe(true);
    scheduleRallyUpload(api);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('gives up on a refusal', async () => {
    vi.useFakeTimers();
    const save = vi.spyOn(scorerApi, 'saveRallies').mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'x' }, 'r'));
    captureRallies(source(game(1, 0, 'COMPLETED'), ['HOME']));
    scheduleRallyUpload(api);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('never gets in the way of scoring, even when its storage and its requests all fail', async () => {
    const before = { ...liveMatch, sets: [{ setNumber: 1, homeScore: 0, awayScore: 0, status: 'IN_PROGRESS' as const, winner: null }] };
    window.localStorage.setItem('scorer-rallies.v1.old', 'not json');
    const setItem = Storage.prototype.setItem;
    const broken = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('scorer-rallies')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    vi.spyOn(scorerApi, 'saveRallies').mockRejectedValue(new Error('down'));
    vi.spyOn(scorerApi, 'get').mockResolvedValue(before);
    vi.spyOn(scorerApi, 'setService').mockResolvedValue(before);
    const sync = vi.spyOn(scorerApi, 'syncScore').mockImplementation(async (_api, _id, _set, score) => ({ ...before, sets: [{ ...before.sets[0]!, homeScore: score.home, awayScore: score.away }] }) as never);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    const alpha = await screen.findByRole('button', { name: /Poin untuk Alpha/ });
    fireEvent.click(alpha);
    await waitFor(() => expect(sync).toHaveBeenCalled());
    expect(await screen.findByText('Tersinkron')).toBeInTheDocument();
    expect(broken).toHaveBeenCalledWith(KEY, expect.anything());
  });
});

/** A doubles game played out with the real service rules. */
function doublesRallies(sides: ('HOME' | 'AWAY')[]): Rally[] {
  let state = chooseService('HOME', 1, 0, { home: 0, away: 0 });
  let home = 0;
  let away = 0;
  return sides.map((side) => {
    const rally = { side, service: state };
    if (side === 'HOME') home += 1;
    else away += 1;
    state = afterRally(state, side, { home, away }, { home: true, away: true });
    return rally;
  });
}

function sheetOf(rallies: Rally[], options: { doubles?: boolean; overrides?: Partial<Scoresheet['match']> } = {}): Scoresheet {
  const homeScore = rallies.filter((rally) => rally.side === 'HOME').length;
  const players = options.doubles ? { home: ['Andi', 'Intan'], away: ['Budi', 'Putu'] } : { home: ['Andi'], away: ['Budi'] };
  return {
    match: { ...liveMatch, assignedScorerId: null, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', matchNumber: 9, roundLabel: 'Perempat final', scheduledAt: '2026-12-11T01:00:00.000Z', startedAt: '2026-12-11T01:05:00.000Z', completedAt: '2026-12-11T01:23:00.000Z', sets: [{ setNumber: 1, homeScore, awayScore: rallies.length - homeScore, status: 'COMPLETED', winner: 'HOME' }], ...options.overrides },
    context: { ...liveMatch.context, players }, timezone: 'Asia/Makassar', shuttlesUsed: 3,
    games: rallies.length > 0 ? [{ setNumber: 1, rallies }] : [],
  };
}

describe('scoresheet', () => {
  it('puts each point in the row of the player who serves next', () => {
    const [block] = scoresheetBlocks(sheetOf(doublesRallies(['HOME', 'AWAY', 'AWAY', 'HOME']), { doubles: true }));
    expect(block!.service).toEqual([{ row: 1, text: 'S' }, { row: 2, text: 'R' }]);
    expect(block!.columns[0]).toEqual([{ row: 1, text: '0' }, { row: 2, text: '0' }]);
    // Intan serves on; Putu (left court, odd score) takes over and serves on; then Intan's
    // partner, who stands right at 2 after the pair swapped once, serves.
    const points = block!.columns.slice(1).map((column) => [column[0]!.row, column[0]!.text]);
    expect(points.slice(0, 3)).toEqual([[1, '1'], [3, '1'], [3, '2']]);
    expect(points[3]).toEqual([0, '2']);
    expect(block!.final).toEqual({ column: 5, home: 2, away: 2 });
  });

  it('runs on into the next block, and leaves unrecorded games to be filled in by hand', () => {
    const long = scoresheetBlocks(sheetOf(Array.from({ length: 41 }, (_, index): Rally => ({ side: index % 2 === 0 ? 'HOME' : 'AWAY', service: null }))));
    expect(long.map((block) => [block.columns.length, block.continued])).toEqual([[COLUMNS, false], [7, true]]);
    expect(long[0]!.final).toBeNull();
    expect(long[1]!.final).toEqual({ column: 7, home: 21, away: 20 });

    const old = scoresheetBlocks(sheetOf([], { overrides: { sets: [{ setNumber: 1, homeScore: 15, awayScore: 9, status: 'COMPLETED', winner: 'HOME' }] } }));
    expect(old).toEqual([expect.objectContaining({ byHand: true, columns: [] })]);
    expect(scoresheetPages(old)[0]).toHaveLength(6);

    // A pair whose server is unknown is not guessed.
    expect(scoresheetBlocks(sheetOf([{ side: 'HOME', service: null }], { doubles: true }))[0]!.byHand).toBe(true);
  });

  it('marks a card in the column where it was given', () => {
    const rallies: Rally[] = [{ side: 'HOME', service: null }, { side: 'AWAY', service: null }];
    const incident = { id: 'i', kind: 'WARNING' as const, side: 'AWAY' as const, playerName: 'Budi', setNumber: 1, homeScore: 1, awayScore: 0, occurredAt: '2026-12-11T01:10:00.000Z' };
    const [block] = scoresheetBlocks(sheetOf(rallies, { overrides: { incidents: [incident] } }));
    expect(block!.columns.map((column) => column.map((mark) => mark.text).join())).toEqual(['0,0', '1', 'W', '1']);
    expect(block!.columns[2]![0]!.row).toBe(2);
  });

  it('shortens the round like the paper sheets', () => {
    expect(matchNumberText('Perempat final', 9)).toBe('QF - #9');
    expect(matchNumberText('16 besar', 3)).toBe('R16 - #3');
    expect(matchNumberText('Grup 07 · Putaran 3', 12)).toBe('Grup 07 · Putaran 3 - #12');
  });

  it('shows the match, in the tournament time zone', async () => {
    vi.spyOn(adminApi.matches, 'scoresheet').mockResolvedValue(sheetOf([{ side: 'HOME', service: null }]));
    renderAsScorer(<ScoresheetPrint matchId="match-1" />);
    expect(await screen.findByText('Fri 11/12/2026')).toBeInTheDocument();
    expect(screen.getByText('QF - #9')).toBeInTheDocument();
    expect(screen.getByText('09:23')).toBeInTheDocument();
    expect(screen.getByText('18 (Mins)')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says which game must be filled in by hand', async () => {
    vi.spyOn(adminApi.matches, 'scoresheet').mockResolvedValue(sheetOf([], { overrides: { sets: [{ setNumber: 1, homeScore: 15, awayScore: 9, status: 'COMPLETED', winner: 'HOME' }] } }));
    renderAsScorer(<ScoresheetPrint matchId="match-1" />);
    expect(await screen.findByText(/Urutan poin gim 1 tidak terekam/)).toBeInTheDocument();
  });
});
