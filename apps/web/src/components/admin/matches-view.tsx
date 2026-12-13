"use client";

import { resolveTimeZone, type MatchSummary } from "@tournament/contracts";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileSpreadsheet,
  MapPin,
  Megaphone,
  Printer,
  Swords,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";

import { AutoSchedulePanel } from "@/components/admin/auto-schedule-panel";
import { DownloadLink } from "@/components/admin/download-link";
import { defaultDay, matchDays, ResultsExport } from "@/components/admin/results-export";
import { errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorState, LoadingState, EmptyState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";
import { dayKeyOf, longDay, timeOf, zoneLabel } from "@/lib/export/competition-export";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";
import { isTie, scoreOf } from "@/lib/team-tie";
import { compareSchedule, playDay, turnLabel } from "@/lib/schedule-slot";

/** Rows per page of the match table. */
const PAGE_SIZE = 25;
/** Day filter values besides a day key (YYYY-MM-DD). */
const ALL_DAYS = "all";
const UNSCHEDULED = "none";

export interface MatchLookups {
  readonly tournamentId: string;
  readonly teams: Map<string, string>;
  readonly courts: Map<string, string>;
  readonly categories: Map<string, string>;
}

/** Names for the ids a match carries: teams, courts and categories of its tournament. */
export async function loadMatchLookups(
  api: ApiClient,
  scope: { tournamentId?: string | null; categoryId?: string | null },
): Promise<MatchLookups | null> {
  const tournamentId =
    scope.tournamentId ??
    (scope.categoryId
      ? (await adminApi.categories.get(api, scope.categoryId)).tournamentId
      : null);
  if (!tournamentId) return null;
  const [categories, courts] = await Promise.all([
    adminApi.categories.list(api, tournamentId),
    adminApi.courts.list(api, tournamentId),
  ]);
  const teamPages = await Promise.all(
    categories.data.map((category) => adminApi.teams.list(api, category.id)),
  );
  return {
    tournamentId,
    teams: new Map(
      teamPages.flatMap((page) =>
        page.data.map((team) => [team.id, team.displayName] as const),
      ),
    ),
    courts: new Map(courts.data.map((court) => [court.id, court.name])),
    categories: new Map(
      categories.data.map((category) => [category.id, category.name]),
    ),
  };
}

export function MatchesView() {
  const { api } = useAuth();
  const searchParams = useSearchParams();
  const tournamentId = searchParams.get("tournamentId") ?? undefined;
  const categoryId = searchParams.get("categoryId") ?? undefined;
  const [status, setStatus] = useState("");
  const [shownCategory, setShownCategory] = useState("");
  // `?day=` (e.g. from a finished import) opens that day; null until someone picks one.
  const [chosenDay, setChosenDay] = useState<string | null>(searchParams.get("day"));
  const hasFilter = tournamentId !== undefined || categoryId !== undefined;
  const resource = useAdminResource(async () => {
    if (!hasFilter) return null;
    const [matches, lookups] = await Promise.all([
      adminApi.matches
        .list(api, {
          tournamentId,
          categoryId,
          status: status || undefined,
        } as Parameters<typeof adminApi.matches.list>[1])
        .then((result) => result.data),
      loadMatchLookups(api, { tournamentId, categoryId }),
    ]);
    const tournament = lookups ? await adminApi.tournaments.get(api, lookups.tournamentId) : null;
    return { matches, lookups, tournament };
  }, [api, tournamentId, categoryId, status, hasFilter]);
  const timeZone = resolveTimeZone(resource.data?.tournament?.timezone);
  const days = resource.data ? matchDays(resource.data.matches, timeZone) : [];
  const autoDay = defaultDay(days, dayKeyOf(new Date().toISOString(), timeZone));
  // ALL_DAYS shows everything; a day with no match left (another status filter) falls back.
  const day = chosenDay === ALL_DAYS ? ALL_DAYS : chosenDay !== null && (days.includes(chosenDay) || chosenDay === UNSCHEDULED) ? chosenDay : autoDay ?? ALL_DAYS;
  const shown = (resource.data?.matches ?? []).filter(
    (match) =>
      (!shownCategory || match.categoryId === shownCategory) &&
      (day === ALL_DAYS ||
        (day === UNSCHEDULED ? playDay(match, timeZone) === null : playDay(match, timeZone) === day)),
  );
  const unscheduled = (resource.data?.matches ?? []).some((match) => playDay(match, timeZone) === null);
  const subscription =
    categoryId === undefined
      ? tournamentId === undefined
        ? null
        : { scope: "TOURNAMENT" as const, id: tournamentId }
      : { scope: "CATEGORY" as const, id: categoryId };
  useRealtimeInvalidation(subscription, () => {
    void resource.reload();
  });
  const heading = (
    <PageHeading
      eyebrow="Operasional turnamen"
      title="Pertandingan"
      description="Pantau status, jadwal, lapangan, dan pencatat skor setiap pertandingan."
    />
  );
  if (!hasFilter)
    return (
      <>
        {heading}
        <TournamentPicker
          description="Pilih turnamen untuk melihat pertandingannya."
          linkFor={(id) => `/admin/matches?tournamentId=${id}`}
        />
      </>
    );
  return (
    <>
      {heading}
      {resource.data?.lookups ? (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <DownloadLink
            tone="light"
            label="Unduh / cetak jadwal per hari"
            href={`/print/tournaments/${resource.data.lookups.tournamentId}/schedule${categoryId ? `?categoryId=${categoryId}` : ""}`}
          />
          <p className="text-xs text-slate-500">Urutan main per lapangan, bisa disimpan sebagai PDF atau Excel.</p>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <Button asChild size="sm" variant="outline">
              <Link href={`/admin/schedule-import?tournamentId=${resource.data.lookups.tournamentId}`}>
                <FileSpreadsheet aria-hidden="true" className="size-4" />
                Impor jadwal PBSI
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link href={`/admin/call-desk?tournamentId=${resource.data.lookups.tournamentId}`}>
                <Megaphone aria-hidden="true" className="size-4" />
                Meja panggil
              </Link>
            </Button>
          </div>
        </div>
      ) : null}
      {resource.data?.lookups && days.length > 0 ? (
        <div className="mb-4">
          <ResultsExport
            matches={resource.data.matches}
            lookups={resource.data.lookups}
            day={day === ALL_DAYS || day === UNSCHEDULED ? null : day}
            timeZone={timeZone}
            tournamentName={resource.data.tournament?.name ?? "turnamen"}
          />
        </div>
      ) : null}
      {resource.data?.lookups ? (
        <AutoSchedulePanel
          tournamentId={resource.data.lookups.tournamentId}
          onSaved={() => void resource.reload()}
        />
      ) : null}
      <div className="mb-5 grid max-w-3xl gap-4 sm:grid-cols-3">
        <Field label="Hari">
          <select
            className={selectClassName}
            value={day}
            onChange={(event) => setChosenDay(event.target.value)}
          >
            <option value={ALL_DAYS}>Semua hari</option>
            {days.map((key) => (
              <option key={key} value={key}>
                {longDay(key)}
              </option>
            ))}
            {unscheduled ? <option value={UNSCHEDULED}>Belum dijadwalkan</option> : null}
          </select>
        </Field>
        {categoryId === undefined ? (
          <Field label="Filter kategori">
            <select
              className={selectClassName}
              value={shownCategory}
              onChange={(event) => setShownCategory(event.target.value)}
            >
              <option value="">Semua kategori</option>
              {[...(resource.data?.lookups?.categories ?? [])].map(
                ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ),
              )}
            </select>
          </Field>
        ) : null}
        <Field label="Filter status">
          <select
            className={selectClassName}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">Semua status</option>
            <option value="SCHEDULED">{matchStatusLabel.SCHEDULED}</option>
            <option value="READY">{matchStatusLabel.READY}</option>
            <option value="IN_PROGRESS">Sedang berlangsung</option>
            <option value="COMPLETED">{matchStatusLabel.COMPLETED}</option>
            <option value="CANCELLED">{matchStatusLabel.CANCELLED}</option>
          </select>
        </Field>
      </div>
      {!resource.data ? (
        resource.error ? (
          <ErrorState description={errorMessage(resource.error)} />
        ) : (
          <LoadingState label="Memuat pertandingan…" />
        )
      ) : shown.length === 0 ? (
        <EmptyState
          title="Tidak ada pertandingan"
          description={resource.data.matches.length > 0 ? "Tidak ada yang cocok dengan filter ini. Coba hari, kategori, atau status lain." : undefined}
        />
      ) : (
        // A new filter starts again from the first page.
        <MatchTable
          key={`${day}|${shownCategory}|${status}`}
          matches={shown}
          lookups={resource.data.lookups}
          timeZone={timeZone}
          showDate={day === ALL_DAYS}
        />
      )}
    </>
  );
}

function MatchTable({
  matches,
  lookups,
  timeZone,
  showDate,
}: {
  matches: MatchSummary[];
  lookups: MatchLookups | null;
  timeZone: string;
  /** Every day is listed: say which day each match is on. */
  showDate: boolean;
}) {
  const [page, setPage] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const team = (id: string | null) =>
    id === null
      ? "Belum ditentukan"
      : (lookups?.teams.get(id) ?? "Tim tidak dikenal");
  // By time first; within the same time (or none yet), by category in the tournament's
  // order and then by match number, so unscheduled matches read in playing order.
  const categoryOrder = new Map(
    [...(lookups?.categories.keys() ?? [])].map((id, index) => [id, index]),
  );
  const sorted = [...matches].sort(
    (a, b) =>
      compareSchedule(a, b, timeZone) ||
      (categoryOrder.get(a.categoryId) ?? 999) -
        (categoryOrder.get(b.categoryId) ?? 999) ||
      (a.matchNumber ?? 0) - (b.matchNumber ?? 0),
  );
  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const rows = sorted.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const goTo = (next: number) => {
    setPage(next);
    top.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };
  return (
    <div ref={top} className="scroll-mt-4">
    <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
            <Swords aria-hidden="true" className="size-5" />
          </span>
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Daftar pertandingan
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Diurutkan dari jadwal paling awal, lalu per kategori dan nomor
              partai. Pertandingan tanpa jadwal ada di bagian akhir.
            </p>
          </div>
        </div>
        <Badge variant="outline" className="bg-white">
          {matches.length} pertandingan
        </Badge>
      </div>
      <CardContent className="p-0">
        <Table className="min-w-[850px]">
          <TableHeader className="bg-slate-50/80 text-[11px] uppercase tracking-wider">
            <TableRow className="hover:bg-transparent">
              <TableHead>Kategori · putaran</TableHead>
              <TableHead>Peserta</TableHead>
              <TableHead>Hasil</TableHead>
              <TableHead>Jadwal</TableHead>
              <TableHead className="text-right">Aksi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((match) => (
              <TableRow
                key={match.id}
                className={
                  match.status === "IN_PROGRESS"
                    ? "bg-sky-50/40 hover:bg-sky-50/70"
                    : undefined
                }
              >
                <TableCell className="w-48 align-top">
                  <p className="font-semibold leading-relaxed text-slate-900">
                    {lookups?.categories.get(match.categoryId) ?? "Kategori"}
                  </p>
                  <p className="mt-2 text-xs text-slate-500">
                    {match.matchNumber ? `#${match.matchNumber} · ` : ""}
                    {match.roundLabel}
                    {isTie(match) ? " · beregu" : ""}
                  </p>
                </TableCell>
                <TableCell className="min-w-64 max-w-96">
                  <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 shadow-sm">
                    <p
                      className={
                        match.winnerTeamId === match.homeTeamId &&
                        match.winnerTeamId !== null
                          ? "break-words font-semibold leading-relaxed text-brand-700"
                          : "break-words font-medium leading-relaxed text-slate-700"
                      }
                    >
                      {team(match.homeTeamId)}
                    </p>
                    <div
                      aria-hidden="true"
                      className="my-1.5 flex items-center gap-2"
                    >
                      <span className="h-px flex-1 bg-slate-100" />
                      <span className="text-[9px] font-semibold uppercase tracking-widest text-slate-400">
                        vs
                      </span>
                      <span className="h-px flex-1 bg-slate-100" />
                    </div>
                    <p
                      className={
                        match.winnerTeamId === match.awayTeamId &&
                        match.winnerTeamId !== null
                          ? "break-words font-semibold leading-relaxed text-brand-700"
                          : "break-words font-medium leading-relaxed text-slate-700"
                      }
                    >
                      {team(match.awayTeamId)}
                    </p>
                  </div>
                </TableCell>
                <TableCell>
                  <MatchStatusBadge status={match.status} />
                  {(match.status === "COMPLETED" ||
                    match.status === "IN_PROGRESS") && (
                    <p className="mt-2 whitespace-nowrap text-xl font-bold tabular-nums tracking-wide text-slate-900">
                      {scoreOf(match).home}–{scoreOf(match).away}
                      {isTie(match) ? (
                        <span className="ml-1 font-sans text-xs text-slate-500">
                          partai
                        </span>
                      ) : null}
                    </p>
                  )}
                  {match.resultType && match.resultType !== "NORMAL" && (
                    <p className="mt-1 text-xs text-slate-500">
                      {resultTypeLabel[match.resultType]}
                    </p>
                  )}
                </TableCell>
                <TableCell className="min-w-44">
                  {match.scheduledAt ? (
                    <div className="space-y-1.5">
                      {showDate ? (
                        <p className="flex items-center gap-2 text-xs text-slate-500">
                          <CalendarDays
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          {longDay(dayKeyOf(match.scheduledAt, timeZone))}
                        </p>
                      ) : null}
                      <p className="flex items-center gap-2 font-semibold tabular-nums text-slate-900">
                        <Clock3
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-slate-400"
                        />
                        {timeOf(match.scheduledAt, timeZone)} {zoneLabel(timeZone)}
                      </p>
                    </div>
                  ) : turnLabel(match) ? (
                    <div className="space-y-1.5">
                      {showDate ? (
                        <p className="flex items-center gap-2 text-xs text-slate-500">
                          <CalendarDays aria-hidden="true" className="size-3.5 shrink-0" />
                          {longDay(match.scheduledDay!)}
                        </p>
                      ) : null}
                      <p className="flex items-center gap-2 font-semibold text-slate-900">
                        <Clock3 aria-hidden="true" className="size-3.5 shrink-0 text-slate-400" />
                        {turnLabel(match)}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">Belum dijadwalkan</p>
                  )}
                  <p className="mt-2 flex items-center gap-2 text-xs text-slate-500">
                    <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
                    {match.courtId
                      ? (lookups?.courts.get(match.courtId) ?? "Lapangan")
                      : "Belum ada lapangan"}
                  </p>
                </TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  {match.status === "COMPLETED" && match.kind !== "TIE" && !match.relay ? (
                    <Button asChild size="sm" variant="outline" className="mr-2 min-h-10 rounded-xl">
                      <a
                        href={`/print/matches/${match.id}/scoresheet`}
                        target="_blank"
                        rel="noreferrer"
                        title="Cetak scoresheet"
                        aria-label={`Cetak scoresheet pertandingan #${match.matchNumber ?? ""}`}
                      >
                        <Printer aria-hidden="true" className="size-4" />
                      </a>
                    </Button>
                  ) : null}
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="min-h-10 gap-2 rounded-xl border-brand-200 bg-white text-brand-800 shadow-sm hover:bg-brand-50"
                  >
                    <Link
                      href={`/admin/matches/${match.id}${lookups ? `?tournamentId=${encodeURIComponent(lookups.tournamentId)}` : ""}`}
                    >
                      Kelola
                      <ArrowUpRight aria-hidden="true" className="size-4" />
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 sm:hidden">
          Geser tabel untuk melihat jadwal dan tombol kelola.
        </p>
        {pageCount > 1 ? (
          <nav
            aria-label="Halaman daftar pertandingan"
            className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-sm"
          >
            <p className="text-xs text-slate-500">
              Menampilkan {current * PAGE_SIZE + 1}–{current * PAGE_SIZE + rows.length} dari {sorted.length} pertandingan
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={current === 0}
                onClick={() => goTo(current - 1)}
              >
                <ChevronLeft aria-hidden="true" className="size-4" />
                Sebelumnya
              </Button>
              <span className="text-xs tabular-nums text-slate-600">
                Halaman {current + 1} dari {pageCount}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={current >= pageCount - 1}
                onClick={() => goTo(current + 1)}
              >
                Berikutnya
                <ChevronRight aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </nav>
        ) : null}
      </CardContent>
    </Card>
    </div>
  );
}

function MatchStatusBadge({ status }: { status: MatchSummary["status"] }) {
  const style = {
    SCHEDULED: "bg-amber-50 text-amber-800 ring-amber-600/20",
    READY: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
    IN_PROGRESS: "bg-sky-50 text-sky-800 ring-sky-600/20",
    COMPLETED: "bg-slate-100 text-slate-700 ring-slate-600/15",
    CANCELLED: "bg-rose-50 text-rose-800 ring-rose-600/20",
  }[status];
  const dotStyle = {
    SCHEDULED: "bg-amber-500",
    READY: "bg-emerald-500",
    IN_PROGRESS: "bg-sky-500 motion-safe:animate-pulse",
    COMPLETED: "bg-slate-400",
    CANCELLED: "bg-rose-500",
  }[status];

  return (
    <Badge
      variant="outline"
      className={`gap-1.5 border-0 px-2.5 py-1 ring-1 ring-inset ${style}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${dotStyle}`}
      />
      {matchStatusLabel[status]}
    </Badge>
  );
}
