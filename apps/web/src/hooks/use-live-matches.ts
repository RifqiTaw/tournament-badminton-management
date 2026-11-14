'use client';

import type { MatchDetail, RealtimeSubscription } from '@tournament/contracts';
import { useEffect, useRef, useState } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { publicApi } from '@/lib/api/public';

/** Why live scores may be behind, in the order a viewer can do something about it. */
export type LiveProblem = 'offline' | 'unreachable' | 'server' | 'rate-limited' | 'disconnected';

/** While the socket is up, a slow safety net for any event lost on the way. */
const POLL_CONNECTED_MS = 20_000;
/** While it is down, polling is what keeps live scores moving. */
const POLL_DISCONNECTED_MS = 5_000;
/** A socket that is still connecting at page load is not yet a problem worth showing. */
const DISCONNECT_GRACE_MS = 6_000;

export function classifyLiveError(error: unknown): LiveProblem {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  if (error instanceof ApiNetworkError) return 'unreachable';
  if (error instanceof ApiClientError && error.status === 429) return 'rate-limited';
  return 'server';
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** The socket's state, reported as a problem only once it has been down for a while. */
export function useRealtimeDown(): boolean {
  const { status } = useRealtime();
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (status === 'connected') {
      setDown(false);
      return;
    }
    const timer = setTimeout(() => setDown(true), DISCONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [status]);
  return down;
}

/**
 * Keeps a set of public matches current from the visitor's own browser.
 *
 * - A realtime event refetches just the match it names (one request, on this visitor's
 *   own rate-limit budget), never older than what is already shown.
 * - Live matches are also polled — slowly while the socket is up, quickly while it is
 *   down — and refetched the moment the tab is visible again, the network returns or
 *   the socket reconnects: phones drop sockets silently when the screen locks.
 * - Failures surface as a `LiveProblem` so the page can say why scores may be behind.
 */
export function useLiveMatches({
  ids,
  liveIds,
  subscriptions,
  revisions,
}: {
  /** Every match on screen. */
  ids: readonly string[];
  /** The ones being played now, which are polled. */
  liveIds: readonly string[];
  subscriptions: readonly RealtimeSubscription[];
  /** Revisions the page already shows, so equal or older answers are ignored. */
  revisions: Readonly<Record<string, number>>;
}) {
  const { api } = useAuth();
  const realtime = useRealtime();
  // The context value changes with the socket status; subscriptions must not churn with it.
  const realtimeRef = useRef(realtime);
  realtimeRef.current = realtime;
  const online = useOnline();
  const socketDown = useRealtimeDown();
  const [matches, setMatches] = useState<Record<string, MatchDetail>>({});
  const [fetchProblem, setFetchProblem] = useState<LiveProblem | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const newest = useRef(new Map<string, number>());
  const inFlight = useRef(new Map<string, boolean>());
  const known = useRef(new Set<string>());
  const live = useRef<readonly string[]>([]);
  known.current = new Set(ids);
  live.current = liveIds;
  for (const [id, revision] of Object.entries(revisions)) {
    if (revision > (newest.current.get(id) ?? -1)) newest.current.set(id, revision);
  }

  const load = useRef<(id: string) => void>(() => undefined);
  useEffect(() => {
    let active = true;
    load.current = (id: string) => {
      // One request per match at a time; anything arriving meanwhile triggers one more.
      if (inFlight.current.has(id)) {
        inFlight.current.set(id, true);
        return;
      }
      inFlight.current.set(id, false);
      void publicApi
        .match(api, id)
        .then((match) => {
          if (!active) return;
          setFetchProblem(null);
          setLastUpdated(new Date());
          if (match.revision > (newest.current.get(id) ?? -1)) newest.current.set(id, match.revision);
          setMatches((current) =>
            (current[id]?.revision ?? -1) >= match.revision ? current : { ...current, [id]: match },
          );
        })
        .catch((error: unknown) => {
          if (active) setFetchProblem(classifyLiveError(error));
        })
        .finally(() => {
          const again = inFlight.current.get(id);
          inFlight.current.delete(id);
          if (again && active) load.current(id);
        });
    };
    return () => {
      active = false;
    };
  }, [api]);

  const subscriptionKey = subscriptions.map((subscription) => `${subscription.scope}:${subscription.id}`).sort().join(',');
  useEffect(() => {
    const unsubscribes = subscriptions.map((subscription) =>
      realtimeRef.current.subscribe(subscription, (event) => {
        if (event.type !== 'match.changed' || !known.current.has(event.matchId)) return;
        if (event.revision <= (newest.current.get(event.matchId) ?? -1)) return;
        newest.current.set(event.matchId, event.revision);
        load.current(event.matchId);
      }),
    );
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
    // `subscriptionKey` stands for the subscriptions' contents.
  }, [subscriptionKey]);

  // Catch up whenever this screen may have missed events.
  useEffect(() => {
    const catchUp = () => {
      if (document.visibilityState === 'hidden') return;
      for (const id of live.current) load.current(id);
    };
    const offReconnect = realtimeRef.current.onReconnect(catchUp);
    document.addEventListener('visibilitychange', catchUp);
    window.addEventListener('online', catchUp);
    window.addEventListener('focus', catchUp);
    return () => {
      offReconnect();
      document.removeEventListener('visibilitychange', catchUp);
      window.removeEventListener('online', catchUp);
      window.removeEventListener('focus', catchUp);
    };
  }, []);

  const hasLive = liveIds.length > 0;
  useEffect(() => {
    if (!hasLive || !online) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      for (const id of live.current) load.current(id);
    }, socketDown ? POLL_DISCONNECTED_MS : POLL_CONNECTED_MS);
    return () => clearInterval(timer);
  }, [hasLive, online, socketDown]);

  const problem: LiveProblem | null = !online ? 'offline' : fetchProblem ?? (socketDown ? 'disconnected' : null);
  return { matches, problem, lastUpdated };
}
