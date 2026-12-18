import type { CallDesk, MatchSummary, ScheduleImportPlan } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Desk } from '@/components/admin/call-desk-view';
import { resultRows } from '@/components/admin/results-export';
import { ImportWorkspace } from '@/components/admin/schedule-import-view';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { startRefereeAlarm } from '@/lib/referee-alert';

import { SINGLE_MATCH, renderAsAdmin, tournament } from './admin-support';

vi.mock('@/lib/referee-alert', () => ({ startRefereeAlarm: vi.fn() }));

const plan = (overrides: Partial<ScheduleImportPlan> = {}): ScheduleImportPlan => ({
  file: { sheets: ['Matches'], rows: 2, firstAt: '2026-11-12T22:15:00.000Z', lastAt: '2026-11-12T23:00:00.000Z' },
  categories: [{ id: 'category-b', name: 'Kelas B' }],
  events: [{ source: 'KELAS B', categoryId: 'category-b', matchedBy: 'AUTO', matches: 2, groups: ['Grup 07'] }],
  teams: [
    { key: 'category-b::erman sulanto|roni kusuma', categoryId: 'category-b', source: 'Erman Sulanto+Roni Kusuma (Pura Demak)', teamId: null, matchedBy: 'NONE', suggestions: [{ teamId: 'team-demak', displayName: 'Erman Sulanto / Kadek Adrian Sapitra', reason: 'PARTNER_CHANGED' }], matches: 1 },
    { key: 'category-b::komang wijaya|kadek aurelia erna', categoryId: 'category-b', source: 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)', teamId: 'team-happy', matchedBy: 'AUTO', suggestions: [], matches: 2 },
  ],
  categoryTeams: { 'category-b': [{ id: 'team-demak', displayName: 'Erman Sulanto / Kadek Adrian Sapitra' }, { id: 'team-happy', displayName: 'Kadek Aurelia Erna / Komang Wijaya' }] },
  matches: [
    { sheet: 'Matches', line: 4, event: 'KELAS B - Group 07', nr: 1, round: 'RR1', roundLabel: 'Grup 07 · Putaran 1', scheduledAt: '2026-11-12T22:15:00.000Z', categoryId: 'category-b', home: 'Kadek Aurelia Erna+Komang Wijaya (PB HAPPY)', away: 'Erman Sulanto+Roni Kusuma (Pura Demak)', homeTeamId: 'team-happy', awayTeamId: null, action: 'BLOCKED', changes: [] },
  ],
  stale: [],
  problems: [],
  warnings: [],
  summary: { create: 0, update: 0, unchanged: 0, locked: 0, blocked: 1 },
  ready: false,
  saved: false,
  removed: 0,
  ...overrides,
});

describe('order of play import', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the file, takes the suggested team for a changed pair, then saves with that choice', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const preview = vi.spyOn(adminApi.scheduleImport, 'preview')
      .mockResolvedValueOnce(plan())
      .mockResolvedValue(plan({ ready: true, summary: { create: 1, update: 0, unchanged: 0, locked: 0, blocked: 0 }, teams: plan().teams.map((team) => (team.teamId === null ? { ...team, teamId: 'team-demak', matchedBy: 'CHOSEN' } : team)) }));
    const commit = vi.spyOn(adminApi.scheduleImport, 'commit').mockResolvedValue(plan({ ready: true, saved: true, summary: { create: 1, update: 0, unchanged: 0, locked: 0, blocked: 0 } }));
    renderAsAdmin(<ImportWorkspace tournamentId={tournament.id} />);

    const file = new File([new Uint8Array([80, 75, 3, 4])], 'oop.xlsx');
    fireEvent.change(await screen.findByLabelText('File order of play'), { target: { files: [file] } });
    await waitFor(() => expect(preview).toHaveBeenCalledWith(expect.anything(), tournament.id, { fileName: 'oop.xlsx', fileBase64: 'UEsDBA==', eventMappings: {}, teamMappings: {}, removeMatchIds: [] }));
    expect(await screen.findByText('Erman Sulanto+Roni Kusuma (Pura Demak)')).toBeInTheDocument();
    // Time shown in the tournament's zone: 22:15 UTC is 06:15 WITA.
    expect(screen.getByText(/06:15–07:00 WITA/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan jadwal' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Pasangan berbeda: Erman Sulanto \/ Kadek Adrian Sapitra/ }));
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith(expect.anything(), tournament.id, expect.objectContaining({ teamMappings: { 'category-b::erman sulanto|roni kusuma': 'team-demak' } })));

    fireEvent.click(await screen.findByRole('button', { name: 'Simpan jadwal' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(commit).toHaveBeenCalledWith(expect.anything(), tournament.id, expect.objectContaining({ teamMappings: { 'category-b::erman sulanto|roni kusuma': 'team-demak' } })));
    // Both open the imported day (22:15 UTC on 12 Nov is 13 Nov in Asia/Makassar).
    expect(await screen.findByRole('link', { name: /Buka meja panggil/ })).toHaveAttribute('href', `/admin/call-desk?tournamentId=${tournament.id}&day=2026-11-13`);
    expect(screen.getByRole('link', { name: 'Lihat pertandingan hari itu' })).toHaveAttribute('href', `/admin/matches?tournamentId=${tournament.id}&day=2026-11-13`);
  });

  it('lists earlier matches the file no longer has, deletes none by default, and only the ones ticked', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const stale = [
      { id: 'stale-1', categoryId: 'category-b', event: 'KELAS B - Group 07', nr: 3, roundLabel: 'Grup 07 · Putaran 2', scheduledAt: '2026-11-12T23:00:00.000Z', home: 'Tim A', away: 'Tim B', called: true },
      { id: 'stale-2', categoryId: 'category-b', event: 'KELAS B - Group 07', nr: 4, roundLabel: 'Grup 07 · Putaran 2', scheduledAt: '2026-11-12T23:45:00.000Z', home: 'Tim C', away: null, called: false },
    ];
    const ready = plan({ ready: true, stale, teams: [], summary: { create: 0, update: 1, unchanged: 0, locked: 0, blocked: 0 } });
    vi.spyOn(adminApi.scheduleImport, 'preview').mockResolvedValue(ready);
    const commit = vi.spyOn(adminApi.scheduleImport, 'commit').mockResolvedValue({ ...ready, saved: true, removed: 1, stale: [stale[1]!] });
    renderAsAdmin(<ImportWorkspace tournamentId={tournament.id} />);

    fireEvent.change(await screen.findByLabelText('File order of play'), { target: { files: [new File([new Uint8Array([80, 75, 3, 4])], 'oop.xlsx')] } });
    expect(await screen.findByText(/Partai lama yang tidak ada di file ini \(2\)/)).toBeInTheDocument();
    expect(screen.getByText('Sudah dipanggil')).toBeInTheDocument();
    const first = screen.getByRole('checkbox', { name: 'Hapus KELAS B - Group 07 #3' });
    expect(first).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Hapus KELAS B - Group 07 #4' })).not.toBeChecked();

    // Saving without a pick sends no deletion.
    fireEvent.click(screen.getByRole('button', { name: 'Simpan jadwal' }));
    expect(within(await screen.findByRole('dialog')).getByText(/tidak ada yang dihapus/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Batal' }));

    fireEvent.click(first);
    expect(screen.getByText(/1 partai lama dihapus/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan jadwal' }));
    expect(within(await screen.findByRole('dialog')).getByText(/1 partai lama yang Anda centang dihapus permanen/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(commit).toHaveBeenCalledWith(expect.anything(), tournament.id, expect.objectContaining({ removeMatchIds: ['stale-1'] })));
    expect(await screen.findByText(/1 partai lama dihapus\./)).toBeInTheDocument();
  });
});

describe('order of play upload problems', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refuses an unsupported file before sending it, and shows why the server refused one', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const preview = vi.spyOn(adminApi.scheduleImport, 'preview').mockRejectedValue(
      new ApiClientError(400, { code: 'VALIDATION_FAILED', message: 'Baris judul kolom belum lengkap. … yang kurang: Team 2 (Tim 2).' }, 'request-1'),
    );
    renderAsAdmin(<ImportWorkspace tournamentId={tournament.id} />);
    const input = await screen.findByLabelText('File order of play');

    fireEvent.change(input, { target: { files: [new File(['%PDF'], 'oop.pdf')] } });
    expect(await screen.findByText(/File \.pdf tidak didukung\. Gunakan \.xlsx, \.xls, atau \.csv/)).toBeInTheDocument();
    expect(preview).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { files: [new File(['Time,Event'], 'oop.csv')] } });
    expect(await screen.findByText('File belum bisa diimpor')).toBeInTheDocument();
    expect(screen.getByText(/yang kurang: Team 2 \(Tim 2\)/)).toBeInTheDocument();
  });
});

const deskMatch = (id: string, overrides: Partial<CallDesk['queue'][number]> = {}): CallDesk['queue'][number] => ({
  id, categoryId: 'category-b', stageId: 'stage-1', groupId: null, bracketSlotId: null, roundNumber: 1, roundLabel: 'Grup 07 · Putaran 1',
  matchNumber: 1, homeTeamId: 'team-happy', awayTeamId: 'team-shuttle', courtId: null, scheduledAt: '2026-11-12T22:15:00.000Z', status: 'SCHEDULED',
  resultType: null, winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision: 1, ...SINGLE_MATCH, externalRef: 'KELAS B - Group 07#1', playOrder: 1, calledAt: null,
  context: {
    tournament: { id: tournament.id, name: tournament.name, slug: tournament.slug },
    category: { id: 'category-b', name: 'Kelas B', code: 'KB' },
    court: null,
    homeTeam: { id: 'team-happy', displayName: 'Kadek / Komang' },
    awayTeam: { id: 'team-shuttle', displayName: 'Eko / Suta' },
    tie: null,
    lineup: null,
  },
  busy: null,
  ...overrides,
});

describe('match desk', () => {
  afterEach(() => vi.restoreAllMocks());

  it('works one day at a time, warns about earlier days still waiting, and can show every day', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    // Asia/Makassar is UTC+8: these are 1 and 2 March 2020 there, long past.
    const earlier = deskMatch('early', { matchNumber: 7, scheduledAt: '2020-02-29T23:00:00.000Z' });
    const last = [1, 2].map((n) => deskMatch(`late-${n}`, { matchNumber: n, scheduledAt: `2020-03-02T01:0${n}:00.000Z` }));
    const noTime = deskMatch('loose', { matchNumber: 9, scheduledAt: null });
    vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
      courts: [{ id: 'court-1', name: 'Lapangan 1', status: 'AVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [] }],
      queue: [earlier, ...last, noTime],
    });
    renderAsAdmin(<Desk tournamentId={tournament.id} />);

    const day = (await screen.findByLabelText('Hari')) as HTMLSelectElement;
    // Every day is past: the latest one still to play, with only its matches listed.
    await waitFor(() => expect(day.value).toBe('2020-03-02'));
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(2);
    expect(screen.getByText(/1 pertandingan dari hari sebelumnya belum dipanggil/)).toBeInTheDocument();
    expect(within(day).getByRole('option', { name: 'Senin, 2 Maret 2020 (2 menunggu)' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Lihat' }));
    expect(day.value).toBe('2020-03-01');
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(1);
    expect(screen.queryByText(/dari hari sebelumnya/)).not.toBeInTheDocument();

    fireEvent.change(day, { target: { value: 'none' } });
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(1);
    fireEvent.change(day, { target: { value: 'all' } });
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(4);
    expect(screen.getAllByText('Saran berikutnya')).toHaveLength(1);
  });

  it('finds the match of a player by name, and points to another day when it is there', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const named = (id: string, home: string, scheduledAt: string) =>
      deskMatch(id, { scheduledAt, context: { ...deskMatch('x').context, homeTeam: { id: `t-${id}`, displayName: home } } });
    vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
      courts: [{ id: 'court-1', name: 'Lapangan 1', status: 'AVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [] }],
      queue: [
        named('a', 'Kōmang / Putu', '2020-03-02T01:00:00.000Z'),
        named('b', 'Ayu / Mirna', '2020-03-02T01:05:00.000Z'),
        named('c', 'Komang / Sari', '2020-02-29T23:00:00.000Z'),
      ],
    });
    renderAsAdmin(<Desk tournamentId={tournament.id} />);
    await waitFor(() => expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(2));

    // Accents and case do not matter.
    fireEvent.change(screen.getByLabelText('Cari pemain'), { target: { value: 'komang' } });
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Panggil Kōmang / Putu vs Eko / Suta ke' })).toBeInTheDocument();
    expect(screen.getByText(/1 hasil lain di hari lain/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cari di semua hari' }));
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('Cari pemain'), { target: { value: 'tidak ada' } });
    expect(screen.getByText('Pemain tidak ditemukan')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hapus pencarian' }));
    expect(screen.getAllByRole('group', { name: /^Panggil / })).toHaveLength(3);
  });

  it('calls a match to a free court, shows the announcement on that court, and reads it out as often as asked', async () => {
    const speak = vi.fn();
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak });
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; constructor(public text: string) {} });
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const desk: CallDesk = {
      courts: [
        { id: 'court-1', name: 'Lapangan 1', status: 'AVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [] },
        { id: 'court-2', name: 'Lapangan 2', status: 'UNAVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [] },
      ],
      queue: [
        deskMatch('match-1'),
        deskMatch('match-2', {
          matchNumber: 3,
          awayTeamId: 'team-reborn',
          context: { ...deskMatch('match-2').context, awayTeam: { id: 'team-reborn', displayName: 'Marcello / Nino' } },
          busy: 'Kadek / Komang sudah dipanggil ke Lapangan 3',
        }),
      ],
    };
    const afterCall: CallDesk = {
      courts: [{ ...desk.courts[0]!, waiting: deskMatch('match-1') as CallDesk['courts'][number]['waiting'] }, desk.courts[1]!],
      queue: [desk.queue[1]!],
    };
    vi.spyOn(adminApi.callDesk, 'get').mockResolvedValueOnce(desk).mockResolvedValue(afterCall);
    const call =vi.spyOn(adminApi.callDesk, 'call').mockResolvedValue(deskMatch('match-1') as unknown as MatchSummary);
    renderAsAdmin(<Desk tournamentId={tournament.id} />);

    const first = await screen.findByRole('group', { name: 'Panggil Kadek / Komang vs Eko / Suta ke' });
    // A closed court is never offered.
    expect(within(first).queryByRole('button', { name: /Lapangan 2/ })).not.toBeInTheDocument();
    expect(screen.getByText('Saran berikutnya')).toBeInTheDocument();
    expect(screen.getByText('Kadek / Komang sudah dipanggil ke Lapangan 3')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: /^Lapangan 1/ });
    expect(buttons[1]).toBeDisabled();

    fireEvent.click(within(first).getByRole('button', { name: /Lapangan 1/ }));
    await waitFor(() => expect(call).toHaveBeenCalledWith(expect.anything(), 'match-1', 'court-1'));
    const text = 'Panggilan pertandingan Kelas B, Grup 07 · Putaran 1 nomor 1: Kadek / Komang melawan Eko / Suta. Silakan menuju Lapangan 1.';
    expect(await screen.findByText(text)).toBeInTheDocument();

    // Each court reads out its own call, again and again.
    const read = screen.getByRole('button', { name: 'Bacakan panggilan Lapangan 1' });
    fireEvent.click(read);
    fireEvent.click(read);
    expect(speak).toHaveBeenCalledTimes(2);
    // Read as spoken: "/" between names is "dan", the dot a pause, "07" spelled out; slower than normal.
    expect(speak.mock.calls[1]![0]).toMatchObject({
      text: 'Panggilan pertandingan Kelas B, Grup nol tujuh, Putaran 1 nomor 1: Kadek dan Komang melawan Eko dan Suta. Silakan menuju Lapangan 1.',
      lang: 'id-ID',
      rate: 0.9,
    });
    expect(screen.queryByRole('button', { name: 'Bacakan panggilan Lapangan 2' })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('lines matches up behind a court that already has a call, and calls the first one once the court has room', async () => {
    const speak = vi.fn();
    vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak });
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; constructor(public text: string) {} });
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const waiting = deskMatch('called') as CallDesk['courts'][number]['waiting'];
    const lined = deskMatch('lined', { matchNumber: 4, context: { ...deskMatch('x').context, homeTeam: { id: 'team-a', displayName: 'Ayu / Mirna' }, awayTeam: { id: 'team-b', displayName: 'Barry / Becky' } } });
    const loose = deskMatch('loose', { matchNumber: 5, context: { ...deskMatch('x').context, homeTeam: { id: 'team-c', displayName: 'Citra / Dewi' }, awayTeam: { id: 'team-d', displayName: 'Eka / Fani' } } });
    vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
      courts: [
        { id: 'court-1', name: 'Lapangan 1', status: 'IN_USE', refereeCall: null, playing: null, waiting, queued: [] },
        { id: 'court-2', name: 'Lapangan 2', status: 'AVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [lined] },
      ],
      queue: [loose],
    });
    const queue = vi.spyOn(adminApi.callDesk, 'queue').mockResolvedValue(loose as unknown as MatchSummary);
    const call = vi.spyOn(adminApi.callDesk, 'call').mockResolvedValue(lined as unknown as MatchSummary);
    const unqueue = vi.spyOn(adminApi.callDesk, 'unqueue').mockResolvedValue(lined as unknown as MatchSummary);
    renderAsAdmin(<Desk tournamentId={tournament.id} />);

    // Lapangan 1 already has its call: the match joins its line instead.
    const row = await screen.findByRole('group', { name: 'Panggil Citra / Dewi vs Eka / Fani ke' });
    fireEvent.click(within(row).getByRole('button', { name: /Lapangan 1 \(antrekan\)/ }));
    await waitFor(() => expect(queue).toHaveBeenCalledWith(expect.anything(), 'loose', 'court-1'));

    // A lined-up pair is told to get ready and wait at the desk, read out like a call.
    fireEvent.click(screen.getByRole('button', { name: 'Bacakan persiapan Ayu / Mirna vs Barry / Becky' }));
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]![0].text).toContain('Mohon mempersiapkan diri dan menunggu di meja panitia untuk pertandingan berikutnya di Lapangan 2.');

    // Lapangan 2 has room: its first lined-up match is called from the court card.
    // (This mock server never keeps the line-up above, so the next read takes it off again.)
    await waitFor(() => expect(screen.getAllByText('Antrean berikutnya · 1')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Panggil' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith(expect.anything(), 'lined', 'court-2'));
    fireEvent.click(screen.getByRole('button', { name: 'Keluarkan Ayu / Mirna vs Barry / Becky dari antrean Lapangan 2' }));
    await waitFor(() => expect(unqueue).toHaveBeenCalledWith(expect.anything(), 'lined'));
    vi.unstubAllGlobals();
  });

  describe('filling the empty courts by itself', () => {
    afterEach(() => window.localStorage.clear());
    const court = (id: string, overrides: Partial<CallDesk['courts'][number]> = {}): CallDesk['courts'][number] =>
      ({ id, name: `Lapangan ${id.at(-1)}`, status: 'AVAILABLE', refereeCall: null, playing: null, waiting: null, queued: [], ...overrides });
    const taken = (id: string, match: CallDesk['queue'][number]) => court(id, { status: 'IN_USE', waiting: match as CallDesk['courts'][number]['waiting'] });
    const pair = (home: string, away: string) => ({ ...deskMatch('x').context, homeTeam: { id: `t-${home}`, displayName: home }, awayTeam: { id: `t-${away}`, displayName: away } });
    const callEach = () => vi.spyOn(adminApi.callDesk, 'call').mockImplementation(async (_api, matchId) => deskMatch(matchId) as unknown as MatchSummary);
    const calls = (call: ReturnType<typeof callEach>) => call.mock.calls.map(([, match, courtId]) => [match, courtId]);
    const pending = (ms = 150) => new Promise((done) => setTimeout(done, ms));

    it('has no button to fill by hand, and stays off until switched on', async () => {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
      vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({ courts: [court('court-1')], queue: [deskMatch('m1')] });
      const call = callEach();
      renderAsAdmin(<Desk tournamentId={tournament.id} />);

      expect(await screen.findByRole('switch', { name: 'Isi otomatis' })).toHaveAttribute('aria-checked', 'false');
      expect(screen.queryByRole('button', { name: /Isi lapangan kosong/ })).not.toBeInTheDocument();
      // A court is free and a match waits, but nothing is called by itself.
      await pending(100);
      expect(call).not.toHaveBeenCalled();
    });

    it('calls the next matches that can be called to the free courts only', async () => {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
      const playing = deskMatch('live') as CallDesk['courts'][number]['playing'];
      vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
        courts: [court('court-1'), court('court-2'), court('court-3', { status: 'UNAVAILABLE' }), court('court-4', { status: 'IN_USE', playing })],
        queue: [
          deskMatch('m1', { matchNumber: 1, context: pair('Ayu / Mirna', 'Barry / Becky') }),
          deskMatch('m2', { matchNumber: 2, context: pair('Citra / Dewi', 'Eka / Fani'), busy: 'Citra / Dewi sudah dipanggil ke Lapangan 9' }),
          deskMatch('m3', { matchNumber: 3, context: { ...pair('Gita / Hana', 'x'), awayTeam: null } }),
          deskMatch('m4', { matchNumber: 4, context: pair('Indra / Joko', 'Kiki / Lani') }),
        ],
      });
      const call = callEach();
      renderAsAdmin(<Desk tournamentId={tournament.id} />);

      fireEvent.click(await screen.findByRole('switch', { name: 'Isi otomatis' }));
      expect(await screen.findByText('Otomatis: 2 pertandingan dipanggil: #1 ke Lapangan 1, #4 ke Lapangan 2.')).toBeInTheDocument();
      expect(calls(call)).toEqual([['m1', 'court-1'], ['m4', 'court-2']]);
    });

    it('passes over a match whose player has just gone to another court', async () => {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
      vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
        courts: [court('court-1')],
        queue: [deskMatch('m1', { matchNumber: 1, context: pair('Ayu / Mirna', 'Barry / Becky') }), deskMatch('m2', { matchNumber: 2, context: pair('Citra / Dewi', 'Eka / Fani') })],
      });
      const call = vi.spyOn(adminApi.callDesk, 'call').mockImplementation(async (_api, matchId) => {
        if (matchId === 'm1') throw new ApiClientError(409, { code: 'TEAM_ALREADY_PLAYING', message: 'Ada pemain partai ini yang sudah dipanggil ke Lapangan 2.' }, 'request-1');
        return deskMatch(matchId) as unknown as MatchSummary;
      });
      renderAsAdmin(<Desk tournamentId={tournament.id} />);

      fireEvent.click(await screen.findByRole('switch', { name: 'Isi otomatis' }));
      expect(await screen.findByText('Otomatis: 1 pertandingan dipanggil: #2 ke Lapangan 1.')).toBeInTheDocument();
      expect(call).toHaveBeenCalledTimes(2);
    });

    it('calls what is already lined up for a court first', async () => {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
      const lined = deskMatch('lined', { matchNumber: 5, courtId: 'court-1', context: pair('Ayu / Mirna', 'Barry / Becky'), busy: null });
      vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
        courts: [court('court-1', { queued: [lined] }), court('court-2')],
        queue: [deskMatch('loose', { matchNumber: 6, context: pair('Citra / Dewi', 'Eka / Fani') })],
      });
      const call = callEach();
      renderAsAdmin(<Desk tournamentId={tournament.id} />);

      fireEvent.click(await screen.findByRole('switch', { name: 'Isi otomatis' }));
      expect(await screen.findByText('Otomatis: 2 pertandingan dipanggil: #5 ke Lapangan 1, #6 ke Lapangan 2.')).toBeInTheDocument();
      expect(calls(call)).toEqual([['lined', 'court-1'], ['loose', 'court-2']]);
    });

    it('fills a court that frees up while the switch is on, then waits, and is still on after a reload', async () => {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
      const [m1, m2, m3] = ['m1', 'm2', 'm3'].map((id, index) => deskMatch(id, { matchNumber: index + 1, context: pair(`A${index} / B${index}`, `C${index} / D${index}`) }));
      const get = vi.spyOn(adminApi.callDesk, 'get')
        .mockResolvedValueOnce({ courts: [court('court-1')], queue: [m1!, m2!, m3!] })
        // Court 1 holds m1; court 2 has just freed up.
        .mockResolvedValueOnce({ courts: [taken('court-1', m1!), court('court-2')], queue: [m2!, m3!] })
        .mockResolvedValue({ courts: [taken('court-1', m1!), taken('court-2', m2!)], queue: [m3!] });
      const call = callEach();
      const view = renderAsAdmin(<Desk tournamentId={tournament.id} />);

      fireEvent.click(await screen.findByRole('switch', { name: 'Isi otomatis' }));
      await waitFor(() => expect(calls(call)).toEqual([['m1', 'court-1'], ['m2', 'court-2']]));
      expect(await screen.findByText('Otomatis: 1 pertandingan dipanggil: #2 ke Lapangan 2.')).toBeInTheDocument();
      // Both courts taken: it waits for the next court to free up, however often the desk is read.
      await pending();
      expect(call).toHaveBeenCalledTimes(2);
      expect(get.mock.calls.length).toBeGreaterThanOrEqual(3);

      view.unmount();
      renderAsAdmin(<Desk tournamentId={tournament.id} />);
      await waitFor(() => expect(screen.getByRole('switch', { name: 'Isi otomatis' })).toHaveAttribute('aria-checked', 'true'));
      fireEvent.click(screen.getByRole('switch', { name: 'Isi otomatis' }));
      expect(screen.getByRole('switch', { name: 'Isi otomatis' })).toHaveAttribute('aria-checked', 'false');
      expect(window.localStorage.getItem(`call-desk-auto-fill:${tournament.id}`)).toBeNull();
    });

    it('does not ask the server again and again for matches it keeps refusing', async () => {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
      window.localStorage.setItem(`call-desk-auto-fill:${tournament.id}`, 'on');
      vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
        courts: [court('court-1')],
        queue: [deskMatch('m1', { matchNumber: 1, context: pair('Ayu / Mirna', 'Barry / Becky') }), deskMatch('m2', { matchNumber: 2, context: pair('Citra / Dewi', 'Eka / Fani') })],
      });
      const call = vi.spyOn(adminApi.callDesk, 'call').mockRejectedValue(new ApiClientError(409, { code: 'TEAM_ALREADY_PLAYING', message: 'Ada pemain partai ini yang sudah dipanggil ke Lapangan 2.' }, 'request-1'));
      renderAsAdmin(<Desk tournamentId={tournament.id} />);

      await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
      await pending(300);
      expect(call).toHaveBeenCalledTimes(2);
    });
  });


  it('records a walkover for a called pair that never came, after naming who is absent', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const waiting = deskMatch('called', { revision: 3, courtId: 'court-1', calledAt: '2026-11-12T22:00:00.000Z' }) as CallDesk['courts'][number]['waiting'];
    vi.spyOn(adminApi.callDesk, 'get').mockResolvedValue({
      courts: [{ id: 'court-1', name: 'Lapangan 1', status: 'IN_USE', refereeCall: null, playing: null, waiting, queued: [] }],
      queue: [],
    });
    const walkover = vi.spyOn(adminApi.callDesk, 'walkover').mockResolvedValue({} as never);
    renderAsAdmin(<Desk tournamentId={tournament.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Catat walkover Kadek / Komang vs Eko / Suta' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Catat walkover' });
    // Nothing is recorded until the absent side is named.
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Eko / Suta' }));
    expect(within(dialog).getByText(/menang WO/)).toHaveTextContent('Eko / Suta tidak hadir, Kadek / Komang menang WO.');
    fireEvent.click(confirm);
    await waitFor(() => expect(walkover).toHaveBeenCalledWith(expect.anything(), 'called', 'team-shuttle', 3));
  });

  it('flashes a court whose referee called, rings until it is handled, then clears it', async () => {
    const silence = vi.fn();
    vi.mocked(startRefereeAlarm).mockReset().mockReturnValue(silence);
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, timezone: 'Asia/Makassar' });
    const court = (refereeCall: CallDesk['courts'][number]['refereeCall']) => ({ id: 'court-1', name: 'Lapangan 1', status: 'IN_USE' as const, refereeCall, playing: null, waiting: null, queued: [] });
    const calling = court({ reason: 'SHUTTLES', calledAt: new Date().toISOString() });
    // The desk may reload at any time (a reconnect, its poll): the call stays until handled.
    let handled = false;
    vi.spyOn(adminApi.callDesk, 'get').mockImplementation(async () => ({ courts: [handled ? court(null) : calling], queue: [] }));
    const resolve = vi.spyOn(adminApi.callDesk, 'resolveRefereeCall').mockImplementation(async () => {
      handled = true;
      return { refereeCall: null };
    });
    const { container } = renderAsAdmin(<Desk tournamentId={tournament.id} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Referee dipanggil');
    expect(alert).toHaveTextContent('Kok habis · 0 menit lalu');
    expect(container.querySelector('[data-referee-call="true"]')!.className).toMatch(/animate-referee-call/);
    expect(startRefereeAlarm).toHaveBeenCalledTimes(1);
    expect(silence).not.toHaveBeenCalled();

    fireEvent.click(within(alert).getByRole('button', { name: 'Sudah ditangani' }));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(expect.anything(), 'court-1'));
    await waitFor(() => expect(screen.queryByText('Referee dipanggil')).not.toBeInTheDocument());
    expect(container.querySelector('[data-referee-call]')).toBeNull();
    expect(startRefereeAlarm).toHaveBeenCalledTimes(1);
    expect(silence).toHaveBeenCalled();
  });
});

describe('results export', () => {
  it('lists one day in order of play, keyed by event and number as Tournament Planner has them', () => {
    const base = deskMatch('x');
    const finished = { ...base, id: 'done', externalRef: 'KELAS B - Group 07#2', matchNumber: 2, playOrder: 1, status: 'COMPLETED' as const, resultType: 'NORMAL' as const, winnerTeamId: 'team-shuttle', courtId: 'court-1', sets: [{ setNumber: 1, homeScore: 18, awayScore: 21, status: 'COMPLETED' as const, winner: 'AWAY' as const }] };
    const later = { ...base, id: 'later', externalRef: 'KELAS B - Group 07#1', playOrder: 2 };
    const otherDay = { ...base, id: 'other', scheduledAt: '2026-11-13T22:15:00.000Z' };
    const lookups = {
      teams: new Map([['team-happy', 'Kadek / Komang'], ['team-shuttle', 'Eko / Suta']]),
      courts: new Map([['court-1', 'Lapangan 1']]),
      categories: new Map([['category-b', 'Kelas B']]),
    };
    const rows = resultRows([later, otherDay, finished], lookups, '2026-11-13', 'Asia/Makassar');
    expect(rows).toEqual([
      ['Waktu', 'Event', 'Nr', 'Babak', 'Tim 1', 'Tim 2', 'Lapangan', 'Status', 'Pemenang', 'Skor', 'Keterangan'],
      ['06:15', 'KELAS B - Group 07', 2, 'Grup 07 · Putaran 1', 'Kadek / Komang', 'Eko / Suta', 'Lapangan 1', 'Selesai', 'Tim 2: Eko / Suta', '18-21', ''],
      ['06:15', 'KELAS B - Group 07', 1, 'Grup 07 · Putaran 1', 'Kadek / Komang', 'Eko / Suta', '', 'Terjadwal', '', '', ''],
    ]);
  });
});
