import type { AdminStage, AdminTeam, PlayerDirectorySummary, Registration, RegistrationPlayerSnapshot, TeamMemberPlayer } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BracketAdminView } from '@/components/admin/bracket-admin-view';
import { CategoriesView } from '@/components/admin/categories-view';
import { ConfigurationEditor } from '@/components/admin/configuration-editor';
import { RegistrationsTeams } from '@/components/admin/registrations-teams';
import { StagesWorkspace } from '@/components/admin/stages-workspace';
import { StandingsQualification } from '@/components/admin/standings-qualification';
import { adminApi } from '@/lib/api/admin';

import { SINGLE_MATCH, category, collection, configuration, renderAsAdmin, tournament } from './admin-support';

const player: TeamMemberPlayer = { id: 'player-1', fullName: 'Player One', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };
const directoryPlayer: PlayerDirectorySummary = { id: 'player-1', fullName: 'Player One', displayName: null, gradeLabel: 'C2', gradeScheme: null, club: { id: null, name: 'PB Bedahulu' }, city: 'Denpasar', country: null, isManagedByActingCommunity: false };
const snapshot: RegistrationPlayerSnapshot = { schemaVersion: 1, source: 'REGISTRATION', capturedAt: '2026-09-24T10:00:00.000Z', playerId: 'player-1', fullName: 'Player One', displayName: null, gradeLabel: 'C2', gradeScheme: null, club: { id: null, name: 'PB Bedahulu' }, city: 'Denpasar', country: null };
const teamA: AdminTeam = { id: 'team-a', categoryId: category.id, displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player }], roster: null, withdrawnAt: null, withdrawalReason: null, registrationId: 'registration-1' };
const teamB: AdminTeam = { ...teamA, id: 'team-b', displayName: 'Bravo', seed: 2, registrationId: 'registration-2', members: [{ position: 1, player: { ...player, id: 'player-2', fullName: 'Player Two' } }] };

describe('admin category workflows', () => {
  afterEach(() => vi.restoreAllMocks());

  it('creates a category, defaulting competition mode to INDIVIDUAL unless beregu is chosen (Phase 12.2/12.3)', async () => {
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([]));
    const create = vi.spyOn(adminApi.categories, 'create').mockResolvedValue({ ...category, competitionMode: 'TEAM', rosterSize: 4 });
    renderAsAdmin(<CategoriesView tournamentId={tournament.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Kategori baru' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nama'), { target: { value: 'Beregu Campuran' } });
    fireEvent.change(within(dialog).getByLabelText('Mode kompetisi'), { target: { value: 'TEAM' } });
    expect(within(dialog).getByText(/Beregu mendaftar lewat skuad tim/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Minimal pemain per tim')).toHaveValue(4);
    fireEvent.change(within(dialog).getByLabelText('Maksimal pemain per tim'), { target: { value: '8' } });
    fireEvent.change(within(dialog).getByLabelText('Jumlah partai'), { target: { value: '5' } });
    fireEvent.change(within(dialog).getByLabelText('Partai 2'), { target: { value: 'SINGLES:FEMALE' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat kategori' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.anything(), tournament.id, expect.objectContaining({
      competitionMode: 'TEAM',
      rosterSize: 4,
      rosterMaxSize: 8,
      tieRubbers: [
        { discipline: 'SINGLES' },
        { discipline: 'SINGLES', gender: 'FEMALE' },
        { discipline: 'SINGLES' },
        { discipline: 'DOUBLES' },
        { discipline: 'DOUBLES' },
      ],
    })));
  });

  it('asks for the competition mode before the kind, and only asks for the kind when it is individual', async () => {
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<CategoriesView tournamentId={tournament.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Kategori baru' }));
    const dialog = await screen.findByRole('dialog');
    const mode = within(dialog).getByLabelText('Mode kompetisi');
    const kind = within(dialog).getByLabelText('Jenis');
    expect(mode.compareDocumentPosition(kind) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(dialog).getByText('Satu tim adalah satu pemain.')).toBeInTheDocument();
    fireEvent.change(kind, { target: { value: 'DOUBLES' } });
    expect(within(dialog).getByText('Satu tim adalah satu pasangan (2 pemain).')).toBeInTheDocument();
    fireEvent.change(mode, { target: { value: 'TEAM' } });
    expect(within(dialog).queryByLabelText('Jenis')).not.toBeInTheDocument();
  });

  it('labels a team category "Beregu" instead of singles or doubles', async () => {
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([
      { ...category, id: 'team-cat', name: 'Beregu Putra', competitionMode: 'TEAM', discipline: 'SINGLES', rosterSize: 4 },
    ]));
    renderAsAdmin(<CategoriesView tournamentId={tournament.id} />);
    expect(await screen.findByText('Beregu Putra')).toBeInTheDocument();
    expect(screen.getAllByText(/Beregu/).length).toBeGreaterThan(1);
    expect(screen.queryByText(/^Tunggal/)).not.toBeInTheDocument();
  });

  it('edits and saves a contract-valid category configuration', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockResolvedValue({ ...configuration, version: 2, scoring: { ...configuration.scoring, pointsToWin: 15 } });
    renderAsAdmin(<ConfigurationEditor api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);
    fireEvent.change(await screen.findByLabelText('Poin untuk menang'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan pengaturan' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({ scoring: expect.objectContaining({ pointsToWin: 15 }) })));
  });

  it('keeps locked configuration sections disabled until audited override is enabled', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    renderAsAdmin(<ConfigurationEditor api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={{ ...category, configurationLockedSections: ['scoring'] }} />);
    expect(await screen.findByLabelText('Poin untuk menang')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Ubah paksa (dicatat di log)'));
    expect(screen.getByLabelText('Poin untuk menang')).toBeEnabled();
    expect(screen.getByLabelText('Alasan perubahan paksa')).toBeInTheDocument();
  });

  it('adds a player registration and can confirm it into a team', async () => {
    // Player Zero already holds a pending registration, so only Player One may be picked.
    const registered: RegistrationPlayerSnapshot = { ...snapshot, playerId: 'player-0', fullName: 'Player Zero' };
    const registration: Registration = { id: 'registration-1', categoryId: category.id, status: 'PENDING', players: [registered], teamId: null, paymentStatus: 'UNPAID', notes: null, submittedAt: '2026-09-24T10:00:00.000Z', decidedAt: null, decidedBy: null, importedFrom: null };
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const search = vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([directoryPlayer, { ...directoryPlayer, id: 'player-0', fullName: 'Player Zero' }]));
    vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([registration]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    const create = vi.spyOn(adminApi.registrations, 'create').mockResolvedValue({ ...registration, id: 'registration-2' });
    const confirm = vi.spyOn(adminApi.registrations, 'confirm').mockResolvedValue({ ...registration, status: 'CONFIRMED', teamId: 'team-a' });
    renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);
    expect(await screen.findByText('Player Zero · C2 · PB Bedahulu')).toBeInTheDocument();
    // Like a normal select: closed, and nothing is fetched, until it is clicked.
    expect(screen.queryByRole('listbox', { name: 'Pilihan pemain 1' })).not.toBeInTheDocument();
    expect(search).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pilih pemain 1…' }));
    // Opened, it searches the directory as the tournament's organising community.
    const options = await screen.findByRole('listbox', { name: 'Pilihan pemain 1' });
    expect(search).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ communityId: tournament.communityId }));
    fireEvent.change(screen.getByLabelText('Cari pemain 1'), { target: { value: 'player' } });
    await waitFor(() => expect(search).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ q: 'player' })));
    expect(within(options).queryByRole('button', { name: /Player Zero/ })).not.toBeInTheDocument();
    expect(screen.getByText('1 pemain disembunyikan karena sudah terdaftar di kategori ini.')).toBeInTheDocument();
    fireEvent.click(within(options).getByRole('button', { name: /Player One · C2/ }));
    expect(screen.queryByRole('listbox', { name: 'Pilihan pemain 1' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah pendaftaran' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({ playerOneId: 'player-1' })));
    fireEvent.click(screen.getAllByRole('button', { name: 'Konfirmasi' })[0]!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
  });

  it('replaces a partner in the same team, with a required reason ("Ganti pemain")', async () => {
    const wayan: TeamMemberPlayer = { ...player, id: 'player-wayan', fullName: 'Wayan S' };
    const dwi: TeamMemberPlayer = { ...player, id: 'player-dwi', fullName: 'Dwi Ajeng' };
    const pair: AdminTeam = { ...teamA, displayName: 'Wayan S / Dwi Ajeng', members: [{ position: 1, player: wayan }, { position: 2, player: dwi }] };
    const vivi: PlayerDirectorySummary = { ...directoryPlayer, id: 'player-vivi', fullName: 'Vivi Novianti', gradeLabel: null, club: null, city: null };
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([pair]));
    vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([vivi]));
    const replace = vi.spyOn(adminApi.teams, 'replacePlayers').mockResolvedValue({ ...pair, displayName: 'Wayan S / Vivi Novianti' });
    renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Ganti pemain' }));
    const panel = screen.getByRole('region', { name: 'Ganti pemain Wayan S / Dwi Ajeng' });
    // Starts from the current pair; nothing to save until a player changes and a reason is given.
    expect(within(panel).getByLabelText('Pemain 1 dipilih')).toHaveTextContent('Wayan S');
    expect(within(panel).getByLabelText('Pemain 2 dipilih')).toHaveTextContent('Dwi Ajeng');
    expect(within(panel).getByRole('button', { name: 'Simpan pemain' })).toBeDisabled();
    expect(panel).toHaveTextContent('Tim tetap sama: jadwal, hasil pertandingan, dan posisinya di klasemen tidak berubah.');

    fireEvent.click(within(within(panel).getByLabelText('Pemain 2 dipilih')).getByRole('button', { name: 'Ganti' }));
    fireEvent.click(await within(panel).findByRole('button', { name: /Vivi Novianti/ }));
    expect(within(panel).getByRole('button', { name: 'Simpan pemain' })).toBeDisabled();
    fireEvent.change(within(panel).getByLabelText('Alasan ganti pemain'), { target: { value: 'Vivi yang bermain sejak Group 8 #2' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Simpan pemain' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.anything(), pair.id, { playerIds: ['player-wayan', 'player-vivi'], reason: 'Vivi yang bermain sejak Group 8 #2' }));
  });

  describe('withdrawing a team', () => {
    const plan = { teamId: teamA.id, matchesToWalkover: [], matchesLeftUnchanged: [], matchesVoided: [], warnings: [] };

    async function openWithdrawDialog(teamCategory = category) {
      vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
      vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([]));
      vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA]));
      const withdraw = vi.spyOn(adminApi.teams, 'withdraw').mockResolvedValue(plan);
      renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={teamCategory} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Undurkan' }));
      return { withdraw, dialog: await screen.findByRole('dialog') };
    }

    it('keeps group results unless the admin ticks the BWF option', async () => {
      const { withdraw, dialog } = await openWithdrawDialog();
      const option = within(dialog).getByRole('checkbox', { name: /Hapus semua hasil pertandingan grup/ });
      expect(option).not.toBeChecked();
      fireEvent.change(within(dialog).getByLabelText('Alasan'), { target: { value: 'Cedera' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, lanjutkan' }));
      await waitFor(() => expect(withdraw).toHaveBeenCalledWith(expect.anything(), teamA.id, 'Cedera', false, 'KEEP'));
    });

    it('removes the group results when the option is ticked', async () => {
      const { withdraw, dialog } = await openWithdrawDialog();
      fireEvent.click(within(dialog).getByRole('checkbox', { name: /Hapus semua hasil pertandingan grup/ }));
      fireEvent.change(within(dialog).getByLabelText('Alasan'), { target: { value: 'Cedera' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Ya, lanjutkan' }));
      await waitFor(() => expect(withdraw).toHaveBeenCalledWith(expect.anything(), teamA.id, 'Cedera', false, 'VOID'));
    });

    it('offers no such option when the category has no group stage', async () => {
      const knockoutOnly = { ...category, configuration: { ...category.configuration, groupStage: { ...category.configuration.groupStage, enabled: false } } };
      const { dialog } = await openWithdrawDialog(knockoutOnly);
      expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    });
  });

  it('registers a squad directly for a TEAM category (Phase 12.3)', async () => {
    const teamCategory = { ...category, competitionMode: 'TEAM' as const, rosterSize: 2 };
    const directoryPlayerTwo: PlayerDirectorySummary = { ...directoryPlayer, id: 'player-2', fullName: 'Player Two' };
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const search = vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([directoryPlayer, directoryPlayerTwo]));
    vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    const createRoster = vi.spyOn(adminApi.teams, 'createRoster').mockResolvedValue({ ...teamA, roster: [{ position: 1, player }] });
    renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={teamCategory} />);
    expect(await screen.findByText(/Kategori ini beregu/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nama skuad'), { target: { value: 'Garuda A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pilih pemain 1…' }));
    const optionsOne = await screen.findByRole('listbox', { name: 'Pilihan pemain 1' });
    fireEvent.click(within(optionsOne).getByRole('button', { name: /Player One/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Pilih pemain 2…' }));
    const optionsTwo = await screen.findByRole('listbox', { name: 'Pilihan pemain 2' });
    fireEvent.click(within(optionsTwo).getByRole('button', { name: /Player Two/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Daftarkan skuad' }));
    await waitFor(() => expect(createRoster).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({ displayName: 'Garuda A', playerIds: ['player-1', 'player-2'] })));
    expect(search).toHaveBeenCalled();
  });

  it('adds places up to the squad maximum and fills in a missing gender from the squad list', async () => {
    const teamCategory = { ...category, competitionMode: 'TEAM' as const, rosterSize: 2, rosterMaxSize: 3, teamMatchFormat: 'NORMAL' as const, tieRubbers: [{ discipline: 'DOUBLES' as const, gender: 'MIXED' as const }] };
    const squad: AdminTeam = { ...teamA, members: [], registrationId: null, roster: [{ position: 1, player, gender: 'MALE' }, { position: 2, player: { ...player, id: 'player-2', fullName: 'Player Two' }, gender: null }] };
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([squad]));
    const saveProfile = vi.spyOn(adminApi.players, 'saveProfile').mockResolvedValue({ communityId: tournament.communityId, playerId: 'player-2', contactEmail: null, contactPhone: null, birthDate: null, gender: 'FEMALE', notes: null, updatedAt: null });
    renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={teamCategory} />);

    expect(await screen.findByText(/tiap tim berisi 2 sampai 3 pemain/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah pemain' }));
    expect(screen.getByRole('button', { name: 'Pilih pemain 3…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tambah pemain' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hapus pemain 3' }));
    expect(screen.queryByRole('button', { name: 'Pilih pemain 3…' })).not.toBeInTheDocument();

    expect(screen.getByText(/1 putra · 0 putri · 1 belum diisi/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Jenis kelamin Player Two'), { target: { value: 'FEMALE' } });
    await waitFor(() => expect(saveProfile).toHaveBeenCalledWith(expect.anything(), tournament.communityId, 'player-2', { gender: 'FEMALE' }));
  });

  it('lays a random draw on the board, lets it be adjusted, and activates exactly the board', async () => {
    const stage: AdminStage = { id: 'stage-1', categoryId: category.id, sequence: 1, name: 'Groups', type: 'GROUP', status: 'PENDING', activatedAt: null, completedAt: null, configSnapshot: null };
    const draw = { seed: 42, groups: [{ name: 'A', displayOrder: 0, members: [{ teamId: teamA.id, position: 1, assignmentMethod: 'SEEDED' as const }] }, { name: 'B', displayOrder: 1, members: [{ teamId: teamB.id, position: 1, assignmentMethod: 'RANDOM' as const }] }], warnings: [] };
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([stage]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA, teamB]));
    vi.spyOn(adminApi.stages, 'groups').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([]));
    const preview = vi.spyOn(adminApi.stages, 'previewDraw').mockResolvedValue(draw);
    const activate = vi.spyOn(adminApi.stages, 'activate').mockResolvedValue({ stage: { ...stage, status: 'ACTIVE', configSnapshot: configuration }, draw });
    renderAsAdmin(<StagesWorkspace api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);

    // Activating with a team still unplaced is refused client-side.
    fireEvent.click(await screen.findByRole('button', { name: 'Aktifkan fase grup' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    expect(await screen.findByText(/belum masuk grup/)).toBeInTheDocument();
    expect(activate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Undian acak' }));
    await waitFor(() => expect(preview).toHaveBeenCalledWith(expect.anything(), stage.id, expect.objectContaining({ method: 'RANDOM_SEEDED', drawSeed: expect.any(Number) })));
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Grup B (1)' })).getByText('Bravo')).toBeInTheDocument());
    // The organiser moves Bravo into Grup A by hand; Grup B is then empty.
    fireEvent.change(screen.getByLabelText('Pindahkan Bravo'), { target: { value: '0' } });
    expect(within(screen.getByRole('group', { name: 'Grup A (2)' })).getByText('Bravo')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Pindahkan Alpha'), { target: { value: '1' } });

    fireEvent.click(screen.getByRole('button', { name: 'Aktifkan fase grup' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ya, lanjutkan' }));
    await waitFor(() => expect(activate).toHaveBeenCalledWith(expect.anything(), stage.id, { method: 'MANUAL', manualPlacement: { [teamA.id]: 1, [teamB.id]: 0 } }));
  });

  it('renders unresolved ties and records the minimum admin decision', async () => {
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA, teamB]));
    vi.spyOn(adminApi.competition, 'standings').mockResolvedValue({ categoryId: category.id, computedAt: null, tables: [{ groupId: 'group-1', groupName: 'Grup A', isComplete: true, rows: [teamA, teamB].map((team) => ({ teamId: team.id, rank: 1, played: 1, wins: 0, losses: 0, setsWon: 1, setsLost: 1, setDifference: 0, pointsFor: 21, pointsAgainst: 21, pointDifference: 0, matchPoints: 1, walkoversAgainst: 0, isTied: true, tieGroupId: 'tie-1', qualificationStatus: 'TIE_UNRESOLVED' as const, teamStatus: 'ACTIVE' as const })), unresolvedTies: [{ tieGroupId: 'tie-1', teamIds: [teamA.id, teamB.id], rank: 1, blocksQualification: true }] }] });
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'BLOCKED', reason: 'UNRESOLVED_TIE_BLOCKS_QUALIFICATION', message: 'Putuskan hasil seri', blockedBy: { groupId: 'group-1', tieGroupId: 'tie-1', teamIds: [teamA.id, teamB.id] } });
    const tieBreak = vi.spyOn(adminApi.competition, 'tieBreak').mockResolvedValue({ data: {}, meta: { requestId: 'request-1' } });
    renderAsAdmin(<StandingsQualification api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} categoryId={category.id} />);
    expect(await screen.findByText(/menahan kualifikasi/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Alasan'), { target: { value: 'Panitia meninjau hasil pertandingan tambahan.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Catat keputusan' }));
    await waitFor(() => expect(tieBreak).toHaveBeenCalledWith(expect.anything(), 'group-1', expect.objectContaining({ tieGroupId: 'tie-1' })));
  });

  it('renders bracket rounds, structural positions, progression, and champion', async () => {
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA, teamB]));
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    vi.spyOn(adminApi.competition, 'bracket').mockResolvedValue({ categoryId: category.id, championTeamId: teamA.id, bracket: { id: 'bracket-1', stageId: 'stage-2', size: 2, roundCount: 1, seedingStrategy: 'CROSS_GROUP', thirdPlaceMatch: false, rounds: [{ roundNumber: 1, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true }], slots: [{ id: 'database-slot-1', roundNumber: 1, slotIndex: 1, section: 'MAIN', teamId: teamA.id, sourceType: 'QUALIFIER', sourceRef: { group: 'A', rank: 1 }, feedsIntoSlotId: null, isBye: false, seedNumber: 1 }, { id: 'database-slot-2', roundNumber: 1, slotIndex: 2, section: 'MAIN', teamId: teamB.id, sourceType: 'QUALIFIER', sourceRef: { group: 'B', rank: 1 }, feedsIntoSlotId: null, isBye: false, seedNumber: 2 }] }, matches: [{ id: 'match-1', categoryId: category.id, stageId: 'stage-2', groupId: null, bracketSlotId: 'database-slot-1', roundNumber: 1, roundLabel: 'Final', homeTeamId: teamA.id, awayTeamId: teamB.id, courtId: null, scheduledAt: null, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: teamA.id, homeSetsWon: 2, awaySetsWon: 0, revision: 4, ...SINGLE_MATCH }] });
    renderAsAdmin(<BracketAdminView api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} categoryId={category.id} />);
    expect(await screen.findByText('Juara')).toBeInTheDocument();
    const final = screen.getByRole('link', { name: /Alpha/ });
    expect(final).toHaveAttribute('href', '/admin/matches/match-1');
    expect(within(final).getByText('Bravo')).toBeInTheDocument();
    expect(within(final).getByText('Selesai')).toBeInTheDocument();
    // Seeds and sets won are shown beside each team.
    expect(within(final).getAllByText('2')).not.toHaveLength(0);
  });
});
