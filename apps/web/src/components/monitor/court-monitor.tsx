"use client";

import type {
  RealtimeMatchScore,
  ScorerMatch,
  ScorerMatchSummary,
  ServiceState,
} from "@tournament/contracts";
import {
  ArrowLeft,
  ArrowUpRight,
  LayoutGrid,
  Maximize2,
  MonitorPlay,
  Wifi,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { useWakeLock } from "@/hooks/use-wake-lock";
import { savedScorerCourt, scorerApi } from "@/lib/api/scorer";
import { subscribeLocalScore } from "@/lib/scorer/local-channel";
import { Shuttlecock } from "@/components/public/court-art";
import { MatchClock } from "@/components/match-clock";

/** What the board needs of a match's score, from whichever source is newest. */
export interface BoardScore {
  revision: number;
  status: ScorerMatch["status"];
  homeSetsWon: number;
  awaySetsWon: number;
  winnerTeamId: string | null;
  /** For the match clock; events do not carry it, so it is kept from the last full read. */
  startedAt?: string | null;
  completedAt?: string | null;
  sets: {
    setNumber: number;
    homeScore: number;
    awayScore: number;
    status: string;
    serviceState?: ServiceState | null;
  }[];
}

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
        if (event.score)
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
    [courtId, keep, realtime, tournamentId],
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
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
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
            href="/monitor"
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
              href={`/monitor?tournamentId=${tournament.id}`}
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
                  href={`/monitor?tournamentId=${tournament.id}&courtId=${court.id}`}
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

export function TournamentMonitor({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const courts = useAdminResource(
    () => scorerApi.courts(api).then((page) => page.data),
    [api],
  );
  const [visible, setVisible] = useState<Record<string, boolean>>({});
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
  return (
    <main className="flex min-h-dvh flex-col gap-4 bg-slate-950 p-3 text-white sm:p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/monitor"
            aria-label="Kembali ke monitor"
            className="rounded-xl border border-white/10 p-2.5 text-slate-300 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <ArrowLeft className="size-5" />
          </Link>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-brand-300">
              Live scoreboard
            </p>
            <h1 className="break-words text-lg font-bold sm:text-xl">
              {tournament?.name ?? "Semua lapangan"}
            </h1>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-400">
            {count} layar pertandingan
          </span>
          <button
            type="button"
            onClick={() =>
              void document.documentElement
                .requestFullscreen?.()
                .catch(() => undefined)
            }
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2.5 text-sm font-semibold hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <Maximize2 aria-hidden="true" className="size-4" /> Layar penuh
          </button>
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
            aria-label="Semua lapangan"
            className={
              count === 0
                ? "hidden"
                : `grid min-w-0 flex-1 auto-rows-fr gap-3 sm:gap-4 ${count > 1 ? "md:grid-cols-2" : "grid-cols-1"} ${count > 4 ? "xl:grid-cols-3" : ""}`
            }
          >
            {tournament.courts.map((court) => (
              <Scoreboard
                key={court.id}
                tournamentId={tournamentId}
                courtId={court.id}
                courtLabel={court.name}
                embedded
                dense={count > 2}
                onVisibility={onVisibility}
              />
            ))}
          </div>
        </>
      )}
    </main>
  );
}

export function Scoreboard({
  tournamentId,
  courtId,
  courtLabel,
  embedded = false,
  dense = false,
  onVisibility,
}: {
  tournamentId: string;
  courtId: string;
  courtLabel?: string;
  embedded?: boolean;
  dense?: boolean;
  onVisibility?: (id: string, show: boolean) => void;
}) {
  const monitor = useCourtMonitor(tournamentId, courtId);
  useWakeLock(!embedded);
  const { shown, score, next } = monitor;
  const visible = monitor.loading || !!monitor.error || !!shown;
  useEffect(() => {
    onVisibility?.(courtId, visible);
  }, [courtId, onVisibility, visible]);
  if (embedded && !visible) return null;

  if (monitor.loading)
    return (
      <div className="rounded-2xl bg-slate-900 p-5">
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
    shown?.context.court?.name ??
    next?.context.court?.name ??
    "Lapangan";
  const active =
    score?.sets.find((set) => set.status === "IN_PROGRESS") ??
    score?.sets.at(-1) ??
    null;
  const finished = score?.status === "COMPLETED";
  // The last game is over (between games, or the match is won): its points stay up big.
  const gameOver = active !== null && active.status === "COMPLETED";
  const stale =
    monitor.lastUpdate !== null &&
    monitor.now - monitor.lastUpdate > 60_000 &&
    score?.status === "IN_PROGRESS";
  const Container = embedded ? "section" : "main";

  return (
    <Container
      aria-label={embedded ? courtName : undefined}
      style={embedded ? { containerType: "inline-size" } : undefined}
      className={
        embedded
          ? `flex ${dense ? "min-h-[18rem]" : "min-h-[22rem]"} min-w-0 flex-col overflow-hidden rounded-3xl border border-white/10 bg-slate-900 p-4 text-white shadow-xl`
          : "flex min-h-screen flex-col bg-slate-950 p-4 text-white sm:p-8"
      }
    >
      <header
        className={
          embedded
            ? "flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3 text-xs text-slate-400"
            : "flex items-center justify-between gap-4 text-sm text-slate-300 sm:text-lg"
        }
      >
        <p className="font-semibold text-white">{courtName}</p>
        <p className="truncate">
          {shown
            ? `${shown.context.category.name} · ${shown.roundLabel}${shown.matchNumber ? ` · #${shown.matchNumber}` : ""}`
            : ""}
        </p>
        {shown && score ? <MatchClock startedAt={score.startedAt} endedAt={score.completedAt} className={embedded ? "text-xs text-slate-300" : "text-base text-slate-200 sm:text-2xl"} /> : null}
        <div className="flex items-center gap-3">
          {!embedded ? (
            <Link
              href={`/monitor?tournamentId=${tournamentId}`}
              aria-label="Semua lapangan"
              title="Semua lapangan"
              className="rounded-lg p-2 hover:bg-white/10"
            >
              <LayoutGrid className="size-5" />
            </Link>
          ) : null}
          {!embedded ? (
            // A plain page for TV browsers this one does not run on (LG webOS and the like).
            <a
              href={`/monitor/tv?tournamentId=${tournamentId}&courtId=${courtId}`}
              title="Versi ringan untuk browser TV (LG webOS, dll.)"
              className="rounded-lg px-2 py-1 text-sm hover:bg-white/10"
            >
              Versi TV
            </a>
          ) : null}
          <span
            className={`inline-flex items-center gap-1.5 ${monitor.connected || monitor.sameDevice ? "text-emerald-400" : "text-amber-400"}`}
          >
            {monitor.connected || monitor.sameDevice ? (
              <Wifi className="size-4" />
            ) : (
              <WifiOff className="size-4" />
            )}
            {monitor.sameDevice
              ? "Langsung dari HP wasit"
              : monitor.connected
                ? "Tersambung"
                : "Menyambung ulang…"}
          </span>
          {embedded ? (
            <Link
              href={`/monitor?tournamentId=${tournamentId}&courtId=${courtId}`}
              aria-label={`Buka monitor ${courtName}`}
              className="rounded-lg p-2 hover:bg-white/10"
            >
              <ArrowUpRight className="size-4" />
            </Link>
          ) : (
            <button
              type="button"
              aria-label="Layar penuh"
              className="rounded-lg p-2 hover:bg-white/10"
              onClick={() =>
                void document.documentElement
                  .requestFullscreen?.()
                  .catch(() => undefined)
              }
            >
              <Maximize2 className="size-5" />
            </button>
          )}
        </div>
      </header>

      {shown && score ? (
        <section
          aria-label="Skor"
          className={
            embedded
              ? "flex flex-1 flex-col justify-center gap-2 py-3"
              : "flex flex-1 flex-col justify-center gap-6 py-6"
          }
        >
          {[
            {
              side: "home" as const,
              team: shown.context.homeTeam,
              games: score.homeSetsWon,
              id: shown.homeTeamId,
            },
            {
              side: "away" as const,
              team: shown.context.awayTeam,
              games: score.awaySetsWon,
              id: shown.awayTeamId,
            },
          ].map((row) => {
            const points = active
              ? row.side === "home"
                ? active.homeScore
                : active.awayScore
              : 0;
            const won =
              finished &&
              score.winnerTeamId !== null &&
              score.winnerTeamId === row.id;
            return (
              <div
                key={row.side}
                className={`grid items-center rounded-2xl ${embedded ? "grid-cols-[minmax(0,1fr)_auto] gap-2 px-3 py-2" : "grid-cols-[minmax(0,1fr)_auto_auto] gap-4 px-4 py-3 sm:gap-8 sm:px-8"} ${won ? "bg-brand-700/40 ring-1 ring-brand-400/40" : "bg-white/5"}`}
              >
                <div
                  className={
                    embedded
                      ? "min-w-0 space-y-1 text-[clamp(1rem,3cqw,2.75rem)] font-bold leading-tight"
                      : "min-w-0 space-y-1 text-2xl font-bold leading-tight sm:text-5xl"
                  }
                >
                  {(shown.context.players?.[row.side]?.length
                    ? shown.context.players[row.side]
                    : [row.team?.displayName ?? "Belum ditentukan"]
                  ).map((name, index) => (
                    <p key={index} className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 break-words">{name}</span>
                      {!finished &&
                      shown.context.players?.[row.side]?.[index] &&
                      active?.serviceState?.side === row.side.toUpperCase() &&
                      active.serviceState.playerIndex === index ? (
                        <span
                          aria-label={`${name} sedang servis`}
                          className="shrink-0 text-amber-300"
                        >
                          <Shuttlecock
                            className={
                              embedded ? "size-5" : "size-6 sm:size-10"
                            }
                          />
                        </span>
                      ) : null}
                    </p>
                  ))}
                  {/* The club, small: it identifies the side without competing with the score. */}
                  {shown.context.clubs?.[row.side]?.length ? (
                    <p
                      data-club={row.side}
                      title={shown.context.clubs[row.side].join(" · ")}
                      className={
                        embedded
                          ? "truncate text-[clamp(0.6rem,1.6cqw,1rem)] font-medium leading-tight text-slate-400"
                          : "truncate text-sm font-medium leading-tight text-slate-400 sm:text-2xl"
                      }
                    >
                      {shown.context.clubs[row.side].join(" · ")}
                    </p>
                  ) : null}
                </div>
                <div
                  className={
                    embedded
                      ? "col-start-1 row-start-2 flex flex-wrap gap-2 text-xs tabular-nums text-slate-400"
                      : "flex gap-2 text-xl tabular-nums text-slate-400 sm:text-4xl"
                  }
                >
                  {score.sets
                    .filter((set) => set !== active)
                    .map((set) => (
                      <span
                        key={set.setNumber}
                        className="min-w-[2ch] text-center"
                      >
                        {embedded ? `G${set.setNumber}: ` : ""}
                        {row.side === "home" ? set.homeScore : set.awayScore}
                      </span>
                    ))}
                </div>
                <p
                  aria-label={`Poin ${row.team?.displayName ?? ""}`}
                  className={
                    embedded
                      ? `col-start-2 row-span-2 row-start-1 min-w-[2ch] text-right ${dense ? "text-[clamp(3rem,min(13cqw,9dvh),7rem)]" : "text-[clamp(3.5rem,13cqw,10rem)]"} font-black leading-none tracking-tight tabular-nums`
                      : "min-w-[2ch] text-right text-7xl font-black tabular-nums sm:text-[11rem] sm:leading-none"
                  }
                >
                  {points}
                </p>
              </div>
            );
          })}
          <p
            role="status"
            className={`text-center ${embedded ? "text-sm" : "text-lg sm:text-2xl"} ${gameOver ? "font-bold text-amber-300" : embedded ? "font-medium text-brand-200" : "text-slate-300"}`}
          >
            {finished
              ? `Pertandingan selesai · gim ${score.homeSetsWon}–${score.awaySetsWon}`
              : gameOver
                ? `Gim ${active.setNumber} selesai · gim ${score.homeSetsWon}–${score.awaySetsWon}`
                : active
                  ? `Gim ${active.setNumber} · gim ${score.homeSetsWon}–${score.awaySetsWon}`
                  : "Menunggu gim dimulai"}
          </p>
          {stale ? (
            <p role="status" className="text-center text-sm text-amber-300">
              Skor terakhir masuk{" "}
              {Math.round((monitor.now - monitor.lastUpdate!) / 60_000)} menit
              lalu · menunggu sinkron dari HP wasit
            </p>
          ) : null}
        </section>
      ) : (
        <section className="flex flex-1 items-center justify-center">
          <p className="text-center text-2xl text-slate-300 sm:text-4xl">
            Belum ada pertandingan berlangsung di lapangan ini
          </p>
        </section>
      )}

      <footer
        className={
          embedded
            ? "rounded-xl border border-white/5 bg-slate-950/50 px-3 py-3 text-sm"
            : "rounded-2xl bg-white/5 px-4 py-4 text-lg sm:px-6 sm:py-5 sm:text-3xl"
        }
      >
        {next ? (
          <p className="line-clamp-2 break-words leading-snug">
            <span
              className={
                next.calledAt
                  ? "font-semibold text-amber-300"
                  : "text-slate-400"
              }
            >
              {next.calledAt ? "Dipanggil" : "Berikutnya"}
              {next.matchNumber ? ` · #${next.matchNumber}` : ""}:{" "}
            </span>
            <span className="font-semibold">
              {next.context.homeTeam?.displayName ?? "Belum ditentukan"}
            </span>
            <span className="text-slate-400"> vs </span>
            <span className="font-semibold">
              {next.context.awayTeam?.displayName ?? "Belum ditentukan"}
            </span>
            <span className="text-slate-400">
              {" · "}
              {next.context.category.name}
              {next.scheduledAt
                ? ` · ${new Date(next.scheduledAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}`
                : ""}
            </span>
          </p>
        ) : (
          <p className="text-slate-400">
            Tidak ada pertandingan berikutnya di lapangan ini.
          </p>
        )}
      </footer>
    </Container>
  );
}
