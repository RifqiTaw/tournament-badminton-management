import type { CategoryDiscipline } from '@tournament/contracts';

import type { XlsxCell, XlsxSheet } from '../schedule-import/xlsx-reader.js';

/**
 * Reads a draw's participants as PBSI keeps them (an export of Tournament Planner's
 * entries): one sheet per event ("TPA - Main Draw"), a header row (No. | Name | Gender |
 * DOB | Points | Member ID | Club | seed, in any order and with any of them missing but
 * Name), then one numbered row per entry. In a doubles sheet the partner follows on the
 * next row with an empty No.
 */

export interface DrawingPlayer {
  readonly name: string;
  /** PBSI member id (digits only), when the file has one. */
  readonly memberId: string | null;
  readonly gender: 'MALE' | 'FEMALE' | null;
  /** ISO date (yyyy-mm-dd). */
  readonly birthDate: string | null;
  readonly club: string | null;
  readonly row: number;
}

export interface DrawingEntry {
  readonly row: number;
  readonly seed: number | null;
  readonly players: readonly DrawingPlayer[];
}

export interface DrawingEvent {
  /** Category code: the sheet name before " - ", in capitals ("TPA"). */
  readonly code: string;
  readonly sheets: readonly string[];
  readonly discipline: CategoryDiscipline;
  readonly entries: readonly DrawingEntry[];
}

export interface DrawingProblem {
  readonly sheet: string;
  readonly row: number;
  readonly reason: string;
}

export interface Drawing {
  readonly events: readonly DrawingEvent[];
  readonly skipped: readonly DrawingProblem[];
  readonly warnings: readonly string[];
}

/** A file that is not a draw at all; the message says why, for the organiser. */
export class DrawingError extends Error {}

type Column = 'no' | 'name' | 'gender' | 'dob' | 'memberId' | 'club' | 'seed';

const HEADERS: readonly [Column, RegExp][] = [
  ['no', /^(no|nomor|#)\.?$/],
  ['name', /^(name|nama|nama pemain|player|player name)$/],
  ['gender', /^(gender|jenis kelamin|jk|sex|l\/p)$/],
  ['dob', /^(dob|date of birth|birth date|tanggal lahir|tgl lahir|tgl\. lahir)$/],
  ['memberId', /^(member id|memberid|member|id anggota|no\.? anggota|nomor anggota|nia|id pbsi)$/],
  ['club', /^(club|klub|pb|perkumpulan|asal|asal klub)$/],
  ['seed', /^(seed|seeding|unggulan)$/],
];

const cellText = (cell: XlsxCell | undefined) => (cell?.text ?? '').replace(/\s+/g, ' ').trim();

/** Collapsed spaces, lower case, accents off: how two spellings of one name are compared. */
export function normaliseName(value: string): string {
  return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** "TPA - Main Draw" → "TPA"; "GD Putra" → "GD_PUTRA"; at most 12 characters. */
export function eventCode(sheetName: string): string {
  const head = sheetName.split(/\s+-\s+/)[0] ?? sheetName;
  return head.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 12).replace(/_+$/g, '');
}

function headerOf(sheet: XlsxSheet): { row: number; columns: Map<Column, number> } | null {
  let checked = 0;
  for (const [rowNumber, cells] of sheet.rows) {
    if (checked++ >= 15) break;
    const columns = new Map<Column, number>();
    for (const [index, cell] of cells) {
      const text = cellText(cell).toLowerCase();
      const match = HEADERS.find(([, pattern]) => pattern.test(text));
      if (match !== undefined && !columns.has(match[0])) columns.set(match[0], index);
    }
    if (columns.has('name')) return { row: rowNumber, columns };
  }
  return null;
}

function genderOf(text: string): 'MALE' | 'FEMALE' | null {
  const value = text.toLowerCase();
  if (['m', 'l', 'male', 'laki-laki', 'laki laki', 'putra', 'pa'].includes(value)) return 'MALE';
  if (['f', 'p', 'w', 'female', 'perempuan', 'wanita', 'putri', 'pi'].includes(value)) return 'FEMALE';
  return null;
}

const iso = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (year < 1900 || year > 2100) return null;
  return date.toISOString().slice(0, 10);
};

/** mm/dd/yyyy as Tournament Planner writes it (dd/mm/yyyy when the first part is over 12), yyyy-mm-dd, or an Excel date. */
export function birthDateOf(cell: XlsxCell | undefined): string | null {
  const text = cellText(cell);
  if (text === '') return null;
  if (cell?.numeric === true) {
    const serial = Number(text);
    if (!Number.isFinite(serial) || serial < 1 || serial > 80_000) return null;
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000).toISOString().slice(0, 10);
  }
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (isoMatch !== null) return iso(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  const parts = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  if (parts === null) return null;
  const first = Number(parts[1]);
  const second = Number(parts[2]);
  const year = Number(parts[3]);
  return first > 12 ? iso(year, second, first) : iso(year, first, second);
}

function memberIdOf(text: string): string | null {
  const value = text.replace(/\.0+$/, '').replace(/\s+/g, '');
  return /^\d{3,20}$/.test(value) && !/^0+$/.test(value) ? value : null;
}

function clubOf(text: string): string | null {
  return text === '' || /^[-–—.]+$/.test(text) ? null : text.slice(0, 200);
}

/** The same person twice: one member id, or (without ids) the same name and club. */
function samePerson(a: DrawingPlayer, b: DrawingPlayer): boolean {
  if (a.memberId !== null && b.memberId !== null) return a.memberId === b.memberId;
  return normaliseName(a.name) === normaliseName(b.name) && normaliseName(a.club ?? '') === normaliseName(b.club ?? '');
}

export function parseDrawing(sheets: readonly XlsxSheet[]): Drawing {
  const skipped: DrawingProblem[] = [];
  const warnings: string[] = [];
  const events = new Map<string, { code: string; sheets: string[]; entries: DrawingEntry[]; doubles: boolean }>();

  for (const sheet of sheets) {
    if (sheet.rows.size === 0) continue;
    const header = headerOf(sheet);
    if (header === null) {
      warnings.push(`Sheet "${sheet.name}" dilewati: tidak ada baris judul dengan kolom Name/Nama.`);
      continue;
    }
    const code = eventCode(sheet.name);
    if (code === '') {
      warnings.push(`Sheet "${sheet.name}" dilewati: namanya tidak bisa dijadikan kode kategori.`);
      continue;
    }
    const { columns } = header;
    // A seed column whose header was left empty (seen in real draws): small whole
    // numbers just right of the last named column.
    if (!columns.has('seed')) {
      const next = Math.max(...columns.values()) + 1;
      const values = [...sheet.rows].filter(([rowNumber]) => rowNumber > header.row).map(([, cells]) => cellText(cells.get(next))).filter((text) => text !== '');
      if (values.length > 0 && values.every((text) => /^\d{1,2}$/.test(text.replace(/\.0+$/, '')))) columns.set('seed', next);
    }
    const at =(cells: ReadonlyMap<number, XlsxCell>, column: Column) => {
      const index = columns.get(column);
      return index === undefined ? undefined : cells.get(index);
    };

    // Entries as the sheet lists them: a numbered row, then its partner rows.
    const raw: { row: number; seed: number | null; players: DrawingPlayer[] }[] = [];
    for (const [rowNumber, cells] of sheet.rows) {
      if (rowNumber <= header.row) continue;
      const name = cellText(at(cells, 'name')).slice(0, 200);
      if (name === '') continue;
      const player: DrawingPlayer = {
        name,
        memberId: memberIdOf(cellText(at(cells, 'memberId'))),
        gender: genderOf(cellText(at(cells, 'gender'))),
        birthDate: birthDateOf(at(cells, 'dob')),
        club: clubOf(cellText(at(cells, 'club'))),
        row: rowNumber,
      };
      const numbered = !columns.has('no') || cellText(at(cells, 'no')) !== '';
      const last = raw[raw.length - 1];
      if (numbered || last === undefined) {
        const seedText = cellText(at(cells, 'seed'));
        const seed = /^\d+$/.test(seedText.replace(/\.0+$/, '')) ? Number(seedText.replace(/\.0+$/, '')) : null;
        raw.push({ row: rowNumber, seed: seed !== null && seed >= 1 ? seed : null, players: [player] });
      } else {
        last.players.push(player);
      }
    }
    if (raw.length === 0) {
      warnings.push(`Sheet "${sheet.name}" tidak berisi peserta.`);
      continue;
    }

    const doubles = raw.some((entry) => entry.players.length > 1);
    const event = events.get(code) ?? { code, sheets: [], entries: [], doubles };
    if (events.has(code) && event.doubles !== doubles) {
      warnings.push(`Sheet "${sheet.name}" dilewati: kategori ${code} di sheet lain ${event.doubles ? 'ganda' : 'tunggal'}, di sheet ini ${doubles ? 'ganda' : 'tunggal'}.`);
      continue;
    }
    events.set(code, event);
    event.sheets.push(sheet.name);

    const seeds = new Map<number, number>();
    for (const entry of raw) {
      const label = entry.players.map((player) => player.name).join(' / ');
      if (doubles && entry.players.length !== 2) {
        skipped.push({ sheet: sheet.name, row: entry.row, reason: entry.players.length < 2 ? `${label}: tidak ada pasangan di baris berikutnya` : `${label}: lebih dari dua pemain dalam satu pasangan` });
        continue;
      }
      if (doubles && samePerson(entry.players[0]!, entry.players[1]!)) {
        skipped.push({ sheet: sheet.name, row: entry.row, reason: `${label}: pemain yang sama dua kali dalam satu pasangan` });
        continue;
      }
      const clash = entry.players.find((player) => event.entries.some((earlier) => earlier.players.some((other) => samePerson(player, other))));
      if (clash !== undefined) {
        const earlier = event.entries.find((other) => other.players.some((candidate) => samePerson(clash, candidate)))!;
        skipped.push({ sheet: sheet.name, row: entry.row, reason: `${clash.name} sudah tercantum di ${code} (baris ${earlier.row}); baris ini dilewati` });
        continue;
      }
      let seed = entry.seed;
      if (seed !== null && seeds.has(seed)) {
        warnings.push(`${code}: unggulan ${seed} tercantum dua kali (baris ${seeds.get(seed)} dan ${entry.row}); yang kedua diabaikan.`);
        seed = null;
      }
      if (seed !== null) seeds.set(seed, entry.row);
      event.entries.push({ row: entry.row, seed, players: entry.players });
    }
  }

  // A member id with two different names is most likely a typo in one of them.
  const byId = new Map<string, DrawingPlayer>();
  for (const event of events.values()) {
    for (const entry of event.entries) {
      for (const player of entry.players) {
        if (player.memberId === null) continue;
        const first = byId.get(player.memberId);
        if (first === undefined) byId.set(player.memberId, player);
        else if (normaliseName(first.name) !== normaliseName(player.name)) {
          warnings.push(`Member ID ${player.memberId} dipakai "${first.name}" dan "${player.name}"; keduanya dianggap pemain yang sama ("${first.name}").`);
        }
      }
    }
  }

  return {
    events: [...events.values()].map((event) => ({ code: event.code, sheets: event.sheets, discipline: event.doubles ? 'DOUBLES' : 'SINGLES', entries: event.entries })),
    skipped,
    warnings,
  };
}
