import type { AdminMatchDetail } from '@tournament/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MatchDetailView } from '@/components/admin/match-detail-view';
import { adminApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { communitiesApi } from '@/lib/api/communities';

import { collection, renderAsAdmin } from './admin-support';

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

  it('surfaces scheduling conflict codes returned by the API', async () => {
    vi.spyOn(adminApi.matches, 'get').mockResolvedValue(match);
    vi.spyOn(communitiesApi.members, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.matches, 'schedule').mockRejectedValue(new ApiClientError(409, { code: 'COURT_OCCUPIED', message: 'Court is already in use' }, 'request-1'));
    renderAsAdmin(<MatchDetailView matchId={match.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Save schedule' }));

    expect(await screen.findByText(/COURT_OCCUPIED/)).toBeInTheDocument();
    expect(screen.getByText(/Court is already in use/)).toBeInTheDocument();
  });
});
