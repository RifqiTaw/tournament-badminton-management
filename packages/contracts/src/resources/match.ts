import { relayProjectionSchema } from './relay.js';
import { z } from 'zod';
import {
  countSchema,
  entityIdSchema,
  isoDateSchema,
  isoDateTimeSchema,
  nonEmptyTextSchema,
  positiveIntSchema,
  reasonSchema,
  revisionSchema,
} from '../common/primitives.js';
import {
  categoryDisciplineSchema, rubberGenderSchema,
  matchKindSchema,
  matchResultTypeSchema,
  matchStatusSchema,
  setStatusSchema,
  sideSchema,
} from '../enums.js';
import { scoringRulesSchema } from './configuration.js';

/**
 * Match, scoring and result resources (api-design.md §5.8 and §6).
 *
 * Score *values* are validated for shape only — non-negative integers. Whether
 * `21-20` is a legal completed set depends on the match's own frozen scoring rules,
 * and that judgement belongs to the engine, not to the wire contract. Duplicating it
 * here would create two sources of truth for the same rule.
 */

export const serviceStateSchema = z.object({
  side: sideSchema,
  playerIndex: z.number().int().min(0).max(1),
  homeRight: z.number().int().min(0).max(1),
  awayRight: z.number().int().min(0).max(1),
});
export type ServiceState = z.infer<typeof serviceStateSchema>;

export const matchSetSchema = z.object({
  setNumber: positiveIntSchema,
  homeScore: countSchema,
  awayScore: countSchema,
  status: setStatusSchema,
  /** Null for a set completed without being won — the interrupted set of a retirement. */
  winner: sideSchema.nullable(),
  serviceState: serviceStateSchema.nullable().optional(),
});
export type MatchSet = z.infer<typeof matchSetSchema>;

export const matchSummarySchema = z.object({
  relay: relayProjectionSchema.nullable().optional(),
  id: entityIdSchema,
  categoryId: entityIdSchema,
  stageId: entityIdSchema,
  groupId: entityIdSchema.nullable(),
  bracketSlotId: entityIdSchema.nullable(),
  roundNumber: positiveIntSchema,
  roundLabel: nonEmptyTextSchema,
  /** Play order within the category; auto-scheduling books fixtures in this order. */
  matchNumber: positiveIntSchema.optional(),
  /** When the match last changed — for a live match, roughly when the last score arrived. */
  updatedAt: isoDateTimeSchema.optional(),
  homeTeamId: entityIdSchema.nullable(),
  awayTeamId: entityIdSchema.nullable(),
  courtId: entityIdSchema.nullable(),
  scheduledAt: isoDateTimeSchema.nullable(),
  status: matchStatusSchema,
  resultType: matchResultTypeSchema.nullable(),
  winnerTeamId: entityIdSchema.nullable(),
  /** Games won. Always 0 on a TIE, which has no games of its own. */
  homeSetsWon: countSchema,
  awaySetsWon: countSchema,
  revision: revisionSchema,
  /**
   * SINGLE everywhere outside TEAM NORMAL. A TIE occupies the fixture or bracket slot;
   * its RUBBERs reference it through `parentMatchId` and are the matches actually scored.
   */
  kind: matchKindSchema,
  parentMatchId: entityIdSchema.nullable(),
  rubberNumber: positiveIntSchema.nullable(),
  rubberDiscipline: categoryDisciplineSchema.nullable(),
  /** Who may play this rubber; null or absent when it is open to anyone. */
  rubberGender: rubberGenderSchema.nullable().optional(),
  /** Player IDs in on-court order for a TEAM NORMAL rubber. */
  homeLineup: z.array(entityIdSchema).nullable().optional(),
  awayLineup: z.array(entityIdSchema).nullable().optional(),
  /** Rubbers won, on a TIE only (0 elsewhere) — deliberately separate from games won. */
  homeRubbersWon: countSchema,
  awayRubbersWon: countSchema,
  /**
   * Point scores per game, for list cards that show a live or final score without
   * opening the match. Present on list responses; a TIE has none of its own.
   */
  sets: z.array(matchSetSchema).optional(),
  /**
   * An imported match's identity in its source order of play — event and number, e.g.
   * "KELAS B - Group 01#1". Null for matches this app laid out itself.
   */
  externalRef: z.string().nullable().optional(),
  /** Its row in the imported order of play, which the match desk calls in. */
  playOrder: z.number().int().nullable().optional(),
  /**
   * The day it is played, when the order of play gave a day but no time ("Sat 12/12/2026
   * #1"); null once it has a time (`scheduledAt`), which always wins. YYYY-MM-DD.
   */
  scheduledDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  /** Its turn on that day ("#1": every match of turn 1 is played at once), when given. */
  turn: z.number().int().positive().nullable().optional(),
  /** When the match desk called it to its court; null while it waits for a call. */
  calledAt: isoDateTimeSchema.nullable().optional(),
  /** When it was started and finished: the match clock on scoreboards and live pages. */
  startedAt: isoDateTimeSchema.nullable().optional(),
  completedAt: isoDateTimeSchema.nullable().optional(),
  /** Set on public answers while the organisers have stopped live scores. */
  scoreHidden: z.boolean().optional(),
});
export type MatchSummary = z.infer<typeof matchSummarySchema>;

export const matchDetailSchema = matchSummarySchema.extend({
  /** A RUBBER's players, drawn from each squad's roster; null until set or on other kinds. */
  homeLineup: z.array(entityIdSchema).nullable(),
  awayLineup: z.array(entityIdSchema).nullable(),
  sets: z.array(matchSetSchema),
  walkoverAgainstTeamId: entityIdSchema.nullable(),
  retiredTeamId: entityIdSchema.nullable(),
  startedAt: isoDateTimeSchema.nullable(),
  completedAt: isoDateTimeSchema.nullable(),
  /** Frozen at match creation; the rules this match is scored under (ADR-004). */
  scoringRules: scoringRulesSchema,
});
export type MatchDetail = z.infer<typeof matchDetailSchema>;

/** Why a court's referee calls the tournament referee ("Panggil referee"). */
export const refereeCallReasonSchema = z.enum(['PROTEST', 'SHUTTLES', 'MEDICAL', 'OTHER']);
export type RefereeCallReason = z.infer<typeof refereeCallReasonSchema>;

/** A call for the tournament referee from a court, until the desk marks it handled. */
export const refereeCallSchema = z.object({ reason: refereeCallReasonSchema, calledAt: isoDateTimeSchema });
export type RefereeCall = z.infer<typeof refereeCallSchema>;

/** `POST /scorer/matches/:id/referee-call`. */
export const callRefereeRequestSchema = z.object({ reason: refereeCallReasonSchema });
export type CallRefereeRequest = z.infer<typeof callRefereeRequestSchema>;

/** The answer of the referee-call routes: the court's open call, or null. */
export const refereeCallStateSchema = z.object({ refereeCall: refereeCallSchema.nullable() });
export type RefereeCallState = z.infer<typeof refereeCallStateSchema>;

/**
 * What the court's referee notes during a match: cards (yellow, red, black), an injury, and
 * play stopped and resumed. A red card's point goes through the score like any other; a
 * black card ends the match (`POST /scorer/matches/:id/disqualify`). Kept from the public.
 */
export const matchIncidentKindSchema = z.enum(['WARNING', 'FAULT', 'DISQUALIFICATION', 'INJURY', 'SUSPENSION', 'RESUME']);
export type MatchIncidentKind = z.infer<typeof matchIncidentKindSchema>;

const incidentFields = {
  /** Made by the court phone, so a resend after a lost connection is one incident. */
  id: z.uuid(),
  /** Whose player; null for play stopped or resumed. */
  side: sideSchema.nullable(),
  /** The player as shown on the court phone. */
  playerName: z.string().trim().min(1).max(200).nullable(),
  /** The game and score when it happened; null between games. */
  setNumber: positiveIntSchema.max(99).nullable(),
  homeScore: countSchema.max(999),
  awayScore: countSchema.max(999),
  occurredAt: isoDateTimeSchema,
};
export const matchIncidentSchema = z.object({ ...incidentFields, kind: matchIncidentKindSchema });
export type MatchIncident = z.infer<typeof matchIncidentSchema>;

/** `POST /scorer/matches/:id/incidents`. A black card has its own route: it ends the match. */
export const recordIncidentRequestSchema = matchIncidentSchema.refine((incident) => incident.kind !== 'DISQUALIFICATION', {
  message: 'Kartu hitam dicatat lewat diskualifikasi',
  path: ['kind'],
}).refine((incident) => incident.kind === 'SUSPENSION' || incident.kind === 'RESUME' || (incident.side !== null && incident.playerName !== null), {
  message: 'Pilih pemainnya',
  path: ['side'],
});
export type RecordIncidentRequest = z.infer<typeof recordIncidentRequestSchema>;

/** Path of one incident: `DELETE /scorer/matches/:id/incidents/:incidentId`. */
export const matchIncidentParamsSchema = z.object({ id: entityIdSchema, incidentId: z.uuid() });

/** The scorer's view adds nothing secret — it is the same detail projection. */
export const scorerMatchContextSchema = z.object({
  tournament: z.object({
    id: entityIdSchema,
    name: nonEmptyTextSchema,
    slug: nonEmptyTextSchema,
  }),
  category: z.object({
    id: entityIdSchema,
    name: nonEmptyTextSchema,
    code: nonEmptyTextSchema,
  }),
  court: z.object({
    id: entityIdSchema,
    name: nonEmptyTextSchema,
    /** Only on the court phone's own read of a match. */
    refereeCall: refereeCallSchema.nullable().optional(),
  }).nullable(),
  homeTeam: z.object({ id: entityIdSchema, displayName: nonEmptyTextSchema }).nullable(),
  awayTeam: z.object({ id: entityIdSchema, displayName: nonEmptyTextSchema }).nullable(),
  /** For a TEAM NORMAL rubber: how its tie stands. Null on any other match. */
  tie: z
    .object({
      id: entityIdSchema,
      roundLabel: nonEmptyTextSchema,
      status: matchStatusSchema,
      homeRubbersWon: countSchema,
      awayRubbersWon: countSchema,
    })
    .nullable(),
  /** For a rubber with both lineups set: the players' names, home then away. Null otherwise. */
  lineup: z.object({ home: z.array(nonEmptyTextSchema), away: z.array(nonEmptyTextSchema) }).nullable(),
  /** On-court names in stable service order, including ordinary singles and doubles. */
  players: z.object({ home: z.array(nonEmptyTextSchema), away: z.array(nonEmptyTextSchema) }).optional(),
  /** The clubs of each side's players (as at the event), one entry per club, for the scoreboard. */
  clubs: z.object({ home: z.array(nonEmptyTextSchema), away: z.array(nonEmptyTextSchema) }).optional(),
});
export type ScorerMatchContext = z.infer<typeof scorerMatchContextSchema>;

/** Read model used by the scorer's assigned-match list. */
export const scorerMatchSummarySchema = matchSummarySchema.extend({
  context: scorerMatchContextSchema,
  /** The court phone scoring this match, if one has claimed it. */
  scorerDeviceId: z.string().nullable().optional(),
});
export type ScorerMatchSummary = z.infer<typeof scorerMatchSummarySchema>;

/**
 * `GET /admin/tournaments/:id/call-desk`: the match desk's view — what each court is
 * playing and has been called to next, and the matches still waiting for a court, in
 * order of play.
 */
export const callDeskSchema = z.object({
  courts: z.array(z.object({
    id: entityIdSchema,
    name: nonEmptyTextSchema,
    status: z.enum(['AVAILABLE', 'IN_USE', 'UNAVAILABLE']),
    /** The court's referee is calling the tournament referee: the desk flashes this court. */
    refereeCall: refereeCallSchema.nullable().default(null),
    playing: scorerMatchSummarySchema.nullable(),
    /** Called and not started yet: next on this court. */
    waiting: scorerMatchSummarySchema.nullable(),
    /**
     * Lined up for this court after that, not called yet (a draft): the court's phone lists
     * them under "Setelah ini", and the desk calls the first one once the court is free.
     */
    queued: z.array(scorerMatchSummarySchema.extend({ busy: z.string().nullable() })).default([]),
  })),
  queue: z.array(scorerMatchSummarySchema.extend({
    /** Why it cannot be called now (a player on court, teams unknown); null if it can. */
    busy: z.string().nullable(),
  })),
});
export type CallDesk = z.infer<typeof callDeskSchema>;

/** `POST /admin/matches/:id/call`: calls the match to a court (moving it if called elsewhere). */
export const callMatchRequestSchema = z.object({ courtId: entityIdSchema });
export type CallMatchRequest = z.infer<typeof callMatchRequestSchema>;

/** `GET /scorer/courts`: tournaments a scorer can work, with their courts. */
export const scorerTournamentCourtsSchema = z.object({
  id: entityIdSchema,
  name: nonEmptyTextSchema,
  slug: nonEmptyTextSchema,
  timezone: nonEmptyTextSchema,
  courts: z.array(z.object({ id: entityIdSchema, name: nonEmptyTextSchema, status: z.enum(['AVAILABLE', 'IN_USE', 'UNAVAILABLE']) })),
});
export type ScorerTournamentCourts = z.infer<typeof scorerTournamentCourtsSchema>;

/** Scorer detail plus the small, read-only display projection needed courtside. */
export const scorerMatchSchema = matchDetailSchema.extend({
  context: scorerMatchContextSchema,
  scorerDeviceId: z.string().nullable().optional(),
  /** Oldest first. */
  incidents: z.array(matchIncidentSchema).optional(),
});
export type ScorerMatch = z.infer<typeof scorerMatchSchema>;

export const adminMatchDetailSchema = matchDetailSchema.extend({
  assignedScorerId: entityIdSchema.nullable(),
  /** Oldest first. */
  incidents: z.array(matchIncidentSchema).optional(),
});
export type AdminMatchDetail = z.infer<typeof adminMatchDetailSchema>;

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

/**
 * Optimistic concurrency (api-design.md §8).
 *
 * Optional so that a first-time client can act without one; supplying it is how a
 * scorer device detects that another device has moved the match on.
 */
export const revisionGuardSchema = z.object({
  expectedRevision: revisionSchema.optional(),
});

// ---------------------------------------------------------------------------
// Scorer commands (api-design.md §6)
// ---------------------------------------------------------------------------

/** `POST /scorer/matches/:id/start` */
export const startMatchRequestSchema = revisionGuardSchema;
export type StartMatchRequest = z.infer<typeof startMatchRequestSchema>;

/**
 * `POST /scorer/matches/:id/sets` — start the next set. A court phone replaying its
 * queue names the set it means to start, so a repeat of a start that already landed
 * is recognised and answered rather than refused.
 */
export const startSetRequestSchema = revisionGuardSchema.extend({
  setNumber: positiveIntSchema.optional(),
});

/**
 * `PUT /scorer/matches/:id/sets/:setNumber/score` — the court phone's live score for
 * the set being played. Safe to send again: the same score twice is one change. It
 * applies only while the server still holds `previous*` — the score this phone last
 * synced — so an organiser's correction made meanwhile is never overwritten.
 */
export const syncSetScoreRequestSchema = z.object({
  homeScore: countSchema,
  awayScore: countSchema,
  previousHomeScore: countSchema,
  previousAwayScore: countSchema,
  serviceState: serviceStateSchema.nullable().optional(),
});
export type SyncSetScoreRequest = z.infer<typeof syncSetScoreRequestSchema>;
/** Select the opening server/receiver, or correct the live server and court positions. */
export const setServiceRequestSchema = z.object({
  serviceState: serviceStateSchema,
  previousHomeScore: countSchema,
  previousAwayScore: countSchema,
});
export type SetServiceRequest = z.infer<typeof setServiceRequestSchema>;
export type StartSetRequest = z.infer<typeof startSetRequestSchema>;

/** `PATCH /scorer/matches/:id/sets/:setNumber` — correct a live score to a value. */
export const updateSetScoreRequestSchema = revisionGuardSchema.extend({
  homeScore: countSchema,
  awayScore: countSchema,
});
export type UpdateSetScoreRequest = z.infer<typeof updateSetScoreRequestSchema>;

/** `POST /scorer/matches/:id/sets/:setNumber/point` — the primary scoring interaction. */
export const recordPointRequestSchema = revisionGuardSchema.extend({
  team: sideSchema,
});
export type RecordPointRequest = z.infer<typeof recordPointRequestSchema>;

/**
 * `POST /scorer/matches/:id/sets/:setNumber/undo`
 *
 * Known V1 limitation: without point-by-point history the engine decrements the
 * leading side, so undo is approximate. `PATCH .../sets/:n` is the exact recourse
 * (tournament-lifecycle.md §8.4).
 */
export const undoLastPointRequestSchema = revisionGuardSchema;
export type UndoLastPointRequest = z.infer<typeof undoLastPointRequestSchema>;

/** `POST /scorer/matches/:id/sets/:setNumber/complete` */
export const completeSetRequestSchema = revisionGuardSchema;
export type CompleteSetRequest = z.infer<typeof completeSetRequestSchema>;

/** `POST /scorer/matches/:id/complete` */
export const completeMatchRequestSchema = revisionGuardSchema;
export type CompleteMatchRequest = z.infer<typeof completeMatchRequestSchema>;

/** `POST /scorer/matches/:id/walkover` */
export const reportWalkoverRequestSchema = revisionGuardSchema.extend({
  walkoverAgainstTeamId: entityIdSchema,
  reason: reasonSchema.optional(),
});
export type ReportWalkoverRequest = z.infer<typeof reportWalkoverRequestSchema>;

/** `POST /scorer/matches/:id/retire` */
export const reportRetirementRequestSchema = revisionGuardSchema.extend({
  retiredTeamId: entityIdSchema,
  reason: reasonSchema.optional(),
});
export type ReportRetirementRequest = z.infer<typeof reportRetirementRequestSchema>;

/** `POST /scorer/matches/:id/disqualify`: a black card, which ends the match. */
export const disqualifyRequestSchema = revisionGuardSchema.extend({
  incident: z.object({ ...incidentFields, side: sideSchema, playerName: z.string().trim().min(1).max(200) }),
});
export type DisqualifyRequest = z.infer<typeof disqualifyRequestSchema>;

/** Path parameters for the set-scoped scorer endpoints. */
export const matchSetParamsSchema = z.object({
  id: entityIdSchema,
  setNumber: z.coerce.number().int().min(1),
});
export type MatchSetParams = z.infer<typeof matchSetParamsSchema>;

// ---------------------------------------------------------------------------
// Admin commands (api-design.md §5.8)
// ---------------------------------------------------------------------------

/** `PATCH /admin/matches/:id/schedule` */
export const scheduleMatchRequestSchema = z
  .object({
    courtId: entityIdSchema.nullable().optional(),
    scheduledAt: isoDateTimeSchema.nullable().optional(),
    // A day with no time yet, and the match's turn on it ("Giliran #2"). Only shown while
    // scheduledAt is empty; a time always wins.
    scheduledDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal tidak valid').nullable().optional(),
    turn: z.number({ message: 'Giliran harus berupa angka' }).int('Giliran harus bilangan bulat').positive('Giliran minimal 1').max(999, 'Giliran maksimal 999').nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Isi minimal satu data',
  });
export type ScheduleMatchRequest = z.infer<typeof scheduleMatchRequestSchema>;

/**
 * Two scheduled matches clash (on one court, or for one team) when their start times
 * are less than one estimated match duration apart. Shared so the admin UI flags
 * exactly what the API refuses.
 */
export function schedulesClash(startA: string, startB: string, durationMinutes: number): boolean {
  return Math.abs(Date.parse(startA) - Date.parse(startB)) < durationMinutes * 60_000;
}

/** `POST /admin/matches/:id/assign-scorer` */
export const assignScorerRequestSchema = z.object({
  userId: entityIdSchema.nullable(),
});
export type AssignScorerRequest = z.infer<typeof assignScorerRequestSchema>;

/** `POST /admin/matches/:id/cancel` */
export const cancelMatchRequestSchema = z.object({ reason: reasonSchema });
export type CancelMatchRequest = z.infer<typeof cancelMatchRequestSchema>;

/** `POST /admin/matches/:id/reopen` */
export const reopenMatchRequestSchema = z.object({ reason: reasonSchema });
export type ReopenMatchRequest = z.infer<typeof reopenMatchRequestSchema>;

/**
 * `POST /admin/matches/:id/reset-result` — returns one imported match to not played:
 * its games, result, live state and court call are erased; the fixture itself (teams,
 * time, order, external reference) stays. Destructive and audited.
 */
export const resetMatchResultRequestSchema = z.object({ reason: reasonSchema });
export type ResetMatchResultRequest = z.infer<typeof resetMatchResultRequestSchema>;

/** `POST /admin/categories/:id/reset-results` — the same for every played match of an imported category. */
export const resetCategoryResultsRequestSchema = z.object({ reason: reasonSchema });
export type ResetCategoryResultsRequest = z.infer<typeof resetCategoryResultsRequestSchema>;

export const resetResultsResponseSchema = z.object({ reset: z.number().int().nonnegative() });
export type ResetResultsResponse = z.infer<typeof resetResultsResponseSchema>;

/**
 * `POST /admin/matches/:id/remove` — deletes one imported match that has not started
 * (a wrong or superseded row of an earlier file). Audited.
 */
export const removeMatchRequestSchema = z.object({ reason: reasonSchema });
export type RemoveMatchRequest = z.infer<typeof removeMatchRequestSchema>;

/** `POST /admin/categories/:id/remove-unplayed` — the same for every unstarted imported match of a category. */
export const removeUnplayedMatchesRequestSchema = z.object({ reason: reasonSchema });
export type RemoveUnplayedMatchesRequest = z.infer<typeof removeUnplayedMatchesRequestSchema>;

export const removeMatchesResponseSchema = z.object({ removed: z.number().int().nonnegative() });
export type RemoveMatchesResponse = z.infer<typeof removeMatchesResponseSchema>;

/**
 * `POST /admin/matches/:id/correct` — Tier 2 correction.
 *
 * The reason is mandatory. Set numbers must be contiguous from 1, which is a shape
 * rule the contract can enforce; whether the scores themselves are legal is
 * revalidated by the engine against the match's frozen rules.
 *
 * `winnerTeamId` is accepted for the client's intent but the engine computes the
 * winner and rejects a disagreement — it is never treated as an override.
 */
export const correctMatchRequestSchema = z
  .object({
    sets: z
      .array(
        z.object({
          setNumber: positiveIntSchema,
          homeScore: countSchema,
          awayScore: countSchema,
        }),
      )
      .refine(
        (sets) => {
          const numbers = sets.map((set) => set.setNumber).sort((a, b) => a - b);
          return numbers.every((number, index) => number === index + 1);
        },
        { message: 'Nomor gim harus berurutan mulai dari 1' },
      ),
    resultType: matchResultTypeSchema,
    winnerTeamId: entityIdSchema.nullable().optional(),
    walkoverAgainstTeamId: entityIdSchema.optional(),
    retiredTeamId: entityIdSchema.optional(),
    reason: reasonSchema,
  })
  .refine(
    (body) => body.resultType !== 'WALKOVER' || body.walkoverAgainstTeamId !== undefined,
    {
      message: 'Koreksi walkover harus menyebut tim yang tidak hadir',
      path: ['walkoverAgainstTeamId'],
    },
  )
  .refine(
    (body) =>
      (body.resultType !== 'RETIREMENT' && body.resultType !== 'DISQUALIFICATION') ||
      body.retiredTeamId !== undefined,
    {
      message: 'Koreksi mundur atau diskualifikasi harus menyebut timnya',
      path: ['retiredTeamId'],
    },
  );
export type CorrectMatchRequest = z.infer<typeof correctMatchRequestSchema>;

/** `POST /admin/categories/:id/schedule/auto` */
export const autoScheduleRequestSchema = z.object({
  startAt: isoDateTimeSchema,
  matchDurationMinutes: positiveIntSchema.max(600),
  bufferMinutes: countSchema.max(600).default(0),
  courtIds: z.array(entityIdSchema).min(1),
});
export type AutoScheduleRequest = z.infer<typeof autoScheduleRequestSchema>;

/**
 * `POST /admin/tournaments/:id/schedule/auto[/preview]` — lays out the open matches of
 * several categories over the chosen courts in one go. Preview persists nothing.
 */
export const autoScheduleTournamentRequestSchema = z.object({
  /** In priority order: earlier categories take the earlier slots. */
  categoryIds: z.array(entityIdSchema).min(1).refine((ids) => new Set(ids).size === ids.length, 'Kategori tidak boleh dobel'),
  courtIds: z.array(entityIdSchema).min(1).refine((ids) => new Set(ids).size === ids.length, 'Lapangan tidak boleh dobel'),
  /**
   * Playing sessions, in time order and not overlapping: each day can start and end
   * at its own time, and two sessions on one day leave a break between them.
   */
  sessions: z
    .array(z.object({
      startAt: isoDateTimeSchema,
      endAt: isoDateTimeSchema,
      /** The categories playing in this session (e.g. E on day 1, D on day 2); omitted means all. */
      categoryIds: z.array(entityIdSchema).min(1, 'Pilih minimal satu kategori untuk sesi ini').optional(),
    }))
    .min(1, 'Isi minimal satu sesi main')
    .max(60)
    .superRefine((sessions, ctx) => {
      sessions.forEach((session, index) => {
        if (Date.parse(session.endAt) <= Date.parse(session.startAt)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'endAt'], message: 'Jam selesai harus setelah jam mulai' });
        }
        const previous = sessions[index - 1];
        if (previous && Date.parse(session.startAt) < Date.parse(previous.endAt)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'startAt'], message: 'Sesi harus berurutan dan tidak boleh tumpang tindih' });
        }
      });
    }),
  /** Becomes the tournament's estimated match length, which clash checks rely on. */
  matchDurationMinutes: z.number().int().min(5).max(240),
  bufferMinutes: z.number().int().min(0).max(120).default(0),
  /** Free slots a player gets between two matches; 0 allows back-to-back. */
  restSlots: z.number().int().min(0).max(3).default(1),
  /** SEQUENTIAL finishes a category before the next; INTERLEAVED alternates them. */
  mode: z.enum(['SEQUENTIAL', 'INTERLEAVED']).default('SEQUENTIAL'),
  /** ALL_OPEN re-lays every match not started yet; UNSCHEDULED fills only the gaps. */
  scope: z.enum(['ALL_OPEN', 'UNSCHEDULED']).default('ALL_OPEN'),
});
export type AutoScheduleTournamentRequest = z.input<typeof autoScheduleTournamentRequestSchema>;
/** The request after validation, every default filled in. */
export type AutoScheduleTournamentOptions = z.infer<typeof autoScheduleTournamentRequestSchema>;

export const autoSchedulePlanSchema = z.object({
  assignments: z.array(
    z.object({
      matchId: entityIdSchema,
      categoryId: entityIdSchema,
      matchNumber: positiveIntSchema,
      courtId: entityIdSchema,
      scheduledAt: isoDateTimeSchema,
    }),
  ),
  categories: z.array(
    z.object({
      categoryId: entityIdSchema,
      matchCount: countSchema,
      firstAt: isoDateTimeSchema.nullable(),
      lastAt: isoDateTimeSchema.nullable(),
    }),
  ),
  /** When the last scheduled match is expected to end. */
  endsAt: isoDateTimeSchema.nullable(),
  saved: z.boolean(),
});
export type AutoSchedulePlan = z.infer<typeof autoSchedulePlanSchema>;

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** `GET /admin/matches` */
export const listMatchesQuerySchema = z.object({
  tournamentId: entityIdSchema.optional(),
  categoryId: entityIdSchema.optional(),
  stageId: entityIdSchema.optional(),
  groupId: entityIdSchema.optional(),
  courtId: entityIdSchema.optional(),
  status: matchStatusSchema.optional(),
  round: z.coerce.number().int().min(1).optional(),
  date: isoDateSchema.optional(),
  /** Lists that tie's rubbers. Omitted, only fixtures (singles matches and ties) are listed. */
  parentMatchId: entityIdSchema.optional(),
});
export type ListMatchesQuery = z.infer<typeof listMatchesQuerySchema>;

/** `PUT /admin/matches/:id/lineup` — a TEAM NORMAL rubber's players, before it starts. */
export const setRubberLineupRequestSchema = z.object({
  homePlayerIds: z.array(entityIdSchema).min(1).max(2),
  awayPlayerIds: z.array(entityIdSchema).min(1).max(2),
});
export type SetRubberLineupRequest = z.infer<typeof setRubberLineupRequestSchema>;

/** `GET /public/tournaments/:slug/schedule` */
export const scheduleQuerySchema = z.object({
  date: isoDateSchema.optional(),
  courtId: entityIdSchema.optional(),
  categoryId: entityIdSchema.optional(),
  status: matchStatusSchema.optional(),
});
export type ScheduleQuery = z.infer<typeof scheduleQuerySchema>;

/** `GET /scorer/matches/assigned?status=` */
export const assignedMatchesQuerySchema = z.object({
  status: matchStatusSchema.optional(),
});
export type AssignedMatchesQuery = z.infer<typeof assignedMatchesQuerySchema>;
