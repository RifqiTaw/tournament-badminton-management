import { domainError, DomainErrorCode } from '../errors/domain-error.js';
import type { DomainError } from '../errors/domain-error.js';
import { err, ok } from '../support/result.js';
import type { Result } from '../support/result.js';
import { WalkoverPolicy } from '../config/scoring-rules.js';
import { Discipline, MatchStatus, RubberGender, Side } from '../types/enums.js';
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
  readonly gender?: RubberGender | null | undefined;
}

/** What a lineup check needs to know about a player in a men's, women's or mixed rubber. */
export interface LineupPlayer {
  readonly name: string;
  /** As recorded on the player's profile; null when nobody filled it in. */
  readonly gender: string | null;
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
  const triples = rubbers.findIndex((rubber) => rubber.discipline === Discipline.TRIPLES);
  if (triples >= 0) {
    return err(
      domainError(
        DomainErrorCode.INVALID_CONFIGURATION,
        `Partai ${triples + 1}: tiga lawan tiga hanya untuk estafet`,
        { rubberNumber: triples + 1 },
      ),
    );
  }
  const singlesMixed = rubbers.findIndex(
    (rubber) => rubber.gender === RubberGender.MIXED && rubber.discipline !== Discipline.DOUBLES,
  );
  if (singlesMixed >= 0) {
    return err(
      domainError(
        DomainErrorCode.INVALID_CONFIGURATION,
        `Partai ${singlesMixed + 1}: campuran hanya untuk partai ganda`,
        { rubberNumber: singlesMixed + 1 },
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
  switch (discipline) {
    case Discipline.SINGLES: return 1;
    case Discipline.DOUBLES: return 2;
    case Discipline.TRIPLES: return 3;
  }
}

const DISCIPLINE_LABEL: Readonly<Record<Discipline, string>> = {
  [Discipline.SINGLES]: 'tunggal',
  [Discipline.DOUBLES]: 'ganda',
  [Discipline.TRIPLES]: 'tiga lawan tiga',
};

/** A rubber lineup must be exactly the discipline's size, distinct, and from the squad. */
export function validateLineup(input: {
  readonly discipline: Discipline;
  readonly rosterPlayerIds: readonly string[];
  readonly playerIds: readonly string[];
  readonly gender?: RubberGender | null | undefined;
  readonly players?: ReadonlyMap<string, LineupPlayer> | undefined;
}): Result<readonly string[], DomainError> {
  const required = lineupSize(input.discipline);
  if (input.playerIds.length !== required) {
    return err(
      domainError(
        DomainErrorCode.INVALID_LINEUP,
        `Partai ${DISCIPLINE_LABEL[input.discipline]} butuh tepat ${required} pemain, bukan ${input.playerIds.length}`,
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
  const genderProblem = input.gender ? lineupGenderProblem(input.gender, input.playerIds, input.players) : null;
  if (genderProblem !== null) return err(genderProblem);
  return ok(input.playerIds);
}

function lineupGenderProblem(
  required: RubberGender,
  playerIds: readonly string[],
  players: ReadonlyMap<string, LineupPlayer> | undefined,
): DomainError | null {
  const entries = playerIds.map((id) => ({ id, name: players?.get(id)?.name ?? 'Pemain', gender: players?.get(id)?.gender ?? null }));
  const refuse = (message: string, offenders: typeof entries) =>
    domainError(DomainErrorCode.INVALID_LINEUP, message, { playerIds: offenders.map((entry) => entry.id) });
  const names = (list: typeof entries) => list.map((entry) => entry.name).join(', ');

  const unknown = entries.filter((entry) => entry.gender === null);
  if (unknown.length > 0) return refuse(`Jenis kelamin ${names(unknown)} belum diisi`, unknown);

  if (required === RubberGender.MIXED) {
    const genders = entries.map((entry) => entry.gender).sort();
    return genders[0] === RubberGender.FEMALE && genders[1] === RubberGender.MALE
      ? null
      : refuse('Ganda campuran butuh satu pemain putra dan satu pemain putri', entries);
  }
  const wrong = entries.filter((entry) => entry.gender !== required);
  return wrong.length === 0
    ? null
    : refuse(`Partai ${required === RubberGender.MALE ? 'putra' : 'putri'} tidak bisa diisi ${names(wrong)}`, wrong);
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
