import { resolveSetRules } from '../config/scoring-rules.js';
import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import type { Clock } from '../support/clock.js';
import { validateCompletedSetScore } from '../scoring/set-rules.js';
import { getMatchWinner } from '../scoring/match-outcome.js';
import { MatchResultType, MatchStatus, SetStatus, Side } from '../types/enums.js';
import type { Match, MatchSet, TeamId } from '../types/entities.js';

/**
 * Tier 2 correction: changing a completed match (tournament-lifecycle.md §8.4).
 *
 * Separate from the live scoring commands on purpose. Live correction is routine and
 * needs no ceremony; changing a finished result is an administrative act that
 * requires a reason and triggers recomputation of everything derived from it.
 *
 * The engine's job here is narrow and strict: validate the corrected scores against
 * the match's own frozen rules, compute the winner rather than trusting one, and
 * report what downstream work the application layer must now redo. Writing the audit
 * entry and recomputing standings and brackets belong to the application layer.
 */

export interface CorrectionInput {
  readonly sets: readonly {
    readonly setNumber: number;
    readonly homeScore: number;
    readonly awayScore: number;
  }[];
  readonly resultType: MatchResultType;
  /** Required for WALKOVER. */
  readonly walkoverAgainstTeamId?: TeamId;
  /** Required for RETIREMENT and DISQUALIFICATION. */
  readonly retiredTeamId?: TeamId;
  /** Mandatory. A correction without a stated reason is refused. */
  readonly reason: string;
}

export interface CorrectionResult {
  readonly match: Match;
  /** True when the correction changed who won, which is what makes it dangerous. */
  readonly winnerChanged: boolean;
  readonly previousWinnerTeamId: TeamId | null;
}

export function correctMatch(
  match: Match,
  input: CorrectionInput,
  context: { readonly clock: Clock },
): Result<CorrectionResult, DomainError> {
  if (input.reason.trim().length === 0) {
    return err(
      domainError(DomainErrorCode.INVALID_MATCH_TRANSITION, 'Koreksi wajib disertai alasan', {
        matchId: match.id,
      }),
    );
  }

  if (match.status !== MatchStatus.COMPLETED) {
    return err(
      domainError(
        DomainErrorCode.INVALID_MATCH_TRANSITION,
        'Koreksi ini hanya untuk pertandingan yang sudah selesai; pertandingan yang berlangsung diubah langsung',
        { matchId: match.id, status: match.status },
      ),
    );
  }

  const previousWinnerTeamId = match.winnerTeamId;

  switch (input.resultType) {
    case MatchResultType.NORMAL:
      return correctToNormal(match, input, context, previousWinnerTeamId);

    case MatchResultType.WALKOVER: {
      if (input.walkoverAgainstTeamId === undefined) {
        return err(
          domainError(
            DomainErrorCode.INVALID_MATCH_TRANSITION,
            'Koreksi walkover harus menyebut tim yang tidak hadir',
            { matchId: match.id },
          ),
        );
      }
      const winnerTeamId = opponentOf(match, input.walkoverAgainstTeamId);
      if (winnerTeamId === null) {
        return err(notInMatch(match.id, input.walkoverAgainstTeamId));
      }
      const corrected: Match = {
        ...match,
        resultType: MatchResultType.WALKOVER,
        winnerTeamId,
        walkoverAgainstTeamId: input.walkoverAgainstTeamId,
        retiredTeamId: null,
        sets: [],
        completedAt: context.clock.now(),
      };
      return ok(finish(corrected, previousWinnerTeamId));
    }

    case MatchResultType.RETIREMENT:
    case MatchResultType.DISQUALIFICATION: {
      const affectedTeamId = input.retiredTeamId;
      if (affectedTeamId === undefined) {
        return err(
          domainError(
            DomainErrorCode.INVALID_MATCH_TRANSITION,
            'Koreksi mundur atau diskualifikasi harus menyebut timnya',
            { matchId: match.id },
          ),
        );
      }
      const winnerTeamId = opponentOf(match, affectedTeamId);
      if (winnerTeamId === null) return err(notInMatch(match.id, affectedTeamId));

      const rebuilt = rebuildSets(match, input.sets, { allowUnwonFinalSet: true });
      if (!rebuilt.ok) return rebuilt;

      const corrected: Match = {
        ...match,
        resultType: input.resultType,
        winnerTeamId,
        retiredTeamId: affectedTeamId,
        walkoverAgainstTeamId: null,
        sets: rebuilt.value,
        completedAt: context.clock.now(),
      };
      return ok(finish(corrected, previousWinnerTeamId));
    }

    case MatchResultType.NO_RESULT: {
      const rebuilt = rebuildSets(match, input.sets, { allowUnwonFinalSet: true });
      if (!rebuilt.ok) return rebuilt;
      const corrected: Match = {
        ...match,
        resultType: MatchResultType.NO_RESULT,
        winnerTeamId: null,
        walkoverAgainstTeamId: null,
        retiredTeamId: null,
        sets: rebuilt.value,
        completedAt: context.clock.now(),
      };
      return ok(finish(corrected, previousWinnerTeamId));
    }

    default:
      return err(
        domainError(
          DomainErrorCode.INVALID_MATCH_TRANSITION,
          `Jenis hasil koreksi tidak didukung: "${String(input.resultType)}"`,
          { matchId: match.id },
        ),
      );
  }
}

function correctToNormal(
  match: Match,
  input: CorrectionInput,
  context: { readonly clock: Clock },
  previousWinnerTeamId: TeamId | null,
): Result<CorrectionResult, DomainError> {
  const rebuilt = rebuildSets(match, input.sets, { allowUnwonFinalSet: false });
  if (!rebuilt.ok) return rebuilt;

  const winner = getMatchWinner(rebuilt.value, match.scoringRules);
  if (winner === null) {
    return err(
      domainError(
        DomainErrorCode.SET_NOT_WON,
        'Skor koreksi belum menentukan pemenang',
        { matchId: match.id },
      ),
    );
  }

  const corrected: Match = {
    ...match,
    resultType: MatchResultType.NORMAL,
    winnerTeamId: winner === Side.HOME ? match.homeTeamId : match.awayTeamId,
    walkoverAgainstTeamId: null,
    retiredTeamId: null,
    sets: rebuilt.value,
    // Putting a score right is not a new finish: the match keeps the time it ended.
    completedAt: match.completedAt ?? context.clock.now(),
  };

  return ok(finish(corrected, previousWinnerTeamId));
}

/**
 * Rebuilds the set list from corrected scores, revalidating against the match's own
 * frozen rules (ADR-004). A correction can never smuggle in a score that the rules in
 * force at the time would have rejected.
 */
function rebuildSets(
  match: Match,
  sets: readonly { setNumber: number; homeScore: number; awayScore: number }[],
  options: { readonly allowUnwonFinalSet: boolean },
): Result<MatchSet[], DomainError> {
  if (sets.length > match.scoringRules.bestOf) {
    return err(
      domainError(
        DomainErrorCode.TOO_MANY_SETS,
        `Pertandingan best of ${match.scoringRules.bestOf} tidak bisa punya ${sets.length} gim`,
        { matchId: match.id, bestOf: match.scoringRules.bestOf, provided: sets.length },
      ),
    );
  }

  const ordered = [...sets].sort((a, b) => a.setNumber - b.setNumber);
  const rebuilt: MatchSet[] = [];

  for (const [index, set] of ordered.entries()) {
    // Set numbers must be contiguous from 1 — a gap is a data error, not a shortcut.
    if (set.setNumber !== index + 1) {
      return err(
        domainError(
          DomainErrorCode.INVALID_SCORE,
          `Nomor gim harus berurutan dari 1; ditemukan gim ${set.setNumber} di urutan ${index + 1}`,
          { matchId: match.id, setNumber: set.setNumber },
        ),
      );
    }

    const rules = resolveSetRules(set.setNumber, match.scoringRules);
    const validated = validateCompletedSetScore(set.homeScore, set.awayScore, rules);

    if (validated.ok) {
      rebuilt.push({
        setNumber: set.setNumber,
        homeScore: set.homeScore,
        awayScore: set.awayScore,
        status: SetStatus.COMPLETED,
        winner: validated.value,
      });
      continue;
    }

    // An unwon final set is legitimate for a retirement: it is the interrupted set.
    const isFinalProvidedSet = index === ordered.length - 1;
    if (options.allowUnwonFinalSet && isFinalProvidedSet) {
      rebuilt.push({
        setNumber: set.setNumber,
        homeScore: set.homeScore,
        awayScore: set.awayScore,
        status: SetStatus.COMPLETED,
        winner: null,
      });
      continue;
    }

    return validated;
  }

  return ok(rebuilt);
}

function finish(match: Match, previousWinnerTeamId: TeamId | null): CorrectionResult {
  return {
    match,
    winnerChanged: match.winnerTeamId !== previousWinnerTeamId,
    previousWinnerTeamId,
  };
}

function notInMatch(matchId: string, teamId: TeamId): DomainError {
  return domainError(
    DomainErrorCode.INVALID_MATCH_TRANSITION,
    `Tim ini tidak bermain di pertandingan ini`,
    { matchId, teamId },
  );
}

function opponentOf(match: Match, teamId: TeamId): TeamId | null {
  if (match.homeTeamId === teamId) return match.awayTeamId;
  if (match.awayTeamId === teamId) return match.homeTeamId;
  return null;
}
