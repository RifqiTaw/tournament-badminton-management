import type { MatchIncident, Rally, Scoresheet } from '@tournament/contracts';

import { afterRally } from '@/lib/scorer/service';

/** Lays a match out on the umpire's scoresheet: 6 blocks of 4 rows and 35 columns. */

export const COLUMNS = 35;
export const BLOCKS_PER_PAGE = 6;

/** 0-1: home players; 2-3: away players. */
export type Row = 0 | 1 | 2 | 3;
export interface Mark { readonly row: Row; readonly text: string }
/** The circled final score, in a column of its own. */
export interface FinalScore { readonly column: number; readonly home: number; readonly away: number }

export interface Block {
  /** Null on a block no game uses. */
  readonly setNumber: number | null;
  readonly continued: boolean;
  /** S (first server) and R (first receiver), beside the names. */
  readonly service: readonly Mark[];
  readonly columns: readonly (readonly Mark[])[];
  readonly final: FinalScore | null;
  /** Not recorded: the umpire fills it in by hand. */
  readonly byHand: boolean;
}

const CARD: Partial<Record<MatchIncident['kind'], string>> = { WARNING: 'W', FAULT: 'F', DISQUALIFICATION: 'Dis', INJURY: 'I', SUSPENSION: 'S' };

const playerRow = (side: 'HOME' | 'AWAY', index: number): Row => ((side === 'HOME' ? 0 : 2) + index) as Row;

const emptyBlock = (): Block => ({ setNumber: null, continued: false, service: [], columns: [], final: null, byHand: false });

export interface Players { readonly home: readonly string[]; readonly away: readonly string[] }

/** One game laid out as the umpire writes it, before it is cut into blocks. */
export interface GameSheet {
  readonly service: readonly Mark[];
  readonly columns: readonly (readonly Mark[])[];
  readonly home: number;
  readonly away: number;
}

/**
 * A game's columns: the opening 0s, then each point in the row of the player who scored it
 * (the one serving next), with W/F/I/S/Dis cards where they were given. Null when the
 * rallies cannot be placed: none, or a pair's rallies without who served.
 */
export function gameSheet(rallies: readonly Rally[], players: Players, incidents: readonly MatchIncident[], setNumber: number): GameSheet | null {
  const doubles = { home: players.home.length > 1, away: players.away.length > 1 };
  // Who served is only needed to tell a pair apart; without it the points cannot be placed.
  if (rallies.length === 0 || ((doubles.home || doubles.away) && rallies.some((rally) => rally.service === null))) return null;
  const first = rallies[0]?.service ?? null;
  const service: Mark[] = [];
  const server = first ? playerRow(first.side, doubles[first.side === 'HOME' ? 'home' : 'away'] ? first.playerIndex : 0) : null;
  // At 0 the receiver stands in the right court.
  const receiver = first ? (first.side === 'HOME' ? playerRow('AWAY', doubles.away ? first.awayRight : 0) : playerRow('HOME', doubles.home ? first.homeRight : 0)) : null;
  if (server !== null) service.push({ row: server, text: 'S' });
  if (receiver !== null && (doubles.home || doubles.away)) service.push({ row: receiver, text: 'R' });
  const columns: Mark[][] = [[server ?? 0, receiver ?? 2].map((row) => ({ row: row as Row, text: '0' }))];

  const marks = incidents.filter((incident) => incident.setNumber === setNumber && CARD[incident.kind] !== undefined);
  const marksAt = (played: number, last: boolean) => {
    for (const incident of marks) {
      const at = incident.homeScore + incident.awayScore;
      if (at !== played && !(last && at > played)) continue;
      const side = incident.side ?? 'HOME';
      const index = incident.playerName === null ? 0 : players[side === 'HOME' ? 'home' : 'away'].indexOf(incident.playerName);
      columns.push([{ row: playerRow(side, Math.min(1, Math.max(0, index))), text: CARD[incident.kind]! }]);
    }
  };

  let home = 0;
  let away = 0;
  marksAt(0, false);
  rallies.forEach((rally, index) => {
    if (rally.side === 'HOME') home += 1;
    else away += 1;
    const pair = rally.side === 'HOME' ? doubles.home : doubles.away;
    const next = pair ? (rallies[index + 1]?.service ?? afterRally(rally.service!, rally.side, { home, away }, doubles)) : null;
    // The winner of the rally serves next; a service corrected to the other side is the umpire's to sort out.
    const player = next === null ? 0 : next.side === rally.side ? next.playerIndex : afterRally(rally.service!, rally.side, { home, away }, doubles).playerIndex;
    columns.push([{ row: playerRow(rally.side, player), text: String(rally.side === 'HOME' ? home : away) }]);
    marksAt(index + 1, index === rallies.length - 1);
  });
  return { service, columns, home, away };
}

export function scoresheetBlocks(sheet: Scoresheet): Block[] {
  const players = { home: sheet.context.players?.home ?? [], away: sheet.context.players?.away ?? [] };
  const incidents = sheet.match.incidents ?? [];
  const blocks: Block[] = [];

  for (const set of sheet.match.sets) {
    if (set.status === 'IN_PROGRESS' && sheet.match.status === 'IN_PROGRESS') continue;
    const game = sheet.games.find((candidate) => candidate.setNumber === set.setNumber);
    const laid = gameSheet(game?.rallies ?? [], players, incidents, set.setNumber);

    if (laid === null) {
      // Room for the umpire to write it: two blocks when one would not do.
      const needed = 1 + set.homeScore + set.awayScore + 2 > COLUMNS ? 2 : 1;
      for (let index = 0; index < needed; index += 1) blocks.push({ ...emptyBlock(), setNumber: set.setNumber, continued: index > 0, byHand: true });
      continue;
    }
    const { service, columns, home, away } = laid;
    for (let start = 0; start < columns.length; start += COLUMNS) {
      const part = columns.slice(start, start + COLUMNS);
      const last = start + COLUMNS >= columns.length;
      // After the last rally: one empty column, then the final score.
      const room = part.length + 2 <= COLUMNS;
      blocks.push({ setNumber: set.setNumber, continued: start > 0, service: start === 0 ? service : [], columns: part, final: last && room ? { column: part.length + 1, home, away } : null, byHand: false });
      if (last && !room) blocks.push({ ...emptyBlock(), setNumber: set.setNumber, continued: true, final: { column: 0, home, away } });
    }
  }
  return blocks;
}

/** Whole pages of six blocks, padded with empty ones like the paper form. */
export function scoresheetPages(blocks: readonly Block[]): Block[][] {
  const pages: Block[][] = [];
  for (let start = 0; start < Math.max(1, blocks.length); start += BLOCKS_PER_PAGE) {
    const page = blocks.slice(start, start + BLOCKS_PER_PAGE);
    while (page.length < BLOCKS_PER_PAGE) page.push(emptyBlock());
    pages.push(page);
  }
  return pages;
}

const ROUNDS: readonly [RegExp, string][] = [
  [/^perempat\s*final$/i, 'QF'],
  [/^semi\s*final$/i, 'SF'],
  [/^final$/i, 'F'],
  [/^(\d+) besar$/i, 'R$1'],
];

/** "QF - #9", as on the tournament's own sheets. */
export function matchNumberText(roundLabel: string, matchNumber: number | undefined): string {
  const found = ROUNDS.find(([pattern]) => pattern.test(roundLabel.trim()));
  const round = found ? roundLabel.trim().replace(found[0], found[1]) : roundLabel;
  return matchNumber === undefined ? round : `${round} - #${matchNumber}`;
}

export function durationText(startedAt: string | null, completedAt: string | null): string {
  if (startedAt === null || completedAt === null) return '';
  return `${Math.max(1, Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 60_000))} (Mins)`;
}

const INCIDENT_LABEL: Record<MatchIncident['kind'], string> = {
  WARNING: 'W · Peringatan (kartu kuning)',
  FAULT: 'F · Pelanggaran (kartu merah)',
  DISQUALIFICATION: 'Dis · Diskualifikasi (kartu hitam)',
  INJURY: 'I · Cedera',
  SUSPENSION: 'S · Permainan dihentikan',
  RESUME: 'Permainan dilanjutkan',
};

/** The written notes at the foot of the sheet. */
export function scoresheetNotes(sheet: Scoresheet, clock: (iso: string) => string): string[] {
  const { match, context } = sheet;
  const losers: Record<string, string> = {};
  for (const team of [context.homeTeam, context.awayTeam]) if (team) losers[team.id] = team.displayName;
  const notes = (match.incidents ?? []).map((incident) => {
    const who = incident.playerName ?? (incident.side === null ? null : (incident.side === 'HOME' ? context.homeTeam : context.awayTeam)?.displayName);
    const where = incident.setNumber === null ? 'Antargim' : `Gim ${incident.setNumber}, ${incident.homeScore}-${incident.awayScore}`;
    return `${where}: ${INCIDENT_LABEL[incident.kind]}${who ? ` ${who}` : ''}, pukul ${clock(incident.occurredAt)}`;
  });
  const out = match.walkoverAgainstTeamId ?? match.retiredTeamId;
  const loser = out === null ? '' : ` (${losers[out] ?? ''})`;
  if (match.resultType === 'WALKOVER') notes.push(`Walkover${loser}`);
  if (match.resultType === 'RETIREMENT') notes.push(`Retired / mundur${loser}`);
  if (match.resultType === 'DISQUALIFICATION') notes.push('Pertandingan berakhir karena diskualifikasi');
  return notes;
}
