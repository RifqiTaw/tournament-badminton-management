"use client";

import { useAuth } from "@/components/auth/auth-provider";
import { PrintFrame, PrintHeading, PrintPending } from "@/components/print/print-shell";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import {
  groupMatches,
  scoreText,
  standingsLines,
  standingsSheets,
  teamName,
  type Names,
} from "@/lib/export/competition-export";
import { downloadXlsx } from "@/lib/export/xlsx";
import { cn } from "@/lib/utils";

export function StandingsPrint({ categoryId }: { categoryId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(async () => {
    const category = await adminApi.categories.get(api, categoryId);
    const [tournament, teams, standings, matches] = await Promise.all([
      adminApi.tournaments.get(api, category.tournamentId),
      adminApi.teams.list(api, categoryId),
      adminApi.competition.standings(api, categoryId),
      adminApi.matches.list(api, { categoryId }),
    ]);
    return {
      category,
      tournament,
      tables: standings.tables,
      matches: matches.data,
      names: new Map(teams.data.map((team) => [team.id, team.displayName])) as Names,
    };
  }, [api, categoryId]);

  if (!resource.data) return <PrintPending error={resource.error} label="Menyiapkan klasemen…" />;
  const { category, tournament, tables, matches, names } = resource.data;
  const hasKnockout = category.configuration.knockout.enabled;
  const title = `Klasemen ${category.name}`;
  const qualifyNote = hasKnockout && category.configuration.groupStage.enabled
    ? `${category.configuration.qualification.topNPerGroup} teratas tiap grup lolos ke babak gugur`
    : undefined;

  return (
    <PrintFrame
      documentTitle={`${title} - ${tournament.name}`}
      orientation="portrait"
      backHref={`/admin/categories/${categoryId}?tab=standings`}
      onExcel={tables.length > 0 ? () => downloadXlsx(`Klasemen ${category.name} - ${tournament.name}`, standingsSheets({ tables, matches, names, hasKnockout })) : undefined}
    >
      <PrintHeading tournament={tournament} title={title} subtitle={qualifyNote} />
      {tables.length === 0 ? (
        <p className="py-10 text-center text-slate-500">Belum ada klasemen. Klasemen muncul setelah fase grup diaktifkan.</p>
      ) : (
        <div className="space-y-6">
          {tables.map((table) => {
            const results = groupMatches(matches, table.groupId);
            return (
              <section key={table.groupId} className="print-avoid-break">
                <div className="mb-1 flex items-baseline justify-between">
                  <h2 className="text-base font-bold">{table.groupName}</h2>
                  <span className="text-[11px] text-slate-500">{table.isComplete ? "Final" : "Sementara"}</span>
                </div>
                <table className="w-full border-collapse text-[11px] tabular-nums">
                  <thead>
                    <tr className="bg-slate-900 text-white">
                      <Th className="w-8">#</Th>
                      <Th className="text-left">Tim / pasangan</Th>
                      <Th title="Main">M</Th>
                      <Th title="Menang">Mn</Th>
                      <Th title="Kalah">K</Th>
                      <Th>Gim</Th>
                      <Th title="Selisih gim">+/-</Th>
                      <Th>Poin</Th>
                      <Th title="Selisih poin">+/-</Th>
                      <Th>Pts</Th>
                      <Th className="text-left">Ket.</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {standingsLines(table, names, hasKnockout).map((line, index) => (
                      <tr key={`${line.rank}-${index}`} className={cn("border-b border-slate-300", index % 2 === 1 && "bg-slate-50")}>
                        <Td className="font-bold">{line.rank}</Td>
                        <Td className="text-left font-semibold">{line.team}</Td>
                        <Td>{line.played}</Td>
                        <Td>{line.wins}</Td>
                        <Td>{line.losses}</Td>
                        <Td>{line.games}</Td>
                        <Td>{line.gameDiff}</Td>
                        <Td>{line.points}</Td>
                        <Td>{line.pointDiff}</Td>
                        <Td className="font-bold">{line.matchPoints}</Td>
                        <Td className="text-left">{line.note}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {results.length > 0 ? (
                  <table className="mt-2 w-full border-collapse text-[10px]">
                    <tbody>
                      {results.map((match) => (
                        <tr key={match.id} className="border-b border-dotted border-slate-300">
                          <td className="w-10 py-0.5 text-slate-500">{match.matchNumber ? `#${match.matchNumber}` : ""}</td>
                          <td className={cn("w-[38%] py-0.5 text-right", match.winnerTeamId === match.homeTeamId && match.winnerTeamId !== null && "font-bold")}>
                            {teamName(names, match.homeTeamId)}
                          </td>
                          <td className="w-[18%] px-2 py-0.5 text-center tabular-nums">{scoreText(match) || (match.status === "CANCELLED" ? "dibatalkan" : "vs")}</td>
                          <td className={cn("py-0.5", match.winnerTeamId === match.awayTeamId && match.winnerTeamId !== null && "font-bold")}>
                            {teamName(names, match.awayTeamId)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </section>
            );
          })}
          <p className="text-[10px] text-slate-500">
            M = main, Mn = menang, K = kalah, Gim dan Poin = perolehan-kebobolan, +/- = selisih, Pts = poin klasemen.
          </p>
        </div>
      )}
    </PrintFrame>
  );
}

function Th({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <th title={title} className={cn("px-1.5 py-1 text-center font-semibold", className)}>
      {children}
    </th>
  );
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={cn("px-1.5 py-1 text-center", className)}>{children}</td>;
}
