import type { AdminStage, AdminTeam, PlayerDirectorySummary, Registration, RegistrationPlayerSnapshot, TeamMemberPlayer } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BracketAdminView } from '@/components/admin/bracket-admin-view';
import { ConfigurationEditor } from '@/components/admin/configuration-editor';
import { RegistrationsTeams } from '@/components/admin/registrations-teams';
import { StagesWorkspace } from '@/components/admin/stages-workspace';
import { StandingsQualification } from '@/components/admin/standings-qualification';
import { adminApi } from '@/lib/api/admin';

import { category, collection, configuration, renderAsAdmin, tournament } from './admin-support';

const player: TeamMemberPlayer = { id: 'player-1', fullName: 'Player One', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };
const directoryPlayer: PlayerDirectorySummary = { id: 'player-1', fullName: 'Player One', displayName: null, gradeLabel: 'C2', gradeScheme: null, club: { id: null, name: 'PB Bedahulu' }, city: 'Denpasar', country: null, isManagedByActingCommunity: false };
const snapshot: RegistrationPlayerSnapshot = { schemaVersion: 1, source: 'REGISTRATION', capturedAt: '2026-09-24T10:00:00.000Z', playerId: 'player-1', fullName: 'Player One', displayName: null, gradeLabel: 'C2', gradeScheme: null, club: { id: null, name: 'PB Bedahulu' }, city: 'Denpasar', country: null };
const teamA: AdminTeam = { id: 'team-a', categoryId: category.id, displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player }], withdrawnAt: null, withdrawalReason: null, registrationId: 'registration-1' };
const teamB: AdminTeam = { ...teamA, id: 'team-b', displayName: 'Bravo', seed: 2, registrationId: 'registration-2', members: [{ position: 1, player: { ...player, id: 'player-2', fullName: 'Player Two' } }] };

describe('admin category workflows', () => {
  afterEach(() => vi.restoreAllMocks());

  it('edits and saves a contract-valid category configuration', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockResolvedValue({ ...configuration, version: 2, scoring: { ...configuration.scoring, pointsToWin: 15 } });
    renderAsAdmin(<ConfigurationEditor api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);
    fireEvent.change(await screen.findByLabelText('Points to win'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({ scoring: expect.objectContaining({ pointsToWin: 15 }) })));
  });

  it('keeps locked configuration sections disabled until audited override is enabled', async () => {
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(configuration);
    renderAsAdmin(<ConfigurationEditor api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={{ ...category, configurationLockedSections: ['scoring'] }} />);
    expect(await screen.findByLabelText('Points to win')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Enable audited override'));
    expect(screen.getByLabelText('Points to win')).toBeEnabled();
    expect(screen.getByLabelText('Override reason')).toBeInTheDocument();
  });

  it('adds a player registration and can confirm it into a team', async () => {
    const registration: Registration = { id: 'registration-1', categoryId: category.id, status: 'PENDING', players: [snapshot], teamId: null, paymentStatus: 'UNPAID', notes: null, submittedAt: '2026-09-24T10:00:00.000Z', decidedAt: null, decidedBy: null };
    vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue(tournament);
    const search = vi.spyOn(adminApi.players, 'search').mockResolvedValue(collection([directoryPlayer]));
    vi.spyOn(adminApi.registrations, 'list').mockResolvedValue(collection([registration]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    const create = vi.spyOn(adminApi.registrations, 'create').mockResolvedValue({ ...registration, id: 'registration-2' });
    const confirm = vi.spyOn(adminApi.registrations, 'confirm').mockResolvedValue({ ...registration, status: 'CONFIRMED', teamId: 'team-a' });
    renderAsAdmin(<RegistrationsTeams api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);
    expect(await screen.findByText('Player One · C2 · PB Bedahulu')).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Search player one'), { target: { value: 'player' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    // The directory is searched as the tournament's organising community, not a local roster.
    await waitFor(() => expect(search).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ communityId: tournament.communityId, q: 'player' })));
    fireEvent.click(await screen.findByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add registration' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({ playerOneId: 'player-1' })));
    fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' })[0]!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
  });

  it('previews a group draw and activates the server-generated stage', async () => {
    const stage: AdminStage = { id: 'stage-1', categoryId: category.id, sequence: 1, name: 'Groups', type: 'GROUP', status: 'PENDING', activatedAt: null, completedAt: null, configSnapshot: null };
    const draw = { seed: 42, groups: [{ name: 'Group A', displayOrder: 0, members: [{ teamId: teamA.id, position: 1, assignmentMethod: 'SEEDED' as const }, { teamId: teamB.id, position: 2, assignmentMethod: 'RANDOM' as const }] }], warnings: [] };
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([stage]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA, teamB]));
    vi.spyOn(adminApi.stages, 'groups').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.stages, 'previewDraw').mockResolvedValue(draw);
    const activate = vi.spyOn(adminApi.stages, 'activate').mockResolvedValue({ stage: { ...stage, status: 'ACTIVE', configSnapshot: configuration }, draw });
    renderAsAdmin(<StagesWorkspace api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} category={category} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview draw' }));
    expect(await screen.findByText('Preview seed: 42')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Activate stage' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(activate).toHaveBeenCalled());
  });

  it('renders unresolved ties and records the minimum admin decision', async () => {
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA, teamB]));
    vi.spyOn(adminApi.competition, 'standings').mockResolvedValue({ categoryId: category.id, computedAt: null, tables: [{ groupId: 'group-1', groupName: 'Group A', isComplete: true, rows: [teamA, teamB].map((team) => ({ teamId: team.id, rank: 1, played: 1, wins: 0, losses: 0, setsWon: 1, setsLost: 1, setDifference: 0, pointsFor: 21, pointsAgainst: 21, pointDifference: 0, matchPoints: 1, walkoversAgainst: 0, isTied: true, tieGroupId: 'tie-1', qualificationStatus: 'TIE_UNRESOLVED' as const, teamStatus: 'ACTIVE' as const })), unresolvedTies: [{ tieGroupId: 'tie-1', teamIds: [teamA.id, teamB.id], rank: 1, blocksQualification: true }] }] });
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'BLOCKED', reason: 'UNRESOLVED_TIE_BLOCKS_QUALIFICATION', message: 'Resolve the tie', blockedBy: { groupId: 'group-1', tieGroupId: 'tie-1', teamIds: [teamA.id, teamB.id] } });
    const tieBreak = vi.spyOn(adminApi.competition, 'tieBreak').mockResolvedValue({ data: {}, meta: { requestId: 'request-1' } });
    renderAsAdmin(<StandingsQualification api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} categoryId={category.id} />);
    expect(await screen.findByText(/blocks qualification/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Committee reviewed the recorded playoff.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    await waitFor(() => expect(tieBreak).toHaveBeenCalledWith(expect.anything(), 'group-1', expect.objectContaining({ tieGroupId: 'tie-1' })));
  });

  it('renders bracket rounds, structural positions, progression, and champion', async () => {
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([teamA, teamB]));
    vi.spyOn(adminApi.competition, 'bracket').mockResolvedValue({ categoryId: category.id, championTeamId: teamA.id, bracket: { id: 'bracket-1', stageId: 'stage-2', size: 2, roundCount: 1, seedingStrategy: 'CROSS_GROUP', thirdPlaceMatch: false, rounds: [{ roundNumber: 1, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true }], slots: [{ id: 'database-slot-1', roundNumber: 1, slotIndex: 1, section: 'MAIN', teamId: teamA.id, sourceType: 'QUALIFIER', sourceRef: { group: 'A', rank: 1 }, feedsIntoSlotId: null, isBye: false, seedNumber: 1 }, { id: 'database-slot-2', roundNumber: 1, slotIndex: 2, section: 'MAIN', teamId: teamB.id, sourceType: 'QUALIFIER', sourceRef: { group: 'B', rank: 1 }, feedsIntoSlotId: null, isBye: false, seedNumber: 2 }] }, matches: [{ id: 'match-1', categoryId: category.id, stageId: 'stage-2', groupId: null, bracketSlotId: 'database-slot-1', roundNumber: 1, roundLabel: 'Final', homeTeamId: teamA.id, awayTeamId: teamB.id, courtId: null, scheduledAt: null, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: teamA.id, homeSetsWon: 2, awaySetsWon: 0, revision: 4 }] });
    renderAsAdmin(<BracketAdminView api={new (await import('@/lib/api/client')).ApiClient({ baseUrl: '/api/v1' })} categoryId={category.id} />);
    expect(await screen.findByText('Champion')).toBeInTheDocument();
    expect(screen.getAllByText(/Round 1 · Slot/)).toHaveLength(2);
    expect(screen.getByText('Winner: Alpha')).toBeInTheDocument();
  });
});
