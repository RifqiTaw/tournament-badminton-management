import { describe, expect, it } from 'vitest';

import { OrderOfPlayError, parseOrderOfPlay, parseSide, roundOf, splitEvent, WITHOUT_NR_NOTICE } from '../src/application/schedule-import/order-of-play.js';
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
    ['Sat 28/02/2026 09:00', 'TAPA', '9', 'QF', 'I Made Ratna Putra Wirya Anggara (ANUGERAH, DENPASAR)[1]', 'Kenzie Komang Kartawa (ANUGERAH, DENPASAR)'],
    ['Sat 28/02/2026 15:00', 'GAPI', '1', 'SF', 'Ni Kadek Sintia Pramudyawati+Ni Putu Ayuni Nirmalasari Mahesti (ANUGERAH, DENPASAR)[1]', 'Jocelyn Valentina Annabella+Ni Putu Rini Nadinasari Hermawanti (PORWAJA DENPASAR/CHAMPION BALI JAYA)'],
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
    ['06:00', 'KELAS B - Group 01', '#1', 'RR1', 'Kelvin Andriana+Yosef Aditama (PB NGEFOT)', '(INDEPENDENT) I Kadek Widyatama+Putu Putra Perdana'],
    ['06:15', 'KELAS B - Group 07', '#2', 'RR1', 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)', '(ShuttleX) Eko Julian Danang Setiawan+I Made Sura Pratama'],
    ['06:15', 'KELAS B - Group 07', '#1', 'RR1', 'Marcello Rizal Efendi+Nino Endarsan (REBORN BC)', '(Pura Demak) Erman Sulanto+Roni Kusuma'],
    ORDER_OF_PLAY_HEADER,
    ['06:30', 'KELAS B - Group 07', '#1', 'RR1', 'Marcello Rizal Efendi+Nino Endarsan (REBORN BC)', '(Pura Demak) Erman Sulanto+Roni Kusuma'],
    ['06:30', 'KELAS B - Group 03', '#2', 'RR1', 'Agus Pratama+I Gd Taman Asri Dharma Putra (PB Gabores)', 'Bye'],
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
      home: { names: ['I Made Ratna Putra Wirya Anggara'], clubs: ['ANUGERAH, DENPASAR'], seed: 1 },
    });
    expect(pair!.away).toMatchObject({ names: ['Jocelyn Valentina Annabella', 'Ni Putu Rini Nadinasari Hermawanti'], clubs: ['PORWAJA DENPASAR', 'CHAMPION BALI JAYA'], seed: null });
    // A later round whose players are not known yet.
    expect(final).toMatchObject({ roundLabel: 'Final', home: null, away: null });
  });

  it('reads group matches, the day from the title, printed-style clubs, and skips byes, repeats and page headers', () => {
    const result = parseOrderOfPlay(readXlsx(brosist), WITA);
    expect(result.rows.map((row) => row.externalRef)).toEqual(['KELAS B - Group 01#1', 'KELAS B - Group 07#2', 'KELAS B - Group 07#1']);
    expect(result.rows[0]).toMatchObject({
      baseEvent: 'KELAS B', group: 'Grup 01', roundLabel: 'Grup 01 · Putaran 1', roundNumber: 1,
      scheduledAt: '2026-11-12T22:00:00.000Z',
      away: { names: ['I Kadek Widyatama', 'Putu Putra Perdana'], clubs: ['INDEPENDENT'] },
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

  describe('a file without an Nr column', () => {
    const header = ['Time', 'Event', 'Round', 'Team 1', 'Team 2'];
    const wbh = (rows: (string | number)[][]) => buildXlsx([{
      name: 'Thursday 03 Dec 2026',
      rows: [['WBH Smash Battle Championship 2026'], ['Thursday 03 Dec 2026'], ['Badminton Tournament Planner - www.tournamentsoftware.com'], header, ...rows],
    }]);
    const g1a = ['Thu 03/12/2026 18:00', 'GRADE C - Group 01', 'RR1', 'DARMANA+GUSTI SUPARDANA (HAPPY BC)', 'HERMAWAN TIRTA PUTRA+SAMBADA (PB BEDAHULU)'];
    const g1b = ['Thu 03/12/2026 18:00', 'GRADE C - Group 01', 'RR1', 'I MADE SURA PRATAMA+TRI YASMIN AMELIA (SHUTTLE X)', 'LUCAS TANTRANATA+NAIM MAHMUD (PB BALI NET NINJAS)'];
    const g2a = ['Thu 03/12/2026 18:15', 'GRADE C - Group 02', 'RR1', 'BARRY ROMANO+TIMOTHY HARTANTO (MT CLUB)', 'I WAYAN BUDIARTA+MADE TRISANTA (PB THE ONE)'];
    const g1c = ['Thu 03/12/2026 19:00', 'GRADE C - Group 01', 'RR2', 'DARMANA+GUSTI SUPARDANA (HAPPY BC)', 'I MADE SURA PRATAMA+TRI YASMIN AMELIA (SHUTTLE X)'];

    it('is read, numbered by place in each event, and said so in the warnings', () => {
      const result = parseOrderOfPlay(readXlsx(wbh([g1a, g1b, g2a, g1c])), WITA);
      expect(result.rows.map((row) => [row.event, row.nr])).toEqual([
        ['GRADE C - Group 01', 1], ['GRADE C - Group 01', 2], ['GRADE C - Group 02', 1], ['GRADE C - Group 01', 3],
      ]);
      expect(result.rows[0]).toMatchObject({
        baseEvent: 'GRADE C', group: 'Grup 01', roundLabel: 'Grup 01 · Putaran 1', scheduledAt: '2026-12-03T10:00:00.000Z',
        externalRef: 'GRADE C - Group 01#RR1:darmana|gusti supardana~hermawan tirta putra|sambada',
      });
      expect(result.warnings).toEqual([WITHOUT_NR_NOTICE]);
    });

    it('knows the same match again when a later file moves it, swaps its sides or reorders the day', () => {
      const first = parseOrderOfPlay(readXlsx(wbh([g1a, g1b, g1c])), WITA).rows;
      const moved = [g1c, [...g1b.slice(0, 3), g1b[4]!, g1b[3]!], ['Thu 03/12/2026 21:00', ...g1a.slice(1)]];
      const second = parseOrderOfPlay(readXlsx(wbh(moved)), WITA).rows;
      expect(new Set(second.map((row) => row.externalRef))).toEqual(new Set(first.map((row) => row.externalRef)));
      expect(second.find((row) => row.externalRef === first[0]!.externalRef)!.scheduledAt).toBe('2026-12-03T13:00:00.000Z');
    });

    it('tells the same pairs apart by round, keeps the first of a repeated line, and places knockout matches whose pairs are not known yet', () => {
      const result = parseOrderOfPlay(readXlsx(wbh([
        g1a,
        ['Thu 03/12/2026 20:00', 'GRADE C - Group 01', 'RR3', g1a[3]!, g1a[4]!],
        g1a,
        ['Sat 05/12/2026 12:00', 'GRADE C', 'QF', '', ''],
        ['Sat 05/12/2026 12:15', 'GRADE C', 'QF', '', ''],
      ])), WITA);
      expect(result.rows.map((row) => row.externalRef)).toEqual([
        'GRADE C - Group 01#RR1:darmana|gusti supardana~hermawan tirta putra|sambada',
        'GRADE C - Group 01#RR3:darmana|gusti supardana~hermawan tirta putra|sambada',
        'GRADE C#QF@1',
        'GRADE C#QF@2',
      ]);
      expect(result.rows.slice(2).map((row) => row.nr)).toEqual([1, 2]);
      expect(result.warnings).toHaveLength(2);
      expect(result.warnings[1]).toContain('muncul lebih dari sekali');
    });

    it('leaves files with an Nr column exactly as before', () => {
      expect(parseOrderOfPlay(readXlsx(brosist), WITA).warnings).not.toContain(WITHOUT_NR_NOTICE);
      expect(parseOrderOfPlay(readXlsx(brosist), WITA).rows[0]!.externalRef).toBe('KELAS B - Group 01#1');
    });

    it('still says which required column is missing, without asking for Nr', () => {
      const file = buildXlsx([{ name: 'Sheet1', rows: [['Time', 'Event', 'Team 1', 'Team 2'], ['18:00', 'X', 'A (C)', 'B (D)']] }]);
      expect(() => parseOrderOfPlay(readXlsx(file), WITA)).toThrow(/yang kurang: Round \(Babak\)\./);
    });
  });

  it('explains a file without the expected columns', () => {
    const file = buildXlsx([{ name: 'Sheet1', rows: [['Jam', 'Lawan'], ['09:00', 'A vs B']] }]);
    expect(() => parseOrderOfPlay(readXlsx(file), WITA)).toThrow(OrderOfPlayError);
    expect(() => readXlsx(Buffer.from('not a workbook'))).toThrow('rusak atau terpotong');
  });
});

describe('team matching', () => {
  const candidates = [
    { id: 'reborn', displayName: 'Marcello Rizal Efendi / Nino Endarsan', players: ['Marcello Rizal Efendi', 'Nino Endarsan'] },
    { id: 'demak', displayName: 'Erman Sulanto / Kadek Adrian Sapitra', players: ['Erman Sulanto', 'Kadek Adrian Sapitra'] },
    { id: 'happy', displayName: 'Kadek Aurelia Erna / Komang Wijaya', players: ['Kadek Aurelia Erna', 'Komang Wijaya'] },
  ];

  it('takes the same players in any order, and nothing less', () => {
    expect(matchTeam(['Nino Endarsan', 'Marcello Rizal Efendi'], candidates)).toEqual({ teamId: 'reborn', suggestions: [] });
    expect(sideKey(['Nino  Endarsan', 'Marcelló Rizal Efendi'])).toBe('marcello rizal efendi|nino endarsan');
  });

  it('only suggests a team whose partner changed or whose names are spelled a little differently', () => {
    expect(matchTeam(['Erman Sulanto', 'Roni Kusuma'], candidates)).toEqual({
      teamId: null,
      suggestions: [{ teamId: 'demak', displayName: 'Erman Sulanto / Kadek Adrian Sapitra', reason: 'PARTNER_CHANGED' }],
    });
    expect(matchTeam(['Kadek Aurelia Erna', 'Komang Wijayaa'], candidates).suggestions).toEqual([
      { teamId: 'happy', displayName: 'Kadek Aurelia Erna / Komang Wijaya', reason: 'SIMILAR' },
    ]);
    expect(matchTeam(['Someone Else', 'Another Person'], candidates)).toEqual({ teamId: null, suggestions: [] });
  });
});
