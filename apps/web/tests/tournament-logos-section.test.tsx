import { MAX_TOURNAMENT_LOGOS } from '@tournament/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TournamentLogosSection } from '@/components/admin/tournament-logos-section';
import { AuthProvider } from '@/components/auth/auth-provider';
import { adminApi } from '@/lib/api/admin';
import * as images from '@/lib/logo-image';

const logo = (id: string) => ({ id, name: `${id}.png`, dataUrl: 'data:image/png;base64,AAAA' });
const renderCard = () => render(<AuthProvider initialSession={null}><TournamentLogosSection tournamentId="t1" /></AuthProvider>);

describe('waiting screen logos (admin)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('uploads a shrunk picture, reorders and deletes', async () => {
    vi.spyOn(adminApi.logos, 'list').mockResolvedValue([]);
    vi.spyOn(images, 'logoDataUrl').mockResolvedValue('data:image/png;base64,AAAA');
    const upload = vi.spyOn(adminApi.logos, 'upload').mockResolvedValue([logo('a'), logo('b')]);
    const order = vi.spyOn(adminApi.logos, 'order').mockResolvedValue([logo('b'), logo('a')]);
    const remove = vi.spyOn(adminApi.logos, 'remove').mockResolvedValue([logo('a')]);
    renderCard();
    expect(await screen.findByText(/Belum ada logo/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Pilih gambar logo'), { target: { files: [new File(['x'], 'pbsi.png', { type: 'image/png' })] } });
    await waitFor(() => expect(upload).toHaveBeenCalledWith(expect.anything(), 't1', { name: 'pbsi.png', dataUrl: 'data:image/png;base64,AAAA' }));
    const right = await screen.findByRole('button', { name: 'Geser a.png ke kanan' });
    await waitFor(() => expect(right).toBeEnabled());
    fireEvent.click(right);
    await waitFor(() => expect(order).toHaveBeenCalledWith(expect.anything(), 't1', ['b', 'a']));
    const bin = await screen.findByRole('button', { name: 'Hapus b.png' });
    await waitFor(() => expect(bin).toBeEnabled());
    fireEvent.click(bin);
    await waitFor(() => expect(remove).toHaveBeenCalledWith(expect.anything(), 't1', 'b'));
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(1));
  });

  it('says why a file was refused, and stops at the limit', async () => {
    vi.spyOn(adminApi.logos, 'list').mockResolvedValue(Array.from({ length: MAX_TOURNAMENT_LOGOS }, (_, index) => logo(String(index))));
    vi.spyOn(images, 'logoDataUrl').mockRejectedValue(new Error('Gambar tidak bisa dibaca. Pakai file PNG atau JPG.'));
    renderCard();
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(MAX_TOURNAMENT_LOGOS));
    expect(screen.getByRole('button', { name: 'Tambah logo' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Pilih gambar logo'), { target: { files: [new File(['x'], 'x.png')] } });
    expect(await screen.findByText(/Gambar tidak bisa dibaca/)).toBeInTheDocument();
  });
});
