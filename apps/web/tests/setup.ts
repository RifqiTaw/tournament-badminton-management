import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => cleanup());

vi.mock('socket.io-client', () => ({
  io: () => {
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    const socket = {
      auth: {},
      connected: false,
      on(event: string, handler: (...args: unknown[]) => void) {
        const listeners = handlers.get(event) ?? new Set();
        listeners.add(handler);
        handlers.set(event, listeners);
        return socket;
      },
      emit() { return socket; },
      connect() {
        socket.connected = true;
        for (const handler of handlers.get('connect') ?? []) handler();
        return socket;
      },
      disconnect() {
        const wasConnected = socket.connected;
        socket.connected = false;
        if (wasConnected) for (const handler of handlers.get('disconnect') ?? []) handler('client disconnect');
        return socket;
      },
    };
    return socket;
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));
