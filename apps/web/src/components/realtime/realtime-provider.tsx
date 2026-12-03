'use client';

import { realtimePulseSchema, type RealtimeChangeEvent, type RealtimeSubscription } from '@tournament/contracts';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import { getAdminLiveMode, getPublicLiveMode, getSocketOrigin, getSocketPath } from '@/lib/api/config';
import { RealtimeClient, type RealtimeConnectionStatus } from '@/lib/realtime/client';

interface RealtimeContextValue {
  status: RealtimeConnectionStatus;
  /**
   * `polling`: this visitor deliberately has no realtime connection (signed out, with
   * NEXT_PUBLIC_PUBLIC_LIVE=polling); live screens poll instead, and that is not a fault.
   */
  mode: 'socket' | 'polling';
  subscribe: (subscription: RealtimeSubscription, listener: (event: RealtimeChangeEvent) => void) => () => void;
  onReconnect: (listener: () => void) => () => void;
  /** People with the tournament's public pages open (null: not known). */
  onViewers: (tournamentId: string, listener: (count: number | null) => void) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { api, accessToken, status: sessionStatus } = useAuth();
  const pathname = usePathname() ?? '';
  const client = useMemo(() => new RealtimeClient(getSocketOrigin(), getSocketPath()), []);
  const [status, setStatus] = useState<RealtimeConnectionStatus>('disconnected');
  const mode = getPublicLiveMode() === 'polling' && sessionStatus === 'anonymous' ? 'polling' : 'socket';

  // Referees and court monitors always keep the connection: nothing may reach them late.
  const keepsConnection = pathname.startsWith('/scorer') || pathname.startsWith('/monitor');
  const asks = mode === 'socket' && sessionStatus === 'authenticated' && getAdminLiveMode() === 'polling' && !keepsConnection;

  useEffect(() => client.onStatus(setStatus), [client]);
  useEffect(() => {
    if (sessionStatus === 'loading') return;
    if (mode === 'polling') client.disconnect();
    else if (asks) client.releaseSocket();
    else client.connect(accessToken);
  }, [accessToken, asks, client, mode, sessionStatus]);
  // Its own effect: a renewed access token must not restart the asking and lose its place.
  useEffect(() => {
    if (!asks) return;
    client.startPulse(async (cursor) => {
      const query = cursor === null ? '' : `?after=${cursor.seq}&boot=${encodeURIComponent(cursor.boot)}`;
      return (await api.request(`/realtime/pulse${query}`, realtimePulseSchema, { auth: true })).data;
    });
    return () => client.stopPulse();
  }, [api, asks, client]);
  useEffect(() => () => client.disconnect(), [client]);

  const value = useMemo<RealtimeContextValue>(() => ({
    status,
    mode,
    subscribe: (subscription, listener) => client.subscribe(subscription, listener),
    onReconnect: (listener) => client.onReconnect(listener),
    onViewers: (tournamentId, listener) => client.onViewers(tournamentId, listener),
  }), [client, mode, status]);

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const context = useContext(RealtimeContext);
  if (context === null) throw new Error('useRealtime must be used inside RealtimeProvider');
  return context;
}

/** The realtime context when there is one (a view also rendered outside the live app, e.g. in print). */
export function useOptionalRealtime(): RealtimeContextValue | null {
  return useContext(RealtimeContext);
}
