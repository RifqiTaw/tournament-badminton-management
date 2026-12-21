import type { Discipline, MatchSummary } from '@tournament/contracts';

/**
 * TEAM NORMAL display rules (Phase 12.6). A tie's score is rubbers won — never games,
 * which a tie has none of — so every list and card goes through these helpers rather
 * than reading `homeSetsWon` directly.
 */

type Scored = Pick<MatchSummary, 'kind' | 'homeSetsWon' | 'awaySetsWon' | 'homeRubbersWon' | 'awayRubbersWon' | 'relay'>;

export const isTie = (match: Pick<MatchSummary, 'kind'>): boolean => match.kind === 'TIE';
export const isRubber = (match: Pick<MatchSummary, 'kind'>): boolean => match.kind === 'RUBBER';

/** The two numbers shown for a match: rubbers won for a tie, games won otherwise. */
export function scoreOf(match: Scored): { home: number; away: number } {
  if (match.relay) return { home: match.relay.homeScore, away: match.relay.awayScore };
  return match.kind === 'TIE'
    ? { home: match.homeRubbersWon, away: match.awayRubbersWon }
    : { home: match.homeSetsWon, away: match.awaySetsWon };
}

/** What the numbers count, for captions and screen readers. */
export function scoreUnit(match: Pick<MatchSummary, 'kind' | 'relay'>): 'partai' | 'gim' | 'poin' {
  if (match.relay) return 'poin';
  return match.kind === 'TIE' ? 'partai' : 'gim';
}

export type RubberTone = 'live' | 'done' | 'dead' | 'pending';

export interface RubberStatus {
  readonly label: string;
  readonly tone: RubberTone;
  /** One line saying why, shown under the label when it is not obvious. */
  readonly hint: string | null;
}

/**
 * A rubber's status in the light of its tie. A rubber the tie no longer needs is not
 * "cancelled" in the organiser's sense — nobody called it off — so it reads as unplayed;
 * one still on court when the tie is decided may be finished, but changes nothing.
 */
export function rubberStatus(
  rubber: Pick<MatchSummary, 'status'>,
  tie: Pick<MatchSummary, 'status' | 'resultType'>,
): RubberStatus {
  const tieDecided = tie.status === 'COMPLETED';
  switch (rubber.status) {
    case 'COMPLETED':
      return { label: 'Selesai', tone: 'done', hint: null };
    case 'IN_PROGRESS':
      return tieDecided
        ? { label: 'Berlangsung', tone: 'live', hint: 'Hasil beregu sudah ditentukan; partai ini tidak mengubah pemenang.' }
        : { label: 'Berlangsung', tone: 'live', hint: null };
    case 'CANCELLED':
      if (tieDecided && tie.resultType === 'WALKOVER') {
        return { label: 'Tidak dimainkan', tone: 'dead', hint: 'Beregu dimenangkan lewat walkover.' };
      }
      return tieDecided
        ? { label: 'Tidak dimainkan', tone: 'dead', hint: 'Pemenang beregu sudah ditentukan, jadi partai ini tidak perlu dimainkan.' }
        : { label: 'Dibatalkan', tone: 'dead', hint: null };
    case 'READY':
      return { label: 'Siap main', tone: 'pending', hint: null };
    default:
      return { label: 'Belum dimulai', tone: 'pending', hint: null };
  }
}

/** Whether a list card or bracket slot prints numbers: results always, a tie's rubbers while it is live. */
export function showsScore(
  match: Pick<MatchSummary, 'kind' | 'status' | 'resultType' | 'relay' | 'scoreHidden'>,
): boolean {
  if (match.resultType === 'WALKOVER' || match.scoreHidden) return false;
  return match.status === 'COMPLETED' || ((match.kind === 'TIE' || !!match.relay) && match.status === 'IN_PROGRESS');
}

const GENDER_WORD = { MALE: ' Putra', FEMALE: ' Putri', MIXED: ' Campuran' } as const;

/** "Ganda Putri", "Ganda Campuran", or plain "Ganda" when anyone may play. */
export function rubberKindLabel(discipline: Discipline | null | undefined, gender?: MatchSummary['rubberGender']): string | null {
  const base = discipline === 'DOUBLES' ? 'Ganda' : discipline === 'SINGLES' ? 'Tunggal' : discipline === 'TRIPLES' ? 'Tiga lawan tiga' : null;
  return base && `${base}${gender ? GENDER_WORD[gender] : ''}`;
}

/** How many players a side puts on court for a partai or relay segment. */
export function lineupSizeOf(discipline: Discipline | null | undefined): number {
  return discipline === 'SINGLES' ? 1 : discipline === 'TRIPLES' ? 3 : 2;
}

/** "Partai 2 · Ganda Putri" */
export function rubberTitle(rubber: Pick<MatchSummary, 'rubberNumber' | 'rubberDiscipline' | 'rubberGender'>): string {
  const kind = rubberKindLabel(rubber.rubberDiscipline, rubber.rubberGender);
  return `Partai ${rubber.rubberNumber ?? '?'}${kind ? ` · ${kind}` : ''}`;
}

/** The rubbers of a tie in order of play. */
export function inPlayOrder<T extends Pick<MatchSummary, 'rubberNumber'>>(rubbers: readonly T[]): T[] {
  return [...rubbers].sort((a, b) => (a.rubberNumber ?? 0) - (b.rubberNumber ?? 0));
}

/** Names for lineup ids, from squad rosters; an id that is no longer on the roster reads "Pemain". */
export function lineupNames(
  ids: readonly string[] | null,
  roster: readonly { position: number; player: { id: string; fullName: string; displayName: string | null } }[] | null,
): string[] | null {
  if (ids === null) return null;
  const names = new Map((roster ?? []).map((member) => [member.player.id, member.player.displayName ?? member.player.fullName]));
  return ids.map((id) => names.get(id) ?? 'Pemain');
}
