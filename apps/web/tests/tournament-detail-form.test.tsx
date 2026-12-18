import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TournamentDetailView } from '@/components/admin/tournament-detail-view';
import { adminApi } from '@/lib/api/admin';

import { renderAsAdmin, tournament } from './admin-support';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/tournaments/tournament-1',
  useSearchParams: () => new URLSearchParams(),
}));

// Lets a test fire the realtime "tournament changed" event that every open tab reacts to.
const realtime = vi.hoisted(() => ({ invalidators: [] as Array<() => void> }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (_subscription: unknown, invalidate: () => void) => { realtime.invalidators.push(invalidate); },
}));

const saveButton = () => screen.getByRole('button', { name: 'Simpan detail' });

describe('tournament details form', () => {
  beforeEach(() => { realtime.invalidators.length = 0; });
  afterEach(() => vi.restoreAllMocks());

  it('keeps Simpan detail off until something changed, at the bottom after the logos, and off again once saved', async () => {
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.logos, 'list').mockResolvedValue([]);
    const update = vi.spyOn(adminApi.tournaments, 'update').mockResolvedValue({ ...tournament, venue: 'Gor Baru' });
    renderAsAdmin(<TournamentDetailView tournamentId={tournament.id} />);

    const venue = await screen.findByLabelText('Tempat');
    expect(saveButton()).toBeDisabled();
    // The button closes the form: the logos come before it.
    const logos = screen.getByRole('heading', { name: 'Logo layar tunggu TV' });
    expect(logos.compareDocumentPosition(saveButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.change(venue, { target: { value: 'Gor Baru' } });
    expect(saveButton()).toBeEnabled();
    // Typed back to what it was: nothing to save.
    fireEvent.change(venue, { target: { value: 'Sports Hall' } });
    expect(saveButton()).toBeDisabled();

    fireEvent.change(venue, { target: { value: 'Gor Baru' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), tournament.id, expect.objectContaining({ venue: 'Gor Baru' })));
    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(screen.getByLabelText('Tempat')).toHaveValue('Gor Baru');
  });

  it('does not replace the page with a loading screen when it reloads, and leaves unsaved typing alone', async () => {
    const get = vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    vi.spyOn(adminApi.logos, 'list').mockResolvedValue([]);
    renderAsAdmin(<TournamentDetailView tournamentId={tournament.id} />);
    const name = await screen.findByLabelText('Nama');
    fireEvent.change(name, { target: { value: 'City Open 2' } });

    // A logo or a score changed somewhere: the page reads the tournament again, behind what is shown.
    let release!: (value: typeof tournament) => void;
    get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    act(() => realtime.invalidators.at(-1)!());
    expect(screen.queryByText('Memuat turnamen…')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nama')).toBe(name);

    await act(async () => release({ ...tournament, venue: 'Gor Lain' }));
    // The untouched field follows the server; the one being typed in stays, and still needs saving.
    await waitFor(() => expect(screen.getByLabelText('Tempat')).toHaveValue('Gor Lain'));
    expect(screen.getByLabelText('Nama')).toHaveValue('City Open 2');
    expect(saveButton()).toBeEnabled();
  });
});
