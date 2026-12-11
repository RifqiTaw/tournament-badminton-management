'use client';

import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';

import { useToast } from '@/components/ui/toast';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';

/** Waits before each retry of a load that failed for a passing reason. */
const RETRY_DELAYS_MS = [600, 1500, 3500];

/**
 * A failure worth retrying on its own: the connection dropped or timed out, the server
 * was busy (429) or briefly unavailable (5xx, e.g. while restarting). Anything else —
 * a 4xx the request itself caused — would fail again the same way.
 */
export function isTransientFailure(error: unknown): boolean {
  if (error instanceof ApiNetworkError) return true;
  return error instanceof ApiClientError && (error.status === 429 || error.status >= 500);
}

function retryAfterMs(error: unknown, fallback: number): number {
  const seconds = error instanceof ApiClientError ? Number(error.details?.retryAfter) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 10_000) : fallback;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loads one screen's data.
 *
 * - Passing failures are retried quietly before anything is shown, so a dropped
 *   connection or a busy server no longer flashes "Terjadi kesalahan" that a manual
 *   refresh would have cleared.
 * - Only the latest load may write: realtime events can start several reloads at once,
 *   and an older answer arriving last must not overwrite a newer one.
 * - Once data is on screen, a failed background reload keeps it there instead of
 *   replacing the page with an error; `error` still reports it for callers that care.
 */
export function useAdminResource<T>(loader: () => Promise<T>, dependencies: DependencyList) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  const hasData = useRef(false);

  const reload = useCallback(async () => {
    const ticket = ++latest.current;
    setLoading(true);
    setError(null);
    for (let attempt = 0; ; attempt += 1) {
      try {
        const value = await loader();
        if (ticket !== latest.current) return;
        hasData.current = true;
        setData(value);
        setError(null);
        break;
      } catch (cause) {
        if (ticket !== latest.current) return;
        const delay = RETRY_DELAYS_MS[attempt];
        if (delay !== undefined && isTransientFailure(cause)) {
          await sleep(retryAfterMs(cause, delay));
          if (ticket !== latest.current) return;
          continue;
        }
        setError(cause);
        break;
      }
    }
    if (ticket === latest.current) setLoading(false);
    // The caller's dependency list is the contract, exactly like useEffect's.
  }, dependencies);

  useEffect(() => {
    void reload();
    // A screen that is gone (or whose inputs changed) stops its pending retries.
    return () => {
      latest.current += 1;
    };
  }, [reload]);
  const setDataAndMark = useCallback((value: T | null | ((current: T | null) => T | null)) => {
    setData((current) => {
      const next = typeof value === 'function' ? (value as (current: T | null) => T | null)(current) : value;
      hasData.current = next !== null;
      return next;
    });
  }, []);
  // Data already on screen outlives a failed background reload.
  const visibleError = hasData.current && data !== null ? null : error;
  return { data, setData: setDataAndMark, error: visibleError, loading, reload, lastError: error };
}

/** How long a screen that could not load waits before asking an unreachable server again. */
const UNREACHABLE_RETRY_MS = 5_000;

/**
 * For screens nobody should have to nurse (a court phone): while the first load failed
 * only because the server could not be reached, keeps asking until it answers.
 */
export function useRetryWhileUnreachable({ data, error, loading, reload }: {
  data: unknown; error: unknown; loading: boolean; reload: () => Promise<void>;
}) {
  const waiting = data === null && !loading && isTransientFailure(error);
  useEffect(() => {
    if (!waiting) return;
    const retry = () => void reload();
    const timer = setTimeout(retry, UNREACHABLE_RETRY_MS);
    window.addEventListener('online', retry);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [reload, waiting]);
}

/**
 * Runs one admin action at a time. Success is a toast (or inline `success` without a
 * toast host); failures are both a toast and inline `error`, so the cause stays next
 * to the form that produced it.
 */
export function useAdminMutation() {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const run = useCallback(async <T,>(operation: () => Promise<T>, message: string): Promise<T | null> => {
    if (pending) return null;
    setPending(true);
    setError(null);
    setSuccess(null);
    try {
      const value = await operation();
      // Announced once: as a toast where a host exists, otherwise inline via `success`.
      if (message && toast) toast.notify('success', message);
      else setSuccess(message);
      return value;
    } catch (cause) {
      const { errorMessage } = await import('@/components/admin/feedback');
      const text = errorMessage(cause);
      setError(text);
      toast?.notify('error', text);
      return null;
    } finally {
      setPending(false);
    }
  }, [pending, toast]);

  return { pending, error, success, run, clear: () => { setError(null); setSuccess(null); } };
}
