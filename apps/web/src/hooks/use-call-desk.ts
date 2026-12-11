'use client';

import type { CallDesk, MatchSummary, RealtimeChangeEvent } from '@tournament/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { adminApi } from '@/lib/api/admin';
import { applyPlacements, applyScores, isScoreOnly, type DeskScores, type Placement } from '@/lib/call-desk';

/** Changes arriving together (a tie and its rubbers) are read once. */
const SETTLE_MS = 600;
const POLL_MS = 20_000;

/**
 * The match desk's data, kept quick on a slow venue network:
 * - a call shows on its court as soon as the server accepts it, before the desk is read again;
 * - only one read of the desk runs at a time, so a busy tournament never throws an answer
 *   away because a newer question was already asked;
 * - a point scored on court updates that card from the event itself, without a read.
 */
export function useCallDesk(tournamentId: string) {
  const { api } = useAuth();
  const realtime = useRealtime();
  const asked = useRef(0);
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [scores, setScores] = useState<DeskScores>({});
  const resource = useAdminResource(async () => {
    const ticket = ++asked.current;
    const data = await adminApi.callDesk.get(api, tournamentId);
    // This answer was asked for after those calls, so it already has them.
    setPlacements((current) => current.filter((placement) => placement.asked >= ticket));
    return data;
  }, [api, tournamentId]);

  const reload = useRef(resource.reload);
  reload.current = resource.reload;
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  /** Reads the desk; asked again while reading, it reads once more afterwards. */
  const refresh = useCallback((): Promise<void> => {
    if (running.current) {
      again.current = true;
      return running.current;
    }
    running.current = (async () => {
      do {
        again.current = false;
        await reload.current();
      } while (again.current);
      running.current = null;
    })();
    return running.current;
  }, []);

  const data = useMemo<CallDesk | null>(
    () => (resource.data ? applyPlacements(applyScores(resource.data, scores), placements) : null),
    [resource.data, scores, placements],
  );
  const shown = useRef(data);
  shown.current = data;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not restarted by further events: a steady stream of them must not postpone the read.
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void refresh();
      }, SETTLE_MS);
    };
    const onEvent = (event: RealtimeChangeEvent) => {
      if (event.type === 'match.changed' && event.score && shown.current && isScoreOnly(shown.current, event)) {
        const { matchId, revision, score } = event;
        setScores((current) =>
          (current[matchId]?.revision ?? -1) >= revision ? current : { ...current, [matchId]: { revision, score } },
        );
        return;
      }
      soon();
    };
    const off = realtime.subscribe({ scope: 'TOURNAMENT', id: tournamentId }, onEvent);
    const offReconnect = realtime.onReconnect(soon);
    const poll = setInterval(() => void refresh(), POLL_MS);
    return () => {
      off();
      offReconnect();
      clearTimeout(timer);
      clearInterval(poll);
    };
  }, [realtime, refresh, tournamentId]);

  /** Puts a match the server just called (or lined up) on its court at once. */
  const place = useCallback((kind: Placement['kind'], courtId: string, match: MatchSummary) => {
    // Built now, not inside the updater: a read started right after this must not count.
    const placement: Placement = { kind, courtId, matchId: match.id, revision: match.revision, calledAt: kind === 'call' ? (match.calledAt ?? new Date().toISOString()) : null, asked: asked.current };
    setPlacements((current) => [...current.filter((item) => item.matchId !== match.id), placement]);
  }, []);
  /** Drops what `place` showed, for a match just taken off its court again. */
  const forget = useCallback((matchId: string) => {
    setPlacements((current) => current.filter((placement) => placement.matchId !== matchId));
  }, []);

  return { data, error: resource.error, refresh, place, forget };
}
