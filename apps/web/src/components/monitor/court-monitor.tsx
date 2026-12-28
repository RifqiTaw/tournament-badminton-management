"use client";

import type {
  RealtimeMatchScore,
  ScorerMatch,
  ScorerMatchSummary,
} from "@tournament/contracts";
import {
  ArrowLeft,
  ArrowUpRight,
  LayoutGrid,
  Maximize2,
  Minimize2,
  MonitorPlay,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { TvBoard, type BoardConnection } from "@/components/monitor/tv-board";
import { WaitingScreen } from "@/components/monitor/waiting-screen";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { useWaitingScreen } from "@/hooks/use-waiting-screen";
import { useWakeLock } from "@/hooks/use-wake-lock";
import { useFullScreen } from "@/lib/full-screen";
import { savedScorerCourt, scorerApi } from "@/lib/api/scorer";
import { bestColumns, relayBoard, stacksAsStrips, type BoardScore } from "@/lib/monitor-board";
import { subscribeLocalScore } from "@/lib/scorer/local-channel";

export type { BoardScore };

/** While the scorer's screen on this device keeps talking, it is ahead of the server. */
const LOCAL_FRESH_MS = 15_000;
const POLL_CONNECTED_MS = 30_000;
const POLL_DISCONNECTED_MS = 4_000;

const fromMatch = (
  match: Pick<
    ScorerMatch,
    | "revision"
    | "status"
    | "homeSetsWon"
    | "awaySetsWon"
    | "winnerTeamId"
    | "sets"
    | "relay"
  >,
): BoardScore => ({
  revision: match.revision,
  status: match.status,
  homeSetsWon: match.homeSetsWon,
  awaySetsWon: match.awaySetsWon,
  winnerTeamId: match.winnerTeamId,
  startedAt: (match as { startedAt?: string | null }).startedAt ?? null,
  completedAt: (match as { completedAt?: string | null }).completedAt ?? null,
  sets: match.sets.map(
    ({ setNumber, homeScore, awayScore, status, serviceState }) => ({
      setNumber,
      homeScore,
      awayScore,
      status,
      serviceState,
    }),
  ),
  ...relayBoard(match),
});

const fromEvent = (
  revision: number,
  score: RealtimeMatchScore,
): BoardScore => ({ revision, ...score });

/**
 * Follows one court for a courtside screen: the match being played there (switching
 * by itself when the referee starts the next one) and the match after it.
 *
 * Scores arrive three ways, fastest first:
 * 1. from the scorer's screen on this same device, instantly and even offline;
 * 2. with the server's realtime event, which now carries the score (no refetch);
 * 3. by polling, quickly while the socket is down.
 */
export function useCourtMonitor(tournamentId: string, courtId: string) {
  const { api } = useAuth();
  const realtime = useRealtime();
  const queue = useAdminResource(
    () => scorerApi.queue(api, tournamentId, courtId).then((page) => page.data),
    [api, tournamentId, courtId],
  );
  const [scores, setScores] = useState<Record<string, BoardScore>>({});
  const [local, setLocal] = useState<{ view: ScorerMatch; at: number } | null>(
    null,
  );
  // The last match seen on court; its result stays up until the next one starts.
  const [finished, setFinished] = useState<ScorerMatchSummary | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const items = queue.data ?? [];
  const playing = items.find((match) => match.status === "IN_PROGRESS") ?? null;
  const upcoming = items.filter((match) => match.status !== "IN_PROGRESS");
  const localFresh =
    local !== null &&
    now - local.at < LOCAL_FRESH_MS &&
    local.view.courtId === courtId;
  const localPlaying =
    localFresh && local!.view.status === "IN_PROGRESS" ? local!.view : null;

  const knownIds = useRef(new Set<string>());
  knownIds.current = new Set([
    ...items.map((match) => match.id),
    ...(finished ? [finished.id] : []),
  ]);
  const knownStatuses = useRef(new Map<string, ScorerMatchSummary["status"]>());
  knownStatuses.current = new Map(
    items.map((match) => [match.id, match.status]),
  );
  const reloadQueue = useRef(queue.reload);
  reloadQueue.current = queue.reload;

  /** Keeps a score only if it is newer than what is already shown. */
  const keep = useCallback((matchId: string, score: BoardScore) => {
    setScores((current) => {
      const known = current[matchId];
      if (known && known.revision > score.revision) return current;
      // A realtime event has no start time: keep the one already known.
      const startedAt = score.startedAt ?? known?.startedAt ?? null;
      const completedAt = score.completedAt ?? (score.status === "COMPLETED" ? known?.completedAt ?? new Date().toISOString() : null);
      return { ...current, [matchId]: { ...score, startedAt, completedAt } };
    });
    setLastUpdate(Date.now());
  }, []);

  // Seed the playing match's games once (the queue lists matches, not their games).
  const playingId = playing?.id ?? null;
  useEffect(() => {
    if (playingId === null) return;
    let cancelled = false;
    void scorerApi
      .get(api, playingId)
      .then((match) => {
        if (!cancelled) keep(match.id, fromMatch(match));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, keep, playingId]);

  // Realtime: the event carries the score, so apply it straight away.
  useEffect(
    () =>
      realtime.subscribe({ scope: "TOURNAMENT", id: tournamentId }, (event) => {
        if (event.type !== "match.changed") return;
        const onThisCourt = event.score?.courtId === courtId;
        if (!onThisCourt && !knownIds.current.has(event.matchId)) return;
        if (event.score?.relay) {
          // A relay's points and segment players are not in the event: read them.
          void reloadQueue.current();
          void scorerApi
            .get(api, event.matchId)
            .then((match) => keep(match.id, fromMatch(match)))
            .catch(() => undefined);
        } else if (event.score)
          keep(event.matchId, fromEvent(event.revision, event.score));
        // A start, a finish or a move changes what this court plays: list it again.
        if (
          !event.score ||
          !onThisCourt ||
          event.score.status !== knownStatuses.current.get(event.matchId)
        ) {
          void reloadQueue.current();
        }
      }),
    [api, courtId, keep, realtime, tournamentId],
  );
  useEffect(
    () => realtime.onReconnect(() => void reloadQueue.current()),
    [realtime],
  );

  // Same device: the scorer's own screen, ahead of the server and working offline.
  useEffect(
    () =>
      subscribeLocalScore((message) => {
        if (message.view.courtId !== courtId) return;
        setLocal({ view: message.view, at: message.sentAt });
        setLastUpdate(message.sentAt);
      }),
    [courtId],
  );

  // Polling: rare while realtime works, quick while it does not.
  const socketDown = realtime.status !== "connected";
  useEffect(() => {
    const timer = setInterval(
      () => {
        void reloadQueue.current();
        if (playingId !== null) {
          void scorerApi
            .get(api, playingId)
            .then((match) => keep(match.id, fromMatch(match)))
            .catch(() => undefined);
        }
      },
      socketDown ? POLL_DISCONNECTED_MS : POLL_CONNECTED_MS,
    );
    return () => clearInterval(timer);
  }, [api, keep, playingId, socketDown]);
  // Only the "is the scorer still talking" checks need a clock, and they work in minutes
  // and seconds: the match clock ticks by itself, so the board is not redrawn every second.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  // Remember the last match on court (during render, so there is no blank frame), and
  // keep it up with its result once it has finished, until the next one starts.
  if (playing && playing.id !== finished?.id) setFinished(playing);
  const finishedScore = finished ? scores[finished.id] : undefined;
  const result =
    finished && finishedScore?.status === "COMPLETED" ? finished : null;

  const shown = localPlaying ?? playing ?? result;
  const score =
    shown === null
      ? null
      : localFresh && local!.view.id === shown.id
        ? fromMatch(local!.view)
        : (scores[shown.id] ??
          (shown.sets ? fromMatch({ ...shown, sets: shown.sets }) : null));
  const next = upcoming.find((match) => match.id !== shown?.id) ?? null;

  return {
    loading: queue.data === null,
    error: queue.error,
    shown,
    score,
    next,
    connected: !socketDown,
    sameDevice: localFresh,
    lastUpdate,
    now,
  };
}

export function CourtMonitor() {
  const params = useSearchParams();
  const tournamentId = params.get("tournamentId");
  const courtId = params.get("courtId");
  if (!tournamentId) return <CourtPicker />;
  if (params.get("view") === "choose")
    return <CourtPicker tournamentId={tournamentId} />;
  if (!courtId || courtId === "all")
    return <TournamentMonitor key={tournamentId} tournamentId={tournamentId} />;
  return <Scoreboard tournamentId={tournamentId} courtId={courtId} />;
}

function CourtPicker({ tournamentId }: { tournamentId?: string }) {
  const { api } = useAuth();
  const courts = useAdminResource(
    () => scorerApi.courts(api).then((page) => page.data),
    [api],
  );
  const saved = savedScorerCourt();
  const tournaments = courts.data?.filter(
    (item) => !tournamentId || item.id === tournamentId,
  );
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <MonitorPlay aria-hidden="true" className="size-8 text-brand-700" />
          <div>
            <h1 className="text-2xl font-bold text-slate-950">
              Monitor lapangan
            </h1>
            <p className="text-sm text-slate-600">
              Tampilkan semua lapangan sekaligus atau pilih satu lapangan.
            </p>
          </div>
        </div>
        <Link
          href="/communities"
          className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:border-brand-200 hover:bg-brand-50 hover:text-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Komunitas
        </Link>
      </div>
      {!courts.data ? (
        courts.error ? (
          <ErrorState description={errorMessage(courts.error)} />
        ) : (
          <LoadingState label="Memuat lapangan…" />
        )
      ) : tournaments?.length === 0 ? (
        <p className="text-sm text-slate-600">
          Belum ada lapangan yang tersedia.{" "}
          <Link
            href="/monitor/modern"
            className="font-semibold text-brand-700 hover:underline"
          >
            Lihat semua turnamen
          </Link>
        </p>
      ) : (
        tournaments?.map((tournament) => (
          <section key={tournament.id} className="space-y-2">
            <h2 className="font-semibold text-slate-800">{tournament.name}</h2>
            <Link
              href={`/monitor/modern?tournamentId=${tournament.id}`}
              className="flex items-center justify-between gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-4 text-brand-900 transition-colors hover:bg-brand-100"
            >
              <span className="flex items-center gap-3">
                <LayoutGrid aria-hidden="true" className="size-6 shrink-0" />
                <span>
                  <strong className="block">Semua lapangan</strong>
                  <span className="text-sm text-brand-700">
                    Skor semua lapangan aktif dalam satu layar
                  </span>
                </span>
              </span>
              <ArrowUpRight aria-hidden="true" className="size-5 shrink-0" />
            </Link>
            <div className="grid gap-2 sm:grid-cols-2">
              {tournament.courts.map((court) => (
                <Link
                  key={court.id}
                  href={`/monitor/modern?tournamentId=${tournament.id}&courtId=${court.id}`}
                  className={`flex min-h-14 items-center rounded-xl border px-4 font-semibold ${saved?.courtId === court.id ? "border-brand-500 bg-brand-50 text-brand-900" : "border-slate-200 bg-white text-slate-800"}`}
                >
                  {court.name}
                </Link>
              ))}
            </div>
          </section>
        ))
      )}
    </main>
  );
}

/** The size of an element, kept up to date (a default until it has been measured). */
function useElementSize() {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 1920, height: 1080 });
  useEffect(() => {
    if (node === null) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = node;
      if (width === 0 || height === 0) return;
      setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, size] as const;
}

/** Enters full screen, and leaves it again: the same button both ways. */
function FullScreenToggle({ labelled = false, className }: { labelled?: boolean; className?: string }) {
  const { active, toggle } = useFullScreen();
  const Icon = active ? Minimize2 : Maximize2;
  const label = active ? "Keluar dari layar penuh" : "Layar penuh";
  return (
    <button type="button" aria-label={label} title={label} onClick={toggle} className={className}>
      <Icon aria-hidden="true" className={labelled ? "size-4" : undefined} />
      {labelled ? (active ? "Keluar layar penuh" : "Layar penuh") : null}
    </button>
  );
}

export function TournamentMonitor({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const courts = useAdminResource(
    () => scorerApi.courts(api).then((page) => page.data),
    [api],
  );
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [gridRef, gridSize] = useElementSize();
  useWakeLock(true);
  const onVisibility = useCallback((id: string, show: boolean) => {
    setVisible((current) =>
      current[id] === show ? current : { ...current, [id]: show },
    );
  }, []);
  const tournament = courts.data?.find((item) => item.id === tournamentId);
  const count =
    tournament?.courts.filter((court) => visible[court.id] !== false).length ??
    0;
  // Each board keeps its 16:9 shape: split the screen the way that leaves them biggest.
  const strips = stacksAsStrips(count, gridSize.width, gridSize.height);
  const columns = strips ? 1 : bestColumns(count, gridSize.width, gridSize.height);
  return (
    <main className="tvb-wall">
      <header className="tvb-wall-header flex flex-wrap items-center justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/monitor/modern"
            aria-label="Kembali ke monitor"
            className="rounded-xl border border-white/10 p-2 text-slate-300 opacity-40 hover:bg-white/10 hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <ArrowLeft className="size-4" />
          </Link>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-brand-300">
              Live scoreboard
            </p>
            <h1 className="break-words text-base font-bold leading-tight">
              {tournament?.name ?? "Semua lapangan"}
            </h1>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-400">
            {count} layar pertandingan
          </span>
          <FullScreenToggle
            labelled
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-sm font-semibold opacity-40 hover:bg-white/10 hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-brand-400"
          />
        </div>
      </header>
      {!courts.data ? (
        courts.error ? (
          <ErrorState description={errorMessage(courts.error)} />
        ) : (
          <LoadingState label="Memuat lapangan…" />
        )
      ) : !tournament ? (
        <p role="status" className="m-auto text-slate-300">
          Turnamen tidak tersedia untuk akun ini.
        </p>
      ) : (
        <>
          {count === 0 ? (
            <div
              role="status"
              className="m-auto max-w-lg space-y-3 py-20 text-center"
            >
              <MonitorPlay
                aria-hidden="true"
                className="mx-auto size-12 text-brand-400"
              />
              <h2 className="text-2xl font-bold">Menunggu pertandingan</h2>
              <p className="text-slate-400">
                Skor akan muncul otomatis saat wasit memulai pertandingan di
                salah satu lapangan.
              </p>
            </div>
          ) : null}
          <div
            ref={gridRef}
            aria-label="Semua lapangan"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gridAutoRows: "minmax(0, 1fr)",
            }}
            className={count === 0 ? "hidden" : "tvb-grid"}
          >
            {tournament.courts.map((court) => (
              <Scoreboard
                key={court.id}
                tournamentId={tournamentId}
                courtId={court.id}
                courtLabel={court.name}
                embedded
                strip={strips}
                onVisibility={onVisibility}
              />
            ))}
          </div>
        </>
      )}
    </main>
  );
}

/**
 * One court's board: the match on court (or what comes next), drawn like the TV-browser
 * page. Full screen on its own; one cell of the grid when `embedded` (all courts).
 */
export function Scoreboard({
  tournamentId,
  courtId,
  courtLabel,
  embedded = false,
  strip = false,
  onVisibility,
}: {
  tournamentId: string;
  courtId: string;
  courtLabel?: string;
  embedded?: boolean;
  /** One of three courts stacked over the full width. */
  strip?: boolean;
  onVisibility?: (id: string, show: boolean) => void;
}) {
  const monitor = useCourtMonitor(tournamentId, courtId);
  useWakeLock(!embedded);
  const { shown, score, next } = monitor;
  const visible = monitor.loading || !!monitor.error || !!shown;
  useEffect(() => {
    onVisibility?.(courtId, visible);
  }, [courtId, onVisibility, visible]);
  // A court on its own, with nothing on: the waiting screen with the logos.
  const waiting = !embedded && !monitor.loading && !shown;
  const waitingInfo = useWaitingScreen(tournamentId, courtId, waiting);
  if (embedded && !visible) return null;

  if (monitor.loading)
    return (
      <div className="flex h-full min-h-40 flex-col justify-center rounded-2xl bg-slate-900 p-5">
        {courtLabel ? <p className="mb-3 font-semibold">{courtLabel}</p> : null}
        {monitor.error ? (
          <ErrorState description={errorMessage(monitor.error)} />
        ) : (
          <LoadingState label="Menyambungkan ke lapangan…" />
        )}
      </div>
    );

  const courtName =
    courtLabel ??
    waitingInfo.courtName ??
    shown?.context.court?.name ??
    next?.context.court?.name ??
    "Lapangan";
  const stale =
    monitor.lastUpdate !== null &&
    monitor.now - monitor.lastUpdate > 60_000 &&
    score?.status === "IN_PROGRESS";
  const connection: BoardConnection = monitor.sameDevice
    ? "device"
    : monitor.connected
      ? "live"
      : "down";
  const tools = embedded ? (
    <Link
      href={`/monitor/modern?tournamentId=${tournamentId}&courtId=${courtId}`}
      aria-label={`Buka monitor ${courtName}`}
    >
      <ArrowUpRight aria-hidden="true" />
    </Link>
  ) : (
    <>
      <Link
        href={`/monitor/modern?tournamentId=${tournamentId}`}
        aria-label="Semua lapangan"
        title="Semua lapangan"
      >
        <LayoutGrid aria-hidden="true" />
      </Link>
      {/* A plain page for TV browsers this one does not run on (LG webOS and the like). */}
      <a
        href={`/monitor/tv?tournamentId=${tournamentId}&courtId=${courtId}`}
        title="Versi ringan untuk browser TV (LG webOS, dll.)"
      >
        Versi TV
      </a>
      <FullScreenToggle />
    </>
  );
  const board = (
    <TvBoard
      courtName={courtName}
      shown={shown}
      score={score}
      next={next}
      connection={connection}
      staleMinutes={stale ? Math.round((monitor.now - monitor.lastUpdate!) / 60_000) : null}
      tools={tools}
      strip={strip}
      waiting={waiting ? <WaitingScreen info={waitingInfo} courtName={courtName} next={next} /> : null}
      className={embedded ? "rounded-sm outline outline-1 outline-slate-800" : undefined}
    />
  );
  return embedded ? board : <main className="tvb-screen">{board}</main>;
}
