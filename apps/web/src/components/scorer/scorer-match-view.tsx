"use client";

import type { ScorerMatch } from "@tournament/contracts";
import { Activity, ArrowLeft, ArrowRight, MapPin, Plus, RefreshCw, Smartphone, Trophy, Wifi, WifiOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { classifyLiveError, useOnline, type LiveProblem } from "@/hooks/use-live-matches";

import { RelayPanel } from "@/components/relay-panel";
import { errorMessage, Feedback } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { RubberContext } from "@/components/scorer/rubber-context";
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
    () => scorerApi.get(api, matchId),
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

  const match = resource.data;
  // Another court phone is scoring this live match: this one only watches until it
  // takes the match over.
  const lockedElsewhere =
    match.status === "IN_PROGRESS" &&
    !!match.scorerDeviceId &&
    match.scorerDeviceId !== scorerDeviceId();
  const offlineNotice = online ? null : (
    <div role="alert" className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">
      <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-semibold">HP ini tidak tersambung ke internet</p>
        <p className="mt-0.5 text-xs">Poin tidak bisa disimpan sampai koneksi kembali. Skor di layar dimuat ulang otomatis begitu tersambung.</p>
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
  const canReportOutcome =
    !isTerminal && !lockedElsewhere && match.homeTeamId !== null && match.awayTeamId !== null;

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
      <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
        <CardHeader className={`border-b border-brand-100/60 bg-gradient-to-r from-brand-50 to-white ${focus ? "p-3 sm:p-4" : "p-5 sm:p-7"}`}>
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
        {!focus && <CardContent className="p-5 sm:p-7">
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
        </CardContent>}
      </Card>

      {!focus ? <RubberContext match={match} home={home} away={away} /> : null}

      {offlineNotice}
      <Feedback error={failure} success={focus ? null : notice} />
      {focus ? <p role="status" className="text-center text-xs text-slate-500">{pending ? "Menyimpan skor..." : notice ?? "Poin tersimpan setiap kali tombol ditekan."}</p> : null}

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

      {isTerminal ? <NextMatchButton /> : null}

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
              onClick={() =>
                void mutate(
                  (current) =>
                    scorerApi.startSet(api, matchId, current.revision),
                  "Gim dimulai.",
                )
              }
            >
              Mulai gim berikutnya
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {match.status === "IN_PROGRESS" && activeSet && !lockedElsewhere ? (
        <LiveSet
          match={match}
          setNumber={activeSet.setNumber}
          pending={pending}
          mutate={mutate}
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
              onConfirm={() =>
                void mutate(
                  (current) =>
                    scorerApi.complete(api, matchId, current.revision),
                  "Pertandingan selesai.",
                )
              }
            />
          </CardContent>
        </Card>
      ) : null}
      <Button variant="outline" className="min-h-12 w-full rounded-xl" aria-expanded={optionsOpen} aria-controls="match-options" onClick={() => setOptionsOpen(!optionsOpen)}>
        {optionsOpen ? "Tutup opsi pertandingan" : "Opsi pertandingan"}
      </Button>
      {optionsOpen ? <section id="match-options" aria-label="Opsi pertandingan" className="space-y-4">
        {focus ? <RubberContext match={match} home={home} away={away} /> : null}
        {focus && activeSet ? <ScoreCorrection key={activeSet.setNumber} match={match} setNumber={activeSet.setNumber} pending={pending} mutate={mutate} /> : null}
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
function NextMatchButton() {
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
  pending,
  mutate,
}: {
  match: ScorerMatch;
  setNumber: number;
  pending: boolean;
  mutate: (
    operation: (match: ScorerMatch) => Promise<ScorerMatch>,
    success: string,
  ) => Promise<void>;
}) {
  const { api } = useAuth();
  const set = match.sets.find(
    (candidate) => candidate.setNumber === setNumber,
  )!;
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  const rules = setNumber === match.scoringRules.bestOf && match.scoringRules.decidingSetRules
    ? match.scoringRules.decidingSetRules : match.scoringRules;
  const leadingScore = Math.max(set.homeScore, set.awayScore);
  const trailingScore = Math.min(set.homeScore, set.awayScore);
  // Only suggest confirmation from the configured rules; the API validates the result.
  const readyToConfirm = leadingScore > trailingScore &&
    (rules.maxPoints === null || leadingScore <= rules.maxPoints) &&
    ((leadingScore >= rules.pointsToWin && leadingScore - trailingScore >= rules.winBy) ||
      (rules.maxPoints !== null && leadingScore === rules.maxPoints));
  return (
    <Card className="overflow-hidden rounded-3xl border-brand-900 shadow-xl shadow-brand-950/15">
      <CardHeader className="bg-gradient-to-r from-brand-950 to-brand-800 p-5 text-white sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-xl"><Activity aria-hidden="true" className="size-5 text-accent-300" />Gim {setNumber}</CardTitle>
          <span className="text-xs text-brand-100">Gim dimenangkan {match.homeSetsWon}–{match.awaySetsWon}</span>
        </div>
        <CardDescription className="mt-1 text-brand-100/80">
          {readyToConfirm ? "Periksa skor, lalu konfirmasi hasil gim." : "Klik sisi pemenang reli untuk menambahkan satu poin."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 p-4 sm:p-7">
        <div className="grid grid-cols-2 gap-3 sm:gap-5">
          <Button
            aria-label={`Poin untuk ${home}`}
            className="group h-auto min-h-56 min-w-0 flex-col justify-between gap-4 whitespace-normal rounded-2xl border border-brand-200 bg-brand-50 px-3 py-5 text-brand-950 shadow-sm hover:bg-brand-100 focus-visible:ring-offset-2 sm:min-h-72 sm:px-6 sm:py-7 motion-reduce:transition-none"
            disabled={pending || readyToConfirm}
            onClick={() =>
              void mutate(
                (current) =>
                  scorerApi.point(
                    api,
                    match.id,
                    setNumber,
                    "HOME",
                    current.revision,
                  ),
                `Poin untuk ${home} dicatat.`,
              )
            }
          >
            <span className="w-full break-words text-sm font-bold leading-snug sm:text-lg">{match.context.lineup?.home.join(" / ") || home}</span>
            <span className="text-6xl font-black leading-none tracking-tight tabular-nums text-brand-800 sm:text-8xl lg:text-9xl">{set.homeScore}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-800 px-3 py-2 text-xs font-bold text-white sm:px-5"><Plus aria-hidden="true" className="size-4" />Tambah poin</span>
          </Button>
          <Button
            aria-label={`Poin untuk ${away}`}
            className="group h-auto min-h-56 min-w-0 flex-col justify-between gap-4 whitespace-normal rounded-2xl border border-slate-700 bg-slate-900 px-3 py-5 text-white shadow-sm hover:bg-slate-800 focus-visible:ring-offset-2 sm:min-h-72 sm:px-6 sm:py-7 motion-reduce:transition-none"
            disabled={pending || readyToConfirm}
            onClick={() =>
              void mutate(
                (current) =>
                  scorerApi.point(
                    api,
                    match.id,
                    setNumber,
                    "AWAY",
                    current.revision,
                  ),
                `Poin untuk ${away} dicatat.`,
              )
            }
          >
            <span className="w-full break-words text-sm font-bold leading-snug sm:text-lg">{match.context.lineup?.away.join(" / ") || away}</span>
            <span className="text-6xl font-black leading-none tracking-tight tabular-nums text-white sm:text-8xl lg:text-9xl">{set.awayScore}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-300 px-3 py-2 text-xs font-bold text-slate-950 sm:px-5"><Plus aria-hidden="true" className="size-4" />Tambah poin</span>
          </Button>
        </div>
        {readyToConfirm ? <div className="grid gap-3">
          <ConfirmAction
            label="Konfirmasi hasil gim"
            title={`Konfirmasi hasil gim ${setNumber}?`}
            description={`${home} ${set.homeScore}–${set.awayScore} ${away}. Pastikan skor sudah benar sebelum melanjutkan.`}
            disabled={pending}
            onConfirm={() =>
              void mutate(
                (current) =>
                  scorerApi.completeSet(
                    api,
                    match.id,
                    setNumber,
                    current.revision,
                  ),
                "Gim selesai.",
              )
            }
          />
        </div> : null}

      </CardContent>
    </Card>
  );
}


function ScoreCorrection({ match, setNumber, pending, mutate }: {
  match: ScorerMatch;
  setNumber: number;
  pending: boolean;
  mutate: (operation: (match: ScorerMatch) => Promise<ScorerMatch>, success: string) => Promise<void>;
}) {
  const { api } = useAuth();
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
            Isi skor yang benar saat ini. Riwayat poin tidak dibuat ulang.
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
            disabled={pending || homeScore === "" || awayScore === ""}
            onClick={() =>
              void mutate(
                (current) =>
                  scorerApi.updateScore(
                    api,
                    match.id,
                    setNumber,
                    Number(homeScore),
                    Number(awayScore),
                    current.revision,
                  ),
                "Skor dikoreksi.",
              )
            }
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
