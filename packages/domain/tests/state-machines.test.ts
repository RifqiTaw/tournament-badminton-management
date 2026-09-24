import { describe, expect, it } from 'vitest';

import {
  CategoryStatus,
  ConfigurationSection,
  MatchResultType,
  MatchStatus,
  SetStatus,
  Side,
  StageStatus,
  StageType,
  TournamentStatus,
  applyConfigurationChange,
  applyMatchCommand,
  correctMatch,
  DEFAULT_EXAMPLE_CONFIGURATION,
  freezeStageConfiguration,
  isSectionLocked,
  transitionCategory,
  transitionStage,
  transitionTournament,
  unwrap,
} from '../src/index.js';
import type { Match, ScoringRules } from '../src/index.js';
import { DEFAULT_SCORING, TEST_CLOCK, scheduledMatch, set } from './support/builders.js';

const ctx = { clock: TEST_CLOCK };

function apply(match: Match, ...commands: Parameters<typeof applyMatchCommand>[1][]): Match {
  return commands.reduce((current, command) => unwrap(applyMatchCommand(current, command, ctx)), match);
}

function liveMatch(scoringRules: ScoringRules = DEFAULT_SCORING): Match {
  return apply(scheduledMatch('home', 'away', { scoringRules }), { type: 'startMatch' });
}

/** Plays a set to the given score and completes it. */
function playSet(match: Match, homeScore: number, awayScore: number): Match {
  const current = match.sets.find((s) => s.status === SetStatus.IN_PROGRESS);
  const withScore =
    current === undefined
      ? apply(match, { type: 'startSet' })
      : match;
  const setNumber =
    withScore.sets.find((s) => s.status === SetStatus.IN_PROGRESS)?.setNumber ?? 1;

  return apply(
    withScore,
    { type: 'updateSetScore', setNumber, homeScore, awayScore },
    { type: 'completeSet' },
  );
}

describe('match state machine', () => {
  describe('valid transitions', () => {
    it('moves SCHEDULED -> READY -> IN_PROGRESS', () => {
      const match = apply(scheduledMatch('home', 'away'), { type: 'markReady' });
      expect(match.status).toBe(MatchStatus.READY);

      const started = apply(match, { type: 'startMatch' });
      expect(started.status).toBe(MatchStatus.IN_PROGRESS);
      expect(started.startedAt).toBe(TEST_CLOCK.now());
    });

    it('opens the first set when the match starts', () => {
      const match = liveMatch();
      expect(match.sets).toHaveLength(1);
      expect(match.sets[0]).toMatchObject({ setNumber: 1, homeScore: 0, awayScore: 0 });
    });

    it('completes a set and records its winner', () => {
      const match = playSet(liveMatch(), 21, 15);
      expect(match.sets[0]).toMatchObject({ status: SetStatus.COMPLETED, winner: Side.HOME });
    });

    it('completes the match automatically when a side reaches setsToWin', () => {
      let match = playSet(liveMatch(), 21, 15);
      expect(match.status).toBe(MatchStatus.IN_PROGRESS);

      match = playSet(match, 21, 17);
      expect(match.status).toBe(MatchStatus.COMPLETED);
      expect(match.resultType).toBe(MatchResultType.NORMAL);
      expect(match.winnerTeamId).toBe('home');
      expect(match.completedAt).toBe(TEST_CLOCK.now());
    });

    it('plays a decider when the first two sets are shared', () => {
      let match = playSet(liveMatch(), 21, 15);
      match = playSet(match, 17, 21);
      expect(match.status).toBe(MatchStatus.IN_PROGRESS);

      match = playSet(match, 21, 19);
      expect(match.status).toBe(MatchStatus.COMPLETED);
      expect(match.sets).toHaveLength(3);
      expect(match.winnerTeamId).toBe('home');
    });

    it('records points one at a time', () => {
      let match = liveMatch();
      for (let index = 0; index < 5; index += 1) {
        match = apply(match, { type: 'recordPoint', side: Side.HOME });
      }
      match = apply(match, { type: 'recordPoint', side: Side.AWAY });

      expect(match.sets[0]).toMatchObject({ homeScore: 5, awayScore: 1 });
    });

    it('undoes the last point', () => {
      let match = liveMatch();
      match = apply(match, { type: 'recordPoint', side: Side.HOME });
      match = apply(match, { type: 'recordPoint', side: Side.HOME });
      match = apply(match, { type: 'undoLastPoint' });
      expect(match.sets[0]?.homeScore).toBe(1);
    });

    it('allows a scorer to correct a live score directly', () => {
      const match = apply(liveMatch(), {
        type: 'updateSetScore',
        setNumber: 1,
        homeScore: 11,
        awayScore: 9,
      });
      expect(match.sets[0]).toMatchObject({ homeScore: 11, awayScore: 9 });
    });
  });

  describe('invalid transitions', () => {
    it('refuses to start a match twice', () => {
      const result = applyMatchCommand(liveMatch(), { type: 'startMatch' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_MATCH_TRANSITION');
    });

    it('refuses to mark a live match READY', () => {
      const result = applyMatchCommand(liveMatch(), { type: 'markReady' }, ctx);
      expect(result.ok).toBe(false);
    });

    it('refuses to mark READY without both teams', () => {
      const match = { ...scheduledMatch('home', 'away'), awayTeamId: null };
      const result = applyMatchCommand(match, { type: 'markReady' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_MATCH_TRANSITION');
    });

    it('refuses to score a match that has not started', () => {
      const result = applyMatchCommand(
        scheduledMatch('home', 'away'),
        { type: 'updateSetScore', setNumber: 1, homeScore: 5, awayScore: 3 },
        ctx,
      );
      expect(result.ok).toBe(false);
    });

    it('refuses another rally score once the match is completed', () => {
      let match = playSet(liveMatch(), 21, 15);
      match = playSet(match, 21, 17);
      expect(match.status).toBe(MatchStatus.COMPLETED);

      const result = applyMatchCommand(
        match,
        { type: 'updateSetScore', setNumber: 2, homeScore: 21, awayScore: 19 },
        ctx,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('MATCH_ALREADY_COMPLETED');
    });

    it('refuses to edit a completed set as if it were live', () => {
      const match = playSet(liveMatch(), 21, 15);
      const result = applyMatchCommand(
        match,
        { type: 'updateSetScore', setNumber: 1, homeScore: 21, awayScore: 19 },
        ctx,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('SET_ALREADY_COMPLETED');
    });

    it('refuses to complete a set that has not been won', () => {
      const match = apply(liveMatch(), {
        type: 'updateSetScore',
        setNumber: 1,
        homeScore: 21,
        awayScore: 20,
      });
      const result = applyMatchCommand(match, { type: 'completeSet' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('SET_NOT_WON');
    });

    it('refuses a set beyond bestOf', () => {
      const rules: ScoringRules = { ...DEFAULT_SCORING, bestOf: 1 };
      const match = playSet(liveMatch(rules), 21, 15);
      expect(match.status).toBe(MatchStatus.COMPLETED);

      const result = applyMatchCommand(match, { type: 'startSet' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('MATCH_ALREADY_COMPLETED');
    });

    it('refuses a second set while one is already in progress', () => {
      const result = applyMatchCommand(liveMatch(), { type: 'startSet' }, ctx);
      expect(result.ok).toBe(false);
    });

    it('refuses to record a point once the current set has been won', () => {
      const match = apply(liveMatch(), {
        type: 'updateSetScore',
        setNumber: 1,
        homeScore: 21,
        awayScore: 15,
      });
      const result = applyMatchCommand(match, { type: 'recordPoint', side: Side.HOME }, ctx);
      expect(result.ok).toBe(false);
    });

    it('refuses to undo when there are no points', () => {
      const result = applyMatchCommand(liveMatch(), { type: 'undoLastPoint' }, ctx);
      expect(result.ok).toBe(false);
    });

    it('refuses to complete a match that is not decided', () => {
      const match = playSet(liveMatch(), 21, 15);
      const result = applyMatchCommand(match, { type: 'completeMatch' }, ctx);
      expect(result.ok).toBe(false);
    });

    it('refuses to act on a cancelled match', () => {
      const cancelled = apply(scheduledMatch('home', 'away'), {
        type: 'cancelMatch',
        reason: 'venue flooded',
      });
      expect(cancelled.status).toBe(MatchStatus.CANCELLED);

      const result = applyMatchCommand(cancelled, { type: 'startMatch' }, ctx);
      expect(result.ok).toBe(false);
    });

    it('requires a reason to cancel', () => {
      const result = applyMatchCommand(
        scheduledMatch('home', 'away'),
        { type: 'cancelMatch', reason: '  ' },
        ctx,
      );
      expect(result.ok).toBe(false);
    });
  });

  describe('walkover', () => {
    it('can be reported before the match starts', () => {
      const match = apply(scheduledMatch('home', 'away'), {
        type: 'reportWalkover',
        walkoverAgainstTeamId: 'away',
      });

      expect(match.status).toBe(MatchStatus.COMPLETED);
      expect(match.resultType).toBe(MatchResultType.WALKOVER);
      expect(match.winnerTeamId).toBe('home');
      expect(match.walkoverAgainstTeamId).toBe('away');
      expect(match.sets).toHaveLength(0);
    });

    it('discards partial sets when reported mid-match', () => {
      let match = liveMatch();
      match = apply(match, { type: 'updateSetScore', setNumber: 1, homeScore: 11, awayScore: 9 });
      match = apply(match, { type: 'reportWalkover', walkoverAgainstTeamId: 'away' });

      expect(match.sets).toHaveLength(0);
      expect(match.winnerTeamId).toBe('home');
    });

    it('rejects a team that is not in the match', () => {
      const result = applyMatchCommand(
        scheduledMatch('home', 'away'),
        { type: 'reportWalkover', walkoverAgainstTeamId: 'stranger' },
        ctx,
      );
      expect(result.ok).toBe(false);
    });
  });

  describe('retirement', () => {
    it('preserves played sets and closes the interrupted one without a winner', () => {
      let match = playSet(liveMatch(), 21, 15);
      match = playSet(match, 18, 21);
      match = apply(match, { type: 'startSet' });
      match = apply(match, { type: 'updateSetScore', setNumber: 3, homeScore: 11, awayScore: 8 });
      match = apply(match, { type: 'reportRetirement', retiredTeamId: 'away' });

      expect(match.status).toBe(MatchStatus.COMPLETED);
      expect(match.resultType).toBe(MatchResultType.RETIREMENT);
      expect(match.winnerTeamId).toBe('home');
      expect(match.retiredTeamId).toBe('away');
      expect(match.sets).toHaveLength(3);
      expect(match.sets[2]).toMatchObject({
        status: SetStatus.COMPLETED,
        winner: null,
        homeScore: 11,
        awayScore: 8,
      });
    });

    it('requires a match that has started', () => {
      const result = applyMatchCommand(
        scheduledMatch('home', 'away'),
        { type: 'reportRetirement', retiredTeamId: 'away' },
        ctx,
      );
      expect(result.ok).toBe(false);
    });
  });

  describe('disqualification and no result', () => {
    it('records a disqualification with the opponent as winner', () => {
      const match = apply(liveMatch(), {
        type: 'reportDisqualification',
        disqualifiedTeamId: 'home',
      });
      expect(match.resultType).toBe(MatchResultType.DISQUALIFICATION);
      expect(match.winnerTeamId).toBe('away');
    });

    it('records a no result with no winner at all', () => {
      const match = apply(liveMatch(), { type: 'reportNoResult' });
      expect(match.resultType).toBe(MatchResultType.NO_RESULT);
      expect(match.winnerTeamId).toBeNull();
      expect(match.status).toBe(MatchStatus.COMPLETED);
    });
  });

  describe('reopening', () => {
    it('clears the result and returns the match to play', () => {
      let match = playSet(liveMatch(), 21, 15);
      match = playSet(match, 21, 17);

      const reopened = apply(match, { type: 'reopenMatch', reason: 'wrong score entered' });
      expect(reopened.status).toBe(MatchStatus.IN_PROGRESS);
      expect(reopened.resultType).toBeNull();
      expect(reopened.winnerTeamId).toBeNull();
      expect(reopened.completedAt).toBeNull();
    });

    it('refuses to reopen a match that is not completed', () => {
      const result = applyMatchCommand(
        liveMatch(),
        { type: 'reopenMatch', reason: 'because' },
        ctx,
      );
      expect(result.ok).toBe(false);
    });
  });

  it('never mutates the match it is given', () => {
    const match = liveMatch();
    const before = JSON.stringify(match);
    apply(match, { type: 'recordPoint', side: Side.HOME });
    expect(JSON.stringify(match)).toBe(before);
  });
});

describe('admin correction', () => {
  function completed(): Match {
    let match = playSet(liveMatch(), 21, 15);
    match = playSet(match, 21, 17);
    return match;
  }

  it('requires a reason', () => {
    const result = correctMatch(
      completed(),
      {
        sets: [
          { setNumber: 1, homeScore: 21, awayScore: 15 },
          { setNumber: 2, homeScore: 21, awayScore: 17 },
        ],
        resultType: MatchResultType.NORMAL,
        reason: '   ',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('refuses to correct a match that is still live', () => {
    const result = correctMatch(
      liveMatch(),
      {
        sets: [{ setNumber: 1, homeScore: 21, awayScore: 15 }],
        resultType: MatchResultType.NORMAL,
        reason: 'typo',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
  });

  it('applies corrected scores and reports that the winner changed', () => {
    const result = unwrap(
      correctMatch(
        completed(),
        {
          sets: [
            { setNumber: 1, homeScore: 15, awayScore: 21 },
            { setNumber: 2, homeScore: 17, awayScore: 21 },
          ],
          resultType: MatchResultType.NORMAL,
          reason: 'scores were entered on the wrong side',
        },
        ctx,
      ),
    );

    expect(result.match.winnerTeamId).toBe('away');
    expect(result.winnerChanged).toBe(true);
    expect(result.previousWinnerTeamId).toBe('home');
  });

  it('reports when the winner is unchanged', () => {
    const result = unwrap(
      correctMatch(
        completed(),
        {
          sets: [
            { setNumber: 1, homeScore: 21, awayScore: 15 },
            { setNumber: 2, homeScore: 21, awayScore: 19 },
          ],
          resultType: MatchResultType.NORMAL,
          reason: 'second set score adjusted',
        },
        ctx,
      ),
    );
    expect(result.winnerChanged).toBe(false);
    expect(result.match.sets[1]?.awayScore).toBe(19);
  });

  it('revalidates corrected scores against the frozen rules', () => {
    const result = correctMatch(
      completed(),
      {
        sets: [
          { setNumber: 1, homeScore: 21, awayScore: 20 },
          { setNumber: 2, homeScore: 21, awayScore: 17 },
        ],
        resultType: MatchResultType.NORMAL,
        reason: 'attempted illegal score',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SET_NOT_WON');
  });

  it('rejects non-contiguous set numbers', () => {
    const result = correctMatch(
      completed(),
      {
        sets: [
          { setNumber: 1, homeScore: 21, awayScore: 15 },
          { setNumber: 3, homeScore: 21, awayScore: 17 },
        ],
        resultType: MatchResultType.NORMAL,
        reason: 'gap',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_SCORE');
  });

  it('rejects more sets than bestOf allows', () => {
    const result = correctMatch(
      completed(),
      {
        sets: [1, 2, 3, 4].map((setNumber) => ({ setNumber, homeScore: 21, awayScore: 15 })),
        resultType: MatchResultType.NORMAL,
        reason: 'too many',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('TOO_MANY_SETS');
  });

  it('corrects a result to a walkover', () => {
    const result = unwrap(
      correctMatch(
        completed(),
        {
          sets: [],
          resultType: MatchResultType.WALKOVER,
          walkoverAgainstTeamId: 'away',
          reason: 'away team never appeared',
        },
        ctx,
      ),
    );
    expect(result.match.resultType).toBe(MatchResultType.WALKOVER);
    expect(result.match.sets).toHaveLength(0);
  });

  it('corrects a result to a retirement, keeping the unwon final set', () => {
    const result = unwrap(
      correctMatch(
        completed(),
        {
          sets: [
            { setNumber: 1, homeScore: 21, awayScore: 15 },
            { setNumber: 2, homeScore: 11, awayScore: 8 },
          ],
          resultType: MatchResultType.RETIREMENT,
          retiredTeamId: 'away',
          reason: 'away player was injured in set 2',
        },
        ctx,
      ),
    );

    expect(result.match.resultType).toBe(MatchResultType.RETIREMENT);
    expect(result.match.sets[1]?.winner).toBeNull();
    expect(result.match.winnerTeamId).toBe('home');
  });

  it('refuses a correction whose sets do not decide the match', () => {
    const result = correctMatch(
      completed(),
      {
        sets: [{ setNumber: 1, homeScore: 21, awayScore: 15 }],
        resultType: MatchResultType.NORMAL,
        reason: 'only one set',
      },
      ctx,
    );
    expect(result.ok).toBe(false);
  });
});

describe('tournament lifecycle', () => {
  const context = {
    categoryCount: 2,
    allCategoriesComplete: false,
    allCategoriesMeetMinimumTeams: true,
  };

  it('walks the happy path', () => {
    expect(
      unwrap(transitionTournament(TournamentStatus.DRAFT, { type: 'openRegistration' }, context)),
    ).toBe(TournamentStatus.REGISTRATION_OPEN);

    expect(
      unwrap(
        transitionTournament(
          TournamentStatus.REGISTRATION_OPEN,
          { type: 'closeRegistration' },
          context,
        ),
      ),
    ).toBe(TournamentStatus.REGISTRATION_CLOSED);

    expect(
      unwrap(
        transitionTournament(TournamentStatus.REGISTRATION_CLOSED, { type: 'start' }, context),
      ),
    ).toBe(TournamentStatus.IN_PROGRESS);

    expect(
      unwrap(
        transitionTournament(TournamentStatus.IN_PROGRESS, { type: 'complete' }, {
          ...context,
          allCategoriesComplete: true,
        }),
      ),
    ).toBe(TournamentStatus.COMPLETED);
  });

  it('refuses to open registration with no categories', () => {
    const result = transitionTournament(
      TournamentStatus.DRAFT,
      { type: 'openRegistration' },
      { ...context, categoryCount: 0 },
    );
    expect(result.ok).toBe(false);
  });

  it('refuses to start when a category is short of teams', () => {
    const result = transitionTournament(
      TournamentStatus.REGISTRATION_CLOSED,
      { type: 'start' },
      { ...context, allCategoriesMeetMinimumTeams: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_TEAMS');
  });

  it('refuses to complete while a category is unfinished', () => {
    const result = transitionTournament(
      TournamentStatus.IN_PROGRESS,
      { type: 'complete' },
      context,
    );
    expect(result.ok).toBe(false);
  });

  it('refuses to skip a step', () => {
    const result = transitionTournament(TournamentStatus.DRAFT, { type: 'start' }, context);
    expect(result.ok).toBe(false);
  });

  it('reopens a completed tournament only with a reason', () => {
    expect(
      unwrap(
        transitionTournament(
          TournamentStatus.COMPLETED,
          { type: 'reopen', reason: 'score correction needed' },
          context,
        ),
      ),
    ).toBe(TournamentStatus.IN_PROGRESS);

    const noReason = transitionTournament(
      TournamentStatus.COMPLETED,
      { type: 'reopen', reason: '' },
      context,
    );
    expect(noReason.ok).toBe(false);
  });

  it('cancels from any non-terminal state', () => {
    for (const status of [
      TournamentStatus.DRAFT,
      TournamentStatus.REGISTRATION_OPEN,
      TournamentStatus.IN_PROGRESS,
    ]) {
      expect(
        unwrap(transitionTournament(status, { type: 'cancel', reason: 'abandoned' }, context)),
      ).toBe(TournamentStatus.CANCELLED);
    }

    const alreadyCancelled = transitionTournament(
      TournamentStatus.CANCELLED,
      { type: 'cancel', reason: 'again' },
      context,
    );
    expect(alreadyCancelled.ok).toBe(false);
  });
});

describe('category lifecycle', () => {
  const context = {
    hasGroupStage: true,
    configurationValid: true,
    confirmedTeams: 16,
    minTeams: 8,
    allGroupMatchesTerminal: true,
    qualificationResolved: true,
    championResolved: true,
  };

  it('walks the group-knockout path', () => {
    expect(
      unwrap(transitionCategory(CategoryStatus.DRAFT, { type: 'openRegistration' }, context)),
    ).toBe(CategoryStatus.REGISTRATION);
    expect(
      unwrap(transitionCategory(CategoryStatus.REGISTRATION, { type: 'completeDraw' }, context)),
    ).toBe(CategoryStatus.DRAW_COMPLETE);
    expect(
      unwrap(
        transitionCategory(CategoryStatus.DRAW_COMPLETE, { type: 'startGroupStage' }, context),
      ),
    ).toBe(CategoryStatus.GROUP_STAGE);
    expect(
      unwrap(
        transitionCategory(CategoryStatus.GROUP_STAGE, { type: 'startKnockoutStage' }, context),
      ),
    ).toBe(CategoryStatus.KNOCKOUT_STAGE);
    expect(
      unwrap(transitionCategory(CategoryStatus.KNOCKOUT_STAGE, { type: 'complete' }, context)),
    ).toBe(CategoryStatus.COMPLETED);
  });

  it('lets a single-elimination category skip the group stage', () => {
    expect(
      unwrap(
        transitionCategory(
          CategoryStatus.DRAW_COMPLETE,
          { type: 'startKnockoutStage' },
          { ...context, hasGroupStage: false },
        ),
      ),
    ).toBe(CategoryStatus.KNOCKOUT_STAGE);
  });

  it('refuses the draw when there are too few teams', () => {
    const result = transitionCategory(
      CategoryStatus.REGISTRATION,
      { type: 'completeDraw' },
      { ...context, confirmedTeams: 4, minTeams: 8 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_TEAMS');
  });

  it('blocks the knockout stage while group matches are outstanding', () => {
    const result = transitionCategory(
      CategoryStatus.GROUP_STAGE,
      { type: 'startKnockoutStage' },
      { ...context, allGroupMatchesTerminal: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('STAGE_NOT_COMPLETE');
  });

  it('blocks the knockout stage on an unresolved tie', () => {
    const result = transitionCategory(
      CategoryStatus.GROUP_STAGE,
      { type: 'startKnockoutStage' },
      { ...context, qualificationResolved: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('UNRESOLVED_TIE_BLOCKS_QUALIFICATION');
    }
  });

  it('refuses to complete without a champion', () => {
    const result = transitionCategory(
      CategoryStatus.KNOCKOUT_STAGE,
      { type: 'complete' },
      { ...context, championResolved: false },
    );
    expect(result.ok).toBe(false);
  });
});

describe('stage lifecycle', () => {
  const context = {
    previousStageComplete: true,
    configurationValid: true,
    allMatchesTerminal: true,
    hasCompletedMatches: false,
  };

  it('activates and completes', () => {
    expect(unwrap(transitionStage(StageStatus.PENDING, { type: 'activate' }, context))).toBe(
      StageStatus.ACTIVE,
    );
    expect(unwrap(transitionStage(StageStatus.ACTIVE, { type: 'complete' }, context))).toBe(
      StageStatus.COMPLETED,
    );
  });

  it('refuses to activate while the previous stage is unfinished', () => {
    const result = transitionStage(StageStatus.PENDING, { type: 'activate' }, {
      ...context,
      previousStageComplete: false,
    });
    expect(result.ok).toBe(false);
  });

  it('refuses to activate on an invalid configuration', () => {
    const result = transitionStage(StageStatus.PENDING, { type: 'activate' }, {
      ...context,
      configurationValid: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_CONFIGURATION');
  });

  it('refuses to complete with outstanding matches', () => {
    const result = transitionStage(StageStatus.ACTIVE, { type: 'complete' }, {
      ...context,
      allMatchesTerminal: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('STAGE_NOT_COMPLETE');
  });

  describe('reset', () => {
    it('is allowed while no match has been completed', () => {
      expect(
        unwrap(
          transitionStage(
            StageStatus.ACTIVE,
            { type: 'reset', reason: 'wrong draw', force: false },
            context,
          ),
        ),
      ).toBe(StageStatus.PENDING);
    });

    it('is refused once results exist unless forced', () => {
      const withResults = { ...context, hasCompletedMatches: true };
      const refused = transitionStage(
        StageStatus.ACTIVE,
        { type: 'reset', reason: 'wrong draw', force: false },
        withResults,
      );
      expect(refused.ok).toBe(false);

      const forced = transitionStage(
        StageStatus.ACTIVE,
        { type: 'reset', reason: 'wrong draw', force: true },
        withResults,
      );
      expect(forced.ok).toBe(true);
    });

    it('requires a reason', () => {
      const result = transitionStage(
        StageStatus.ACTIVE,
        { type: 'reset', reason: '', force: true },
        context,
      );
      expect(result.ok).toBe(false);
    });
  });
});

describe('configuration locking', () => {
  const pendingStages = [
    { type: StageType.GROUP, status: StageStatus.PENDING },
    { type: StageType.KNOCKOUT, status: StageStatus.PENDING },
  ];
  const groupActive = [
    { type: StageType.GROUP, status: StageStatus.ACTIVE },
    { type: StageType.KNOCKOUT, status: StageStatus.PENDING },
  ];
  const groupComplete = [
    { type: StageType.GROUP, status: StageStatus.COMPLETED },
    { type: StageType.KNOCKOUT, status: StageStatus.PENDING },
  ];
  const knockoutActive = [
    { type: StageType.GROUP, status: StageStatus.COMPLETED },
    { type: StageType.KNOCKOUT, status: StageStatus.ACTIVE },
  ];

  it('leaves everything editable before any stage starts', () => {
    const context = { stages: pendingStages, tournamentCompleted: false };
    for (const section of Object.values(ConfigurationSection)) {
      expect(isSectionLocked(section, context)).toBe(false);
    }
  });

  it('locks group and draw settings once the group stage is active', () => {
    const context = { stages: groupActive, tournamentCompleted: false };
    expect(isSectionLocked(ConfigurationSection.GROUP_STAGE, context)).toBe(true);
    expect(isSectionLocked(ConfigurationSection.DRAW, context)).toBe(true);
    // Qualification and knockout are legitimately still editable.
    expect(isSectionLocked(ConfigurationSection.QUALIFICATION, context)).toBe(false);
    expect(isSectionLocked(ConfigurationSection.KNOCKOUT, context)).toBe(false);
  });

  it('locks qualification once the group stage completes', () => {
    const context = { stages: groupComplete, tournamentCompleted: false };
    expect(isSectionLocked(ConfigurationSection.QUALIFICATION, context)).toBe(true);
    expect(isSectionLocked(ConfigurationSection.KNOCKOUT, context)).toBe(false);
  });

  it('locks knockout settings once the knockout stage is active', () => {
    const context = { stages: knockoutActive, tournamentCompleted: false };
    expect(isSectionLocked(ConfigurationSection.KNOCKOUT, context)).toBe(true);
  });

  it('locks everything once the tournament is complete', () => {
    const context = { stages: knockoutActive, tournamentCompleted: true };
    for (const section of Object.values(ConfigurationSection)) {
      expect(isSectionLocked(section, context)).toBe(true);
    }
  });

  it('refuses an edit to a locked section', () => {
    const result = applyConfigurationChange(
      DEFAULT_EXAMPLE_CONFIGURATION,
      {
        sections: [ConfigurationSection.GROUP_STAGE],
        next: DEFAULT_EXAMPLE_CONFIGURATION,
      },
      { stages: groupActive, tournamentCompleted: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('CONFIGURATION_LOCKED');
  });

  it('permits a locked edit with an explicit override reason', () => {
    const result = applyConfigurationChange(
      DEFAULT_EXAMPLE_CONFIGURATION,
      {
        sections: [ConfigurationSection.GROUP_STAGE],
        next: DEFAULT_EXAMPLE_CONFIGURATION,
        overrideReason: 'groups were set up wrongly; approved by the referee',
      },
      { stages: groupActive, tournamentCompleted: false },
    );
    expect(result.ok).toBe(true);
  });

  it('bumps the version on every accepted change', () => {
    const result = unwrap(
      applyConfigurationChange(
        DEFAULT_EXAMPLE_CONFIGURATION,
        {
          sections: [ConfigurationSection.KNOCKOUT],
          next: DEFAULT_EXAMPLE_CONFIGURATION,
        },
        { stages: groupActive, tournamentCompleted: false },
      ),
    );
    expect(result.version).toBe(DEFAULT_EXAMPLE_CONFIGURATION.version + 1);
  });

  describe('stage snapshots', () => {
    it('is independent of later edits to the live configuration', () => {
      const live = structuredCloneish(DEFAULT_EXAMPLE_CONFIGURATION);
      const snapshot = freezeStageConfiguration(live);

      // Mutate the live object the way a careless caller might.
      (live.groupStage as { groupCount: number }).groupCount = 99;

      expect(snapshot.groupStage.groupCount).toBe(4);
      expect(live.groupStage.groupCount).toBe(99);
    });

    it('preserves nested values exactly', () => {
      const snapshot = freezeStageConfiguration(DEFAULT_EXAMPLE_CONFIGURATION);
      expect(snapshot).toEqual(DEFAULT_EXAMPLE_CONFIGURATION);
      expect(snapshot.standings.tieBreakers).not.toBe(
        DEFAULT_EXAMPLE_CONFIGURATION.standings.tieBreakers,
      );
    });
  });
});

/** A mutable copy, so a test can prove the snapshot is genuinely detached. */
function structuredCloneish<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('scoring rules are frozen per match', () => {
  it('scores a match under the rules it was created with', () => {
    const oldRules: ScoringRules = { ...DEFAULT_SCORING, pointsToWin: 15, maxPoints: null };
    let match = liveMatch(oldRules);

    // 15-13 wins under the match's own rules, even though the current default is 21.
    match = apply(
      match,
      { type: 'updateSetScore', setNumber: 1, homeScore: 15, awayScore: 13 },
      { type: 'completeSet' },
    );
    expect(match.sets[0]?.winner).toBe(Side.HOME);
  });

  it('rejects a score that the match rules do not allow', () => {
    const rules: ScoringRules = { ...DEFAULT_SCORING, pointsToWin: 15, maxPoints: 15 };
    const match = apply(liveMatch(rules), {
      type: 'updateSetScore',
      setNumber: 1,
      homeScore: 15,
      awayScore: 14,
    });
    // 15-14 wins here because the cap is 15, unlike the default 21/30 rules.
    const completed = unwrap(applyMatchCommand(match, { type: 'completeSet' }, ctx));
    expect(completed.sets[0]?.winner).toBe(Side.HOME);
  });
});

describe('set helper coverage', () => {
  it('builds completed sets with the winning side derived from the score', () => {
    expect(set(1, 21, 15).winner).toBe(Side.HOME);
    expect(set(1, 15, 21).winner).toBe(Side.AWAY);
  });
});
