import type { ScorerMatch, ScorerMatchSummary, User } from '@tournament/contracts';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';

import { AuthProvider } from '@/components/auth/auth-provider';
import { RealtimeProvider } from '@/components/realtime/realtime-provider';

export const scorerUser: User = {
  id: 'scorer-1', email: 'scorer@example.com', fullName: 'Court Scorer', isActive: true,
  lastLoginAt: null, createdAt: '2026-09-24T10:00:00.000Z', updatedAt: '2026-09-24T10:00:00.000Z',
};

const context = {
  tournament: { id: 'tournament-1', name: 'City Open', slug: 'city-open' },
  category: { id: 'category-1', name: 'Open Singles', code: 'OS' },
  court: { id: 'court-1', name: 'Lapangan 1' },
  homeTeam: { id: 'team-a', displayName: 'Alpha' },
  awayTeam: { id: 'team-b', displayName: 'Bravo' },
  tie: null,
  lineup: null,
};

export const scheduledMatch: ScorerMatch = {
  id: 'match-1', categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null,
  roundNumber: 1, roundLabel: 'Round 1', homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: 'court-1',
  scheduledAt: '2026-10-01T09:00:00.000Z', status: 'SCHEDULED', resultType: null, winnerTeamId: null,
  homeSetsWon: 0, awaySetsWon: 0, revision: 0, sets: [], walkoverAgainstTeamId: null, retiredTeamId: null,
  startedAt: null, completedAt: null,
  scoringRules: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' },
  kind: 'SINGLE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null, homeRubbersWon: 0, awayRubbersWon: 0,
  homeLineup: null, awayLineup: null,
  context,
};

export const liveMatch: ScorerMatch = {
  ...scheduledMatch,
  status: 'IN_PROGRESS', revision: 2, startedAt: '2026-10-01T09:01:00.000Z',
  sets: [{ setNumber: 1, homeScore: 4, awayScore: 3, status: 'IN_PROGRESS', winner: null }],
};

export const assignedMatch: ScorerMatchSummary = scheduledMatch;

export function renderAsScorer(ui: ReactElement) {
  return render(<AuthProvider initialSession={{ accessToken: 'token', user: scorerUser }}><RealtimeProvider>{ui}</RealtimeProvider></AuthProvider>);
}

export function collection<T>(data: T[]) {
  return { data, meta: { requestId: 'request-1', pagination: { page: 1, pageSize: Math.max(1, data.length), total: data.length, totalPages: data.length === 0 ? 0 : 1 } } };
}
