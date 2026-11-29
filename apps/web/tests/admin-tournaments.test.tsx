import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TournamentDetailView } from '@/components/admin/tournament-detail-view';
import { TournamentsView } from '@/components/admin/tournaments-view';
import { adminApi } from '@/lib/api/admin';

import { collection, renderAsAdmin, tournament } from './admin-support';

describe('admin tournament workflows', () => {
  afterEach(() => vi.restoreAllMocks());

  it('creates a tournament through the contracted admin API', async () => {
    vi.spyOn(adminApi.tournaments, 'list').mockResolvedValue(collection([]));
    const create = vi.spyOn(adminApi.tournaments, 'create').mockResolvedValue(tournament);
    renderAsAdmin(<TournamentsView />);

    fireEvent.click(await screen.findByRole('button', { name: /turnamen baru/i }));
    fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'City Open' } });
    fireEvent.change(screen.getByLabelText('Alamat (slug)'), { target: { value: 'city-open' } });
    fireEvent.click(screen.getByRole('button', { name: /buat turnamen/i }));

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: 'City Open', slug: 'city-open' })));
  });

  it('renders API failures instead of hiding them', async () => {
    vi.spyOn(adminApi.tournaments, 'list').mockRejectedValue(new Error('API unavailable'));
    renderAsAdmin(<TournamentsView />);
    expect(await screen.findByText('API unavailable')).toBeInTheDocument();
  });

  it('locks ordinary editing for a completed tournament and offers audited reopen', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, status: 'COMPLETED' });
    renderAsAdmin(<TournamentDetailView tournamentId={tournament.id} />);
    expect(await screen.findByRole('button', { name: 'Simpan detail' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Buka kembali' })).toBeInTheDocument();
  });

  it('offers permanent deletion only once cancelled, and only after the name is typed', async () => {
    const get = vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, status: 'IN_PROGRESS' });
    const purge = vi.spyOn(adminApi.tournaments, 'purge').mockResolvedValue({ data: { deleted: true }, meta: { requestId: 'request-1', timestamp: '2026-11-29T00:00:00.000Z' } });
    const view = renderAsAdmin(<TournamentDetailView tournamentId={tournament.id} />);
    await screen.findByRole('button', { name: 'Batalkan turnamen' });
    // A running tournament must be cancelled first.
    expect(screen.queryByRole('button', { name: 'Hapus permanen' })).not.toBeInTheDocument();
    view.unmount();

    get.mockResolvedValue({ ...tournament, status: 'CANCELLED' });
    renderAsAdmin(<TournamentDetailView tournamentId={tournament.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hapus permanen' }));
    fireEvent.change(await screen.findByLabelText('Alasan'), { target: { value: 'Turnamen uji coba' } });
    const confirm = screen.getByRole('button', { name: 'Ya, lanjutkan' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Ketik untuk memastikan'), { target: { value: 'nama lain' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Ketik untuk memastikan'), { target: { value: tournament.name } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(purge).toHaveBeenCalledWith(expect.anything(), tournament.id, 'Turnamen uji coba'));
  });

  it('saves the estimated match duration used for court clash checks', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const update = vi.spyOn(adminApi.tournaments, 'update').mockResolvedValue({ ...tournament, matchDurationMinutes: 45 });
    renderAsAdmin(<TournamentDetailView tournamentId={tournament.id} />);
    const duration = await screen.findByLabelText('Perkiraan durasi pertandingan (menit)');
    expect(duration).toHaveValue(30);
    fireEvent.change(duration, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan detail' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), tournament.id, expect.objectContaining({ matchDurationMinutes: 45 })));
  });
});
