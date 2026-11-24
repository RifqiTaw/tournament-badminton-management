import { SpreadsheetReadError, type XlsxCell, type XlsxSheet } from './xlsx-reader.js';

/**
 * Reads cell values of a legacy .xls workbook (Excel 97–2003, BIFF8), without a
 * dependency.
 *
 * An .xls file is an OLE2 compound file holding a "Workbook" stream of BIFF records.
 * This follows the compound file's sector chains to that stream, then reads the sheet
 * list, the shared strings and the cell records (text, numbers, formula results).
 * Formatting is ignored; dates arrive as Excel serial numbers, as in .xlsx.
 */

const FREE = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;

interface CompoundEntry {
  readonly name: string;
  readonly type: number;
  readonly start: number;
  readonly size: number;
}

function readCompoundFile(buffer: Buffer): Map<string, Buffer> {
  if (buffer.length < 512) throw new SpreadsheetReadError('File .xls terpotong atau rusak.');
  const sectorSize = 1 << buffer.readUInt16LE(0x1e);
  const miniSectorSize = 1 << buffer.readUInt16LE(0x20);
  const directoryStart = buffer.readUInt32LE(0x30);
  const miniCutoff = buffer.readUInt32LE(0x38);
  const miniFatStart = buffer.readUInt32LE(0x3c);
  let difatSector = buffer.readUInt32LE(0x44);
  const sectorOffset = (sector: number) => 512 + sector * sectorSize;

  // The FAT's own sectors: 109 listed in the header, the rest in DIFAT sectors.
  const fatSectors: number[] = [];
  for (let index = 0; index < 109; index += 1) {
    const sector = buffer.readUInt32LE(0x4c + index * 4);
    if (sector !== FREE) fatSectors.push(sector);
  }
  for (let guard = 0; difatSector !== END_OF_CHAIN && difatSector !== FREE && guard < 10_000; guard += 1) {
    const offset = sectorOffset(difatSector);
    for (let index = 0; index < sectorSize / 4 - 1; index += 1) {
      const sector = buffer.readUInt32LE(offset + index * 4);
      if (sector !== FREE) fatSectors.push(sector);
    }
    difatSector = buffer.readUInt32LE(offset + sectorSize - 4);
  }
  const fat: number[] = [];
  for (const sector of fatSectors) {
    const offset = sectorOffset(sector);
    for (let index = 0; index < sectorSize / 4; index += 1) fat.push(buffer.readUInt32LE(offset + index * 4));
  }
  const chain = (start: number, table: readonly number[]) => {
    const sectors: number[] = [];
    for (let sector = start; sector !== END_OF_CHAIN && sector < table.length && sectors.length <= table.length; sector = table[sector]!) {
      sectors.push(sector);
    }
    return sectors;
  };
  const readChain = (start: number) => Buffer.concat(chain(start, fat).map((sector) => buffer.subarray(sectorOffset(sector), sectorOffset(sector) + sectorSize)));

  const directory = readChain(directoryStart);
  const entries: CompoundEntry[] = [];
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const nameLength = directory.readUInt16LE(offset + 0x40);
    entries.push({
      name: directory.toString('utf16le', offset, offset + Math.max(0, nameLength - 2)),
      type: directory[offset + 0x42]!,
      start: directory.readUInt32LE(offset + 0x74),
      size: directory.readUInt32LE(offset + 0x78),
    });
  }
  const root = entries.find((entry) => entry.type === 5);
  const miniStream = root === undefined ? Buffer.alloc(0) : readChain(root.start);
  const miniFat: number[] = [];
  if (miniFatStart !== END_OF_CHAIN) {
    const table = readChain(miniFatStart);
    for (let offset = 0; offset + 4 <= table.length; offset += 4) miniFat.push(table.readUInt32LE(offset));
  }

  const streams = new Map<string, Buffer>();
  for (const entry of entries) {
    if (entry.type !== 2) continue;
    const data = entry.size < miniCutoff
      ? Buffer.concat(chain(entry.start, miniFat).map((sector) => miniStream.subarray(sector * miniSectorSize, (sector + 1) * miniSectorSize)))
      : readChain(entry.start);
    streams.set(entry.name, data.subarray(0, entry.size));
  }
  return streams;
}

/** Reads across a record and its CONTINUE records, as strings in BIFF8 may be split. */
class RecordReader {
  private segment = 0;
  private position = 0;

  constructor(private readonly segments: readonly Buffer[]) {}

  private current(): Buffer {
    while (this.segment < this.segments.length && this.position >= this.segments[this.segment]!.length) {
      this.segment += 1;
      this.position = 0;
    }
    if (this.segment >= this.segments.length) throw new SpreadsheetReadError('Tabel teks di file .xls rusak.');
    return this.segments[this.segment]!;
  }

  byte(): number {
    const data = this.current();
    return data[this.position++]!;
  }

  uint16(): number {
    return this.byte() | (this.byte() << 8);
  }

  uint32(): number {
    return (this.uint16() | (this.uint16() << 16)) >>> 0;
  }

  skip(count: number): void {
    for (let index = 0; index < count; index += 1) this.byte();
  }

  /** Characters may continue in the next record, which then restates their width. */
  chars(count: number, wide: boolean): string {
    let text = '';
    let isWide = wide;
    for (let index = 0; index < count; index += 1) {
      if (this.position >= this.segments[this.segment]!.length && this.segment + 1 < this.segments.length) {
        this.segment += 1;
        this.position = 0;
        isWide = (this.byte() & 0x01) === 1;
      }
      text += String.fromCharCode(isWide ? this.uint16() : this.byte());
    }
    return text;
  }

  /** XLUnicodeRichExtendedString, as the shared string table stores them. */
  richString(): string {
    const count = this.uint16();
    const flags = this.byte();
    const runs = flags & 0x08 ? this.uint16() : 0;
    const extended = flags & 0x04 ? this.uint32() : 0;
    const text = this.chars(count, (flags & 0x01) === 1);
    this.skip(runs * 4 + extended);
    return text;
  }
}

/** A string as a LABEL or STRING record stores it: length, flags, characters. */
function unicodeString(data: Buffer, offset: number, lengthBytes: 1 | 2): string {
  const count = lengthBytes === 2 ? data.readUInt16LE(offset) : data[offset]!;
  const flags = data[offset + lengthBytes]!;
  const start = offset + lengthBytes + 1;
  return flags & 0x01 ? data.toString('utf16le', start, start + count * 2) : data.toString('latin1', start, start + count);
}

/** An RK number: a compressed integer or the high bits of a double, maybe divided by 100. */
function rkNumber(rk: number): number {
  let value: number;
  if (rk & 0x02) {
    value = rk >> 2;
  } else {
    const bytes = Buffer.alloc(8);
    bytes.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    value = bytes.readDoubleLE(0);
  }
  return rk & 0x01 ? value / 100 : value;
}

const numberText = (value: number) => (Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(15))));

export function readXls(buffer: Buffer): XlsxSheet[] {
  let streams: Map<string, Buffer>;
  try {
    streams = readCompoundFile(buffer);
  } catch (error) {
    if (error instanceof SpreadsheetReadError) throw error;
    throw new SpreadsheetReadError('File .xls rusak atau tidak bisa dibaca.');
  }
  if (streams.has('EncryptedPackage') || streams.has('EncryptionInfo')) {
    throw new SpreadsheetReadError('File terkunci password. Buka di Excel, hapus passwordnya (File → Info → Protect Workbook), simpan, lalu unggah lagi.');
  }
  const workbook = streams.get('Workbook') ?? streams.get('Book');
  if (workbook === undefined) throw new SpreadsheetReadError('File .xls ini bukan workbook Excel (bagian "Workbook" tidak ditemukan).');

  // Records, with each CONTINUE folded into the record before it.
  const records: { type: number; offset: number; parts: Buffer[] }[] = [];
  for (let offset = 0; offset + 4 <= workbook.length;) {
    const type = workbook.readUInt16LE(offset);
    const length = workbook.readUInt16LE(offset + 2);
    const data = workbook.subarray(offset + 4, offset + 4 + length);
    if (type === 0x003c && records.length > 0) records.at(-1)!.parts.push(data);
    else records.push({ type, offset, parts: [data] });
    offset += 4 + length;
  }

  const sheetsAt: { name: string; offset: number; visible: boolean; worksheet: boolean }[] = [];
  let shared: string[] = [];
  for (const record of records) {
    const data = record.parts[0]!;
    if (record.type === 0x0085) {
      sheetsAt.push({ offset: data.readUInt32LE(0), visible: (data[4]! & 0x03) === 0, worksheet: data[5] === 0, name: unicodeString(data, 6, 1) });
    } else if (record.type === 0x00fc) {
      const reader = new RecordReader(record.parts);
      reader.skip(4);
      const unique = reader.uint32();
      shared = [];
      for (let index = 0; index < unique; index += 1) shared.push(reader.richString());
    }
  }
  if (sheetsAt.length === 0) throw new SpreadsheetReadError('File .xls tidak berisi sheet. Mungkin formatnya terlalu lama (sebelum Excel 97); simpan ulang sebagai .xlsx.');

  const byOffset = new Map(records.map((record, index) => [record.offset, index]));
  const sheets: XlsxSheet[] = [];
  for (const sheet of sheetsAt) {
    if (!sheet.worksheet) continue;
    const rows = new Map<number, Map<number, XlsxCell>>();
    const put = (row: number, column: number, cell: XlsxCell) => {
      if (cell.text.trim() === '') return;
      const cells = rows.get(row + 1) ?? new Map<number, XlsxCell>();
      cells.set(column, { text: cell.text.trim(), numeric: cell.numeric });
      rows.set(row + 1, cells);
    };
    let pendingFormula: { row: number; column: number } | null = null;
    for (let index = (byOffset.get(sheet.offset) ?? records.length) + 1; index < records.length; index += 1) {
      const { type, parts } = records[index]!;
      const data = parts[0]!;
      if (type === 0x000a) break;
      if (type === 0x00fd) put(data.readUInt16LE(0), data.readUInt16LE(2), { text: shared[data.readUInt32LE(6)] ?? '', numeric: false });
      else if (type === 0x0204) put(data.readUInt16LE(0), data.readUInt16LE(2), { text: unicodeString(data, 6, 2), numeric: false });
      else if (type === 0x0203) put(data.readUInt16LE(0), data.readUInt16LE(2), { text: numberText(data.readDoubleLE(6)), numeric: true });
      else if (type === 0x027e) put(data.readUInt16LE(0), data.readUInt16LE(2), { text: numberText(rkNumber(data.readUInt32LE(6))), numeric: true });
      else if (type === 0x00bd) {
        const row = data.readUInt16LE(0);
        const first = data.readUInt16LE(2);
        const count = (data.length - 6) / 6;
        for (let cell = 0; cell < count; cell += 1) put(row, first + cell, { text: numberText(rkNumber(data.readUInt32LE(4 + cell * 6 + 2))), numeric: true });
      } else if (type === 0x0006) {
        // A formula's cached result: a number, or a string in the STRING record after it.
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        if (data.readUInt16LE(12) === 0xffff) {
          pendingFormula = data[6] === 0 ? { row, column } : null;
        } else {
          put(row, column, { text: numberText(data.readDoubleLE(6)), numeric: true });
        }
      } else if (type === 0x0207 && pendingFormula !== null) {
        put(pendingFormula.row, pendingFormula.column, { text: unicodeString(data, 0, 2), numeric: false });
        pendingFormula = null;
      }
    }
    sheets.push({ name: sheet.name, rows });
  }
  return sheets;
}
