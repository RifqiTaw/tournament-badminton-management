import { resolveSetRules, setsToWin } from '../config/scoring-rules.js';
import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { invalidMatchTransition } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import type { Clock } from '../support/clock.js';
import { MatchResultType, MatchStatus, SetStatus, Side } from '../types/enums.js';
import type { Match, MatchSet, TeamId } from '../types/entities.js';
import {
  canStartAnotherSet,
  countWonSets,
  getMatchWinner,
  nextSetNumber,
} from '../scoring/match-outcome.js';
import { validateCompletedSetScore, validateLiveSetScore } from '../scoring/set-rules.js';

/**
 * The match state machine (tournament-lifecycle.md §5).
 *
 * Every mutation goes through a guarded command. Nothing sets `status` directly, so
 * illegal states are unreachable rather than merely discouraged. Each command is a
 * pure function of (match, command, context) and returns a NEW match — the caller
 * decides whether to persist it.
 *
 * A completed match cannot receive another rally score; a completed set cannot be
 * edited as though it were still live. Corrections exist, but they are explicit,
 * separate commands (see `correctMatch` and `reopenMatch`), never accidental mutation.
 */

export interface MatchContext {
  readonly clock: Clock;
}

export type MatchCommand =
  | { readonly type: 'markReady' }
  | { readonly type: 'startMatch' }
  | { readonly type: 'startSet' }
  | { readonly type: 'updateSetScore'; readonly setNumber: number; readonly homeScore: number; readonly awayScore: number }
  | { readonly type: 'recordPoint'; readonly side: Side }
  | { readonly type: 'undoLastPoint' }
  | { readonly type: 'completeSet' }
  | { readonly type: 'completeMatch' }
  | { readonly type: 'reportWalkover'; readonly walkoverAgainstTeamId: TeamId }
  | { readonly type: 'reportRetirement'; readonly retiredTeamId: TeamId }
  | { readonly type: 'reportDisqualification'; readonly disqualifiedTeamId: TeamId }
  | { readonly type: 'reportNoResult' }
  | { readonly type: 'cancelMatch'; readonly reason: string }
  | { readonly type: 'reopenMatch'; readonly reason: string };

export const TERMINAL_MATCH_STATUSES: readonly MatchStatus[] = [
  MatchStatus.COMPLETED,
  MatchStatus.CANCELLED,
];

export function isMatchTerminal(match: Match): boolean {
  return TERMINAL_MATCH_STATUSES.includes(match.status);
}

export function applyMatchCommand(
  match: Match,
  command: MatchCommand,
  context: MatchContext,
): Result<Match, DomainError> {
  switch (command.type) {
    case 'markReady':
      return markReady(match);
    case 'startMatch':
      return startMatch(match, context);
    case 'startSet':
      return startSet(match);
    case 'updateSetScore':
      return updateSetScore(match, command.setNumber, command.homeScore, command.awayScore);
    case 'recordPoint':
      return recordPoint(match, command.side);
    case 'undoLastPoint':
      return undoLastPoint(match);
    case 'completeSet':
      return completeSet(match, context);
    case 'completeMatch':
      return completeMatch(match, context);
    case 'reportWalkover':
      return reportWalkover(match, command.walkoverAgainstTeamId, context);
    case 'reportRetirement':
      return reportRetirement(match, command.retiredTeamId, context);
    case 'reportDisqualification':
      return reportDisqualification(match, command.disqualifiedTeamId, context);
    case 'reportNoResult':
      return reportNoResult(match, context);
    case 'cancelMatch':
      return cancelMatch(match, command.reason, context);
    case 'reopenMatch':
      return reopenMatch(match);
    default:
      return err(
        domainError(DomainErrorCode.INVALID_MATCH_TRANSITION, 'Aksi pertandingan tidak dikenal'),
      );
  }
}

function guardNotTerminal(match: Match, command: string): DomainError | null {
  if (match.status === MatchStatus.COMPLETED) {
    return domainError(
      DomainErrorCode.MATCH_ALREADY_COMPLETED,
      `Pertandingan sudah selesai; gunakan koreksi hasil untuk mengubahnya`,
      { matchId: match.id, command },
    );
  }
  if (match.status === MatchStatus.CANCELLED) {
    return invalidMatchTransition(match.status, command, 'pertandingan sudah dibatalkan');
  }
  return null;
}

function markReady(match: Match): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'markReady');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.SCHEDULED) {
    return err(invalidMatchTransition(match.status, 'markReady', 'hanya pertandingan terjadwal yang bisa ditandai siap main'));
  }
  if (match.homeTeamId === null || match.awayTeamId === null) {
    return err(
      invalidMatchTransition(match.status, 'markReady', 'kedua tim harus sudah ditentukan'),
    );
  }
  return ok({ ...match, status: MatchStatus.READY });
}

function startMatch(match: Match, context: MatchContext): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'startMatch');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.READY && match.status !== MatchStatus.SCHEDULED) {
    return err(
      invalidMatchTransition(match.status, 'startMatch', 'pertandingan sudah berlangsung'),
    );
  }
  if (match.homeTeamId === null || match.awayTeamId === null) {
    return err(
      invalidMatchTransition(match.status, 'startMatch', 'kedua tim harus sudah ditentukan'),
    );
  }

  // Starting a match opens its first set, so a scorer never has to do it separately.
  const firstSet: MatchSet = {
    setNumber: 1,
    homeScore: 0,
    awayScore: 0,
    status: SetStatus.IN_PROGRESS,
    winner: null,
  };

  return ok({
    ...match,
    status: MatchStatus.IN_PROGRESS,
    startedAt: context.clock.now(),
    sets: match.sets.length === 0 ? [firstSet] : match.sets,
  });
}

function currentSet(match: Match): MatchSet | undefined {
  return match.sets.find((set) => set.status === SetStatus.IN_PROGRESS);
}

function startSet(match: Match): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'startSet');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.IN_PROGRESS) {
    return err(
      invalidMatchTransition(match.status, 'startSet', 'pertandingan belum berlangsung'),
    );
  }
  if (currentSet(match) !== undefined) {
    return err(
      invalidMatchTransition(match.status, 'startSet', 'masih ada gim yang berjalan'),
    );
  }
  if (!canStartAnotherSet(match.sets, match.scoringRules)) {
    return err(
      domainError(
        DomainErrorCode.TOO_MANY_SETS,
        `Tidak bisa memulai gim lagi: pemenang sudah ditentukan atau sudah ${match.scoringRules.bestOf} gim`,
        { matchId: match.id, bestOf: match.scoringRules.bestOf, setsPlayed: match.sets.length },
      ),
    );
  }

  const set: MatchSet = {
    setNumber: nextSetNumber(match.sets),
    homeScore: 0,
    awayScore: 0,
    status: SetStatus.IN_PROGRESS,
    winner: null,
  };
  return ok({ ...match, sets: [...match.sets, set] });
}

/**
 * Tier 1 correction: adjusting the live set's score directly.
 *
 * Permissive by design — scorers fix typos mid-rally and the system should not fight
 * them (scoring-rules.md §4.1). A COMPLETED set is not reachable through this command.
 */
function updateSetScore(
  match: Match,
  setNumber: number,
  homeScore: number,
  awayScore: number,
): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'updateSetScore');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.IN_PROGRESS) {
    return err(
      invalidMatchTransition(match.status, 'updateSetScore', 'pertandingan belum berlangsung'),
    );
  }

  const target = match.sets.find((set) => set.setNumber === setNumber);
  if (target === undefined) {
    return err(
      domainError(DomainErrorCode.NOT_FOUND, `Gim ${setNumber} tidak ada di pertandingan ini`, {
        matchId: match.id,
        setNumber,
      }),
    );
  }
  if (target.status === SetStatus.COMPLETED) {
    return err(
      domainError(
        DomainErrorCode.SET_ALREADY_COMPLETED,
        `Gim ${setNumber} sudah selesai dan tidak bisa diubah langsung`,
        { matchId: match.id, setNumber },
      ),
    );
  }

  const rules = resolveSetRules(setNumber, match.scoringRules);
  const validated = validateLiveSetScore(homeScore, awayScore, rules);
  if (!validated.ok) return validated;

  return ok({
    ...match,
    sets: match.sets.map((set) =>
      set.setNumber === setNumber ? { ...set, homeScore, awayScore } : set,
    ),
  });
}

function recordPoint(match: Match, side: Side): Result<Match, DomainError> {
  const set = currentSet(match);
  if (set === undefined) {
    return err(
      invalidMatchTransition(match.status, 'recordPoint', 'tidak ada gim yang sedang berjalan'),
    );
  }

  // A set whose score already satisfies the win condition must be completed before
  // any further point is recorded (scoring-rules.md §4.1).
  const rules = resolveSetRules(set.setNumber, match.scoringRules);
  const alreadyWon = validateCompletedSetScore(set.homeScore, set.awayScore, rules);
  if (alreadyWon.ok) {
    return err(
      invalidMatchTransition(
        match.status,
        'recordPoint',
        `gim ${set.setNumber} sudah dimenangkan, selesaikan gim dulu`,
      ),
    );
  }

  return updateSetScore(
    match,
    set.setNumber,
    side === Side.HOME ? set.homeScore + 1 : set.homeScore,
    side === Side.AWAY ? set.awayScore + 1 : set.awayScore,
  );
}

function undoLastPoint(match: Match): Result<Match, DomainError> {
  const set = currentSet(match);
  if (set === undefined) {
    return err(
      invalidMatchTransition(match.status, 'undoLastPoint', 'tidak ada gim yang sedang berjalan'),
    );
  }
  if (set.homeScore === 0 && set.awayScore === 0) {
    return err(
      invalidMatchTransition(match.status, 'undoLastPoint', 'belum ada poin di gim ini'),
    );
  }

  // Without a point-by-point log the engine cannot know which side scored last, so it
  // decrements the leader — the only choice that cannot produce a negative score. A
  // scorer who needs something else uses updateSetScore, which is explicit.
  const decrementHome = set.homeScore >= set.awayScore;
  return updateSetScore(
    match,
    set.setNumber,
    decrementHome ? set.homeScore - 1 : set.homeScore,
    decrementHome ? set.awayScore : set.awayScore - 1,
  );
}

/**
 * Completing a set and completing the match are ONE engine evaluation, not two
 * decisions. The scorer completes a set; the engine decides whether that ended the
 * match (scoring-rules.md §3).
 */
function completeSet(match: Match, context: MatchContext): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'completeSet');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.IN_PROGRESS) {
    return err(
      invalidMatchTransition(match.status, 'completeSet', 'pertandingan belum berlangsung'),
    );
  }

  const set = currentSet(match);
  if (set === undefined) {
    return err(
      invalidMatchTransition(match.status, 'completeSet', 'tidak ada gim yang sedang berjalan'),
    );
  }

  const rules = resolveSetRules(set.setNumber, match.scoringRules);
  const winner = validateCompletedSetScore(set.homeScore, set.awayScore, rules);
  if (!winner.ok) return winner;

  const sets = match.sets.map((candidate) =>
    candidate.setNumber === set.setNumber
      ? { ...candidate, status: SetStatus.COMPLETED, winner: winner.value }
      : candidate,
  );

  const updated: Match = { ...match, sets };
  const matchWinner = getMatchWinner(sets, match.scoringRules);

  if (matchWinner === null) return ok(updated);

  return ok(finaliseNormal(updated, matchWinner, context));
}

function finaliseNormal(match: Match, winner: Side, context: MatchContext): Match {
  const winnerTeamId = winner === Side.HOME ? match.homeTeamId : match.awayTeamId;
  return {
    ...match,
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.NORMAL,
    winnerTeamId,
    completedAt: context.clock.now(),
  };
}

function completeMatch(match: Match, context: MatchContext): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'completeMatch');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.IN_PROGRESS) {
    return err(
      invalidMatchTransition(match.status, 'completeMatch', 'pertandingan belum berlangsung'),
    );
  }
  if (currentSet(match) !== undefined) {
    return err(
      invalidMatchTransition(
        match.status,
        'completeMatch',
        'masih ada gim yang berjalan, selesaikan dulu',
      ),
    );
  }

  const winner = getMatchWinner(match.sets, match.scoringRules);
  if (winner === null) {
    const tally = countWonSets(match.sets);
    return err(
      invalidMatchTransition(
        match.status,
        'completeMatch',
        `belum ada tim yang memenangkan ${setsToWin(match.scoringRules)} gim (sekarang ${tally.home}-${tally.away})`,
      ),
    );
  }

  return ok(finaliseNormal(match, winner, context));
}

/**
 * A walkover: a match that was never contested (tournament-lifecycle.md §8.2).
 *
 * Reportable from SCHEDULED, READY or IN_PROGRESS. Reporting one from IN_PROGRESS
 * discards partial set data — the caller preserves it in the match event log.
 */
function reportWalkover(
  match: Match,
  walkoverAgainstTeamId: TeamId,
  context: MatchContext,
): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'reportWalkover');
  if (blocked) return err(blocked);

  const winnerTeamId = opponentOf(match, walkoverAgainstTeamId);
  if (winnerTeamId === null) {
    return err(
      invalidMatchTransition(
        match.status,
        'reportWalkover',
        `tim itu tidak bermain di pertandingan ini`,
      ),
    );
  }

  return ok({
    ...match,
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.WALKOVER,
    winnerTeamId,
    walkoverAgainstTeamId,
    // No real sets are stored: any synthetic credit is a standings concern, applied by
    // computeMatchContribution according to the configured walkover policy.
    sets: [],
    completedAt: context.clock.now(),
  });
}

/**
 * A retirement: a match that started and could not be finished
 * (tournament-lifecycle.md §8.3).
 *
 * Completed sets stand exactly as played. The interrupted set is stored at its
 * score-at-retirement, marked COMPLETED with no winner — an incomplete set has no
 * winner, which is what makes a "1-1 RET" scoreline come out correct.
 */
function reportRetirement(
  match: Match,
  retiredTeamId: TeamId,
  context: MatchContext,
): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'reportRetirement');
  if (blocked) return err(blocked);

  if (match.status !== MatchStatus.IN_PROGRESS) {
    return err(
      invalidMatchTransition(
        match.status,
        'reportRetirement',
        'mundur hanya bisa dicatat setelah pertandingan dimulai',
      ),
    );
  }

  const winnerTeamId = opponentOf(match, retiredTeamId);
  if (winnerTeamId === null) {
    return err(
      invalidMatchTransition(
        match.status,
        'reportRetirement',
        `tim itu tidak bermain di pertandingan ini`,
      ),
    );
  }

  return ok({
    ...match,
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.RETIREMENT,
    winnerTeamId,
    retiredTeamId,
    sets: closeOpenSet(match.sets),
    completedAt: context.clock.now(),
  });
}

function reportDisqualification(
  match: Match,
  disqualifiedTeamId: TeamId,
  context: MatchContext,
): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'reportDisqualification');
  if (blocked) return err(blocked);

  const winnerTeamId = opponentOf(match, disqualifiedTeamId);
  if (winnerTeamId === null) {
    return err(
      invalidMatchTransition(
        match.status,
        'reportDisqualification',
        `tim itu tidak bermain di pertandingan ini`,
      ),
    );
  }

  return ok({
    ...match,
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.DISQUALIFICATION,
    winnerTeamId,
    retiredTeamId: disqualifiedTeamId,
    sets: closeOpenSet(match.sets),
    completedAt: context.clock.now(),
  });
}

/** The only terminal state with no winner. It blocks knockout propagation. */
function reportNoResult(match: Match, context: MatchContext): Result<Match, DomainError> {
  const blocked = guardNotTerminal(match, 'reportNoResult');
  if (blocked) return err(blocked);

  return ok({
    ...match,
    status: MatchStatus.COMPLETED,
    resultType: MatchResultType.NO_RESULT,
    winnerTeamId: null,
    sets: closeOpenSet(match.sets),
    completedAt: context.clock.now(),
  });
}

function cancelMatch(
  match: Match,
  reason: string,
  context: MatchContext,
): Result<Match, DomainError> {
  if (isMatchTerminal(match)) {
    return err(
      invalidMatchTransition(match.status, 'cancelMatch', 'pertandingan sudah selesai atau dibatalkan'),
    );
  }
  if (reason.trim().length === 0) {
    return err(
      domainError(DomainErrorCode.INVALID_MATCH_TRANSITION, 'Membatalkan pertandingan wajib disertai alasan', {
        matchId: match.id,
      }),
    );
  }
  return ok({
    ...match,
    status: MatchStatus.CANCELLED,
    completedAt: context.clock.now(),
  });
}

/**
 * Admin reopen (tournament-lifecycle.md §5.1).
 *
 * The one route back out of COMPLETED. It exists so that corrections are an explicit,
 * auditable transition rather than an in-place edit of a finished result.
 */
function reopenMatch(match: Match): Result<Match, DomainError> {
  if (match.status !== MatchStatus.COMPLETED) {
    return err(
      invalidMatchTransition(match.status, 'reopenMatch', 'hanya pertandingan yang sudah selesai yang bisa dibuka kembali'),
    );
  }
  return ok({
    ...match,
    status: MatchStatus.IN_PROGRESS,
    resultType: null,
    winnerTeamId: null,
    walkoverAgainstTeamId: null,
    retiredTeamId: null,
    completedAt: null,
  });
}

/** Marks an in-progress set complete without a winner, preserving its score. */
function closeOpenSet(sets: readonly MatchSet[]): MatchSet[] {
  return sets.map((set) =>
    set.status === SetStatus.IN_PROGRESS
      ? { ...set, status: SetStatus.COMPLETED, winner: null }
      : set,
  );
}

function opponentOf(match: Match, teamId: TeamId): TeamId | null {
  if (match.homeTeamId === teamId) return match.awayTeamId;
  if (match.awayTeamId === teamId) return match.homeTeamId;
  return null;
}
