/**
 * Tournament-local time for the scheduling planner. Every time on the planner is shown
 * (and typed) in the tournament's own IANA zone, never the browser's: an organiser
 * planning a Jakarta event from abroad must still see 09.00 for a 09.00 match.
 */

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function zonedParts(instant: string | number, timeZone: string): ZonedParts {
  const parts = partsFormatter(timeZone).formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour") % 24, minute: value("minute") };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The tournament-local calendar day of an instant, `YYYY-MM-DD`. */
export function dayKey(instant: string, timeZone: string): string {
  const parts = zonedParts(instant, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** Minutes since tournament-local midnight. */
export function minuteOfDay(instant: string, timeZone: string): number {
  const parts = zonedParts(instant, timeZone);
  return parts.hour * 60 + parts.minute;
}

/** `09.30` in the tournament's zone. */
export function formatClock(instant: string, timeZone: string): string {
  const parts = zonedParts(instant, timeZone);
  return `${pad(parts.hour)}.${pad(parts.minute)}`;
}

/** `Sen, 4 Nov 09.30` in the tournament's zone. */
export function formatDateTime(instant: string, timeZone: string): string {
  const day = new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", timeZone }).format(new Date(instant));
  return `${day} ${formatClock(instant, timeZone)}`;
}

/** A `YYYY-MM-DD` day key as a heading, e.g. `Rabu, 4 November 2026`. */
export function formatDayKey(key: string): string {
  return new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${key}T00:00:00Z`));
}

/** `HH.mm` for a minute of the day. */
export function clockOfMinute(minute: number): string {
  return `${pad(Math.floor(minute / 60) % 24)}.${pad(minute % 60)}`;
}

function offsetAt(utcMs: number, timeZone: string): number {
  const parts = zonedParts(utcMs, timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(utcMs / 60_000) * 60_000;
}

/**
 * A `datetime-local` value (`YYYY-MM-DDTHH:mm`) read as wall-clock time in the
 * tournament's zone, as an ISO instant; null when it is not one.
 */
export function zonedLocalToIso(local: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (match === null) return null;
  const [, year, month, day, hour, minute] = match.map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // Two passes settle the offset across a daylight-saving change.
  let guess = wall - offsetAt(wall, timeZone);
  guess = wall - offsetAt(guess, timeZone);
  return Number.isNaN(guess) ? null : new Date(guess).toISOString();
}

/** An ISO instant as a `datetime-local` value in the tournament's zone. */
export function isoToZonedLocal(instant: string, timeZone: string): string {
  const parts = zonedParts(instant, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}
