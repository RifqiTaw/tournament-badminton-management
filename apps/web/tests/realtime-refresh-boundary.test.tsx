import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RealtimeRefreshBoundary } from '@/components/realtime/realtime-refresh-boundary';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const captured = vi.hoisted(() => ({ invalidate: () => undefined as void }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (_subscription: unknown, invalidate: () => void) => {
    captured.invalidate = invalidate;
  },
}));

const subscription = { scope: 'CATEGORY' as const, id: 'category-1' };

describe('realtime refresh boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    router.refresh.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('refreshes on every event by default, as INDIVIDUAL pages always have', () => {
    render(<RealtimeRefreshBoundary subscription={subscription}>x</RealtimeRefreshBoundary>);
    captured.invalidate();
    captured.invalidate();
    captured.invalidate();
    expect(router.refresh).toHaveBeenCalledTimes(3);
  });

  it('refreshes the first event at once, then folds a burst into one refresh when the gap ends', () => {
    render(<RealtimeRefreshBoundary subscription={subscription} throttleMs={4000}>x</RealtimeRefreshBoundary>);
    captured.invalidate();
    expect(router.refresh).toHaveBeenCalledTimes(1);

    // A scorer's burst of taps inside the gap: nothing yet, then a single catch-up refresh.
    vi.advanceTimersByTime(500);
    captured.invalidate();
    captured.invalidate();
    captured.invalidate();
    expect(router.refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3499);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(router.refresh).toHaveBeenCalledTimes(2);

    // Quiet for longer than the gap: the next event is immediate again.
    vi.advanceTimersByTime(10_000);
    captured.invalidate();
    expect(router.refresh).toHaveBeenCalledTimes(3);
  });

  it('drops a pending refresh when the page goes away', () => {
    const { unmount } = render(<RealtimeRefreshBoundary subscription={subscription} throttleMs={4000}>x</RealtimeRefreshBoundary>);
    captured.invalidate();
    captured.invalidate();
    unmount();
    vi.advanceTimersByTime(10_000);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
