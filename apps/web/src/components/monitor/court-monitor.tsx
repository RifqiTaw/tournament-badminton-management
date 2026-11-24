"use client";

import type { RealtimeMatchScore, ScorerMatch, ScorerMatchSummary, ServiceState } from "@tournament/contracts";
import { Maximize2, MonitorPlay, Wifi, WifiOff } from "lucide-react";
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

/** What the board needs of a match's score, from whichever source is newest. */
export interface BoardScore {
  revision: number;
  status: ScorerMatch["status"];
  homeSetsWon: number;
  awaySetsWon: number;
  winnerTeamId: string | null;
  sets: { setNumber: number; homeScore: number; awayScore: number; status: string; serviceState?: ServiceState | null }[];
}

/** While the scorer's screen on this device keeps talking, it is ahead of the server. */
const LOCAL_FRESH_MS = 15_000;
const POLL_CONNECTED_MS = 30_000;
const POLL_DISCONNECTED_MS = 4_000;

const fromMatch = (match: Pick<ScorerMatch, "revision" | "status" | "homeSetsWon" | "awaySetsWon" | "winnerTeamId" | "sets">): BoardScore => ({
  revision: match.revision,
  status: match.status,
  homeSetsWon: match.homeSetsWon,
  awaySetsWon: match.awaySetsWon,
  winnerTeamId: match.winnerTeamId,
  sets: match.sets.map(({ setNumber, homeScore, awayScore, status, serviceState }) => ({ setNumber, homeScore, awayScore, status, serviceState })),
});

const fromEvent = (revision: number, score: RealtimeMatchScore): BoardScore => ({ revision, ...score });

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
  const [local, setLocal] = useState<{ view: ScorerMatch; at: number } | null>(null);
  // The last match seen on court; its result stays up until the next one starts.
  const [finished, setFinished] = useState<ScorerMatchSummary | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const items = queue.data ?? [];
  const playing = items.find((match) => match.status === "IN_PROGRESS") ?? null;
  const upcoming = items.filter((match) => match.status !== "IN_PROGRESS");
  const localFresh = local !== null && now - local.at < LOCAL_FRESH_MS && local.view.courtId === courtId;
  const localPlaying = localFresh && local!.view.status === "IN_PROGRESS" ? local!.view : null;

  const knownIds = useRef(new Set<string>());
  knownIds.current = new Set([...items.map((match) => match.id), ...(finished ? [finished.id] : [])]);
  const reloadQueue = useRef(queue.reload);
  reloadQueue.current = queue.reload;

  /** Keeps a score only if it is newer than what is already shown. */
  const keep = useCallback((matchId: string, score: BoardScore) => {
    setScores((current) => {
      const known = current[matchId];
      return known && known.revision > score.revision ? current : { ...current, [matchId]: score };
    });
    setLastUpdate(Date.now());
  }, []);

  // Seed the playing match's games once (the queue lists matches, not their games).
  const playingId = playing?.id ?? null;
  useEffect(() => {
    if (playingId === null) return;
    let cancelled = false;
    void scorerApi.get(api, playingId).then((match) => {
      if (!cancelled) keep(match.id, fromMatch(match));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [api, keep, playingId]);

  // Realtime: the event carries the score, so apply it straight away.
  useEffect(() => realtime.subscribe({ scope: "TOURNAMENT", id: tournamentId }, (event) => {
    if (event.type !== "match.changed") return;
    const onThisCourt = event.score?.courtId === courtId;
    if (!onThisCourt && !knownIds.current.has(event.matchId)) return;
    if (event.score) keep(event.matchId, fromEvent(event.revision, event.score));
    // A start, a finish or a move changes what this court plays: list it again.
    void reloadQueue.current();
  }), [courtId, keep, realtime, tournamentId]);
  useEffect(() => realtime.onReconnect(() => void reloadQueue.current()), [realtime]);

  // Same device: the scorer's own screen, ahead of the server and working offline.
  useEffect(() => subscribeLocalScore((message) => {
    if (message.view.courtId !== courtId) return;
    setLocal({ view: message.view, at: message.sentAt });
    setLastUpdate(message.sentAt);
  }), [courtId]);

  // Polling: rare while realtime works, quick while it does not.
  const socketDown = realtime.status !== "connected";
  useEffect(() => {
    const timer = setInterval(() => {
      void reloadQueue.current();
      if (playingId !== null) {
        void scorerApi.get(api, playingId).then((match) => keep(match.id, fromMatch(match))).catch(() => undefined);
      }
    }, socketDown ? POLL_DISCONNECTED_MS : POLL_CONNECTED_MS);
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
  const result = finished && finishedScore?.status === "COMPLETED" ? finished : null;

  const shown = localPlaying ?? playing ?? result;
  const score = shown === null
    ? null
    : localFresh && local!.view.id === shown.id
      ? fromMatch(local!.view)
      : scores[shown.id] ?? (shown.sets ? fromMatch({ ...shown, sets: shown.sets }) : null);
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
  if (!tournamentId || !courtId) return <CourtPicker />;
  return <Scoreboard tournamentId={tournamentId} courtId={courtId} />;
}

function CourtPicker() {
  const { api } = useAuth();
  const courts = useAdminResource(() => scorerApi.courts(api).then((page) => page.data), [api]);
  const saved = savedScorerCourt();
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <div className="flex items-center gap-3">
        <MonitorPlay aria-hidden="true" className="size-8 text-brand-700" />
        <div>
          <h1 className="text-2xl font-bold text-slate-950">Monitor lapangan</h1>
          <p className="text-sm text-slate-600">Pilih lapangan yang ditampilkan di layar ini.</p>
        </div>
      </div>
      {!courts.data ? (
        courts.error ? <ErrorState description={errorMessage(courts.error)} /> : <LoadingState label="Memuat lapangan…" />
      ) : (
        courts.data.map((tournament) => (
          <section key={tournament.id} className="space-y-2">
            <h2 className="font-semibold text-slate-800">{tournament.name}</h2>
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

export function Scoreboard({ tournamentId, courtId }: { tournamentId: string; courtId: string }) {
  const monitor = useCourtMonitor(tournamentId, courtId);
  useWakeLock(true);
  const { shown, score, next } = monitor;

  if (monitor.loading)
    return monitor.error ? <ErrorState description={errorMessage(monitor.error)} /> : <LoadingState label="Menyambungkan ke lapangan…" />;

  const courtName = shown?.context.court?.name ?? next?.context.court?.name ?? "Lapangan";
  const active = score?.sets.find((set) => set.status === "IN_PROGRESS") ?? score?.sets.at(-1) ?? null;
  const finished = score?.status === "COMPLETED";
  const stale = monitor.lastUpdate !== null && monitor.now - monitor.lastUpdate > 60_000 && score?.status === "IN_PROGRESS";

  return (
    <main className="flex min-h-screen flex-col bg-slate-950 p-4 text-white sm:p-8">
      <header className="flex items-center justify-between gap-4 text-sm text-slate-300 sm:text-lg">
        <p className="font-semibold text-white">{courtName}</p>
        <p className="truncate">
          {shown ? `${shown.context.category.name} · ${shown.roundLabel}${shown.matchNumber ? ` · #${shown.matchNumber}` : ""}` : ""}
        </p>
        <div className="flex items-center gap-3">
          <span className={`inline-flex items-center gap-1.5 ${monitor.connected || monitor.sameDevice ? "text-emerald-400" : "text-amber-400"}`}>
            {monitor.connected || monitor.sameDevice ? <Wifi className="size-4" /> : <WifiOff className="size-4" />}
            {monitor.sameDevice ? "Langsung dari HP wasit" : monitor.connected ? "Tersambung" : "Menyambung ulang…"}
          </span>
          <button
            type="button"
            aria-label="Layar penuh"
            className="rounded-lg p-2 hover:bg-white/10"
            onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)}
          >
            <Maximize2 className="size-5" />
          </button>
        </div>
      </header>

      {shown && score ? (
        <section aria-label="Skor" className="flex flex-1 flex-col justify-center gap-6 py-6">
          {[
            { side: "home" as const, team: shown.context.homeTeam, games: score.homeSetsWon, id: shown.homeTeamId },
            { side: "away" as const, team: shown.context.awayTeam, games: score.awaySetsWon, id: shown.awayTeamId },
          ].map((row) => {
            const points = active ? (row.side === "home" ? active.homeScore : active.awayScore) : 0;
            const won = finished && score.winnerTeamId !== null && score.winnerTeamId === row.id;
            return (
              <div key={row.side} className={`grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 rounded-3xl px-4 py-3 sm:gap-8 sm:px-8 ${won ? "bg-brand-700/40" : "bg-white/5"}`}>
                <div className="min-w-0 space-y-1 text-2xl font-bold leading-tight sm:text-5xl">
                  {(shown.context.players?.[row.side]?.length ? shown.context.players[row.side] : [row.team?.displayName ?? "Belum ditentukan"]).map((name, index) => (
                    <p key={index} className="flex items-center gap-2 break-words">{name}
                      {!finished && shown.context.players?.[row.side]?.[index] && active?.serviceState?.side === row.side.toUpperCase() && active.serviceState.playerIndex === index ? <span aria-label={`${name} sedang servis`} className="text-amber-300"><Shuttlecock className="size-6 sm:size-10" /></span> : null}
                    </p>
                  ))}
                </div>
                <div className="flex gap-2 text-xl tabular-nums text-slate-400 sm:text-4xl">
                  {score.sets.filter((set) => set !== active || finished).map((set) => (
                    <span key={set.setNumber} className="min-w-[2ch] text-center">{row.side === "home" ? set.homeScore : set.awayScore}</span>
                  ))}
                </div>
                <p aria-label={`Poin ${row.team?.displayName ?? ""}`} className="min-w-[2ch] text-right text-7xl font-black tabular-nums sm:text-[11rem] sm:leading-none">
                  {finished ? row.games : points}
                </p>
              </div>
            );
          })}
          <p className="text-center text-lg text-slate-300 sm:text-2xl">
            {finished
              ? "Pertandingan selesai"
              : active
                ? `Gim ${active.setNumber} · gim ${score.homeSetsWon}–${score.awaySetsWon}`
                : "Menunggu gim dimulai"}
          </p>
          {stale ? (
            <p role="status" className="text-center text-sm text-amber-300">
              Skor terakhir masuk {Math.round((monitor.now - monitor.lastUpdate!) / 60_000)} menit lalu · menunggu sinkron dari HP wasit
            </p>
          ) : null}
        </section>
      ) : (
        <section className="flex flex-1 items-center justify-center">
          <p className="text-center text-2xl text-slate-300 sm:text-4xl">Belum ada pertandingan berlangsung di lapangan ini</p>
        </section>
      )}

      <footer className="rounded-2xl bg-white/5 px-4 py-3 text-base sm:px-6 sm:text-2xl">
        {next ? (
          <p className="truncate">
            <span className={next.calledAt ? "font-semibold text-amber-300" : "text-slate-400"}>
              {next.calledAt ? "Dipanggil" : "Berikutnya"}{next.matchNumber ? ` · #${next.matchNumber}` : ""}:{" "}
            </span>
            <span className="font-semibold">{next.context.homeTeam?.displayName ?? "Belum ditentukan"}</span>
            <span className="text-slate-400"> vs </span>
            <span className="font-semibold">{next.context.awayTeam?.displayName ?? "Belum ditentukan"}</span>
            <span className="text-slate-400">
              {" · "}{next.context.category.name}
              {next.scheduledAt
                ? ` · ${new Date(next.scheduledAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}`
                : ""}
            </span>
          </p>
        ) : (
          <p className="text-slate-400">Tidak ada pertandingan berikutnya di lapangan ini.</p>
        )}
      </footer>
    </main>
  );
}
