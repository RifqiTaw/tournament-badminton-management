import type { CommunityPlayerPrivateProfile, PlayerDirectoryDetail, PlayerDirectorySummary, Registration } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlayersView } from '@/components/admin/players-view';
import { RegistrationsTeams } from '@/components/admin/registrations-teams';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';

import { adminCommunity, category, collection, renderAsAdmin, tournament } from './admin-support';

const rifqi: PlayerDirectorySummary = { id: 'player-rifqi', fullName: 'Rifqi Taufiqurrohman', displayName: null, gradeLabel: 'C2', gradeScheme: null, club: { id: 'club-1', name: 'PB Bedahulu' }, city: 'Denpasar', country: 'ID', isManagedByActingCommunity: false };
const made: PlayerDirectorySummary = { ...rifqi, id: 'player-made', fullName: 'Made', gradeLabel: 'C3', club: null, isManagedByActingCommunity: true };
const detail = (summary: PlayerDirectorySummary): PlayerDirectoryDetail => ({ ...summary, affiliations: [], createdAt: '2026-09-24T10:00:00.000Z', updatedAt: '2026-09-24T10:00:00.000Z' });
const emptyProfile: CommunityPlayerPrivateProfile = { communityId: adminCommunity.id, playerId: rifqi.id, contactEmail: null, contactPhone: null, birthDate: null, gender: null, notes: null, updatedAt: null };

describe('admin player directory', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists the global directory and switches to the managed scope', async () => {
    const search = vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([rifqi, made]));
    renderAsAdmin(<PlayersView />);
    expect(await screen.findByText('Rifqi Taufiqurrohman')).toBeInTheDocument();
    // The club renders twice: as its own column on wide screens and under the name on phones.
    expect(screen.getAllByText('PB Bedahulu').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Tanpa klub').length).toBeGreaterThan(0);
    expect(search).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ communityId: adminCommunity.id, scope: 'ALL', page: 1 }));

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Dikelola komunitas ini' }));
    await waitFor(() => expect(search).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ scope: 'MANAGED' })));
  });

  it('checks for existing players before creating and only creates on an explicit choice', async () => {
    const search = vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([rifqi]));
    const create = vi.spyOn(adminApi.players, 'create').mockResolvedValue(detail({ ...rifqi, id: 'player-new', fullName: 'Rifqi', isManagedByActingCommunity: true }));
    vi.spyOn(adminApi.players, 'get').mockResolvedValue(detail({ ...rifqi, id: 'player-new', fullName: 'Rifqi', isManagedByActingCommunity: true }));
    vi.spyOn(adminApi.players, 'profile').mockResolvedValue({ ...emptyProfile, playerId: 'player-new' });
    renderAsAdmin(<PlayersView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pemain baru' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nama lengkap'), { target: { value: 'Rifqi' } });
    fireEvent.change(within(dialog).getByLabelText('No. HP'), { target: { value: '+62 811' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat pemain' }));

    const matches = await within(dialog).findByRole('region', { name: 'Kemungkinan pemain yang sudah ada' });
    expect(within(matches).getByText(/Rifqi Taufiqurrohman · C2 · PB Bedahulu/)).toBeInTheDocument();
    expect(within(matches).getByRole('button', { name: 'Pakai yang ada' })).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    expect(search).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ q: 'Rifqi' }));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tetap buat baru' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const [, body, key] = create.mock.calls[0]!;
    expect(body).toMatchObject({ communityId: adminCommunity.id, fullName: 'Rifqi', club: { kind: 'NONE' }, privateProfile: { contactPhone: '+62 811' } });
    expect(body).not.toHaveProperty('contactPhone');
    expect(key).toEqual(expect.any(String));
  });

  it('shows shared fields read-only without stewardship but lets the community keep private data', async () => {
    vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([rifqi]));
    vi.spyOn(adminApi.players, 'get').mockResolvedValue(detail(rifqi));
    vi.spyOn(adminApi.players, 'profile').mockResolvedValue(emptyProfile);
    const update = vi.spyOn(adminApi.players, 'update');
    const saveProfile = vi.spyOn(adminApi.players, 'saveProfile').mockResolvedValue({ ...emptyProfile, notes: 'Prefers morning matches', updatedAt: '2026-09-24T10:00:00.000Z' });
    renderAsAdmin(<PlayersView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Buka' }));
    const dialog = await screen.findByRole('dialog');
    const shared = await within(dialog).findByRole('region', { name: 'Data pemain bersama' });
    expect(within(shared).getByLabelText('Nama lengkap')).toBeDisabled();
    expect(within(shared).queryByRole('button', { name: 'Simpan data pemain' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Ganti klub' })).not.toBeInTheDocument();

    const privateSection = within(dialog).getByRole('region', { name: `Data pribadi untuk ${adminCommunity.name}` });
    fireEvent.change(within(privateSection).getByLabelText('Catatan pribadi'), { target: { value: 'Prefers morning matches' } });
    fireEvent.click(within(privateSection).getByRole('button', { name: 'Simpan data pribadi' }));
    await waitFor(() => expect(saveProfile).toHaveBeenCalledWith(expect.anything(), adminCommunity.id, rifqi.id, expect.objectContaining({ notes: 'Prefers morning matches' })));
    expect(update).not.toHaveBeenCalled();
  });

  it('quick-creates a player during registration and keeps it selected when registration fails', async () => {
    const registration: Registration = { id: 'registration-1', categoryId: category.id, status: 'PENDING', players: [], teamId: null, paymentStatus: 'UNPAID', notes: null, submittedAt: '2026-09-24T10:00:00.000Z', decidedAt: null, decidedBy: null, importedFrom: null };
    const quick = detail({ ...made, id: 'player-quick', fullName: 'Quick Player', gradeLabel: null });
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([]));
    const createPlayer = vi.spyOn(adminApi.players, 'create').mockResolvedValue(quick);
    const register = vi.spyOn(adminApi.registrations, 'create')
      .mockRejectedValueOnce(new ApiClientError(409, { code: 'INVALID_TEAM_STATE', message: 'Category is closed' }, 'request-1'))
      .mockResolvedValueOnce({ ...registration, players: [{ schemaVersion: 1, source: 'REGISTRATION', capturedAt: '2026-09-24T10:00:00.000Z', playerId: quick.id, fullName: quick.fullName, displayName: null, gradeLabel: null, gradeScheme: null, club: null, city: 'Denpasar', country: 'ID' }] });
    renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);

    // "Buat pemain baru" lives inside the picker's dropdown.
    fireEvent.click(await screen.findByRole('button', { name: 'Pilih pemain 1…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Buat pemain baru' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nama lengkap'), { target: { value: 'Quick Player' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat pemain' }));
    await waitFor(() => expect(createPlayer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ communityId: tournament.communityId, fullName: 'Quick Player' }), expect.any(String)));
    expect(await screen.findByLabelText('Pemain 1 dipilih')).toHaveTextContent('Quick Player');
    expect(register).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Tambah pendaftaran' }));
    expect(await screen.findByText(/Category is closed/)).toBeInTheDocument();
    expect(screen.getByLabelText('Pemain 1 dipilih')).toHaveTextContent('Quick Player');

    fireEvent.click(screen.getByRole('button', { name: 'Tambah pendaftaran' }));
    await waitFor(() => expect(register).toHaveBeenCalledTimes(2));
    expect(register).toHaveBeenLastCalledWith(expect.anything(), category.id, expect.objectContaining({ playerOneId: quick.id }));
    expect(createPlayer).toHaveBeenCalledTimes(1);
  });
});
