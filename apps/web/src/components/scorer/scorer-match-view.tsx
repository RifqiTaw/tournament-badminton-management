"use client";

import type { ScorerMatch } from "@tournament/contracts";
import { ArrowLeft, Minus, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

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
import { scorerApi } from "@/lib/api/scorer";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";

const REALTIME_LABEL = {
  connected: "tersambung",
  disconnected: "terputus",
} as const;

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
    resource.data?.context.tie ? { scope: "MATCH", id: resource.data.context.tie.id } : null,
    () => {
      void resource.reload();
    },
  );
  const [pending, setPending] = useState(false);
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
      resource.setData(await operation(resource.data));
      setNotice(success);
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === "STALE_REVISION") {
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
        setFailure(errorMessage(cause));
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
  if (match.relay) return <div className="space-y-4"><Link href="/scorer">Tugas saya</Link><p>Live {REALTIME_LABEL[realtime.status]}</p><Button variant="outline" disabled={pending} onClick={() => void refetch()}>Muat ulang</Button><Feedback error={failure} success={notice} /><RelayPanel match={match} home={match.context.homeTeam?.displayName ?? 'Kandang'} away={match.context.awayTeam?.displayName ?? 'Tamu'} pending={pending} onCommand={(command, reason) => mutate((current) => scorerApi.relay(api, matchId, { command, expectedRevision: current.revision, ...(reason ? { reason } : {}) }), 'Estafet diperbarui')} /></div>;
  const activeSet = match.sets.find((set) => set.status === "IN_PROGRESS");
  const home =
    match.context.homeTeam?.displayName ?? "Kandang / belum ditentukan";
  const away = match.context.awayTeam?.displayName ?? "Tamu / belum ditentukan";
  const isTerminal =
    match.status === "COMPLETED" || match.status === "CANCELLED";
  const lineupMissing = match.kind === "RUBBER" && match.context.lineup === null;
  // A rubber the decided tie no longer needs was never played: it is not a "result", and
  // nobody called it off, so it reads as unplayed rather than cancelled.
  const unplayed =
    match.kind === "RUBBER" &&
    match.status === "CANCELLED" &&
    match.context.tie?.status === "COMPLETED";
  const canStart = match.status === "SCHEDULED" || match.status === "READY";
  const canReportOutcome =
    !isTerminal && match.homeTeamId !== null && match.awayTeamId !== null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <Button asChild variant="ghost">
          <Link href="/scorer">
            <ArrowLeft className="size-4" />
            Tugas saya
          </Link>
        </Button>
        <div className="flex items-center gap-2">
          <Badge variant="outline">
            Live {REALTIME_LABEL[realtime.status]}
          </Badge>
          <Button
            variant="outline"
            onClick={() => void refetch()}
            disabled={pending}
          >
            <RefreshCw className="size-4" />
            Muat ulang
          </Button>
        </div>
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
                {match.context.tournament.name} · {match.context.category.name}
              </p>
              <CardTitle className="mt-1">{match.roundLabel}</CardTitle>
              <CardDescription>
                {match.context.court?.name ?? "Lapangan belum ditentukan"} ·
                Revisi {match.revision}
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
        <CardContent>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-center">
            <div>
              <p className="text-sm text-slate-500">Kandang</p>
              <p className="text-lg font-bold">{home}</p>
              <p className="mt-1 text-2xl font-black">{unplayed ? "—" : match.homeSetsWon}</p>
            </div>
            <p className="font-semibold text-slate-400">gim</p>
            <div>
              <p className="text-sm text-slate-500">Tamu</p>
              <p className="text-lg font-bold">{away}</p>
              <p className="mt-1 text-2xl font-black">{unplayed ? "—" : match.awaySetsWon}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <RubberContext match={match} home={home} away={away} />

      <Feedback error={failure} success={notice} />

      {unplayed ? (
        <Card>
          <CardHeader>
            <CardTitle>Partai tidak dimainkan</CardTitle>
            <CardDescription>
              Pemenang beregu sudah ditentukan. Tombol skor sudah dikunci.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : isTerminal ? (
        <Card>
          <CardHeader>
            <CardTitle>Hasil akhir</CardTitle>
            <CardDescription>
              Tombol skor sudah dikunci.
            </CardDescription>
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

      {canStart ? (
        <Card>
          <CardHeader>
            <CardTitle>Mulai pertandingan</CardTitle>
            <CardDescription>
              Mengecek lapangan dan tim sebelum pertandingan dimulai.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              size="lg"
              className="w-full"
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

      {match.status === "IN_PROGRESS" && activeSet === undefined ? (
        <Card>
          <CardHeader>
            <CardTitle>Gim berikutnya</CardTitle>
            <CardDescription>Mulai gim berikutnya.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              size="lg"
              className="w-full"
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

      {match.status === "IN_PROGRESS" && activeSet ? (
        <LiveSet
          match={match}
          setNumber={activeSet.setNumber}
          pending={pending}
          mutate={mutate}
        />
      ) : null}

      {match.sets.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{isTerminal ? "Skor per gim" : "Riwayat gim"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {match.sets.map((set) => (
              <div
                key={set.setNumber}
                className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-3 rounded-lg bg-slate-50 p-3 text-sm"
              >
                <span>Gim {set.setNumber}</span>
                <strong>{set.homeScore}</strong>
                <span>–</span>
                <strong>{set.awayScore}</strong>
                <Badge variant="secondary">
                  {set.status === "COMPLETED" ? "Selesai" : "Berjalan"}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {!isTerminal ? (
        <Card>
          <CardHeader>
            <CardTitle>Hasil pertandingan</CardTitle>
            <CardDescription>
              Semua aksi ini dicek. Walkover tidak membuat skor reli
              buatan.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            <ConfirmAction
              label="Selesaikan pertandingan"
              title="Selesaikan pertandingan ini?"
              description="Server menolak jika gim yang tercatat belum menghasilkan pemenang yang sah."
              disabled={pending}
              onConfirm={() =>
                void mutate(
                  (current) =>
                    scorerApi.complete(api, matchId, current.revision),
                  "Pertandingan selesai.",
                )
              }
            />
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
    </div>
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
  const [homeScore, setHomeScore] = useState(String(set.homeScore));
  const [awayScore, setAwayScore] = useState(String(set.awayScore));
  useEffect(() => {
    setHomeScore(String(set.homeScore));
    setAwayScore(String(set.awayScore));
  }, [set.awayScore, set.homeScore]);
  const home = match.context.homeTeam?.displayName ?? "Kandang";
  const away = match.context.awayTeam?.displayName ?? "Tamu";
  return (
    <Card className="border-brand-300">
      <CardHeader>
        <CardTitle>Gim {setNumber}</CardTitle>
        <CardDescription>
          Tekan sekali setiap reli. Sistem menentukan apakah skor dan akhir gim
          sah.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Button
            aria-label={`Poin untuk ${home}`}
            className="h-32 flex-col text-lg"
            disabled={pending}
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
            <span className="text-4xl font-black">{set.homeScore}</span>+ {home}
          </Button>
          <Button
            aria-label={`Poin untuk ${away}`}
            className="h-32 flex-col bg-sky-700 text-lg hover:bg-sky-800"
            disabled={pending}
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
            <span className="text-4xl font-black">{set.awayScore}</span>+ {away}
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <ConfirmAction
            label="Batalkan 1 poin (perkiraan)"
            title="Batalkan satu poin?"
            description="Riwayat poin tidak disimpan, jadi ini mengurangi poin tim yang unggul. Pakai koreksi skor jika perlu angka pasti."
            disabled={pending}
            icon={<Minus className="size-4" />}
            onConfirm={() =>
              void mutate(
                (current) =>
                  scorerApi.undo(api, match.id, setNumber, current.revision),
                "Satu poin dibatalkan.",
              )
            }
          />
          <ConfirmAction
            label="Selesaikan gim"
            title="Selesaikan gim ini?"
            description="Sistem mengecek skor terhadap aturan pertandingan ini."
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
        </div>
        <div className="rounded-xl border border-slate-200 p-4">
          <p className="font-semibold">Koreksi skor</p>
          <p className="mt-1 text-sm text-slate-500">
            Isi skor yang benar saat ini. Riwayat poin tidak dibuat ulang.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="text-sm">
              {home}
              <Input
                aria-label="Koreksi skor kandang"
                min={0}
                type="number"
                value={homeScore}
                onChange={(event) => setHomeScore(event.target.value)}
              />
            </label>
            <label className="text-sm">
              {away}
              <Input
                aria-label="Koreksi skor tamu"
                min={0}
                type="number"
                value={awayScore}
                onChange={(event) => setAwayScore(event.target.value)}
              />
            </label>
          </div>
          <Button
            variant="outline"
            className="mt-3 w-full"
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
      </CardContent>
    </Card>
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
        <Button variant="outline" disabled={disabled}>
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
        <Button variant="outline" disabled={disabled}>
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
            disabled={!teamId}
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
