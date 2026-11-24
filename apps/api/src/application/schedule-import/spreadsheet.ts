import { decodeText, readDelimited, readHtmlTables, readSpreadsheetXml } from './text-table-reader.js';
import { readXls } from './xls-reader.js';
import { readXlsx, SpreadsheetReadError, type XlsxSheet } from './xlsx-reader.js';

/**
 * Reads an order of play in any of the formats it is commonly saved as — .xlsx, .xls
 * (Excel 97–2003, or the HTML/XML some programs save under that name), .csv/.tsv —
 * by looking at the file's content, not trusting its name. Unreadable files get a
 * message that says what the file is and what to do instead.
 */
export function readSpreadsheet(buffer: Buffer, fileName = ''): XlsxSheet[] {
  if (buffer.length === 0) throw new SpreadsheetReadError('File kosong (0 byte). Ekspor ulang dari Tournament Planner lalu unggah lagi.');
  const starts = (...bytes: number[]) => bytes.every((byte, index) => buffer[index] === byte);

  if (starts(0x50, 0x4b, 0x03, 0x04)) return readXlsx(buffer);
  if (starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return readXls(buffer);
  if (starts(0x25, 0x50, 0x44, 0x46)) {
    throw new SpreadsheetReadError('Ini file PDF, yang isinya tidak bisa dibaca sebagai tabel. Di Tournament Planner, buka daftar Matches lalu ekspor ke Excel (.xlsx/.xls) atau CSV.');
  }
  if (buffer.subarray(0, 512).filter((byte) => byte === 0).length > 32 && !starts(0xff, 0xfe) && !starts(0xfe, 0xff)) {
    throw new SpreadsheetReadError(`Format file "${fileName || 'ini'}" tidak dikenali. Gunakan .xlsx, .xls, atau .csv hasil ekspor Matches dari Tournament Planner.`);
  }

  const text = decodeText(buffer);
  // Excel 2003 XML first: it has a <Table> of its own, which is not an HTML table.
  if (/urn:schemas-microsoft-com:office:spreadsheet/i.test(text) || /<(?:ss:)?Workbook[\s>]/.test(text)) {
    const sheets = readSpreadsheetXml(text);
    if (sheets.length > 0) return sheets;
  }
  if (/<table[\s>]/i.test(text)) {
    const sheets = readHtmlTables(text);
    if (sheets.length > 0) return sheets;
  }
  if (/^\s*</.test(text)) {
    throw new SpreadsheetReadError('File berisi HTML/XML tanpa tabel yang bisa dibaca. Ekspor ulang Matches dari Tournament Planner ke Excel atau CSV.');
  }
  return readDelimited(text, fileName.replace(/\.[^.]+$/, '') || 'CSV');
}
