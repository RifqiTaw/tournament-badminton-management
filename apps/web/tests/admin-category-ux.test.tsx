import type { AdminStage, AdminTeam, TournamentConfiguration } from '@tournament/contracts';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CategoryDetailView } from '@/components/admin/category-detail-view';
import { ConfigurationEditor } from '@/components/admin/configuration-editor';
import { StagesWorkspace } from '@/components/admin/stages-workspace';
import { AuthProvider } from '@/components/auth/auth-provider';
import { RealtimeProvider } from '@/components/realtime/realtime-provider';
import { ToastProvider } from '@/components/ui/toast';
import { adminApi } from '@/lib/api/admin';
import { ApiClient, ApiClientError } from '@/lib/api/client';

import { adminCommunity, adminUser, category, collection, configuration, renderAsAdmin } from './admin-support';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: navigation.replace, refresh: vi.fn() }),
  usePathname: () => '/admin/categories/category-1',
  useSearchParams: () => new URLSearchParams(),
}));

// Lets a test fire the realtime "category changed" event that every open tab reacts to.
const realtime = vi.hoisted(() => ({ invalidators: [] as Array<() => void> }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (_subscription: unknown, invalidate: () => void) => { realtime.invalidators.push(invalidate); },
}));

const api = new ApiClient({ baseUrl: '/api/v1' });
const member = { id: 'player-1', fullName: 'A', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };
const alpha: AdminTeam = { id: 'team-a', categoryId: category.id, displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: null, members: [{ position: 1, player: member }], withdrawnAt: null, withdrawalReason: null, registrationId: null };
const bravo: AdminTeam = { ...alpha, id: 'team-b', displayName: 'Bravo', seed: 2 };

describe('category workspace UX', () => {
  beforeEach(() => { realtime.invalidators.length = 0; navigation.replace.mockReset(); });
  afterEach(() => vi.restoreAllMocks());

  it('stays on the active tab when the category reloads after a change', async () => {
    const get = vi.spyOn(adminApi.categories, 'get').mockResolvedValue(category);
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<CategoryDetailView categoryId={category.id} />);
    const stagesTab = await screen.findByRole('tab', { name: 'Stages & draw' });
    fireEvent.mouseDown(stagesTab);
    expect(await screen.findByText('No stage plan yet')).toBeInTheDocument();
    expect(navigation.replace).toHaveBeenCalledWith('/admin/categories/category-1?tab=stages', { scroll: false });

    const loadsBefore = get.mock.calls.length;
    for (const invalidate of realtime.invalidators) invalidate();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(loadsBefore));
    await waitFor(() => expect(screen.queryByText('Loading category…')).not.toBeInTheDocument());
    expect(screen.getByRole('tab', { name: 'Stages & draw' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('No stage plan yet')).toBeInTheDocument();
  });

  it('derives which stages run from the format instead of enabled switches, and toasts the save', async () => {
    const stored: TournamentConfiguration = { ...configuration, knockout: { ...configuration.knockout, enabled: false } };
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(stored);
    const save = vi.spyOn(adminApi.categories, 'saveConfiguration').mockResolvedValue(configuration);
    render(<ToastProvider><AuthProvider initialSession={{ accessToken: 'token', user: adminUser, communities: [adminCommunity], assignments: [] }}><RealtimeProvider><ConfigurationEditor api={api} category={category} /></RealtimeProvider></AuthProvider></ToastProvider>);
    expect(await screen.findByLabelText('Points to win')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Enabled' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), category.id, expect.objectContaining({ groupStage: expect.objectContaining({ enabled: true }), knockout: expect.objectContaining({ enabled: true }) })));
    // Announced once, as a toast — not repeated inline.
    expect(await screen.findAllByText('Configuration saved.')).toHaveLength(1);
  });

  it('hides group, qualification and draw rules for single elimination', async () => {
    const singleElimination: TournamentConfiguration = { ...configuration, format: 'SINGLE_ELIMINATION', groupStage: { ...configuration.groupStage, enabled: false } };
    vi.spyOn(adminApi.categories, 'configuration').mockResolvedValue(singleElimination);
    renderAsAdmin(<ConfigurationEditor api={api} category={{ ...category, format: 'SINGLE_ELIMINATION' }} />);
    expect(await screen.findByText(/Single elimination — every team goes straight/)).toBeInTheDocument();
    expect(screen.queryByText('Group stage')).not.toBeInTheDocument();
    expect(screen.queryByText('Qualification')).not.toBeInTheDocument();
    expect(screen.queryByText('Group draw')).not.toBeInTheDocument();
    expect(screen.getByText('Knockout')).toBeInTheDocument();
  });

  it('places labelled qualifiers into the bracket by hand and generates exactly that bracket', async () => {
    const groupStage: AdminStage = { id: 'stage-g', categoryId: category.id, sequence: 1, name: 'Group Stage', type: 'GROUP', status: 'COMPLETED', activatedAt: null, completedAt: null, configSnapshot: configuration };
    const knockout: AdminStage = { ...groupStage, id: 'stage-k', sequence: 2, name: 'Knockout Stage', type: 'KNOCKOUT', status: 'ACTIVE' };
    vi.spyOn(adminApi.stages, 'list').mockResolvedValue(collection([groupStage, knockout]));
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([alpha, bravo]));
    vi.spyOn(adminApi.stages, 'groups').mockResolvedValue(collection([
      { id: 'group-a', stageId: 'stage-g', name: 'Group A', displayOrder: 0, status: 'COMPLETED', memberships: [] },
      { id: 'group-b', stageId: 'stage-g', name: 'Group B', displayOrder: 1, status: 'COMPLETED', memberships: [] },
    ]));
    vi.spyOn(adminApi.matches, 'list').mockResolvedValue(collection([]));
    vi.spyOn(adminApi.competition, 'bracket').mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'Bracket was not found' }, 'request-1'));
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'RESOLVED', warnings: [], qualifiers: [
      { teamId: alpha.id, groupId: 'group-a', groupRank: 1, seed: 1, viaBestThird: false },
      { teamId: bravo.id, groupId: 'group-b', groupRank: 2, seed: 2, viaBestThird: false },
    ] });
    const preview = vi.spyOn(adminApi.stages, 'previewBracket').mockResolvedValue({ size: 2, roundCount: 1, byeCount: 0, warnings: [], firstRoundPairings: [{ slotIndexA: 1, slotIndexB: 2, teamIdA: alpha.id, teamIdB: bravo.id }] });
    const generate = vi.spyOn(adminApi.stages, 'generateBracket').mockResolvedValue({} as Awaited<ReturnType<typeof adminApi.stages.generateBracket>>);
    renderAsAdmin(<StagesWorkspace api={api} category={category} />);

    expect(await screen.findByText('Winner · Group A')).toBeInTheDocument();
    expect(screen.getByText('Runner-up · Group B')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Auto (seeding rules)' }));
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith(expect.anything(), knockout.id, expect.objectContaining({ seedingStrategy: 'CROSS_GROUP' })));
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Slot 1' })).getByText('Alpha')).toBeInTheDocument());

    // Moving Bravo onto Alpha's slot swaps the two.
    fireEvent.change(screen.getByLabelText('Slot for Bravo'), { target: { value: '1' } });
    expect(within(screen.getByRole('group', { name: 'Slot 1' })).getByText('Bravo')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Slot 2' })).getByText('Alpha')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Generate bracket' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(generate).toHaveBeenCalledWith(expect.anything(), knockout.id, { seedingStrategy: 'MANUAL', manualPlacement: { 1: bravo.id, 2: alpha.id } }));
  });
});

describe('standings and courts empty states', () => {
  afterEach(() => vi.restoreAllMocks());

  it('explains that standings appear only after the group stage is activated', async () => {
    const { StandingsQualification } = await import('@/components/admin/standings-qualification');
    vi.spyOn(adminApi.competition, 'standings').mockResolvedValue({ categoryId: category.id, computedAt: null, tables: [] });
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'BLOCKED', reason: 'GROUP_INCOMPLETE', message: 'Groups are not complete' } as never);
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<StandingsQualification api={api} categoryId={category.id} />);
    expect(await screen.findByText('No standings yet')).toBeInTheDocument();
    expect(screen.queryByText('Qualification')).not.toBeInTheDocument();
  });

  it('shows the load error instead of spinning forever', async () => {
    const { StandingsQualification } = await import('@/components/admin/standings-qualification');
    vi.spyOn(adminApi.competition, 'standings').mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'Category was not found' } as never, 'req-1'));
    vi.spyOn(adminApi.competition, 'qualification').mockResolvedValue({ status: 'BLOCKED', reason: 'GROUP_INCOMPLETE', message: 'x' } as never);
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([]));
    renderAsAdmin(<StandingsQualification api={api} categoryId={category.id} />);
    expect(await screen.findByText(/Category was not found/)).toBeInTheDocument();
  });

  it('names the court field when the name is blank and only enables Add once it is filled', async () => {
    const { CourtsView } = await import('@/components/admin/courts-view');
    vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([]));
    const create = vi.spyOn(adminApi.courts, 'create').mockResolvedValue({ id: 'court-1', tournamentId: 't1', name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' } as never);
    renderAsAdmin(<CourtsView tournamentId="t1" />);
    const add = await screen.findByRole('button', { name: /Add court/ });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Court name'), { target: { value: '   ' } });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Court name'), { target: { value: ' Court 1 ' } });
    fireEvent.click(add);
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.anything(), 't1', { name: 'Court 1', displayOrder: 0 }));
    expect(await screen.findByText('Court 1')).toBeInTheDocument();
  });
});
