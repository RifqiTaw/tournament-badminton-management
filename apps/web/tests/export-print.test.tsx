import type { AdminTeam, BracketSlot, BracketView, Court, MatchSummary, StandingsTable } from '@tournament/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BracketPrint, bracketBlocks } from '@/components/print/bracket-print';
import { SchedulePrint } from '@/components/print/schedule-print';
import { StandingsPrint } from '@/components/print/standings-print';
import { adminApi } from '@/lib/api/admin';
import {
  bracketPlacings,
  bracketSheets,
  scheduleByDay,
  scheduleSheets,
  slotsOfDay,
  scoreText,
  standingsSheets,
} from '@/lib/export/competition-export';
import * as xlsx from '@/lib/export/xlsx';
import { buildXlsx, columnName, crc32, uniqueSheetNames } from '@/lib/export/xlsx';

import { SINGLE_MATCH, category, collection, renderAsAdmin, tournament } from './admin-support';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => '/' }));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const team = (id: string, displayName: string): AdminTeam => ({
  id, categoryId: category.id, displayName, status: 'ACTIVE', seed: null, clubName: null, members: [], roster: null,
  withdrawnAt: null, withdrawalReason: null, registrationId: null,
});
const teams = [team('a', 'Alpha'), team('b', 'Bravo'), team('c', 'Charlie'), team('d', 'Delta')];
const names = new Map(teams.map((entry) => [entry.id, entry.displayName]));

function match(overrides: Partial<MatchSummary>): MatchSummary {
  return {
    id: 'm', categoryId: category.id, stageId: 'stage', groupId: null, bracketSlotId: null, roundNumber: 1, roundLabel: 'Babak 1',
    homeTeamId: null, awayTeamId: null, courtId: null, scheduledAt: null, status: 'SCHEDULED', resultType: null, winnerTeamId: null,
    homeSetsWon: 0, awaySetsWon: 0, revision: 1, ...SINGLE_MATCH, ...overrides,
  };
}

const done = (homeTeamId: string, awayTeamId: string, winnerTeamId: string, extra: Partial<MatchSummary> = {}) =>
  match({ homeTeamId, awayTeamId, winnerTeamId, status: 'COMPLETED', resultType: 'NORMAL', ...extra });

function slot(roundNumber: number, slotIndex: number, teamId: string | null, extra: Partial<BracketSlot> = {}): BracketSlot {
  return {
    id: `r${roundNumber}s${slotIndex}`, roundNumber, slotIndex, section: 'MAIN', teamId, sourceType: roundNumber === 1 ? 'QUALIFIER' : 'WINNER_OF',
    sourceRef: null, feedsIntoSlotId: null, isBye: false, seedNumber: null, ...extra,
  };
}

/** A finished 4-team bracket without a third-place match: Alpha beats Charlie in the final. */
const fourTeamBracket: BracketView = {
  categoryId: category.id,
  championTeamId: 'a',
  bracket: {
    id: 'bracket', stageId: 'stage', size: 4, roundCount: 2, seedingStrategy: 'STANDARD_SEEDED', thirdPlaceMatch: false,
    rounds: [
      { roundNumber: 1, name: 'Semifinal', section: 'MAIN', slotCount: 4, hasMatches: true },
      { roundNumber: 2, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true },
      { roundNumber: 3, name: 'Juara', section: 'MAIN', slotCount: 1, hasMatches: false },
    ],
    slots: [
      slot(1, 1, 'a', { seedNumber: 1 }), slot(1, 2, 'b'), slot(1, 3, 'c'), slot(1, 4, 'd', { seedNumber: 2 }),
      slot(2, 1, 'a'), slot(2, 2, 'c'), slot(3, 1, 'a'),
    ],
  },
  matches: [
    done('a', 'b', 'a', { id: 'sf1', bracketSlotId: 'r1s1', roundLabel: 'Semifinal', sets: [{ setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED', winner: 'HOME' }, { setNumber: 2, homeScore: 21, awayScore: 19, status: 'COMPLETED', winner: 'HOME' }] }),
    done('c', 'd', 'c', { id: 'sf2', bracketSlotId: 'r1s3', roundLabel: 'Semifinal', resultType: 'WALKOVER' }),
    done('a', 'c', 'a', { id: 'final', bracketSlotId: 'r2s1', roundNumber: 2, roundLabel: 'Final' }),
  ],
};

// ---------------------------------------------------------------------------
// XLSX writer
// ---------------------------------------------------------------------------

/** Reads a STORED zip back: entry name -> text, checking every CRC on the way. */
function readZip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, string>();
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    expect(view.getUint16(offset + 8, true)).toBe(0); // stored
    const crc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const data = bytes.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);
    expect(crc32(data)).toBe(crc);
    entries.set(name, decoder.decode(data));
    offset += 30 + nameLength + size;
  }
  // Central directory follows the entries and the end record points at it.
  expect(view.getUint32(offset, true)).toBe(0x02014b50);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  expect(view.getUint16(end + 10, true)).toBe(entries.size);
  expect(view.getUint32(end + 16, true)).toBe(offset);
  return entries;
}

describe('xlsx writer', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('names columns like a spreadsheet', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });

  it('cleans, shortens and de-duplicates sheet names', () => {
    expect(uniqueSheetNames(['Grup A/B', 'Grup A/B', 'x'.repeat(40), ''])).toEqual(['Grup A B', 'Grup A B (2)', 'x'.repeat(31), 'Sheet4']);
  });

  it('writes a valid package with escaped text, numbers and a bold frozen header', () => {
    const entries = readZip(buildXlsx([
      { name: 'Klasemen', rows: [['Tim', 'Pts'], ['Budi & <Andi>', 4], ['Citra', null]], widths: [30, 8] },
      { name: 'Hasil', rows: [['Skor'], ['21-15, 21-19']] },
    ]));
    expect([...entries.keys()]).toEqual([
      '[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
      'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml',
    ]);
    const sheet = entries.get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Tim</t></is></c>');
    expect(sheet).toContain('Budi &amp; &lt;Andi&gt;');
    expect(sheet).toContain('<c r="B2"><v>4</v></c>');
    expect(sheet).not.toContain('r="B3"'); // empty cells are left out
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<col min="1" max="1" width="30" customWidth="1"/>');
    expect(entries.get('xl/workbook.xml')).toContain('<sheet name="Hasil" sheetId="2" r:id="rId2"/>');
    expect(entries.get('[Content_Types].xml')).toContain('/xl/worksheets/sheet2.xml');
  });
});

// ---------------------------------------------------------------------------
// Data shaping
// ---------------------------------------------------------------------------

describe('competition export rows', () => {
  it('writes scores as games, walkovers, retirements and team ties', () => {
    expect(scoreText(done('a', 'b', 'a', { sets: [
      { setNumber: 2, homeScore: 18, awayScore: 21, status: 'COMPLETED', winner: 'AWAY' },
      { setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED', winner: 'HOME' },
    ] }))).toBe('21-15, 18-21');
    expect(scoreText(done('a', 'b', 'a', { resultType: 'WALKOVER' }))).toBe('WO');
    expect(scoreText(done('a', 'b', 'a', { resultType: 'RETIREMENT', sets: [{ setNumber: 1, homeScore: 11, awayScore: 4, status: 'COMPLETED', winner: null }] }))).toBe('11-4 (ret.)');
    expect(scoreText(done('a', 'b', 'a', { kind: 'TIE', homeRubbersWon: 3, awayRubbersWon: 1 }))).toBe('3-1 partai');
    expect(scoreText(match({}))).toBe('');
  });

  it('groups the schedule by day in the tournament zone, not the viewer zone', () => {
    const late = match({ id: 'late', scheduledAt: '2026-11-20T23:30:00.000Z' });
    const early = match({ id: 'early', scheduledAt: '2026-11-20T02:00:00.000Z' });
    const days = scheduleByDay([late, early, match({ id: 'unscheduled' })], 'Asia/Jakarta');
    expect([...days.keys()]).toEqual(['2026-11-20', '2026-11-21']);
    expect(days.get('2026-11-21')![0]).toMatchObject({ time: '06:30', match: { id: 'late' } });
    expect(days.get('2026-11-20')![0]).toMatchObject({ time: '09:00' });
  });

  it('gives both losing semifinalists a shared third place without a third-place match', () => {
    expect(bracketPlacings(fourTeamBracket)).toEqual([
      { place: 'Juara 1', teamId: 'a' },
      { place: 'Juara 2', teamId: 'c' },
      { place: 'Juara 3 bersama', teamId: 'b' },
      { place: 'Juara 3 bersama', teamId: 'd' },
    ]);
  });

  it('exports the bracket with final placings first, then every match by round', () => {
    const [placings, rows] = bracketSheets({ view: fourTeamBracket, names, courts: new Map(), timeZone: 'Asia/Jakarta' });
    expect(placings!.rows[1]).toEqual(['Juara 1', 'Alpha']);
    expect(rows!.rows.slice(1).map((row) => [row[0], row[2], row[3], row[4], row[5]])).toEqual([
      ['Semifinal', '[1] Alpha', '21-15, 21-19', 'Bravo', 'Alpha'],
      ['Semifinal', 'Charlie', 'WO', '[2] Delta', 'Charlie'],
      ['Final', 'Alpha', '', 'Charlie', 'Alpha'],
    ]);
  });

  it('exports standings with a group column, and group results on a second sheet', () => {
    const table: StandingsTable = {
      groupId: 'g1', groupName: 'Grup A', isComplete: true, unresolvedTies: [],
      rows: [
        { teamId: 'a', played: 1, wins: 1, losses: 0, setsWon: 2, setsLost: 0, setDifference: 2, pointsFor: 42, pointsAgainst: 30, pointDifference: 12, matchPoints: 1, walkoversAgainst: 0, rank: 1, isTied: false, tieGroupId: null, qualificationStatus: 'QUALIFIED', teamStatus: 'ACTIVE' },
        { teamId: 'b', played: 1, wins: 0, losses: 1, setsWon: 0, setsLost: 2, setDifference: -2, pointsFor: 30, pointsAgainst: 42, pointDifference: -12, matchPoints: 0, walkoversAgainst: 0, rank: 2, isTied: false, tieGroupId: null, qualificationStatus: 'ELIMINATED', teamStatus: 'WITHDRAWN' },
      ],
    };
    const [standings, results] = standingsSheets({ tables: [table], matches: [done('a', 'b', 'a', { groupId: 'g1', matchNumber: 1 })], names, hasKnockout: true });
    expect(standings!.rows[1]).toEqual(['Grup A', 1, 'Alpha', 1, 1, 0, '2-0', '+2', '42-30', '+12', 1, 'Lolos']);
    expect(standings!.rows[2]![11]).toBe('Tersingkir, Mundur');
    expect(results!.rows[1]).toEqual(['Grup A', 1, 1, 'Alpha', '', 'Bravo', 'Alpha', 'Selesai']);
  });

  it('lists unscheduled matches on their own sheet', () => {
    const sheets = scheduleSheets({
      matches: [match({ id: 'x', scheduledAt: '2026-11-21T01:00:00.000Z', courtId: 'court-1', homeTeamId: 'a', awayTeamId: 'b' }), match({ id: 'y' })],
      timeZone: 'Asia/Jakarta', names, courts: new Map([['court-1', 'Lapangan 1']]), categories: new Map([[category.id, { name: 'Open Singles', code: 'OPEN_MS' }]]),
    });
    expect(sheets.map((sheet) => sheet.name)).toEqual(['Jadwal', 'Belum dijadwalkan']);
    expect(sheets[0]!.rows[1]!.slice(1, 4)).toEqual(['08:00', 'Lapangan 1', 'Open Singles']);
  });

  it('puts a match given a day but no time on that day, by turn after the timed matches', () => {
    const timed = match({ id: 'timed', scheduledAt: '2026-12-12T02:00:00.000Z' });
    const second = match({ id: 'second', scheduledDay: '2026-12-12', turn: 2 });
    const tenth = match({ id: 'tenth', scheduledDay: '2026-12-12', turn: 10 });
    const later = match({ id: 'later', scheduledDay: '2026-12-12', turn: null });
    const first = match({ id: 'first', scheduledDay: '2026-12-12', turn: 1 });
    const days = scheduleByDay([later, tenth, second, timed, first, match({ id: 'none' })], 'Asia/Jakarta');
    const entries = days.get('2026-12-12')!;
    expect(entries.map((entry) => [entry.match.id, entry.time])).toEqual([
      ['timed', '09:00'], ['first', 'Giliran #1'], ['second', 'Giliran #2'], ['tenth', 'Giliran #10'], ['later', 'Jam menyusul'],
    ]);
    expect(slotsOfDay(entries)).toEqual(['09:00', 'Giliran #1', 'Giliran #2', 'Giliran #10', 'Jam menyusul']);

    const sheets = scheduleSheets({
      matches: [first, match({ id: 'none' })],
      timeZone: 'Asia/Jakarta', names, courts: new Map(), categories: new Map([[category.id, { name: 'Open Singles', code: 'OPEN_MS' }]]),
    });
    expect(sheets[0]!.rows[1]!.slice(0, 2)).toEqual(['Sabtu, 12 Desember 2026', 'Giliran #1']);
    expect(sheets[1]!.rows).toHaveLength(2);
  });

  it('splits a 64-position bracket into two 32-position parts and the finals', () => {
    const rounds = [64, 32, 16, 8, 4, 2, 1].map((slotCount, index) => ({
      roundNumber: index + 1, name: `R${slotCount}`, section: 'MAIN' as const, slotCount, hasMatches: slotCount > 1,
    }));
    const view: BracketView = {
      ...fourTeamBracket,
      matches: [],
      bracket: { ...fourTeamBracket.bracket, size: 64, rounds, slots: rounds.flatMap((round) => Array.from({ length: round.slotCount }, (_, index) => slot(round.roundNumber, index + 1, null))) },
    };
    const blocks = bracketBlocks(view);
    expect(blocks.map((block) => block.columns.map((column) => column.slots.length))).toEqual([
      [32, 16, 8, 4, 2],
      [32, 16, 8, 4, 2],
      [2, 1],
    ]);
    expect(blocks[1]!.columns[0]!.slots[0]!.slotIndex).toBe(33);
  });
});

// ---------------------------------------------------------------------------
// Print pages
// ---------------------------------------------------------------------------

describe('print pages', () => {
  afterEach(() => vi.restoreAllMocks());

  function mockCategoryLoad() {
    vi.spyOn(adminApi.categories, 'get').mockResolvedValue(category);
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection(teams));
  }

  it('prints the bracket with scores, a champion and final placings, and downloads it as Excel', async () => {
    mockCategoryLoad();
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection<Court>([]));
    vi.spyOn(adminApi.competition, 'bracket').mockResolvedValue(fourTeamBracket);
    const createObjectURL = vi.fn((blob: Blob) => (blob.size > 0 ? 'blob:bagan' : ''));
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this); });
    renderAsAdmin(<BracketPrint categoryId={category.id} />);

    expect((await screen.findAllByRole('heading', { name: 'Bagan Open Singles' })).length).toBeGreaterThan(0);
    await waitFor(() => expect(document.title).toBe('Bagan Open Singles - City Open'));
    expect(screen.getAllByText('21 21')).toHaveLength(1);
    expect(screen.getAllByText('Juara 3 bersama', { selector: 'td' })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /Unduh Excel/ }));
    expect(clicked[0]?.download).toBe('Bagan Open Singles - City Open.xlsx');
    expect(createObjectURL.mock.calls[0]![0].type).toBe(xlsx.XLSX_MIME);
  });

  it('prints standings and their group results', async () => {
    mockCategoryLoad();
    vi.spyOn(adminApi.competition, 'standings').mockResolvedValue({
      categoryId: category.id, computedAt: null,
      tables: [{ groupId: 'g1', groupName: 'Grup A', isComplete: false, unresolvedTies: [], rows: [
        { teamId: 'a', played: 1, wins: 1, losses: 0, setsWon: 2, setsLost: 1, setDifference: 1, pointsFor: 60, pointsAgainst: 50, pointDifference: 10, matchPoints: 2, walkoversAgainst: 0, rank: 1, isTied: false, tieGroupId: null, qualificationStatus: 'UNDECIDED', teamStatus: 'ACTIVE' },
      ] }],
    });
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([done('a', 'b', 'a', { id: 'g-m1', groupId: 'g1', sets: [{ setNumber: 1, homeScore: 21, awayScore: 10, status: 'COMPLETED', winner: 'HOME' }] })]));
    renderAsAdmin(<StandingsPrint categoryId={category.id} />);

    expect(await screen.findByRole('heading', { name: 'Grup A' })).toBeInTheDocument();
    expect(screen.getByText('Sementara')).toBeInTheDocument();
    expect(screen.getByText('21-10')).toBeInTheDocument();
    expect(screen.getByText('+10')).toBeInTheDocument();
  });

  it('prints the order of play as a court board and per court', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Jakarta' });
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection(teams));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection<Court>([
      { id: 'court-1', tournamentId: tournament.id, name: 'Lapangan 1', status: 'AVAILABLE', displayOrder: 0 } as Court,
      { id: 'court-2', tournamentId: tournament.id, name: 'Lapangan 2', status: 'AVAILABLE', displayOrder: 1 } as Court,
    ]));
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([
      match({ id: 'm1', courtId: 'court-1', scheduledAt: '2026-11-21T02:00:00.000Z', homeTeamId: 'a', awayTeamId: 'b', matchNumber: 1 }),
      match({ id: 'm2', courtId: 'court-2', scheduledAt: '2026-11-21T02:00:00.000Z', homeTeamId: 'c', awayTeamId: 'd', matchNumber: 2 }),
      match({ id: 'm3', courtId: 'court-1', scheduledAt: '2026-11-22T03:00:00.000Z', homeTeamId: 'a', awayTeamId: 'c', matchNumber: 3 }),
    ]));
    renderAsAdmin(<SchedulePrint tournamentId={tournament.id} />);

    expect(await screen.findByRole('heading', { name: 'Sabtu, 21 November 2026' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Minggu, 22 November 2026' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader', { name: 'Lapangan 2' })).toHaveLength(1);
    expect(screen.getByText('09:00')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Hari'), { target: { value: '2026-11-22' } });
    fireEvent.change(screen.getByLabelText('Tampilan'), { target: { value: 'court' } });
    expect(screen.getByRole('heading', { name: 'Lapangan 1 · Minggu, 22 November 2026' })).toBeInTheDocument();
    expect(screen.queryByText('Bravo')).not.toBeInTheDocument();
    expect(screen.getByText('10:00')).toBeInTheDocument();
  });
});
