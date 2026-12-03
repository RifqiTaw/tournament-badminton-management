import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdminViewerCount, ADMIN_VIEWERS_INTERVAL_MS, PublicViewerCount } from '@/components/viewer-count';
import { adminApi } from '@/lib/api/admin';

let pushViewers: ((count: number | null) => void) | undefined;
const onViewers = vi.fn((_tournamentId: string, listener: (count: number | null) => void) => {
  pushViewers = listener;
  listener(null);
  return () => { pushViewers = undefined; };
});

// Stable across renders, as the real providers' values are.
const realtime = { onViewers };
const auth = { api: {} };
vi.mock('@/components/realtime/realtime-provider', () => ({
  useOptionalRealtime: () => realtime,
}));
vi.mock('@/components/auth/auth-provider', () => ({
  useAuth: () => auth,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('viewer count', () => {
  it('shows the pushed public count for its tournament, and nothing while it is not known', () => {
    render(<PublicViewerCount tournamentId="tournament-1" />);
    expect(onViewers).toHaveBeenCalledWith('tournament-1', expect.any(Function));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    act(() => pushViewers?.(1234));
    expect(screen.getByRole('status', { name: '1.234 orang sedang membuka halaman turnamen ini' })).toHaveTextContent('1.234 menonton');
    act(() => pushViewers?.(null));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('asks again every few seconds for the admin, and keeps the last number when an ask fails', async () => {
    vi.useFakeTimers();
    const viewers = vi.spyOn(adminApi.tournaments, 'viewers').mockResolvedValueOnce(7).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(0);
    render(<AdminViewerCount tournamentId="tournament-1" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('status')).toHaveTextContent('7 menonton');
    await act(async () => { await vi.advanceTimersByTimeAsync(ADMIN_VIEWERS_INTERVAL_MS); });
    expect(screen.getByRole('status')).toHaveTextContent('7 menonton');
    await act(async () => { await vi.advanceTimersByTimeAsync(ADMIN_VIEWERS_INTERVAL_MS); });
    expect(screen.getByRole('status')).toHaveTextContent('0 menonton');
    expect(viewers).toHaveBeenCalledWith(expect.anything(), 'tournament-1');
  });
});
