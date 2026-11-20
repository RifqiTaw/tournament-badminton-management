import type { DomainError } from '../errors/domain-error.js';
import { invalidTeamState } from '../errors/constructors.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { MatchStatus, TeamStatus } from '../types/enums.js';
import type { Match, MatchId, Team, TeamId } from '../types/entities.js';
import { isMatchTerminal } from '../state-machines/match-state.js';

/**
 * Team withdrawal (tournament-lifecycle.md §8.1, ADR-015).
 *
 * V1 policy is `KEEP_PLAYED_RESULTS`: completed matches stand as played, remaining
 * matches become walkovers to the opponents, and the team stays in the standings
 * table marked WITHDRAWN and ineligible to qualify.
 *
 * `VOID_ALL_RESULTS` is the BWF group-stage rule: when a competitor cannot finish the
 * group stage, every group result involving them is removed, as if they had never
 * entered, so no opponent keeps a win (or a loss) against someone who left. Group
 * fixtures are voided (cancelled) and, because standings are derived, that is all it
 * takes — nothing is migrated. Knockout fixtures are not part of a group table, so
 * they still become walkovers exactly as under `KEEP_PLAYED_RESULTS`.
 *
 * This module returns a PLAN rather than performing the work. The engine says what
 * must happen; the application layer applies it inside one transaction.
 */

export const WithdrawalPolicy = {
  KEEP_PLAYED_RESULTS: 'KEEP_PLAYED_RESULTS',
  VOID_ALL_RESULTS: 'VOID_ALL_RESULTS',
} as const;
export type WithdrawalPolicy = (typeof WithdrawalPolicy)[keyof typeof WithdrawalPolicy];

export interface WithdrawalPlan {
  readonly team: Team;
  /** Matches that must be recorded as walkovers to the opponent. */
  readonly matchesToWalkover: readonly {
    readonly matchId: MatchId;
    readonly walkoverAgainstTeamId: TeamId;
    readonly winnerTeamId: TeamId;
  }[];
  /** Already-terminal matches, which stand exactly as they are. */
  readonly matchesLeftUnchanged: readonly MatchId[];
  /**
   * Group matches whose result is removed (VOID_ALL_RESULTS only), whatever their
   * state: played, scheduled or on court. Empty under KEEP_PLAYED_RESULTS.
   */
  readonly matchesVoided: readonly MatchId[];
  readonly warnings: readonly WithdrawalWarning[];
}

export interface WithdrawalWarning {
  readonly code: 'GROUP_NO_LONGER_VIABLE' | 'TEAM_HAD_PLAYED_MATCHES' | 'GROUP_RESULTS_VOIDED';
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface WithdrawalInput {
  readonly team: Team;
  /** Every match involving this team, in any state. */
  readonly matches: readonly Match[];
  readonly policy: WithdrawalPolicy;
  /** Active teams remaining in each affected group, keyed by group id. */
  readonly remainingActiveByGroup?: ReadonlyMap<string, number>;
}

export function planWithdrawal(
  input: WithdrawalInput,
): Result<WithdrawalPlan, DomainError> {
  const { team, matches, policy } = input;

  if (team.status === TeamStatus.WITHDRAWN) {
    return err(
      invalidTeamState(`Tim ini sudah mengundurkan diri`, { teamId: team.id }),
    );
  }

  const voidGroupResults = policy === WithdrawalPolicy.VOID_ALL_RESULTS;

  const matchesToWalkover: WithdrawalPlan['matchesToWalkover'] = [];
  const matchesLeftUnchanged: MatchId[] = [];
  const matchesVoided: MatchId[] = [];
  const warnings: WithdrawalWarning[] = [];

  let hasPlayed = false;
  let voidedPlayed = 0;

  for (const match of matches) {
    const involves = match.homeTeamId === team.id || match.awayTeamId === team.id;
    if (!involves) continue;

    if (voidGroupResults && match.groupId !== undefined) {
      // A match cancelled earlier has no result to remove.
      if (match.status === MatchStatus.CANCELLED) {
        matchesLeftUnchanged.push(match.id);
        continue;
      }
      if (match.status === MatchStatus.COMPLETED) voidedPlayed += 1;
      matchesVoided.push(match.id);
      continue;
    }

    if (isMatchTerminal(match)) {
      // Completed matches stand as played. This is the asymmetry ADR-015 accepts:
      // opponents met before the withdrawal have a real result, later ones get a
      // walkover.
      matchesLeftUnchanged.push(match.id);
      if (match.status === MatchStatus.COMPLETED) hasPlayed = true;
      continue;
    }

    const opponentId = match.homeTeamId === team.id ? match.awayTeamId : match.homeTeamId;
    if (opponentId === null) {
      // A knockout fixture whose other side has not resolved yet: nothing to award
      // until propagation fills it.
      matchesLeftUnchanged.push(match.id);
      continue;
    }

    (matchesToWalkover as WithdrawalPlan['matchesToWalkover'][number][]).push({
      matchId: match.id,
      walkoverAgainstTeamId: team.id,
      winnerTeamId: opponentId,
    });
  }

  if (hasPlayed) {
    warnings.push({
      code: 'TEAM_HAD_PLAYED_MATCHES',
      message: `Tim ini sudah pernah bertanding; hasil itu tetap berlaku dan sisa pertandingannya menjadi walkover`,
      details: { teamId: team.id, playedMatches: matchesLeftUnchanged.length },
    });
  }

  if (voidedPlayed > 0) {
    warnings.push({
      code: 'GROUP_RESULTS_VOIDED',
      message: `Hasil ${voidedPlayed} pertandingan grup tim ini dihapus; klasemen dihitung ulang tanpa pertandingan itu`,
      details: { teamId: team.id, voidedPlayedMatches: voidedPlayed },
    });
  }

  if (input.remainingActiveByGroup !== undefined) {
    for (const [groupId, remaining] of input.remainingActiveByGroup) {
      // A group needs at least two active teams to remain meaningful.
      if (remaining - 1 < 2) {
        warnings.push({
          code: 'GROUP_NO_LONGER_VIABLE',
          message: `Grup ini akan berisi kurang dari 2 tim aktif; kualifikasi dari grup ini terganggu`,
          details: { groupId, remainingActive: remaining - 1 },
        });
      }
    }
  }

  return ok({
    team: { ...team, status: TeamStatus.WITHDRAWN },
    matchesToWalkover,
    matchesLeftUnchanged,
    matchesVoided,
    warnings,
  });
}
