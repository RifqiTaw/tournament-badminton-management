import { describe, expect, it } from 'vitest';

import { birthDateOf, eventCode, parseDrawing } from '../src/application/participant-import/drawing.js';
import { readXlsx } from '../src/application/schedule-import/xlsx-reader.js';
import { buildXlsx } from './support/xlsx-fixture.js';

const read = (sheets: Parameters<typeof buildXlsx>[0]) => parseDrawing(readXlsx(buildXlsx(sheets)));

describe('PBSI drawing parser', () => {
  it('names the category after the sheet, before " - "', () => {
    expect(eventCode('TPA - Main Draw')).toBe('TPA');
    expect(eventCode('PUDPA - UTAMA')).toBe('PUDPA');
    expect(eventCode('GDP')).toBe('GDP');
    expect(eventCode('Ganda Putra Dewasa')).toBe('GANDA_PUTRA');
  });

  it('reads Tournament Planner dates (mm/dd/yyyy), day-first dates and Excel serials', () => {
    expect(birthDateOf({ text: '06/23/2017', numeric: false })).toBe('2017-06-23');
    expect(birthDateOf({ text: '23/06/2017', numeric: false })).toBe('2017-06-23');
    expect(birthDateOf({ text: '45000', numeric: true })).toBe('2023-03-15');
    expect(birthDateOf({ text: '02/30/2017', numeric: false })).toBeNull();
    expect(birthDateOf(undefined)).toBeNull();
  });

  it('reads singles and doubles sheets: partner rows, seeds, member ids, genders and clubs', () => {
    const drawing = read([
      {
        name: 'TRI - Main Draw',
        // A seed column whose header was left empty.
        rows: [
          ['No.', 'Name', 'Gender', 'DOB', 'Points', 'Member ID', 'Club'],
          [1, 'Ni Made Amira Putri', 'F', '01/13/2011', 321, 60001, 'ANUGERAH, DENPASAR'],
          [2, 'Ni Luh Maisya Wintari Putri', 'F', '03/03/2012', 351, 412000001, 'CHAMPION BALI JAYA', 3],
          [null, null, null, null, null, null, null],
        ],
      },
      {
        name: 'GDP',
        rows: [
          ['No', 'Name', 'Gender', 'Club', 'seed'],
          [1, 'Marcello Risal', 'm', 'Reborn BC', null],
          [null, 'Ninco Endarsan', 'M', '-', null],
          [2, 'Wijanto', 'M', 'Badminkuy', 8],
        ],
      },
    ]);
    expect(drawing.events.map((event) => [event.code, event.discipline, event.entries.length])).toEqual([['TRI', 'SINGLES', 2], ['GDP', 'DOUBLES', 1]]);
    expect(drawing.events[0]!.entries[1]).toEqual({
      row: 3,
      seed: 3,
      players: [{ name: 'Ni Luh Maisya Wintari Putri', memberId: '412000001', gender: 'FEMALE', birthDate: '2012-03-03', club: 'CHAMPION BALI JAYA', row: 3 }],
    });
    expect(drawing.events[1]!.entries[0]!.players.map((player) => [player.name, player.gender, player.club, player.memberId])).toEqual([
      ['Marcello Risal', 'MALE', 'Reborn BC', null],
      ['Ninco Endarsan', 'MALE', null, null],
    ]);
    expect(drawing.skipped).toEqual([{ sheet: 'GDP', row: 4, reason: 'Wijanto: tidak ada pasangan di baris berikutnya' }]);
  });

  it('skips a player listed twice in one event (same member id, or same name and club without one)', () => {
    const drawing = read([{
      name: 'UDPI - Main Draw',
      rows: [
        ['No.', 'Name', 'Gender', 'Member ID', 'Club', 'seed'],
        [1, 'Ni Kadek Dwi Marlina', 'F', 416000001, 'POKER', 1],
        [2, 'Ni Kadek Sri', 'F', 410000001, 'SERAYA', null],
        [3, 'Ni Kadek Sri Pradita', 'F', 410000001, 'LAIN', null],
        [4, 'ni kadek  dwi marlina', 'F', null, 'Poker', 1],
      ],
    }]);
    expect(drawing.events[0]!.entries.map((entry) => entry.row)).toEqual([2, 3]);
    expect(drawing.skipped.map((problem) => problem.row)).toEqual([4, 5]);
    expect(drawing.warnings).toEqual([]);
  });

  it('reports a sheet without a Name column and refuses nothing else', () => {
    const drawing = read([{ name: 'Catatan', rows: [['Judul'], ['isi']] }]);
    expect(drawing.events).toEqual([]);
    expect(drawing.warnings).toEqual(['Sheet "Catatan" dilewati: tidak ada baris judul dengan kolom Name/Nama.']);
  });
});
