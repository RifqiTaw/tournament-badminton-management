"use client";

import type { ScorerMatch, ServiceState } from "@tournament/contracts";
import { ArrowLeft, ArrowRight, CheckCircle2, CloudOff, Loader2, MapPin, Minus, Plus, RefreshCw, Smartphone, Trophy, Undo2, Wifi, WifiOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { classifyLiveError, useOnline, type LiveProblem } from "@/hooks/use-live-matches";
import { storedScorerView, useScorerSync, type SyncState } from "@/hooks/use-scorer-sync";
import { useWakeLock } from "@/hooks/use-wake-lock";
import { setWinner } from "@/lib/scorer/local-rules";
import { chooseService } from "@/lib/scorer/service";

import { RelayPanel } from "@/components/relay-panel";
import { errorMessage, Feedback } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { RubberContext } from "@/components/scorer/rubber-context";
import { Shuttlecock } from "@/components/public/court-art";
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
import { ApiClientError } from "@/lib/api/client";
import { scorerApi, scorerDeviceId } from "@/lib/api/scorer";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";

const REALTIME_LABEL = {
  connected: "tersambung",
  disconnected: "terputus",
} as const;

const NOT_SAVED: Record<LiveProblem, string> = {
  offline: "Belum tersimpan: HP ini tidak tersambung ke internet.",
  unreachable: "Belum tersimpan: server tidak bisa dihubungi (koneksi lambat atau terputus).",
  server: "Belum tersimpan: server sedang bermasalah.",
  "rate-limited": "Belum tersimpan: server sedang sibuk. Tunggu beberapa detik lalu coba lagi.",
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
    () => scorerApi.get(api, matchId).catch((cause: unknown) => {
      const stored = storedScorerView(matchId);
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
  const locked = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Points land on this phone at once and reach the server in the background.
  const sync = useScorerSync(resource.data, async () => {
    const fresh = await scorerApi.get(api, matchId);
    resource.setData(fresh);
    return fresh;
  });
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
      <div className="space-y-4">
        <Link href="/scorer">Antrean lapangan</Link>
        <p>Live {REALTIME_LABEL[realtime.status]}</p>
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => void refetch()}
        >
          Muat ulang
        </Button>
        {offlineNotice}
        <Feedback error={failure} success={notice} />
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
        {match.status === "COMPLETED" || match.status === "CANCELLED" ? <NextMatchButton /> : null}
      </div>
    );
  const activeSet = match.sets.find((set) => set.status === "IN_PROGRESS");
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
  // A walkover or retirement settles the result on the server, after this phone's scores.
  const canReportOutcome =
    !isTerminal && !lockedElsewhere && sync.pendingCount === 0 && match.homeTeamId !== null && match.awayTeamId !== null;

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="ghost">
          <Link href="/scorer">
            <ArrowLeft className="size-4" />
            Antrean lapangan
          </Link>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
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
        </div>
      </div>
      {focus ? (
        <p className="px-1 text-sm font-semibold text-slate-600">
          {match.context.category.name} · {match.roundLabel} · {match.context.court?.name ?? "Lapangan belum ditentukan"}
        </p>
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

      {!focus ? <RubberContext match={match} home={home} away={away} /> : null}

      {offlineNotice}
      <Feedback error={failure} success={focus ? null : notice} />
      {sync.notice ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p>{sync.notice}</p>
          <Button size="sm" variant="ghost" onClick={sync.dismissNotice}>Tutup</Button>
        </div>
      ) : null}

      {unplayed ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>Partai tidak dimainkan</CardTitle>
            <CardDescription>
              Pemenang beregu sudah ditentukan. Tombol skor sudah dikunci.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : isTerminal ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>Hasil akhir</CardTitle>
            <CardDescription>Tombol skor sudah dikunci.</CardDescription>
          </CardHeader>
          <CardContent className="text-center">
            <p className="text-2xl font-black">
              {home} {match.homeSetsWon}–{match.awaySetsWon} {away}
            </p>
            <p className="mt-2 text-sm text-slate-600">
              Pemenang: {teamName(match, match.winnerTeamId)} ·{" "}
              {match.resultType
                ? resultTypeLabel[match.resultType]
                : matchStatusLabel[match.status]}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {isTerminal ? <NextMatchButton waiting={sync.pendingCount > 0} /> : null}

      {lockedElsewhere ? takeOver : null}

      {canStart ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>Mulai pertandingan</CardTitle>
            <CardDescription>
              Mengecek lapangan dan tim sebelum pertandingan dimulai.
            </CardDescription>
          </CardHeader>
          <CardContent>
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

      {match.status === "IN_PROGRESS" && activeSet === undefined && !canSubmit && !lockedElsewhere ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader>
            <CardTitle>Gim berikutnya</CardTitle>
            <CardDescription>Hasil gim sebelumnya sudah disimpan. Mulai saat kedua peserta siap.</CardDescription>
          </CardHeader>
          <CardContent>
            {lastCompletedSet ? <p className="mb-4 text-center text-sm text-slate-600">Gim {lastCompletedSet.setNumber}: {home} {lastCompletedSet.homeScore}–{lastCompletedSet.awayScore} {away}</p> : null}
            <Button
              size="lg"
              className="min-h-12 w-full rounded-xl"
              disabled={pending}
              onClick={sync.startSet}
            >
              Mulai gim berikutnya
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {match.status === "IN_PROGRESS" && activeSet && !lockedElsewhere ? (
        <LiveSet
          key={activeSet.setNumber}
          match={match}
          setNumber={activeSet.setNumber}
          canUndo={sync.canUndo}
          onPoint={sync.point}
          onUndo={sync.undo}
          onConfirm={sync.completeSet}
          onService={sync.setService}
        />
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
      <Button variant="outline" className="min-h-12 w-full rounded-xl" aria-expanded={optionsOpen} aria-controls="match-options" onClick={() => setOptionsOpen(!optionsOpen)}>
        {optionsOpen ? "Tutup opsi pertandingan" : "Opsi pertandingan"}
      </Button>
      {optionsOpen ? <section id="match-options" aria-label="Opsi pertandingan" className="space-y-4">
        {focus ? <RubberContext match={match} home={home} away={away} /> : null}
        {focus && activeSet ? <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="min-h-11 bg-white" disabled={activeSet.homeScore === 0} onClick={() => sync.minus("HOME")}><Minus className="size-4" />Kurangi satu poin {home}</Button>
          <Button variant="outline" className="min-h-11 bg-white" disabled={activeSet.awayScore === 0} onClick={() => sync.minus("AWAY")}><Minus className="size-4" />Kurangi satu poin {away}</Button>
        </div> : null}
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

function LiveSet({
  match,
  setNumber,
  canUndo,
  onPoint,
  onUndo,
  onConfirm,
  onService,
}: {
  match: ScorerMatch;
  setNumber: number;
  canUndo: boolean;
  onPoint: (side: "HOME" | "AWAY") => void;
  onUndo: () => void;
  onConfirm: () => void;
  onService: (serviceState: ServiceState) => void;
}) {
  const set = match.sets.find((candidate) => candidate.setNumber === setNumber)!;
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  const canTrackService = Boolean(match.context.players?.home.length && match.context.players?.away.length);
  const [serviceOpen, setServiceOpen] = useState(!set.serviceState && canTrackService);
  const [serviceSide, setServiceSide] = useState<"HOME" | "AWAY">(set.serviceState?.side ?? "HOME");
  const [serverIndex, setServerIndex] = useState<0 | 1>((set.serviceState?.playerIndex ?? 0) as 0 | 1);
  const [receiverIndex, setReceiverIndex] = useState<0 | 1>(0);
  useEffect(() => { if (!set.serviceState && canTrackService) setServiceOpen(true); }, [set.serviceState, canTrackService]);
  const names = {
    HOME: match.context.players?.home.length ? match.context.players.home : [home],
    AWAY: match.context.players?.away.length ? match.context.players.away : [away],
  };
  // Taps are applied on this phone at once, so the buttons never wait for the network.
  const readyToConfirm = setWinner(setNumber, set.homeScore, set.awayScore, match.scoringRules) !== null;
  const needsService = !set.serviceState && canTrackService;
  const sides = [
    { side: "HOME" as const, playerNames: names.HOME, label: home, score: set.homeScore, tone: "border-brand-200 bg-brand-50 text-brand-950 hover:bg-brand-100", number: "text-brand-800", chip: "bg-brand-800 text-white" },
    { side: "AWAY" as const, playerNames: names.AWAY, label: away, score: set.awayScore, tone: "border-slate-700 bg-slate-900 text-white hover:bg-slate-800", number: "text-white", chip: "bg-accent-300 text-slate-950" },
  ];
  return (
    <Card className="overflow-hidden rounded-3xl border-brand-900 shadow-xl shadow-brand-950/15">
      <CardContent className="space-y-4 p-4 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-slate-600">
          <span>Gim {setNumber} · dimenangkan {match.homeSetsWon}–{match.awaySetsWon}</span>
          {canTrackService ? <Button variant="ghost" size="sm" className="gap-1.5 text-brand-800" onClick={() => setServiceOpen(!serviceOpen)}>
            <Shuttlecock className="size-4" />{set.serviceState ? "Koreksi servis" : "Tentukan servis"}
          </Button> : null}
        </div>
        {serviceOpen && !readyToConfirm ? (
          <div className="grid gap-2 rounded-2xl border border-brand-200 bg-brand-50/70 p-3 text-sm sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            {needsService ? <p className="font-medium text-brand-900 sm:col-span-3">Pilih pemain servis dan penerima sebelum mencatat poin.</p> : null}
            <label className="space-y-1 font-semibold text-slate-700">Pemain servis
              <select className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3" value={`${serviceSide}:${serverIndex}`} onChange={(event) => { const [side, index] = event.target.value.split(":"); setServiceSide(side as "HOME" | "AWAY"); setServerIndex(Number(index) as 0 | 1); }}>
                {(["HOME", "AWAY"] as const).flatMap((side) => names[side].map((name, index) => <option key={`${side}:${index}`} value={`${side}:${index}`}>{name}</option>))}
              </select>
            </label>
            <label className="space-y-1 font-semibold text-slate-700">Penerima servis
              <select className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3" value={receiverIndex} onChange={(event) => setReceiverIndex(Number(event.target.value) as 0 | 1)}>
                {names[serviceSide === "HOME" ? "AWAY" : "HOME"].map((name, index) => <option key={index} value={index}>{name}</option>)}
              </select>
            </label>
            <Button className="min-h-11" onClick={() => { onService(chooseService(serviceSide, serverIndex, receiverIndex, { home: set.homeScore, away: set.awayScore })); setServiceOpen(false); }}>Simpan servis</Button>
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:gap-5">
          {sides.map((entry) => (
            <div key={entry.side} className="flex min-w-0 flex-col gap-2">
              <Button
                aria-label={`Poin untuk ${entry.label}`}
                className={`group h-auto min-h-56 min-w-0 flex-col justify-between gap-4 whitespace-normal rounded-2xl border px-3 py-5 shadow-sm focus-visible:ring-offset-2 active:scale-[0.98] sm:min-h-72 sm:px-6 sm:py-7 motion-reduce:transition-none ${entry.tone}`}
                disabled={readyToConfirm || needsService}
                onClick={() => onPoint(entry.side)}
              >
                <span className="flex w-full flex-col gap-1 text-sm font-bold leading-snug sm:text-lg">
                  {entry.playerNames.map((name, index) => <span key={index} className="flex items-center justify-center gap-1.5 break-words">
                    {name}
                    {set.serviceState?.side === entry.side && set.serviceState.playerIndex === index ? <span aria-label={`${name} sedang servis`} className="inline-flex shrink-0 text-amber-500"><Shuttlecock className="size-4 sm:size-5" /></span> : null}
                  </span>)}
                </span>
                <span className={`text-6xl font-black leading-none tracking-tight tabular-nums sm:text-8xl lg:text-9xl ${entry.number}`}>{entry.score}</span>
                <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-bold sm:px-5 ${entry.chip}`}><Plus aria-hidden="true" className="size-4" />Tambah poin</span>
              </Button>
            </div>
          ))}
        </div>
        <Button
          variant="outline"
          className="min-h-12 w-full rounded-xl bg-white text-base font-semibold"
          disabled={!canUndo}
          onClick={onUndo}
        >
          <Undo2 aria-hidden="true" className="size-5" />
          Batalkan poin terakhir
        </Button>
        {readyToConfirm ? (
          <ConfirmAction
            label="Konfirmasi hasil gim"
            title={`Konfirmasi hasil gim ${setNumber}?`}
            description={`${home} ${set.homeScore}–${set.awayScore} ${away}. Pastikan skor sudah benar sebelum melanjutkan.`}
            disabled={false}
            onConfirm={onConfirm}
          />
        ) : null}
      </CardContent>
    </Card>
  );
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
