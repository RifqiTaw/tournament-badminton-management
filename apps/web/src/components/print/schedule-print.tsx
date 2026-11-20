"use client";

import type { MatchSummary } from "@tournament/contracts";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PrintFrame, PrintHeading, PrintPending, ToolbarSelect } from "@/components/print/print-shell";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import {
  dayKeyOf,
  longDay,
  scheduleByDay,
  scheduleSheets,
  scoreText,
  teamName,
  zoneLabel,
  type MatchDescriber,
  type Names,
  type ScheduleEntry,
} from "@/lib/export/competition-export";
import { downloadXlsx } from "@/lib/export/xlsx";
import { cn } from "@/lib/utils";

type Layout = "board" | "court";
const NO_COURT = "__none__";

/**
 * The order of play for a tournament: every scheduled fixture, by day, either as one
 * board with a column per court (for the venue wall) or one page per court (for the
 * officials at that court).
 */
export function SchedulePrint({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const searchParams = useSearchParams();
  const [categoryFilter, setCategoryFilter] = useState(searchParams.get("categoryId") ?? "all");
  const [dayFilter, setDayFilter] = useState(searchParams.get("date") ?? "all");
  const [layout, setLayout] = useState<Layout>(searchParams.get("layout") === "court" ? "court" : "board");

  const resource = useAdminResource(async () => {
    const [tournament, categories, courts, matches] = await Promise.all([
      adminApi.tournaments.get(api, tournamentId),
      adminApi.categories.list(api, tournamentId),
      adminApi.courts.list(api, tournamentId),
      adminApi.matches.list(api, { tournamentId }),
    ]);
    const teamPages = await Promise.all(categories.data.map((category) => adminApi.teams.list(api, category.id)));
    return {
      tournament,
      matches: matches.data,
      lookups: {
        names: new Map(teamPages.flatMap((page) => page.data.map((team) => [team.id, team.displayName] as const))) as Names,
        courts: new Map(courts.data.map((court) => [court.id, court.name])) as Names,
        categories: new Map(categories.data.map((category) => [category.id, { name: category.name, code: category.code }])),
      } satisfies MatchDescriber,
    };
  }, [api, tournamentId]);

  if (!resource.data) return <PrintPending error={resource.error} label="Menyiapkan jadwal…" />;
  const { tournament, matches, lookups } = resource.data;
  const timeZone = tournament.timezone;

  const inCategory = matches.filter((match) => categoryFilter === "all" || match.categoryId === categoryFilter);
  const allDays = scheduleByDay(inCategory, timeZone);
  const days = [...allDays].filter(([day]) => dayFilter === "all" || day === dayFilter);
  const exported = dayFilter === "all"
    ? inCategory
    : inCategory.filter((match) => match.scheduledAt !== null && dayKeyOf(match.scheduledAt, timeZone) === dayFilter);
  const unscheduled = inCategory.filter((match) => match.scheduledAt === null && match.status !== "CANCELLED").length;
  const categoryName = categoryFilter === "all" ? null : lookups.categories.get(categoryFilter)?.name ?? null;
  const title = ["Jadwal pertandingan", categoryName, dayFilter === "all" ? null : longDay(dayFilter)].filter(Boolean).join(" - ");

  const controls = (
    <>
      <ToolbarSelect
        label="Hari"
        value={dayFilter}
        onChange={setDayFilter}
        options={[{ value: "all", label: "Semua hari" }, ...[...allDays.keys()].map((day) => ({ value: day, label: longDay(day) }))]}
      />
      <ToolbarSelect
        label="Kategori"
        value={categoryFilter}
        onChange={setCategoryFilter}
        options={[{ value: "all", label: "Semua kategori" }, ...[...lookups.categories].map(([id, category]) => ({ value: id, label: category.name }))]}
      />
      <ToolbarSelect<Layout>
        label="Tampilan"
        value={layout}
        onChange={setLayout}
        options={[
          { value: "board", label: "Papan semua lapangan" },
          { value: "court", label: "Per lapangan" },
        ]}
      />
    </>
  );

  return (
    <PrintFrame
      documentTitle={`${title} - ${tournament.name}`}
      orientation={layout === "board" ? "landscape" : "portrait"}
      backHref={`/admin/matches?tournamentId=${tournamentId}`}
      controls={controls}
      onExcel={() => downloadXlsx(`${title} - ${tournament.name}`, scheduleSheets({ matches: exported, timeZone, ...lookups }))}
    >
      {days.length === 0 ? (
        <>
          <PrintHeading tournament={tournament} title={title} />
          <p className="py-10 text-center text-slate-500">Belum ada pertandingan yang dijadwalkan.</p>
        </>
      ) : layout === "board" ? (
        days.map(([day, entries], index) => (
          <section key={day} className={cn(index > 0 && "print-break-before")}>
            <PrintHeading tournament={tournament} title={longDay(day)} subtitle={subtitle(categoryName, timeZone, entries.length)} />
            <Board entries={entries} lookups={lookups} />
          </section>
        ))
      ) : (
        days.flatMap(([day, entries], dayIndex) =>
          courtsOf(entries, lookups.courts).map(([courtId, courtEntries], courtIndex) => (
            <section key={`${day}-${courtId}`} className={cn((dayIndex > 0 || courtIndex > 0) && "print-break-before")}>
              <PrintHeading
                tournament={tournament}
                title={`${courtId === NO_COURT ? "Belum ada lapangan" : lookups.courts.get(courtId) ?? "Lapangan"} · ${longDay(day)}`}
                subtitle={subtitle(categoryName, timeZone, courtEntries.length)}
              />
              <CourtSheet entries={courtEntries} lookups={lookups} />
            </section>
          )),
        )
      )}
      {unscheduled > 0 && dayFilter === "all" ? (
        <p className="mt-4 text-[10px] text-slate-500">
          {unscheduled} pertandingan belum dijadwalkan dan tidak tercantum (ada di Excel, lembar &quot;Belum dijadwalkan&quot;).
        </p>
      ) : null}
    </PrintFrame>
  );
}

function subtitle(categoryName: string | null, timeZone: string, count: number): string {
  return [categoryName ?? "Semua kategori", `${count} pertandingan`, `Jam dalam ${zoneLabel(timeZone)}`].join(" · ");
}

/** The day's courts in the tournament's court order, matches without a court last. */
function courtsOf(entries: readonly ScheduleEntry[], courts: Names): [string, ScheduleEntry[]][] {
  const order = [...courts.keys(), NO_COURT];
  const byCourt = new Map<string, ScheduleEntry[]>();
  for (const entry of entries) {
    const key = entry.courtId ?? NO_COURT;
    byCourt.set(key, [...(byCourt.get(key) ?? []), entry]);
  }
  return [...byCourt].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
}

function Board({ entries, lookups }: { entries: readonly ScheduleEntry[]; lookups: MatchDescriber }) {
  const columns = courtsOf(entries, lookups.courts);
  const times = [...new Set(entries.map((entry) => entry.time))].sort();
  return (
    <table className="w-full table-fixed border-collapse text-[10px]">
      <thead>
        <tr className="bg-slate-900 text-white">
          <th className="w-14 border border-slate-900 px-1 py-1">Jam</th>
          {columns.map(([courtId]) => (
            <th key={courtId} className="border border-slate-900 px-1 py-1">
              {courtId === NO_COURT ? "Belum ada lapangan" : lookups.courts.get(courtId) ?? "Lapangan"}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {times.map((time) => (
          <tr key={time} className="break-inside-avoid">
            <td className="border border-slate-400 px-1 py-1 text-center align-top text-xs font-bold tabular-nums">{time}</td>
            {columns.map(([courtId, courtEntries]) => (
              <td key={courtId} className="border border-slate-400 px-1 py-1 align-top">
                {courtEntries
                  .filter((entry) => entry.time === time)
                  .map((entry) => (
                    <BoardCell key={entry.match.id} match={entry.match} lookups={lookups} />
                  ))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BoardCell({ match, lookups }: { match: MatchSummary; lookups: MatchDescriber }) {
  const category = lookups.categories.get(match.categoryId);
  const score = scoreText(match);
  return (
    <div className="leading-tight [&+&]:mt-1 [&+&]:border-t [&+&]:border-dashed [&+&]:border-slate-300 [&+&]:pt-1">
      <p className="text-[9px] text-slate-500">
        <span className="font-bold text-slate-800">{category?.code ?? ""}</span> · {match.roundLabel}
        {match.matchNumber ? ` · #${match.matchNumber}` : ""}
      </p>
      <p className={cn(match.winnerTeamId !== null && match.winnerTeamId === match.homeTeamId && "font-bold")}>{teamName(lookups.names, match.homeTeamId)}</p>
      <p className={cn(match.winnerTeamId !== null && match.winnerTeamId === match.awayTeamId && "font-bold")}>{teamName(lookups.names, match.awayTeamId)}</p>
      {score ? <p className="tabular-nums text-slate-600">{score}</p> : null}
    </div>
  );
}

function CourtSheet({ entries, lookups }: { entries: readonly ScheduleEntry[]; lookups: MatchDescriber }) {
  return (
    <table className="w-full border-collapse text-[11px]">
      <thead>
        <tr className="bg-slate-900 text-left text-white">
          <th className="w-12 px-1.5 py-1">Jam</th>
          <th className="w-10 px-1.5 py-1">No</th>
          <th className="px-1.5 py-1">Kategori · babak</th>
          <th className="px-1.5 py-1">Tim / pasangan 1</th>
          <th className="px-1.5 py-1">Tim / pasangan 2</th>
          <th className="w-28 px-1.5 py-1">Skor</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(({ match, time }) => (
          <tr key={match.id} className="break-inside-avoid border-b border-slate-300">
            <td className="px-1.5 py-2 align-top font-bold tabular-nums">{time}</td>
            <td className="px-1.5 py-2 align-top">{match.matchNumber ?? ""}</td>
            <td className="px-1.5 py-2 align-top">
              <span className="font-semibold">{lookups.categories.get(match.categoryId)?.code ?? ""}</span> · {match.roundLabel}
            </td>
            <td className={cn("px-1.5 py-2 align-top", match.winnerTeamId !== null && match.winnerTeamId === match.homeTeamId && "font-bold")}>
              {teamName(lookups.names, match.homeTeamId)}
            </td>
            <td className={cn("px-1.5 py-2 align-top", match.winnerTeamId !== null && match.winnerTeamId === match.awayTeamId && "font-bold")}>
              {teamName(lookups.names, match.awayTeamId)}
            </td>
            {/* Left blank on paper for the court official when the match is still to play. */}
            <td className="px-1.5 py-2 align-top tabular-nums">{scoreText(match)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
