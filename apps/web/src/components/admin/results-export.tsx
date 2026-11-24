"use client";

import { resolveTimeZone, type MatchSummary } from "@tournament/contracts";
import { FileDown } from "lucide-react";
import { useState } from "react";

import { selectClassName } from "@/components/admin/form-field";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { dayKeyOf, longDay, scoreText, teamName, timeOf, zoneLabel } from "@/lib/export/competition-export";
import { downloadXlsx, safeFileName, type CellValue } from "@/lib/export/xlsx";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";

interface Lookups {
  readonly teams: ReadonlyMap<string, string>;
  readonly courts: ReadonlyMap<string, string>;
  readonly categories: ReadonlyMap<string, string>;
}

/** "KELAS B - Group 01#3" → event and number, as Tournament Planner names them. */
function sourceOf(match: MatchSummary, categories: Lookups["categories"]): { event: string; nr: number | string } {
  const ref = match.externalRef ?? null;
  const split = ref?.lastIndexOf("#") ?? -1;
  if (ref && split > 0) return { event: ref.slice(0, split), nr: Number(ref.slice(split + 1)) || ref.slice(split + 1) };
  return { event: categories.get(match.categoryId) ?? "", nr: match.matchNumber ?? "" };
}

/**
 * One day's results as a spreadsheet, in order of play and keyed by event and match
 * number, so they can be entered into Tournament Planner (PBSI) line by line.
 */
export function resultRows(matches: readonly MatchSummary[], lookups: Lookups, day: string, timeZone: string): CellValue[][] {
  const header = ["Waktu", "Event", "Nr", "Babak", "Tim 1", "Tim 2", "Lapangan", "Status", "Pemenang", "Skor", "Keterangan"];
  const rows = matches
    .filter((match) => match.kind !== "RUBBER" && match.scheduledAt !== null && dayKeyOf(match.scheduledAt, timeZone) === day)
    .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!) || (a.playOrder ?? 0) - (b.playOrder ?? 0) || (a.matchNumber ?? 0) - (b.matchNumber ?? 0))
    .map((match) => {
      const { event, nr } = sourceOf(match, lookups.categories);
      const winner = match.winnerTeamId === null ? "" : match.winnerTeamId === match.homeTeamId ? "Tim 1" : "Tim 2";
      return [
        timeOf(match.scheduledAt!, timeZone),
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

export function ResultsExport({
  matches,
  lookups,
  tournamentId,
}: {
  matches: readonly MatchSummary[];
  lookups: Lookups;
  tournamentId: string;
}) {
  const { api } = useAuth();
  const tournament = useAdminResource(() => adminApi.tournaments.get(api, tournamentId), [api, tournamentId]);
  const [chosen, setDay] = useState<string | null>(null);
  const timeZone = resolveTimeZone(tournament.data?.timezone);
  const tournamentName = tournament.data?.name ?? "turnamen";
  const days = [...new Set(matches.flatMap((match) => (match.scheduledAt ? [dayKeyOf(match.scheduledAt, timeZone)] : [])))].sort();
  const today = dayKeyOf(new Date().toISOString(), timeZone);
  const day = chosen ?? (days.includes(today) ? today : days.at(-1) ?? "");
  if (!tournament.data || days.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Hari hasil" className={`${selectClassName} h-9 w-auto`} value={day} onChange={(event) => setDay(event.target.value)}>
        {days.map((key) => <option key={key} value={key}>{longDay(key)}</option>)}
      </select>
      <Button
        size="sm"
        variant="outline"
        onClick={() => downloadXlsx(safeFileName(`Hasil ${tournamentName} ${day}`), [{
          name: `Hasil ${day}`,
          rows: resultRows(matches, lookups, day, timeZone),
          widths: [8, 22, 6, 22, 32, 32, 14, 16, 34, 22, 16],
        }])}
      >
        <FileDown aria-hidden="true" className="size-4" />
        Unduh hasil (Excel)
      </Button>
      <span className="text-xs text-slate-500">Jam dalam {zoneLabel(timeZone)}</span>
    </div>
  );
}
