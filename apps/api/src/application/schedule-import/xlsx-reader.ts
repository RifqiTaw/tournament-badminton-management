import { inflateRawSync } from 'node:zlib';

/**
 * Reads the cell values of an .xlsx workbook, without a dependency.
 *
 * An .xlsx file is a ZIP of XML parts. This reads the ZIP's central directory, inflates
 * the parts it needs (workbook, relationships, shared strings, sheets) and returns each
 * sheet as rows of cell text. Numbers stay as written (dates arrive as Excel serial
 * numbers, which the caller interprets); formatting, formulas and styles are ignored.
 */

export interface XlsxCell {
  readonly text: string;
  /** True for a number cell, whose `text` is the stored number (dates are serials). */
  readonly numeric: boolean;
}

export interface XlsxSheet {
  readonly name: string;
  /** Rows by spreadsheet row number (1-based); cells by column index (0-based). */
  readonly rows: ReadonlyMap<number, ReadonlyMap<number, XlsxCell>>;
}

/** A file that cannot be read as a spreadsheet; the message says why, for the organiser. */
export class SpreadsheetReadError extends Error {}
export class XlsxReadError extends SpreadsheetReadError {}

function readZip(buffer: Buffer): Map<string, Buffer> {
  // End of central directory: the last record, found by scanning back for its signature.
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65_557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new XlsxReadError('File Excel (.xlsx) ini rusak atau terpotong saat diunduh. Ekspor ulang dari Tournament Planner, atau buka di Excel lalu simpan ulang.');
  const entries = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < entries; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new XlsxReadError('Isi file Excel (.xlsx) rusak. Buka di Excel lalu simpan ulang sebagai .xlsx, kemudian unggah lagi.');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeader = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;

    if (buffer.readUInt32LE(localHeader) !== 0x04034b50) throw new XlsxReadError('Isi file Excel (.xlsx) rusak. Buka di Excel lalu simpan ulang sebagai .xlsx, kemudian unggah lagi.');
    const dataStart = localHeader + 30 + buffer.readUInt16LE(localHeader + 26) + buffer.readUInt16LE(localHeader + 28);
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) files.set(name, Buffer.from(data));
    else if (method === 8) files.set(name, inflateRawSync(data));
    // Other methods never appear in spreadsheets; such a part is simply unreadable.
  }
  return files;
}

const decode = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&');

/** The text of every <t> run inside a fragment (rich text splits one string into runs). */
const runs = (fragment: string): string =>
  decode((fragment.match(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>/g) ?? []).map((run) => run.replace(/^<t(?:\s[^>]*)?>|<\/t>$/g, '')).join(''));

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)?.[0] ?? 'A';
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

export function readXlsx(buffer: Buffer): XlsxSheet[] {
  let files: Map<string, Buffer>;
  try {
    files = readZip(buffer);
  } catch (error) {
    if (error instanceof XlsxReadError) throw error;
    throw new XlsxReadError('File Excel (.xlsx) ini rusak atau terpotong saat diunduh. Ekspor ulang dari Tournament Planner, atau buka di Excel lalu simpan ulang.');
  }
  const text = (path: string) => files.get(path)?.toString('utf8');
  const workbook = text('xl/workbook.xml');
  if (workbook === undefined) {
    // Other ZIP-based documents, named so the organiser knows what was picked.
    if (text('mimetype')?.includes('opendocument.spreadsheet')) throw new XlsxReadError('Ini file LibreOffice/OpenOffice (.ods). Buka file itu lalu simpan sebagai .xlsx atau .csv, kemudian unggah lagi.');
    if (files.has('word/document.xml')) throw new XlsxReadError('Ini dokumen Word (.docx), bukan spreadsheet. Pilih file ekspor Matches dari Tournament Planner.');
    if ([...files.keys()].some((name) => name.startsWith('ppt/'))) throw new XlsxReadError('Ini file PowerPoint, bukan spreadsheet. Pilih file ekspor Matches dari Tournament Planner.');
    throw new XlsxReadError('File ZIP ini bukan workbook Excel. Pilih file .xlsx, .xls, atau .csv hasil ekspor Matches dari Tournament Planner.');
  }

  const shared = (text('xl/sharedStrings.xml')?.match(/<si\s*\/>|<si>[\s\S]*?<\/si>/g) ?? []).map(runs);
  const targets = new Map<string, string>();
  for (const relation of text('xl/_rels/workbook.xml.rels')?.match(/<Relationship\s[^>]*>/g) ?? []) {
    const id = attribute(relation, 'Id');
    const target = attribute(relation, 'Target');
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
  }

  const sheets: XlsxSheet[] = [];
  for (const tag of workbook.match(/<sheet\s[^>]*>/g) ?? []) {
    const name = decode(attribute(tag, 'name') ?? `Sheet${sheets.length + 1}`);
    const target = targets.get(attribute(tag, 'r:id') ?? '');
    const xml = target === undefined ? undefined : text(target);
    if (xml === undefined) continue;
    const rows = new Map<number, Map<number, XlsxCell>>();
    // Excel writes empty but styled rows and cells self-closed (<c r="C4" s="2"/>): each is
    // matched on its own, or it would swallow the next one and lose or shift its value.
    for (const row of xml.match(/<row(?:\s(?:[^>"]|"[^"]*")*?)?(?:\/>|>[\s\S]*?<\/row>)/g) ?? []) {
      const rowNumber = Number(attribute(row.slice(0, row.indexOf('>') + 1), 'r') ?? rows.size + 1);
      const cells = new Map<number, XlsxCell>();
      let position = 0;
      for (const cell of row.match(/<c(?:\s(?:[^>"]|"[^"]*")*?)?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const open = cell.slice(0, cell.indexOf('>') + 1);
        const reference = attribute(open, 'r');
        const column = reference === undefined ? position : columnIndex(reference);
        position = column + 1;
        const type = attribute(open, 't');
        const value = /<v>([\s\S]*?)<\/v>/.exec(cell)?.[1];
        let content: XlsxCell | null = null;
        if (type === 's' && value !== undefined) content = { text: shared[Number(value)] ?? '', numeric: false };
        else if (type === 'inlineStr') content = { text: runs(cell), numeric: false };
        else if (type === 'str' || type === 'e') content = value === undefined ? null : { text: decode(value), numeric: false };
        else if (type === 'b') content = value === undefined ? null : { text: value === '1' ? 'TRUE' : 'FALSE', numeric: false };
        else if (value !== undefined) content = { text: value, numeric: true };
        if (content !== null && content.text.trim() !== '') cells.set(column, { text: content.text.trim(), numeric: content.numeric });
      }
      if (cells.size > 0) rows.set(rowNumber, cells);
    }
    sheets.push({ name, rows });
  }
  if (sheets.length === 0) throw new XlsxReadError('File Excel tidak berisi sheet yang bisa dibaca');
  return sheets;
}
