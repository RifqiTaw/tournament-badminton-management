/**
 * Finds which registered team an imported order of play means.
 *
 * Only certain matches are taken automatically: the same players (in any order), or a
 * mapping the organiser chose on an earlier import. A changed partner or a misspelling
 * only produces suggestions — the organiser decides, so no match lands on the wrong team.
 */

export interface TeamCandidate {
  readonly id: string;
  readonly displayName: string;
  /** Player names, as registered. */
  readonly players: readonly string[];
}

export interface TeamSuggestion {
  readonly teamId: string;
  readonly displayName: string;
  readonly reason: 'PARTNER_CHANGED' | 'SIMILAR';
}

/** Lower case, no accents or punctuation, single spaces. */
export function normaliseName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** A team's identity in a file: its players' normalised names, sorted. */
export function sideKey(names: readonly string[]): string {
  return names.map(normaliseName).filter(Boolean).sort().join('|');
}

/** Players of a candidate, from its members or, failing that, its display name. */
function playersOf(candidate: TeamCandidate): string[] {
  const names = candidate.players.length > 0 ? candidate.players : candidate.displayName.split(/\s*(?:\/|\+|&)\s*/);
  return names.map(normaliseName).filter(Boolean);
}

/** Dice similarity of letter pairs: 1 for the same text, near 0 for unrelated text. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const pairs = (text: string) => {
    const result = new Map<string, number>();
    const compact = text.replace(/\s+/g, ' ');
    for (let index = 0; index < compact.length - 1; index += 1) {
      const pair = compact.slice(index, index + 2);
      result.set(pair, (result.get(pair) ?? 0) + 1);
    }
    return result;
  };
  const left = pairs(a);
  const right = pairs(b);
  let shared = 0;
  for (const [pair, count] of left) shared += Math.min(count, right.get(pair) ?? 0);
  const total = [...left.values()].reduce((sum, count) => sum + count, 0) + [...right.values()].reduce((sum, count) => sum + count, 0);
  return total === 0 ? 0 : (2 * shared) / total;
}

const SIMILAR = 0.82;

export function matchTeam(
  names: readonly string[],
  candidates: readonly TeamCandidate[],
): { teamId: string | null; suggestions: TeamSuggestion[] } {
  const wanted = names.map(normaliseName).filter(Boolean);
  const key = [...wanted].sort().join('|');
  const exact = candidates.filter((candidate) => [...playersOf(candidate)].sort().join('|') === key);
  if (exact.length === 1) return { teamId: exact[0]!.id, suggestions: [] };

  const suggestions: TeamSuggestion[] = [];
  for (const candidate of candidates) {
    const players = playersOf(candidate);
    if (exact.includes(candidate)) {
      suggestions.push({ teamId: candidate.id, displayName: candidate.displayName, reason: 'SIMILAR' });
      continue;
    }
    // Every player matched to a near spelling of a registered one: a typo, not a new team.
    const close = wanted.length === players.length && wanted.every((name) => players.some((player) => similarity(name, player) >= SIMILAR));
    if (close) {
      suggestions.push({ teamId: candidate.id, displayName: candidate.displayName, reason: 'SIMILAR' });
      continue;
    }
    // Doubles with one player the same: most often a partner swapped after the draw.
    const shared = wanted.filter((name) => players.includes(name)).length;
    if (wanted.length > 1 && shared > 0 && shared < wanted.length) {
      suggestions.push({ teamId: candidate.id, displayName: candidate.displayName, reason: 'PARTNER_CHANGED' });
    }
  }
  return { teamId: null, suggestions: suggestions.slice(0, 5) };
}
