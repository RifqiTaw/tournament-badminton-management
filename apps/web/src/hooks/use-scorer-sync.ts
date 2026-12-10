'use client';

import type { MatchIncident, MatchIncidentKind, ScorerMatch, ServiceState } from '@tournament/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuth } from '@/components/auth/auth-provider';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { ApiClientError } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';
import { publishLocalScore } from '@/lib/scorer/local-channel';
import { matchWinner, scoreCap, setWinner, setsWon, type Side } from '@/lib/scorer/local-rules';
import { afterRally, withoutPoint } from '@/lib/scorer/service';

/**
 * Court-phone scoring that never waits for the network.
 *
 * A tap changes the score on this phone at once; the change joins a queue kept in the
 * browser (so a reload or a dead battery loses nothing) and is sent in order, as soon
 * as the connection allows. Scores go up as the set's current score, not as "+1": a
 * repeat after a lost response changes nothing, and several taps made offline arrive
 * as one update, so the public page jumps straight to the right score.
 *
 * The server stays the authority. If it refuses a step — an organiser corrected the
 * score, cancelled the match, or another phone took it over — the queue is dropped and
 * the phone shows the server's state, with a notice saying why.
 */

export type SyncOp =
  | { readonly id: string; readonly kind: 'score'; readonly setNumber: number; readonly home: number; readonly away: number; readonly serviceState?: ServiceState | null }
  | { readonly id: string; readonly kind: 'service'; readonly setNumber: number; readonly serviceState: ServiceState; readonly home: number; readonly away: number }
  | { readonly id: string; readonly kind: 'completeSet'; readonly setNumber: number }
  | { readonly id: string; readonly kind: 'startSet'; readonly setNumber: number }
  | { readonly id: string; readonly kind: 'incident'; readonly incident: MatchIncident }
  | { readonly id: string; readonly kind: 'removeIncident'; readonly incidentId: string }
  | { readonly id: string; readonly kind: 'completeMatch' };

export interface SyncRecord {
  readonly version: 1;
  /** What this phone shows: the server's state with the queue applied. */
  readonly view: ScorerMatch;
  readonly ops: readonly SyncOp[];
  /** Per set, the score the server is known to hold — the base of the next score update. */
  readonly confirmed: Readonly<Record<number, { home: number; away: number }>>;
  /** Per set, who scored each point, newest last — what "undo" takes back. */
  readonly taps: Readonly<Record<number, readonly Side[]>>;
  /** Per set, who served just before each of those points: taking one back needs no new choice. */
  readonly serviceBefore?: Readonly<Record<number, readonly (ServiceState | null)[]>>;
  /** Per set, how many points there were when service was last chosen by hand. */
  readonly serviceFrom?: Readonly<Record<number, number>>;
  /**
   * Per set, the score when this phone's tap history began: 0-0 when it scored the game
   * from the start, otherwise the score it joined at (a reload, a correction, another phone).
   * Absent means 0-0.
   */
  readonly tapBase?: Readonly<Record<number, { home: number; away: number }>>;
}

export type SyncState = 'synced' | 'syncing' | 'offline' | 'retrying';

/** Backoff between attempts while the server cannot be reached. */
const RETRY_MS = [1000, 2000, 4000, 8000, 10_000];

const storageKey = (matchId: string) => `scorer-sync.v1.${matchId}`;

function readRecord(matchId: string): SyncRecord | null {
  try {
    const raw = window.localStorage.getItem(storageKey(matchId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SyncRecord;
    return parsed.version === 1 && parsed.view?.id === matchId && Array.isArray(parsed.ops) ? parsed : null;
  } catch {
    return null;
  }
}

function writeRecord(record: SyncRecord | null, matchId: string): void {
  try {
    if (record === null || (record.ops.length === 0 && isFinished(record.view))) window.localStorage.removeItem(storageKey(matchId));
    else window.localStorage.setItem(storageKey(matchId), JSON.stringify(record));
  } catch {
    // Without storage the queue still works; it just does not survive a reload.
  }
}

const isFinished = (match: ScorerMatch) => match.status === 'COMPLETED' || match.status === 'CANCELLED';

function confirmedFrom(match: ScorerMatch): Record<number, { home: number; away: number }> {
  return Object.fromEntries(match.sets.map((set) => [set.setNumber, { home: set.homeScore, away: set.awayScore }]));
}

function fromServer(match: ScorerMatch, previous: Pick<SyncRecord, 'taps' | 'serviceBefore' | 'serviceFrom' | 'tapBase'> = { taps: {} }): SyncRecord {
  const taps = previous.taps;
  const active = match.sets.find((set) => set.status === 'IN_PROGRESS');
  if (!active) return { version: 1, view: match, ops: [], confirmed: confirmedFrom(match), taps: {} };
  const n = active.setNumber;
  // Undo history only makes sense while it still adds up to the score on screen, counted
  // from where it began.
  const history = taps[n] ?? [];
  const base = previous.tapBase?.[n] ?? { home: 0, away: 0 };
  const consistent =
    base.home + history.filter((side) => side === 'HOME').length === active.homeScore &&
    base.away + history.filter((side) => side === 'AWAY').length === active.awayScore;
  if (!consistent) {
    // The game was (partly) scored elsewhere: a new history starts at the score as it is,
    // so the next taps can be undone and still show who won the last rally. Dropping it
    // instead would leave every later tap "inconsistent" too, for the rest of the game.
    return {
      version: 1,
      view: match,
      ops: [],
      confirmed: confirmedFrom(match),
      taps: { [n]: [] },
      serviceBefore: { [n]: [] },
      serviceFrom: { [n]: 0 },
      tapBase: { [n]: { home: active.homeScore, away: active.awayScore } },
    };
  }
  return {
    version: 1,
    view: match,
    ops: [],
    confirmed: confirmedFrom(match),
    taps: { [n]: history },
    serviceBefore: previous.serviceBefore?.[n] ? { [n]: previous.serviceBefore[n]! } : {},
    serviceFrom: previous.serviceFrom?.[n] !== undefined ? { [n]: previous.serviceFrom[n]! } : {},
    tapBase: { [n]: base },
  };
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/** A refusal that will not change on retry: the server's state wins. */
function isFinalRefusal(error: unknown): boolean {
  return error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429;
}

export function useScorerSync(server: ScorerMatch | null, refetch: () => Promise<ScorerMatch>) {
  const { api } = useAuth();
  const realtime = useRealtime();
  const [record, setRecord] = useState<SyncRecord | null>(null);
  const [state, setState] = useState<SyncState>('synced');
  const [notice, setNotice] = useState<string | null>(null);
  const recordRef = useRef<SyncRecord | null>(null);
  const inFlight = useRef<string | null>(null);
  const attempt = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => void>(() => undefined);
  // False once the screen is gone. A send still on its way must then neither write this
  // phone's queue nor schedule retries: the screen opened next runs its own engine, and
  // a stale one acting on an old baseline could empty the queue on a false conflict.
  const alive = useRef(true);
  const matchId = server?.id ?? null;

  const commit = useCallback((next: SyncRecord) => {
    if (!alive.current) return;
    recordRef.current = next;
    setRecord(next);
    writeRecord(next, next.view.id);
    // A court monitor on this same device shows it at once, online or not.
    publishLocalScore(next.view);
  }, []);

  // Start from what this phone still has queued, or from the server.
  useEffect(() => {
    if (server === null) return;
    const current = recordRef.current;
    if (current === null || current.view.id !== server.id) {
      const stored = readRecord(server.id);
      commit(stored !== null && stored.ops.length > 0 ? stored : fromServer(server, stored ?? undefined));
      return;
    }
    // Fresh server state (a realtime event, a reload) is adopted only when nothing is
    // queued or on its way: otherwise this phone is ahead and the queue decides.
    // An answer older than what is on screen (a reload overtaken by a sync) is ignored.
    if (current.ops.length === 0 && inFlight.current === null && server.revision >= current.view.revision) commit(fromServer(server, current));
  }, [commit, server]);

  const adoptServer = useCallback(async (reason: string | null) => {
    if (retryTimer.current !== null) clearTimeout(retryTimer.current);
    retryTimer.current = null;
    attempt.current = 0;
    try {
      const fresh = await refetch();
      if (!alive.current) return;
      commit(fromServer(fresh, recordRef.current ?? undefined));
    } catch {
      if (!alive.current) return;
      const current = recordRef.current;
      if (current) commit({ ...current, ops: [] });
    }
    setNotice(reason);
    setState('synced');
  }, [commit, refetch]);

  const send = useCallback(async (op: SyncOp, current: SyncRecord): Promise<ScorerMatch> => {
    const id = current.view.id;
    switch (op.kind) {
      case 'score':
        return scorerApi.syncScore(api, id, op.setNumber, { home: op.home, away: op.away, serviceState: op.serviceState }, current.confirmed[op.setNumber] ?? { home: 0, away: 0 });
      case 'service':
        return scorerApi.setService(api, id, op.setNumber, op.serviceState, { home: op.home, away: op.away });
      case 'completeSet':
        return scorerApi.completeSetReplayable(api, id, op.setNumber);
      case 'startSet':
        return scorerApi.startSetNumbered(api, id, op.setNumber);
      case 'incident':
        return scorerApi.recordIncident(api, id, op.incident);
      case 'removeIncident':
        return scorerApi.removeIncident(api, id, op.incidentId);
      case 'completeMatch':
        return scorerApi.completeReplayable(api, id);
    }
  }, [api]);

  const flush = useCallback(async () => {
    const current = recordRef.current;
    if (!alive.current || current === null || inFlight.current !== null) return;
    const op = current.ops[0];
    if (op === undefined) {
      setState('synced');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setState('offline');
      return;
    }
    inFlight.current = op.id;
    setState('syncing');
    try {
      const response = await send(op, current);
      // Left unconfirmed in storage; the next screen resends it and the server treats
      // the repeat as a no-op.
      if (!alive.current) return;
      attempt.current = 0;
      const latest = recordRef.current ?? current;
      const ops = latest.ops.filter((candidate) => candidate.id !== op.id);
      const confirmed = { ...latest.confirmed };
      if (op.kind === 'score') confirmed[op.setNumber] = { home: op.home, away: op.away };
      if (op.kind === 'startSet') confirmed[op.setNumber] = { home: 0, away: 0 };
      inFlight.current = null;
      // Caught up: show exactly what the server holds. Still behind: keep this phone's view.
      commit(ops.length === 0 ? fromServer(response, latest) : { ...latest, ops, confirmed, view: { ...latest.view, revision: response.revision, scorerDeviceId: response.scorerDeviceId } });
      if (ops.length > 0) void flushRef.current();
      else setState('synced');
    } catch (error) {
      inFlight.current = null;
      if (!alive.current) return;
      if (isFinalRefusal(error)) {
        const reason = error instanceof ApiClientError
          ? error.code === 'SCORE_CONFLICT' ? error.message : `Server menolak perubahan dari HP ini: ${error.message} Skor disesuaikan dengan server.`
          : null;
        await adoptServer(reason);
        return;
      }
      // Network, timeout, busy or restarting server: keep the queue and try again.
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setState(offline ? 'offline' : 'retrying');
      const delay = RETRY_MS[Math.min(attempt.current, RETRY_MS.length - 1)]!;
      attempt.current += 1;
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        void flushRef.current();
      }, delay);
    }
  }, [adoptServer, commit, send]);
  flushRef.current = () => void flush();

  // Send whatever is queued as soon as there is a chance it will get through.
  useEffect(() => {
    if (record !== null && record.ops.length > 0 && inFlight.current === null && retryTimer.current === null) void flush();
  }, [flush, record]);
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      attempt.current = 0;
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      void flushRef.current();
    };
    const offReconnect = realtime.onReconnect(resume);
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    const offline = () => setState((current) => ((recordRef.current?.ops.length ?? 0) > 0 ? 'offline' : current));
    window.addEventListener('offline', offline);
    return () => {
      offReconnect();
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('offline', offline);
    };
    // The realtime context value changes with socket status; its listeners do not need to.
    // `matchId` restarts them for another match.
  }, [matchId]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
      retryTimer.current = null;
    };
  }, []);

  /** Applies a change on this phone at once and queues it for the server. */
  const change = useCallback((build: (current: SyncRecord) => SyncRecord | null) => {
    const current = recordRef.current ?? (server ? fromServer(server) : null);
    if (current === null || current.view.status !== 'IN_PROGRESS') return;
    const next = build(current);
    if (next !== null) {
      setNotice(null);
      commit(next);
    }
  }, [commit, server]);

  /** Queues the set's new score, merged into a score update not yet on its way. */
  const withScore = (current: SyncRecord, setNumber: number, home: number, away: number, taps: readonly Side[], serviceState: ServiceState | null | undefined, before: readonly (ServiceState | null)[] = []): SyncRecord => {
    const sets = current.view.sets.map((set) => (set.setNumber === setNumber ? { ...set, homeScore: home, awayScore: away, serviceState } : set));
    const last = current.ops[current.ops.length - 1];
    const merge = last?.kind === 'score' && last.setNumber === setNumber && last.id !== inFlight.current;
    const op: SyncOp = { id: merge ? last.id : newId(), kind: 'score', setNumber, home, away, ...(serviceState === undefined ? {} : { serviceState }) };
    return {
      ...current,
      view: { ...current.view, sets },
      ops: merge ? [...current.ops.slice(0, -1), op] : [...current.ops, op],
      taps: { ...current.taps, [setNumber]: taps },
      serviceBefore: { ...current.serviceBefore, [setNumber]: before },
    };
  };

  /** Who served before each point of this set, as many entries as points; unknown ones are null. */
  const beforeOf = (current: SyncRecord, setNumber: number): (ServiceState | null)[] => {
    const taps = current.taps[setNumber] ?? [];
    const known = current.serviceBefore?.[setNumber] ?? [];
    return taps.map((_, index) => (known.length === taps.length ? known[index] ?? null : null));
  };

  /**
   * Takes one point out and works out who serves without asking the referee again. When
   * that cannot be known (service chosen by hand after that point, or no history from an
   * older version), the service stays as it is: still a fair guess, and the referee can
   * correct it with the shuttle button.
   */
  const takeBack = (current: SyncRecord, set: ScorerMatch['sets'][number], index: number, side: Side): SyncRecord => {
    const taps = [...(current.taps[set.setNumber] ?? [])];
    const before = beforeOf(current, set.setNumber);
    const home = set.homeScore - (side === 'HOME' ? 1 : 0);
    const away = set.awayScore - (side === 'AWAY' ? 1 : 0);
    const players = current.view.context.players;
    const doubles = { home: (players?.home.length ?? 0) > 1, away: (players?.away.length ?? 0) > 1 };
    const base = current.tapBase?.[set.setNumber] ?? { home: 0, away: 0 };
    const rewound = set.serviceState && index >= (current.serviceFrom?.[set.setNumber] ?? 0)
      ? withoutPoint(taps, before, index, doubles, base)
      : null;
    if (rewound) return withScore(current, set.setNumber, home, away, rewound.taps, rewound.serviceState, rewound.before);
    if (index >= 0) {
      taps.splice(index, 1);
      before.splice(index, 1);
      return withScore(current, set.setNumber, home, away, taps, set.serviceState, before);
    }
    // A point from before this phone's history (scored elsewhere): it comes off the score
    // the history started from, so the history still adds up.
    const next = withScore(current, set.setNumber, home, away, taps, set.serviceState, before);
    const lowered = { home: Math.max(0, base.home - (side === 'HOME' ? 1 : 0)), away: Math.max(0, base.away - (side === 'AWAY' ? 1 : 0)) };
    return { ...next, tapBase: { ...current.tapBase, [set.setNumber]: lowered } };
  };

  const activeSet = (current: SyncRecord) => current.view.sets.find((set) => set.status === 'IN_PROGRESS');

  /** One more point for a side; null when the running game takes none. */
  const addPoint = (current: SyncRecord, side: Side): SyncRecord | null => {
    const set = activeSet(current);
    if (!set || setWinner(set.setNumber, set.homeScore, set.awayScore, current.view.scoringRules) !== null) return null;
    const home = set.homeScore + (side === 'HOME' ? 1 : 0);
    const away = set.awayScore + (side === 'AWAY' ? 1 : 0);
    const cap = scoreCap(set.setNumber, current.view.scoringRules);
    if (cap !== null && Math.max(home, away) > cap) return null;
    const serviceState = set.serviceState
      ? afterRally(set.serviceState, side, { home, away }, { home: (current.view.context.players?.home.length ?? 0) > 1, away: (current.view.context.players?.away.length ?? 0) > 1 })
      : set.serviceState;
    return withScore(current, set.setNumber, home, away, [...(current.taps[set.setNumber] ?? []), side], serviceState, [...beforeOf(current, set.setNumber), set.serviceState ?? null]);
  };

  const point = useCallback((side: Side) => change((current) => addPoint(current, side)), [change]);

  /**
   * Notes a card, an injury or a stoppage at the score as it stands. A red card also gives
   * the other side a point (and with it the service), like any rally it won; between games
   * there is no game to give it in, so only the card is noted.
   */
  const recordIncident = useCallback((kind: Exclude<MatchIncidentKind, 'DISQUALIFICATION'>, side: Side | null, playerName: string | null) => change((current) => {
    const set = activeSet(current);
    const incident: MatchIncident = {
      id: newId(),
      kind,
      side,
      playerName,
      setNumber: set?.setNumber ?? null,
      homeScore: set?.homeScore ?? 0,
      awayScore: set?.awayScore ?? 0,
      occurredAt: new Date().toISOString(),
    };
    const scored = kind === 'FAULT' && side !== null ? addPoint(current, side === 'HOME' ? 'AWAY' : 'HOME') ?? current : current;
    return {
      ...scored,
      view: { ...scored.view, incidents: [...(scored.view.incidents ?? []), incident] },
      ops: [...scored.ops, { id: newId(), kind: 'incident', incident }],
    };
  }), [change]);

  /** Takes back an incident noted by mistake; the score stays as it is. */
  const removeIncident = useCallback((incidentId: string) => change((current) => ({
    ...current,
    view: { ...current.view, incidents: (current.view.incidents ?? []).filter((incident) => incident.id !== incidentId) },
    ops: [...current.ops, { id: newId(), kind: 'removeIncident', incidentId }],
  })), [change]);

  /** Takes one point off a side — for a point given to the wrong side. */
  const minus = useCallback((side: Side) => change((current) => {
    const set = activeSet(current);
    if (!set || (side === 'HOME' ? set.homeScore : set.awayScore) === 0) return null;
    return takeBack(current, set, (current.taps[set.setNumber] ?? []).lastIndexOf(side), side);
  }), [change]);

  /** Takes back the last point tapped in this set, whichever side it went to. */
  const undo = useCallback(() => change((current) => {
    const set = activeSet(current);
    const history = current.taps[set?.setNumber ?? 0] ?? [];
    const side = history[history.length - 1];
    if (!set || side === undefined) return null;
    return takeBack(current, set, history.length - 1, side);
  }), [change]);

  /** Sets the live score outright (a correction); the point history starts over. */
  const setScore = useCallback((home: number, away: number) => change((current) => {
    const set = activeSet(current);
    if (!set || home < 0 || away < 0) return null;
    const cap = scoreCap(set.setNumber, current.view.scoringRules);
    if (cap !== null && Math.max(home, away) > cap) return null;
    // A correction starts the history again, at the corrected score.
    const next = withScore(current, set.setNumber, home, away, [], set.serviceState === undefined ? undefined : null);
    return { ...next, tapBase: { ...current.tapBase, [set.setNumber]: { home, away } } };
  }), [change]);

  const setService = useCallback((serviceState: ServiceState) => change((current) => {
    const set = activeSet(current);
    if (!set) return null;
    const sets = current.view.sets.map((candidate) => candidate.setNumber === set.setNumber ? { ...candidate, serviceState } : candidate);
    return {
      ...current,
      view: { ...current.view, sets },
      ops: [...current.ops, { id: newId(), kind: 'service', setNumber: set.setNumber, serviceState, home: set.homeScore, away: set.awayScore }],
      // Points before a hand-chosen service are not replayed over it.
      serviceFrom: { ...current.serviceFrom, [set.setNumber]: (current.taps[set.setNumber] ?? []).length },
    };
  }), [change]);

  /** Confirms the set; the deciding set also ends the match, as on the server. */
  const completeSet = useCallback(() => change((current) => {
    const set = activeSet(current);
    const winner = set ? setWinner(set.setNumber, set.homeScore, set.awayScore, current.view.scoringRules) : null;
    if (!set || winner === null) return null;
    const sets = current.view.sets.map((candidate) => (candidate.setNumber === set.setNumber ? { ...candidate, status: 'COMPLETED' as const, winner } : candidate));
    const tally = setsWon(sets);
    const decided = matchWinner(sets, current.view.scoringRules);
    const view: ScorerMatch = {
      ...current.view,
      sets,
      homeSetsWon: tally.home,
      awaySetsWon: tally.away,
      ...(decided === null
        ? {}
        : { status: 'COMPLETED' as const, resultType: 'NORMAL' as const, winnerTeamId: decided === 'HOME' ? current.view.homeTeamId : current.view.awayTeamId }),
    };
    return { ...current, view, ops: [...current.ops, { id: newId(), kind: 'completeSet', setNumber: set.setNumber }] };
  }), [change]);

  const startSet = useCallback(() => change((current) => {
    if (activeSet(current) || matchWinner(current.view.sets, current.view.scoringRules) !== null) return null;
    if (current.view.sets.length >= current.view.scoringRules.bestOf) return null;
    const setNumber = Math.max(0, ...current.view.sets.map((set) => set.setNumber)) + 1;
    const view: ScorerMatch = { ...current.view, sets: [...current.view.sets, { setNumber, homeScore: 0, awayScore: 0, status: 'IN_PROGRESS', winner: null }] };
    return { ...current, view, ops: [...current.ops, { id: newId(), kind: 'startSet', setNumber }], taps: { ...current.taps, [setNumber]: [] }, tapBase: { ...current.tapBase, [setNumber]: { home: 0, away: 0 } } };
  }), [change]);

  const completeMatch = useCallback(() => change((current) => {
    const decided = matchWinner(current.view.sets, current.view.scoringRules);
    if (activeSet(current) || decided === null) return null;
    const view: ScorerMatch = { ...current.view, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: decided === 'HOME' ? current.view.homeTeamId : current.view.awayTeamId };
    return { ...current, view, ops: [...current.ops, { id: newId(), kind: 'completeMatch' }] };
  }), [change]);

  /** After a server-side action (start, walkover, take-over), show its result. */
  const replaceWithServer = useCallback((match: ScorerMatch) => {
    if ((recordRef.current?.ops.length ?? 0) === 0) commit(fromServer(match, recordRef.current ?? undefined));
  }, [commit]);

  const view = record?.view.id === server?.id ? record?.view ?? server : server;
  const active = view?.sets.find((set) => set.status === 'IN_PROGRESS');
  const history = active === undefined ? [] : record?.taps[active.setNumber] ?? [];
  const lastPoint = history.at(-1) ?? null;
  // Who served the last rally: as tracked, else (rally-point scoring) whoever won the one before.
  const servedLast = (active === undefined ? undefined : record?.serviceBefore?.[active.setNumber]?.at(-1)?.side) ?? history.at(-2) ?? null;
  return {
    view,
    /** Read-only: what the scoresheet's rally log watches. */
    record,
    pendingCount: record?.ops.length ?? 0,
    state: (record?.ops.length ?? 0) === 0 ? ('synced' as const) : state,
    notice,
    dismissNotice: () => setNotice(null),
    canUndo: active !== undefined && (record?.taps[active.setNumber]?.length ?? 0) > 0,
    /** Who won the last rally of the running game — the one serving next (rally-point scoring). */
    lastPoint,
    /** The last rally was won by the side that was receiving: service passed to it. */
    serviceOver: lastPoint !== null && servedLast !== null && servedLast !== lastPoint,
    recordIncident,
    removeIncident,
    point,
    minus,
    undo,
    setScore,
    setService,
    completeSet,
    startSet,
    completeMatch,
    replaceWithServer,
    retryNow: () => {
      attempt.current = 0;
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      void flushRef.current();
    },
  };
}

/**
 * What this phone last showed for a match, while it still has scores to send — so a
 * reload on a bad connection carries on from the phone's own score instead of an error.
 * `includeSynced` also returns a match whose scores all reached the server (still being
 * played): for when the server cannot be reached at all.
 */
export function storedScorerView(matchId: string, { includeSynced = false } = {}): ScorerMatch | null {
  const stored = readRecord(matchId);
  return stored !== null && (stored.ops.length > 0 || includeSynced) ? stored.view : null;
}
