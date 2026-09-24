'use client';

import type { RealtimeChangeEvent, RealtimeSubscription } from '@tournament/contracts';
import { useEffect, useRef } from 'react';

import { useRealtime } from '@/components/realtime/realtime-provider';

export function shouldInvalidateRealtime(event: RealtimeChangeEvent, currentRevision?: number): boolean {
  return event.type !== 'match.changed' || currentRevision === undefined || event.revision > currentRevision;
}

export function useRealtimeInvalidation(
  subscription: RealtimeSubscription | null,
  invalidate: () => void,
  currentRevision?: number,
): void {
  const realtime = useRealtime();
  const invalidateRef = useRef(invalidate);
  const revisionRef = useRef(currentRevision);
  invalidateRef.current = invalidate;
  revisionRef.current = currentRevision;

  useEffect(() => {
    if (subscription === null) return;
    return realtime.subscribe(subscription, (event) => {
      if (!shouldInvalidateRealtime(event, revisionRef.current)) return;
      invalidateRef.current();
    });
  }, [realtime, subscription?.id, subscription?.scope]);

  useEffect(() => realtime.onReconnect(() => invalidateRef.current()), [realtime]);
}
