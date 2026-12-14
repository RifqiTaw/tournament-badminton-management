import type { AdminMatchDetail, AdminTeam, TeamMemberPlayer } from '@tournament/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MatchDetailView } from '@/components/admin/match-detail-view';
import { RelayConfigurationCard } from '@/components/admin/relay-configuration-card';
import { adminApi } from '@/lib/api/admin';
import { communitiesApi } from '@/lib/api/communities';

import { SINGLE_MATCH, category, collection, renderAsAdmin, tournament } from './admin-support';

// Records how each view subscribes, so a test can fire the invalidation a socket event causes.
const realtime = vi.hoisted(() => ({ calls: [] as Array<{ subscription: { scope: string; id: string } | null; revision: number | undefined; invalidate: () => void }> }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (subscription: { scope: string; id: string } | null, invalidate: () => void, revision?: number) => {
    realtime.calls.push({ subscription, revision, invalidate });
  },
}));

const person = (id: string, fullName: string): TeamMemberPlayer => ({ id, fullName, displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null });
const roster = (prefix: string, label: string) => [1, 2, 3, 4].map((position) => ({ position, player: person(`${prefix}${position}`, `${label} ${position}`) }));
const squad = (id: string, displayName: string, prefix: string, label: string): AdminTeam => ({
  id, categoryId: 'category-1', displayName, status: 'ACTIVE', seed: null, clubName: null, members: [], roster: roster(prefix, label),
  withdrawnAt: null, withdrawalReason: null, registrationId: null,
});
const alpha = squad('team-a', 'Alpha', 'h', 'Home');
const bravo = squad('team-b', 'Bravo', 'a', 'Away');

const match = (overrides: Partial<AdminMatchDetail>): AdminMatchDetail => ({
  id: 'match-1', categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null,
  roundNumber: 1, roundLabel: 'Putaran 1', homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: null,
  scheduledAt: null, status: 'SCHEDULED', resultType: null, winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision: 0,
  ...SINGLE_MATCH, homeLineup: null, awayLineup: null, sets: [], walkoverAgainstTeamId: null, retiredTeamId: null,
  startedAt: null, completedAt: null,
  scoringRules: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' },
  assignedScorerId: null, ...overrides,
});
const tieMatch = (overrides: Partial<AdminMatchDetail> = {}) => match({ id: 'tie-1', kind: 'TIE', ...overrides });
const rubber = (number: number, discipline: 'SINGLES' | 'DOUBLES', overrides: Partial<AdminMatchDetail> = {}) => match({
  id: `rubber-${number}`, kind: 'RUBBER', parentMatchId: 'tie-1', rubberNumber: number, rubberDiscipline: discipline,
  roundLabel: `Putaran 1 · Partai ${number}`, ...overrides,
});

function mockPage(details: AdminMatchDetail[]) {
  const byId = new Map(details.map((detail) => [detail.id, detail]));
  vi.spyOn(adminApi.matches, 'get').mockImplementation(async (_api, id) => byId.get(id)!);
  vi.spyOn(adminApi.matches, 'list').mockImplementation((async (_api: unknown, query: { parentMatchId?: string }) =>
    collection(query.parentMatchId === undefined ? [] : details.filter((detail) => detail.parentMatchId === query.parentMatchId))) as never);
  vi.spyOn(communitiesApi.members, 'list').mockResolvedValue(collection([]));
  vi.spyOn(adminApi.categories, 'get').mockResolvedValue({ ...category, competitionMode: 'TEAM', rosterSize: 4 });
  vi.spyOn(adminApi.categories, 'list').mockResolvedValue(collection([{ ...category, competitionMode: 'TEAM', rosterSize: 4 }]));
  vi.spyOn(adminApi.courts, 'list').mockResolvedValue(collection([]));
  vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([alpha, bravo]));
  vi.spyOn(adminApi.tournaments, 'get').mockResolvedValue({ ...tournament, matchDurationMinutes: 30 });
}

describe('admin TEAM NORMAL tie', () => {
  beforeEach(() => { realtime.calls.length = 0; });
  afterEach(() => vi.restoreAllMocks());

  it('shows a tie as rubbers won, never as games, with each rubber, its status and its players', async () => {
    mockPage([
      tieMatch({ status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 0 }),
      rubber(1, 'SINGLES', { status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, homeLineup: ['h1'], awayLineup: ['a1'] }),
      rubber(2, 'DOUBLES', { status: 'IN_PROGRESS', homeLineup: ['h2', 'h3'], awayLineup: ['a2', 'a3'], homeSetsWon: 1, awaySetsWon: 1 }),
      rubber(3, 'SINGLES'),
    ]);
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);

    expect(await screen.findByRole('heading', { name: 'Alpha vs Bravo' })).toBeInTheDocument();
    expect(screen.getByText(/Open Singles · pertandingan beregu/)).toBeInTheDocument();
    expect(screen.getByText('Skor partai')).toBeInTheDocument();
    expect(screen.getByLabelText('Skor Alpha')).toHaveTextContent('1');
    expect(screen.getByLabelText('Skor Bravo')).toHaveTextContent('0');
    expect(screen.queryByText('Skor per gim')).not.toBeInTheDocument();
    expect(screen.queryByText('Gim')).not.toBeInTheDocument();

    expect(screen.getByText('Partai 1 · Tunggal')).toBeInTheDocument();
    expect(screen.getByText('Selesai')).toBeInTheDocument();
    expect(screen.getByText('Berlangsung')).toBeInTheDocument();
    expect(screen.getByText('Belum dimulai')).toBeInTheDocument();
    expect(screen.getByText('Home 2 / Home 3')).toBeInTheDocument();
    expect(screen.getByText('Away 1')).toBeInTheDocument();
    expect(screen.getByText(/Susunan pemain terisi 2 dari 3 partai/)).toBeInTheDocument();
    // Only the rubber that has not started can be given a lineup.
    expect(screen.getAllByRole('button', { name: /susunan/ })).toHaveLength(1);
  });

  it('assigns a lineup from the squad rosters and saves it for that rubber', async () => {
    mockPage([tieMatch({ status: 'SCHEDULED' }), rubber(1, 'SINGLES')]);
    const setLineup = vi.spyOn(adminApi.matches, 'setLineup').mockResolvedValue(rubber(1, 'SINGLES', { homeLineup: ['h2'], awayLineup: ['a4'] }));
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Atur susunan' }));
    const home = screen.getByLabelText('Kandang · pemain 1');
    const away = screen.getByLabelText('Tamu · pemain 1');
    // Each side offers only its own squad's roster.
    expect(within(home).getAllByRole('option').map((option) => option.textContent)).toEqual(['Pilih dari skuad…', 'Home 1', 'Home 2', 'Home 3', 'Home 4']);
    expect(within(away).getAllByRole('option').map((option) => option.textContent)).toEqual(['Pilih dari skuad…', 'Away 1', 'Away 2', 'Away 3', 'Away 4']);
    const save = screen.getByRole('button', { name: 'Simpan susunan' });
    expect(save).toBeDisabled();
    fireEvent.change(home, { target: { value: 'h2' } });
    fireEvent.change(away, { target: { value: 'a4' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(setLineup).toHaveBeenCalledWith(expect.anything(), 'rubber-1', { homePlayerIds: ['h2'], awayPlayerIds: ['a4'] }));
  });

  it('offers a mixed pair the man first and the woman second, and holds back a player of unknown gender', async () => {
    mockPage([tieMatch(), rubber(1, 'DOUBLES', { rubberGender: 'MIXED' })]);
    const genders = ['MALE', 'MALE', 'FEMALE', null] as const;
    const gendered = (team: AdminTeam): AdminTeam => ({ ...team, roster: team.roster!.map((member, index) => ({ ...member, gender: genders[index] })) });
    vi.spyOn(adminApi.teams, 'list').mockResolvedValue(collection([gendered(alpha), gendered(bravo)]));
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);

    expect(await screen.findByText('Partai 1 · Ganda Campuran')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Atur susunan' }));
    const texts = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((option) => option.textContent);
    expect(texts('Kandang · putra')).toEqual(['Pilih dari skuad…', 'Home 1', 'Home 2', 'Home 4 (jenis kelamin belum diisi)']);
    expect(texts('Kandang · putri')).toEqual(['Pilih dari skuad…', 'Home 3', 'Home 4 (jenis kelamin belum diisi)']);
    expect(within(screen.getByLabelText('Kandang · putri')).getByRole('option', { name: /Home 4/ })).toBeDisabled();
  });

  it('does not offer a doubles pair the same player twice', async () => {
    mockPage([tieMatch(), rubber(1, 'DOUBLES')]);
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Atur susunan' }));
    fireEvent.change(screen.getByLabelText('Kandang · pemain 1'), { target: { value: 'h1' } });
    expect(within(screen.getByLabelText('Kandang · pemain 2')).getByRole('option', { name: 'Home 1' })).toBeDisabled();
    expect(within(screen.getByLabelText('Kandang · pemain 2')).getByRole('option', { name: 'Home 2' })).toBeEnabled();
  });

  it('shows the server\'s refusal when a lineup is rejected, keeping the form open', async () => {
    mockPage([tieMatch(), rubber(1, 'SINGLES')]);
    const { ApiClientError } = await import('@/lib/api/client');
    vi.spyOn(adminApi.matches, 'setLineup').mockRejectedValue(new ApiClientError(422, { code: 'INVALID_LINEUP', message: 'Pemain harus berasal dari skuad tim ini' }, 'request-1'));
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Atur susunan' }));
    fireEvent.change(screen.getByLabelText('Kandang · pemain 1'), { target: { value: 'h1' } });
    fireEvent.change(screen.getByLabelText('Tamu · pemain 1'), { target: { value: 'a1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan susunan' }));
    expect(await screen.findByText('Pemain harus berasal dari skuad tim ini')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan susunan' })).toBeInTheDocument();
  });

  it('marks rubbers a decided tie no longer needs as unplayed, and explains one still on court', async () => {
    mockPage([
      tieMatch({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeRubbersWon: 2, awayRubbersWon: 0 }),
      rubber(1, 'SINGLES', { status: 'COMPLETED', winnerTeamId: 'team-a', resultType: 'NORMAL', homeSetsWon: 2 }),
      rubber(2, 'DOUBLES', { status: 'COMPLETED', winnerTeamId: 'team-a', resultType: 'NORMAL', homeSetsWon: 2 }),
      rubber(3, 'SINGLES', { status: 'CANCELLED' }),
      rubber(4, 'SINGLES', { status: 'IN_PROGRESS' }),
    ]);
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);

    expect(await screen.findByText('Tidak dimainkan')).toBeInTheDocument();
    expect(screen.queryByText('Dibatalkan')).not.toBeInTheDocument();
    expect(screen.getByText(/jadi partai ini tidak perlu dimainkan/)).toBeInTheDocument();
    expect(screen.getByText(/partai ini tidak mengubah pemenang/)).toBeInTheDocument();
    expect(screen.getByText(/Pemenang beregu sudah ditentukan; partai yang belum dimainkan/)).toBeInTheDocument();
    // A decided tie takes no more lineups.
    expect(screen.queryByRole('button', { name: /susunan/ })).not.toBeInTheDocument();
  });

  it('says a walkover tie\'s rubbers were never played because of the walkover', async () => {
    mockPage([
      tieMatch({ status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: 'team-a' }),
      rubber(1, 'SINGLES', { status: 'CANCELLED' }),
    ]);
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);
    expect(await screen.findByText('Beregu dimenangkan lewat walkover.')).toBeInTheDocument();
  });

  it('shows a rubber under its tie: link back, tie score, lineup, and no schedule of its own', async () => {
    mockPage([
      tieMatch({ status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 0 }),
      rubber(2, 'DOUBLES', { status: 'IN_PROGRESS', homeLineup: ['h1', 'h2'], awayLineup: ['a1', 'a2'], homeSetsWon: 1, awaySetsWon: 1 }),
    ]);
    renderAsAdmin(<MatchDetailView matchId="rubber-2" />);

    expect(await screen.findByText(/Open Singles · Partai 2 · Ganda/)).toBeInTheDocument();
    const back = screen.getByRole('link', { name: /Pertandingan beregu · Putaran 1/ });
    expect(back).toHaveAttribute('href', expect.stringMatching(/^\/admin\/matches\/tie-1/));
    expect(screen.getByText('1–0')).toBeInTheDocument();
    expect(screen.getByText('Skor per gim')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Simpan jadwal' })).not.toBeInTheDocument();
    expect(screen.getByText(/Ubah jadwalnya di halaman pertandingan beregu/)).toBeInTheDocument();
  });

  it('refreshes a tie from category events (its rubbers change while its own revision stands still)', async () => {
    mockPage([tieMatch({ revision: 7 }), rubber(1, 'SINGLES')]);
    renderAsAdmin(<MatchDetailView matchId="tie-1" />);
    await screen.findByRole('heading', { name: 'Alpha vs Bravo' });
    const last = realtime.calls.at(-1)!;
    expect(last.subscription).toEqual({ scope: 'CATEGORY', id: 'category-1' });
    expect(last.revision).toBeUndefined();

    const get = vi.mocked(adminApi.matches.get);
    const before = get.mock.calls.length;
    last.invalidate();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(before));
  });

  it('keeps an ordinary match on its own revision-checked room', async () => {
    mockPage([match({ id: 'match-1', revision: 3 })]);
    renderAsAdmin(<MatchDetailView matchId="match-1" />);
    await screen.findByRole('heading', { name: 'Alpha vs Bravo' });
    const last = realtime.calls.at(-1)!;
    expect(last.subscription).toEqual({ scope: 'MATCH', id: 'match-1' });
    expect(last.revision).toBe(3);
    expect(screen.getByText(/Open Singles · kelola pertandingan/)).toBeInTheDocument();
    expect(screen.getByText('Skor per gim')).toBeInTheDocument();
    expect(screen.queryByText('Partai')).not.toBeInTheDocument();
  });
});

describe('admin relay segments', () => {
  afterEach(() => vi.restoreAllMocks());

  it('gives every checkpoint a kind, and saves none while all are open doubles', async () => {
    const update = vi.spyOn(adminApi.categories, 'update').mockResolvedValue(category);
    const relay = { ...category, competitionMode: 'TEAM' as const, teamMatchFormat: 'RELAY' as const, status: 'DRAFT' as const, relayCheckpoints: [20, 40] };
    renderAsAdmin(<RelayConfigurationCard api={{} as never} category={relay} onSaved={async () => undefined} />);
    const save = await screen.findByRole('button', { name: 'Simpan checkpoint' });

    fireEvent.click(save);
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.anything(), relay.id, { relayCheckpoints: [20, 40], relaySegments: null }));

    fireEvent.change(screen.getByLabelText('Checkpoint estafet'), { target: { value: '20,40,60' } });
    fireEvent.change(screen.getByLabelText('Segmen 3 · sampai 60'), { target: { value: 'SINGLES:MALE' } });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.anything(), relay.id, {
      relayCheckpoints: [20, 40, 60],
      relaySegments: [{ discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'SINGLES', gender: 'MALE' }],
    }));
  });
});
