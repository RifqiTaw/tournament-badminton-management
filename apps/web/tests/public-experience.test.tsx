import type { BracketView as BracketViewData, CategoryDetail, CategoryStandings, Group, MatchDetail, MatchSummary, Stage, Team, TournamentDetail, TournamentSummary } from '@tournament/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BracketView } from '@/components/public/bracket-view';
import { CategoryCards, CategoryHeader, CategoryOverview, GroupsView, MatchDetailView, PublicMatches, StandingsView, TournamentList, TournamentOverview } from '@/components/public/public-views';
import { ErrorState, LoadingState } from '@/components/ui/states';

import { renderWithProviders as render } from './scorer-support';

const tournament: TournamentDetail = {
  id: 'event-1', slug: 'city-open', name: 'City Open', status: 'IN_PROGRESS', startDate: '2026-10-01', endDate: '2026-10-03', venue: 'Sports Hall', organizerName: 'Association', timezone: 'Asia/Makassar', description: 'Annual city championship', publishedAt: '2026-09-01T00:00:00.000Z', categoryCount: 1,
  courts: [{ id: 'court-1', name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' }],
};
const category: CategoryDetail = {
  id: 'category-1', tournamentId: tournament.id, name: 'Open Singles', code: 'OS', discipline: 'SINGLES', competitionMode: 'INDIVIDUAL', rosterSize: null, teamMatchFormat: null, tieRubbers: null, format: 'GROUP_KNOCKOUT', status: 'GROUP_STAGE', displayOrder: 0, minTeams: 2, maxTeams: 16, confirmedTeams: 2,
  formatSummary: { scoring: 'Best of 3, gim sampai 21 poin', groupStage: '1 grup, 1 teratas lolos', knockout: 'bagan dibulatkan ke 2/4/8/16' },
};
const player = (id: string, fullName: string) => ({ id, fullName, displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null });
const teams: Team[] = [
  { id: 'team-a', categoryId: category.id, displayName: 'Alpha', status: 'ACTIVE', seed: 1, clubName: 'North Club', members: [{ position: 1, player: player('player-a', 'Alice') }], roster: null },
  { id: 'team-b', categoryId: category.id, displayName: 'Bravo', status: 'ACTIVE', seed: 2, clubName: 'South Club', members: [{ position: 1, player: player('player-b', 'Bob') }], roster: null },
];
const scheduled: MatchSummary = { id: 'match-upcoming', categoryId: category.id, stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null, roundNumber: 1, roundLabel: 'Round 1', homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: 'court-1', scheduledAt: '2026-10-01T09:00:00.000Z', status: 'SCHEDULED', resultType: null, winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision: 0, kind: 'SINGLE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null, homeRubbersWon: 0, awayRubbersWon: 0 };
const completed: MatchSummary = { ...scheduled, id: 'match-completed', status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, awaySetsWon: 0, revision: 6 };
const matchDetail: MatchDetail = { ...completed, homeLineup: null, awayLineup: null, sets: [{ setNumber: 1, homeScore: 21, awayScore: 12, status: 'COMPLETED', winner: 'HOME' }, { setNumber: 2, homeScore: 21, awayScore: 17, status: 'COMPLETED', winner: 'HOME' }], walkoverAgainstTeamId: null, retiredTeamId: null, startedAt: '2026-10-01T09:00:00.000Z', completedAt: '2026-10-01T09:35:00.000Z', scoringRules: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' } };

describe('public tournament experience', () => {
  it('shows live game points separately from completed games and stops live messaging when cancelled', () => {
    const live: MatchDetail = { ...matchDetail, status: 'IN_PROGRESS', winnerTeamId: null, homeSetsWon: 1, awaySetsWon: 0, sets: [matchDetail.sets[0], { setNumber: 2, homeScore: 14, awayScore: 11, status: 'IN_PROGRESS', winner: null }] };
    const { rerender } = render(<MatchDetailView match={live} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByRole('status', { name: 'Poin gim 2' })).toHaveTextContent('Alpha: 14');
    expect(screen.getByRole('status', { name: 'Poin gim 2' })).toHaveTextContent('Bravo: 11');
    expect(screen.getByLabelText('Alpha: 21 poin')).toBeInTheDocument();
    expect(screen.queryByText('Gim 3')).not.toBeInTheDocument();
    expect(screen.getAllByText('Berlangsung').length).toBeGreaterThan(0);
    rerender(<MatchDetailView match={{ ...live, status: 'CANCELLED' }} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByText('Skor yang tercatat sebelum pertandingan dibatalkan.')).toBeInTheDocument();
    expect(screen.queryByText('Berlangsung')).not.toBeInTheDocument();
  });

  it('shows how long a live match has been going, and its final length once it is over', () => {
    const startedAt = new Date(Date.now() - (25 * 60 + 3) * 1000).toISOString();
    const live: MatchDetail = {
      ...matchDetail, status: 'IN_PROGRESS', winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, startedAt, completedAt: null,
      sets: [{ setNumber: 1, homeScore: 8, awayScore: 6, status: 'IN_PROGRESS', winner: null }],
    };
    const { rerender } = render(<MatchDetailView match={live} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByRole('timer')).toHaveAccessibleName(/^Durasi pertandingan 25:0[3-4]$/);
    const completedAt = new Date(Date.parse(startedAt) + (41 * 60 + 9) * 1000).toISOString();
    rerender(<MatchDetailView match={{ ...live, status: 'COMPLETED', completedAt, sets: [{ ...live.sets[0]!, homeScore: 21, status: 'COMPLETED', winner: 'HOME' }] }} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByRole('timer')).toHaveAccessibleName('Durasi pertandingan 41:09');
  });

  it('shows the serving player on a live public match and follows service changes in doubles', () => {
    const doublesTeams: Team[] = [
      { ...teams[0], displayName: 'Alice / Ada', members: [...teams[0].members, { position: 2, player: player('player-c', 'Ada') }] },
      { ...teams[1], displayName: 'Bob / Ben', members: [...teams[1].members, { position: 2, player: player('player-d', 'Ben') }] },
    ];
    const live: MatchDetail = {
      ...matchDetail,
      status: 'IN_PROGRESS',
      winnerTeamId: null,
      homeSetsWon: 0,
      awaySetsWon: 0,
      sets: [{ setNumber: 1, homeScore: 8, awayScore: 6, status: 'IN_PROGRESS', winner: null, serviceState: { side: 'HOME', playerIndex: 1, homeRight: 1, awayRight: 0 } }],
    };
    const { rerender } = render(<MatchDetailView match={live} category={category} tournament={tournament} teams={doublesTeams} />);
    expect(screen.getByLabelText('Ada sedang servis')).toBeInTheDocument();
    expect(screen.getByText('Servis: Ada')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Poin gim 1' })).toHaveTextContent('Alice / Ada: 8');

    rerender(<MatchDetailView match={{ ...live, sets: [{ ...live.sets[0], homeScore: 8, awayScore: 7, serviceState: { side: 'AWAY', playerIndex: 0, homeRight: 1, awayRight: 0 } }] }} category={category} tournament={tournament} teams={doublesTeams} />);
    expect(screen.queryByLabelText('Ada sedang servis')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Bob sedang servis')).toBeInTheDocument();
    expect(screen.getByText('Servis: Bob')).toBeInTheDocument();
  });

  const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  beforeAll(() => {
    // jsdom does not implement the browser scrolling used by Radix Select.
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  });
  afterAll(() => {
    if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoView);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });
  it('names a side by the community that registered it, once, not by its players\' own clubs', () => {
    const pair = {
      ...teams[0]!,
      clubName: 'PB SONIC',
      members: [
        { position: 1 as const, player: { ...player('player-a', 'Darmana'), club: 'Independent' } },
        { position: 2 as const, player: { ...player('player-c', 'GUSTI SUPARDANA'), club: 'HAPPY BC' } },
      ],
    };
    const unregistered = { ...teams[1]!, clubName: null, members: [{ position: 1 as const, player: { ...player('player-b', 'Bob'), club: 'PB Asal' } }] };
    render(<PublicMatches matches={[scheduled]} teams={[pair, unregistered]} courts={tournament.courts} slug={tournament.slug} categories={[category]} />);
    expect(screen.getAllByText('PB SONIC')).toHaveLength(1);
    expect(screen.queryByText('Independent')).not.toBeInTheDocument();
    expect(screen.queryByText('HAPPY BC')).not.toBeInTheDocument();
    // A team registered without a community still shows its player's own club.
    expect(screen.getByText('PB Asal')).toBeInTheDocument();
  });

  it('searches players, teams and clubs without a court filter, and displays category links', () => {
    render(<PublicMatches matches={[scheduled, { ...scheduled, id: 'unassigned', courtId: null }]} teams={teams} courts={tournament.courts} slug={tournament.slug} categories={[category]} />);
    expect(screen.getAllByRole('link', { name: 'Open Singles' })[0]).toHaveAttribute('href', '/tournaments/city-open/category/category-1');
    const search = screen.getByRole('searchbox', { name: 'Cari pemain atau tim' });
    fireEvent.change(search, { target: { value: '  ALICE  ' } });
    expect(screen.getAllByRole('link', { name: 'Detail pertandingan' })).toHaveLength(2);
    expect(screen.queryByRole('combobox', { name: 'Lapangan' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Alice')).toHaveLength(2);
    expect(screen.getAllByText('North Club')).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'North Club' } });
    expect(screen.getAllByRole('link', { name: 'Detail pertandingan' })).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'nobody' } });
    expect(screen.getByText('Tidak ada pertandingan yang cocok')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset filter' }));
    expect(search).toHaveValue('');
    expect(screen.getAllByRole('link', { name: 'Detail pertandingan' })).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'bravo' } });
    expect(screen.getAllByRole('link', { name: 'Detail pertandingan' })).toHaveLength(2);
  });

  it('finds a squad member by their display name', () => {
    const squad = { ...teams[0], members: [], roster: [{ position: 1, player: { ...player('roster-1', 'Rizki Pratama'), displayName: 'Kiki' } }] };
    render(<PublicMatches matches={[scheduled]} teams={[squad, teams[1]]} courts={tournament.courts} slug={tournament.slug} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'kiki' } });
    expect(screen.getByRole('link', { name: 'Detail pertandingan' })).toBeInTheDocument();
  });

  it.each(['upcoming', 'completed'] as const)('orders %s by scheduled date and time, with unscheduled matches last', (mode) => {
    const base = mode === 'completed' ? completed : scheduled;
    const matches: MatchSummary[] = [
      { ...base, id: 'no-time', scheduledAt: null },
      { ...base, id: 'next-day', scheduledAt: '2026-10-02T00:00:00Z' },
      { ...base, id: 'late', scheduledAt: '2026-10-01T04:00:00Z', status: mode === 'upcoming' ? 'IN_PROGRESS' : 'COMPLETED' },
      { ...base, id: 'early', scheduledAt: '2026-10-01T00:00:00Z' },
      { ...base, id: 'same-time', scheduledAt: '2026-10-01T00:00:00Z' },
    ];
    render(<PublicMatches matches={matches} teams={teams} courts={tournament.courts} slug={tournament.slug} mode={mode} timezone="Asia/Makassar" />);
    expect(screen.getAllByRole('link', { name: 'Detail pertandingan' }).map((link) => link.getAttribute('href')?.split('/').pop())).toEqual(['early', 'same-time', 'late', 'next-day', 'no-time']);
    expect(screen.getAllByRole('heading', { name: 'Pukul 08.00' })).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Pukul 12.00' })).toBeInTheDocument();
    expect(matches[0].id).toBe('no-time');
  });

  it('opens on today in the tournament time zone, and on every day when today has no matches', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 1 Oct 23:30 UTC is already 2 Oct 07:30 in Makassar.
      vi.setSystemTime(new Date('2026-10-01T23:30:00Z'));
      const nextDay: MatchSummary = { ...scheduled, id: 'next-day', scheduledAt: '2026-10-02T01:00:00Z' };
      const { unmount } = render(<PublicMatches matches={[scheduled, nextDay]} teams={teams} courts={tournament.courts} slug={tournament.slug} timezone="Asia/Makassar" />);
      expect(screen.getByLabelText('Hari pertandingan')).toHaveValue('2026-10-02');
      expect(screen.getAllByRole('link', { name: 'Detail pertandingan' }).map((link) => link.getAttribute('href')?.split('/').pop())).toEqual(['next-day']);
      // "Reset filter" goes back to today, and "Semua hari" stays one choice away.
      fireEvent.change(screen.getByLabelText('Hari pertandingan'), { target: { value: 'all' } });
      expect(screen.getAllByRole('link', { name: 'Detail pertandingan' })).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Reset filter' }));
      expect(screen.getByLabelText('Hari pertandingan')).toHaveValue('2026-10-02');
      unmount();

      vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
      render(<PublicMatches matches={[scheduled, nextDay]} teams={teams} courts={tournament.courts} slug={tournament.slug} timezone="Asia/Makassar" />);
      expect(screen.getByLabelText('Hari pertandingan')).toHaveValue('all');
      expect(screen.queryByRole('button', { name: 'Reset filter' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps matches without a date in view on the day filter, since they are played today', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-01T03:00:00Z'));
      const undated: MatchSummary = { ...scheduled, id: 'final-no-date', scheduledAt: null, status: 'IN_PROGRESS' };
      const nextDay: MatchSummary = { ...scheduled, id: 'next-day', scheduledAt: '2026-10-02T01:00:00Z' };
      render(<PublicMatches matches={[scheduled, undated, nextDay]} teams={teams} courts={tournament.courts} slug={tournament.slug} timezone="Asia/Makassar" />);
      expect(screen.getByLabelText('Hari pertandingan')).toHaveValue('2026-10-01');
      fireEvent.change(screen.getByLabelText('Status pertandingan'), { target: { value: 'IN_PROGRESS' } });
      expect(screen.getAllByRole('link', { name: 'Detail pertandingan' }).map((link) => link.getAttribute('href')?.split('/').pop())).toEqual(['final-no-date']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts a match given a day but no time on its day, under its turn, after the timed matches', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-01T03:00:00Z'));
      const turn2: MatchSummary = { ...scheduled, id: 'final-2', scheduledAt: null, scheduledDay: '2026-10-01', turn: 2 };
      const turn1: MatchSummary = { ...scheduled, id: 'final-1', scheduledAt: null, scheduledDay: '2026-10-01', turn: 1 };
      const nextDay: MatchSummary = { ...scheduled, id: 'next-day', scheduledAt: '2026-10-02T01:00:00Z' };
      render(<PublicMatches matches={[turn2, nextDay, turn1, scheduled]} teams={teams} courts={tournament.courts} slug={tournament.slug} timezone="Asia/Makassar" />);
      expect(screen.getByLabelText('Hari pertandingan')).toHaveValue('2026-10-01');
      expect(screen.getAllByRole('link', { name: 'Detail pertandingan' }).map((link) => link.getAttribute('href')?.split('/').pop())).toEqual([scheduled.id, 'final-1', 'final-2']);
      expect(screen.getByRole('heading', { name: 'Giliran #1' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Giliran #2' })).toBeInTheDocument();
      expect(screen.queryByText('Belum dijadwalkan')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists the matches of one time by court order, Court 1 first, then those still waiting for a court', () => {
    const courts = [
      { id: 'court-1', name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' as const },
      { id: 'court-2', name: 'Court 2', displayOrder: 1, status: 'AVAILABLE' as const },
      { id: 'court-3', name: 'Court 3', displayOrder: 2, status: 'AVAILABLE' as const },
    ];
    const at = '2026-10-01T08:00:00Z';
    const matches: MatchSummary[] = [
      { ...scheduled, id: 'waiting-first', courtId: null, scheduledAt: at },
      { ...scheduled, id: 'on-court-3', courtId: 'court-3', scheduledAt: at },
      { ...scheduled, id: 'waiting-second', courtId: null, scheduledAt: at },
      { ...scheduled, id: 'on-court-1', courtId: 'court-1', scheduledAt: at },
      { ...scheduled, id: 'on-court-2', courtId: 'court-2', scheduledAt: at },
    ];
    render(<PublicMatches matches={matches} teams={teams} courts={courts} slug={tournament.slug} timezone="Asia/Makassar" />);
    expect(screen.getAllByRole('link', { name: 'Detail pertandingan' }).map((link) => link.getAttribute('href')?.split('/').pop()))
      .toEqual(['on-court-1', 'on-court-2', 'on-court-3', 'waiting-first', 'waiting-second']);
  });

  it('combines category, local day and status filters across grid and list while retaining filters after refresh', () => {
    const other = { ...category, id: 'category-2', name: 'Mixed Doubles' };
    const live: MatchSummary = { ...scheduled, id: 'local-next-day', status: 'IN_PROGRESS', categoryId: other.id, scheduledAt: '2026-10-01T17:00:00Z' };
    const renderMatches = (items: MatchSummary[]) => <PublicMatches matches={items} teams={teams} courts={tournament.courts} slug={tournament.slug} categories={[category, other]} timezone="Asia/Makassar" />;
    const { rerender } = render(renderMatches([scheduled, completed, live]));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Mixed Doubles' } });
    expect(screen.getByRole('status')).toHaveTextContent('Menampilkan 1 dari 3');
    fireEvent.click(screen.getByRole('button', { name: 'Reset filter' }));
    fireEvent.change(screen.getByLabelText('Kategori'), { target: { value: other.id } });
    fireEvent.change(screen.getByLabelText('Hari pertandingan'), { target: { value: '2026-10-02' } });
    fireEvent.change(screen.getByLabelText('Status pertandingan'), { target: { value: 'IN_PROGRESS' } });
    expect(screen.getByRole('link', { name: 'Detail pertandingan' })).toHaveAttribute('href', '/tournaments/city-open/matches/local-next-day');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('link', { name: /Detail pertandingan/ })).toHaveAttribute('href', '/tournaments/city-open/matches/local-next-day');
    rerender(renderMatches([scheduled, completed, { ...live, status: 'COMPLETED' }]));
    expect(screen.getByText('Tidak ada pertandingan yang cocok')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Status pertandingan'), { target: { value: 'COMPLETED' } });
    expect(screen.getByRole('status')).toHaveTextContent('Menampilkan 1 dari 3');
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
    expect(screen.getByRole('link', { name: 'Detail pertandingan' })).toHaveAttribute('href', '/tournaments/city-open/matches/local-next-day');
  });

  it('renders tournament discovery and its empty state', () => {
    const { rerender } = render(<TournamentList tournaments={[tournament satisfies TournamentSummary]} />);
    expect(screen.getByText('City Open')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lihat turnamen City Open' })).toHaveAttribute('href', '/tournaments/city-open');
    expect(screen.getByText('Berlangsung')).toBeInTheDocument();
    rerender(<TournamentList tournaments={[]} />);
    expect(screen.getByText('Belum ada turnamen')).toBeInTheDocument();
  });

  it('shows public tournament detail and categories', () => {
    const { unmount } = render(<TournamentOverview tournament={tournament} categories={[category]} />);
    expect(screen.getByText('Sports Hall')).toBeInTheDocument();
    expect(screen.getByText('Asia/Makassar')).toBeInTheDocument();
    unmount();
    render(<CategoryCards slug={tournament.slug} categories={[category]} />);
    expect(screen.getByText('Best of 3, gim sampai 21 poin')).toBeInTheDocument();
    expect(screen.getByText('Tunggal · Fase grup + sistem gugur')).toBeInTheDocument();
  });

  it('provides category navigation and server-provided stage status', () => {
    const stages: Stage[] = [{ id: 'stage-1', categoryId: category.id, sequence: 1, name: 'Fase Grup', type: 'GROUP', status: 'ACTIVE', activatedAt: null, completedAt: null }];
    render(<><CategoryHeader tournament={tournament} category={category} active="overview" /><CategoryOverview category={category} teams={teams} stages={stages} /></>);
    expect(screen.getByRole('link', { name: 'Klasemen' })).toHaveAttribute('href', '/tournaments/city-open/category/category-1/standings');
    expect(screen.getByText('Berjalan')).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('North Club')).toBeInTheDocument();
  });

  it('names a group-stage-only category by its format', () => {
    render(<CategoryCards slug={tournament.slug} categories={[{ ...category, formatSummary: { ...category.formatSummary, knockout: null } }]} />);
    expect(screen.getByText('Tunggal · Fase grup saja')).toBeInTheDocument();
  });

  it('renders group participants and their fixtures', () => {
    const groups: Group[] = [{ id: 'group-1', stageId: 'stage-1', name: 'Grup A', displayOrder: 0, status: 'IN_PROGRESS', memberships: [{ teamId: 'team-a', position: 1, assignmentMethod: 'SEEDED' }, { teamId: 'team-b', position: 2, assignmentMethod: 'RANDOM' }] }];
    render(<GroupsView groups={groups} teams={teams} matches={[scheduled]} slug={tournament.slug} />);
    expect(screen.getByText('Grup A')).toBeInTheDocument();
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Detail pertandingan' })).toBeInTheDocument();
  });

  it('renders API standings, qualification indicators, and unresolved ties', () => {
    const standings: CategoryStandings = { categoryId: category.id, computedAt: null, tables: [{ groupId: 'group-1', groupName: 'Grup A', isComplete: true, rows: [{ teamId: 'team-a', rank: 1, played: 1, wins: 1, losses: 0, setsWon: 2, setsLost: 0, setDifference: 2, pointsFor: 42, pointsAgainst: 20, pointDifference: 22, matchPoints: 2, walkoversAgainst: 0, isTied: true, tieGroupId: 'tie-1', qualificationStatus: 'TIE_UNRESOLVED', teamStatus: 'ACTIVE' }, { teamId: 'team-b', rank: 1, played: 1, wins: 0, losses: 1, setsWon: 0, setsLost: 2, setDifference: -2, pointsFor: 20, pointsAgainst: 42, pointDifference: -22, matchPoints: 0, walkoversAgainst: 0, isTied: true, tieGroupId: 'tie-1', qualificationStatus: 'TIE_UNRESOLVED', teamStatus: 'ACTIVE' }], unresolvedTies: [{ tieGroupId: 'tie-1', teamIds: ['team-a', 'team-b'], rank: 1, blocksQualification: true }] }] };
    render(<StandingsView standings={standings} teams={teams} />);
    expect(screen.getAllByText('Seri belum diputuskan')).toHaveLength(2);
    expect(screen.getByText(/menunggu keputusan panitia/i)).toBeInTheDocument();
  });

  it('separates upcoming matches from completed results', () => {
    const { rerender } = render(<PublicMatches matches={[scheduled, completed]} teams={teams} courts={tournament.courts} slug={tournament.slug} mode="upcoming" />);
    expect(screen.getByText('Terjadwal')).toBeInTheDocument();
    expect(screen.queryByText('Pemenang: Alpha.')).not.toBeInTheDocument();
    rerender(<PublicMatches matches={[scheduled, completed]} teams={teams} courts={tournament.courts} slug={tournament.slug} mode="completed" />);
    expect(screen.getByText('Pemenang: Alpha.')).toBeInTheDocument();
  });

  it('marks the declared winning side in list and grid without marking an active match', () => {
    const awayResult: MatchSummary = { ...completed, id: 'away-result', winnerTeamId: 'team-b', homeSetsWon: 0, awaySetsWon: 2 };
    const active: MatchSummary = { ...scheduled, id: 'active', status: 'IN_PROGRESS', homeSetsWon: 1, awaySetsWon: 0 };
    const { rerender } = render(<PublicMatches matches={[completed, awayResult, active]} teams={teams} courts={tournament.courts} slug={tournament.slug} />);
    expect(screen.getByLabelText('Pemenang: Alpha')).toBeInTheDocument();
    expect(screen.getByLabelText('Pemenang: Bravo')).toBeInTheDocument();
    expect(screen.getAllByText('Pemenang')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
    expect(screen.getByLabelText('Pemenang: Alpha')).toBeInTheDocument();
    expect(screen.getByLabelText('Pemenang: Bravo')).toBeInTheDocument();
    expect(screen.getAllByText('Pemenang')).toHaveLength(2);

    rerender(<PublicMatches matches={[completed, awayResult, active]} teams={teams} courts={tournament.courts} slug={tournament.slug} compact />);
    expect(screen.getAllByText('Pemenang')).toHaveLength(2);
  });

  it('shows completed set scores from public match detail', () => {
    render(<MatchDetailView match={matchDetail} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByText('Pemenang: Alpha.')).toBeInTheDocument();
    expect(screen.getByText('Gim 2')).toBeInTheDocument();
    expect(screen.getByText('17')).toBeInTheDocument();
  });

  it('renders walkover and retirement without inventing rally scores', () => {
    const walkover: MatchDetail = { ...matchDetail, resultType: 'WALKOVER', winnerTeamId: 'team-a', walkoverAgainstTeamId: 'team-b', sets: [] };
    const { unmount } = render(<MatchDetailView match={walkover} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByText(/Bravo tidak hadir/)).toBeInTheDocument();
    expect(screen.getByText(/Tidak ada skor reli/)).toBeInTheDocument();
    unmount();
    const retirement: MatchDetail = { ...matchDetail, resultType: 'RETIREMENT', winnerTeamId: 'team-a', retiredTeamId: 'team-b', sets: [{ setNumber: 1, homeScore: 8, awayScore: 6, status: 'COMPLETED', winner: null }] };
    render(<MatchDetailView match={retirement} category={category} tournament={tournament} teams={teams} />);
    expect(screen.getByText(/Bravo mundur/)).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
  });

  it('renders server-provided bracket rounds, progression, and byes', () => {
    const view: BracketViewData = { categoryId: category.id, championTeamId: 'team-a', bracket: { id: 'bracket-1', stageId: 'stage-2', size: 2, roundCount: 1, seedingStrategy: 'CROSS_GROUP', thirdPlaceMatch: false, rounds: [{ roundNumber: 1, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true }, { roundNumber: 2, name: 'Juara', section: 'MAIN', slotCount: 1, hasMatches: false }], slots: [{ id: 'database-slot-1', roundNumber: 1, slotIndex: 1, section: 'MAIN', teamId: 'team-a', sourceType: 'QUALIFIER', sourceRef: { group: 'A', rank: 1 }, feedsIntoSlotId: 'database-slot-3', isBye: false, seedNumber: 1 }, { id: 'database-slot-2', roundNumber: 1, slotIndex: 2, section: 'MAIN', teamId: null, sourceType: 'BYE', sourceRef: null, feedsIntoSlotId: 'database-slot-3', isBye: true, seedNumber: null }, { id: 'database-slot-3', roundNumber: 2, slotIndex: 1, section: 'MAIN', teamId: 'team-a', sourceType: 'WINNER_OF', sourceRef: { from: 'database-slot-1' }, feedsIntoSlotId: null, isBye: false, seedNumber: null }] }, matches: [{ ...completed, bracketSlotId: 'database-slot-1' }] };
    render(<BracketView view={view} teams={teams} slug={tournament.slug} />);
    expect(screen.getAllByText('Juara').length).toBeGreaterThan(0);
    expect(screen.getByText('Bye')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Final' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lihat pertandingan Alpha vs Bye' })).toBeInTheDocument();
  });

  it('renders a third-place bracket section when supplied by the API', () => {
    const view: BracketViewData = { categoryId: category.id, championTeamId: null, bracket: { id: 'bracket-1', stageId: 'stage-2', size: 4, roundCount: 2, seedingStrategy: 'CROSS_GROUP', thirdPlaceMatch: true, rounds: [{ roundNumber: 2, name: 'Perebutan Juara 3', section: 'THIRD_PLACE', slotCount: 2, hasMatches: true }], slots: [{ id: 'tp-1', roundNumber: 2, slotIndex: 1, section: 'THIRD_PLACE', teamId: 'team-a', sourceType: 'LOSER_OF', sourceRef: null, feedsIntoSlotId: null, isBye: false, seedNumber: null }, { id: 'tp-2', roundNumber: 2, slotIndex: 2, section: 'THIRD_PLACE', teamId: null, sourceType: 'LOSER_OF', sourceRef: null, feedsIntoSlotId: null, isBye: false, seedNumber: null }] }, matches: [] };
    render(<BracketView view={view} teams={teams} slug={tournament.slug} />);
    expect(screen.getByRole('heading', { name: 'Perebutan juara 3' })).toBeInTheDocument();
    expect(screen.getByText('Menunggu peserta')).toBeInTheDocument();
  });

  it('renders loading, error, and bracket-empty states', () => {
    const { unmount } = render(<LoadingState label="Memuat turnamen…" />);
    expect(screen.getByText('Memuat turnamen…')).toBeInTheDocument();
    unmount();
    const second = render(<ErrorState title="Turnamen tidak tersedia" description="Coba lagi." />);
    expect(screen.getByText('Turnamen tidak tersedia')).toBeInTheDocument();
    second.unmount();
    render(<BracketView view={null} teams={teams} slug={tournament.slug} />);
    expect(screen.getByText('Bagan belum tersedia')).toBeInTheDocument();
  });
});
