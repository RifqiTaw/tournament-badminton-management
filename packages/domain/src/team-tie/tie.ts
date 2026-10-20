import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { WalkoverPolicy } from '../config/scoring-rules.js';
import { Discipline, MatchStatus, Side } from '../types/enums.js';
import type { Match } from '../types/entities.js';

/**
 * TEAM NORMAL ties (Phase 12.5).
 *
 * A tie is decided by rubbers, not by sets: each rubber is an ordinary singles or
 * doubles match scored by the unchanged match engine, and the squad that wins a
 * majority of the configured rubbers wins the tie. Nothing here touches set scoring.
 */

export interface TieRubberDefinition {
  readonly discipline: Discipline;
}

/** Ties need an outright majority, so a level split is impossible by construction. */
export function validateTieRubbers(
  rubbers: readonly TieRubberDefinition[],
): Result<readonly TieRubberDefinition[], DomainError> {
  if (rubbers.length === 0 || rubbers.length % 2 === 0) {
    return err(
      domainError(
        DomainErrorCode.INVALID_CONFIGURATION,
        `Jumlah partai harus ganjil dan minimal 1, bukan ${rubbers.length}`,
        { rubberCount: rubbers.length },
      ),
    );
  }
  return ok(rubbers);
}

export function rubbersToWinTie(rubberCount: number): number {
  return Math.floor(rubberCount / 2) + 1;
}

/** The part of a rubber the tie needs. `winner` is the side, since both share squads. */
export interface RubberResult {
  readonly status: MatchStatus;
  readonly winner: Side | null;
}

export interface TieOutcome {
  readonly homeRubbersWon: number;
  readonly awayRubbersWon: number;
  readonly winner: Side | null;
  /**
   * Every rubber is terminal and still nobody holds a majority — only possible when
   * rubbers were cancelled or ended without a result. It needs an organiser decision.
   */
  readonly unresolvable: boolean;
}

export function computeTieOutcome(
  rubbers: readonly RubberResult[],
  rubberCount: number,
): TieOutcome {
  let home = 0;
  let away = 0;
  for (const rubber of rubbers) {
    if (rubber.status !== MatchStatus.COMPLETED) continue;
    if (rubber.winner === Side.HOME) home += 1;
    else if (rubber.winner === Side.AWAY) away += 1;
  }
  const target = rubbersToWinTie(rubberCount);
  const winner = home >= target ? Side.HOME : away >= target ? Side.AWAY : null;
  const allTerminal = rubbers.length === rubberCount && rubbers.every(
    (rubber) => rubber.status === MatchStatus.COMPLETED || rubber.status === MatchStatus.CANCELLED,
  );
  return { homeRubbersWon: home, awayRubbersWon: away, winner, unresolvable: winner === null && allTerminal };
}

export function lineupSize(discipline: Discipline): number {
  return discipline === Discipline.SINGLES ? 1 : 2;
}

/** A rubber lineup must be exactly the discipline's size, distinct, and from the squad. */
export function validateLineup(input: {
  readonly discipline: Discipline;
  readonly rosterPlayerIds: readonly string[];
  readonly playerIds: readonly string[];
}): Result<readonly string[], DomainError> {
  const required = lineupSize(input.discipline);
  if (input.playerIds.length !== required) {
    return err(
      domainError(
        DomainErrorCode.INVALID_LINEUP,
        `Partai ${input.discipline === Discipline.SINGLES ? 'tunggal' : 'ganda'} butuh tepat ${required} pemain, bukan ${input.playerIds.length}`,
        { required, received: input.playerIds.length },
      ),
    );
  }
  if (new Set(input.playerIds).size !== input.playerIds.length) {
    return err(domainError(DomainErrorCode.INVALID_LINEUP, 'Satu pemain tidak boleh dipasang dua kali di partai yang sama'));
  }
  const roster = new Set(input.rosterPlayerIds);
  const outsiders = input.playerIds.filter((id) => !roster.has(id));
  if (outsiders.length > 0) {
    return err(
      domainError(DomainErrorCode.INVALID_LINEUP, 'Pemain harus berasal dari skuad tim ini', { playerIds: outsiders }),
    );
  }
  return ok(input.playerIds);
}

/**
 * The tie as the standings engine should see it.
 *
 * Win, loss and match points come from the tie's own result. Its set and point
 * metrics are the games and rally points actually played in its completed rubbers —
 * real badminton games, never rubber wins in disguise — so SET_DIFFERENCE reads as
 * game difference for a TEAM table. A tie walkover credits the win only: a synthetic
 * game scoreline derived from rubber scoring rules would mean nothing at tie level.
 */
export function tieAsStandingsMatch(tie: Match, rubbers: readonly Match[]): Match {
  return {
    ...tie,
    sets: rubbers
      .filter((rubber) => rubber.status === MatchStatus.COMPLETED)
      .flatMap((rubber) => rubber.sets),
    scoringRules: { ...tie.scoringRules, walkoverPolicy: WalkoverPolicy.NO_CREDIT },
  };
}

/** Players who would be on court in two rubbers at once. */
export function overlappingPlayers(
  lineup: readonly string[],
  activeLineups: readonly (readonly string[])[],
): string[] {
  const active = new Set(activeLineups.flat());
  return lineup.filter((id) => active.has(id));
}
