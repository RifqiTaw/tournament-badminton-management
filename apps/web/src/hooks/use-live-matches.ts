'use client';

import type { MatchDetail, RealtimeSubscription } from '@tournament/contracts';
import { useEffect, useRef, useState } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { ApiClient, ApiClientError, ApiNetworkError } from '@/lib/api/client';
import { getApiBaseUrl, getPublicApiBaseUrl } from '@/lib/api/config';
import { publicApi } from '@/lib/api/public';

/** Why live scores may be behind, in the order a viewer can do something about it. */
export type LiveProblem = 'offline' | 'unreachable' | 'server' | 'rate-limited' | 'disconnected';

/** While the socket is up, a slow safety net for any event lost on the way. */
const POLL_CONNECTED_MS = 20_000;
/** While it is down, polling is what keeps live scores moving. */
const POLL_DISCONNECTED_MS = 5_000;
/** Polling mode, nothing live on screen yet: just enough to notice a match starting. */
const POLL_IDLE_MS = 15_000;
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

/**
 * Whether live screens should poll quickly: the socket has been down for a while, or this
 * visitor has none on purpose (polling mode).
 */
export function useRealtimeDown(): boolean {
  const { status, mode } = useRealtime();
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (status === 'connected') {
      setDown(false);
      return;
    }
    const timer = setTimeout(() => setDown(true), DISCONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [status]);
  return mode === 'polling' || down;
}

let sharedPublicClient: ApiClient | null = null;
/** The client visitors read live scores with: the API host itself when one is configured. */
function publicClientFor(api: ApiClient): ApiClient {
  const base = getPublicApiBaseUrl();
  if (base === getApiBaseUrl()) return api;
  sharedPublicClient ??= new ApiClient({ baseUrl: base });
  return sharedPublicClient;
}

/**
 * Keeps a set of public matches current from the visitor's own browser.
 *
 * - A realtime event refetches just the match it names (one request, on this visitor's
 *   own rate-limit budget), never older than what is already shown.
 * - Live matches are also polled — slowly while the socket is up, quickly while it is
 *   down or absent (polling mode) — and refetched the moment the tab is visible again,
 *   the network returns or the socket reconnects: phones drop sockets silently when the
 *   screen locks.
 * - With a tournament `slug`, one request brings every live match of the tournament
 *   (instead of one per match), and also notices matches that started after the page
 *   loaded. A match that has finished is no longer polled.
 * - Failures surface as a `LiveProblem` so the page can say why scores may be behind.
 */
export function useLiveMatches({
  ids,
  liveIds,
  subscriptions,
  revisions,
  slug,
}: {
  /** Every match on screen. */
  ids: readonly string[];
  /** The ones being played now, which are polled. */
  liveIds: readonly string[];
  subscriptions: readonly RealtimeSubscription[];
  /** Revisions the page already shows, so equal or older answers are ignored. */
  revisions: Readonly<Record<string, number>>;
  /** The tournament the matches belong to, for reading all live matches at once. */
  slug?: string;
}) {
  const { api } = useAuth();
  const realtime = useRealtime();
  // The context value changes with the socket status; subscriptions must not churn with it.
  const realtimeRef = useRef(realtime);
  realtimeRef.current = realtime;
  const polling = realtime.mode === 'polling';
  const online = useOnline();
  const socketDown = useRealtimeDown();
  const [matches, setMatches] = useState<Record<string, MatchDetail>>({});
  const [fetchProblem, setFetchProblem] = useState<LiveProblem | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const newest = useRef(new Map<string, number>());
  const inFlight = useRef(new Map<string, boolean>());
  const finished = useRef(new Set<string>());
  const known = useRef(new Set<string>());
  const live = useRef<readonly string[]>([]);
  const onScreen = useRef<readonly string[]>([]);
  const slugRef = useRef(slug);
  const pollingRef = useRef(polling);
  known.current = new Set(ids);
  live.current = liveIds;
  onScreen.current = ids;
  slugRef.current = slug;
  pollingRef.current = polling;
  for (const [id, revision] of Object.entries(revisions)) {
    if (revision > (newest.current.get(id) ?? -1)) newest.current.set(id, revision);
  }

  const load = useRef<(id: string) => void>(() => undefined);
  const refresh = useRef<() => void>(() => undefined);
  useEffect(() => {
    let active = true;
    const client = publicClientFor(api);

    const accept = (match: MatchDetail) => {
      if (match.status !== 'IN_PROGRESS') finished.current.add(match.id);
      if (match.revision > (newest.current.get(match.id) ?? -1)) newest.current.set(match.id, match.revision);
      setMatches((current) =>
        (current[match.id]?.revision ?? -1) >= match.revision ? current : { ...current, [match.id]: match },
      );
    };
    const fail = (error: unknown) => {
      if (active) setFetchProblem(classifyLiveError(error));
    };
    const fresh = () => {
      setFetchProblem(null);
      setLastUpdated(new Date());
    };

    load.current = (id: string) => {
      // One request per match at a time; anything arriving meanwhile triggers one more.
      if (inFlight.current.has(id)) {
        inFlight.current.set(id, true);
        return;
      }
      inFlight.current.set(id, false);
      void publicApi
        .match(client, id)
        .then((match) => {
          if (!active) return;
          fresh();
          accept(match);
        })
        .catch(fail)
        .finally(() => {
          const again = inFlight.current.get(id);
          inFlight.current.delete(id);
          if (again && active) load.current(id);
        });
    };

    let liveInFlight = false;
    refresh.current = () => {
      const playing = live.current.filter((id) => !finished.current.has(id));
      const tournament = slugRef.current;
      // One request for the whole tournament: what is live now, including matches that
      // started after this page loaded (polling mode has no event to announce them).
      if (tournament !== undefined && (playing.length > 1 || pollingRef.current)) {
        if (liveInFlight) return;
        liveInFlight = true;
        void publicApi
          .live(client, tournament)
          .then((list) => {
            if (!active) return;
            fresh();
            const seen = new Set<string>();
            for (const match of list) {
              if (!known.current.has(match.id)) continue;
              seen.add(match.id);
              finished.current.delete(match.id);
              accept(match);
            }
            // Gone from the live list: just finished. Read it once for its final score.
            for (const id of playing) if (!seen.has(id)) load.current(id);
          })
          .catch(fail)
          .finally(() => {
            liveInFlight = false;
          });
        return;
      }
      // Polling mode on a single match's page: follow it even before it starts.
      const targets = pollingRef.current && onScreen.current.length === 1
        ? onScreen.current.filter((id) => !finished.current.has(id))
        : playing;
      for (const id of targets) load.current(id);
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
        finished.current.delete(event.matchId);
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
      refresh.current();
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
  // Polling mode still watches a page with nothing live yet (a match may start), slowly.
  const watchIdle = polling && (slug !== undefined || ids.length === 1);
  useEffect(() => {
    if ((!hasLive && !watchIdle) || !online) return;
    const every = !hasLive ? POLL_IDLE_MS : socketDown ? POLL_DISCONNECTED_MS : POLL_CONNECTED_MS;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      refresh.current();
    }, every);
    return () => clearInterval(timer);
  }, [hasLive, watchIdle, online, socketDown]);

  // No socket on purpose is not a fault worth a banner.
  const problem: LiveProblem | null = !online ? 'offline' : fetchProblem ?? (socketDown && !polling ? 'disconnected' : null);
  return { matches, problem, lastUpdated };
}
