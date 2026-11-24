import type { XlsxCell, XlsxSheet } from './xlsx-reader.js';

/**
 * Table formats that arrive as text: CSV/TSV, an HTML table (what many web apps save
 * with an .xls name) and Excel 2003 XML spreadsheets. Each becomes the same rows of
 * cells the .xlsx reader produces.
 */

/** Text in whatever encoding the file uses: UTF-8 or UTF-16 by their marks, else Windows-1252. */
export function decodeText(buffer: Buffer): string {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return buffer.toString('utf8', 3);
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le', 2);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

const decodeEntities = (text: string): string =>
  text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/gi, '&');

function sheetOf(name: string, table: readonly (readonly string[])[]): XlsxSheet {
  const rows = new Map<number, Map<number, XlsxCell>>();
  table.forEach((values, index) => {
    const cells = new Map<number, XlsxCell>();
    values.forEach((value, column) => {
      const text = value.replace(/\s+/g, ' ').trim();
      if (text !== '') cells.set(column, { text, numeric: false });
    });
    if (cells.size > 0) rows.set(index + 1, cells);
  });
  return { name, rows };
}

/** RFC 4180 CSV with the delimiter that best splits the first lines (comma, semicolon or tab). */
export function readDelimited(text: string, name = 'CSV'): XlsxSheet[] {
  const sample = text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(0, 15);
  const count = (line: string, delimiter: string) => line.split(delimiter).length - 1;
  const delimiter = ['\t', ';', ','].map((candidate) => ({ candidate, score: sample.reduce((sum, line) => sum + Math.min(count(line, candidate), 12), 0) }))
    .sort((a, b) => b.score - a.score)[0]!.candidate;

  const table: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell);
      table.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    table.push(row);
  }
  return [sheetOf(name, table)];
}

/** Every <table> of an HTML page, one sheet each. */
export function readHtmlTables(text: string): XlsxSheet[] {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1]?.trim() ?? '');
  return (text.match(/<table[\s>][\s\S]*?<\/table>/gi) ?? []).map((table, index) =>
    sheetOf(index === 0 && title ? title : `Tabel ${index + 1}`, (table.match(/<tr[\s>][\s\S]*?<\/tr>/gi) ?? []).map((row) =>
      (row.match(/<t[dh][\s>][\s\S]*?<\/t[dh]>/gi) ?? []).map((cell) => decodeEntities(cell.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''))),
    )),
  );
}

/** Excel 2003 "XML Spreadsheet": <Worksheet ss:Name> → <Row> → <Cell ss:Index> → <Data>. */
export function readSpreadsheetXml(text: string): XlsxSheet[] {
  return (text.match(/<(?:ss:)?Worksheet[\s>][\s\S]*?<\/(?:ss:)?Worksheet>/gi) ?? []).map((worksheet, index) => {
    const name = decodeEntities(/(?:ss:)?Name="([^"]*)"/i.exec(worksheet)?.[1] ?? `Sheet${index + 1}`);
    const rows = new Map<number, Map<number, XlsxCell>>();
    let rowNumber = 0;
    // A row (or cell) is either self-closing or has content; never let an empty cell's
    // "/>" end the row it sits in.
    for (const row of worksheet.match(/<(?:ss:)?Row\b[^>]*\/>|<(?:ss:)?Row\b[^>]*>[\s\S]*?<\/(?:ss:)?Row>/gi) ?? []) {
      const explicitRow = /(?:ss:)?Index="(\d+)"/i.exec(row.slice(0, row.indexOf('>') + 1))?.[1];
      rowNumber = explicitRow ? Number(explicitRow) : rowNumber + 1;
      const cells = new Map<number, XlsxCell>();
      let column = 0;
      for (const cell of row.match(/<(?:ss:)?Cell\b[^>]*\/>|<(?:ss:)?Cell\b[^>]*>[\s\S]*?<\/(?:ss:)?Cell>/gi) ?? []) {
        const explicit = /(?:ss:)?Index="(\d+)"/i.exec(cell.slice(0, cell.indexOf('>') + 1))?.[1];
        column = explicit ? Number(explicit) - 1 : column;
        const data = /<(?:ss:)?Data[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/i.exec(cell);
        const value = decodeEntities((data?.[1] ?? '').replace(/<[^>]+>/g, '')).trim();
        if (value !== '') cells.set(column, { text: value, numeric: /ss:Type="Number"/i.test(data?.[0] ?? '') });
        column += 1;
      }
      if (cells.size > 0) rows.set(rowNumber, cells);
    }
    return { name, rows };
  });
}
