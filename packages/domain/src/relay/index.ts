import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import { err, ok, type Result } from '../support/result.js';
import { validateLineup, type LineupPlayer, type TieRubberDefinition } from '../team-tie/tie.js';
import { Discipline, RubberGender, Side } from '../types/enums.js';

export interface RelayConfiguration {
  readonly checkpoints: readonly number[];
  /** Who plays each segment, one per checkpoint (singles, doubles or three a side); omitted means every segment is open doubles. */
  readonly segments?: readonly TieRubberDefinition[] | undefined;
}
export interface RelayRosters {
  readonly home: readonly string[];
  readonly away: readonly string[];
}
/** Scores are cumulative endpoints, never games or points local to a segment. */
export interface RelaySegment {
  readonly segmentNumber: number;
  readonly homeLineup: readonly string[];
  readonly awayLineup: readonly string[];
  readonly homeScore: number;
  readonly awayScore: number;
  readonly serviceState?: RelayService | null | undefined;
}
/** Who serves; the indexes point into the segment's lineups. */
export interface RelayService {
  readonly side: Side;
  readonly playerIndex: number;
  readonly homeRight: number;
  readonly awayRight: number;
  /** Three a side only: who of each side served last. */
  readonly turns?: { readonly home: number | null; readonly away: number | null } | undefined;
}
/** Revision belongs to the owning match, not to individual segments. */
export interface RelayState {
  readonly configuration: RelayConfiguration;
  readonly status: 'READY' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  readonly segments: readonly RelaySegment[];
  readonly resultType: 'NORMAL' | 'RETIREMENT' | 'WALKOVER' | null;
  readonly winner: Side | null;
  readonly forfeitingSide: Side | null;
}

const invalid = (message: string) => err(domainError(DomainErrorCode.INVALID_STATE_TRANSITION, message));
const scoreValid = (score: number) => Number.isSafeInteger(score) && score >= 0 && score <= 2147483647;
const opposite = (side: Side): Side => side === Side.HOME ? Side.AWAY : Side.HOME;

export function validateRelayConfiguration(configuration: RelayConfiguration): Result<RelayConfiguration> {
  if (!configuration.checkpoints.length || configuration.checkpoints.some((point, i, all) =>
    !scoreValid(point) || point === 0 || (i > 0 && point <= all[i - 1]!))) {
    return err(domainError(DomainErrorCode.INVALID_CONFIGURATION, 'Relay checkpoints must be positive, strictly increasing integers'));
  }
  const { segments } = configuration;
  if (segments !== undefined && segments.length !== configuration.checkpoints.length) {
    return err(domainError(DomainErrorCode.INVALID_CONFIGURATION, 'Jumlah segmen estafet harus sama dengan jumlah checkpoint'));
  }
  if (segments?.some((segment) => segment.gender === RubberGender.MIXED && segment.discipline !== Discipline.DOUBLES)) {
    return err(domainError(DomainErrorCode.INVALID_CONFIGURATION, 'Campuran hanya untuk segmen ganda'));
  }
  return ok(configuration);
}

/** The discipline of segment `index` (from 0): doubles unless the configuration says otherwise. */
const segmentDiscipline = (configuration: RelayConfiguration, index: number): Discipline =>
  configuration.segments?.[index]?.discipline ?? Discipline.DOUBLES;

const copyConfiguration = (configuration: RelayConfiguration): RelayConfiguration => ({
  checkpoints: [...configuration.checkpoints],
  ...(configuration.segments === undefined ? {} : { segments: configuration.segments.map((segment) => ({ ...segment })) }),
});

export function createRelay(configuration: RelayConfiguration): Result<RelayState> {
  const valid = validateRelayConfiguration(configuration);
  if (!valid.ok) return valid;
  return ok({ configuration: copyConfiguration(configuration), status: 'READY', segments: [], resultType: null, winner: null, forfeitingSide: null });
}

export function relayScore(state: RelayState): { homeScore: number; awayScore: number } {
  const last = state.segments.at(-1);
  return { homeScore: last?.homeScore ?? 0, awayScore: last?.awayScore ?? 0 };
}

/** Validate persisted state before every transition, including roster membership. */
export function validateRelayState(state: RelayState, rosters: RelayRosters): Result<RelayState> {
  const config = validateRelayConfiguration(state.configuration);
  if (!config.ok) return config;
  if (rosters.home.length < 2 || rosters.away.length < 2 ||
    new Set([...rosters.home, ...rosters.away]).size !== rosters.home.length + rosters.away.length ||
    [...rosters.home, ...rosters.away].some((id) => !id.trim())) return invalid('Relay requires distinct squad rosters with at least two players each');
  if (state.segments.length > state.configuration.checkpoints.length) return invalid('Too many relay segments');
  let home = 0;
  let away = 0;
  for (const [index, segment] of state.segments.entries()) {
    const checkpoint = state.configuration.checkpoints[index]!;
    if (segment.segmentNumber !== index + 1) return invalid('Relay segments must be contiguous');
    for (const side of ['home', 'away'] as const) {
      const valid = validateLineup({ discipline: segmentDiscipline(state.configuration, index), rosterPlayerIds: rosters[side], playerIds: side === 'home' ? segment.homeLineup : segment.awayLineup });
      if (!valid.ok) return valid;
    }
    if (!scoreValid(segment.homeScore) || !scoreValid(segment.awayScore) ||
      segment.homeScore < home || segment.awayScore < away ||
      segment.homeScore > checkpoint || segment.awayScore > checkpoint ||
      (segment.homeScore === checkpoint && segment.awayScore === checkpoint)) return invalid('Invalid cumulative relay score');
    home = segment.homeScore;
    away = segment.awayScore;
    if (index < state.segments.length - 1 && Math.max(home, away) !== checkpoint) return invalid('Previous segment has not reached its checkpoint');
  }
  const finalReached = Math.max(home, away) === state.configuration.checkpoints.at(-1);
  if (state.status === 'COMPLETED') {
    if (state.resultType === 'NORMAL') {
      if (!finalReached || state.winner !== (home > away ? Side.HOME : Side.AWAY) || state.forfeitingSide !== null) return invalid('Invalid relay winner');
    } else if (state.resultType === 'WALKOVER' || state.resultType === 'RETIREMENT') {
      if ((state.forfeitingSide !== Side.HOME && state.forfeitingSide !== Side.AWAY) || state.winner !== opposite(state.forfeitingSide) || finalReached ||
        (state.resultType === 'WALKOVER' ? state.segments.length !== 0 : state.segments.length === 0)) return invalid('Invalid relay forfeit');
    } else return invalid('Completed relay needs a result');
  } else {
    if (!['READY', 'IN_PROGRESS', 'CANCELLED'].includes(state.status) || finalReached || state.resultType !== null || state.winner !== null || state.forfeitingSide !== null) return invalid('Invalid nonterminal relay result');
    if ((state.status === 'READY' && state.segments.length !== 0) || (state.status === 'IN_PROGRESS' && state.segments.length === 0)) return invalid('Invalid relay lifecycle');
  }
  return ok(state);
}

export type RelayCommand =
  | { readonly type: 'START_SEGMENT'; readonly homeLineup: readonly string[]; readonly awayLineup: readonly string[] }
  | { readonly type: 'POINT'; readonly side: Side; readonly serviceState?: RelayService | undefined }
  /** Only the latest segment can be corrected; never silently rewrite later play. */
  | { readonly type: 'CORRECT_SCORE'; readonly segmentNumber: number; readonly homeScore: number; readonly awayScore: number; readonly serviceState?: RelayService | undefined }
  | { readonly type: 'SET_SERVICE'; readonly serviceState: RelayService }
  | { readonly type: 'WALKOVER' | 'RETIRE'; readonly side: Side }
  | { readonly type: 'CANCEL' };

/**
 * `players` is needed to start a men's, women's or mixed segment. Gender is checked only
 * for the lineup being set, so a later change to a profile never blocks play.
 */
export function transitionRelay(state: RelayState, command: RelayCommand, rosters: RelayRosters, players?: ReadonlyMap<string, LineupPlayer>): Result<RelayState> {
  const valid = validateRelayState(state, rosters);
  if (!valid.ok) return valid;
  // Explicit correction can reopen a normally finished relay; external bracket guards
  // must be checked by the future application layer before committing that correction.
  if (state.status === 'CANCELLED' || (state.status === 'COMPLETED' && !(command.type === 'CORRECT_SCORE' && state.resultType === 'NORMAL'))) return invalid('Relay is terminal');
  const last = state.segments.at(-1);
  const checkpoint = state.configuration.checkpoints[state.segments.length - 1];
  let next: RelayState;
  if (command.type === 'START_SEGMENT') {
    if (last && Math.max(last.homeScore, last.awayScore) !== checkpoint) return invalid('Current segment is still active');
    const kind = state.configuration.segments?.[state.segments.length];
    if (kind?.gender) {
      for (const side of ['home', 'away'] as const) {
        const lineup = validateLineup({ discipline: kind.discipline, gender: kind.gender, players, rosterPlayerIds: rosters[side], playerIds: side === 'home' ? command.homeLineup : command.awayLineup });
        if (!lineup.ok) return lineup;
      }
    }
    // The service stays with the side that had it. A pair or three have to say who of them serves.
    const serving = last?.serviceState?.side;
    const serviceState = serving && command.homeLineup.length === 1 ? { side: serving, playerIndex: 0, homeRight: 0, awayRight: 0 } : null;
    next = { ...state, status: 'IN_PROGRESS', segments: [...state.segments, { segmentNumber: state.segments.length + 1, homeLineup: [...command.homeLineup], awayLineup: [...command.awayLineup], ...relayScore(state), serviceState }] };
  } else if (command.type === 'POINT' || command.type === 'CORRECT_SCORE') {
    if (!last) return invalid('Start a segment with valid lineups before scoring');
    if (command.type === 'POINT' && (Math.max(last.homeScore, last.awayScore) === checkpoint || (command.side !== Side.HOME && command.side !== Side.AWAY))) return invalid('Segment has ended or side is invalid');
    if (command.type === 'CORRECT_SCORE' && command.segmentNumber !== last.segmentNumber) return invalid('Cannot correct a segment after another has started');
    const homeScore = command.type === 'POINT' ? last.homeScore + (command.side === Side.HOME ? 1 : 0) : command.homeScore;
    const awayScore = command.type === 'POINT' ? last.awayScore + (command.side === Side.AWAY ? 1 : 0) : command.awayScore;
    const finished = Math.max(homeScore, awayScore) === state.configuration.checkpoints.at(-1);
    next = { ...state, status: finished ? 'COMPLETED' : 'IN_PROGRESS', resultType: finished ? 'NORMAL' : null, winner: finished ? (homeScore > awayScore ? Side.HOME : Side.AWAY) : null, segments: [...state.segments.slice(0, -1), { ...last, homeScore, awayScore, serviceState: command.serviceState ?? last.serviceState ?? null }] };
  } else if (command.type === 'SET_SERVICE') {
    if (!last || Math.max(last.homeScore, last.awayScore) === checkpoint) return invalid('Start a segment with valid lineups before scoring');
    next = { ...state, segments: [...state.segments.slice(0, -1), { ...last, serviceState: command.serviceState }] };
  } else if (command.type === 'CANCEL') {
    next = { ...state, status: 'CANCELLED' };
  } else {
    if (command.side !== Side.HOME && command.side !== Side.AWAY) return invalid('Invalid forfeiting side');
    if (command.type === 'WALKOVER' ? state.status !== 'READY' : state.status !== 'IN_PROGRESS') return invalid('Walkover is pre-play; retirement requires started play');
    next = { ...state, status: 'COMPLETED', resultType: command.type === 'WALKOVER' ? 'WALKOVER' : 'RETIREMENT', winner: opposite(command.side), forfeitingSide: command.side };
  }
  return validateRelayState(next, rosters);
}

/** Presentation capabilities derived once from authoritative relay rules. */
export function relayProgress(state: RelayState) {
  const scores = relayScore(state);
  const terminal = state.status === 'COMPLETED' || state.status === 'CANCELLED';
  const last = state.segments.at(-1);
  const ended = !!last && Math.max(last.homeScore, last.awayScore) === state.configuration.checkpoints[last.segmentNumber - 1];
  const activeSegment = terminal ? null : !last || ended ? state.segments.length + 1 : last.segmentNumber;
  return { ...scores, activeSegment, checkpoint: activeSegment === null ? null : state.configuration.checkpoints[activeSegment - 1] ?? null,
    canScore: !terminal && !!last && !ended, canStartSegment: !terminal && (!last || ended), canCorrect: !terminal && !!last };
}
