"use client";

import type { ScorerMatch } from "@tournament/contracts";
import { ArrowLeft, ArrowLeftRight, ArrowRight, CheckCircle2, CloudOff, Loader2, MapPin, RefreshCw, Smartphone, Trophy, Wifi, WifiOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { classifyLiveError, useOnline, type LiveProblem } from "@/hooks/use-live-matches";
import { useSidesFlipped } from "@/hooks/use-sides-flipped";
import { useRallyLog } from "@/hooks/use-rally-log";
import { storedScorerView, useScorerSync, type SyncState } from "@/hooks/use-scorer-sync";
import { useWakeLock } from "@/hooks/use-wake-lock";

import { RelayPanel } from "@/components/relay-panel";
import { errorMessage, Feedback } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { RubberContext } from "@/components/scorer/rubber-context";
import { IncidentPanel, SuspensionBanner, suspensionOf } from "@/components/scorer/incident-panel";
import { OpeningScript } from "@/components/scorer/intro-script";
import { LiveSet } from "@/components/scorer/live-set";
import { MatchClock, formatDuration } from "@/components/match-clock";
import { RallyStrip } from "@/components/scorer/rally-strip";
import { FullScreenButton } from "@/components/scorer/full-screen-button";
import { RefereeCallButton } from "@/components/scorer/referee-call-button";
import { RestCountdown } from "@/components/scorer/rest-countdown";
import { ShuttleCounter } from "@/components/scorer/shuttle-counter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { ApiClientError, ApiNetworkError } from "@/lib/api/client";
import { scorerApi, scorerDeviceId } from "@/lib/api/scorer";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";
import { BETWEEN_GAMES_SECONDS, endChanges } from "@/lib/scorer/ends";
import { setWinner } from "@/lib/scorer/local-rules";

const REALTIME_LABEL = {
  connected: "tersambung",
  disconnected: "terputus",
} as const;

const NOT_SAVED: Record<LiveProblem, string> = {
  offline: "Belum tersimpan: HP ini tidak tersambung ke internet.",
  unreachable: "Belum tersimpan: server tidak bisa dihubungi (koneksi lambat atau terputus).",
  server: "Belum tersimpan: server sedang bermasalah.",
  "rate-limited": "Belum tersimpan: server sedang sibuk. Tunggu beberapa detik lalu coba lagi.",
  // Only public viewers are ever paused; the scorer's own routes never are.
  paused: "Belum tersimpan: server sedang bermasalah.",
  disconnected: "Belum tersimpan.",
};

function teamName(match: ScorerMatch, teamId: string | null) {
  if (teamId === match.homeTeamId)
    return match.context.homeTeam?.displayName ?? "Kandang";
  if (teamId === match.awayTeamId)
    return match.context.awayTeam?.displayName ?? "Tamu";
  return "Belum ditentukan";
}

export function ScorerMatchView({ matchId }: { matchId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(
    // On a bad connection a reload carries on from the scores this phone still holds.
    // Offline, it opens on the last score this phone saw.
    () => scorerApi.get(api, matchId).catch((cause: unknown) => {
      const stored = storedScorerView(matchId, { includeSynced: cause instanceof ApiNetworkError });
      if (stored !== null) return stored;
      throw cause;
    }),
    [api, matchId],
  );
  const realtime = useRealtime();
  useRealtimeInvalidation(
    { scope: "MATCH", id: matchId },
    () => {
      void resource.reload();
    },
    resource.data?.revision,
  );
  // A rubber's screen also shows how its tie stands. A scorer can only join rooms of
  // matches they score, so the tie's room is joined when allowed and quietly skipped
  // when not; either way the rubber's own events keep this screen correct.
  useRealtimeInvalidation(
    resource.data?.context.tie
      ? { scope: "MATCH", id: resource.data.context.tie.id }
      : null,
    () => {
      void resource.reload();
    },
  );
  const online = useOnline();
  // A phone whose screen locked has dropped its socket and missed events: resync on return.
  const reloadRef = useRef(resource.reload);
  reloadRef.current = resource.reload;
  useEffect(() => {
    const resync = () => {
      if (document.visibilityState === "visible") void reloadRef.current();
    };
    document.addEventListener("visibilitychange", resync);
    window.addEventListener("online", resync);
    return () => {
      document.removeEventListener("visibilitychange", resync);
      window.removeEventListener("online", resync);
    };
  }, []);
  const [pending, setPending] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [flippedByHand, flipSides] = useSidesFlipped(matchId);
  const locked = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Points land on this phone at once and reach the server in the background.
  const sync = useScorerSync(resource.data, async () => {
    const fresh = await scorerApi.get(api, matchId);
    resource.setData(fresh);
    return fresh;
  });
  // For the printed scoresheet only; it watches and never touches the score.
  useRallyLog(sync.record);
  useWakeLock(sync.view?.status === "IN_PROGRESS");

  async function mutate(
    operation: (match: ScorerMatch) => Promise<ScorerMatch>,
    success: string,
  ) {
    if (locked.current || resource.data === null) return;
    locked.current = true;
    setPending(true);
    setNotice(null);
    setFailure(null);
    try {
      const updated = await operation(resource.data);
      if (updated.status !== resource.data.status ||
        updated.sets.find((set) => set.status === "IN_PROGRESS")?.setNumber !==
        resource.data.sets.find((set) => set.status === "IN_PROGRESS")?.setNumber) {
        setOptionsOpen(false);
      }
      resource.setData(updated);
      setNotice(success);
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === "MATCH_LOCKED_BY_DEVICE") {
        setFailure(errorMessage(cause));
        try {
          resource.setData(await scorerApi.get(api, matchId));
        } catch {
          // The lock message above already says what to do.
        }
      } else if (cause instanceof ApiClientError && cause.code === "STALE_REVISION") {
        try {
          resource.setData(await scorerApi.get(api, matchId));
          setFailure(
            "Pertandingan ini diubah dari perangkat lain. Skor terbaru sudah dimuat; cek dulu sebelum mencoba lagi.",
          );
        } catch (refreshCause) {
          setFailure(
            `Skor diubah dari tempat lain, tetapi gagal memuat ulang. ${errorMessage(refreshCause)}`,
          );
        }
      } else {
        // Say plainly that the change did not land, and whose problem it is.
        const problem =
          cause instanceof ApiClientError && cause.status < 500 && cause.status !== 429
            ? null
            : classifyLiveError(cause);
        setFailure(problem ? `${NOT_SAVED[problem]} ${errorMessage(cause)}` : errorMessage(cause));
      }
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  async function refetch() {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setFailure(null);
    try {
      resource.setData(await scorerApi.get(api, matchId));
    } catch (cause) {
      setFailure(errorMessage(cause));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  if (resource.data === null && resource.loading)
    return <LoadingState label="Memuat pertandingan…" />;
  if (resource.data === null)
    return (
      <div className="space-y-3">
        <ErrorState
          title="Pertandingan tidak bisa dimuat"
          description={errorMessage(resource.error)}
        />
        <Button onClick={() => void resource.reload()}>Coba lagi</Button>
      </div>
    );

  const serverMatch = resource.data;
  // What this phone shows: the server's state with its own unsent scores applied.
  const match = sync.view ?? serverMatch;
  // Another court phone is scoring this live match: this one only watches until it
  // takes the match over.
  const lockedElsewhere =
    serverMatch.status === "IN_PROGRESS" &&
    !!serverMatch.scorerDeviceId &&
    serverMatch.scorerDeviceId !== scorerDeviceId();
  const offlineNotice = online ? null : (
    <div role="alert" className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">
      <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-semibold">HP ini tidak tersambung ke internet</p>
        <p className="mt-0.5 text-xs">Lanjutkan saja. Skor tetap dicatat di HP ini dan dikirim otomatis begitu tersambung; penonton melihatnya setelah itu.</p>
      </div>
    </div>
  );
  const takeOver = (
    <DeviceLock
      pending={pending}
      onTakeOver={() =>
        void mutate(() => scorerApi.claim(api, matchId), "Pertandingan diambil alih oleh HP ini.")
      }
    />
  );
  if (match.relay)
    return (
      <div data-scoring className="mx-auto min-w-0 max-w-3xl space-y-3">
        {/* The same compact bar as an ordinary match being scored. */}
        <header className="flex items-center justify-between gap-2">
          <Link
            href="/scorer"
            aria-label="Antrean lapangan"
            className="grid size-12 shrink-0 place-items-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-sm active:scale-95"
          >
            <ArrowLeft aria-hidden="true" className="size-5" />
          </Link>
          <div className="min-w-0 flex-1 text-center">
            <p className="truncate text-sm font-bold text-slate-900">
              {match.context.category.name} · {match.roundLabel}
            </p>
            <p className="flex items-center justify-center gap-2 text-xs text-slate-500">
              <span className="truncate">{match.context.court?.name ?? "Lapangan belum ditentukan"}</span>
              {match.status === "IN_PROGRESS" ? <MatchClock startedAt={match.startedAt} className="text-xs" /> : null}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {match.context.court && match.status !== "COMPLETED" && match.status !== "CANCELLED" && !lockedElsewhere ? (
              <RefereeCallButton matchId={match.id} initial={match.context.court.refereeCall} canCall className="size-10 sm:size-11" />
            ) : null}
            <span title={`Live ${REALTIME_LABEL[realtime.status]}`} className={`size-9 place-items-center rounded-full ${realtime.status === "connected" ? "hidden text-emerald-600 sm:grid" : "grid bg-amber-100 text-amber-800"}`}>
              {realtime.status === "connected" ? <Wifi aria-hidden="true" className="size-4" /> : <WifiOff aria-hidden="true" className="size-4" />}
              <span className="sr-only">Live {REALTIME_LABEL[realtime.status]}</span>
            </span>
            <button
              type="button"
              aria-label="Muat ulang"
              disabled={pending}
              onClick={() => void refetch()}
              className="grid size-10 place-items-center rounded-full text-slate-500 active:scale-95 disabled:opacity-40 sm:size-11"
            >
              <RefreshCw aria-hidden="true" className={`size-5 ${pending ? "motion-safe:animate-spin" : ""}`} />
            </button>
            <FullScreenButton />
          </div>
        </header>
        {offlineNotice}
        <Feedback error={failure} success={null} />
        {lockedElsewhere ? takeOver : null}
        {lockedElsewhere ? null : <RelayPanel
          match={match}
          home={match.context.homeTeam?.displayName ?? "Kandang"}
          away={match.context.awayTeam?.displayName ?? "Tamu"}
          pending={pending}
          onCommand={(command, reason) =>
            mutate(
              (current) =>
                scorerApi.relay(api, matchId, {
                  command,
                  expectedRevision: current.revision,
                  ...(reason ? { reason } : {}),
                }),
              "Estafet diperbarui",
            )
          }
        />}
        {(match.status === "IN_PROGRESS" && !lockedElsewhere) || (match.status === "COMPLETED" && match.resultType !== "WALKOVER") ? (
          <ShuttleCounter matchId={match.id} live={match.status === "IN_PROGRESS"} />
        ) : null}
        {match.status === "COMPLETED" || match.status === "CANCELLED" ? <NextMatchButton /> : null}
      </div>
    );
  const activeSet = match.sets.find((set) => set.status === "IN_PROGRESS");
  // Players change ends after each game and midway through the deciding one: the screen
  // follows by itself, and the referee's own flip comes on top.
  const flipped = activeSet
    ? flippedByHand !== (endChanges(activeSet.setNumber, activeSet.homeScore, activeSet.awayScore, match.scoringRules) % 2 === 1)
    : flippedByHand;
  const home =
    match.context.homeTeam?.displayName ?? "Kandang / belum ditentukan";
  const away = match.context.awayTeam?.displayName ?? "Tamu / belum ditentukan";
  const isTerminal =
    match.status === "COMPLETED" || match.status === "CANCELLED";
  const lineupMissing =
    match.kind === "RUBBER" && match.context.lineup === null;
  // A rubber the decided tie no longer needs was never played: it is not a "result", and
  // nobody called it off, so it reads as unplayed rather than cancelled.
  const unplayed =
    match.kind === "RUBBER" &&
    match.status === "CANCELLED" &&
    match.context.tie?.status === "COMPLETED";
  const focus = match.status === "IN_PROGRESS" && activeSet !== undefined && !lockedElsewhere;
  const targetWins = Math.floor(match.scoringRules.bestOf / 2) + 1;
  const canSubmit = !lockedElsewhere && match.status === "IN_PROGRESS" && !activeSet && Math.max(match.homeSetsWon, match.awaySetsWon) >= targetWins;
  const lastCompletedSet = [...match.sets].filter((set) => set.status === "COMPLETED").sort((a, b) => b.setNumber - a.setNumber)[0];
  const canStart = match.status === "SCHEDULED" || match.status === "READY";
  // Play stopped by the referee: no points until it goes on.
  const suspension = match.status === "IN_PROGRESS" && !lockedElsewhere ? suspensionOf(match.incidents) : null;
  // "Panggil referee" while the match is on its court (called, or being played), and the
  // cards and incidents while it is being played.
  const refereeCall = (className: string) =>
    !isTerminal && !lockedElsewhere && (match.context.court || match.status === "IN_PROGRESS") ? (
      <RefereeCallButton matchId={match.id} initial={match.context.court?.refereeCall} canCall={match.context.court !== null} className={className}>
        {match.status === "IN_PROGRESS" ? (close) => (
          <IncidentPanel
            match={match}
            gameRunning={activeSet !== undefined && setWinner(activeSet.setNumber, activeSet.homeScore, activeSet.awayScore, match.scoringRules) === null}
            canDisqualify={canReportOutcome && !pending}
            onRecord={sync.recordIncident}
            onRemove={sync.removeIncident}
            onDisqualify={(side, playerName) =>
              void mutate(
                () =>
                  scorerApi.disqualify(api, matchId, {
                    id: crypto.randomUUID(),
                    side,
                    playerName,
                    setNumber: activeSet?.setNumber ?? null,
                    homeScore: activeSet?.homeScore ?? 0,
                    awayScore: activeSet?.awayScore ?? 0,
                    occurredAt: new Date().toISOString(),
                  }),
                "Diskualifikasi dicatat.",
              )
            }
            onDone={close}
          />
        ) : undefined}
      </RefereeCallButton>
    ) : null;
  // Between two games (or with the match won, waiting for the result to be confirmed).
  const betweenGames = match.status === "IN_PROGRESS" && activeSet === undefined && !lockedElsewhere;
  // A walkover or retirement settles the result on the server, after this phone's scores.
  const canReportOutcome =
    !isTerminal && !lockedElsewhere && sync.pendingCount === 0 && match.homeTeamId !== null && match.awayTeamId !== null;

  return (
    <div data-scoring className="min-w-0 space-y-5">
      {focus ? (
        // Equal side columns keep the swap-sides button in the middle of the header; on a
        // narrow phone with warnings showing, the right side takes what it needs instead.
        <header className="grid grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] items-center gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              href="/scorer"
              aria-label="Antrean lapangan"
              className="grid size-12 shrink-0 place-items-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-sm active:scale-95"
            >
              <ArrowLeft aria-hidden="true" className="size-5" />
            </Link>
            <div className="flex min-w-0 flex-1 flex-col items-center gap-0.5">
              <SetTracker match={match} />
              <MatchClock startedAt={match.startedAt} className="text-xs text-slate-500" />
            </div>
          </div>
          <button
            type="button"
            aria-label="Tukar sisi lapangan"
            aria-pressed={flippedByHand}
            title="Tukar sisi layar. Pindah tempat antar gim dan di tengah gim penentuan sudah otomatis; pakai ini hanya bila layar tidak sesuai lapangan."
            onClick={flipSides}
            className={`grid size-12 shrink-0 place-items-center rounded-full border shadow-sm active:scale-95 ${flippedByHand ? "border-brand-300 bg-brand-50 text-brand-800" : "border-slate-200 bg-white text-slate-700"}`}
          >
            <ArrowLeftRight aria-hidden="true" className="size-5" />
          </button>
          <div className="flex shrink-0 items-center justify-self-end gap-1">
            {realtime.status === "connected" ? (
              <span title="Live tersambung" className="hidden size-9 place-items-center rounded-full text-emerald-600 sm:grid">
                <Wifi aria-hidden="true" className="size-4" />
                <span className="sr-only">Live tersambung</span>
              </span>
            ) : (
              <span title={`Live ${REALTIME_LABEL[realtime.status]}`} className="grid size-8 place-items-center rounded-full bg-amber-100 text-amber-800 sm:size-9">
                <WifiOff aria-hidden="true" className="size-4" />
                <span className="sr-only">Live terputus</span>
              </span>
            )}
            <SyncDot state={sync.state} pendingCount={sync.pendingCount} onRetry={sync.retryNow} />
            <button
              type="button"
              aria-label="Muat ulang"
              disabled={pending}
              onClick={() => void refetch()}
              className="grid size-10 place-items-center rounded-full text-slate-500 active:scale-95 disabled:opacity-40 sm:size-11"
            >
              <RefreshCw aria-hidden="true" className={`size-5 ${pending ? "motion-safe:animate-spin" : ""}`} />
            </button>
            <FullScreenButton />
          </div>
        </header>
      ) : (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="ghost">
          <Link href="/scorer">
            <ArrowLeft className="size-4" />
            Antrean lapangan
          </Link>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {refereeCall("size-10")}
          {match.status === "IN_PROGRESS" || sync.pendingCount > 0 ? (
            <SyncStatus state={sync.state} pendingCount={sync.pendingCount} onRetry={sync.retryNow} />
          ) : null}
          <Badge variant="outline" className={`gap-1.5 rounded-full px-3 py-1.5 ${realtime.status === "connected" ? "border-brand-200 bg-brand-50 text-brand-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
            {realtime.status === "connected" ? <Wifi aria-hidden="true" className="size-3.5" /> : <WifiOff aria-hidden="true" className="size-3.5" />}
            Live {REALTIME_LABEL[realtime.status]}
          </Badge>
          <Button
            variant="outline"
            className="rounded-xl bg-white"
            onClick={() => void refetch()}
            disabled={pending}
          >
            <RefreshCw aria-hidden="true" className={`size-4 ${pending ? "motion-safe:animate-spin" : ""}`} />
            Muat ulang
          </Button>
          <FullScreenButton className="border border-slate-200 bg-white" />
        </div>
      </div>
      )}
      {focus ? (
        // <p className="px-1 text-sm font-semibold text-slate-600">
        //   {match.context.category.name} · {match.roundLabel} · {match.context.court?.name ?? "Lapangan belum ditentukan"}
        // </p>
        <></>
      ) : betweenGames ? (
        // Between games: the score so far in a few lines, with the next step right in it,
        // so the referee never scrolls to start the next game.
        <BetweenGames
          match={match}
          home={home}
          away={away}
          last={lastCompletedSet}
          pending={pending || suspension !== null}
          onStart={canSubmit ? null : sync.startSet}
        />
      ) : isTerminal ? (
        // Finished: a small summary, so "Pertandingan berikutnya" sits right under it
        // without scrolling. The games stay in view as the match's history.
        <FinishedSummary match={match} home={home} away={away} unplayed={unplayed} />
      ) : <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
        <CardHeader className="border-b border-brand-100/60 bg-gradient-to-r from-brand-50 to-white p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-brand-700">
                {match.context.tournament.name} · {match.context.category.name}
              </p>
              <CardTitle className={`mt-1 break-words ${focus ? "text-base" : "text-2xl sm:text-3xl"}`}>{match.roundLabel}</CardTitle>
              <CardDescription className="mt-1 flex items-center gap-2">
                <MapPin aria-hidden="true" className="size-4 shrink-0 text-brand-700" />
                {match.context.court?.name ?? "Lapangan belum ditentukan"}
              </CardDescription>
            </div>
            <Badge
              variant={
                isTerminal && match.status === "CANCELLED"
                  ? "destructive"
                  : "default"
              }
            >
              {unplayed ? "Tidak dimainkan" : matchStatusLabel[match.status]}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="p-5 sm:p-7">
          <p className="mb-4 flex items-center justify-center gap-2 text-[10px] font-bold uppercase tracking-widest text-slate-500"><Trophy aria-hidden="true" className="size-3.5 text-brand-700" />Gim dimenangkan</p>
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 text-center sm:gap-6">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Kandang</p>
              <p className="mt-1 break-words text-sm font-bold text-slate-800 sm:text-lg">{home}</p>
              <p className="mt-3 text-4xl font-black tabular-nums text-brand-800 sm:text-5xl">
                {unplayed ? "—" : match.homeSetsWon}
              </p>
            </div>
            <p className="text-xs font-semibold uppercase text-slate-400">vs</p>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Tamu</p>
              <p className="mt-1 break-words text-sm font-bold text-slate-800 sm:text-lg">{away}</p>
              <p className="mt-3 text-4xl font-black tabular-nums text-brand-800 sm:text-5xl">
                {unplayed ? "—" : match.awaySetsWon}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>}

      {isTerminal ? <NextMatchButton waiting={sync.pendingCount > 0} /> : null}

      {!focus ? <RubberContext match={match} home={home} away={away} /> : null}

      {offlineNotice}
      <Feedback error={failure} success={focus ? null : notice} />
      {sync.notice ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p>{sync.notice}</p>
          <Button size="sm" variant="ghost" onClick={sync.dismissNotice}>Tutup</Button>
        </div>
      ) : null}

      {lockedElsewhere ? takeOver : null}

      {canStart ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>Mulai pertandingan</CardTitle>
            <CardDescription>
              Mengecek lapangan dan tim sebelum pertandingan dimulai.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <OpeningScript match={match} flipped={flippedByHand} onFlip={flipSides} />
            <Button
              size="lg"
              className="min-h-12 w-full rounded-xl"
              disabled={pending || lineupMissing}
              onClick={() =>
                void mutate(
                  (current) => scorerApi.start(api, matchId, current.revision),
                  "Pertandingan dimulai.",
                )
              }
            >
              Mulai pertandingan
            </Button>
          </CardContent>
        </Card>
      ) : null}


      {suspension ? (
        <SuspensionBanner since={suspension.occurredAt} onResume={() => sync.recordIncident("RESUME", null, null)} />
      ) : null}

      {match.status === "IN_PROGRESS" && activeSet && !lockedElsewhere ? (
        <LiveSet
          key={activeSet.setNumber}
          match={match}
          setNumber={activeSet.setNumber}
          canUndo={sync.canUndo}
          lastPoint={sync.lastPoint}
          onPoint={sync.point}
          onMinus={sync.minus}
          onUndo={sync.undo}
          onConfirm={sync.completeSet}
          onService={sync.setService}
          flipped={flipped}
          serviceOver={sync.serviceOver}
          suspended={suspension !== null}
          tools={refereeCall("min-h-14 w-14")}
        />
      ) : null}

      {/* The running game as written on the scoresheet; below the buttons, so it never moves them. */}
      {match.status === "IN_PROGRESS" && activeSet && !lockedElsewhere && !match.relay ? (
        <RallyStrip match={match} record={sync.record} setNumber={activeSet.setNumber} flipped={flipped} />
      ) : null}

      {/* Counted while playing, and still correctable once the match is over (until the desk validates it). */}
      {(match.status === "IN_PROGRESS" && !lockedElsewhere) || (match.status === "COMPLETED" && match.resultType !== "WALKOVER") ? (
        <ShuttleCounter matchId={match.id} live={match.status === "IN_PROGRESS"} />
      ) : null}

      {canSubmit ? (
        <Card className="rounded-3xl border-brand-200 bg-brand-50/50">
          <CardHeader>
            <CardTitle>Konfirmasi hasil pertandingan</CardTitle>
            <CardDescription>Periksa skor akhir sebelum mengesahkan hasil pertandingan.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <ConfirmAction
              label="Submit hasil pertandingan"
              title="Selesaikan pertandingan ini?"
              description={`${home} ${match.homeSetsWon}–${match.awaySetsWon} ${away}. Submit akan mengesahkan hasil dan mengunci pencatatan skor.`}
              disabled={pending}
              onConfirm={sync.completeMatch}
            />
          </CardContent>
        </Card>
      ) : null}
      <Button variant={focus ? "ghost" : "outline"} className={`min-h-12 w-full rounded-xl ${focus ? "text-slate-500" : ""}`} aria-expanded={optionsOpen} aria-controls="match-options" onClick={() => setOptionsOpen(!optionsOpen)}>
        {optionsOpen ? "Tutup opsi pertandingan" : "Opsi pertandingan"}
      </Button>
      {optionsOpen ? <section id="match-options" aria-label="Opsi pertandingan" className="space-y-4">
        {focus ? <RubberContext match={match} home={home} away={away} /> : null}
        {focus && activeSet ? <ScoreCorrection key={activeSet.setNumber} match={match} setNumber={activeSet.setNumber} onApply={sync.setScore} /> : null}
      {match.sets.length > 0 ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>{isTerminal ? "Skor per gim" : "Riwayat gim"}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {match.sets.map((set) => (
              <div
                key={set.setNumber}
                className={`grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-3 rounded-2xl border p-4 text-sm ${set.status === "IN_PROGRESS" ? "border-brand-200 bg-brand-50/60" : "border-slate-100 bg-slate-50"}`}
              >
                <span>Gim {set.setNumber}</span>
                <strong className="text-2xl tabular-nums text-brand-800">{set.homeScore}</strong>
                <span>–</span>
                <strong className="text-2xl tabular-nums text-brand-800">{set.awayScore}</strong>
                <Badge variant="secondary" className="col-span-4 w-fit">
                  {set.status === "COMPLETED" ? "Selesai" : "Berjalan"}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {!isTerminal ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>Hasil pertandingan</CardTitle>
            <CardDescription>
              Catat hasil khusus jika peserta tidak hadir atau mundur.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <TeamOutcome
              label="Catat walkover"
              title="Konfirmasi walkover"
              description="Pilih tim yang kalah walkover (tidak hadir)."
              match={match}
              disabled={pending || !canReportOutcome}
              onConfirm={(teamId) =>
                void mutate(
                  (current) =>
                    scorerApi.walkover(api, matchId, teamId, current.revision),
                  "Walkover dicatat.",
                )
              }
            />
            <TeamOutcome
              label="Catat mundur"
              title="Konfirmasi mundur (retired)"
              description="Pilih tim yang mundur. Gim yang sudah dimainkan diatur sesuai aturan kategori."
              match={match}
              disabled={pending || !canReportOutcome}
              onConfirm={(teamId) =>
                void mutate(
                  (current) =>
                    scorerApi.retire(api, matchId, teamId, current.revision),
                  "Mundur dicatat.",
                )
              }
            />
          </CardContent>
        </Card>
      ) : null}
      </section> : null}
    </div>
  );
}

/** Between games: games won, the game just played, and the button for the next one. */
function BetweenGames({ match, home, away, last, pending, onStart }: {
  match: ScorerMatch;
  home: string;
  away: string;
  last: ScorerMatch["sets"][number] | undefined;
  pending: boolean;
  /** Null once the match is won: then the result is confirmed below instead. */
  onStart: (() => void) | null;
}) {
  const lastWinner = last?.winner === "HOME" ? home : last?.winner === "AWAY" ? away : null;
  return (
    <section
      aria-label="Jeda antar gim"
      className="space-y-3 rounded-3xl border border-white bg-white p-4 shadow-lg shadow-slate-900/5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words text-xs font-semibold text-slate-500">
          {match.context.category.name} · {match.roundLabel} · {match.context.court?.name ?? "Lapangan belum ditentukan"}
        </p>
        <MatchClock startedAt={match.startedAt} className="text-xs text-slate-600" />
      </div>
      {last ? (
        <p className="text-sm text-slate-700">
          <span className="font-bold text-slate-900">Gim {last.setNumber} selesai</span>
          {lastWinner ? <> · dimenangkan {lastWinner}</> : null}
          {" "}<span className="font-bold tabular-nums text-slate-900">({last.homeScore}–{last.awayScore})</span>
        </p>
      ) : null}
      <div
        role="status"
        aria-label={`Gim dimenangkan: ${home} ${match.homeSetsWon}, ${away} ${match.awaySetsWon}`}
        className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl bg-slate-50 px-3 py-2 text-center"
      >
        <p className="min-w-0 break-words text-sm font-bold text-slate-800">{home}</p>
        <p className="text-3xl font-black tabular-nums text-brand-800">
          {match.homeSetsWon}<span className="mx-1 text-slate-400">–</span>{match.awaySetsWon}
        </p>
        <p className="min-w-0 break-words text-sm font-bold text-slate-800">{away}</p>
      </div>
      {onStart ? (
        <RestCountdown
          key={`between-${last?.setNumber ?? 0}`}
          title="Istirahat antar gim"
          seconds={BETWEEN_GAMES_SECONDS}
          note={`Pindah tempat. Di gim berikutnya sisi layar tertukar otomatis${lastWinner ? ` dan ${lastWinner} servis duluan` : ""}.`}
        />
      ) : null}
      {onStart ? (
        <Button size="lg" className="min-h-14 w-full rounded-2xl text-lg font-bold" disabled={pending} onClick={onStart}>
          Mulai gim berikutnya
        </Button>
      ) : null}
    </section>
  );
}

/** A finished match in a few lines: result, winner and the score of each game. */
function FinishedSummary({ match, home, away, unplayed }: { match: ScorerMatch; home: string; away: string; unplayed: boolean }) {
  const games = match.sets.filter((set) => set.status === "COMPLETED").sort((a, b) => a.setNumber - b.setNumber);
  return (
    <section
      aria-label="Hasil akhir"
      className="space-y-2 rounded-3xl border border-white bg-white p-4 shadow-lg shadow-slate-900/5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-900">{unplayed ? "Partai tidak dimainkan" : "Hasil akhir"}</h2>
        <Badge variant={match.status === "CANCELLED" && !unplayed ? "destructive" : "default"}>
          {unplayed ? "Tidak dimainkan" : matchStatusLabel[match.status]}
        </Badge>
      </div>
      <p className="break-words text-xs font-semibold text-slate-500">
        {match.context.category.name} · {match.roundLabel} · {match.context.court?.name ?? "Lapangan belum ditentukan"}
      </p>
      {unplayed ? (
        <p className="text-sm text-slate-700">Pemenang beregu sudah ditentukan. Tombol skor sudah dikunci.</p>
      ) : (
        <>
          <p className="break-words text-lg font-black text-slate-900">
            {home} <span className="tabular-nums text-brand-800">{match.homeSetsWon}–{match.awaySetsWon}</span> {away}
          </p>
          {games.length > 0 ? (
            <p aria-label="Skor per gim" className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums text-slate-700">
              {games.map((set) => (
                <span key={set.setNumber}>
                  Gim {set.setNumber}: <strong>{set.homeScore}–{set.awayScore}</strong>
                </span>
              ))}
            </p>
          ) : null}
          {match.startedAt && match.completedAt ? (
            <p className="text-xs text-slate-500">Durasi {formatDuration(Date.parse(match.completedAt) - Date.parse(match.startedAt))}</p>
          ) : null}
          <p className="text-xs text-slate-500">
            Pemenang: {teamName(match, match.winnerTeamId)} ·{" "}
            {match.resultType ? resultTypeLabel[match.resultType] : matchStatusLabel[match.status]} · tombol skor dikunci
          </p>
        </>
      )}
    </section>
  );
}

/** Back to this phone's court, where the next match is waiting. */
function NextMatchButton({ waiting = false }: { waiting?: boolean }) {
  // The next match needs this one finished on the server, so its result goes first.
  if (waiting)
    return (
      <Button size="lg" disabled className="min-h-14 w-full rounded-2xl text-lg font-bold">
        <Loader2 aria-hidden="true" className="size-5 motion-safe:animate-spin" />
        Hasil akhir menunggu sinkron…
      </Button>
    );
  return (
    <Button asChild size="lg" className="min-h-14 w-full rounded-2xl text-lg font-bold">
      <Link href="/scorer">
        Pertandingan berikutnya
        <ArrowRight aria-hidden="true" className="size-5" />
      </Link>
    </Button>
  );
}

function DeviceLock({ pending, onTakeOver }: { pending: boolean; onTakeOver: () => void }) {
  return (
    <Card className="overflow-hidden rounded-3xl border-amber-200 bg-amber-50/70">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-amber-950">
          <Smartphone aria-hidden="true" className="size-5" />
          Dicatat dari HP lain
        </CardTitle>
        <CardDescription className="text-amber-900">
          Skor pertandingan ini sedang dicatat dari HP lain, jadi tombol skor di HP ini dikunci.
          Ambil alih hanya jika HP tersebut mati atau tidak dipakai lagi.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ConfirmAction
          label="Ambil alih di HP ini"
          title="Ambil alih pencatatan?"
          description="HP yang sekarang mencatat tidak akan bisa mengubah skor lagi, kecuali mengambil alih kembali."
          disabled={pending}
          onConfirm={onTakeOver}
        />
      </CardContent>
    </Card>
  );
}

/**
 * Where the match stands, drawn: a filled dot per finished game, the running game ringed,
 * and the finished games' scores with the winner's in dark.
 */
function SetTracker({ match }: { match: ScorerMatch }) {
  const total = match.scoringRules.bestOf;
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  const finished = match.sets.filter((set) => set.status === "COMPLETED").sort((a, b) => a.setNumber - b.setNumber);
  const running = match.sets.find((set) => set.status === "IN_PROGRESS");
  return (
    <div
      className="flex min-w-0 flex-1 flex-col items-center gap-1"
      role="img"
      aria-label={`Gim ${running?.setNumber ?? finished.length} dari ${total}. ${home} menang ${match.homeSetsWon}, ${away} menang ${match.awaySetsWon}`}
    >
      <div className="flex items-center gap-2">
        {Array.from({ length: total }, (_unused, index) => {
          const set = match.sets.find((candidate) => candidate.setNumber === index + 1);
          const winner = set?.status === "COMPLETED" ? set.winner : null;
          return (
            <span
              key={index}
              className={`size-3.5 rounded-full ${
                winner ? "bg-brand-700" : set?.status === "IN_PROGRESS" ? "border-2 border-slate-700 bg-white motion-safe:animate-pulse" : "border-2 border-slate-300 bg-white"
              }`}
            />
          );
        })}
      </div>
      {finished.length > 0 ? (
        <p className="flex items-center gap-2 text-xs font-bold tabular-nums">
          {finished.map((set) => (
            <span key={set.setNumber} className="text-slate-500">
              <span className={set.winner === "HOME" ? "text-slate-900" : undefined}>{set.homeScore}</span>
              <span className="text-slate-400">–</span>
              <span className={set.winner === "AWAY" ? "text-slate-900" : undefined}>{set.awayScore}</span>
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The sync state while scoring: a green dot when everything has reached the server, a
 * spinner while it is on its way, and words only when something needs the referee.
 */
function SyncDot({ state, pendingCount, onRetry }: { state: SyncState; pendingCount: number; onRetry: () => void }) {
  if (state === "synced")
    return (
      <span role="status" className="grid h-9 w-6 place-items-center sm:w-9">
        <span aria-hidden="true" className="size-3 rounded-full bg-emerald-500" />
        <span className="sr-only">Tersinkron</span>
      </span>
    );
  if (state === "syncing")
    return (
      <span role="status" className="grid h-9 w-6 place-items-center text-slate-500 sm:w-9">
        <Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />
        <span className="sr-only">Menyinkronkan…</span>
      </span>
    );
  return <SyncStatus state={state} pendingCount={pendingCount} onRetry={onRetry} />;
}

/** Whether this phone's scores have reached the server — calm when they have. */
function SyncStatus({ state, pendingCount, onRetry }: { state: SyncState; pendingCount: number; onRetry: () => void }) {
  if (state === "synced")
    return (
      <Badge variant="outline" className="gap-1.5 rounded-full border-brand-200 bg-brand-50 px-3 py-1.5 text-brand-800">
        <CheckCircle2 aria-hidden="true" className="size-3.5" />
        Tersinkron
      </Badge>
    );
  if (state === "syncing")
    return (
      <Badge variant="outline" className="gap-1.5 rounded-full border-slate-200 bg-white px-3 py-1.5 text-slate-700">
        <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
        Menyinkronkan…
      </Badge>
    );
  return (
    <button
      type="button"
      onClick={onRetry}
      className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900"
      title="Skor tersimpan di HP ini. Ketuk untuk mencoba kirim sekarang."
    >
      <CloudOff aria-hidden="true" className="size-3.5" />
      {state === "offline" ? "Offline" : "Koneksi lambat"} · {pendingCount} perubahan menunggu
    </button>
  );
}

function ScoreCorrection({ match, setNumber, onApply }: {
  match: ScorerMatch;
  setNumber: number;
  onApply: (home: number, away: number) => void;
}) {
  const set = match.sets.find((candidate) => candidate.setNumber === setNumber)!;
  const [homeScore, setHomeScore] = useState(String(set.homeScore));
  const [awayScore, setAwayScore] = useState(String(set.awayScore));
  useEffect(() => {
    setHomeScore(String(set.homeScore));
    setAwayScore(String(set.awayScore));
  }, [set.awayScore, set.homeScore]);
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 sm:p-5">
      <p className="font-semibold">Koreksi skor</p>
      <p className="mt-1 text-sm text-slate-500">
        Isi skor yang benar saat ini. Untuk satu poin yang salah, cukup pakai &quot;Kurangi 1&quot; atau &quot;Batalkan poin terakhir&quot;.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="min-w-0 break-words text-sm font-medium text-slate-700">
          {home}
          <Input
            aria-label="Koreksi skor kandang"
            min={0}
            type="number"
            className="mt-2 h-12 text-lg font-bold tabular-nums"
            value={homeScore}
            onChange={(event) => setHomeScore(event.target.value)}
          />
        </label>
        <label className="min-w-0 break-words text-sm font-medium text-slate-700">
          {away}
          <Input
            aria-label="Koreksi skor tamu"
            min={0}
            type="number"
            className="mt-2 h-12 text-lg font-bold tabular-nums"
            value={awayScore}
            onChange={(event) => setAwayScore(event.target.value)}
          />
        </label>
      </div>
      <Button
        variant="outline"
        className="mt-4 min-h-12 w-full rounded-xl bg-white"
        disabled={homeScore === "" || awayScore === ""}
        onClick={() => onApply(Number(homeScore), Number(awayScore))}
      >
        Terapkan koreksi
      </Button>
    </div>
  );
}

function ConfirmAction({
  label,
  title,
  description,
  disabled,
  icon,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  disabled: boolean;
  icon?: React.ReactNode;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="h-auto min-h-12 whitespace-normal rounded-xl px-4 py-3 text-center" disabled={disabled}>
          {icon}
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Batal
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
          >
            Ya, lanjutkan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TeamOutcome({
  label,
  title,
  description,
  match,
  disabled,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  match: ScorerMatch;
  disabled: boolean;
  onConfirm: (teamId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState(match.homeTeamId ?? "");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-auto min-h-12 whitespace-normal rounded-xl px-4 py-3 text-center" disabled={disabled}>
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Button
            variant={teamId === match.homeTeamId ? "default" : "outline"}
            onClick={() => setTeamId(match.homeTeamId ?? "")}
          >
            {match.context.homeTeam?.displayName ?? "Kandang"}
          </Button>
          <Button
            variant={teamId === match.awayTeamId ? "default" : "outline"}
            onClick={() => setTeamId(match.awayTeamId ?? "")}
          >
            {match.context.awayTeam?.displayName ?? "Tamu"}
          </Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Batal
          </Button>
          <Button
            variant="destructive"
            disabled={disabled || !teamId}
            onClick={() => {
              setOpen(false);
              onConfirm(teamId);
            }}
          >
            Konfirmasi hasil
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
