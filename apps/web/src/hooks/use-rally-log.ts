'use client';

import { useEffect } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import type { SyncRecord } from '@/hooks/use-scorer-sync';
import { captureRallies, scheduleRallyUpload } from '@/lib/scorer/rally-log';

/** Watches a match being scored and keeps its rallies for the scoresheet. Never throws. */
export function useRallyLog(record: SyncRecord | null): void {
  const { api } = useAuth();
  // Whatever an earlier match left unsent (offline, page closed).
  useEffect(() => scheduleRallyUpload(api, 10_000), [api]);
  useEffect(() => {
    if (record !== null && captureRallies(record)) scheduleRallyUpload(api);
  }, [api, record]);
}
