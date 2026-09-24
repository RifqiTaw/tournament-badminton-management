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

    fireEvent.click(await screen.findByRole('button', { name: /new tournament/i }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'City Open' } });
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'city-open' } });
    fireEvent.click(screen.getByRole('button', { name: /create tournament/i }));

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
    expect(await screen.findByRole('button', { name: 'Save details' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
  });
});
