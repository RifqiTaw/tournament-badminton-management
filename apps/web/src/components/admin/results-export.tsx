"use client";

import type { MatchSummary } from "@tournament/contracts";
import { FileDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { longDay, scoreText, teamName, timeOf, zoneLabel } from "@/lib/export/competition-export";
import { downloadXlsx, safeFileName, type CellValue } from "@/lib/export/xlsx";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";
import { compareSchedule, playDay, turnLabel, type Slotted } from "@/lib/schedule-slot";

interface Lookups {
  readonly teams: ReadonlyMap<string, string>;
  readonly courts: ReadonlyMap<string, string>;
  readonly categories: ReadonlyMap<string, string>;
}

/**
 * "KELAS B - Group 01#3" → event and number, as Tournament Planner names them. A match
 * imported from a file without an Nr column ("…#RR1:pairs") keeps its event and shows the
 * number it was given here.
 */
function sourceOf(match: MatchSummary, categories: Lookups["categories"]): { event: string; nr: number | string } {
  const ref = match.externalRef ?? null;
  const split = ref?.lastIndexOf("#") ?? -1;
  if (ref && split > 0) {
    const tail = ref.slice(split + 1);
    return { event: ref.slice(0, split), nr: /^\d+$/.test(tail) ? Number(tail) : match.matchNumber ?? "" };
  }
  return { event: categories.get(match.categoryId) ?? "", nr: match.matchNumber ?? "" };
}

/**
 * One day's results as a spreadsheet, in order of play and keyed by event and match
 * number, so they can be entered into Tournament Planner (PBSI) line by line.
 */
export function resultRows(matches: readonly MatchSummary[], lookups: Lookups, day: string, timeZone: string): CellValue[][] {
  const header = ["Waktu", "Event", "Nr", "Babak", "Tim 1", "Tim 2", "Lapangan", "Status", "Pemenang", "Skor", "Keterangan"];
  const rows = matches
    .filter((match) => match.kind !== "RUBBER" && playDay(match, timeZone) === day)
    .sort((a, b) => compareSchedule(a, b, timeZone) || (a.playOrder ?? 0) - (b.playOrder ?? 0) || (a.matchNumber ?? 0) - (b.matchNumber ?? 0))
    .map((match) => {
      const { event, nr } = sourceOf(match, lookups.categories);
      const winner = match.winnerTeamId === null ? "" : match.winnerTeamId === match.homeTeamId ? "Tim 1" : "Tim 2";
      return [
        match.scheduledAt ? timeOf(match.scheduledAt, timeZone) : turnLabel(match) ?? "",
        event,
        nr,
        match.roundLabel,
        teamName(lookups.teams, match.homeTeamId),
        teamName(lookups.teams, match.awayTeamId),
        match.courtId ? lookups.courts.get(match.courtId) ?? "" : "",
        matchStatusLabel[match.status],
        winner === "" ? "" : `${winner}: ${teamName(lookups.teams, match.winnerTeamId)}`,
        scoreText(match),
        match.resultType && match.resultType !== "NORMAL" ? resultTypeLabel[match.resultType] : "",
      ];
    });
  return [header, ...rows];
}

/** The days (in the tournament's own time zone) that have scheduled matches, in order. */
export function matchDays(matches: readonly Slotted[], timeZone: string): string[] {
  return [...new Set(matches.flatMap((match) => playDay(match, timeZone) ?? []))].sort();
}

/** The day the desk most likely works on: today, else the next playing day, else the last one. */
export function defaultDay(days: readonly string[], today: string): string | null {
  if (days.length === 0) return null;
  if (days.includes(today)) return today;
  return days.find((day) => day > today) ?? days.at(-1) ?? null;
}

/** One day's results as a spreadsheet; the day is the one chosen on the page. */
export function ResultsExport({
  matches,
  lookups,
  day,
  timeZone,
  tournamentName,
}: {
  matches: readonly MatchSummary[];
  lookups: Lookups;
  /** Null when every day is shown: a results sheet is per day. */
  day: string | null;
  timeZone: string;
  tournamentName: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={day === null}
        onClick={() => {
          if (day === null) return;
          downloadXlsx(safeFileName(`Hasil ${tournamentName} ${day}`), [{
            name: `Hasil ${day}`,
            rows: resultRows(matches, lookups, day, timeZone),
            widths: [8, 22, 6, 22, 32, 32, 14, 16, 34, 22, 16],
          }]);
        }}
      >
        <FileDown aria-hidden="true" className="size-4" />
        {day === null ? "Unduh hasil (Excel)" : `Unduh hasil ${longDay(day)} (Excel)`}
      </Button>
      <span className="text-xs text-slate-500">
        {day === null ? "Pilih satu hari untuk mengunduh hasilnya. " : ""}Jam dalam {zoneLabel(timeZone)}
      </span>
    </div>
  );
}
