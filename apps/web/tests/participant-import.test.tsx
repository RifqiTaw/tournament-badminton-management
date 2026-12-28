import type { ParticipantImportPlan } from '@tournament/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ParticipantImportWorkspace } from '@/components/admin/participant-import-view';
import { adminApi } from '@/lib/api/admin';

import { renderAsAdmin, tournament } from './admin-support';

const NOTE = 'Sheet ini berisi 32 tim beregu, tetapi kategori beregu dengan kode BEREGU belum ada di turnamen ini.';
const squads: ParticipantImportPlan['categories'][number] = {
  code: 'BEREGU', sheets: ['BEREGU - Main Draw'], discipline: 'SINGLES', competitionMode: 'TEAM', needsTeamCategory: false,
  categoryId: 'category-1', categoryName: 'BEREGU', action: 'UPDATE', entries: 32, teamsToCreate: 32, unchanged: 0, seeded: 0, notes: [],
};

async function upload(category: ParticipantImportPlan['categories'][number]) {
  vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
  vi.spyOn(adminApi.participantImport, 'preview').mockResolvedValue({ categories: [category], playersToCreate: 0, playersMatched: 0, skipped: [], warnings: [], saved: false });
  renderAsAdmin(<ParticipantImportWorkspace tournamentId="tournament-1" />);
  fireEvent.change(await screen.findByLabelText('File drawing peserta'), { target: { files: [new File(['x'], 'beregu.xlsx')] } });
  await screen.findByText('1 kategori');
}

describe('participant import page', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks for the team category first when the file lists squads without one', async () => {
    await upload({ ...squads, needsTeamCategory: true, categoryId: null, action: 'BLOCKED', teamsToCreate: 0, notes: [NOTE] });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Buat kategori beregu dulu')).toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: 'Buat kategori' })).toHaveAttribute('href', '/admin/tournaments/tournament-1/categories');
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(screen.queryByText('Baris yang dilewati')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan peserta' })).toBeDisabled();
  });

  it('offers to save the squads once the category exists', async () => {
    await upload(squads);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(/32 skuad di file/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan peserta' })).toBeEnabled();
  });
});
