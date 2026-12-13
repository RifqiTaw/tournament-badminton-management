import { describe, expect, it } from 'vitest';

import { OrderOfPlayError, parseOrderOfPlay, parseSide, placeholderOf, roundOf, slotsFit, splitEvent, splitPairingRef, WITHOUT_NR_NOTICE } from '../src/application/schedule-import/order-of-play.js';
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

  it('keeps the day and the turn of a match given no time, and never invents a time', () => {
    const file = buildXlsx([{ name: 'Saturday 12 Dec 2026', rows: [
      ORDER_OF_PLAY_HEADER,
      ['Sat 12/12/2026 12:30', 'GVP', '30', 'SF', 'A (X)', 'B (Y)'],
      ['Sat 12/12/2026  #1', 'TAPI', '15', 'Final', 'C (X)', 'D (Y)'],
      ['Sat 12/12/2026 #12', 'GDA', '15', 'Final', 'E (X)', 'F (Y)'],
      ['Sat 12/12/2026', 'TRI', '15', 'Final', 'G (X)', 'H (Y)'],
      ['', 'TPA', '31', 'Final', 'I (X)', 'J (Y)'],
    ] }]);
    const result = parseOrderOfPlay(readXlsx(file), WITA);
    expect(result.rows.map(({ scheduledAt, scheduledDay, turn }) => ({ scheduledAt, scheduledDay, turn }))).toEqual([
      { scheduledAt: '2026-12-12T04:30:00.000Z', scheduledDay: null, turn: null },
      { scheduledAt: null, scheduledDay: '2026-12-12', turn: 1 },
      { scheduledAt: null, scheduledDay: '2026-12-12', turn: 12 },
      { scheduledAt: null, scheduledDay: '2026-12-12', turn: null },
      // Nothing in the cell: the sheet's day alone is not a schedule.
      { scheduledAt: null, scheduledDay: null, turn: null },
    ]);
    expect(result.warnings).toContain('TAPI #15: tanpa jam, diimpor di hari 2026-12-12 giliran #1.');
    expect(result.warnings).toContain('TRI #15: tanpa jam, diimpor di hari 2026-12-12.');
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

    it('reads an undecided knockout slot ("A or B") as no team yet, and names the match by the pairs that may play it', () => {
      const result = parseOrderOfPlay(readXlsx(wbh([
        ['Sat 05/12/2026 13:00', 'GRADE C', 'R16', 'BRANDON+FEBRI PRASETYA (MARKITON BC) or CAPLAN+VALERIA CINDY NOVIANTI (Independent)', 'Charlie Stevan+Selvi (PB HURA HORE) atau Rina Ryanti Citra Dewi+Syamsul Amri Hakim'],
        ['Sat 05/12/2026 13:00', 'GRADE C', 'R16', g1a[3]!, 'CAPLAN+NOAH or JOSEPH WIRANTO+MADE BAYUSKARA'],
      ])), WITA);
      const [both, one] = result.rows;
      expect(both).toMatchObject({ home: null, away: null, homeCandidates: [['BRANDON', 'FEBRI PRASETYA'], ['CAPLAN', 'VALERIA CINDY NOVIANTI']], refKind: 'PAIRING' });
      expect(both!.externalRef).toBe('GRADE C#R16:(brandon|febri prasetya/caplan|valeria cindy novianti)~(charlie stevan|selvi/rina ryanti citra dewi|syamsul amri hakim)');
      expect(one).toMatchObject({ home: { names: ['DARMANA', 'GUSTI SUPARDANA'] }, away: null, awayCandidates: [['CAPLAN', 'NOAH'], ['JOSEPH WIRANTO', 'MADE BAYUSKARA']] });
      // No three-player "team" is ever made of the slot.
      expect(result.rows.every((row) => [row.home, row.away].every((side) => side === null || side.names.length <= 2))).toBe(true);
    });

    it('reads "Group 1 #1" and "Winner #17 - …" as slots filled later, with Nr or without', () => {
      expect(placeholderOf('Group 1 #1')).toBe('group 1 #1');
      expect(placeholderOf('Grup A #2')).toBe('group a #2');
      expect(placeholderOf('Winner #17 - Sat 05/12/2026 16:40')).toBe('winner #17');
      expect(placeholderOf('KADEK DWI+GROUP ONE (PB X)')).toBeNull();
      const withNr = buildXlsx([{ name: 'Saturday 05 Dec 2026', rows: [ORDER_OF_PLAY_HEADER,
        ['Sat 05/12/2026 15:00', 'GRADE E', '17', 'R16', 'Group 1 #1', 'Group 8 #2'],
        ['Sat 05/12/2026 16:40', 'GRADE D', '25', 'QF', 'Winner #17 - Sat 05/12/2026 16:40', 'Winner #18 - Sat 05/12/2026 16:40'],
      ] }]);
      const rows = parseOrderOfPlay(readXlsx(withNr), WITA).rows;
      expect(rows.map((row) => [row.externalRef, row.home, row.away])).toEqual([['GRADE E#17', null, null], ['GRADE D#25', null, null]]);
      // Without Nr each such slot still has its own name, and a later pair fits it.
      const withoutNr = parseOrderOfPlay(readXlsx(wbh([
        ['Sat 05/12/2026 16:40', 'GRADE D', 'QF', 'Winner #17 - Sat 05/12/2026 16:40', 'Winner #18 - Sat 05/12/2026 16:40'],
        ['Sat 05/12/2026 16:40', 'GRADE D', 'QF', 'Winner #19 - Sat 05/12/2026 16:40', 'Winner #20 - Sat 05/12/2026 16:40'],
      ])), WITA).rows;
      expect(withoutNr.map((row) => row.externalRef)).toEqual(['GRADE D#QF:[winner #17]~[winner #18]', 'GRADE D#QF:[winner #19]~[winner #20]']);
      expect(slotsFit(splitPairingRef(withoutNr[0]!.externalRef)!.slots, ['a|b', 'c|d'])).toBe(true);
    });

    it('fits a later pair into the undecided slot it came from, in either order, and nothing else', () => {
      const before = splitPairingRef('GRADE C#R16:(a|b/c|d)~(e|f/g|h)')!;
      expect(slotsFit(before.slots, ['a|b', 'g|h'])).toBe(true);
      expect(slotsFit(before.slots, ['g|h', 'c|d'])).toBe(true);
      expect(slotsFit(before.slots, ['a|b', 'c|d'])).toBe(false);
      expect(slotsFit(before.slots, ['a|b', 'x|y'])).toBe(false);
      // One side known, the other still open, then both known.
      expect(slotsFit(splitPairingRef('GRADE C#QF:(a|b/c|d)~e|f')!.slots, ['c|d', 'e|f'])).toBe(true);
      expect(splitPairingRef('KELAS B - Group 01#3')).toBeNull();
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
