import type { BracketView as BracketViewData, CategoryDetail, MatchDetail, MatchSummary, ScorerMatch, ScorerMatchSummary, Team, TournamentDetail } from '@tournament/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BracketView } from '@/components/public/bracket-view';
import { MatchDetailView, PublicMatches, TeamCards } from '@/components/public/public-views';
import { CourtQueueView } from '@/components/scorer/court-queue-view';
import { ScorerMatchView } from '@/components/scorer/scorer-match-view';
import { scorerApi } from '@/lib/api/scorer';

import { collection, onCourtOne, renderAsScorer, renderWithProviders as render, scheduledMatch, scorerCourts } from './scorer-support';

const realtime = vi.hoisted(() => ({ calls: [] as Array<{ subscription: { scope: string; id: string } | null; invalidate: () => void }> }));
vi.mock('@/hooks/use-realtime-invalidation', () => ({
  useRealtimeInvalidation: (subscription: { scope: string; id: string } | null, invalidate: () => void) => {
    realtime.calls.push({ subscription, invalidate });
  },
}));

const TIE = { id: 'tie-1', roundLabel: 'Putaran 1', status: 'IN_PROGRESS' as const, homeRubbersWon: 1, awayRubbersWon: 0 };
const LINEUP = { home: ['Home 1', 'Home 2'], away: ['Away 1', 'Away 2'] };

const rubberFor = (overrides: Omit<Partial<ScorerMatch>, 'context'> & { context?: Partial<ScorerMatch['context']> } = {}): ScorerMatch => ({
  ...scheduledMatch, id: 'rubber-2', kind: 'RUBBER', parentMatchId: 'tie-1', rubberNumber: 2, rubberDiscipline: 'DOUBLES',
  roundLabel: 'Putaran 1 · Partai 2', ...overrides,
  context: { ...scheduledMatch.context, tie: TIE, lineup: LINEUP, ...overrides.context },
});

describe('scorer TEAM NORMAL rubber', () => {
  beforeEach(() => { realtime.calls.length = 0; });
  afterEach(() => vi.restoreAllMocks());

  it('shows which partai it is, how the tie stands and who is on court, then starts it normally', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(rubberFor());
    const start = vi.spyOn(scorerApi, 'start').mockResolvedValue(rubberFor({ status: 'IN_PROGRESS', revision: 1 }));
    renderAsScorer(<ScorerMatchView matchId="rubber-2" />);

    expect(await screen.findByText('Partai 2 · Ganda')).toBeInTheDocument();
    expect(screen.getByLabelText('Skor partai beregu')).toHaveTextContent('Skor partai 1–0');
    expect(screen.getByText('Home 1 / Home 2')).toBeInTheDocument();
    expect(screen.getByText('Away 1 / Away 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mulai pertandingan' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.anything(), 'rubber-2', 0));
  });

  it('will not start a rubber whose lineup the organiser has not set', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(rubberFor({ context: { lineup: null } }));
    renderAsScorer(<ScorerMatchView matchId="rubber-2" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Susunan pemain partai ini belum diisi');
    expect(screen.getByRole('button', { name: 'Mulai pertandingan' })).toBeDisabled();
  });

  it('says plainly that a rubber the decided tie no longer needs is not to be played', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(rubberFor({ status: 'CANCELLED', context: { tie: { ...TIE, status: 'COMPLETED', homeRubbersWon: 2 } } }));
    renderAsScorer(<ScorerMatchView matchId="rubber-2" />);
    expect(await screen.findByText(/Pemenang beregu sudah ditentukan, jadi partai ini tidak perlu dimainkan/)).toBeInTheDocument();
    // Said in the header badge and in the tie panel — never as a cancellation or a 0–0 result.
    expect(screen.getAllByText('Tidak dimainkan').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('Dibatalkan')).not.toBeInTheDocument();
    expect(screen.queryByText('Hasil akhir')).not.toBeInTheDocument();
    expect(screen.getByText('Partai tidak dimainkan')).toBeInTheDocument();
    // No score for a rubber that was never played, only why.
    expect(screen.getByText('Pemenang beregu sudah ditentukan. Tombol skor sudah dikunci.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mulai pertandingan' })).not.toBeInTheDocument();
  });

  it('still calls a rubber cancelled with its tie undecided cancelled', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(rubberFor({ status: 'CANCELLED', context: { tie: { ...TIE, status: 'CANCELLED' } } }));
    renderAsScorer(<ScorerMatchView matchId="rubber-2" />);
    expect(await screen.findByText('Dibatalkan')).toBeInTheDocument();
    expect(screen.getByText('Hasil akhir')).toBeInTheDocument();
  });

  it('also listens to its tie\'s room, so the tie score stays current', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(rubberFor());
    renderAsScorer(<ScorerMatchView matchId="rubber-2" />);
    await screen.findByText('Partai 2 · Ganda');
    expect(realtime.calls.map((call) => call.subscription)).toContainEqual({ scope: 'MATCH', id: 'tie-1' });
    expect(realtime.calls.map((call) => call.subscription)).toContainEqual({ scope: 'MATCH', id: 'rubber-2' });
    const get = vi.mocked(scorerApi.get);
    const before = get.mock.calls.length;
    realtime.calls.find((call) => call.subscription?.id === 'tie-1')!.invalidate();
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(before));
  });

  it('leaves an ordinary match\'s screen without any tie panel', async () => {
    vi.spyOn(scorerApi, 'get').mockResolvedValue(scheduledMatch);
    renderAsScorer(<ScorerMatchView matchId="match-1" />);
    await screen.findByRole('button', { name: 'Mulai pertandingan' });
    expect(screen.queryByLabelText('Pertandingan beregu')).not.toBeInTheDocument();
    expect(realtime.calls.every((call) => call.subscription === null || call.subscription.id === 'match-1')).toBe(true);
  });

  it("queues a court's rubbers under their tie with the lineup, and holds one with no lineup", async () => {
    onCourtOne();
    const next: ScorerMatchSummary = { ...rubberFor(), sets: undefined } as never;
    const noLineup: ScorerMatchSummary = { ...rubberFor({ id: 'rubber-3', rubberNumber: 3, rubberDiscipline: 'SINGLES', roundLabel: 'Putaran 1 · Partai 3', context: { lineup: null } }), sets: undefined } as never;
    vi.spyOn(scorerApi, 'courts').mockResolvedValue(collection(scorerCourts));
    const queue = vi.spyOn(scorerApi, 'queue').mockResolvedValue(collection([next, noLineup]));
    const { unmount } = renderAsScorer(<CourtQueueView />);

    expect(await screen.findByText('Putaran 1 · Partai 2 · Ganda')).toBeInTheDocument();
    expect(screen.getByText('Home 1 / Home 2')).toBeInTheDocument();
    expect(screen.getByText(/Partai 3 · Tunggal/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mulai' })).toBeEnabled();
    unmount();

    queue.mockResolvedValue(collection([noLineup]));
    renderAsScorer(<CourtQueueView />);
    expect(await screen.findByText(/Susunan pemain partai ini belum diisi panitia/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mulai' })).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

const person = (id: string, fullName: string) => ({ id, fullName, displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null });
const publicSquad = (id: string, displayName: string, prefix: string, label: string): Team => ({
  id, categoryId: 'category-1', displayName, status: 'ACTIVE', seed: null, clubName: 'PB Contoh', members: [],
  roster: [1, 2, 3, 4].map((position) => ({ position, player: person(`${prefix}${position}`, `${label} ${position}`) })),
});
const teams = [publicSquad('team-a', 'Alpha', 'h', 'Home'), publicSquad('team-b', 'Bravo', 'a', 'Away')];

const tournament: TournamentDetail = {
  id: 'event-1', slug: 'city-open', name: 'City Open', status: 'IN_PROGRESS', startDate: '2026-10-01', endDate: '2026-10-03', venue: 'Sports Hall',
  organizerName: 'Association', timezone: 'Asia/Makassar', description: null, publishedAt: '2026-09-01T00:00:00.000Z', categoryCount: 1,
  courts: [{ id: 'court-1', name: 'Court 1', displayOrder: 0, status: 'AVAILABLE' }],
};
const category: CategoryDetail = {
  id: 'category-1', tournamentId: 'event-1', name: 'Beregu Putra', code: 'BRP', discipline: 'DOUBLES', competitionMode: 'TEAM', rosterSize: 4,
  teamMatchFormat: 'NORMAL', tieRubbers: null, format: 'GROUP_KNOCKOUT', status: 'GROUP_STAGE', displayOrder: 0, minTeams: 2, maxTeams: 8, confirmedTeams: 2,
  formatSummary: { scoring: 'Best of 3', groupStage: '1 grup', knockout: null },
};

const summary = (overrides: Partial<MatchSummary>): MatchSummary => ({
  id: 'tie-1', categoryId: 'category-1', stageId: 'stage-1', groupId: 'group-1', bracketSlotId: null, roundNumber: 1, roundLabel: 'Putaran 1',
  homeTeamId: 'team-a', awayTeamId: 'team-b', courtId: 'court-1', scheduledAt: '2026-10-01T09:00:00.000Z', status: 'SCHEDULED',
  resultType: null, winnerTeamId: null, homeSetsWon: 0, awaySetsWon: 0, revision: 0,
  kind: 'TIE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null, homeRubbersWon: 0, awayRubbersWon: 0, ...overrides,
});
const detail = (overrides: Partial<MatchDetail>): MatchDetail => ({
  ...summary({}), homeLineup: null, awayLineup: null, sets: [], walkoverAgainstTeamId: null, retiredTeamId: null, startedAt: null, completedAt: null,
  scoringRules: { pointsToWin: 21, winBy: 2, maxPoints: 30, bestOf: 3, decidingSetRules: null, walkoverPolicy: 'CREDIT_MINIMUM_WIN', retirementPolicy: 'KEEP_PLAYED_SETS' },
  ...overrides,
});
const rubberDetail = (number: number, discipline: 'SINGLES' | 'DOUBLES', overrides: Partial<MatchDetail> = {}) => detail({
  id: `rubber-${number}`, kind: 'RUBBER', parentMatchId: 'tie-1', rubberNumber: number, rubberDiscipline: discipline, roundLabel: `Putaran 1 · Partai ${number}`, ...overrides,
});

describe('public TEAM NORMAL tie', () => {
  it('lists a tie by rubbers won, never by games, and says it is a team tie', () => {
    const completed = summary({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeRubbersWon: 2, awayRubbersWon: 1 });
    render(<PublicMatches matches={[completed]} teams={teams} courts={tournament.courts} slug="city-open" />);
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    // A tie has no games: the 0–0 a games reading would give must never appear.
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.getByText('Pertandingan beregu · skor partai')).toBeInTheDocument();
  });

  it('shows a live tie\'s progress while it is being played', () => {
    render(<PublicMatches matches={[summary({ status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 0 })]} teams={teams} courts={tournament.courts} slug="city-open" />);
    expect(screen.getByText('Pertandingan beregu · skor partai (berjalan)')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('shows no numbers for a walkover tie, as for any walkover', () => {
    render(<PublicMatches matches={[summary({ status: 'COMPLETED', resultType: 'WALKOVER', winnerTeamId: 'team-a', awayRubbersWon: 1 })]} teams={teams} courts={tournament.courts} slug="city-open" />);
    expect(screen.queryByText('1')).not.toBeInTheDocument();
  });

  it('leaves an ordinary match\'s games score as it was', () => {
    render(<PublicMatches matches={[summary({ kind: 'SINGLE', status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, awaySetsWon: 1 })]} teams={teams} courts={tournament.courts} slug="city-open" />);
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.queryByText(/skor partai/)).not.toBeInTheDocument();
  });

  it('lists a squad\'s roster instead of an empty pair', () => {
    render(<TeamCards teams={teams} />);
    for (const name of ['Home 1', 'Home 2', 'Home 3', 'Home 4']) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it('shows a tie\'s partai score, each rubber with its players, and the live game', () => {
    const tie = detail({ status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 1 });
    const rubbers = [
      rubberDetail(1, 'SINGLES', { status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, homeLineup: ['h1'], awayLineup: ['a1'] }),
      rubberDetail(2, 'DOUBLES', {
        status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-b', awaySetsWon: 2, homeLineup: ['h2', 'h3'], awayLineup: ['a2', 'a3'],
      }),
      rubberDetail(3, 'SINGLES', {
        status: 'IN_PROGRESS', homeSetsWon: 1, homeLineup: ['h4'], awayLineup: ['a4'],
        sets: [{ setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED', winner: 'HOME' }, { setNumber: 2, homeScore: 14, awayScore: 11, status: 'IN_PROGRESS', winner: null }],
      }),
    ];
    render(<MatchDetailView match={tie} category={category} tournament={tournament} teams={teams} rubbers={rubbers} />);

    expect(screen.getByRole('status', { name: 'Skor partai: Alpha 1, Bravo 1' })).toBeInTheDocument();
    expect(screen.getByText('Tim yang lebih dulu menang 2 partai memenangkan pertandingan.')).toBeInTheDocument();
    expect(screen.queryByText('Gim dimenangkan')).not.toBeInTheDocument();
    expect(screen.getByText('Partai 2 · Ganda')).toBeInTheDocument();
    expect(screen.getByText(/Home 2 \/ Home 3/)).toBeInTheDocument();
    expect(screen.getByText(/Away 2 \/ Away 3/)).toBeInTheDocument();
    expect(screen.getByText(/Gim 2: 14–11/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Detail partai' })[0]).toHaveAttribute('href', '/tournaments/city-open/matches/rubber-1');
  });

  it('marks unplayed rubbers of a decided tie, and one still playing, without calling them cancelled', () => {
    const tie = detail({ status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeRubbersWon: 2, awayRubbersWon: 0 });
    const rubbers = [
      rubberDetail(1, 'SINGLES', { status: 'COMPLETED', winnerTeamId: 'team-a', resultType: 'NORMAL' }),
      rubberDetail(2, 'SINGLES', { status: 'COMPLETED', winnerTeamId: 'team-a', resultType: 'NORMAL' }),
      rubberDetail(3, 'SINGLES', { status: 'CANCELLED' }),
      rubberDetail(4, 'SINGLES', { status: 'IN_PROGRESS' }),
    ];
    render(<MatchDetailView match={tie} category={category} tournament={tournament} teams={teams} rubbers={rubbers} />);
    expect(screen.getByText('Tidak dimainkan')).toBeInTheDocument();
    expect(screen.queryByText('Dibatalkan')).not.toBeInTheDocument();
    expect(screen.getByText(/partai ini tidak mengubah pemenang/)).toBeInTheDocument();
    expect(screen.getAllByText('Susunan pemain belum diumumkan.')).toHaveLength(4);
  });

  it('shows a rubber under its tie, with the tie score and who played', () => {
    const tie = detail({ status: 'IN_PROGRESS', homeRubbersWon: 1, awayRubbersWon: 0 });
    const match = rubberDetail(1, 'SINGLES', { status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeSetsWon: 2, homeLineup: ['h1'], awayLineup: ['a1'], sets: [{ setNumber: 1, homeScore: 21, awayScore: 10, status: 'COMPLETED', winner: 'HOME' }, { setNumber: 2, homeScore: 21, awayScore: 12, status: 'COMPLETED', winner: 'HOME' }] });
    render(<MatchDetailView match={match} category={category} tournament={tournament} teams={teams} tie={tie} />);
    expect(screen.getByRole('link', { name: /Pertandingan beregu: Alpha 1–0 Bravo/ })).toHaveAttribute('href', '/tournaments/city-open/matches/tie-1');
    expect(screen.getByText(/Home 1/)).toBeInTheDocument();
    expect(screen.getByText('Gim dimenangkan')).toBeInTheDocument();
  });

  it('shows a tie in the bracket as partai won, with the rubbers one click away', () => {
    const bracket: BracketViewData = {
      categoryId: 'category-1', championTeamId: null,
      bracket: {
        id: 'bracket-1', stageId: 'stage-2', size: 2, roundCount: 1, seedingStrategy: 'STANDARD_SEEDED', thirdPlaceMatch: false,
        rounds: [{ roundNumber: 1, name: 'Final', section: 'MAIN', slotCount: 2, hasMatches: true }],
        slots: [
          { id: 's1', roundNumber: 1, slotIndex: 1, section: 'MAIN', teamId: 'team-a', sourceType: 'QUALIFIER', sourceRef: null, feedsIntoSlotId: null, isBye: false, seedNumber: 1 },
          { id: 's2', roundNumber: 1, slotIndex: 2, section: 'MAIN', teamId: 'team-b', sourceType: 'QUALIFIER', sourceRef: null, feedsIntoSlotId: null, isBye: false, seedNumber: 2 },
        ],
      },
      matches: [summary({ groupId: null, bracketSlotId: 's1', status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 'team-a', homeRubbersWon: 2, awayRubbersWon: 1 })],
    };
    render(<BracketView view={bracket} teams={teams} slug="city-open" />);
    expect(screen.getByText('Beregu · skor partai')).toBeInTheDocument();
    expect(screen.getByLabelText('Alpha: 2 partai')).toHaveTextContent('2');
    expect(screen.getByLabelText('Bravo: 1 partai')).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: 'Lihat pertandingan Alpha vs Bravo' })).toHaveAttribute('href', '/tournaments/city-open/matches/tie-1');
  });
});
