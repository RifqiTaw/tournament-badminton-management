import type { CallDesk, MatchSummary, RealtimeChangeEvent } from '@tournament/contracts';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useCallDesk } from '@/hooks/use-call-desk';
import { adminApi } from '@/lib/api/admin';

const heard = vi.hoisted(() => ({ listener: null as null | ((event: unknown) => void) }));
const stable = vi.hoisted(() => ({
  auth: { api: {} },
  realtime: {
    subscribe: (_subscription: unknown, listener: (event: unknown) => void) => {
      heard.listener = listener;
      return () => undefined;
    },
    onReconnect: () => () => undefined,
  },
}));
vi.mock('@/components/auth/auth-provider', () => ({ useAuth: () => stable.auth }));
vi.mock('@/components/realtime/realtime-provider', () => ({ useRealtime: () => stable.realtime }));

const emit = (event: Partial<RealtimeChangeEvent> & Record<string, unknown>) => act(() => heard.listener!(event));

const match = (id: string, extra: object = {}) => ({
  id, revision: 1, courtId: null, calledAt: null, status: 'SCHEDULED', homeSetsWon: 0, awaySetsWon: 0,
  context: { court: null }, busy: null, ...extra,
});
const live = match('live', { revision: 5, courtId: 'court-1', status: 'IN_PROGRESS', sets: [{ setNumber: 1, homeScore: 3, awayScore: 2, status: 'IN_PROGRESS', winner: null }] });
const desk = () => ({
  courts: [
    { id: 'court-1', name: 'Lapangan 1', status: 'IN_USE', refereeCall: null, playing: live, waiting: null, queued: [] },
    { id: 'court-2', name: 'Lapangan 2', status: 'AVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [] },
  ],
  queue: [match('next')],
}) as unknown as CallDesk;

const scored = (revision: number, homeScore: number) => ({
  type: 'match.changed' as const, matchId: 'live', revision,
  score: { status: 'IN_PROGRESS' as const, courtId: 'court-1', homeSetsWon: 0, awaySetsWon: 0, winnerTeamId: null, updatedAt: '2026-12-11T00:00:00.000Z', sets: [{ setNumber: 1, homeScore, awayScore: 2, status: 'IN_PROGRESS' as const }] },
});

describe('match desk data', () => {
  beforeEach(() => { heard.listener = null; });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('shows a call on its court before the desk has been read again', async () => {
    const get = vi.spyOn(adminApi.callDesk, 'get').mockResolvedValueOnce(desk()).mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useCallDesk('tournament-1'));
    await waitFor(() => expect(result.current.data).not.toBeNull());

    act(() => {
      result.current.place('call', 'court-2', match('next', { revision: 2, courtId: 'court-2', calledAt: '2026-12-11T01:00:00.000Z' }) as unknown as MatchSummary);
      void result.current.refresh();
    });

    expect(get).toHaveBeenCalledTimes(2);
    expect(result.current.data!.courts[1]!.waiting).toMatchObject({ id: 'next', revision: 2, calledAt: '2026-12-11T01:00:00.000Z', context: { court: { name: 'Lapangan 2' } } });
    expect(result.current.data!.queue).toEqual([]);
  });

  it('lets the next read decide, once it has answered', async () => {
    vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue(desk());
    const { result } = renderHook(() => useCallDesk('tournament-1'));
    await waitFor(() => expect(result.current.data).not.toBeNull());

    // This server answers without the call (say it was cancelled from another desk).
    await act(async () => {
      result.current.place('call', 'court-2', match('next', { revision: 2 }) as unknown as MatchSummary);
      await result.current.refresh();
    });

    expect(result.current.data!.courts[1]!.waiting).toBeNull();
    expect(result.current.data!.queue).toHaveLength(1);
  });

  it('puts a point on the court card without reading the desk again', async () => {
    const get = vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue(desk());
    const { result } = renderHook(() => useCallDesk('tournament-1'));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    vi.useFakeTimers();

    emit(scored(6, 4));
    // An older event arriving late changes nothing.
    emit(scored(5, 1));
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    expect(result.current.data!.courts[0]!.playing!.sets![0]).toMatchObject({ homeScore: 4, awayScore: 2 });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads the desk again for a relay point, which the event does not carry', async () => {
    const get = vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue(desk());
    const { result } = renderHook(() => useCallDesk('tournament-1'));
    await waitFor(() => expect(result.current.data).not.toBeNull());

    const event = scored(6, 4);
    emit({ ...event, score: { ...event.score, sets: [], relay: true } });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(result.current.data!.courts[0]!.playing!.sets).toHaveLength(1);
  });

  it('reads once more after the read under way, keeping its answer, however often it is asked', async () => {
    let answer: (value: CallDesk) => void = () => undefined;
    const get = vi.spyOn(adminApi.callDesk, 'get').mockResolvedValueOnce(desk())
      .mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useCallDesk('tournament-1'));
    await waitFor(() => expect(result.current.data).not.toBeNull());

    act(() => { void result.current.refresh(); });
    act(() => { void result.current.refresh(); void result.current.refresh(); });
    expect(get).toHaveBeenCalledTimes(2);

    await act(async () => answer({ ...desk(), queue: [] }));
    expect(result.current.data!.queue).toEqual([]);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  });

  it('does not let a steady stream of changes postpone the read', async () => {
    const get = vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue(desk());
    const { result } = renderHook(() => useCallDesk('tournament-1'));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    vi.useFakeTimers();

    for (let i = 0; i < 4; i += 1) {
      emit({ type: 'tournament.changed' });
      await act(() => vi.advanceTimersByTimeAsync(400));
    }

    expect(get.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
