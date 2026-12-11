import type { User } from '@tournament/contracts';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '@/components/auth/auth-provider';
import { SessionExpiredBanner } from '@/components/scorer/session-expired-banner';
import { ProtectedRoute } from '@/components/auth/protected-route';
import { ApiClientError, ApiContractError, ApiNetworkError } from '@/lib/api/client';

const user: User = { id: 'user-1', email: 'owner@example.com', fullName: 'Owner', isActive: true, lastLoginAt: null, createdAt: '2026-09-24T10:00:00.000Z', updatedAt: '2026-09-24T10:00:00.000Z' };

const auth = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/lib/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/auth')>()),
  refresh: auth.refresh,
  getCurrentUser: vi.fn().mockResolvedValue({ user: { id: 'user-1' }, communities: [], assignments: [] }),
}));

function SessionStatus() {
  const { status } = useAuth();
  return <p>status: {status}</p>;
}

describe('session restore on page load', () => {
  it('sends one refresh even when StrictMode runs the restore effect twice, and stays signed in', async () => {
    // Refresh tokens are single-use: a second request with the same cookie would 401.
    let calls = 0;
    auth.refresh.mockImplementation(() => {
      calls += 1;
      return calls === 1
        ? new Promise((resolve) => setTimeout(() => resolve({ accessToken: 'access', expiresIn: 900, user }), 10))
        : Promise.reject(new Error('refresh token already used'));
    });
    render(<StrictMode><AuthProvider><SessionStatus /></AuthProvider></StrictMode>);
    await waitFor(() => expect(screen.getByText('status: authenticated')).toBeInTheDocument());
    expect(auth.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('court phone opened without a connection', () => {
  function Session() {
    const { status, user, accessToken } = useAuth();
    return <p>status: {status} · user: {user?.fullName ?? '-'} · token: {accessToken ?? '-'}</p>;
  }
  const remember = () => window.localStorage.setItem('courtcontrol.offlineUser.v1', JSON.stringify(user));

  afterEach(() => {
    window.localStorage.clear();
    window.history.pushState({}, '', '/');
    auth.refresh.mockReset();
  });

  it('opens the scorer screens on the last user, then restores the real session once online', async () => {
    remember();
    window.history.pushState({}, '', '/scorer/matches/match-1');
    auth.refresh.mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi.'));
    render(<AuthProvider><Session /></AuthProvider>);
    expect(await screen.findByText('status: authenticated · user: Owner · token: -')).toBeInTheDocument();

    auth.refresh.mockResolvedValueOnce({ accessToken: 'access', expiresIn: 900, user });
    window.dispatchEvent(new Event('online'));
    expect(await screen.findByText('status: authenticated · user: Owner · token: access')).toBeInTheDocument();
  });

  it('keeps every other page signed out while offline', async () => {
    remember();
    window.history.pushState({}, '', '/admin');
    auth.refresh.mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi.'));
    render(<AuthProvider><Session /></AuthProvider>);
    expect(await screen.findByText('status: anonymous · user: - · token: -')).toBeInTheDocument();
  });

  it('opens the scorer screens on the last user while the server is failing', async () => {
    remember();
    window.history.pushState({}, '', '/scorer/matches/match-1');
    auth.refresh.mockRejectedValueOnce(new ApiClientError(503, { code: 'INTERNAL_ERROR', message: 'Gangguan' }, 'request-1'));
    render(<AuthProvider><Session /></AuthProvider>);
    expect(await screen.findByText('status: authenticated · user: Owner · token: -')).toBeInTheDocument();
  });

  it('forgets the remembered user when the server says the session is over', async () => {
    remember();
    window.history.pushState({}, '', '/scorer');
    auth.refresh.mockRejectedValueOnce(new ApiClientError(401, { code: 'UNAUTHORIZED', message: 'Sesi berakhir' }, 'request-1'));
    render(<AuthProvider><Session /></AuthProvider>);
    expect(await screen.findByText('status: anonymous · user: - · token: -')).toBeInTheDocument();
    expect(window.localStorage.getItem('courtcontrol.offlineUser.v1')).toBeNull();
  });
});

describe('courtside screen opened while the server gives no answer', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.history.pushState({}, '', '/');
    auth.refresh.mockReset();
  });

  const open = async (path: string) => {
    vi.useFakeTimers();
    window.history.pushState({}, '', path);
    render(<AuthProvider><ProtectedRoute><p>papan skor</p></ProtectedRoute></AuthProvider>);
    await act(() => vi.advanceTimersByTimeAsync(0));
  };

  it.each([
    ['no connection', new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi.')],
    ["a venue WiFi's own page instead of the server", new ApiContractError('API returned non-JSON content (200)')],
    ['a server error', new ApiClientError(503, { code: 'INTERNAL_ERROR', message: 'Gangguan' }, 'request-1')],
  ])('keeps asking by itself and shows the board once there is an answer: %s', async (_case, failure) => {
    auth.refresh.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure).mockResolvedValueOnce({ accessToken: 'access', expiresIn: 900, user });
    await open('/monitor');
    expect(screen.getByText('Server belum bisa dihubungi. Mencoba lagi…')).toBeInTheDocument();
    expect(screen.queryByText('Perlu masuk dulu')).not.toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText('Server belum bisa dihubungi. Mencoba lagi…')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText('papan skor')).toBeInTheDocument();
    expect(auth.refresh).toHaveBeenCalledTimes(3);
  });

  it('asks to sign in, and stops asking the server, once it says the session is over', async () => {
    auth.refresh.mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi.'))
      .mockRejectedValue(new ApiClientError(401, { code: 'UNAUTHORIZED', message: 'Sesi berakhir' }, 'request-1'));
    await open('/monitor');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText('Perlu masuk dulu')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(auth.refresh).toHaveBeenCalledTimes(2);
  });
});

describe('renewing the session while the page stays open', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    auth.refresh.mockReset();
  });

  const session = (accessToken: string) => ({ accessToken, expiresIn: 900, user });
  function Token() {
    const { accessToken } = useAuth();
    return <p>token: {accessToken ?? '-'}</p>;
  }
  const open = async () => {
    vi.useFakeTimers();
    auth.refresh.mockResolvedValueOnce(session('first'));
    render(<AuthProvider><Token /><SessionExpiredBanner /></AuthProvider>);
    await act(() => vi.advanceTimersByTimeAsync(0));
  };

  it('tries again within seconds when a renewal gets no answer', async () => {
    await open();
    auth.refresh.mockRejectedValueOnce(new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi.')).mockResolvedValueOnce(session('second'));
    await act(() => vi.advanceTimersByTimeAsync(840_000));
    expect(screen.getByText('token: first')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText('token: second')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says so, and stops retrying, when the server has ended the session', async () => {
    await open();
    auth.refresh.mockRejectedValue(new ApiClientError(401, { code: 'UNAUTHORIZED', message: 'Sesi berakhir' }, 'request-1'));
    await act(() => vi.advanceTimersByTimeAsync(900_000));
    expect(screen.getByRole('alert')).toHaveTextContent('Sesi login di perangkat ini berakhir');
    expect(screen.getByRole('link', { name: 'Masuk lagi' })).toHaveAttribute('href', '/login?next=%2F');
    expect(auth.refresh).toHaveBeenCalledTimes(2);
  });
});
