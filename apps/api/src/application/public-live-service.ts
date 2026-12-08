import {
  activePublicLiveMode,
  hideLiveScore,
  PUBLIC_LIVE_PAUSED_RETRY_SECONDS,
  PUBLIC_LIVE_SLOW_SECONDS,
  stricterPublicLiveMode,
  type PublicLiveMode,
  type PublicLiveState,
  type UpdatePublicLiveRequest,
} from '@tournament/contracts';
import { matches, tournaments } from '@tournament/database';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { RequestHandler } from 'express';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoStringOrNull } from './context.js';
import { ApplicationError, fail } from './errors.js';
import { writeAudit } from './persistence.js';

/** How long a tournament's switch is remembered before it is read again. */
const SETTING_TTL_MS = 5_000;
/** A slug can be renamed, so which tournament it names is read again now and then. */
const SLUG_TTL_MS = 60_000;
/** Bounds the memory of which tournament a match belongs to (it never changes). */
const MAX_REMEMBERED_MATCHES = 20_000;

interface Setting {
  readonly mode: PublicLiveMode;
  readonly until: string | null;
  readonly readAt: number;
}

/**
 * The organisers' emergency switch for public live scores, and its gate.
 *
 * The gate sits in front of the two endpoints viewers poll (a tournament's live list,
 * and a match read with `?live=1`). It answers from memory: a tournament's switch is
 * read at most every few seconds and forgotten the moment an admin changes it, and the
 * tournament a match belongs to is remembered for good. So while live scores are paused,
 * the polling crowd costs no database work at all.
 *
 * Pages, schedules and brackets stay open while paused, but their answers go through
 * `redact`, so a reload (or a page that refreshes itself) shows no score in play either.
 */
export function createPublicLiveService(context: ApplicationContext) {
  const settings = new Map<string, Setting>();
  const slugs = new Map<string, { readonly id: string; readonly readAt: number }>();
  const matchTournaments = new Map<string, string>();

  const toState = (row: { mode: PublicLiveMode; until: string | null }): PublicLiveState => {
    const mode = activePublicLiveMode(row.mode, row.until, context.now());
    const serverMode = context.config.PUBLIC_LIVE_MODE;
    return { mode, until: mode === 'NORMAL' ? null : row.until, serverMode, effectiveMode: stricterPublicLiveMode(serverMode, mode) };
  };

  async function readSetting(tournamentId: string): Promise<Setting | undefined> {
    const now = context.now().getTime();
    const known = settings.get(tournamentId);
    if (known !== undefined && now - known.readAt < SETTING_TTL_MS) return known;
    const row = (await context.db
      .select({ mode: tournaments.publicLiveMode, until: tournaments.publicLiveUntil })
      .from(tournaments)
      .where(eq(tournaments.id, tournamentId))
      .limit(1))[0];
    if (row === undefined) return undefined;
    const setting = { mode: row.mode, until: toIsoStringOrNull(row.until), readAt: now };
    settings.set(tournamentId, setting);
    return setting;
  }

  /**
   * What viewers of this tournament get. Unknown and unpublished tournaments are left to
   * the route's own 404, so the gate never tells whether they exist.
   */
  async function viewerMode(tournamentId: string | undefined): Promise<PublicLiveMode> {
    const serverMode = context.config.PUBLIC_LIVE_MODE;
    if (serverMode === 'PAUSED' || tournamentId === undefined) return serverMode;
    const setting = await readSetting(tournamentId);
    if (setting === undefined) return serverMode;
    return stricterPublicLiveMode(serverMode, activePublicLiveMode(setting.mode, setting.until, context.now()));
  }

  async function tournamentForSlug(slug: string): Promise<string | undefined> {
    const now = context.now().getTime();
    const known = slugs.get(slug);
    if (known !== undefined && now - known.readAt < SLUG_TTL_MS) return known.id;
    const row = (await context.db.select({ id: tournaments.id }).from(tournaments).where(and(eq(tournaments.slug, slug), isNotNull(tournaments.publishedAt))).limit(1))[0];
    if (row === undefined) return undefined;
    if (slugs.size >= MAX_REMEMBERED_MATCHES) slugs.clear();
    slugs.set(slug, { id: row.id, readAt: now });
    return row.id;
  }

  async function tournamentForMatch(id: string): Promise<string | undefined> {
    const known = matchTournaments.get(id);
    if (known !== undefined) return known;
    const row = (await context.db
      .select({ tournamentId: matches.tournamentId })
      .from(matches)
      .innerJoin(tournaments, eq(tournaments.id, matches.tournamentId))
      .where(and(eq(matches.id, id), isNotNull(tournaments.publishedAt)))
      .limit(1))[0];
    if (row === undefined) return undefined;
    if (matchTournaments.size >= MAX_REMEMBERED_MATCHES) matchTournaments.clear();
    matchTournaments.set(id, row.tournamentId);
    return row.tournamentId;
  }

  const gate = (resolve: (request: Parameters<RequestHandler>[0]) => Promise<string | undefined> | string | undefined): RequestHandler =>
    (request, response, next) => {
      void (async () => {
        const mode = await viewerMode(await resolve(request));
        if (mode === 'PAUSED') {
          response.setHeader('retry-after', PUBLIC_LIVE_PAUSED_RETRY_SECONDS);
          throw new ApplicationError('LIVE_PAUSED', 'Skor live dihentikan sementara oleh panitia. Pantau skor di layar lapangan.', { retryAfter: PUBLIC_LIVE_PAUSED_RETRY_SECONDS });
        }
        if (mode === 'SLOW') response.locals.meta = { livePollSeconds: PUBLIC_LIVE_SLOW_SECONDS };
      })().then(() => next(), next);
    };

  async function redact<T extends Parameters<typeof hideLiveScore>[0]>(tournamentId: string | undefined, list: T[]): Promise<T[]> {
    if (!list.some((match) => match.status === 'IN_PROGRESS')) return list;
    return (await viewerMode(tournamentId)) === 'PAUSED' ? list.map(hideLiveScore) : list;
  }

  async function get(tournamentId: string): Promise<PublicLiveState> {
    const row = (await context.db
      .select({ mode: tournaments.publicLiveMode, until: tournaments.publicLiveUntil })
      .from(tournaments)
      .where(eq(tournaments.id, tournamentId))
      .limit(1))[0];
    if (row === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    return toState({ mode: row.mode, until: toIsoStringOrNull(row.until) });
  }

  return {
    /** For `/tournaments/:slug/live`. */
    gateTournamentLive: gate((request) => tournamentForSlug(String(request.params.slug))),
    /** For `/matches/:id`: only viewers following the score (`?live=1`); a page load always passes. */
    gateMatchLive: gate((request) => (request.query.live === '1' ? tournamentForMatch(String(request.params.id)) : undefined)),
    get,
    /** For lists of one tournament's matches that are not live polls. */
    redact,
    /** For a match page load, which the gate lets through. */
    async redactMatch<T extends Parameters<typeof hideLiveScore>[0]>(id: string, match: T): Promise<T> {
      if (match.status !== 'IN_PROGRESS') return match;
      return (await redact(await tournamentForMatch(id), [match]))[0]!;
    },

    async update(tournamentId: string, input: UpdatePublicLiveRequest, actor: Principal, requestId?: string): Promise<PublicLiveState> {
      const before = await get(tournamentId);
      const until = input.mode === 'NORMAL' || input.minutes === null
        ? null
        : new Date(context.now().getTime() + input.minutes * 60_000).toISOString();
      await context.db.transaction(async (transaction) => {
        await transaction
          .update(tournaments)
          .set({ publicLiveMode: input.mode, publicLiveUntil: until, updatedAt: context.now().toISOString() })
          .where(eq(tournaments.id, tournamentId));
        await writeAudit(context, transaction, actor, {
          action: 'PUBLIC_LIVE_MODE',
          entityType: 'TOURNAMENT',
          entityId: tournamentId,
          tournamentId,
          beforeState: { mode: before.mode, until: before.until },
          afterState: { mode: input.mode, until },
          ...(requestId ? { requestId } : {}),
        });
      });
      settings.delete(tournamentId);
      // Empties the public answers kept in memory, so viewers get the new pace at once.
      await context.realtime.tournamentChanged(tournamentId);
      return toState({ mode: input.mode, until });
    },
  };
}

export type PublicLiveService = ReturnType<typeof createPublicLiveService>;
