'use client';

import { useEffect } from 'react';

interface WakeLockSentinelLike {
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
}

/**
 * Keeps the screen on while `active`. A court phone whose screen sleeps mid-match
 * drops its connection and stops syncing; browsers release the lock whenever the tab
 * is hidden, so it is taken again each time the page is visible. Unsupported browsers
 * simply keep their own screen timeout.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined') return;
    const wakeLock = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (wakeLock === undefined) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || sentinel !== null) return;
      try {
        const next = await wakeLock.request('screen');
        if (cancelled) {
          void next.release();
          return;
        }
        sentinel = next;
        next.addEventListener('release', () => {
          sentinel = null;
        });
      } catch {
        // Denied (battery saver, permissions): the match still works, the screen may sleep.
      }
    };
    void acquire();
    const onVisible = () => void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      if (sentinel !== null) void sentinel.release();
    };
  }, [active]);
}
