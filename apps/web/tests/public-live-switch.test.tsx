import type { PublicLiveState } from '@tournament/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PublicLiveSwitch } from '@/components/admin/public-live-switch';
import { AuthProvider } from '@/components/auth/auth-provider';
import { adminApi } from '@/lib/api/admin';

const state = (overrides: Partial<PublicLiveState> = {}): PublicLiveState => ({
  mode: 'NORMAL', until: null, serverMode: 'NORMAL', effectiveMode: 'NORMAL', ...overrides,
});
const renderSwitch = () =>
  render(
    <AuthProvider initialSession={null}>
      <PublicLiveSwitch tournamentId="tournament-1" />
    </AuthProvider>,
  );

describe('public live emergency switch (admin)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('pauses viewers for the chosen time and says when they come back', async () => {
    vi.spyOn(adminApi.publicLive, 'get').mockResolvedValue(state());
    const update = vi.spyOn(adminApi.publicLive, 'update').mockResolvedValue(
      state({ mode: 'PAUSED', effectiveMode: 'PAUSED', until: '2026-11-26T03:30:00.000Z' }),
    );
    renderSwitch();
    expect(await screen.findByText(/^Normal:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(screen.getByLabelText('Selama'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hentikan' }));

    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), 'tournament-1', { mode: 'PAUSED', minutes: 30 }));
    expect(await screen.findByText(/^Dihentikan:/)).toBeInTheDocument();
    expect(screen.getByText(/Kembali normal otomatis pukul/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hentikan' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('going back to normal never carries a time limit', async () => {
    vi.spyOn(adminApi.publicLive, 'get').mockResolvedValue(state({ mode: 'SLOW', effectiveMode: 'SLOW' }));
    const update = vi.spyOn(adminApi.publicLive, 'update').mockResolvedValue(state());
    renderSwitch();
    expect(await screen.findByText(/^Hemat:/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Selama'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Normal' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), 'tournament-1', { mode: 'NORMAL', minutes: null }));
  });

  it("explains when the server owner's switch is stricter than this tournament's", async () => {
    vi.spyOn(adminApi.publicLive, 'get').mockResolvedValue(state({ serverMode: 'PAUSED', effectiveMode: 'PAUSED' }));
    renderSwitch();
    expect(await screen.findByText(/^Dihentikan:/)).toBeInTheDocument();
    expect(screen.getByText(/Pemilik server sedang menghentikan/)).toBeInTheDocument();
  });

  it('as a chip on the desk tool row: shows the state, and opens the controls only on request', async () => {
    vi.spyOn(adminApi.publicLive, 'get').mockResolvedValue(state({ mode: 'SLOW', effectiveMode: 'SLOW' }));
    const update = vi.spyOn(adminApi.publicLive, 'update').mockResolvedValue(state());
    render(
      <AuthProvider initialSession={null}>
        <PublicLiveSwitch variant="chip" tournamentId="tournament-1" />
      </AuthProvider>,
    );
    const chip = await screen.findByRole('button', { name: /Skor live penonton\s*Hemat/ });
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Hentikan' })).not.toBeInTheDocument();

    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Normal' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), 'tournament-1', { mode: 'NORMAL', minutes: null }));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(chip);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
