'use client';

import { useCallback, useEffect, useState, type DependencyList } from 'react';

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

export function useAdminMutation() {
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
      setSuccess(message);
      return value;
    } catch (cause) {
      const { errorMessage } = await import('@/components/admin/feedback');
      setError(errorMessage(cause));
      return null;
    } finally {
      setPending(false);
    }
  }, [pending]);

  return { pending, error, success, run, clear: () => { setError(null); setSuccess(null); } };
}
