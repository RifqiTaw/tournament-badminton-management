import type {
  BracketRound,
  BracketSlot,
  BracketView as BracketViewData,
  Court,
  MatchSummary,
  Team,
} from "@tournament/contracts";
import { Medal, Trophy } from "lucide-react";

import {
  BracketMatchCard,
  BracketTree,
  type BracketTreeMatch,
  type BracketTreeRound,
  type BracketTreeSide,
} from "@/components/public/bracket-tree";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import {
  bracketPlacings,
  matchAt,
  sideScores,
  slotPairs,
  slotsOf,
  type Names,
  type Placing,
} from "@/lib/export/competition-export";
import { turnLabel } from "@/lib/schedule-slot";
import { isTie, scoreOf, scoreUnit, showsScore } from "@/lib/team-tie";

/** The knockout bracket of a category: final placings once decided, then the tree. */
export function BracketView({
  view,
  teams,
  slug,
  courts = [],
  timezone = "UTC",
}: {
  view: BracketViewData | null;
  teams: Team[];
  slug: string;
  courts?: Court[];
  timezone?: string;
}) {
  if (view === null)
    return (
      <EmptyState
        title="Bagan belum tersedia"
        description="Bagan muncul di sini setelah panitia menyusun babak gugur."
      />
    );

  const names: Names = new Map(teams.map((team) => [team.id, team.displayName]));
  const courtNames: Names = new Map(courts.map((court) => [court.id, court.name]));
  const toTreeRound = (round: BracketRound): BracketTreeRound => ({
    roundNumber: round.roundNumber,
    name: round.name,
    matches: slotPairs(slotsOf(view, round.roundNumber, round.section)).map(([home, away]) =>
      toTreeMatch({ home, away, match: matchAt(view, home), names, courtNames, slug, timezone }),
    ),
  });
  const roundsOf = (section: BracketSlot["section"]) =>
    view.bracket.rounds
      .filter((round) => round.section === section && round.hasMatches)
      .sort((a, b) => a.roundNumber - b.roundNumber)
      .map(toTreeRound);
  const thirdPlaceMatches = roundsOf("THIRD_PLACE").flatMap((round) => round.matches);

  return (
    <div className="space-y-5">
      {view.championTeamId ? <Podium placings={bracketPlacings(view)} names={names} /> : null}
      <BracketTree rounds={roundsOf("MAIN")} />
      {thirdPlaceMatches.length > 0 ? (
        <Card className="rounded-3xl shadow-sm">
          <CardHeader className="p-5 sm:p-6">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Medal aria-hidden="true" className="size-5 text-brand-700" />
              Perebutan juara 3
            </CardTitle>
          </CardHeader>
          <CardContent className="max-w-sm px-5 pb-5 sm:px-6 sm:pb-6">
            {thirdPlaceMatches.map((match) => (
              <BracketMatchCard key={match.id} match={match} />
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function Podium({ placings, names }: { placings: Placing[]; names: Names }) {
  const [champion, ...others] = placings;
  if (!champion) return null;
  return (
    <Card className="overflow-hidden rounded-3xl border-brand-900 bg-gradient-to-r from-brand-950 to-brand-800 text-white shadow-sm">
      <CardContent className="flex flex-wrap items-center gap-x-10 gap-y-5 p-5 sm:p-7">
        <div className="flex min-w-0 items-center gap-4">
          <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-white/10 ring-1 ring-white/15">
            <Trophy aria-hidden="true" className="size-7 text-accent-300" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-accent-300">Juara</p>
            <p className="break-words text-xl font-bold tracking-tight sm:text-2xl">
              {names.get(champion.teamId) ?? "Tim tidak tersedia"}
            </p>
          </div>
        </div>
        {others.length > 0 ? (
          <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
            {others.map((placing) => (
              <div key={placing.teamId}>
                <dt className="text-brand-100/80">{placing.place}</dt>
                <dd className="font-semibold">{names.get(placing.teamId) ?? "Tim tidak tersedia"}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// From the API's slots and matches to the few texts the tree draws
// ---------------------------------------------------------------------------

function toTreeMatch({
  home,
  away,
  match,
  names,
  courtNames,
  slug,
  timezone,
}: {
  home: BracketSlot;
  away: BracketSlot;
  match: MatchSummary | undefined;
  names: Names;
  courtNames: Names;
  slug: string;
  timezone: string;
}): BracketTreeMatch {
  return {
    id: home.id,
    href: match ? `/tournaments/${slug}/matches/${match.id}` : null,
    isLive: match?.status === "IN_PROGRESS",
    caption: match
      ? matchCaption(match, courtNames, timezone)
      : home.isBye || away.isBye
        ? "Lolos otomatis"
        : "Menunggu peserta",
    home: toTreeSide(home, "home", match, names),
    away: toTreeSide(away, "away", match, names),
  };
}

function toTreeSide(
  slot: BracketSlot,
  side: "home" | "away",
  match: MatchSummary | undefined,
  names: Names,
): BracketTreeSide {
  const name = slot.teamId
    ? (names.get(slot.teamId) ?? "Tim tidak tersedia")
    : slot.isBye
      ? "Bye"
      : "Belum ditentukan";
  const base = {
    name,
    isKnown: slot.teamId !== null,
    seed: slot.seedNumber,
    isWinner: slot.teamId !== null && match?.winnerTeamId === slot.teamId,
  };
  if (!match || !showsScore(match)) return { ...base, score: null, scoreLabel: null };
  // Points of each game say more than games won; older answers may not carry the games.
  const points = sideScores(match, side);
  const score = points || String(scoreOf(match)[side]);
  const unit = points && match.kind !== "TIE" ? "poin" : scoreUnit(match);
  return { ...base, score, scoreLabel: `${name}: ${score.replaceAll(" ", ", ")} ${unit}` };
}

/** What stands above a match: how it ended when unusual, otherwise when and where it is played. */
function matchCaption(match: MatchSummary, courtNames: Names, timezone: string): string {
  if (match.resultType === "WALKOVER") return "Walkover";
  if (match.resultType === "RETIREMENT") return "Mundur (retired)";
  if (match.status === "CANCELLED") return "Dibatalkan";
  if (match.status === "COMPLETED") return isTie(match) ? "Beregu · skor partai" : "Selesai";
  const time = match.scheduledAt
    ? new Date(match.scheduledAt).toLocaleString("id-ID", {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: timezone,
      })
    : turnLabel(match);
  const court = match.courtId ? courtNames.get(match.courtId) : null;
  return [time, court].filter(Boolean).join(" · ") || "Belum dijadwalkan";
}
