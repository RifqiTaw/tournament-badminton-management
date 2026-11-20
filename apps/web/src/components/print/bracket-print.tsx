"use client";

import type { BracketRound, BracketSlot, BracketView, MatchSummary } from "@tournament/contracts";

import { useAuth } from "@/components/auth/auth-provider";
import { PrintFrame, PrintHeading, PrintPending } from "@/components/print/print-shell";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { ApiClientError } from "@/lib/api/client";
import {
  bracketPlacings,
  bracketSheets,
  dayKeyOf,
  matchAt,
  slotPairs,
  slotsOf,
  teamName,
  timeOf,
  type Names,
} from "@/lib/export/competition-export";
import { downloadXlsx } from "@/lib/export/xlsx";
import { cn } from "@/lib/utils";

/** First-round positions that still fit legibly on one landscape A4 page. */
const POSITIONS_PER_PAGE = 32;

export function BracketPrint({ categoryId }: { categoryId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(async () => {
    const category = await adminApi.categories.get(api, categoryId);
    const [tournament, teams, courts, bracket] = await Promise.all([
      adminApi.tournaments.get(api, category.tournamentId),
      adminApi.teams.list(api, categoryId),
      adminApi.courts.list(api, category.tournamentId),
      adminApi.competition.bracket(api, categoryId).catch((error: unknown) => {
        if (error instanceof ApiClientError && error.status === 404) return null;
        throw error;
      }),
    ]);
    return {
      category,
      tournament,
      bracket,
      names: new Map(teams.data.map((team) => [team.id, team.displayName])) as Names,
      courts: new Map(courts.data.map((court) => [court.id, court.name])) as Names,
    };
  }, [api, categoryId]);

  if (!resource.data) return <PrintPending error={resource.error} label="Menyiapkan bagan…" />;
  const { category, tournament, bracket, names, courts } = resource.data;
  const title = `Bagan ${category.name}`;
  const backHref = `/admin/categories/${categoryId}?tab=bracket`;

  if (!bracket)
    return (
      <PrintFrame documentTitle={`${title} - ${tournament.name}`} orientation="landscape" backHref={backHref}>
        <PrintHeading tournament={tournament} title={title} />
        <p className="py-10 text-center text-slate-500">Bagan belum dibuat untuk kategori ini.</p>
      </PrintFrame>
    );

  const blocks = bracketBlocks(bracket);
  const thirdRound = bracket.bracket.rounds.find((round) => round.section === "THIRD_PLACE" && round.hasMatches);
  const placings = bracketPlacings(bracket);

  return (
    <PrintFrame
      documentTitle={`${title} - ${tournament.name}`}
      orientation="landscape"
      backHref={backHref}
      onExcel={() => downloadXlsx(`Bagan ${category.name} - ${tournament.name}`, bracketSheets({ view: bracket, names, courts, timeZone: tournament.timezone }))}
    >
      {blocks.map((block, index) => (
        <section key={block.key} className={cn("print-page", index > 0 && "print-break-before")}>
          <PrintHeading
            tournament={tournament}
            title={title}
            subtitle={[`Bagan ${bracket.bracket.size} posisi`, block.title].filter(Boolean).join(" · ")}
          />
          <BracketTree columns={block.columns} view={bracket} names={names} courts={courts} timeZone={tournament.timezone} density={densityOf(block)}
            // Leave room under the tree for the third-place match and final placings.
            height={index === blocks.length - 1 && (thirdRound || placings.length > 0) ? "135mm" : undefined}
          />
          {index === blocks.length - 1 && (thirdRound || placings.length > 0) ? (
            <div className="mt-4 flex flex-wrap items-start gap-6 break-inside-avoid">
              {thirdRound ? (
                <div className="bk-normal w-64">
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-wide">Perebutan juara 3</p>
                  {slotPairs(slotsOf(bracket, thirdRound.roundNumber, "THIRD_PLACE")).map(([home, away]) => (
                    <MatchBox key={home.id} home={home} away={away} match={matchAt(bracket, home)} names={names} courts={courts} timeZone={tournament.timezone} density="normal" />
                  ))}
                </div>
              ) : null}
              {placings.length > 0 ? (
                <div>
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-wide">Hasil akhir</p>
                  <table className="text-xs">
                    <tbody>
                      {placings.map((placing) => (
                        <tr key={placing.place + placing.teamId}>
                          <td className="pr-4 font-semibold">{placing.place}</td>
                          <td>{teamName(names, placing.teamId)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ))}
    </PrintFrame>
  );
}

// ---------------------------------------------------------------------------
// Layout: which rounds and slots each printed page shows
// ---------------------------------------------------------------------------

interface Column {
  readonly round: BracketRound;
  readonly slots: BracketSlot[];
}

interface Block {
  readonly key: string;
  readonly kind: "whole" | "part" | "finals";
  readonly title: string | null;
  readonly columns: Column[];
}

/**
 * Up to 32 positions print as one tree. A bigger bracket splits into parts of 32
 * first-round positions, each followed until a single match remains, then a last
 * page with the rounds after that (the finals).
 */
export function bracketBlocks(view: BracketView): Block[] {
  const rounds = view.bracket.rounds
    .filter((round) => round.section === "MAIN")
    .sort((a, b) => a.roundNumber - b.roundNumber);
  const parts = Math.max(1, view.bracket.size / POSITIONS_PER_PAGE);
  const columnFor = (round: BracketRound, from = 0, count = round.slotCount): Column => ({
    round,
    slots: slotsOf(view, round.roundNumber, "MAIN").slice(from, from + count),
  });

  if (parts === 1) return [{ key: "whole", kind: "whole", title: null, columns: rounds.map((round) => columnFor(round)) }];

  const blocks: Block[] = [];
  for (let part = 0; part < parts; part += 1) {
    const columns = rounds
      .filter((round) => round.slotCount / parts >= 2)
      .map((round) => {
        const perPart = round.slotCount / parts;
        return columnFor(round, part * perPart, perPart);
      });
    blocks.push({ key: `part-${part}`, kind: "part", title: `Bagian ${part + 1} dari ${parts}`, columns });
  }
  blocks.push({
    key: "finals",
    kind: "finals",
    title: "Babak akhir",
    columns: rounds.filter((round) => round.slotCount / parts < 2).map((round) => columnFor(round)),
  });
  return blocks;
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

type Density = "roomy" | "normal" | "dense";

/** Smaller type as the first column of a page fills up. */
function densityOf(block: Block): Density {
  const firstMatches = (block.columns[0]?.slots.length ?? 0) / 2;
  return firstMatches > 8 ? "dense" : firstMatches > 4 ? "normal" : "roomy";
}

function BracketTree({
  columns,
  view,
  names,
  courts,
  timeZone,
  density,
  height,
}: {
  columns: Column[];
  view: BracketView;
  names: Names;
  courts: Names;
  timeZone: string;
  density: Density;
  height?: string | undefined;
}) {
  return (
    <div className={cn("bk", `bk-${density}`)} style={height ? { height } : undefined}>
      {columns.map((column, columnIndex) => {
        const isFirst = columnIndex === 0;
        if (!column.round.hasMatches) {
          const slot = column.slots[0];
          return (
            <div key={column.round.roundNumber} className="bk-col bk-col-champion">
              <p className="bk-round">{column.round.name}</p>
              <div className="bk-body">
                <div className="bk-cell">
                  <div className={cn("bk-box bk-champion", !isFirst && "bk-in")}>
                    <span className="bk-name">{slot?.teamId ? teamName(names, slot.teamId) : ""}</span>
                  </div>
                </div>
              </div>
            </div>
          );
        }
        const matches = slotPairs(column.slots);
        // Matches pair up into the next round; a lone match (the last of a part, or the final) runs straight on.
        const groups: [BracketSlot, BracketSlot][][] = [];
        for (let index = 0; index < matches.length; index += 2) groups.push(matches.slice(index, index + 2));
        const hasNext = columnIndex < columns.length - 1;
        return (
          <div key={column.round.roundNumber} className="bk-col">
            <p className="bk-round">{column.round.name}</p>
            <div className="bk-body">
              {groups.map((group) => (
                <div key={group[0]![0].id} className={cn("bk-pair", hasNext && group.length === 2 && "bk-join")}>
                  {group.map(([home, away]) => (
                    <div key={home.id} className="bk-cell">
                      <MatchBox
                        home={home}
                        away={away}
                        match={matchAt(view, home)}
                        names={names}
                        courts={courts}
                        timeZone={timeZone}
                        density={density}
                        incoming={!isFirst}
                        outgoing={hasNext && group.length === 1}
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MatchBox({
  home,
  away,
  match,
  names,
  courts,
  timeZone,
  density,
  incoming = false,
  outgoing = false,
}: {
  home: BracketSlot;
  away: BracketSlot;
  match: MatchSummary | undefined;
  names: Names;
  courts: Names;
  timeZone: string;
  density: Density;
  incoming?: boolean;
  outgoing?: boolean;
}) {
  const meta = match
    ? [
        match.matchNumber ? `#${match.matchNumber}` : null,
        match.scheduledAt && match.status !== "COMPLETED" ? shortDayTime(match.scheduledAt, timeZone) : null,
        match.courtId && match.status !== "COMPLETED" ? courts.get(match.courtId) ?? null : null,
        match.resultType === "WALKOVER" ? "WO" : match.resultType === "RETIREMENT" ? "Retired" : null,
      ].filter(Boolean)
    : [];
  return (
    <div className={cn("bk-box", incoming && "bk-in", outgoing && "bk-out")}>
      <Side slot={home} side="home" match={match} names={names} />
      <Side slot={away} side="away" match={match} names={names} />
      {meta.length > 0 && density !== "dense" ? <p className="bk-meta">{meta.join(" · ")}</p> : null}
    </div>
  );
}

function Side({ slot, side, match, names }: { slot: BracketSlot; side: "home" | "away"; match: MatchSummary | undefined; names: Names }) {
  const won = slot.teamId !== null && match?.winnerTeamId === slot.teamId;
  return (
    <div className={cn("bk-side", won && "bk-won")}>
      {slot.seedNumber && slot.teamId !== null ? <span className="bk-seed">{slot.seedNumber}</span> : null}
      <span className={cn("bk-name", slot.isBye && "bk-bye")}>{slot.teamId !== null ? teamName(names, slot.teamId) : slot.isBye ? "BYE" : ""}</span>
      <span className="bk-score">{sideScores(match, side)}</span>
    </div>
  );
}

/** "21/11 09:30" in the tournament's zone. */
function shortDayTime(iso: string, timeZone: string): string {
  const [, month, day] = dayKeyOf(iso, timeZone).split("-");
  return `${day}/${month} ${timeOf(iso, timeZone)}`;
}

/** One side's game points ("21 18 21"), rubbers for a tie, points for a relay. */
function sideScores(match: MatchSummary | undefined, side: "home" | "away"): string {
  if (!match || (match.status !== "COMPLETED" && match.status !== "IN_PROGRESS")) return "";
  if (match.relay) return String(side === "home" ? match.relay.homeScore : match.relay.awayScore);
  if (match.kind === "TIE") return String(side === "home" ? match.homeRubbersWon : match.awayRubbersWon);
  return (match.sets ?? [])
    .slice()
    .sort((a, b) => a.setNumber - b.setNumber)
    .filter((set) => set.homeScore > 0 || set.awayScore > 0)
    .map((set) => (side === "home" ? set.homeScore : set.awayScore))
    .join(" ");
}
