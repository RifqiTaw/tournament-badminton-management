import { describe, expect, it, vi } from 'vitest';

import { RealtimeClient } from '@/lib/realtime/client';
import { shouldInvalidateRealtime } from '@/hooks/use-realtime-invalidation';

class FakeSocket {
  auth: Record<string, unknown> = {};
  connected = false;
  readonly emitted: Array<{ event: string; args: unknown[] }> = [];
  private readonly handlers = new Map<string, Set<(...args: unknown[]) => void>>();

  on(event: string, handler: (...args: unknown[]) => void) {
    const listeners = this.handlers.get(event) ?? new Set();
    listeners.add(handler);
    this.handlers.set(event, listeners);
    return this;
  }

  emit(event: string, ...args: unknown[]) {
    this.emitted.push({ event, args });
    return this;
  }

  connect() {
    this.connected = true;
    this.dispatch('connect');
    return this;
  }

  disconnect() {
    this.connected = false;
    this.dispatch('disconnect', 'client disconnect');
    return this;
  }

  dispatch(event: string, ...args: unknown[]) {
    for (const handler of this.handlers.get(event) ?? []) handler(...args);
  }
}

function setup() {
  const socket = new FakeSocket();
  const factory = vi.fn(() => socket);
  const client = new RealtimeClient('http://api.test', '/socket.io', factory as never);
  return { client, socket };
}

describe('RealtimeClient', () => {
  it('ignores stale or duplicate match revisions', () => {
    const event = {
      version: 1 as const, type: 'match.changed' as const, tournamentId: 'tournament-1', categoryId: 'category-1',
      matchId: 'match-1', revision: 3, occurredAt: '2026-09-24T10:00:00.000Z',
    };
    expect(shouldInvalidateRealtime(event, 3)).toBe(false);
    expect(shouldInvalidateRealtime(event, 4)).toBe(false);
    expect(shouldInvalidateRealtime(event, 2)).toBe(true);
  });

  it('keeps the latest viewer count per tournament, hands it to late listeners, and forgets it while disconnected', () => {
    const { client, socket } = setup();
    client.connect(null);
    const early = vi.fn();
    client.onViewers('tournament-1', early);
    expect(early).toHaveBeenLastCalledWith(null);
    socket.dispatch('viewers:count', { tournamentId: 'tournament-1', count: 12 });
    socket.dispatch('viewers:count', { tournamentId: 'tournament-2', count: 99 });
    socket.dispatch('viewers:count', { tournamentId: 'tournament-1', count: -1 });
    expect(early.mock.calls.map(([count]) => count)).toEqual([null, 12]);
    const late = vi.fn();
    const stop = client.onViewers('tournament-1', late);
    expect(late).toHaveBeenLastCalledWith(12);
    socket.disconnect();
    expect(late).toHaveBeenLastCalledWith(null);
    stop();
    socket.connect();
    socket.dispatch('viewers:count', { tournamentId: 'tournament-1', count: 3 });
    expect(late).toHaveBeenCalledTimes(2);
    expect(early).toHaveBeenLastCalledWith(3);
  });

  it('shares one room subscription and cleans it up after the final listener', () => {
    const { client, socket } = setup();
    client.connect('token');
    const first = client.subscribe({ scope: 'MATCH', id: 'match-1' }, vi.fn());
    const second = client.subscribe({ scope: 'MATCH', id: 'match-1' }, vi.fn());
    expect(socket.emitted.filter((item) => item.event === 'room:subscribe')).toHaveLength(1);
    first();
    expect(socket.emitted.filter((item) => item.event === 'room:unsubscribe')).toHaveLength(0);
    second();
    expect(socket.emitted.filter((item) => item.event === 'room:unsubscribe')).toHaveLength(1);
  });

  it('routes validated events only to matching rooms', () => {
    const { client, socket } = setup();
    const matchListener = vi.fn();
    const otherListener = vi.fn();
    client.subscribe({ scope: 'MATCH', id: 'match-1' }, matchListener);
    client.subscribe({ scope: 'MATCH', id: 'match-2' }, otherListener);
    client.connect(null);
    socket.dispatch('resource:changed', {
      version: 1, type: 'match.changed', tournamentId: 'tournament-1', categoryId: 'category-1',
      matchId: 'match-1', revision: 2, occurredAt: '2026-09-24T10:00:00.000Z',
    });
    socket.dispatch('resource:changed', { type: 'match.changed', revision: 'bad' });
    expect(matchListener).toHaveBeenCalledTimes(1);
    expect(otherListener).not.toHaveBeenCalled();
  });

  it('re-subscribes and notifies consumers after reconnect', () => {
    const { client, socket } = setup();
    const reconnect = vi.fn();
    client.subscribe({ scope: 'CATEGORY', id: 'category-1' }, vi.fn());
    client.onReconnect(reconnect);
    client.connect(null);
    socket.disconnect();
    socket.connect();
    expect(socket.emitted.filter((item) => item.event === 'room:subscribe')).toHaveLength(2);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('reconnects with changed authentication without dropping subscriptions', () => {
    const { client, socket } = setup();
    client.subscribe({ scope: 'TOURNAMENT', id: 'tournament-1' }, vi.fn());
    client.connect(null);
    client.connect('fresh-token');
    expect(socket.auth).toEqual({ accessToken: 'fresh-token' });
    expect(socket.emitted.filter((item) => item.event === 'room:subscribe')).toHaveLength(2);
  });
});
