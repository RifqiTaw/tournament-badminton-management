import type { BracketSlot, BracketView, MatchSummary, StandingsTable } from "@tournament/contracts";

import { dateFormatter } from "@/lib/date-format";
import { matchStatusLabel, qualificationStatusLabel } from "@/lib/labels";
import { scoreOf } from "@/lib/team-tie";

import type { Sheet } from "./xlsx";

/**
 * Shapes competition data for printing and spreadsheet export. Pure functions: the
 * print pages and the Excel download read the same rows, so a printed sheet and its
 * spreadsheet never disagree.
 */

export type Names = ReadonlyMap<string, string>;

export const teamName = (names: Names, teamId: string | null, empty = "Belum ditentukan"): string =>
  teamId === null ? empty : names.get(teamId) ?? empty;

// ---------------------------------------------------------------------------
// Time, always in the tournament's own zone (not the viewer's)
// ---------------------------------------------------------------------------

function parts(iso: string, timeZone: string) {
  const values = Object.fromEntries(
    dateFormatter("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return { day: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
}

/** `YYYY-MM-DD` of the moment in the tournament's zone. */
export const dayKeyOf = (iso: string, timeZone: string): string => parts(iso, timeZone).day;

/** `HH:mm` in the tournament's zone. */
export const timeOf = (iso: string, timeZone: string): string => parts(iso, timeZone).time;

/** "Sabtu, 21 November 2026" for a `YYYY-MM-DD` key. */
export function longDay(dayKey: string): string {
  return dateFormatter("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${dayKey}T00:00:00Z`));
}

/** WIB / WITA / WIT for the Indonesian zones, the IANA name otherwise. */
export function zoneLabel(timeZone: string): string {
  const known: Record<string, string> = { "Asia/Jakarta": "WIB", "Asia/Pontianak": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT" };
  return known[timeZone] ?? timeZone;
}

// ---------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------

/**
 * The result as text: game scores for a singles/doubles match ("21-15, 18-21, 21-19"),
 * rubbers for a team tie ("3-2 partai"), points for a relay. Empty until there is
 * something to show.
 */
export function scoreText(match: MatchSummary): string {
  const unfinished = match.status !== "COMPLETED" && match.status !== "IN_PROGRESS";
  // A cancelled match has no result, even when game scores were once recorded on it
  // (a leaver's group results are removed this way).
  if (match.status === "CANCELLED") return "";
  if (match.resultType === "WALKOVER") return "WO";
  if (match.relay) {
    const { home, away } = scoreOf(match);
    return unfinished && home === 0 && away === 0 ? "" : `${home}-${away}`;
  }
  if (match.kind === "TIE") {
    const { home, away } = scoreOf(match);
    return unfinished && home === 0 && away === 0 ? "" : `${home}-${away} partai`;
  }
  const games = (match.sets ?? [])
    .slice()
    .sort((a, b) => a.setNumber - b.setNumber)
    .filter((set) => set.homeScore > 0 || set.awayScore > 0)
    .map((set) => `${set.homeScore}-${set.awayScore}`)
    .join(", ");
  const suffix = match.resultType === "RETIREMENT" ? " (ret.)" : match.resultType === "DISQUALIFICATION" ? " (DQ)" : "";
  return games ? games + suffix : suffix.trim();
}

/** The game, rubber or point count each side has, or null when nothing was played. */
export function sideTotals(match: MatchSummary | undefined): { home: number; away: number } | null {
  if (!match || (match.status !== "COMPLETED" && match.status !== "IN_PROGRESS")) return null;
  return scoreOf(match);
}

// ---------------------------------------------------------------------------
// Standings
// ---------------------------------------------------------------------------

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

export interface StandingsLine {
  readonly rank: number;
  readonly team: string;
  readonly played: number;
  readonly wins: number;
  readonly losses: number;
  readonly games: string;
  readonly gameDiff: string;
  readonly points: string;
  readonly pointDiff: string;
  readonly matchPoints: number;
  readonly note: string;
}

export function standingsLines(table: StandingsTable, names: Names, hasKnockout: boolean): StandingsLine[] {
  return table.rows.map((row) => {
    const notes = [
      hasKnockout && table.isComplete ? qualificationStatusLabel[row.qualificationStatus] : "",
      row.isTied ? "Seri" : "",
      row.teamStatus === "WITHDRAWN" ? "Mundur" : row.teamStatus === "DISQUALIFIED" ? "Didiskualifikasi" : "",
    ].filter(Boolean);
    return {
      rank: row.rank,
      team: teamName(names, row.teamId, "?"),
      played: row.played,
      wins: row.wins,
      losses: row.losses,
      games: `${row.setsWon}-${row.setsLost}`,
      gameDiff: signed(row.setDifference),
      points: `${row.pointsFor}-${row.pointsAgainst}`,
      pointDiff: signed(row.pointDifference),
      matchPoints: row.matchPoints,
      note: notes.join(", "),
    };
  });
}

/** Group matches in play order, for the results under each standings table. */
export function groupMatches(matches: readonly MatchSummary[], groupId: string): MatchSummary[] {
  return matches
    .filter((match) => match.groupId === groupId)
    .sort((a, b) => a.roundNumber - b.roundNumber || (a.matchNumber ?? 0) - (b.matchNumber ?? 0));
}

export function standingsSheets(args: {
  tables: readonly StandingsTable[];
  matches: readonly MatchSummary[];
  names: Names;
  hasKnockout: boolean;
}): Sheet[] {
  const { tables, matches, names, hasKnockout } = args;
  const standings: (string | number)[][] = [["Grup", "Peringkat", "Tim / pasangan", "Main", "Menang", "Kalah", "Gim", "Selisih gim", "Poin", "Selisih poin", "Poin klasemen", "Keterangan"]];
  for (const table of tables) {
    for (const line of standingsLines(table, names, hasKnockout)) {
      standings.push([table.groupName, line.rank, line.team, line.played, line.wins, line.losses, line.games, line.gameDiff, line.points, line.pointDiff, line.matchPoints, line.note]);
    }
  }
  const results: (string | number)[][] = [["Grup", "Putaran", "No", "Tim / pasangan 1", "Skor", "Tim / pasangan 2", "Pemenang", "Status"]];
  for (const table of tables) {
    for (const match of groupMatches(matches, table.groupId)) {
      results.push([
        table.groupName,
        match.roundNumber,
        match.matchNumber ?? "",
        teamName(names, match.homeTeamId),
        scoreText(match),
        teamName(names, match.awayTeamId),
        match.winnerTeamId ? teamName(names, match.winnerTeamId) : "",
        matchStatusLabel[match.status],
      ]);
    }
  }
  return [
    { name: "Klasemen", rows: standings, widths: [14, 10, 34, 7, 8, 7, 9, 11, 11, 12, 13, 22] },
    { name: "Hasil grup", rows: results, widths: [14, 9, 6, 34, 22, 34, 34, 12] },
  ];
}

// ---------------------------------------------------------------------------
// Bracket
// ---------------------------------------------------------------------------

export function slotsOf(view: BracketView, roundNumber: number, section: BracketSlot["section"]): BracketSlot[] {
  return view.bracket.slots
    .filter((slot) => slot.roundNumber === roundNumber && slot.section === section)
    .sort((a, b) => a.slotIndex - b.slotIndex);
}

export function slotPairs(slots: readonly BracketSlot[]): [BracketSlot, BracketSlot][] {
  const result: [BracketSlot, BracketSlot][] = [];
  for (let index = 0; index + 1 < slots.length; index += 2) result.push([slots[index]!, slots[index + 1]!]);
  return result;
}

/** A bracket match is keyed by the first (odd) slot of its pair. */
export function matchAt(view: BracketView, first: BracketSlot): MatchSummary | undefined {
  return view.matches.find((match) => match.bracketSlotId === first.id);
}

/** One side's game points ("21 18 21"), rubbers for a tie, points for a relay. */
export function sideScores(match: MatchSummary | undefined, side: "home" | "away"): string {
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

const loserOf = (match: MatchSummary | undefined): string | null => {
  if (!match?.winnerTeamId) return null;
  return match.winnerTeamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
};

/** Slot label with its seed, e.g. "[1] Budi / Andi". */
export function slotLabel(slot: BracketSlot, names: Names): string {
  const label = slot.teamId !== null ? teamName(names, slot.teamId) : slot.isBye ? "BYE" : "";
  return slot.seedNumber && slot.teamId !== null ? `[${slot.seedNumber}] ${label}` : label;
}

export interface Placing {
  readonly place: string;
  readonly teamId: string;
}

/**
 * Final placings from the bracket. Without a third-place match both semifinal losers
 * share third place, as in BWF events.
 */
export function bracketPlacings(view: BracketView): Placing[] {
  const main = view.bracket.rounds.filter((round) => round.section === "MAIN" && round.hasMatches);
  const final = main.find((round) => round.slotCount === 2);
  const semi = main.find((round) => round.slotCount === 4);
  const placings: Placing[] = [];
  const finalMatch = final ? matchAt(view, slotsOf(view, final.roundNumber, "MAIN")[0]!) : undefined;
  if (finalMatch?.winnerTeamId) {
    placings.push({ place: "Juara 1", teamId: finalMatch.winnerTeamId });
    const runnerUp = loserOf(finalMatch);
    if (runnerUp) placings.push({ place: "Juara 2", teamId: runnerUp });
  }
  const thirdRound = view.bracket.rounds.find((round) => round.section === "THIRD_PLACE" && round.hasMatches);
  if (thirdRound) {
    const first = slotsOf(view, thirdRound.roundNumber, "THIRD_PLACE")[0];
    const match = first ? matchAt(view, first) : undefined;
    if (match?.winnerTeamId) placings.push({ place: "Juara 3", teamId: match.winnerTeamId });
    const fourth = loserOf(match);
    if (fourth) placings.push({ place: "Juara 4", teamId: fourth });
  } else if (semi) {
    for (const [home] of slotPairs(slotsOf(view, semi.roundNumber, "MAIN"))) {
      const loser = loserOf(matchAt(view, home));
      if (loser) placings.push({ place: "Juara 3 bersama", teamId: loser });
    }
  }
  return placings;
}

export function bracketSheets(args: { view: BracketView; names: Names; courts: Names; timeZone: string }): Sheet[] {
  const { view, names, courts, timeZone } = args;
  const rows: (string | number)[][] = [["Babak", "No", "Tim / pasangan 1", "Skor", "Tim / pasangan 2", "Pemenang", "Tanggal", "Jam", "Lapangan", "Status"]];
  const rounds = view.bracket.rounds
    .filter((round) => round.hasMatches)
    .sort((a, b) => (a.section === b.section ? a.roundNumber - b.roundNumber : a.section === "MAIN" ? -1 : 1));
  for (const round of rounds) {
    slotPairs(slotsOf(view, round.roundNumber, round.section)).forEach(([home, away], index) => {
      const match = matchAt(view, home);
      const bye = home.isBye || away.isBye;
      rows.push([
        round.name,
        index + 1,
        slotLabel(home, names) || "Belum ditentukan",
        match ? scoreText(match) : bye ? "Bye" : "",
        slotLabel(away, names) || "Belum ditentukan",
        match?.winnerTeamId ? teamName(names, match.winnerTeamId) : "",
        match?.scheduledAt ? longDay(dayKeyOf(match.scheduledAt, timeZone)) : "",
        match?.scheduledAt ? timeOf(match.scheduledAt, timeZone) : "",
        match?.courtId ? courts.get(match.courtId) ?? "" : "",
        match ? matchStatusLabel[match.status] : bye ? "Bye" : "Menunggu",
      ]);
    });
  }
  const placings = bracketPlacings(view);
  const sheets: Sheet[] = [{ name: "Bagan", rows, widths: [18, 6, 36, 22, 36, 34, 28, 7, 14, 12] }];
  if (placings.length > 0) {
    sheets.unshift({
      name: "Hasil akhir",
      rows: [["Posisi", "Tim / pasangan"], ...placings.map((placing) => [placing.place, teamName(names, placing.teamId)])],
      widths: [18, 40],
    });
  }
  return sheets;
}

// ---------------------------------------------------------------------------
// Schedule (order of play)
// ---------------------------------------------------------------------------

export interface ScheduleEntry {
  readonly match: MatchSummary;
  readonly day: string;
  /** "09:30", or "Giliran #2" / "Jam menyusul" for a match given a day but no time. */
  readonly time: string;
  readonly courtId: string | null;
}

/** A match with a day and no time yet sits on that day (an order of play like "Sat 12/12 #1"). */
const dayOnly = (match: MatchSummary): boolean => match.scheduledAt === null && Boolean(match.scheduledDay);

/** Neither a time nor a day: listed apart as "Belum dijadwalkan". */
export const isUnscheduled = (match: MatchSummary): boolean =>
  match.status !== "CANCELLED" && match.scheduledAt === null && !match.scheduledDay;

/**
 * Scheduled fixtures grouped by day (in the tournament's zone). Each day lists its timed
 * matches by time, then those with only a turn by turn, then the day's "Jam menyusul".
 */
export function scheduleByDay(matches: readonly MatchSummary[], timeZone: string): Map<string, ScheduleEntry[]> {
  const days = new Map<string, ScheduleEntry[]>();
  const slotted = matches.filter((match) => (match.scheduledAt !== null || dayOnly(match)) && match.status !== "CANCELLED");
  const entries = slotted.map((match): ScheduleEntry => {
    if (match.scheduledAt !== null) {
      const { day, time } = parts(match.scheduledAt, timeZone);
      return { match, day, time, courtId: match.courtId };
    }
    const time = match.turn ? `Giliran #${match.turn}` : "Jam menyusul";
    return { match, day: match.scheduledDay!, time, courtId: match.courtId };
  });
  entries.sort((a, b) => {
    if (a.match.scheduledAt !== null && b.match.scheduledAt !== null) return a.match.scheduledAt.localeCompare(b.match.scheduledAt);
    if (a.match.scheduledAt !== null) return -1;
    if (b.match.scheduledAt !== null) return 1;
    return (a.match.turn ?? Infinity) - (b.match.turn ?? Infinity);
  });
  for (const entry of entries) {
    const list = days.get(entry.day) ?? [];
    list.push(entry);
    days.set(entry.day, list);
  }
  return new Map([...days].sort(([a], [b]) => a.localeCompare(b)));
}

/** The day's time slots ("09:00", …, "Giliran #1", …, "Jam menyusul") in play order. */
export function slotsOfDay(entries: readonly ScheduleEntry[]): string[] {
  return [...new Set(entries.map((entry) => entry.time))];
}

export interface MatchDescriber {
  readonly names: Names;
  readonly courts: Names;
  readonly categories: ReadonlyMap<string, { name: string; code: string }>;
}

export function scheduleSheets(args: { matches: readonly MatchSummary[]; timeZone: string } & MatchDescriber): Sheet[] {
  const { matches, timeZone, names, courts, categories } = args;
  const rows: (string | number)[][] = [["Tanggal", "Jam", "Lapangan", "Kategori", "Babak", "No", "Tim / pasangan 1", "Skor", "Tim / pasangan 2", "Pemenang", "Status"]];
  const courtOrder = [...courts.keys()];
  for (const [day, entries] of scheduleByDay(matches, timeZone)) {
    // Entries already come in play order; a stable sort by court keeps it within each court.
    const sorted = entries.slice().sort((a, b) =>
      (a.courtId === null ? Infinity : courtOrder.indexOf(a.courtId)) - (b.courtId === null ? Infinity : courtOrder.indexOf(b.courtId)));
    for (const { match, time } of sorted) {
      rows.push([
        longDay(day),
        time,
        match.courtId ? courts.get(match.courtId) ?? "" : "Belum ada lapangan",
        categories.get(match.categoryId)?.name ?? "",
        match.roundLabel,
        match.matchNumber ?? "",
        teamName(names, match.homeTeamId),
        scoreText(match),
        teamName(names, match.awayTeamId),
        match.winnerTeamId ? teamName(names, match.winnerTeamId) : "",
        matchStatusLabel[match.status],
      ]);
    }
  }
  const unscheduled = matches.filter(isUnscheduled);
  const sheets: Sheet[] = [{ name: "Jadwal", rows, widths: [28, 12, 16, 24, 18, 6, 34, 22, 34, 34, 12] }];
  if (unscheduled.length > 0) {
    sheets.push({
      name: "Belum dijadwalkan",
      rows: [
        ["Kategori", "Babak", "No", "Tim / pasangan 1", "Tim / pasangan 2", "Status"],
        ...unscheduled.map((match) => [
          categories.get(match.categoryId)?.name ?? "",
          match.roundLabel,
          match.matchNumber ?? "",
          teamName(names, match.homeTeamId),
          teamName(names, match.awayTeamId),
          matchStatusLabel[match.status],
        ]),
      ],
      widths: [24, 18, 6, 34, 34, 12],
    });
  }
  return sheets;
}
