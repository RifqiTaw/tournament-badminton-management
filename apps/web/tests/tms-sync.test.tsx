import type { TmsEventSummary, TmsSyncPlan } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TmsSyncDialog } from '@/components/admin/tms-sync-dialog';
import { Button } from '@/components/ui/button';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';

import { adminCommunity, collection, renderAsAdmin } from './admin-support';

const newEvent: TmsEventSummary = {
  externalId: 7, name: 'WBH Smash Battle 2026', description: null, venue: 'Wijanto Badminton Hall', startDate: '2026-11-04', endDate: '2026-11-06',
  tms: { registrations: 5, paid: 3, categories: [{ externalId: 20, name: 'Grade B - Ganda Umum', discipline: 'DOUBLES', registrations: 3, paid: 2 }] },
  link: null,
};
const importedEvent: TmsEventSummary = {
  externalId: 2, name: 'Race to Champions 2026', description: null, venue: 'Arena', startDate: '2026-10-17', endDate: '2026-10-18',
  tms: null, link: { tournamentId: 'tournament-9', tournamentName: 'Race to Champions 2026', lastSyncedAt: '2026-10-01T10:00:00.000Z' },
};
const plan: TmsSyncPlan = {
  eventId: 7, eventName: newEvent.name, tournamentId: null, tournamentAction: 'CREATE', playersToCreate: 6, playersMatched: 0, playersToUpdate: 0,
  categories: [{ externalId: 20, name: 'Grade B - Ganda Umum', categoryId: null, action: 'CREATE', teamsToCreate: 2, pendingToCreate: 1, registrationsToCancel: 0, unchanged: 0, differences: [] }],
  skipped: [{ registrationId: 4, reason: 'Doubles needs 2 player(s) but TMS lists 1' }],
  warnings: [],
  applied: false,
};

function openDialog(ui: React.ReactElement) {
  renderAsAdmin(ui);
  fireEvent.click(screen.getByRole('button', { name: /Sync from TMS|Refresh from TMS/ }));
  return screen.getByRole('dialog');
}

describe('TMS sync dialog', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists new and imported events, previews an import, then imports it', async () => {
    vi.spyOn(adminApi.tms, 'events').mockResolvedValue(collection([newEvent, importedEvent]));
    const preview = vi.spyOn(adminApi.tms, 'preview').mockResolvedValue(plan);
    const sync = vi.spyOn(adminApi.tms, 'sync').mockResolvedValue({ ...plan, tournamentId: 'tournament-new', applied: true });
    const onSynced = vi.fn();
    const dialog = openDialog(<TmsSyncDialog communityId={adminCommunity.id} onSynced={onSynced} trigger={<Button>Sync from TMS</Button>} />);

    expect(await within(dialog).findByText('WBH Smash Battle 2026')).toBeInTheDocument();
    expect(within(dialog).getByText('New in TMS')).toBeInTheDocument();
    expect(within(dialog).getByText('Imported')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Open tournament' })).toHaveAttribute('href', '/admin/tournaments/tournament-9');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Review import' }));
    expect(await within(dialog).findByText(/Preview — nothing has changed yet/)).toBeInTheDocument();
    expect(preview).toHaveBeenCalledWith(expect.anything(), 7, adminCommunity.id);
    expect(within(dialog).getByText('New category')).toBeInTheDocument();
    expect(within(dialog).getByText(/TMS registration #4: Doubles needs 2 player/)).toBeInTheDocument();
    expect(sync).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Import event' }));
    expect(await within(dialog).findByText(/Sync complete/)).toBeInTheDocument();
    expect(sync).toHaveBeenCalledWith(expect.anything(), 7, adminCommunity.id);
    expect(onSynced).toHaveBeenCalledWith(expect.objectContaining({ applied: true, tournamentId: 'tournament-new' }));
    expect(within(dialog).getByRole('link', { name: /Open tournament/ })).toHaveAttribute('href', '/admin/tournaments/tournament-new');
  });

  it('opens straight on the refresh preview from a tournament and reports frozen categories', async () => {
    const events = vi.spyOn(adminApi.tms, 'events');
    vi.spyOn(adminApi.tms, 'preview').mockResolvedValue({
      ...plan, tournamentId: 'tournament-9', tournamentAction: 'UPDATE',
      categories: [{ ...plan.categories[0]!, categoryId: 'category-1', action: 'LOCKED', teamsToCreate: 0, pendingToCreate: 0, differences: ['New in TMS (paid): Huda / Nanda'] }],
      skipped: [],
    });
    const dialog = openDialog(<TmsSyncDialog communityId={adminCommunity.id} eventId={2} eventName="Race to Champions 2026" trigger={<Button>Refresh from TMS</Button>} />);
    expect(await within(dialog).findByText('Draw done — teams unchanged')).toBeInTheDocument();
    expect(within(dialog).getByText(/Grade B - Ganda Umum: New in TMS \(paid\): Huda \/ Nanda/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sync now' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: /Back to events/ })).not.toBeInTheDocument();
    expect(events).not.toHaveBeenCalled();
  });

  it('explains how to enable the integration when the server has no TMS settings', async () => {
    vi.spyOn(adminApi.tms, 'events').mockRejectedValue(new ApiClientError(409, { code: 'INTEGRATION_NOT_CONFIGURED', message: 'TMS sync is not configured' } as never, 'req-1'));
    const dialog = openDialog(<TmsSyncDialog communityId={adminCommunity.id} trigger={<Button>Sync from TMS</Button>} />);
    await waitFor(() => expect(within(dialog).getByText(/Add TMS_API_BASE_URL and TMS_API_PASSKEY/)).toBeInTheDocument());
  });
});
