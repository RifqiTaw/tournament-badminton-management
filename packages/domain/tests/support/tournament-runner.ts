import {
  MatchStatus,
  Side,
  activateBracket,
  applyMatchCommand,
  calculateBracketSize,
  computeStandings,
  createSeededRng,
  executeGroupDraw,
  findSlot,
  generateBracketStructure,
  generateGroupFixtures,
  matchSourceSlots,
  placeParticipants,
  propagateWinner,
  resolveChampion,
  resolveQualifiers,
  resolveSetRules,
  setsToWin,
  slotsInRound,
  unwrap,
  validateAgainstTeamCount,
} from '../../src/index.js';
import type {
  Bracket,
  ChampionResult,
  Clock,
  ConfigurationPlan,
  DrawnGroup,
  GroupMembership,
  Match,
  QualificationResult,
  ScoringRules,
  StandingsTable,
  Team,
  TieBreakDecision,
  TournamentConfiguration,
} from '../../src/index.js';
import { TEST_CLOCK } from './builders.js';

/**
 * An end-to-end tournament runner built ONLY from the public engine API.
 *
 * This is the genericity harness. It reads every decision from the configuration it
 * is given — group count, sizes, scoring, qualification, bracket shape — and contains
 * no branch on any specific value. If a scenario needs a code change here to work,
 * the engine is not configuration-driven.
 */

/** How one match should play out: which side wins each set, and by how much. */
export interface MatchScript {
  /** One entry per set played. `true` means the home side wins that set. */
  readonly homeWinsSet: readonly boolean[];
  /** Points the losing side scores in each set. Defaults to a comfortable margin. */
  readonly loserPoints?: readonly number[];
}

export type ResultScript = (home: Team, away: Team, rules: ScoringRules) => MatchScript;

export interface RunInput {
  readonly config: TournamentConfiguration;
  readonly teams: readonly Team[];
  readonly drawSeed: number;
  readonly script: ResultScript;
  readonly decisions?: readonly TieBreakDecision[];
  readonly clock?: Clock;
}

export interface RunResult {
  readonly plan: ConfigurationPlan;
  readonly groups: readonly DrawnGroup[];
  readonly groupMatches: readonly Match[];
  readonly tables: readonly StandingsTable[];
  readonly qualification: QualificationResult;
  readonly bracket: Bracket;
  readonly knockoutMatches: readonly Match[];
  readonly champion: ChampionResult;
}

/**
 * A legal scoreline for one set under the given rules.
 *
 * Derived entirely from the rules: it never assumes 21, 2 or 30.
 */
export function scoreline(
  rules: ScoringRules,
  setNumber: number,
  homeWins: boolean,
  loserPoints?: number,
): [number, number] {
  const setRules = resolveSetRules(setNumber, rules);
  const winnerScore = setRules.pointsToWin;
  const maxLoserScore = Math.max(0, winnerScore - setRules.winBy);
  const loserScore =
    loserPoints === undefined
      ? Math.max(0, Math.floor(winnerScore / 2))
      : Math.min(loserPoints, maxLoserScore);

  return homeWins ? [winnerScore, loserScore] : [loserScore, winnerScore];
}

/** Drives a match through the state machine according to a script. */
export function playScriptedMatch(
  match: Match,
  script: MatchScript,
  clock: Clock,
): Match {
  const context = { clock };
  let current = unwrap(applyMatchCommand(match, { type: 'startMatch' }, context));

  const target = setsToWin(match.scoringRules);
  let homeSets = 0;
  let awaySets = 0;

  for (const [index, homeWins] of script.homeWinsSet.entries()) {
    if (homeSets >= target || awaySets >= target) break;

    const setNumber = index + 1;
    if (current.sets.every((set) => set.status !== 'IN_PROGRESS')) {
      current = unwrap(applyMatchCommand(current, { type: 'startSet' }, context));
    }

    const [homeScore, awayScore] = scoreline(
      match.scoringRules,
      setNumber,
      homeWins,
      script.loserPoints?.[index],
    );

    current = unwrap(
      applyMatchCommand(
        current,
        { type: 'updateSetScore', setNumber, homeScore, awayScore },
        context,
      ),
    );
    current = unwrap(applyMatchCommand(current, { type: 'completeSet' }, context));

    if (homeWins) homeSets += 1;
    else awaySets += 1;
  }

  if (current.status !== MatchStatus.COMPLETED) {
    throw new Error(
      `Script for match ${match.id} did not decide the match (${homeSets}-${awaySets} of ${target})`,
    );
  }

  return current;
}

/** Runs a complete tournament from configuration to champion. */
export function runTournament(input: RunInput): RunResult {
  const { config, teams, drawSeed, script } = input;
  const clock = input.clock ?? TEST_CLOCK;
  const rng = createSeededRng(drawSeed);
  const teamsById = new Map(teams.map((team) => [team.id, team]));

  const plan = unwrap(validateAgainstTeamCount(config, teams.length));

  // ---- Group stage -------------------------------------------------------
  const draw = unwrap(
    executeGroupDraw({
      teams,
      groupStage: config.groupStage,
      draw: config.draw,
      rng: rng.fork('group-stage'),
    }),
  );

  const groupMatches: Match[] = [];
  const tables: StandingsTable[] = [];

  for (const group of draw.groups) {
    const memberships: GroupMembership[] = group.members.map((member) => ({
      groupId: group.name,
      teamId: member.teamId,
      position: member.position,
      assignmentMethod: member.assignmentMethod,
    }));

    const fixtures = unwrap(
      generateGroupFixtures(group.name, memberships, {
        matchesPerOpponent: config.groupStage.matchesPerOpponent,
      }),
    );

    const played = fixtures.map((fixture, index) => {
      const fixtureMatch: Match = {
        id: `g-${group.name}-${index + 1}`,
        stageId: 'group-stage',
        groupId: group.name,
        roundNumber: fixture.roundNumber,
        roundLabel: `Group ${group.name} - R${fixture.roundNumber}`,
        homeTeamId: fixture.homeTeamId,
        awayTeamId: fixture.awayTeamId,
        status: MatchStatus.SCHEDULED,
        resultType: null,
        winnerTeamId: null,
        sets: [],
        // The scoring rules are frozen onto the match at creation (ADR-004).
        scoringRules: config.scoring,
      };

      const home = teamsById.get(fixture.homeTeamId);
      const away = teamsById.get(fixture.awayTeamId);
      if (home === undefined || away === undefined) {
        throw new Error(`Unknown team in fixture ${fixtureMatch.id}`);
      }

      return playScriptedMatch(fixtureMatch, script(home, away, config.scoring), clock);
    });

    groupMatches.push(...played);

    tables.push(
      computeStandings({
        groupId: group.name,
        teams: group.members.map((member) => {
          const team = teamsById.get(member.teamId);
          if (team === undefined) throw new Error(`Unknown team ${member.teamId}`);
          return team;
        }),
        matches: played,
        standingsRules: config.standings,
        ...(input.decisions === undefined ? {} : { decisions: input.decisions }),
        topNPerGroup: config.qualification.topNPerGroup,
        rng: rng.fork('tie-break'),
      }),
    );
  }

  // ---- Qualification -----------------------------------------------------
  const qualification = unwrap(
    resolveQualifiers({ tables, qualification: config.qualification }),
  );

  // ---- Knockout ----------------------------------------------------------
  const sizing = unwrap(
    calculateBracketSize(
      qualification.qualifiers.length,
      config.knockout.bracketSizePolicy,
    ),
  );

  const structure = unwrap(
    generateBracketStructure(sizing.size, {
      thirdPlaceMatch: config.knockout.thirdPlaceMatch,
    }),
  );

  const placement = unwrap(
    placeParticipants({
      qualifiers: qualification.qualifiers,
      size: sizing.size,
      strategy: config.knockout.seedingStrategy,
      rng: rng.fork('bracket'),
    }),
  );

  let bracket = unwrap(activateBracket(structure, placement.placements));
  const knockoutMatches: Match[] = [];

  for (let round = 1; round <= bracket.roundCount; round += 1) {
    for (const sourceSlotId of matchSourceSlots(bracket, round)) {
      const sourceSlot = findSlot(bracket, sourceSlotId);
      if (sourceSlot === undefined) continue;

      const siblings = slotsInRound(bracket, round).filter(
        (slot) => slot.feedsIntoSlotId === sourceSlot.feedsIntoSlotId,
      );
      const opponentSlot = siblings.find((slot) => slot.id !== sourceSlotId);

      const homeTeamId = sourceSlot.teamId;
      const awayTeamId = opponentSlot?.teamId ?? null;

      // A pairing with only one occupant was already settled by a bye at activation.
      if (homeTeamId === null || awayTeamId === null) continue;

      const roundLabel =
        bracket.rounds.find((candidate) => candidate.roundNumber === round)?.name ??
        `Round ${round}`;

      const fixtureMatch: Match = {
        id: `k-${sourceSlotId}`,
        stageId: 'knockout-stage',
        bracketSlotId: sourceSlotId,
        roundNumber: round,
        roundLabel,
        homeTeamId,
        awayTeamId,
        status: MatchStatus.SCHEDULED,
        resultType: null,
        winnerTeamId: null,
        sets: [],
        scoringRules: config.scoring,
      };

      const home = teamsById.get(homeTeamId);
      const away = teamsById.get(awayTeamId);
      if (home === undefined || away === undefined) {
        throw new Error(`Unknown team in knockout match ${fixtureMatch.id}`);
      }

      const played = playScriptedMatch(fixtureMatch, script(home, away, config.scoring), clock);
      knockoutMatches.push(played);

      bracket = unwrap(propagateWinner(bracket, sourceSlotId, played.winnerTeamId));
    }
  }

  const champion = resolveChampion(bracket);
  if (champion === null) throw new Error('The tournament finished without a champion');

  return {
    plan,
    groups: draw.groups,
    groupMatches,
    tables,
    qualification,
    bracket,
    knockoutMatches,
    champion,
  };
}

/**
 * The default result script: the team with the higher strength wins in straight sets,
 * and the loser scores in proportion to its own strength.
 *
 * The margin matters. With identical margins every runner-up ends up with an
 * identical record, and the engine — correctly — refuses to separate them for a
 * single qualifying place. Varying the margin by strength gives the tie breakers real
 * data to work with, which is what a real tournament has.
 *
 * Strength ties are broken by team id so the script stays deterministic.
 */
export function strengthScript(
  strengths: ReadonlyMap<string, number>,
  overrides: ReadonlyMap<string, MatchScript> = new Map(),
): ResultScript {
  const values = [...strengths.values()];
  const weakest = values.length > 0 ? Math.min(...values) : 0;

  return (home, away, rules) => {
    const key = `${home.id}|${away.id}`;
    const reverseKey = `${away.id}|${home.id}`;

    const override = overrides.get(key);
    if (override !== undefined) return override;

    const reversed = overrides.get(reverseKey);
    if (reversed !== undefined) {
      return {
        homeWinsSet: reversed.homeWinsSet.map((homeWins) => !homeWins),
        ...(reversed.loserPoints === undefined ? {} : { loserPoints: reversed.loserPoints }),
      };
    }

    const homeStrength = strengths.get(home.id) ?? 0;
    const awayStrength = strengths.get(away.id) ?? 0;
    const homeWins =
      homeStrength !== awayStrength ? homeStrength > awayStrength : home.id < away.id;

    const loserStrength = homeWins ? awayStrength : homeStrength;
    const target = setsToWin(rules);

    return {
      homeWinsSet: Array.from({ length: target }, () => homeWins),
      // `scoreline` clamps this to the highest score a losing side can legally hold.
      loserPoints: Array.from({ length: target }, () => Math.max(0, loserStrength - weakest)),
    };
  };
}

/** Convenience: which side won, as a label, for readable assertions. */
export function winnerLabel(match: Match): Side {
  return match.winnerTeamId === match.homeTeamId ? Side.HOME : Side.AWAY;
}
