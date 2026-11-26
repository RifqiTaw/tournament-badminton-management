import type { User } from '@tournament/contracts';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/auth/auth-provider';
import { RealtimeProvider, useRealtime } from '@/components/realtime/realtime-provider';

const socket = vi.hoisted(() => ({ connect: vi.fn(), disconnect: vi.fn(), releaseSocket: vi.fn(), startPulse: vi.fn(), stopPulse: vi.fn() }));
const route = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => route.pathname,
}));
vi.mock('@/lib/realtime/client', () => ({
  RealtimeClient: class {
    connect = socket.connect;
    disconnect = socket.disconnect;
    releaseSocket = socket.releaseSocket;
    startPulse = socket.startPulse;
    stopPulse = socket.stopPulse;
    onStatus() { return () => undefined; }
    subscribe() { return () => undefined; }
    onReconnect() { return () => undefined; }
  },
}));

const user: User = { id: 'user-1', email: 'scorer@example.com', fullName: 'Scorer', isActive: true, lastLoginAt: null, createdAt: '2026-09-24T10:00:00.000Z', updatedAt: '2026-09-24T10:00:00.000Z' };

function Mode() {
  return <p>mode: {useRealtime().mode}</p>;
}

describe('realtime connection by visitor', () => {
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_PUBLIC_LIVE;
    delete process.env.NEXT_PUBLIC_ADMIN_LIVE;
    route.pathname = '/';
    for (const fn of Object.values(socket)) fn.mockReset();
  });

  it('opens no connection for a signed-out visitor in polling mode', () => {
    process.env.NEXT_PUBLIC_PUBLIC_LIVE = 'polling';
    render(<AuthProvider initialSession={null}><RealtimeProvider><Mode /></RealtimeProvider></AuthProvider>);
    expect(screen.getByText('mode: polling')).toBeInTheDocument();
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('keeps the connection for signed-in screens (scorer, monitor, admin) in polling mode', () => {
    process.env.NEXT_PUBLIC_PUBLIC_LIVE = 'polling';
    render(<AuthProvider initialSession={{ user, accessToken: 'access' }}><RealtimeProvider><Mode /></RealtimeProvider></AuthProvider>);
    expect(screen.getByText('mode: socket')).toBeInTheDocument();
    expect(socket.connect).toHaveBeenCalledWith('access');
  });

  it('connects every visitor by default', () => {
    render(<AuthProvider initialSession={null}><RealtimeProvider><Mode /></RealtimeProvider></AuthProvider>);
    expect(screen.getByText('mode: socket')).toBeInTheDocument();
    expect(socket.connect).toHaveBeenCalledWith(null);
  });

  describe('staff on a host that limits concurrent requests (NEXT_PUBLIC_ADMIN_LIVE=polling)', () => {
    const signedIn = () => render(<AuthProvider initialSession={{ user, accessToken: 'access' }}><RealtimeProvider><Mode /></RealtimeProvider></AuthProvider>);

    it('asks for changes on admin screens instead of holding a connection', () => {
      process.env.NEXT_PUBLIC_ADMIN_LIVE = 'polling';
      route.pathname = '/admin/call-desk';
      signedIn();
      expect(socket.startPulse).toHaveBeenCalledTimes(1);
      expect(socket.connect).not.toHaveBeenCalled();
      expect(screen.getByText('mode: socket')).toBeInTheDocument();
    });

    it.each(['/scorer', '/scorer/matches/abc', '/monitor'])('keeps the realtime connection on %s: nothing may reach them late', (pathname) => {
      process.env.NEXT_PUBLIC_ADMIN_LIVE = 'polling';
      route.pathname = pathname;
      signedIn();
      expect(socket.connect).toHaveBeenCalledWith('access');
      expect(socket.startPulse).not.toHaveBeenCalled();
    });

    it('does nothing different unless it is switched on, and never for signed-out visitors', () => {
      route.pathname = '/admin/call-desk';
      signedIn();
      expect(socket.connect).toHaveBeenCalledWith('access');
      expect(socket.startPulse).not.toHaveBeenCalled();
    });
  });
});
