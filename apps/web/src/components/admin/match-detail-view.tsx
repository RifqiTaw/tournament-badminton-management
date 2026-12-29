"use client";

import {
  adminMatchDetailSchema,
  scheduleMatchRequestSchema,
  schedulesClash,
  type AdminMatchDetail,
  type AdminTeam,
  type Court,
  type MatchSummary,
} from "@tournament/contracts";
import { AlertTriangle, CalendarDays, ClipboardList, Printer, RotateCcw, Save, Swords, Trash2, Trophy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { RelayPanel } from "@/components/relay-panel";
import { ReasonAction } from "@/components/admin/confirm-action";
import { ResultCorrection } from "@/components/admin/result-correction";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { IncidentList } from "@/components/scorer/incident-panel";
import { loadMatchLookups } from "@/components/admin/matches-view";
import {
  RubberTieBanner,
  TieRubbersCard,
} from "@/components/admin/tie-rubbers-card";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import { matchStatusLabel } from "@/lib/labels";
import { dayTurnText } from "@/lib/schedule-slot";
import { rubberTitle } from "@/lib/team-tie";
import { cn } from "@/lib/utils";

const OPEN_STATUSES: readonly MatchSummary["status"][] = [
  "SCHEDULED",
  "READY",
  "IN_PROGRESS",
];

/** What "Hapus partai" can delete: nothing has been played in it. */
const REMOVABLE_STATUSES: readonly MatchSummary["status"][] = [
  "SCHEDULED",
  "READY",
  "CANCELLED",
];

/** What "Kosongkan hasil" can return to not played. */
const PLAYED_STATUSES: readonly MatchSummary["status"][] = [
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
];

export function MatchDetailView({ matchId }: { matchId: string }) {
  const { api } = useAuth();
  const router = useRouter();
  const resource = useAdminResource(async () => {
    const match = await adminApi.matches.get(api, matchId);
    // Courts and names come from the match's own category → tournament, so the page
    // works whichever link it was opened from.
    const lookups = await loadMatchLookups(api, { categoryId: match.categoryId });
    // The tournament's other bookings and its match length tell which courts are free.
    const [courts, bookings, tournament] = lookups
      ? await Promise.all([
          adminApi.courts
            .list(api, lookups.tournamentId)
            .then((page) => page.data),
          adminApi.matches
            .list(api, { tournamentId: lookups.tournamentId })
            .then((page) => page.data),
          adminApi.tournaments.get(api, lookups.tournamentId),
        ])
      : [[], [], null];
    // TEAM NORMAL: a tie shows its rubbers, a rubber shows its tie; both need the squads'
    // rosters to name the players on court. Ordinary matches fetch none of this.
    const [teams, rubbers, tie] = await Promise.all([
      match.kind === "SINGLE"
        ? Promise.resolve<AdminTeam[]>([])
        : adminApi.teams.list(api, match.categoryId).then((page) => page.data),
      match.kind === "TIE"
        ? adminApi.matches
            .list(api, { parentMatchId: match.id })
            .then((page) =>
              Promise.all(page.data.map((rubber) => adminApi.matches.get(api, rubber.id))),
            )
        : Promise.resolve<AdminMatchDetail[]>([]),
      match.kind === "RUBBER" && match.parentMatchId !== null
        ? adminApi.matches.get(api, match.parentMatchId)
        : Promise.resolve<AdminMatchDetail | null>(null),
    ]);
    return {
      teams,
      rubbers,
      tie,
      match,
      courts,
      bookings,
      durationMinutes: tournament?.matchDurationMinutes ?? 30,
      lookups,
    };
  }, [api, matchId]);
  // A tie changes whenever one of its rubbers does, yet its own revision moves only when
  // its result does, and a rubber's page shows its tie's score: both watch the whole
  // category and refetch on any event, rather than trusting one match's revision.
  const teamKind = resource.data !== null && resource.data.match.kind !== "SINGLE";
  useRealtimeInvalidation(
    teamKind && resource.data
      ? { scope: "CATEGORY", id: resource.data.match.categoryId }
      : { scope: "MATCH", id: matchId },
    () => {
      void resource.reload();
    },
    teamKind ? undefined : resource.data?.match.revision,
  );
  const mutation = useAdminMutation();
  // The form shows the stored schedule until the organiser edits it, and only what they
  // edited is kept. Drafts are dropped when this match's stored schedule itself changes
  // (a save, or another organiser) — not on the reloads any match in the tournament can
  // trigger, which would wipe a time still being typed.
  const storedCourtId = resource.data?.match.courtId ?? "";
  const storedScheduledAt = resource.data?.match.scheduledAt ?? null;
  // A day with no time yet (from an order of play like "Sat 12/12/2026 #1"); only kept
  // while there is no time.
  const storedDay = resource.data?.match.scheduledDay ?? "";
  const storedTurn = resource.data?.match.turn ? String(resource.data.match.turn) : "";
  const [courtDraft, setCourtId] = useState<string | null>(null);
  const [timeDraft, setScheduledAt] = useState<string | null>(null);
  const [dayDraft, setScheduledDay] = useState<string | null>(null);
  const [turnDraft, setTurn] = useState<string | null>(null);
  const storedKey = `${matchId}|${storedCourtId}|${storedScheduledAt ?? ""}|${storedDay}|${storedTurn}`;
  const [seenKey, setSeenKey] = useState(storedKey);
  if (seenKey !== storedKey) {
    setSeenKey(storedKey);
    setCourtId(null);
    setScheduledAt(null);
    setScheduledDay(null);
    setTurn(null);
  }
  const courtId = courtDraft ?? storedCourtId;
  const scheduledAt = timeDraft ?? (storedScheduledAt ? toLocalInput(storedScheduledAt) : "");
  const scheduledDay = dayDraft ?? storedDay;
  const turn = turnDraft ?? storedTurn;
  if (!resource.data)
    return resource.error ? (
      <ErrorState description={errorMessage(resource.error)} />
    ) : (
      <LoadingState label="Memuat pertandingan…" />
    );
  const { match, courts, bookings, durationMinutes, lookups, teams, rubbers, tie } =
    resource.data;
  const isTieMatch = match.kind === "TIE";
  const isRubberMatch = match.kind === "RUBBER";
  const team = (id: string | null) =>
    id === null
      ? "Belum ditentukan"
      : (lookups?.teams.get(id) ?? "Tim tidak dikenal");
  const courtName = match.courtId
    ? (lookups?.courts.get(match.courtId) ?? "Lapangan")
    : "Belum ada lapangan";
  const categoryName = lookups?.categories.get(match.categoryId) ?? "Kategori";

  const startIso = scheduledAt ? new Date(scheduledAt).toISOString() : null;
  const others = bookings.filter(
    (booking) =>
      booking.id !== match.id &&
      OPEN_STATUSES.includes(booking.status) &&
      booking.scheduledAt !== null,
  );
  const range = (iso: string) =>
    `${clock(iso)}–${clock(new Date(new Date(iso).getTime() + durationMinutes * 60_000).toISOString())}`;
  const availability = (court: Court): { usable: boolean; note: string } => {
    if (court.status === "UNAVAILABLE")
      return { usable: false, note: "ditutup" };
    const clash =
      startIso === null
        ? undefined
        : others.find(
            (booking) =>
              booking.courtId === court.id &&
              schedulesClash(booking.scheduledAt!, startIso, durationMinutes),
          );
    if (clash)
      return { usable: false, note: `terpakai ${range(clash.scheduledAt!)}` };
    if (court.status === "IN_USE")
      return { usable: true, note: "sedang dipakai sekarang" };
    return {
      usable: true,
      note: startIso === null ? "tersedia" : "kosong di jam ini",
    };
  };
  const selectedCourt = courts.find((court) => court.id === courtId);
  const selectedAvailability = selectedCourt
    ? availability(selectedCourt)
    : null;
  const teamIds = [match.homeTeamId, match.awayTeamId].filter(
    (id): id is string => id !== null,
  );
  const teamClash =
    startIso === null
      ? undefined
      : others.find(
          (booking) =>
            schedulesClash(booking.scheduledAt!, startIso, durationMinutes) &&
            [booking.homeTeamId, booking.awayTeamId].some(
              (id) => id !== null && teamIds.includes(id),
            ),
        );
  const freeCount = courts.filter((court) => availability(court).usable).length;

  async function saveSchedule() {
    // A time always wins: with one, the day and turn are cleared; without one, the day
    // (and its turn) keep the match on that day's order of play.
    const dayOnly = startIso === null && scheduledDay !== "";
    const parsed = scheduleMatchRequestSchema.safeParse({
      courtId: courtId || null,
      scheduledAt: startIso,
      scheduledDay: dayOnly ? scheduledDay : null,
      turn: dayOnly && turn.trim() !== "" ? Number(turn) : null,
    });
    if (!parsed.success) {
      await mutation.run(
        () =>
          Promise.reject(
            new Error(parsed.error.issues[0]?.message ?? "Jadwal tidak valid"),
          ),
        "",
      );
      return;
    }
    const updated = await mutation.run(
      () => adminApi.matches.schedule(api, match.id, parsed.data),
      "Jadwal pertandingan disimpan.",
    );
    if (updated) resource.setData({ ...resource.data!, match: updated });
  }

  return (
    <>
      <PageHeading
        eyebrow={`${categoryName} · ${isRubberMatch ? rubberTitle(match) : isTieMatch ? "pertandingan beregu" : "kelola pertandingan"}`}
        title={`${team(match.homeTeamId)} vs ${team(match.awayTeamId)}`}
        description={`${match.roundLabel} · ${match.scheduledAt ? new Date(match.scheduledAt).toLocaleString("id-ID") : dayTurnText(match) ?? "belum dijadwalkan"} · ${courtName}`}
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Badge
              variant={match.status === "IN_PROGRESS" ? "destructive" : "default"}
            >
              {matchStatusLabel[match.status]}
            </Badge>
            {isTieMatch || match.relay ? null : (
              <Button asChild size="sm" variant="outline">
                <a href={`/print/matches/${match.id}/scoresheet`} target="_blank" rel="noreferrer">
                  <Printer aria-hidden="true" className="size-4" />
                  Cetak scoresheet
                </a>
              </Button>
            )}
          </div>
        }
      />
      <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <Card className="overflow-hidden rounded-3xl border-slate-200 bg-white text-slate-900 shadow-sm">
            <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-brand-50/60 via-white to-slate-50 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="flex items-center gap-2"><Swords aria-hidden="true" className="size-5 text-brand-700" />Peserta dan hasil</CardTitle>
                <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-600">{match.relay ? "Poin estafet" : isTieMatch ? "Skor partai" : "Gim"}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{match.roundLabel}</p>
            </CardHeader>
            <CardContent className="p-4 sm:p-6">
              <div className="space-y-3">
                {([
                  { id: match.homeTeamId, label: "Tim kandang", score: match.relay ? match.relay.homeScore : isTieMatch ? match.homeRubbersWon : match.homeSetsWon },
                  { id: match.awayTeamId, label: "Tim tamu", score: match.relay ? match.relay.awayScore : isTieMatch ? match.awayRubbersWon : match.awaySetsWon },
                ]).map((side) => {
                  const won = side.id !== null && side.id === match.winnerTeamId;
                  return <div key={side.label} className={cn("flex items-center justify-between gap-3 rounded-2xl border p-4 sm:p-5", won ? "border-brand-200 bg-brand-50/60" : "border-slate-200 bg-slate-50/60")}>
                    <div className="min-w-0">
                      <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">{side.label}</p>
                      <p className="mt-2 break-words text-lg font-semibold leading-snug sm:text-xl">{team(side.id)}</p>
                      {won && <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700"><Trophy aria-hidden="true" className="size-3.5" />Pemenang</span>}
                    </div>
                    <span aria-label={`Skor ${team(side.id)}`} className={cn("flex min-h-16 min-w-16 shrink-0 items-center justify-center rounded-xl px-3 text-4xl font-bold tabular-nums", won ? "bg-brand-100 text-brand-800" : "bg-white text-slate-800 ring-1 ring-slate-200")}>{side.score}</span>
                  </div>;
                })}
              </div>
              {!match.winnerTeamId && <p className="mt-4 text-xs text-slate-500">{match.status === "IN_PROGRESS" ? "Pertandingan sedang berlangsung. Hasil belum final." : "Pemenang belum ditentukan."}</p>}
            </CardContent>
          </Card>
          {isRubberMatch && tie ? (
            <RubberTieBanner
              tie={tie}
              rubber={match}
              teamName={team}
              tournamentId={lookups?.tournamentId ?? null}
            />
          ) : null}
          {match.relay ? <RelayPanel match={match} home={team(match.homeTeamId)} away={team(match.awayTeamId)} pending={mutation.pending} onCommand={async (command, reason) => { await mutation.run(() => api.request('/admin/matches/' + match.id + '/relay', adminMatchDetailSchema, { method: 'POST', auth: true, body: { command, expectedRevision: match.revision, ...(reason ? { reason } : {}) } }), 'Estafet diperbarui'); await resource.reload(); }} /> : isTieMatch ? (
            <TieRubbersCard
              api={api}
              tie={match}
              rubbers={rubbers}
              teams={teams}
              teamName={team}
              tournamentId={lookups?.tournamentId ?? null}
              onChanged={() => void resource.reload()}
            />
          ) : (
          <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
            <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="flex items-center gap-2"><ClipboardList aria-hidden="true" className="size-5 text-brand-700" />Skor per gim</CardTitle>
                {match.status === "COMPLETED" && match.resultType === "NORMAL" ? (
                  <ResultCorrection
                    match={match}
                    home={team(match.homeTeamId)}
                    away={team(match.awayTeamId)}
                    onCorrected={(updated) => resource.setData({ ...resource.data!, match: updated })}
                  />
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="p-4 sm:p-5">
              {match.sets.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Belum ada gim yang dimainkan.
                </p>
              ) : (
                <Table className="min-w-[480px]">
                  <TableHeader className="bg-slate-50 text-xs uppercase tracking-wide">
                    <TableRow>
                      <TableHead>Gim</TableHead>
                      <TableHead>Skor</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Pemenang</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {match.sets.map((set) => (
                      <TableRow key={set.setNumber}>
                        <TableCell><span className="flex size-8 items-center justify-center rounded-lg bg-slate-100 font-semibold tabular-nums text-slate-600">{set.setNumber}</span></TableCell>
                        <TableCell className="whitespace-nowrap text-xl font-bold tabular-nums text-slate-900">
                          {set.homeScore}–{set.awayScore}
                        </TableCell>
                        <TableCell>
                          <Badge variant={set.status === "COMPLETED" ? "secondary" : "default"}>{set.status === "COMPLETED" ? "Selesai" : "Berjalan"}</Badge>
                        </TableCell>
                        <TableCell>
                          {set.winner === "HOME"
                            ? team(match.homeTeamId)
                            : set.winner === "AWAY"
                              ? team(match.awayTeamId)
                              : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          )}
          {match.incidents && match.incidents.length > 0 ? (
            <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
              <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5">
                <CardTitle>Kartu dan kejadian</CardTitle>
                <CardDescription>Dicatat wasit dari HP lapangan. Tidak tampil di halaman publik.</CardDescription>
              </CardHeader>
              <CardContent className="p-4 sm:p-5">
                <IncidentList incidents={match.incidents} />
              </CardContent>
            </Card>
          ) : null}
        </div>
        <div className="min-w-0 space-y-6">
          {isRubberMatch ? (
            <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
              <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5">
                <CardTitle className="flex items-center gap-2"><CalendarDays aria-hidden="true" className="size-5 text-brand-700" />Jadwal</CardTitle>
                <CardDescription>
                  Partai dimainkan di lapangan dan jam pertandingan beregunya:{" "}
                  {courtName}, {match.scheduledAt
                    ? new Date(match.scheduledAt).toLocaleString("id-ID")
                    : dayTurnText(match) ?? "jam belum dijadwalkan"}
                  . Ubah jadwalnya di halaman pertandingan beregu.
                </CardDescription>
              </CardHeader>
            </Card>
          ) : (
          <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
            <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5">
              <CardTitle className="flex items-center gap-2"><CalendarDays aria-hidden="true" className="size-5 text-brand-700" />Jadwal</CardTitle>
              <CardDescription>
                Isi jam dulu, lalu pilih lapangan. Lapangan yang ditutup atau
                sudah terpakai di jam itu tidak bisa dipilih. Satu pertandingan
                diperkirakan {durationMinutes} menit (bisa diubah di halaman
                turnamen).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 p-5">
              <Field label="Jam main">
                <Input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(event) => setScheduledAt(event.target.value)}
                />
              </Field>
              {startIso === null ? (
                <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
                  <Field label="Hari main (jam menyusul)">
                    <Input
                      type="date"
                      value={scheduledDay}
                      onChange={(event) => setScheduledDay(event.target.value)}
                    />
                  </Field>
                  <Field label="Giliran">
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={999}
                      placeholder="#"
                      disabled={scheduledDay === ""}
                      value={turn}
                      onChange={(event) => setTurn(event.target.value)}
                    />
                  </Field>
                  <p className="col-span-2 -mt-2 text-xs text-slate-500">
                    {scheduledDay === ""
                      ? "Belum tahu jamnya? Isi harinya saja, dan urutan gilirannya kalau ada. Partai tampil di hari itu sebagai \"Giliran #n\"."
                      : "Tampil di hari itu sebagai " + (turn.trim() ? `"Giliran #${turn.trim()}"` : '"Jam menyusul"') + ". Begitu jam main diisi, jam yang dipakai."}
                  </p>
                </div>
              ) : null}
              <Field
                label="Lapangan"
                hint={
                  startIso === null
                    ? "Isi jam main agar bentrok jadwal ikut dicek."
                    : `${freeCount} dari ${courts.length} lapangan bisa dipakai di jam ini.`
                }
              >
                <select
                  className={selectClassName}
                  value={courtId}
                  onChange={(event) => setCourtId(event.target.value)}
                >
                  <option value="">Belum ditentukan</option>
                  {courts.map((court) => {
                    const state = availability(court);
                    return (
                      <option
                        key={court.id}
                        value={court.id}
                        disabled={!state.usable && court.id !== courtId}
                      >
                        {court.name} — {state.note}
                      </option>
                    );
                  })}
                </select>
              </Field>
              {selectedAvailability && !selectedAvailability.usable && (
                <ScheduleWarning>
                  {selectedCourt!.name} {selectedAvailability.note}. Pilih
                  lapangan lain
                  {selectedCourt!.status === "UNAVAILABLE"
                    ? ", atau buka lagi lapangan ini di halaman Lapangan"
                    : " atau ganti jam"}
                  .
                </ScheduleWarning>
              )}
              {teamClash && (
                <ScheduleWarning>
                  Salah satu tim sudah dijadwalkan main pukul{" "}
                  {range(teamClash.scheduledAt!)} (
                  {lookups?.categories.get(teamClash.categoryId) ??
                    "kategori lain"}{" "}
                  · {teamClash.roundLabel}).
                </ScheduleWarning>
              )}
              <Button
                className="min-h-11 w-full gap-2 rounded-xl shadow-sm"
                disabled={mutation.pending}
                onClick={() => void saveSchedule()}
              >
                <Save aria-hidden="true" className="size-4" />
                Simpan jadwal
              </Button>
            </CardContent>
          </Card>
          )}
          <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
            <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-slate-50 to-white p-5">
              <CardTitle className="flex items-center gap-2"><ClipboardList aria-hidden="true" className="size-5 text-brand-700" />Pencatat skor</CardTitle>
              <CardDescription>Tidak perlu menugaskan wasit.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 p-5 text-sm text-slate-600">
              <p>
                Semua anggota komunitas bisa mencatat skor dari halaman <strong>/scorer</strong>.
                Wasit memilih lapangan di HP-nya, lalu pertandingan di lapangan itu muncul
                berurutan sesuai jadwal.
              </p>
              <p>
                {match.courtId
                  ? `Pertandingan ini ada di antrean ${courts.find((court) => court.id === match.courtId)?.name ?? "lapangannya"}.`
                  : "Tentukan lapangan dan jam agar pertandingan ini muncul di antrean wasit."}
              </p>
            </CardContent>
          </Card>
          {PLAYED_STATUSES.includes(match.status) && match.homeTeamId !== null && match.awayTeamId !== null ? (
            <Card className="min-w-0 overflow-hidden rounded-3xl border-red-200 shadow-sm">
              <CardHeader className="border-b border-red-100 bg-red-50/60 p-5">
                <CardTitle className="flex items-center gap-2"><RotateCcw aria-hidden="true" className="size-5 text-red-700" />Kosongkan hasil</CardTitle>
                <CardDescription>
                  Untuk partai tes. Skor, live score, pemenang, dan panggilan lapangan dihapus;
                  partai kembali ke &quot;Terjadwal&quot; dengan jadwal dan peserta yang sama.
                  {isTieMatch ? " Semua partai di pertandingan beregu ini ikut dikosongkan." : ""}
                  {isRubberMatch ? " Hasil pertandingan beregunya dihitung ulang." : ""}
                  {" "}Tutup dulu halaman skor di HP wasit yang memegang partai ini.
                </CardDescription>
              </CardHeader>
              <CardContent className="p-5">
                <ReasonAction
                  label="Kosongkan hasil partai ini"
                  title="Kosongkan hasil partai ini?"
                  description={`${team(match.homeTeamId)} vs ${team(match.awayTeamId)} kembali ke belum dimainkan. Hasil yang dihapus tidak bisa dikembalikan; alasannya dicatat di log.`}
                  variant="destructive"
                  pending={mutation.pending}
                  onConfirm={async (reason) => {
                    const updated = await mutation.run(
                      () => adminApi.matches.resetResult(api, match.id, reason),
                      "Hasil partai dikosongkan.",
                    );
                    if (updated) resource.setData({ ...resource.data!, match: updated });
                  }}
                />
              </CardContent>
            </Card>
          ) : null}
          {match.externalRef !== null && match.kind === "SINGLE" && REMOVABLE_STATUSES.includes(match.status) ? (
            <Card className="min-w-0 overflow-hidden rounded-3xl border-red-200 shadow-sm">
              <CardHeader className="border-b border-red-100 bg-red-50/60 p-5">
                <CardTitle className="flex items-center gap-2"><Trash2 aria-hidden="true" className="size-5 text-red-700" />Hapus partai</CardTitle>
                <CardDescription>
                  Untuk partai hasil impor yang salah atau sudah tidak ada di file Tournament Planner terbaru.
                  Partai dihapus dari jadwal, meja panggil, dan antrean lapangan; kalau sudah dipanggil ke lapangan,
                  panggilannya ikut dibatalkan. Impor ulang file yang masih memuatnya akan membuatnya kembali.
                </CardDescription>
              </CardHeader>
              <CardContent className="p-5">
                <ReasonAction
                  label="Hapus partai ini"
                  title="Hapus partai ini?"
                  description={`${team(match.homeTeamId)} vs ${team(match.awayTeamId)} (${match.externalRef}) dihapus permanen. Alasannya dicatat di log.`}
                  variant="destructive"
                  pending={mutation.pending}
                  onConfirm={async (reason) => {
                    const removed = await mutation.run(
                      () => adminApi.matches.remove(api, match.id, reason),
                      "Partai dihapus.",
                    );
                    if (removed)
                      router.push(`/admin/matches?categoryId=${match.categoryId}${lookups ? `&tournamentId=${lookups.tournamentId}` : ""}`);
                  }}
                />
              </CardContent>
            </Card>
          ) : null}
          <Feedback error={mutation.error} success={mutation.success} />
        </div>
      </div>
    </>
  );
}

function ScheduleWarning({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900"
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** "10.30" in the organiser's local time, matching the datetime input. */
function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `datetime-local` wants local wall time, not the UTC slice of an ISO string. */
function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
