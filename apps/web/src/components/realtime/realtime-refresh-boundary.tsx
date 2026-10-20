'use client';

import type { RealtimeSubscription } from '@tournament/contracts';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, type ReactNode } from 'react';

import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';

export function RealtimeRefreshBoundary({
  children,
  subscription,
  revision,
  throttleMs = 0,
}: {
  children: ReactNode;
  subscription: RealtimeSubscription;
  revision?: number;
  /**
   * Minimum gap between refreshes. The first event refreshes at once; events inside the
   * gap collapse into one refresh when it ends, so the page is never more than this far
   * behind. A page that refetches several resources per refresh (a TEAM tie page) uses it
   * to stay inside the public API's per-minute budget; 0 refreshes on every event.
   */
  throttleMs?: number;
}) {
  const router = useRouter();
  const lastRefresh = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    if (throttleMs <= 0) {
      router.refresh();
      return;
    }
    const wait = lastRefresh.current + throttleMs - Date.now();
    if (wait <= 0) {
      lastRefresh.current = Date.now();
      router.refresh();
      return;
    }
    if (pending.current !== null) return;
    pending.current = setTimeout(() => {
      pending.current = null;
      lastRefresh.current = Date.now();
      router.refresh();
    }, wait);
  }, [router, throttleMs]);

  useEffect(() => () => {
    if (pending.current !== null) clearTimeout(pending.current);
  }, []);

  useRealtimeInvalidation(subscription, refresh, revision);
  return children;
}
