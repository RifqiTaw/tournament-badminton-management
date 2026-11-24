import { describe, expect, it } from 'vitest';

import { OrderOfPlayError, parseOrderOfPlay, parseSide, roundOf, splitEvent } from '../src/application/schedule-import/order-of-play.js';
import { matchTeam, sideKey } from '../src/application/schedule-import/team-matching.js';
import { readXlsx } from '../src/application/schedule-import/xlsx-reader.js';
import { buildXlsx, ORDER_OF_PLAY_HEADER } from './support/xlsx-fixture.js';

const WITA = 'Asia/Makassar';

/** Rows as Tournament Planner exports them (Denpasar, knockout events). */
const denpasar = buildXlsx([{
  name: 'Saturday 28 Feb 2026',
  rows: [
    ['KEJUARAAN BULUTANGKIS WALIKOTA DENPASAR XVI 2026'],
    ['Saturday 28 Feb 2026'],
    ['Badminton Tournament Planner - www.tournamentsoftware.com'],
    ORDER_OF_PLAY_HEADER,
    ['Sat 28/02/2026 09:00', 'TAPA', '9', 'QF', 'I Made Restu Putra Widhi Adnyana (ANUGERAH, DENPASAR)[1]', 'Kenneth Komang Kesawa (ANUGERAH, DENPASAR)'],
    ['Sat 28/02/2026 15:00', 'GAPI', '1', 'SF', 'Ni Kadek Santhi Pradnyandari+Ni Putu Airin Nirwasita Maheswari (ANUGERAH, DENPASAR)[1]', 'Josephine Valerie Annabelle+Ni Putu Riza Nandita Hermaningtyas (PORWAJA DENPASAR/CHAMPION BALI JAYA)'],
    ['Sat 28/02/2026 16:30', 'TPA', '31', 'F', '', ''],
  ],
}]);

/** Group rows as the BROSIST order of play lists them: time only, the day in the title. */
const brosist = buildXlsx([{
  name: 'Matches',
  rows: [
    ['BROSIST 1 ST ANNIVERSARY'],
    ['Matches of Friday 13/11/2026'],
    ORDER_OF_PLAY_HEADER,
    ['06:00', 'KELAS B - Group 01', '#1', 'RR1', 'Kevin Andrian+Yosia Aditya (PB NGEFOT)', '(INDEPENDENT) I Kadek Widiatmika+Putu Putra Pratama'],
    ['06:15', 'KELAS B - Group 07', '#2', 'RR1', 'Kadek Anindya Ezra+Komang Wirama (PB HAPPY)', '(ShuttleX) Eko Julida Danang Siswanto+I Made Suta Pranata'],
    ['06:15', 'KELAS B - Group 07', '#1', 'RR1', 'Mardian Rizky Effendi+Niko Endrawan (REBORN BC)', '(Pura Demak) Erwan Susanto+Rudi Kurniawan'],
    ORDER_OF_PLAY_HEADER,
    ['06:30', 'KELAS B - Group 07', '#1', 'RR1', 'Mardian Rizky Effendi+Niko Endrawan (REBORN BC)', '(Pura Demak) Erwan Susanto+Rudi Kurniawan'],
    ['06:30', 'KELAS B - Group 03', '#2', 'RR1', 'Agus Putra+I Gd Tanjung Alit Darma Putra (PB Gabores)', 'Bye'],
  ],
}]);

describe('order of play parsing', () => {
  it('reads a Tournament Planner export: day, time in the tournament zone, seeds, clubs and pairs', () => {
    const result = parseOrderOfPlay(readXlsx(denpasar), WITA);
    expect(result.rows).toHaveLength(3);
    const [single, pair, final] = result.rows;
    expect(single).toMatchObject({
      event: 'TAPA', baseEvent: 'TAPA', group: null, nr: 9, roundLabel: 'Perempat final', externalRef: 'TAPA#9',
      // 09:00 WITA (UTC+8).
      scheduledAt: '2026-02-28T01:00:00.000Z', order: 1, line: 5,
      home: { names: ['I Made Restu Putra Widhi Adnyana'], clubs: ['ANUGERAH, DENPASAR'], seed: 1 },
    });
    expect(pair!.away).toMatchObject({ names: ['Josephine Valerie Annabelle', 'Ni Putu Riza Nandita Hermaningtyas'], clubs: ['PORWAJA DENPASAR', 'CHAMPION BALI JAYA'], seed: null });
    // A later round whose players are not known yet.
    expect(final).toMatchObject({ roundLabel: 'Final', home: null, away: null });
  });

  it('reads group matches, the day from the title, printed-style clubs, and skips byes, repeats and page headers', () => {
    const result = parseOrderOfPlay(readXlsx(brosist), WITA);
    expect(result.rows.map((row) => row.externalRef)).toEqual(['KELAS B - Group 01#1', 'KELAS B - Group 07#2', 'KELAS B - Group 07#1']);
    expect(result.rows[0]).toMatchObject({
      baseEvent: 'KELAS B', group: 'Grup 01', roundLabel: 'Grup 01 · Putaran 1', roundNumber: 1,
      scheduledAt: '2026-11-12T22:00:00.000Z',
      away: { names: ['I Kadek Widiatmika', 'Putu Putra Pratama'], clubs: ['INDEPENDENT'] },
    });
    // The order of rows is the order of play, not the match number.
    expect(result.rows.map((row) => row.order)).toEqual([1, 2, 3]);
    expect(result.warnings).toEqual(['KELAS B - Group 07 #1 muncul lebih dari sekali; yang pertama dipakai.']);
  });

  it('reads Excel date-time numbers', () => {
    // 46078.375 = 25 Feb 2026 09:00 (days since 30 Dec 1899).
    const file = buildXlsx([{ name: 'Sheet1', rows: [ORDER_OF_PLAY_HEADER, [46078.375, 'TPA', 3, 'R32', 'A (X)', 'B (Y)']] }]);
    expect(parseOrderOfPlay(readXlsx(file), WITA).rows[0]).toMatchObject({ scheduledAt: '2026-02-25T01:00:00.000Z', roundLabel: '32 besar' });
  });

  it('names known rounds and keeps unknown ones as written', () => {
    expect(roundOf('R16', null).label).toBe('16 besar');
    // Knockout rounds get fixed numbers above 100 (final 107), group rounds keep their own.
    expect([roundOf('R32', null).number, roundOf('QF', null).number, roundOf('F', null).number, roundOf('3/4', null).number]).toEqual([103, 105, 107, 107]);
    expect(roundOf('RR2', 'Grup 01')).toEqual({ label: 'Grup 01 · Putaran 2', number: 2 });
    expect(roundOf('QF', null).number).toBeLessThan(roundOf('SF', null).number);
    expect(roundOf('Babak Khusus', null)).toEqual({ label: 'Babak Khusus', number: 1 });
    expect(splitEvent('KELAS B - Group 01')).toEqual({ baseEvent: 'KELAS B', group: 'Grup 01' });
    expect(splitEvent('GVETERAN')).toEqual({ baseEvent: 'GVETERAN', group: null });
    expect(parseSide('Name [WC]')).toMatchObject({ names: ['Name'], seed: null });
  });

  it('explains a file without the expected columns', () => {
    const file = buildXlsx([{ name: 'Sheet1', rows: [['Jam', 'Lawan'], ['09:00', 'A vs B']] }]);
    expect(() => parseOrderOfPlay(readXlsx(file), WITA)).toThrow(OrderOfPlayError);
    expect(() => readXlsx(Buffer.from('not a workbook'))).toThrow('rusak atau terpotong');
  });
});

describe('team matching', () => {
  const candidates = [
    { id: 'reborn', displayName: 'Mardian Rizky Effendi / Niko Endrawan', players: ['Mardian Rizky Effendi', 'Niko Endrawan'] },
    { id: 'demak', displayName: 'Erwan Susanto / Kadek Aditya Saputra', players: ['Erwan Susanto', 'Kadek Aditya Saputra'] },
    { id: 'happy', displayName: 'Kadek Anindya Ezra / Komang Wirama', players: ['Kadek Anindya Ezra', 'Komang Wirama'] },
  ];

  it('takes the same players in any order, and nothing less', () => {
    expect(matchTeam(['Niko Endrawan', 'Mardian Rizky Effendi'], candidates)).toEqual({ teamId: 'reborn', suggestions: [] });
    expect(sideKey(['Niko  Endrawan', 'Mardián Rizky Effendi'])).toBe('mardian rizky effendi|niko endrawan');
  });

  it('only suggests a team whose partner changed or whose names are spelled a little differently', () => {
    expect(matchTeam(['Erwan Susanto', 'Rudi Kurniawan'], candidates)).toEqual({
      teamId: null,
      suggestions: [{ teamId: 'demak', displayName: 'Erwan Susanto / Kadek Aditya Saputra', reason: 'PARTNER_CHANGED' }],
    });
    expect(matchTeam(['Kadek Anindya Ezra', 'Komang Wiramaa'], candidates).suggestions).toEqual([
      { teamId: 'happy', displayName: 'Kadek Anindya Ezra / Komang Wirama', reason: 'SIMILAR' },
    ]);
    expect(matchTeam(['Someone Else', 'Another Person'], candidates)).toEqual({ teamId: null, suggestions: [] });
  });
});
