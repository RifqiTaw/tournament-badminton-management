import { describe, expect, it } from 'vitest';
import { computeStandings, createSeededRng, DEFAULT_EXAMPLE_CONFIGURATION, createRelay, relayProgress, transitionRelay, unwrap, type Match } from '../src/index.js';

const rosters = { home: ['h1', 'h2'], away: ['a1', 'a2'] };
const match: Match = { id: 'm', stageId: 's', groupId: 'g', roundNumber: 1, roundLabel: 'Group', homeTeamId: 'h', awayTeamId: 'a', status: 'COMPLETED', winnerTeamId: 'h', resultType: 'NORMAL', sets: [], scoringRules: DEFAULT_EXAMPLE_CONFIGURATION.scoring, relayScore: { homeScore: 60, awayScore: 52 } };
const standings = (fixture: Match) => computeStandings({ groupId: 'g', teams: [{ id: 'h', displayName: 'Home', status: 'ACTIVE' }, { id: 'a', displayName: 'Away', status: 'ACTIVE' }], matches: [fixture], standingsRules: DEFAULT_EXAMPLE_CONFIGURATION.standings, decisions: [], topNPerGroup: 1, rng: createSeededRng(1) });

describe('relay standings and presentation', () => {
  it('counts the final cumulative score once with no synthetic games', () => {
    expect(standings(match).rows[0]).toMatchObject({ teamId: 'h', played: 1, wins: 1, pointsFor: 60, pointsAgainst: 52, setsWon: 0, setsLost: 0 });
  });
  it('keeps actual retirement points and gives a walkover only a win', () => {
    expect(standings({ ...match, resultType: 'RETIREMENT', retiredTeamId: 'a' }).rows[0]).toMatchObject({ pointsFor: 60, pointsAgainst: 52, setsWon: 0 });
    const walkover = standings({ ...match, resultType: 'WALKOVER', walkoverAgainstTeamId: 'a' });
    expect(walkover.rows[0]).toMatchObject({ wins: 1, pointsFor: 0, setsWon: 0 });
    expect(walkover.rows[1]).toMatchObject({ losses: 1, walkoversAgainst: 1 });
    expect(standings({ ...match, status: 'CANCELLED' }).rows.every((row) => row.played === 0)).toBe(true);
  });
  it('derives checkpoint gates and terminal capabilities from relay state', () => {
    let state = unwrap(createRelay({ checkpoints: [1, 3] }));
    expect(relayProgress(state)).toMatchObject({ canStartSegment: true, canScore: false, checkpoint: 1 });
    state = unwrap(transitionRelay(state, { type: 'START_SEGMENT', homeLineup: rosters.home, awayLineup: rosters.away }, rosters));
    state = unwrap(transitionRelay(state, { type: 'POINT', side: 'HOME' }, rosters));
    expect(relayProgress(state)).toMatchObject({ homeScore: 1, canStartSegment: true, canScore: false, activeSegment: 2, checkpoint: 3 });
    state = unwrap(transitionRelay(state, { type: 'RETIRE', side: 'AWAY' }, rosters));
    expect(relayProgress(state)).toMatchObject({ canStartSegment: false, canScore: false, canCorrect: false, activeSegment: null });
  });
});
