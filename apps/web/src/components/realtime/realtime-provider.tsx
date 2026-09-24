'use client';

import type { RealtimeChangeEvent, RealtimeSubscription } from '@tournament/contracts';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import { getSocketOrigin, getSocketPath } from '@/lib/api/config';
import { RealtimeClient, type RealtimeConnectionStatus } from '@/lib/realtime/client';

interface RealtimeContextValue {
  status: RealtimeConnectionStatus;
  subscribe: (subscription: RealtimeSubscription, listener: (event: RealtimeChangeEvent) => void) => () => void;
  onReconnect: (listener: () => void) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { accessToken, status: sessionStatus } = useAuth();
  const client = useMemo(() => new RealtimeClient(getSocketOrigin(), getSocketPath()), []);
  const [status, setStatus] = useState<RealtimeConnectionStatus>('disconnected');

  useEffect(() => client.onStatus(setStatus), [client]);
  useEffect(() => {
    if (sessionStatus !== 'loading') client.connect(accessToken);
  }, [accessToken, client, sessionStatus]);
  useEffect(() => () => client.disconnect(), [client]);

  const value = useMemo<RealtimeContextValue>(() => ({
    status,
    subscribe: (subscription, listener) => client.subscribe(subscription, listener),
    onReconnect: (listener) => client.onReconnect(listener),
  }), [client, status]);

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const context = useContext(RealtimeContext);
  if (context === null) throw new Error('useRealtime must be used inside RealtimeProvider');
  return context;
}
