import type { AdminCategoryDetail, AdminTournamentDetail, MyCommunity, TournamentConfiguration, User } from '@tournament/contracts';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';

import { AuthProvider } from '@/components/auth/auth-provider';
import { RealtimeProvider } from '@/components/realtime/realtime-provider';

export const adminUser: User = {
  id: 'admin-1', email: 'admin@example.com', fullName: 'Admin User', isActive: true,
  lastLoginAt: null, createdAt: '2026-09-24T10:00:00.000Z', updatedAt: '2026-09-24T10:00:00.000Z',
};

export const adminCommunity: MyCommunity = { id: 'community-1', name: 'Test Community', slug: 'test-community', createdAt: '2026-09-24T10:00:00.000Z', role: 'OWNER' };

export const configuration: TournamentConfiguration = {
  version: 1,
  format: 'GROUP_KNOCKOUT',
  groupStage: { enabled: true, groupCount: 2, teamsPerGroup: 2, matchesPerOpponent: 1, groupSizePolicy: 'STRICT', orderingMethod: 'CIRCLE' },
  qualification: { topNPerGroup: 1, includeBestThirds: false, bestThirdCount: 0, bestThirdComparison: ['MATCH_POINTS'], normaliseAcrossUnequalGroups: false },
  knockout: { enabled: true, bracketSizePolicy: 'NEXT_POWER_OF_TWO', byePolicy: 'TOP_SEEDS', seedingStrategy: 'CROSS_GROUP', thirdPlaceMatch: false, roundOverrides: [] },
  scoring: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' },
  standings: { pointsPerWin: 2, pointsPerLoss: 0, tieBreakers: ['HEAD_TO_HEAD', 'MATCH_POINTS'], countWalkoverPoints: true, countRetirementPoints: true, unresolvedTiePolicy: 'MANUAL_DECISION' },
  draw: { method: 'RANDOM_SEEDED', useSeeds: true, seedCount: 2, separateSameClub: true },
};

/** The TEAM NORMAL fields every match projection carries, as they read on an ordinary match. */
export const SINGLE_MATCH = {
  kind: 'SINGLE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null, homeRubbersWon: 0, awayRubbersWon: 0,
} as const;

export const category: AdminCategoryDetail = {
  id: 'category-1', tournamentId: 'tournament-1', name: 'Open Singles', code: 'OPEN_MS', discipline: 'SINGLES',
  competitionMode: 'INDIVIDUAL', rosterSize: null, teamMatchFormat: null, tieRubbers: null,
  format: 'GROUP_KNOCKOUT', status: 'DRAFT', displayOrder: 0, minTeams: 2, maxTeams: 16, confirmedTeams: 2,
  formatSummary: { scoring: 'Best of 3 to 21', groupStage: '2 groups of 2', knockout: 'Bracket of 2' },
  formatChosen: true, configuration, configurationLockedSections: [],
};

export const tournament: AdminTournamentDetail = {
  id: 'tournament-1', slug: 'city-open', name: 'City Open', status: 'DRAFT', startDate: '2026-10-01', endDate: '2026-10-03',
  venue: 'Sports Hall', organizerName: 'Association', timezone: 'Asia/Makassar', description: 'Annual event', publishedAt: null,
  courts: [], categoryCount: 1, drawSeed: 42, hasBeenReopened: false, createdBy: 'admin-1', communityId: adminCommunity.id, matchDurationMinutes: 30, tms: null,
};

export function renderAsAdmin(ui: ReactElement) {
  return render(<AuthProvider initialSession={{ accessToken: 'token', user: adminUser, communities: [adminCommunity], assignments: [] }}><RealtimeProvider>{ui}</RealtimeProvider></AuthProvider>);
}

export function collection<T>(data: T[]) {
  return { data, meta: { requestId: 'request-1', pagination: { page: 1, pageSize: Math.max(data.length, 1), total: data.length, totalPages: data.length === 0 ? 0 : 1 } } };
}
