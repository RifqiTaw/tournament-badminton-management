import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { OrderOfPlayError, parseOrderOfPlay } from '../src/application/schedule-import/order-of-play.js';
import { readSpreadsheet } from '../src/application/schedule-import/spreadsheet.js';
import { SpreadsheetReadError } from '../src/application/schedule-import/xlsx-reader.js';
import { buildXlsx, ORDER_OF_PLAY_HEADER } from './support/xlsx-fixture.js';

const WITA = 'Asia/Makassar';
const here = path.dirname(fileURLToPath(import.meta.url));
const parse = (buffer: Buffer, name: string) => parseOrderOfPlay(readSpreadsheet(buffer, name), WITA);

/** What every format below must read the same way. */
const EXPECTED = [
  { externalRef: 'TAPA#9', scheduledAt: '2026-02-28T01:00:00.000Z', roundLabel: 'Perempat final', home: { names: ['I Made Restu Putra Widhi Adnyana'], seed: 1 } },
  { externalRef: 'KELAS B - Group 07#2', scheduledAt: '2026-02-28T01:25:00.000Z', roundLabel: 'Grup 07 · Putaran 1', away: { names: ['Eko Julida Danang Siswanto', 'I Made Suta Pranata'] } },
  { externalRef: 'GAPI#1', scheduledAt: '2026-02-28T04:40:00.000Z', roundLabel: 'Semifinal', away: { clubs: ['PORWAJA DENPASAR', 'CHAMPION BALI JAYA'] } },
];

const ROWS = [
  ['Sat 28/02/2026 09:00', 'TAPA', '9', 'QF', 'I Made Restu Putra Widhi Adnyana (ANUGERAH, DENPASAR)[1]', 'Kenneth Komang Kesawa (ANUGERAH, DENPASAR)'],
  ['Sat 28/02/2026 09:25', 'KELAS B - Group 07', '#2', 'RR1', 'Kadek Anindya Ezra+Komang Wirama (PB HAPPY)', 'Eko Julida Danang Siswanto+I Made Suta Pranata (ShuttleX)'],
  ['Sat 28/02/2026 12:40', 'GAPI', '1', 'SF', 'Ni Kadek Santhi Pradnyandari+Ni Putu Airin Nirwasita Maheswari (ANUGERAH, DENPASAR)[1]', 'Josephine Valerie Annabelle+Ni Putu Riza Nandita Hermaningtyas (PORWAJA DENPASAR/CHAMPION BALI JAYA)'],
];
const csvCell = (value: string) => (/[",;\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

describe('order of play formats', () => {
  it('reads a legacy .xls saved by Excel', () => {
    const result = parse(fs.readFileSync(path.join(here, 'fixtures/order-of-play.xls')), 'oop.xls');
    expect(result.rows).toMatchObject(EXPECTED);
    expect(result.warnings).toEqual([]);
  });

  it('reads CSV with commas or semicolons, and tab-separated text', () => {
    for (const delimiter of [',', ';', '\t']) {
      const text = [ORDER_OF_PLAY_HEADER, ...ROWS].map((row) => row.map(csvCell).join(delimiter)).join('\r\n');
      expect(parse(Buffer.from(text, 'utf8'), 'oop.csv').rows).toMatchObject(EXPECTED);
    }
  });

  it('reads UTF-16 text and Windows-1252 text with accents', () => {
    const text = [ORDER_OF_PLAY_HEADER, ...ROWS].map((row) => row.join('\t')).join('\n');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    expect(parse(utf16, 'oop.txt').rows).toMatchObject(EXPECTED);
    const latin = Buffer.from(`${ORDER_OF_PLAY_HEADER.join(';')}\n09:00;TPA;1;R32;Jos\xe9 (A);B (B)`, 'latin1');
    expect(parse(latin, 'oop.csv').rows[0]!.home!.names).toEqual(['José']);
  });

  it('reads an HTML table saved under an .xls name, and Excel 2003 XML', () => {
    const html = `<html><body><table>${[ORDER_OF_PLAY_HEADER, ...ROWS].map((row) => `<tr>${row.map((cell) => `<td>${cell.replace(/&/g, '&amp;')}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
    expect(parse(Buffer.from(html), 'oop.xls').rows).toMatchObject(EXPECTED);
    const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Matches"><Table>${[ORDER_OF_PLAY_HEADER, ...ROWS]
      .map((row) => `<Row>${row.map((cell) => `<Cell><Data ss:Type="String">${cell}</Data></Cell>`).join('')}<Cell/></Row>`).join('')}</Table></Worksheet></Workbook>`;
    expect(parse(Buffer.from(xml), 'oop.xml').rows).toMatchObject(EXPECTED);
  });
});

describe('explaining a file that cannot be used', () => {
  const failure = (buffer: Buffer, name: string) => {
    try {
      parse(buffer, name);
    } catch (error) {
      if (error instanceof SpreadsheetReadError || error instanceof OrderOfPlayError) return error.message;
      throw error;
    }
    throw new Error('expected the file to be refused');
  };

  it('names what was uploaded when it is not a table', () => {
    expect(failure(Buffer.from('%PDF-1.7 ...'), 'oop.pdf')).toContain('Ini file PDF');
    expect(failure(Buffer.alloc(0), 'oop.xlsx')).toContain('File kosong');
    expect(failure(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'oop.xlsx')).toContain('rusak atau terpotong');
  });

  it('says which columns the closest header row lacks', () => {
    const file = buildXlsx([{ name: 'Sheet1', rows: [['Judul'], ['Time', 'Event', 'Nr', 'Round', 'Team 1'], ['09:00', 'TPA', '1', 'R32', 'A (X)']] }]);
    expect(failure(file, 'oop.xlsx')).toBe(
      'Baris judul kolom belum lengkap. Baris yang paling mirip ada di Sheet1 baris 2, berisi Time (Waktu/Jam), Event (Kategori), Nr (No/Partai), Round (Babak) dan Team 1 (Tim 1); yang kurang: Team 2 (Tim 2). Tambahkan kolom itu atau perbaiki namanya, lalu unggah lagi.',
    );
  });

  it('shows the start of a file without any header, and why match rows were skipped', () => {
    expect(failure(Buffer.from('Jadwal hari ini\nLapangan 1,A vs B'), 'oop.csv')).toContain('Isi awal file: baris 1: "Jadwal hari ini"');
    const noMatches = Buffer.from(`${ORDER_OF_PLAY_HEADER.join(',')}\n09:00,TPA,satu,R32,A (X),B (Y)\n09:00,,2,R32,C (X),D (Y)`);
    expect(failure(noMatches, 'oop.csv')).toBe(
      'Judul kolom ditemukan (oop baris 1), tetapi tidak ada baris pertandingan di bawahnya. Setiap pertandingan perlu kolom Event terisi dan Nr berupa nomor partai; baris yang dilewati: baris 2 (kolom Nr "satu" bukan nomor partai), baris 3 (kolom Event kosong).',
    );
  });

  it('explains a time it cannot read without refusing the match', () => {
    const file = Buffer.from(`${ORDER_OF_PLAY_HEADER.join(',')}\nnanti,TPA,1,R32,A (X),B (Y)`);
    const result = parse(file, 'oop.csv');
    expect(result.rows[0]!.scheduledAt).toBeNull();
    expect(result.warnings[0]).toContain('jam "nanti" tidak terbaca');
  });
});
