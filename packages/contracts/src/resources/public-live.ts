import { z } from 'zod';

import { isoDateTimeSchema } from '../common/primitives.js';

/**
 * The organisers' emergency switch for public live scores.
 *
 * - `NORMAL`: viewers follow live scores at the usual pace.
 * - `SLOW`: viewers ask every `PUBLIC_LIVE_SLOW_SECONDS` instead.
 * - `PAUSED`: the live-score endpoints answer `LIVE_PAUSED` without touching the
 *   database; schedules and brackets stay open, without the scores of matches in play.
 *
 * Referees, the desk, court monitors and admins are never affected: they use their own
 * signed-in routes.
 */
export const publicLiveModeSchema = z.enum(['NORMAL', 'SLOW', 'PAUSED']);
export type PublicLiveMode = z.infer<typeof publicLiveModeSchema>;

/** How often viewers poll while the organisers have slowed live scores down. */
export const PUBLIC_LIVE_SLOW_SECONDS = 30;
/** How often paused viewers check whether live scores are back. */
export const PUBLIC_LIVE_PAUSED_RETRY_SECONDS = 60;

const SEVERITY: Record<PublicLiveMode, number> = { NORMAL: 0, SLOW: 1, PAUSED: 2 };

/** The stricter of two modes: the server owner's switch and the tournament's. */
export function stricterPublicLiveMode(a: PublicLiveMode, b: PublicLiveMode): PublicLiveMode {
  return SEVERITY[a] >= SEVERITY[b] ? a : b;
}

/** A tournament's own setting once its time limit, if any, has run out. */
export function activePublicLiveMode(mode: PublicLiveMode, until: string | null, now: Date): PublicLiveMode {
  return until !== null && Date.parse(until) <= now.getTime() ? 'NORMAL' : mode;
}

interface ScoreBearing {
  status: string;
  revision: number;
  homeSetsWon: number;
  awaySetsWon: number;
  homeRubbersWon: number;
  awayRubbersWon: number;
  sets?: unknown[] | undefined;
  relay?: unknown;
  scoreHidden?: boolean | undefined;
}

/**
 * A match as viewers may see it while live scores are stopped: one in play keeps its
 * players and court but no score. Its revision drops to 0, so that the real answer wins
 * as soon as scores are back, even if no point was played in between.
 */
export function hideLiveScore<T extends ScoreBearing>(match: T): T {
  if (match.status !== 'IN_PROGRESS') return match;
  return {
    ...match,
    scoreHidden: true,
    revision: 0,
    homeSetsWon: 0,
    awaySetsWon: 0,
    homeRubbersWon: 0,
    awayRubbersWon: 0,
    ...(match.sets === undefined ? {} : { sets: [] }),
    ...(match.relay ? { relay: null } : {}),
  };
}

export const publicLiveStateSchema = z.object({
  /** What the organisers set for this tournament, after any time limit has run out. */
  mode: publicLiveModeSchema,
  /** When it goes back to `NORMAL` by itself; null means "until switched back". */
  until: isoDateTimeSchema.nullable(),
  /** The server owner's switch for every tournament (`PUBLIC_LIVE_MODE`). */
  serverMode: publicLiveModeSchema,
  /** What viewers actually get: the stricter of the two. */
  effectiveMode: publicLiveModeSchema,
});
export type PublicLiveState = z.infer<typeof publicLiveStateSchema>;

export const publicLiveDurationsMinutes = [15, 30, 60] as const;

export const updatePublicLiveRequestSchema = z
  .object({
    mode: publicLiveModeSchema,
    /** Go back to `NORMAL` after this many minutes; null keeps it until switched back. */
    minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).nullable().default(null),
  })
  .strict();
export type UpdatePublicLiveRequest = z.infer<typeof updatePublicLiveRequestSchema>;
