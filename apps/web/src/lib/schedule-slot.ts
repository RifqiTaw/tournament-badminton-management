import { dayKeyOf, longDay } from "@/lib/export/competition-export";

/**
 * When a match is played, as far as it is known. A time (`scheduledAt`) always wins; an
 * order of play that gives only a day and a turn ("Sat 12/12/2026 #1") leaves the match on
 * that day as "Giliran #1", never at an invented time.
 */
export interface Slotted {
  readonly scheduledAt?: string | null;
  readonly scheduledDay?: string | null;
  readonly turn?: number | null;
}

/** `YYYY-MM-DD` the match is played, in the tournament's zone; null when not known. */
export function playDay(match: Slotted, timeZone: string): string | null {
  if (match.scheduledAt) return dayKeyOf(match.scheduledAt, timeZone);
  return match.scheduledDay ?? null;
}

/** "Giliran #2", or "Jam menyusul" for a day with no turn; null when it has a time or no day. */
export function turnLabel(match: Slotted): string | null {
  if (match.scheduledAt || !match.scheduledDay) return null;
  return match.turn ? `Giliran #${match.turn}` : "Jam menyusul";
}

/**
 * "Minggu, 13 Desember 2026 · Giliran #2" for a match with a day but no time; null
 * otherwise (the caller formats a time its own way).
 */
export function dayTurnText(match: Slotted): string | null {
  const turn = turnLabel(match);
  return turn ? `${longDay(match.scheduledDay!)} · ${turn}` : null;
}

/** Order of play: by day, then the timed matches by time, then the turns; no day last. */
export function compareSchedule(a: Slotted, b: Slotted, timeZone: string): number {
  return compareSlots(a, playDay(a, timeZone), b, playDay(b, timeZone));
}

/** The same as sorting with `compareSchedule`, but works out each match's day only once. */
export function sortSchedule<T extends Slotted>(matches: readonly T[], timeZone: string): T[] {
  return matches
    .map((match) => ({ match, day: playDay(match, timeZone) }))
    .sort((a, b) => compareSlots(a.match, a.day, b.match, b.day))
    .map(({ match }) => match);
}

function compareSlots(a: Slotted, playedA: string | null, b: Slotted, playedB: string | null): number {
  const dayA = playedA ?? "~";
  const dayB = playedB ?? "~";
  if (dayA !== dayB) return dayA < dayB ? -1 : 1;
  if (a.scheduledAt && b.scheduledAt) return a.scheduledAt.localeCompare(b.scheduledAt);
  if (a.scheduledAt) return -1;
  if (b.scheduledAt) return 1;
  return (a.turn ?? Infinity) - (b.turn ?? Infinity);
}
