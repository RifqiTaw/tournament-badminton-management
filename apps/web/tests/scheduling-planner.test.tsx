import type { ScheduleBoard, ScheduleBoardFixture, ScheduleRunPreview, ScheduleRunSummary, ScheduleRunValidation, SchedulingSettings } from '@tournament/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlannerView } from '@/components/admin/scheduling/planner-view';
import { regenerateBody } from '@/components/admin/scheduling/runs-panel';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { isoToZonedLocal, zonedLocalToIso } from '@/lib/schedule-time';

import { collection, renderAsAdmin } from './admin-support';

const realtime = vi.hoisted(() => ({ invalidate: () => undefined as void, subscription: null as unknown }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (subscription: unknown, invalidate: () => void) => {
    realtime.subscription = subscription;
    realtime.invalidate = invalidate;
  },
}));

// Asia/Makassar is UTC+8: 01:00Z is 09.00 at the venue, whatever the test machine's zone.
const ZONE = 'Asia/Makassar';
const fixture = (overrides: Partial<ScheduleBoardFixture>): ScheduleBoardFixture => ({
  matchId: 'm1', matchNumber: 1, categoryId: 'cat-ms', categoryCode: 'MS', roundNumber: 1, roundLabel: 'Putaran 1', kind: 'SINGLE', status: 'SCHEDULED',
  homeLabel: 'Alpha', awayLabel: 'Bravo', courtId: 'court-1', scheduledAt: '2026-11-04T01:00:00.000Z', durationMinutes: 30, durationCaptured: true, rubbers: 1,
  scheduleLockedAt: null, movable: true, lockable: true, ...overrides,
});

function boardAt(revision: number, extra: Partial<ScheduleBoard> = {}): ScheduleBoard {
  return {
    tournamentId: 'tournament-1', tournamentName: 'City Open', timezone: ZONE, scheduleRevision: revision,
    courts: [{ id: 'court-1', name: 'Lapangan 1', displayOrder: 0, status: 'AVAILABLE' }, { id: 'court-2', name: 'Lapangan 2', displayOrder: 1, status: 'AVAILABLE' }, { id: 'court-3', name: 'Lapangan 3', displayOrder: 2, status: 'UNAVAILABLE' }],
    fixtures: [
      fixture({}),
      fixture({ matchId: 'm2', matchNumber: 2, categoryId: 'cat-bt', categoryCode: 'BT', kind: 'TIE', courtId: 'court-2', durationMinutes: 90, rubbers: 3, homeLabel: 'Skuad A', awayLabel: 'Skuad B', scheduleLockedAt: '2026-11-03T10:00:00.000Z', movable: false, lockable: false }),
      fixture({ matchId: 'm3', matchNumber: 3, status: 'IN_PROGRESS', scheduledAt: '2026-11-04T02:00:00.000Z', movable: false, lockable: false, homeLabel: 'Charlie', awayLabel: 'Delta' }),
      fixture({ matchId: 'm4', matchNumber: 4, categoryCode: 'MD', courtId: null, scheduledAt: null, lockable: false, durationCaptured: false, homeLabel: 'Echo', awayLabel: 'Foxtrot' }),
      fixture({ matchId: 'm5', matchNumber: 5, scheduledAt: '2026-11-05T01:00:00.000Z', homeLabel: 'Golf', awayLabel: 'Hotel' }),
    ],
    latestRun: null,
    ...extra,
  };
}

function settingsAt(revision: number, extra: Partial<SchedulingSettings> = {}): SchedulingSettings {
  return {
    tournamentId: 'tournament-1', scheduleRevision: revision, matchDurationMinutes: 30, minRestMinutes: 20, bufferMinutes: 5,
    categories: [{ categoryId: 'cat-ms', code: 'MS', matchDurationMinutes: null, effectiveMatchDurationMinutes: 30 }],
    sessions: [
      { id: 's1', tournamentId: 'tournament-1', label: 'Hari 1', startsAt: '2026-11-04T00:00:00.000Z', endsAt: '2026-11-04T04:00:00.000Z' },
      { id: 's2', tournamentId: 'tournament-1', label: 'Hari 2', startsAt: '2026-11-05T00:00:00.000Z', endsAt: '2026-11-05T04:00:00.000Z' },
    ],
    courtUnavailability: [], bookingsOutsideSessions: [], ...extra,
  };
}

const quality = { placeableItems: 3, placedItems: 3, unscheduledItems: 0, fixedItems: 1, lastEnd: '2026-11-04T03:00:00.000Z', makespanMinutes: 180, resourceIdleMinutes: 10, participantWaitMinutes: 40, utilizationImbalanceMinutes: 0, latenessMinutes: 0, changedAssignments: 2, softCost: 1900 };
const run: ScheduleRunSummary = {
  id: 'run-1', tournamentId: 'tournament-1', status: 'DRAFT', solver: 'greedy-local-search@1.0.0', seed: 7,
  parameters: { scope: { keepExistingBookings: true, categoryIds: null, courtIds: ['court-1'], endAt: null }, options: { budget: { maxIterations: 1500 }, weights: { makespan: 10, participantWait: 3 }, provisionalParticipants: 'AVOID' } },
  inputHash: 'hash', baseScheduleRevision: 4,
  metrics: { status: 'COMPLETE', valid: true, optimality: 'NOT_PROVEN', inputFingerprint: 'f', participantCoverage: 'COMPLETE', quality: { greedy: { ...quality, softCost: 2000 }, final: quality, softCostImprovement: 100, placedImprovement: 0 }, capacity: { demandMinutes: 1, supplyMinutes: 2, insufficient: false }, statistics: {}, unscheduled: [] },
  violations: [], createdBy: 'admin-1', createdAt: '2026-11-03T10:00:00.000Z', appliedAt: null, appliedBy: null, discardedAt: null, current: true,
};

function validationOf(overrides: Partial<ScheduleRunValidation> = {}): ScheduleRunValidation {
  return {
    runId: 'run-1', runStatus: 'DRAFT', eligible: true, stale: false, baseScheduleRevision: 4, currentScheduleRevision: 4, blockers: [], conflicts: [], warnings: [],
    needsConfirmation: false, participantCoverage: 'COMPLETE', unresolvedMatchIds: [], lockedConflictMatchIds: [], missingMatchIds: [], checkedAt: '2026-11-03T10:05:00.000Z',
    summary: 'Rencana ini bisa diterapkan: 1 pertandingan dijadwalkan baru, 1 dipindah, 0 tetap, 1 dikunci.', ...overrides,
  };
}

function previewOf(validation = validationOf()): ScheduleRunPreview {
  return {
    ...run,
    fixtures: [
      { matchId: 'm4', matchNumber: 4, categoryCode: 'MD', roundLabel: 'Putaran 1', status: 'SCHEDULED', classification: 'NEWLY_SCHEDULED', current: null, proposed: { courtId: 'court-2', scheduledAt: '2026-11-04T03:00:00.000Z', plannedDurationMinutes: 30 }, locked: false, explanation: 'Dijadwalkan baru.', findingCodes: [] },
      { matchId: 'm1', matchNumber: 1, categoryCode: 'MS', roundLabel: 'Putaran 1', status: 'SCHEDULED', classification: 'RESCHEDULED', current: { courtId: 'court-1', scheduledAt: '2026-11-04T01:00:00.000Z', plannedDurationMinutes: 30 }, proposed: { courtId: 'court-2', scheduledAt: '2026-11-04T02:40:00.000Z', plannedDurationMinutes: 30 }, locked: false, explanation: 'Dipindah.', findingCodes: [] },
      { matchId: 'm2', matchNumber: 2, categoryCode: 'BT', roundLabel: 'Putaran 1', status: 'SCHEDULED', classification: 'PRESERVED_LOCKED', current: { courtId: 'court-2', scheduledAt: '2026-11-04T01:00:00.000Z', plannedDurationMinutes: 90 }, proposed: { courtId: 'court-2', scheduledAt: '2026-11-04T01:00:00.000Z', plannedDurationMinutes: 90 }, locked: true, explanation: 'Dikunci.', findingCodes: [] },
    ],
    counts: { NEWLY_SCHEDULED: 1, RESCHEDULED: 1, UNCHANGED: 0, PRESERVED_LOCKED: 1, UNSCHEDULED: 0, CONFLICTED: 0 },
    validation,
  };
}

function mockPlanner({ board = boardAt(4), settings = settingsAt(4), runs = [] as ScheduleRunSummary[] } = {}) {
  return {
    board: vi.spyOn(adminApi.scheduling, 'board').mockResolvedValue(board),
    settings: vi.spyOn(adminApi.scheduling, 'settings').mockResolvedValue(settings),
    runs: vi.spyOn(adminApi.scheduling, 'runs').mockResolvedValue(collection(runs)),
  };
}

const staleError = (code: string, message: string) => new ApiClientError(409, { code: code as never, message, details: {} }, 'request-1');

async function openRunsTab() {
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Rencana otomatis' }));
}

describe('scheduling planner', () => {
  beforeEach(() => {
    window.matchMedia = undefined as never;
  });
  afterEach(() => vi.restoreAllMocks());

  it('summarises the schedule and draws courts × tournament-local time, at each booking’s own length, day by day', async () => {
    mockPlanner();
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    expect(await screen.findByRole('heading', { name: 'Perencana jadwal' })).toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Ringkasan jadwal' });
    expect(within(summary).getByText('Revisi jadwal').nextSibling).toHaveTextContent('4');
    expect(within(summary).getByText('Terjadwal').nextSibling).toHaveTextContent('4 dari 5');
    expect(within(summary).getByText('Belum terjadwal').nextSibling).toHaveTextContent('1');
    expect(within(summary).getByText('Lapangan tersedia').nextSibling).toHaveTextContent('2 dari 3');
    expect(within(summary).getByText('Jadwal dikunci').nextSibling).toHaveTextContent('1');

    const board = screen.getByRole('region', { name: 'Papan jadwal saat ini' });
    expect(within(board).getByRole('region', { name: 'Lapangan 1' })).toBeInTheDocument();
    expect(within(board).getByRole('region', { name: 'Lapangan 3 (ditutup)' })).toBeInTheDocument();
    // 01:00Z reads 09.00 at the venue; the tie is three rubbers long and locked.
    const single = within(board).getByRole('button', { name: /^#1 · MS, Putaran 1 · Alpha vs Bravo, Lapangan 1, 09\.00–09\.30, 30 menit/ });
    const tie = within(board).getByRole('button', { name: /^#2 · BT, .*09\.00–10\.30, 90 menit, jadwal dikunci, beregu, 3 partai berurutan/ });
    expect(parseFloat(tie.style.height)).toBeGreaterThan(parseFloat(single.style.height) * 2.5);
    expect(within(board).getByRole('button', { name: /^#3 · MS.*Berlangsung/ })).toBeInTheDocument();
    expect(within(board).queryByRole('button', { name: /^#5/ })).not.toBeInTheDocument();
    // The second day of sessions has its own page.
    fireEvent.change(within(board).getByRole('combobox', { name: 'Hari' }), { target: { value: '2026-11-05' } });
    expect(within(board).getByRole('button', { name: /^#5 · MS.*09\.00–09\.30/ })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Pertandingan belum terjadwal' })).toHaveTextContent('#4 · MD');
  });

  it('shows the server’s refusal, not data, when the admin may not manage this tournament', async () => {
    vi.spyOn(adminApi.scheduling, 'board').mockRejectedValue(new ApiClientError(403, { code: 'FORBIDDEN', message: 'Peran Anda di komunitas ini tidak boleh melakukan aksi ini', details: {} }, 'request-1'));
    vi.spyOn(adminApi.scheduling, 'settings').mockRejectedValue(new ApiClientError(403, { code: 'FORBIDDEN', message: 'Peran Anda di komunitas ini tidak boleh melakukan aksi ini', details: {} }, 'request-1'));
    vi.spyOn(adminApi.scheduling, 'runs').mockResolvedValue(collection([]));
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    expect(await screen.findByText('Peran Anda di komunitas ini tidak boleh melakukan aksi ini')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Papan jadwal saat ini' })).not.toBeInTheDocument();
  });

  it('offers the same day as an accessible list (the default on small screens)', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width'), media: query })) as never;
    mockPlanner();
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    const table = await screen.findByRole('table', { name: /Papan jadwal saat ini/ });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByText('09.00–10.30')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Daftar' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Papan' }));
    expect(screen.getByTestId('schedule-grid')).toBeInTheDocument();
  });

  it('locks and unlocks from a match card, sends the revision it showed, and explains why a live match cannot move', async () => {
    const api = mockPlanner();
    const lock = vi.spyOn(adminApi.scheduling, 'lock').mockResolvedValue({ matchId: 'm1', scheduleLockedAt: '2026-11-03T11:00:00.000Z', scheduleLockedBy: 'admin-1', scheduleRevision: 5 });
    const unlock = vi.spyOn(adminApi.scheduling, 'unlock').mockResolvedValue({ matchId: 'm2', scheduleLockedAt: null, scheduleLockedBy: null, scheduleRevision: 5 });
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /^#1 · MS/ }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Ubah jadwal manual' })).toHaveAttribute('href', '/admin/matches/m1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kunci jadwal' }));
    await waitFor(() => expect(lock).toHaveBeenCalledWith(expect.anything(), 'm1', 4));
    await waitFor(() => expect(api.board).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(dialog, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: /^#2 · BT/ }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buka kunci jadwal' }));
    await waitFor(() => expect(unlock).toHaveBeenCalledWith(expect.anything(), 'm2', 4));
    fireEvent.keyDown(dialog, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: /^#3 · MS/ }));
    dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('sedang berlangsung: jadwalnya tidak bisa dipindah atau dikunci');
    expect(within(dialog).queryByRole('button', { name: /kunci/i })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('link', { name: 'Ubah jadwal manual' })).not.toBeInTheDocument();
  });

  it('saves rest and buffer with the revision guard, reloads on a stale revision, and never overwrites an edit in progress', async () => {
    const api = mockPlanner();
    const update = vi.spyOn(adminApi.scheduling, 'updateSettings').mockRejectedValueOnce(staleError('STALE_REVISION', 'Jadwal turnamen sudah diubah dari tempat lain. Muat ulang lalu coba lagi.'));
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Pengaturan' }));
    const rest = await screen.findByRole('spinbutton', { name: 'Istirahat minimal pemain (menit)' });
    fireEvent.change(rest, { target: { value: '30' } });
    // Someone else changes the rest meanwhile: the admin's 30 stays, with a notice.
    api.settings.mockResolvedValue(settingsAt(5, { minRestMinutes: 25 }));
    api.board.mockResolvedValue(boardAt(5));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan istirahat dan jeda' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), 'tournament-1', { minRestMinutes: 30, bufferMinutes: 5, expectedScheduleRevision: 4 }));
    expect(await screen.findByText(/Data terbaru sudah dimuat ulang/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Admin lain mengubah nilai ini menjadi istirahat 25 menit/)).toBeInTheDocument());
    expect(rest).toHaveValue(30);
    update.mockResolvedValueOnce(settingsAt(6, { minRestMinutes: 30 }));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan istirahat dan jeda' }));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.anything(), 'tournament-1', { minRestMinutes: 30, bufferMinutes: 5, expectedScheduleRevision: 5 }));
  });

  it('adds sessions and court closures in tournament-local time', async () => {
    mockPlanner();
    const createSession = vi.spyOn(adminApi.scheduling, 'createSession').mockResolvedValue(settingsAt(5));
    const createClosure = vi.spyOn(adminApi.scheduling, 'createClosure').mockResolvedValue(settingsAt(6));
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Pengaturan' }));
    const sessionForm = await screen.findByRole('form', { name: 'Tambah sesi' });
    fireEvent.change(within(sessionForm).getByLabelText('Nama sesi'), { target: { value: 'Hari 3' } });
    fireEvent.change(within(sessionForm).getByLabelText('Mulai'), { target: { value: '2026-11-06T08:00' } });
    fireEvent.change(within(sessionForm).getByLabelText('Selesai'), { target: { value: '2026-11-06T12:00' } });
    fireEvent.click(within(sessionForm).getByRole('button', { name: 'Tambah sesi' }));
    await waitFor(() => expect(createSession).toHaveBeenCalledWith(expect.anything(), 'tournament-1', { label: 'Hari 3', startsAt: '2026-11-06T00:00:00.000Z', endsAt: '2026-11-06T04:00:00.000Z', expectedScheduleRevision: 4 }));

    const closureForm = screen.getByRole('form', { name: 'Tambah penutupan lapangan' });
    fireEvent.change(within(closureForm).getByLabelText('Lapangan'), { target: { value: 'court-2' } });
    fireEvent.change(within(closureForm).getByLabelText('Alasan'), { target: { value: 'Lantai basah' } });
    fireEvent.change(within(closureForm).getByLabelText('Tutup mulai'), { target: { value: '2026-11-04T10:00' } });
    fireEvent.change(within(closureForm).getByLabelText('Tutup sampai'), { target: { value: '2026-11-04T11:00' } });
    fireEvent.click(within(closureForm).getByRole('button', { name: 'Tambah penutupan' }));
    await waitFor(() => expect(createClosure).toHaveBeenCalledWith(expect.anything(), 'court-2', { startsAt: '2026-11-04T02:00:00.000Z', endsAt: '2026-11-04T03:00:00.000Z', reason: 'Lantai basah', expectedScheduleRevision: expect.any(Number) }));
  });

  it('generates a draft once per click, with only supported parameters, and selects it', async () => {
    const api = mockPlanner();
    let resolve!: (value: Awaited<ReturnType<typeof adminApi.scheduling.generate>>) => void;
    const generate = vi.spyOn(adminApi.scheduling, 'generate').mockImplementation(() => new Promise((done) => { resolve = done; }));
    vi.spyOn(adminApi.scheduling, 'preview').mockResolvedValue(previewOf());
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await openRunsTab();
    fireEvent.change(await screen.findByLabelText('Seed'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Pertahankan jadwal yang sudah ada/ }));
    fireEvent.change(screen.getByLabelText('Bobot waktu tunggu pemain'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buat rencana' }));
    expect(await screen.findByRole('button', { name: 'Membuat rencana…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Membuat rencana…' }));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith(expect.anything(), 'tournament-1', { seed: 42, keepExistingBookings: true, maxIterations: 1500, provisionalParticipants: 'AVOID', weights: { participantWait: 5 }, expectedScheduleRevision: 4 });
    api.runs.mockResolvedValue(collection([run]));
    await act(async () => resolve({ ...run, assignments: [] }));
    expect(await screen.findByRole('heading', { name: 'Tinjau rencana' })).toBeInTheDocument();
  });

  it('previews a draft by classification, shows before and after, quality without claiming optimality, and filters', async () => {
    mockPlanner({ runs: [run] });
    vi.spyOn(adminApi.scheduling, 'preview').mockResolvedValue(previewOf());
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await openRunsTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Tinjau' }));
    const table = await screen.findByRole('table', { name: 'Perbandingan rencana dengan jadwal saat ini' });
    const moved = within(table).getByText('#1 · MS').closest('tr')!;
    expect(moved).toHaveTextContent('Dipindah');
    expect(moved).toHaveTextContent('Lapangan 1, Rab, 4 Nov 09.00');
    expect(moved).toHaveTextContent('Lapangan 2, Rab, 4 Nov 10.40');
    expect(screen.getByText(/lebih baik 100 poin dari susunan awal, tetapi tidak dijamin optimal/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dikunci (1)' }));
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('#2 · BT')).toBeInTheDocument();
    // The draft board marks moved bookings with where they were.
    expect(within(screen.getByRole('region', { name: 'Papan rencana' })).getByRole('note', { name: /^#1 · MS.*Dipindah.*sebelumnya Lapangan 1/ })).toBeInTheDocument();
  });

  it('separates blockers from warnings and says validation is advisory', async () => {
    mockPlanner({ runs: [run] });
    vi.spyOn(adminApi.scheduling, 'preview').mockResolvedValue(previewOf());
    vi.spyOn(adminApi.scheduling, 'validate').mockResolvedValue(validationOf({
      eligible: false, stale: true, summary: 'Rencana ini tidak bisa diterapkan: Jadwal turnamen sudah berubah.',
      blockers: [{ code: 'SCHEDULE_RUN_STALE', reason: 'REVISION_MOVED', message: 'Jadwal turnamen sudah berubah sejak rencana ini dibuat.', matchIds: [] }],
      warnings: [{ severity: 'WARNING', code: 'POTENTIAL_PARTICIPANT_CONFLICT', message: 'Pemain X mungkin lolos ke final.', matchIds: ['m4'] }],
      unresolvedMatchIds: ['m4'], participantCoverage: 'PARTIAL',
    }));
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await openRunsTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Tinjau' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Validasi dengan data terkini' }));
    expect(await screen.findByRole('region', { name: 'Penghalang' })).toHaveTextContent('sudah berubah sejak rencana ini dibuat');
    expect(screen.getByRole('region', { name: 'Peringatan' })).toHaveTextContent('mungkin lolos ke final');
    expect(screen.getByText(/Rencana ini usang/)).toBeInTheDocument();
    expect(screen.getAllByText(/Hasil ini hanya gambaran; saat diterapkan, server memeriksa ulang semuanya/).length).toBeGreaterThan(0);
    expect(screen.getByText(/bebas bentrok untuk mereka tidak dijamin/)).toBeInTheDocument();
  });

  it('applies only after a fresh check, requires acknowledgement when asked, sends the fresh revision, and confirms only after success', async () => {
    const api = mockPlanner({ runs: [run] });
    const preview = vi.spyOn(adminApi.scheduling, 'preview').mockResolvedValue(previewOf());
    let resolve!: (value: Awaited<ReturnType<typeof adminApi.scheduling.apply>>) => void;
    const apply = vi.spyOn(adminApi.scheduling, 'apply').mockImplementation(() => new Promise((done) => { resolve = done; }));
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await openRunsTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Tinjau' }));
    await screen.findByRole('heading', { name: 'Tinjau rencana' });
    // The dialog re-reads the run: now at revision 6, with an advisory that needs acknowledging.
    preview.mockResolvedValue(previewOf(validationOf({ currentScheduleRevision: 6, needsConfirmation: true, warnings: [{ severity: 'WARNING', code: 'POTENTIAL_PARTICIPANT_CONFLICT', message: 'Pemain X mungkin lolos.', matchIds: ['m4'] }] })));
    fireEvent.click(screen.getByRole('button', { name: 'Terapkan rencana…' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/akan dijadwalkan atau dipindah/)).toHaveTextContent('2 pertandingan');
    const confirm = within(dialog).getByRole('button', { name: 'Ya, terapkan' });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Saya memahami/ }));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(within(dialog).getByRole('button', { name: 'Menerapkan…' })).toBeDisabled();
    expect(within(dialog).queryByText(/Rencana diterapkan/)).not.toBeInTheDocument();
    expect(apply).toHaveBeenCalledWith(expect.anything(), 'run-1', { expectedScheduleRevision: 6, acknowledgeWarnings: true });
    const callsBefore = api.board.mock.calls.length;
    // The reload after success hangs: the dialog must still close as soon as the API has answered.
    api.board.mockImplementation(() => new Promise(() => undefined));
    await act(async () => resolve({ run: { ...run, status: 'APPLIED' }, previousScheduleRevision: 6, scheduleRevision: 7, changedMatchIds: ['m1', 'm4'], warnings: [], participantCoverage: 'COMPLETE' }));
    expect(await within(dialog).findByText('Rencana diterapkan: 2 pertandingan berubah. Revisi jadwal sekarang 7.')).toBeInTheDocument();
    expect(api.board.mock.calls.length).toBeGreaterThan(callsBefore);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('turns a stale apply into a clear error with a regenerate action, and keeps a partial draft unappliable', async () => {
    mockPlanner({ runs: [run] });
    const preview = vi.spyOn(adminApi.scheduling, 'preview').mockResolvedValue(previewOf());
    vi.spyOn(adminApi.scheduling, 'apply').mockRejectedValue(staleError('SCHEDULE_RUN_STALE', 'Data pertandingan berubah sejak rencana ini dibuat. Buat ulang rencana jadwal.'));
    const generate = vi.spyOn(adminApi.scheduling, 'generate').mockResolvedValue({ ...run, id: 'run-2', assignments: [] });
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await openRunsTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Tinjau' }));
    await screen.findByRole('heading', { name: 'Tinjau rencana' });
    fireEvent.click(screen.getByRole('button', { name: 'Terapkan rencana…' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Ya, terapkan' }));
    expect(await within(dialog).findByText(/Buat ulang rencana jadwal\./)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat ulang rencana' }));
    await waitFor(() => expect(generate).toHaveBeenCalledWith(expect.anything(), 'tournament-1', regenerateBody(run)));
    expect(regenerateBody(run)).toEqual({ seed: 7, keepExistingBookings: true, courtIds: ['court-1'], maxIterations: 1500, weights: { makespan: 10, participantWait: 3 }, provisionalParticipants: 'AVOID' });

    // A partial draft: the confirm button never enables, and the blocker says why.
    preview.mockResolvedValue(previewOf(validationOf({ eligible: false, summary: 'Rencana ini tidak bisa diterapkan: Rencana ini tidak lengkap.', blockers: [{ code: 'SCHEDULE_RUN_PARTIAL', reason: 'PARTIAL', message: 'Rencana ini tidak lengkap: 1 pertandingan belum mendapat jadwal.', matchIds: ['m4'] }] })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(await screen.findByRole('button', { name: 'Terapkan rencana…' }));
    dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('region', { name: 'Penghalang' })).toHaveTextContent('tidak lengkap');
    expect(within(dialog).getByRole('button', { name: 'Ya, terapkan' })).toBeDisabled();
  });

  it('discards with a confirmation that says published bookings stay, and reports an already-applied run', async () => {
    mockPlanner({ runs: [run] });
    vi.spyOn(adminApi.scheduling, 'preview').mockResolvedValue(previewOf());
    const discard = vi.spyOn(adminApi.scheduling, 'discard').mockRejectedValueOnce(staleError('SCHEDULE_RUN_APPLIED', 'Rencana jadwal ini sudah diterapkan dan tidak bisa diubah lagi.')).mockResolvedValueOnce({ ...run, status: 'DISCARDED' });
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await openRunsTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Tinjau' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Buang rencana…' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('tidak mengubah jadwal yang sudah terbit');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, buang' }));
    expect(await within(dialog).findByText('Rencana jadwal ini sudah diterapkan dan tidak bisa diubah lagi.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, buang' }));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('subscribes to the tournament, reloads in place on an event, and flags a change made by another admin', async () => {
    const api = mockPlanner();
    renderAsAdmin(<PlannerView tournamentId="tournament-1" />);
    await screen.findByRole('heading', { name: 'Perencana jadwal' });
    expect(realtime.subscription).toEqual({ scope: 'TOURNAMENT', id: 'tournament-1' });
    api.board.mockResolvedValue(boardAt(9));
    api.settings.mockResolvedValue(settingsAt(9));
    await act(async () => realtime.invalidate());
    expect(await screen.findByRole('alert')).toHaveTextContent('Jadwal diubah di tempat lain (revisi 4 → 9)');
    // No skeleton flash: the board stayed on screen while reloading.
    expect(screen.getByRole('region', { name: 'Papan jadwal saat ini' })).toBeInTheDocument();
    // Realtime is not guaranteed: returning to the window reloads too.
    const calls = api.board.mock.calls.length;
    await act(async () => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(api.board.mock.calls.length).toBe(calls + 1));
  });
});

describe('tournament-local time', () => {
  it('reads and writes wall-clock time in the tournament zone, not the browser zone', () => {
    expect(zonedLocalToIso('2026-11-04T09:00', 'Asia/Jakarta')).toBe('2026-11-04T02:00:00.000Z');
    expect(zonedLocalToIso('2026-11-04T09:00', 'Asia/Makassar')).toBe('2026-11-04T01:00:00.000Z');
    expect(isoToZonedLocal('2026-11-04T02:00:00.000Z', 'Asia/Jakarta')).toBe('2026-11-04T09:00');
    // Across a daylight-saving change (Europe/Amsterdam, 26 Oct 2025 03:00 → 02:00).
    expect(zonedLocalToIso('2025-10-26T12:00', 'Europe/Amsterdam')).toBe('2025-10-26T11:00:00.000Z');
    expect(zonedLocalToIso('2025-10-25T12:00', 'Europe/Amsterdam')).toBe('2025-10-25T10:00:00.000Z');
    expect(zonedLocalToIso('not a time', 'Asia/Jakarta')).toBeNull();
  });
});
