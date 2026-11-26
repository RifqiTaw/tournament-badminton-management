import type { RealtimeChangeEvent, RealtimePulse } from '@tournament/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PULSE_INTERVAL_MS, RealtimeClient } from '@/lib/realtime/client';

const socket = { auth: {}, connected: false, on: () => socket, emit: () => socket, connect: () => socket, disconnect: () => socket };
const newClient = () => new RealtimeClient('http://api.test', '/socket.io', (() => socket) as never);

const matchChanged = (matchId: string, revision: number): RealtimeChangeEvent => ({
  version: 1, type: 'match.changed', tournamentId: 'tournament-1', categoryId: 'category-1', matchId, revision, occurredAt: '2026-11-26T10:00:00.000Z',
});
const pulse = (seq: number, events: RealtimeChangeEvent[] = [], reset = false): RealtimePulse => ({ boot: 'boot-1', seq, reset, events });

describe('RealtimeClient asking for changes instead of holding a connection', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports where things stand first, then hands new events to the same listeners as the socket would', async () => {
    const client = newClient();
    const forMatch = vi.fn();
    const forOther = vi.fn();
    client.subscribe({ scope: 'MATCH', id: 'match-1' }, forMatch);
    client.subscribe({ scope: 'MATCH', id: 'match-2' }, forOther);
    const fetchPulse = vi.fn()
      .mockResolvedValueOnce(pulse(4))
      .mockResolvedValueOnce(pulse(6, [matchChanged('match-1', 3), matchChanged('match-1', 4)]))
      .mockResolvedValue(pulse(6));
    client.startPulse(fetchPulse);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPulse).toHaveBeenNthCalledWith(1, null);
    expect(forMatch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(PULSE_INTERVAL_MS);
    expect(fetchPulse).toHaveBeenNthCalledWith(2, { boot: 'boot-1', seq: 4 });
    expect(forMatch).toHaveBeenCalledTimes(2);
    expect(forOther).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(PULSE_INTERVAL_MS);
    expect(fetchPulse).toHaveBeenNthCalledWith(3, { boot: 'boot-1', seq: 6 });
    client.stopPulse();
  });

  it('asks screens to reload when the server says events may have been missed, and says whether it is reachable', async () => {
    const client = newClient();
    const reload = vi.fn();
    const status = vi.fn();
    client.onReconnect(reload);
    client.onStatus(status);
    const fetchPulse = vi.fn()
      .mockResolvedValueOnce(pulse(1))
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(pulse(9, [], true))
      .mockResolvedValue(pulse(9));
    client.startPulse(fetchPulse);
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toHaveBeenLastCalledWith('connected');

    await vi.advanceTimersByTimeAsync(PULSE_INTERVAL_MS);
    expect(status).toHaveBeenLastCalledWith('disconnected');
    expect(reload).not.toHaveBeenCalled();

    // A failure waits longer before the next ask, then the screens reload once.
    await vi.advanceTimersByTimeAsync(PULSE_INTERVAL_MS * 4);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenLastCalledWith('connected');
    client.stopPulse();
  });

  it('stops asking when told to, and while the tab is hidden', async () => {
    const client = newClient();
    const fetchPulse = vi.fn().mockResolvedValue(pulse(1));
    client.startPulse(fetchPulse);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPulse).toHaveBeenCalledTimes(1);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await vi.advanceTimersByTimeAsync(PULSE_INTERVAL_MS * 3);
    expect(fetchPulse).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPulse).toHaveBeenCalledTimes(2);

    client.stopPulse();
    await vi.advanceTimersByTimeAsync(PULSE_INTERVAL_MS * 3);
    expect(fetchPulse).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
  });
});
