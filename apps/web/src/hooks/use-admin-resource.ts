'use client';

import { useCallback, useEffect, useState, type DependencyList } from 'react';

import { useToast } from '@/components/ui/toast';

export function useAdminResource<T>(loader: () => Promise<T>, dependencies: DependencyList) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await loader());
    } catch (cause) {
      setError(cause);
    } finally {
      setLoading(false);
    }
  }, dependencies);

  useEffect(() => { void reload(); }, [reload]);
  return { data, setData, error, loading, reload };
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
