import { IMPORTED_KNOCKOUT_ROUND_BASE } from '@tournament/contracts';

import { sideKey } from './team-matching.js';
import type { XlsxCell, XlsxSheet } from './xlsx-reader.js';

/**
 * Turns the "Matches" export of Badminton Tournament Planner (tournamentsoftware.com,
 * the system PBSI events run on) into match rows.
 *
 * The export has a title block, then a header row — Time | Event | Nr | Round | Team 1 |
 * Team 2 — and one row per match, in order of play. Columns are found by their header,
 * not their position. Nothing here depends on how rounds are named: known codes get an
 * Indonesian label, anything else is kept as written.
 *
 * The Nr column is optional. Without it a match is known by its event, its round and the
 * two pairs playing it (see `pairingRef`), and is numbered by its place in its event.
 */

export interface OrderOfPlaySide {
  /** As written, e.g. "Kelvin Andriana+Yosef Aditama (PB NGEFOT)[1]". */
  readonly raw: string;
  readonly names: readonly string[];
  readonly clubs: readonly string[];
  readonly seed: number | null;
}

export interface OrderOfPlayRow {
  readonly sheet: string;
  readonly line: number;
  /** Position in the file, across sheets: the order of play. */
  readonly order: number;
  /** As written, e.g. "KELAS B - Group 01". */
  readonly event: string;
  /** The event without its group: what maps to a category ("KELAS B"). */
  readonly baseEvent: string;
  /** "Grup 01", or null for a draw (knockout) match. */
  readonly group: string | null;
  readonly nr: number;
  readonly round: string;
  readonly roundLabel: string;
  readonly roundNumber: number;
  readonly scheduledAt: string | null;
  /** The day (YYYY-MM-DD) when the file gives a day but no time; null when it has a time. */
  readonly scheduledDay: string | null;
  /** The turn written with that day ("Sat 12/12/2026 #2" is turn 2), when given. */
  readonly turn: number | null;
  readonly home: OrderOfPlaySide | null;
  readonly away: OrderOfPlaySide | null;
  /**
   * A knockout slot not decided yet ("A+B or C+D": the winner of an earlier match):
   * the pairs that may still fill it. Null when the slot holds a known pair or nothing.
   */
  readonly homeCandidates: readonly (readonly string[])[] | null;
  readonly awayCandidates: readonly (readonly string[])[] | null;
  /**
   * Identity across imports: the event and its match number ("KELAS B - Group 01#2"), or,
   * in a file without an Nr column, the event, round and both pairs (see `pairingRef`).
   */
  readonly externalRef: string;
  /** How `externalRef` was made: from the Nr column, or from the pairs (no Nr column). */
  readonly refKind: 'NR' | 'PAIRING';
}

export interface OrderOfPlay {
  readonly sheets: readonly string[];
  readonly rows: readonly OrderOfPlayRow[];
  readonly warnings: readonly string[];
}

export class OrderOfPlayError extends Error {}

const HEADERS = {
  time: /^(time|waktu|jam|date|tanggal)$/,
  event: /^(event|events|kategori|category|nomor pertandingan)$/,
  nr: /^(nr|no|no\.|#|match|match nr|partai)$/,
  round: /^(round|babak|ronde)$/,
  team1: /^(team ?1|tim ?1|player ?1|pemain ?1)$/,
  team2: /^(team ?2|tim ?2|player ?2|pemain ?2)$/,
} as const;
type Column = keyof typeof HEADERS;
/** Every column must be found except Nr, which some exports leave out. */
type Columns = Omit<Record<Column, number>, 'nr'> & { nr?: number };
const REQUIRED = (Object.keys(HEADERS) as Column[]).filter((column) => column !== 'nr');

/**
 * A match's identity in a file without match numbers: its event, its round and the two
 * pairs, in either order. Two pairs meet once per round, so this is unique, and it stays
 * the same when a later file moves the match to another time or court.
 */
export function pairingRef(event: string, round: string, home: OrderOfPlaySide, away: OrderOfPlaySide): string {
  const pairs = [sideKey(home.names), sideKey(away.names)].sort();
  return `${event}#${roundCode(round)}:${pairs.join('~')}`;
}

const roundCode = (round: string) => round.trim().toUpperCase().replace(/\s+/g, '');

/**
 * One side in a pairing reference: the pair ("a|b"), the pairs that may still fill an
 * undecided slot ("(a|b/c|d)"), or "?" when nothing is known. A later file that names
 * the pair is matched against these (see `slotsFit`).
 */
export function slotToken(side: OrderOfPlaySide | null, candidates: readonly (readonly string[])[] | null, placeholder: string | null = null): string {
  if (side !== null) return sideKey(side.names);
  if (candidates !== null && candidates.length > 0) return `(${candidates.map((names) => sideKey(names)).sort().join('/')})`;
  // "[winner #17]": unique per slot, and open to whichever pair comes to fill it.
  if (placeholder !== null) return `[${placeholder}]`;
  return '?';
}

/** The event-and-round prefix and the two side tokens of a pairing reference, or null. */
export function splitPairingRef(ref: string): { prefix: string; slots: [string, string] } | null {
  // The first "#" ends the event; slot names such as "[winner #17]" may hold more.
  const hash = ref.indexOf('#');
  const colon = hash < 0 ? -1 : ref.indexOf(':', hash);
  if (colon < 0) return null;
  const slots = ref.slice(colon + 1).split('~');
  if (slots.length !== 2) return null;
  return { prefix: ref.slice(0, colon + 1).toLowerCase(), slots: [slots[0]!.toLowerCase(), slots[1]!.toLowerCase()] };
}

/** Whether a side known now could be the slot written before. */
function slotFits(before: string, now: string): boolean {
  if (before === now || before === '?' || before.startsWith('[')) return true;
  if (before.startsWith('(') && before.endsWith(')') && !now.startsWith('(')) return before.slice(1, -1).split('/').includes(now);
  return false;
}

/** Whether a match imported as `before` is the one a later file writes as `now`, in either order. */
export function slotsFit(before: readonly [string, string], now: readonly [string, string]): boolean {
  return (slotFits(before[0], now[0]) && slotFits(before[1], now[1])) || (slotFits(before[0], now[1]) && slotFits(before[1], now[0]));
}

/**
 * Slots Tournament Planner fills later, written as where the team will come from:
 * a group place ("Group 1 #1", "Grup A #2") or the winner of a match ("Winner #17 -
 * Sat 05/12/2026 16:40"). Returns a short, stable name for it ("group 1 #1",
 * "winner #17"), or null for anything else.
 */
export function placeholderOf(text: string): string | null {
  const compact = text.replace(/\s+/g, ' ').trim();
  const group = /^(?:group|grup|pool|poule)\s+([a-z0-9]+)\s*#\s*(\d+)$/i.exec(compact);
  if (group) return `group ${group[1]!.toLowerCase()} #${group[2]}`;
  const winner = /^(winner|loser|pemenang|yang kalah)\s*(?:of\s*)?(?:match\s*|partai\s*)?#?\s*(\d+)\b/i.exec(compact);
  if (winner) return `${/^(loser|yang kalah)$/i.test(winner[1]!) ? 'loser' : 'winner'} #${winner[2]}`;
  return null;
}

/**
 * Reads a slot: a pair, or an undecided knockout slot that holds no team yet, written
 * as the pairs that may fill it ("A+B or C+D", also "atau") or as where the team will
 * come from ("Group 1 #1", "Winner #17 - …").
 */
export function parseSlot(raw: string | undefined): { side: OrderOfPlaySide | null; candidates: string[][] | null; placeholder: string | null } {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim();
  const placeholder = placeholderOf(text);
  if (placeholder !== null) return { side: null, candidates: null, placeholder };
  const parts = text.split(/\s+(?:or|atau)\s+/i);
  if (parts.length < 2) return { side: parseSide(raw), candidates: null, placeholder: null };
  const candidates = parts.map((part) => parseSide(part)).filter((side): side is OrderOfPlaySide => side !== null).map((side) => [...side.names]);
  return { side: null, candidates: candidates.length > 0 ? candidates : null, placeholder: null };
}

/** Shown on every preview of a file without an Nr column. */
export const WITHOUT_NR_NOTICE =
  'File ini tidak punya kolom Nr. Partai dikenali dari event, babak, dan kedua pasangan yang bertanding, lalu diberi nomor sesuai urutannya di file. ' +
  'Pakai format yang sama (tanpa Nr) untuk impor ulang berikutnya; pasangan yang ejaan atau partnernya berubah akan terbaca sebagai partai baru.';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, agu: 8, agt: 8,
  sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, des: 12,
};

interface CalendarDate { year: number; month: number; day: number }

/** A date written as 28/02/2026 (day first, as PBSI exports do) or "Saturday 28 Feb 2026". */
function findDate(text: string): { date: CalendarDate; rest: string } | null {
  // ISO, as XML spreadsheets and some CSV exports write dates: 2026-02-28T09:00.
  const iso = /(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(text);
  if (iso) return { date: { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) }, rest: text.replace(/^\s*\d{4}-\d{2}-\d{2}/, ' ').replace(iso[0], ' ') };
  const numeric = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(text);
  if (numeric) {
    let day = Number(numeric[1]);
    let month = Number(numeric[2]);
    // Only a US-style export could put a number above 12 second.
    if (month > 12 && day <= 12) [day, month] = [month, day];
    return { date: { year: Number(numeric[3]), month, day }, rest: text.replace(numeric[0], ' ') };
  }
  const named = /(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})/i.exec(text);
  const month = named ? MONTHS[named[2]!.toLowerCase()] : undefined;
  if (named && month !== undefined) {
    return { date: { year: Number(named[3]), month, day: Number(named[1]) }, rest: text.replace(named[0], ' ') };
  }
  return null;
}

function findClock(text: string): { hour: number; minute: number } | null {
  const clock = /(\d{1,2})[:.](\d{2})/.exec(text);
  if (!clock) return null;
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

/** Milliseconds the zone is ahead of UTC at that instant. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - instant;
}

/** A wall-clock time in the tournament's zone, as an instant. */
export function zonedTime(date: CalendarDate, hour: number, minute: number, timeZone: string): string {
  const wall = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  let instant = wall - zoneOffset(wall, timeZone);
  instant = wall - zoneOffset(instant, timeZone);
  return new Date(instant).toISOString();
}

/** Excel stores dates as days since 30 Dec 1899; the fraction is the time of day. */
function fromSerial(serial: number, fallback: CalendarDate | null): { date: CalendarDate | null; hour: number; minute: number } {
  const days = Math.floor(serial);
  const minutes = Math.round((serial - days) * 1440);
  let date = fallback;
  if (days >= 1) {
    const utc = new Date(Date.UTC(1899, 11, 30) + days * 86_400_000);
    date = { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
  }
  return { date, hour: Math.floor(minutes / 60) % 24, minute: minutes % 60 };
}

const dayKey = (date: CalendarDate) => `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;

interface Slot { at: string | null; day: string | null; turn: number | null }

/**
 * When a match is played: a time, or failing one a day and maybe a turn. Some orders of
 * play give the last rounds only a day and a turn ("Sat 12/12/2026 #1"): the matches of
 * turn 1 are played at once, as courts come free, then turn 2, and so on.
 */
function scheduledAt(cell: XlsxCell | undefined, dayOfSheet: CalendarDate | null, timeZone: string): Slot {
  const none: Slot = { at: null, day: null, turn: null };
  if (cell === undefined) return none;
  if (cell.numeric) {
    const value = Number(cell.text);
    if (!Number.isFinite(value)) return none;
    const { date, hour, minute } = fromSerial(value, dayOfSheet);
    return date === null ? none : { at: zonedTime(date, hour, minute, timeZone), day: null, turn: null };
  }
  const found = findDate(cell.text);
  const rest = found?.rest ?? cell.text;
  const clock = findClock(rest);
  const date = found?.date ?? dayOfSheet;
  if (date === null) return none;
  if (clock !== null) return { at: zonedTime(date, clock.hour, clock.minute, timeZone), day: null, turn: null };
  const turn = /#\s*(\d{1,3})\b/.exec(rest);
  // A day from the sheet's title alone, with nothing in the cell, is no schedule at all.
  if (found === null && turn === null) return none;
  return { at: null, day: dayKey(date), turn: turn === null || Number(turn[1]) < 1 ? null : Number(turn[1]) };
}

const GROUP = /^(.*?)\s*(?:[-–—:]\s*)?\b(?:group|grup|pool|poule)\s+([a-z0-9]+)\s*$/i;

export function splitEvent(event: string): { baseEvent: string; group: string | null } {
  const match = GROUP.exec(event.trim());
  if (match && match[1]!.trim() !== '') return { baseEvent: match[1]!.trim(), group: `Grup ${match[2]!.toUpperCase()}` };
  return { baseEvent: event.trim(), group: null };
}

/** A label for a round code, and a number that keeps later rounds after earlier ones. */
export function roundOf(code: string, group: string | null): { label: string; number: number } {
  const compact = code.trim().toUpperCase().replace(/\s+/g, '');
  // Fixed numbers above 100 (final = 107), so per-round rules never reach group rounds.
  const knockout = (players: number, label: string) => ({ label, number: IMPORTED_KNOCKOUT_ROUND_BASE + Math.max(1, Math.round(Math.log2(256 / players))) });
  let result: { label: string; number: number };
  let match: RegExpExecArray | null;
  if ((match = /^RR(\d+)$/.exec(compact))) result = { label: `Putaran ${match[1]}`, number: Number(match[1]) };
  else if ((match = /^ROUND(\d+)$/.exec(compact)) || (match = /^BABAK(\d+)$/.exec(compact))) result = { label: `Babak ${match[1]}`, number: Number(match[1]) };
  else if ((match = /^R(\d+)$/.exec(compact)) && Number(match[1]) >= 8) result = knockout(Number(match[1]), `${match[1]} besar`);
  else if (/^(QF|QUARTERFINALS?|1\/4|PEREMPATFINAL)$/.test(compact)) result = knockout(8, 'Perempat final');
  else if (/^(SF|SEMIFINALS?|1\/2|SEMIFINAL)$/.test(compact)) result = knockout(4, 'Semifinal');
  else if (/^(F|FINAL|FINALS)$/.test(compact)) result = knockout(2, 'Final');
  else if (/^(3\/4|3RD|P3|BRONZE|3RDPLACE|JUARA3)$/.test(compact)) result = knockout(2, 'Perebutan juara 3');
  else if ((match = /^Q-?R?(\d+)$/.exec(compact))) result = { label: `Kualifikasi ${match[1]}`, number: Number(match[1]) };
  else result = { label: code.trim() || 'Babak', number: 1 };
  return group === null ? result : { label: `${group} · ${result.label}`, number: result.number };
}

export function parseSide(raw: string | undefined): OrderOfPlaySide | null {
  let text = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (text === '' || /^(bye|-|–|tbd|n\/a|kosong)$/i.test(text)) return null;
  let seed: number | null = null;
  const clubs: string[] = [];
  // Trailing markers: [1] is a seed; [WC], [Q] and the like are just dropped.
  for (let marker = /\[([^\]]*)\]\s*$/.exec(text); marker; marker = /\[([^\]]*)\]\s*$/.exec(text)) {
    if (/^\d+$/.test(marker[1]!.trim())) seed = Number(marker[1]);
    text = text.slice(0, marker.index).trim();
  }
  // "(CLUB) Name" (how printed orders of play show the second team) and "Name (CLUB)".
  const leading = /^\(([^)]*)\)\s*/.exec(text);
  if (leading) {
    clubs.push(...leading[1]!.split('/'));
    text = text.slice(leading[0].length);
  }
  const trailing = /\s*\(([^)]*)\)$/.exec(text);
  if (trailing) {
    clubs.push(...trailing[1]!.split('/'));
    text = text.slice(0, trailing.index);
  }
  const names = text.split('+').map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return null;
  return { raw: (raw ?? '').trim(), names, clubs: clubs.map((club) => club.trim()).filter(Boolean), seed };
}

const normaliseHeader = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** How each expected column is named to the organiser, with the names it may carry. */
const COLUMN_LABEL: Record<Column, string> = {
  time: 'Time (Waktu/Jam)',
  event: 'Event (Kategori)',
  nr: 'Nr (No/Partai)',
  round: 'Round (Babak)',
  team1: 'Team 1 (Tim 1)',
  team2: 'Team 2 (Tim 2)',
};

function headerMatch(cells: ReadonlyMap<number, XlsxCell>): Partial<Record<Column, number>> {
  const found: Partial<Record<Column, number>> = {};
  for (const [index, cell] of cells) {
    const text = normaliseHeader(cell.text);
    for (const [column, pattern] of Object.entries(HEADERS) as [Column, RegExp][]) {
      if (found[column] === undefined && pattern.test(text)) found[column] = index;
    }
  }
  return found;
}

function headerColumns(cells: ReadonlyMap<number, XlsxCell>): Columns | null {
  const found = headerMatch(cells);
  return REQUIRED.every((column) => found[column] !== undefined) ? found as Columns : null;
}

const listOf = (items: readonly string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} dan ${items.at(-1)}`);

export function parseOrderOfPlay(sheets: readonly XlsxSheet[], timeZone: string): OrderOfPlay {
  const rows: OrderOfPlayRow[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const usedSheets: string[] = [];
  let order = 0;
  // For explaining a file that cannot be used: the row that looked most like a header,
  // what the first rows say, and match rows that had to be skipped.
  let closest: { sheet: string; line: number; found: Column[] } | null = null;
  const opening: string[] = [];
  const skipped: string[] = [];
  let headerAt: string | null = null;

  // Without an Nr column: the running number of each event, and each round's matches whose
  // pairs are not known yet (a later knockout round), which can only be told apart by place.
  const numberInEvent = new Map<string, number>();
  const unknownInRound = new Map<string, number>();
  let withoutNr = false;

  for (const sheet of sheets) {
    const lines = [...sheet.rows.keys()].sort((a, b) => a - b);
    let columns: Columns | null = null;
    // The title block above the header usually names the day ("Saturday 28 Feb 2026").
    let dayOfSheet = findDate(sheet.name)?.date ?? null;
    for (const line of lines) {
      const cells = sheet.rows.get(line)!;
      if (columns === null) {
        columns = headerColumns(cells);
        const found = Object.keys(headerMatch(cells)) as Column[];
        if (found.length > (closest?.found.length ?? 0)) closest = { sheet: sheet.name, line, found };
        if (opening.length < 3) opening.push(`baris ${line}: "${[...cells.values()].map((value) => value.text).join(' | ').slice(0, 90)}"`);
        if (columns !== null) headerAt ??= `${sheet.name} baris ${line}`;
        if (columns === null && dayOfSheet === null) {
          for (const cell of cells.values()) dayOfSheet ??= findDate(cell.text)?.date ?? null;
        }
        continue;
      }
      const hasNr = columns.nr !== undefined;
      const cell = (column: Column) => {
        const index = columns![column];
        return index === undefined ? undefined : cells.get(index);
      };
      const event = cell('event')?.text ?? '';
      const nr = hasNr ? Number(/\d+/.exec(cell('nr')?.text ?? '')?.[0] ?? NaN) : 1;
      if (event === '' || !Number.isInteger(nr) || nr < 1) {
        // A repeated header (each printed page has one) or a footer line.
        if (headerColumns(cells) === null && [...cells.values()].some((value) => value.text !== '')) {
          const reason = event === '' ? 'kolom Event kosong' : `kolom Nr "${cell('nr')?.text ?? ''}" bukan nomor partai`;
          skipped.push(`baris ${line} (${reason})`);
          if (event !== '') warnings.push(`${sheet.name} baris ${line}: ${reason}, baris dilewati.`);
        }
        continue;
      }
      // A slot may be undecided: "A+B or C+D" (the winner of an earlier match).
      const homeSlot = parseSlot(cell('team1')?.text);
      const awaySlot = parseSlot(cell('team2')?.text);
      const home = homeSlot.side;
      const away = awaySlot.side;
      if ((cell('team1')?.text ?? '').trim().toLowerCase() === 'bye' || (cell('team2')?.text ?? '').trim().toLowerCase() === 'bye') continue;
      const { baseEvent, group } = splitEvent(event);
      const round = cell('round')?.text ?? '';
      const { label, number } = roundOf(round, group);
      const eventName = event.replace(/\s+/g, ' ').trim();
      let matchNr = nr;
      let externalRef = `${eventName}#${nr}`;
      if (!hasNr) {
        withoutNr = true;
        if (home !== null && away !== null) {
          externalRef = pairingRef(eventName, round, home, away);
        } else if (homeSlot.candidates !== null || awaySlot.candidates !== null || homeSlot.placeholder !== null || awaySlot.placeholder !== null) {
          // Undecided: named by the pairs that may play it, or where they come from, so
          // the next file, with the pairs known, finds this same match (see `slotsFit`).
          externalRef = `${eventName}#${roundCode(round)}:${[slotToken(home, homeSlot.candidates, homeSlot.placeholder), slotToken(away, awaySlot.candidates, awaySlot.placeholder)].sort().join('~')}`;
        } else {
          const roundKey = `${eventName}#${roundCode(round)}`.toLowerCase();
          const place = (unknownInRound.get(roundKey) ?? 0) + 1;
          unknownInRound.set(roundKey, place);
          externalRef = `${eventName}#${roundCode(round)}@${place}`;
        }
        if (seen.has(externalRef.toLowerCase())) {
          warnings.push(`${eventName} ${label}: ${home?.raw ?? '?'} lawan ${away?.raw ?? '?'} muncul lebih dari sekali; yang pertama dipakai.`);
          continue;
        }
        matchNr = (numberInEvent.get(eventName.toLowerCase()) ?? 0) + 1;
        numberInEvent.set(eventName.toLowerCase(), matchNr);
      } else if (seen.has(externalRef.toLowerCase())) {
        warnings.push(`${event} #${nr} muncul lebih dari sekali; yang pertama dipakai.`);
        continue;
      }
      seen.add(externalRef.toLowerCase());
      const slot = scheduledAt(cell('time'), dayOfSheet, timeZone);
      const time = slot.at;
      if (time === null && slot.day !== null) {
        warnings.push(`${event} #${matchNr}: tanpa jam, diimpor di hari ${slot.day}${slot.turn === null ? '' : ` giliran #${slot.turn}`}.`);
      } else if (time === null) {
        warnings.push(cell('time') === undefined
          ? `${event} #${matchNr}: kolom Time kosong, pertandingan diimpor tanpa jam.`
          : `${event} #${matchNr}: jam "${cell('time')!.text}" tidak terbaca (contoh yang benar: "Sat 28/02/2026 09:00", atau "09:00" dengan tanggal di judul sheet), pertandingan diimpor tanpa jam.`);
      }
      rows.push({
        sheet: sheet.name,
        line,
        order: order += 1,
        event: event.replace(/\s+/g, ' ').trim(),
        baseEvent,
        group,
        nr: matchNr,
        round,
        roundLabel: label,
        roundNumber: number,
        scheduledAt: time,
        scheduledDay: slot.day,
        turn: slot.turn,
        home,
        away,
        homeCandidates: homeSlot.candidates,
        awayCandidates: awaySlot.candidates,
        externalRef,
        refKind: hasNr ? 'NR' : 'PAIRING',
      });
    }
    if (columns !== null) usedSheets.push(sheet.name);
  }

  if (usedSheets.length === 0) {
    const all = REQUIRED;
    if (closest !== null && closest.found.length >= 2) {
      const missing = all.filter((column) => !closest!.found.includes(column));
      throw new OrderOfPlayError(
        `Baris judul kolom belum lengkap. Baris yang paling mirip ada di ${closest.sheet} baris ${closest.line}, berisi ${listOf(closest.found.map((column) => COLUMN_LABEL[column]))}; ` +
        `yang kurang: ${listOf(missing.map((column) => COLUMN_LABEL[column]))}. Tambahkan kolom itu atau perbaiki namanya, lalu unggah lagi.`,
      );
    }
    throw new OrderOfPlayError(
      `Baris judul kolom tidak ditemukan. File perlu punya kolom ${listOf(all.map((column) => COLUMN_LABEL[column]))} (kolom ${COLUMN_LABEL.nr} boleh ada), seperti ekspor "Matches" dari Tournament Planner. ` +
      (opening.length > 0 ? `Isi awal file: ${opening.join('; ')}.` : 'File tidak berisi teks yang bisa dibaca.'),
    );
  }
  if (rows.length === 0) {
    throw new OrderOfPlayError(
      `Judul kolom ditemukan (${headerAt}), tetapi tidak ada baris pertandingan di bawahnya. Setiap pertandingan perlu kolom Event terisi dan Nr berupa nomor partai` +
      (skipped.length > 0 ? `; baris yang dilewati: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? `, dan ${skipped.length - 5} lainnya` : ''}.` : '.'),
    );
  }
  return { sheets: usedSheets, rows, warnings: withoutNr ? [WITHOUT_NR_NOTICE, ...warnings] : warnings };
}
