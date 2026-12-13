import type { Rally, ScorerMatch } from '@tournament/contracts';

import type { SyncRecord } from '@/hooks/use-scorer-sync';
import { ApiClientError, type ApiClient } from '@/lib/api/client';
import { scorerApi } from '@/lib/api/scorer';

/**
 * Keeps each game's rallies, in order, for the printed scoresheet.
 *
 * Scoring does not know this exists. It only looks at the record scoring keeps, has its
 * own place in storage and its own requests (one per finished game, on a route with its
 * own limit), and every failure is swallowed: the worst outcome is a scoresheet whose
 * points are filled in by hand.
 */

const PREFIX = 'scorer-rallies.v1.';
const KEEP_MS = 3 * 24 * 60 * 60_000;
const RETRY_MS = 30_000;
const MAX_RETRIES = 20;

interface GameLog {
  readonly rallies: readonly Rally[];
  /** The game is over, so its rallies can be sent. */
  readonly ready: boolean;
  readonly sent: boolean;
}

interface MatchLog {
  readonly savedAt: number;
  readonly games: Readonly<Record<string, GameLog>>;
}

export type RallySource = Pick<SyncRecord, 'taps' | 'serviceBefore' | 'tapBase'> & { readonly view: ScorerMatch };

const read = (matchId: string): MatchLog | null => {
  const raw = window.localStorage.getItem(PREFIX + matchId);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as MatchLog;
  } catch {
    return null;
  }
};

function write(matchId: string, games: Record<string, GameLog>): void {
  if (Object.keys(games).length === 0) window.localStorage.removeItem(PREFIX + matchId);
  else window.localStorage.setItem(PREFIX + matchId, JSON.stringify({ savedAt: Date.now(), games }));
}

/**
 * A game's rallies as this phone saw them, in order. Null unless the phone has the game
 * from 0-0 and its taps add up to the score: never a guess.
 */
export function ralliesOf(source: RallySource, setNumber: number): Rally[] | null {
  const set = source.view.sets.find((candidate) => candidate.setNumber === setNumber);
  const taps = source.taps[setNumber];
  if (set === undefined || taps === undefined) return null;
  const base = source.tapBase?.[setNumber] ?? { home: 0, away: 0 };
  const home = taps.filter((side) => side === 'HOME').length;
  if (base.home !== 0 || base.away !== 0 || home !== set.homeScore || taps.length - home !== set.awayScore) return null;
  const service = source.serviceBefore?.[setNumber] ?? [];
  return taps.map((side, index): Rally => ({ side, service: service.length === taps.length ? service[index] ?? null : null }));
}

/** Notes what scoring shows now. True when a finished game is waiting to be sent. */
export function captureRallies(source: RallySource): boolean {
  try {
    const { view } = source;
    const before = read(view.id)?.games ?? {};
    const games: Record<string, GameLog> = {};
    for (const set of view.sets) {
      const key = String(set.setNumber);
      const taps = source.taps[set.setNumber];
      const known = before[key];
      let next: GameLog | undefined = known;
      if (taps !== undefined) {
        const rallies = ralliesOf(source, set.setNumber);
        if (rallies === null || rallies.length === 0) next = undefined;
        else if (known === undefined || JSON.stringify(known.rallies) !== JSON.stringify(rallies)) next = { rallies, ready: false, sent: false };
      }
      if (next === undefined) continue;
      const over = set.status !== 'IN_PROGRESS' || view.status === 'COMPLETED';
      games[key] = over && !next.ready ? { ...next, ready: true } : next;
    }
    if (JSON.stringify(games) !== JSON.stringify(before)) write(view.id, games);
    return Object.values(games).some((game) => game.ready && !game.sent);
  } catch {
    return false;
  }
}

const matchIds = (): string[] =>
  Object.keys(window.localStorage).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length));

/** Sends what is waiting, from any match on this phone. Throws when it should be retried. */
async function sendWaiting(api: ApiClient): Promise<void> {
  for (const matchId of matchIds()) {
    const log = read(matchId);
    if (log === null) continue;
    if (Date.now() - log.savedAt > KEEP_MS) {
      window.localStorage.removeItem(PREFIX + matchId);
      continue;
    }
    for (const [key, game] of Object.entries(log.games)) {
      if (!game.ready || game.sent) continue;
      try {
        await scorerApi.saveRallies(api, matchId, Number(key), game.rallies);
      } catch (error) {
        const refused = error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429;
        if (!refused) throw error;
      }
      // Marked sent only if it did not change while on its way.
      const latest = read(matchId);
      const now = latest?.games[key];
      if (latest && now && JSON.stringify(now.rallies) === JSON.stringify(game.rallies)) write(matchId, { ...latest.games, [key]: { ...now, sent: true } });
    }
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;
let again = false;
let failures = 0;

/** Sends later, so the score always goes first. Outlives the match screen. */
export function scheduleRallyUpload(api: ApiClient, delay = 5000): void {
  if (sending) {
    again = true;
    return;
  }
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    sending = true;
    void sendWaiting(api)
      .then(() => {
        failures = 0;
      }, () => {
        failures += 1;
        again = failures <= MAX_RETRIES;
      })
      .finally(() => {
        sending = false;
        if (!again) return;
        again = false;
        scheduleRallyUpload(api, failures > 0 ? RETRY_MS : 5000);
      });
  }, delay);
}
