import type { AdminMatchDetail, AdminTeam } from '@tournament/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MatchDetailView } from '@/components/admin/match-detail-view';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { communitiesApi } from '@/lib/api/communities';

import { category, collection, renderAsAdmin, tournament } from './admin-support';

const member = { id: 'player-1', fullName: 'A', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };
const alpha: AdminTeam = { id: 'team-a', categoryId: 'category-1', displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player: member }], withdrawnAt: null, withdrawalReason: null, registrationId: null };
const bravo: AdminTeam = { ...alpha, id: 'team-b', displayName: 'Bravo', seed: 2 };

const match: AdminMatchDetail = {
  id: 'match-1', categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null,
  roundNumber: 1, roundLabel: 'Round 1', homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: null,
  scheduledAt: null, status: 'SCHEDULED', resultType: null, winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0,
  revision: 0, sets: [], walkoverAgainstTeamId: null, retiredTeamId: null, startedAt: null, completedAt: null,
  scoringRules: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' },
  assignedScorerId: null,
};

describe('admin match operations', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names teams, category and court instead of ids, and loads courts from the match itself', async () => {
    vi.spyOn(adminApi.matches, 'get').mockResolvedValue({ ...match, courtId: 'court-1' });
    vi.spyOn(communitiesApi.members, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.categories, 'get').mockResolvedValue(category);
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([{ id: 'court-1', tournamentId: tournament.id, name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' }]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([alpha, bravo]));
    renderAsAdmin(<MatchDetailView matchId={match.id} />);

    expect(await screen.findByRole('heading', { name: 'Alpha vs Bravo' })).toBeInTheDocument();
    expect(screen.getByText(/Open Singles · match management/)).toBeInTheDocument();
    expect(screen.getByText(/Court 1$/)).toBeInTheDocument();
    expect(screen.queryByText('team-a')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Court 1 · AVAILABLE' })).toBeInTheDocument();
  });

  it('surfaces scheduling conflict codes returned by the API', async () => {
    vi.spyOn(adminApi.matches, 'get').mockResolvedValue(match);
    vi.spyOn(communitiesApi.members, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.categories, 'get').mockResolvedValue(category);
    vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([category]));
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([alpha, bravo]));
    vi.spyOn(adminApi.matches, 'schedule').mockRejectedValue(new ApiClientError(409, { code: 'COURT_OCCUPIED', message: 'Court is already in use' }, 'request-1'));
    renderAsAdmin(<MatchDetailView matchId={match.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Save schedule' }));

    expect(await screen.findByText(/COURT_OCCUPIED/)).toBeInTheDocument();
    expect(screen.getByText(/Court is already in use/)).toBeInTheDocument();
  });
});
