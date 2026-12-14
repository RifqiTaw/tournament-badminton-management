import type { AdminStage, AdminTeam, TournamentConfiguration } from '@tournament/contracts';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CategoryDetailView } from '@/components/admin/category-detail-view';
import { ConfigurationEditor } from '@/components/admin/configuration-editor';
import { StagesWorkspace } from '@/components/admin/stages-workspace';
import { AuthProvider } from '@/components/auth/auth-provider';
import { RealtimeProvider } from '@/components/realtime/realtime-provider';
import { ToastProvider } from '@/components/ui/toast';
import { adminApi } from '@/lib/api/admin';
import { ApiClient, ApiClientError } from '@/lib/api/client';

import { adminCommunity, adminUser, category, collection, configuration, renderAsAdmin } from './admin-support';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: navigation.replace, refresh: vi.fn() }),
  usePathname: () => '/admin/categories/category-1',
  useSearchParams: () => new URLSearchParams(),
}));

// Lets a test fire the realtime "category changed" event that every open tab reacts to.
const realtime = vi.hoisted(() => ({ invalidators: [] as Array<() => void> }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (_subscription: unknown, invalidate: () => void) => { realtime.invalidators.push(invalidate); },
}));

const api = new ApiClient({ baseUrl: '/api/v1' });
const member = { id: 'player-1', fullName: 'A', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };
const alpha: AdminTeam = { id: 'team-a', categoryId: category.id, displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player: member }], roster: null, withdrawnAt: null, withdrawalReason: null, registrationId: null };
const bravo: AdminTeam = { ...alpha, id: 'team-b', displayName: 'Bravo', seed: 2 };

function renderWithToasts(ui: React.ReactElement) {
  return render(<ToastProvider><AuthProvider initialSession={{ accessToken: 'token', user: adminUser, communities: [adminCommunity], assignments: [] }}><RealtimeProvider>{ui}</RealtimeProvider></AuthProvider></ToastProvider>);
}

describe('category workspace UX', () => {
  beforeEach(() => { realtime.invalidators.length = 0; navigation.replace.mockReset(); });
  afterEach(() => vi.restoreAllMocks());

  it('stays on the active tab when the category reloads after a change', async () => {
    const get = vi.spyOn(adminApi.categories, 'get').mockResolvedValue(category);
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<CategoryDetailView categoryId={category.id} />);
    const stagesTab = await screen.findByRole('tab', { name: 'Babak & undian' });
    fireEvent.mouseDown(stagesTab);
    expect(await screen.findByText('Belum ada rencana babak')).toBeInTheDocument();
    expect(navigation.replace).toHaveBeenCalledWith('/admin/categories/category-1?tab=stages', { scroll: false });

    const loadsBefore = get.mock.calls.length;
    for (const invalidate of realtime.invalidators) invalidate();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(loadsBefore));
    await waitFor(() => expect(screen.queryByText('Memuat kategori…')).not.toBeInTheDocument());
    expect(screen.getByRole('tab', { name: 'Babak & undian' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Belum ada rencana babak')).toBeInTheDocument();
  });

  it('flags a category whose format was never chosen and points to the format tab', async () => {
    vi.spyOn(adminApi.categories, 'get').mockResolvedValue({ ...category, formatChosen: false });
    renderAsAdmin(<CategoryDetailView categoryId={category.id} />);
    expect(await screen.findAllByText('Format belum dipilih')).not.toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Pilih format' }));
    expect(navigation.replace).toHaveBeenCalledWith('/admin/categories/category-1?tab=configuration', { scroll: false });
  });

  it('asks a team category for its susunan partai and saves it from the format tab', async () => {
    const team = { ...category, competitionMode: 'TEAM' as const, rosterSize: 4, teamMatchFormat: 'NORMAL' as const, tieRubbers: null };
    vi.spyOn(adminApi.categories, 'get').mockResolvedValue(team);
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    const update = vi.spyOn(adminApi.categories, 'update').mockResolvedValue(team);
    renderAsAdmin(<CategoryDetailView categoryId={category.id} />);
    expect(await screen.findByText(/Susunan partai belum diisi/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Atur sekarang' }));
    fireEvent.change(await screen.findByLabelText('Partai 3'), { target: { value: 'DOUBLES:MIXED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan susunan partai' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), category.id, {
      tieRubbers: [{ discipline: 'SINGLES' }, { discipline: 'DOUBLES' }, { discipline: 'DOUBLES', gender: 'MIXED' }],
    }));
  });

  it('makes the organiser pick a format before saving an imported category', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockImplementation(async (_api, _id, body) => body);
    renderWithToasts(<ConfigurationEditor api={api} category={{ ...category, formatChosen: false }} />);

    expect(await screen.findByText('Format belum dipilih')).toBeInTheDocument();
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
    // Nothing but the picker is shown until a format is chosen.
    expect(screen.queryByLabelText('Poin untuk menang')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan pengaturan' })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /Fase grup saja/ }));
    expect(screen.getByLabelText('Jumlah grup')).toBeInTheDocument();
    expect(screen.queryByText('Kualifikasi')).not.toBeInTheDocument();
    expect(screen.queryByText('Sistem gugur')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan pengaturan' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({
      format: 'GROUP_KNOCKOUT',
      groupStage: expect.objectContaining({ enabled: true }),
      knockout: expect.objectContaining({ enabled: false }),
    })));
    // Announced once, as a toast — not repeated inline.
    expect(await screen.findAllByText('Pengaturan disimpan.')).toHaveLength(1);
    expect(screen.queryByText('Format belum dipilih')).not.toBeInTheDocument();
  });

  it('switches to knockout only: group rules disappear and seeding no longer crosses groups', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockImplementation(async (_api, _id, body) => body);
    renderWithToasts(<ConfigurationEditor api={api} category={category} />);
    expect(await screen.findByRole('radio', { name: /Fase grup \+ sistem gugur/ })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: /Sistem gugur saja/ }));
    expect(screen.queryByText('Fase grup')).not.toBeInTheDocument();
    expect(screen.queryByText('Kualifikasi')).not.toBeInTheDocument();
    expect(screen.queryByText('Undian grup')).not.toBeInTheDocument();
    expect(screen.getByText('Sistem gugur')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan pengaturan' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({
      format: 'SINGLE_ELIMINATION',
      groupStage: expect.objectContaining({ enabled: false }),
      knockout: expect.objectContaining({ enabled: true, seedingStrategy: 'STANDARD_SEEDED' }),
    })));
  });

  it('shows a saved knockout-only category with its format selected and locks the format once play starts', async () => {
    const singleElimination: TournamentConfiguration = { ...configuration, format: 'SINGLE_ELIMINATION', groupStage: { ...configuration.groupStage, enabled: false } };
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(singleElimination);
    renderAsAdmin(<ConfigurationEditor api={api} category={{ ...category, format: 'SINGLE_ELIMINATION', configurationLockedSections: ['knockout'] }} />);
    expect(await screen.findByRole('radio', { name: /Sistem gugur saja/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Fase grup saja/ })).toBeDisabled();
    expect(screen.getByText('Format tidak bisa diubah karena babak sudah dimulai.')).toBeInTheDocument();
  });

  it('refuses to plan stages until a format is chosen', async () => {
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    const createPlan = vi.spyOn(adminApi.stages, 'createPlan');
    renderAsAdmin(<StagesWorkspace api={api} category={{ ...category, formatChosen: false }} />);
    expect(await screen.findByText('Pilih format dulu')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka Format & aturan' })).toHaveAttribute('href', '?tab=configuration');
    expect(screen.queryByRole('button', { name: 'Buat rencana babak' })).not.toBeInTheDocument();
    expect(createPlan).not.toHaveBeenCalled();
  });

  it('places labelled qualifiers into the bracket by hand and generates exactly that bracket', async () => {
    const groupStage: AdminStage = { id: 'stage-g', categoryId: category.id, sequence: 1, name: 'Fase Grup', type: 'GROUP', status: 'COMPLETED', activatedAt: null, completedAt: null, configSnapshot: configuration };
    const knockout: AdminStage = { ...groupStage, id: 'stage-k', sequence: 2, name: 'Sistem Gugur', type: 'KNOCKOUT', status: 'ACTIVE' };
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([groupStage, knockout]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([alpha, bravo]));
    vi.spyOn(adminApi.stages, 'groups').mockResolvedValue(collection([
      { id: 'group-a', stageId: 'stage-g', name: 'Grup A', displayOrder: 0, status: 'COMPLETED', memberships: [] },
      { id: 'group-b', stageId: 'stage-g', name: 'Grup B', displayOrder: 1, status: 'COMPLETED', memberships: [] },
    ]));
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.competition, 'bracket').mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'Bagan tidak ditemukan' }, 'request-1'));
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'RESOLVED', warnings: [], qualifiers: [
      { teamId: alpha.id, groupId: 'group-a', groupRank: 1, seed: 1, viaBestThird: false },
      { teamId: bravo.id, groupId: 'group-b', groupRank: 2, seed: 2, viaBestThird: false },
    ] });
    const preview = vi.spyOn(adminApi.stages, 'previewBracket').mockResolvedValue({ size: 2, roundCount: 1, byeCount: 0, warnings: [], firstRoundPairings: [{ slotIndexA: 1, slotIndexB: 2, teamIdA: alpha.id, teamIdB: bravo.id }] });
    const generate = vi.spyOn(adminApi.stages, 'generateBracket').mockResolvedValue({} as Awaited<ReturnType<typeof adminApi.stages.generateBracket>>);
    renderAsAdmin(<StagesWorkspace api={api} category={category} />);

    expect(await screen.findByText('Juara · Grup A')).toBeInTheDocument();
    expect(screen.getByText('Runner-up · Grup B')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Otomatis (aturan unggulan)' }));
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith(expect.anything(), knockout.id, expect.objectContaining({ seedingStrategy: 'CROSS_GROUP' })));
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Posisi 1' })).getByText('Alpha')).toBeInTheDocument());

    // Moving Bravo onto Alpha's slot swaps the two.
    fireEvent.change(screen.getByLabelText('Posisi untuk Bravo'), { target: { value: '1' } });
    expect(within(screen.getByRole('group', { name: 'Posisi 1' })).getByText('Bravo')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Posisi 2' })).getByText('Alpha')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Buat bagan' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(generate).toHaveBeenCalledWith(expect.anything(), knockout.id, { seedingStrategy: 'MANUAL', manualPlacement: { 1: bravo.id, 2: alpha.id } }));
  });
});

describe('standings and courts empty states', () => {
  afterEach(() => vi.restoreAllMocks());

  it('explains that standings appear only after the group stage is activated', async () => {
    const { StandingsQualification } = await import('@/components/admin/standings-qualification');
    vi.spyOn(adminApi.competition, 'standings').mockResolvedValue({ categoryId: category.id, computedAt: null, tables: [] });
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'BLOCKED', reason: 'GROUP_INCOMPLETE', message: 'Groups are not complete' } as never);
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<StandingsQualification api={api} categoryId={category.id} />);
    expect(await screen.findByText('Belum ada klasemen')).toBeInTheDocument();
    expect(screen.queryByText('Kualifikasi')).not.toBeInTheDocument();
  });

  it('shows the load error instead of spinning forever', async () => {
    const { StandingsQualification } = await import('@/components/admin/standings-qualification');
    vi.spyOn(adminApi.competition, 'standings').mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'Kategori tidak ditemukan' } as never, 'req-1'));
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'BLOCKED', reason: 'GROUP_INCOMPLETE', message: 'x' } as never);
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<StandingsQualification api={api} categoryId={category.id} />);
    expect(await screen.findByText(/Kategori tidak ditemukan/)).toBeInTheDocument();
  });

  it('names the court field when the name is blank and only enables Add once it is filled', async () => {
    const { CourtsView } = await import('@/components/admin/courts-view');
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([]));
    const create = vi.spyOn(adminApi.courts, 'create').mockResolvedValue({ id: 'court-1', tournamentId: 't1', name: 'Lapangan 1', displayOrder: 0, status: 'AVAILABLE' } as never);
    renderAsAdmin(<CourtsView tournamentId="t1" />);
    const add = await screen.findByRole('button', { name: /Tambah lapangan/ });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nama lapangan'), { target: { value: '   ' } });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nama lapangan'), { target: { value: ' Lapangan 1 ' } });
    fireEvent.click(add);
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.anything(), 't1', { name: 'Lapangan 1', displayOrder: 0 }));
    expect(await screen.findByText('Lapangan 1')).toBeInTheDocument();
  });
});

describe('imported (PBSI) categories', () => {
  afterEach(() => vi.restoreAllMocks());

  it('only offers scoring and rules per PBSI round, and saves them without a format choice', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockImplementation(async (_api, _id, body) => body);
    renderWithToasts(<ConfigurationEditor api={api} category={{ ...category, formatChosen: false, scheduleSource: 'IMPORT', configurationLockedSections: ['groupStage', 'qualification', 'knockout', 'draw'] }} />);

    expect(await screen.findByText('Kategori ini memakai jadwal impor PBSI')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Format pertandingan' })).not.toBeInTheDocument();
    expect(screen.queryByText('Fase grup')).not.toBeInTheDocument();
    expect(screen.queryByText('Klasemen dan penentu peringkat')).not.toBeInTheDocument();
    expect(screen.queryByText('Format belum dipilih')).not.toBeInTheDocument();
    expect(screen.getByText('Penilaian')).toBeInTheDocument();

    // A new round starts from the final; the semifinal can be chosen too.
    fireEvent.click(screen.getByRole('button', { name: 'Tambah babak' }));
    const round = screen.getByLabelText('Babak') as HTMLSelectElement;
    expect(round.value).toBe('107');
    expect(within(round).getByRole('option', { name: 'Semifinal' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Timpa best of' }));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan pengaturan' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({
      knockout: expect.objectContaining({ roundOverrides: [{ roundNumber: 107, bestOf: configuration.scoring.bestOf }] }),
    })));
  });

  it('flags per-round rules saved under bracket numbers (set before the import) and moves them onto the PBSI rounds', async () => {
    // Saved as 1–5 before the import: 32 besar to final, 30 then 42 points.
    const legacy = [1, 2, 3, 4, 5].map((roundNumber) => ({ roundNumber, bestOf: 1, pointsToWin: roundNumber <= 3 ? 30 : 42, winBy: 1, maxPoints: roundNumber <= 3 ? 30 : 42 }));
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue({ ...configuration, knockout: { ...configuration.knockout, roundOverrides: legacy } });
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockImplementation(async (_api, _id, body) => body);
    renderWithToasts(<ConfigurationEditor api={api} category={{ ...category, formatChosen: false, scheduleSource: 'IMPORT', configurationLockedSections: ['groupStage', 'qualification', 'knockout', 'draw'] }} />);

    const alert = await screen.findByText('5 aturan belum berlaku untuk jadwal impor');
    const box = alert.closest('[role="alert"]') as HTMLElement;
    expect(box).toHaveTextContent('Babak 1 → 32 besar, Babak 2 → 16 besar, Babak 3 → Perempat final, Babak 4 → Semifinal, Babak 5 → Final & perebutan juara 3');
    fireEvent.click(within(box).getByRole('button', { name: 'Sesuaikan ke babak impor' }));
    expect(screen.queryByText('5 aturan belum berlaku untuk jadwal impor')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan pengaturan' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({
      knockout: expect.objectContaining({ roundOverrides: legacy.map((row) => ({ ...row, roundNumber: row.roundNumber + 102 })) }),
    })));
  });
});

describe('moving per-round rules onto imported rounds', () => {
  it('counts back from the final, keeps rules already on imported rounds, and drops what falls before the first', async () => {
    const { toImportedRounds, legacyRoundOverrides } = await import('@/lib/imported-rounds');
    // 16 besar to final (Grade E): 1–4 → 104–107.
    expect(toImportedRounds([1, 2, 3, 4].map((roundNumber) => ({ roundNumber, pointsToWin: 30 }))).map((row) => row.roundNumber)).toEqual([104, 105, 106, 107]);
    // A rule already on the final wins over the moved one; nothing moves below 101.
    expect(toImportedRounds([{ roundNumber: 107, pointsToWin: 42 }, { roundNumber: 2, pointsToWin: 21 }, { roundNumber: 1, pointsToWin: 30 }])).toEqual([
      { roundNumber: 106, pointsToWin: 30 },
      { roundNumber: 107, pointsToWin: 42 },
    ]);
    expect(legacyRoundOverrides([{ roundNumber: 103 }, { roundNumber: 107 }])).toEqual([]);
    expect(toImportedRounds([{ roundNumber: 103, pointsToWin: 30 }])).toEqual([{ roundNumber: 103, pointsToWin: 30 }]);
  });
});
