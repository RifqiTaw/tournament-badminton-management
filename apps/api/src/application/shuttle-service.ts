import {
  effectiveShuttleRules,
  shuttleCharges,
  shuttleOverrideSchema,
  shuttleRulesSchema,
  shuttlesCounted,
  type RecordShuttlePaymentRequest,
  type ShuttleMatchRow,
  type ShuttleOverride,
  type ShuttleReport,
  type ShuttleRules,
  type ShuttleTeamRow,
} from '@tournament/contracts';
import { courts, matches, shuttlePayments, teams, tournamentCategories, tournaments } from '@tournament/database';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';

import type { ApplicationContext, Principal } from './context.js';
import { toIsoString, toIsoStringOrNull } from './context.js';
import { fail } from './errors.js';
import { writeAudit } from './persistence.js';
import { getMembershipRole, resolveCommunityId } from './tenant-access.js';

const readRules = (value: unknown): ShuttleRules | null => {
  const parsed = shuttleRulesSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
const readOverride = (value: unknown): ShuttleOverride | null => {
  const parsed = shuttleOverrideSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/**
 * Shuttles used per match: counted by the referee's phone, validated (and corrected if
 * need be) by the match desk, and billed to the teams beyond the free ones.
 */
export function createShuttleService(context: ApplicationContext) {
  async function loadMatch(id: string) {
    const row = (await context.db.select().from(matches).where(eq(matches.id, id)).limit(1))[0];
    if (row === undefined) fail('NOT_FOUND', 'Pertandingan tidak ditemukan', { id });
    if (row.kind === 'TIE') fail('INVALID_MATCH_TRANSITION', 'Kok dihitung per partai, bukan per pertemuan beregu.');
    return row;
  }

  async function rulesFor(row: typeof matches.$inferSelect): Promise<ShuttleRules | null> {
    const [tournament, category] = await Promise.all([
      context.db.select({ rules: tournaments.shuttleRules }).from(tournaments).where(eq(tournaments.id, row.tournamentId)).limit(1),
      context.db.select({ override: tournamentCategories.shuttleOverride }).from(tournamentCategories).where(eq(tournamentCategories.id, row.categoryId)).limit(1),
    ]);
    const rules = readRules(tournament[0]?.rules);
    return rules === null ? null : effectiveShuttleRules(rules, readOverride(category[0]?.override));
  }

  async function assertScorerAccess(principal: Principal, tournamentId: string) {
    const communityId = await resolveCommunityId(context.db, 'tournament', tournamentId);
    const role = communityId === undefined ? undefined : await getMembershipRole(context.db, principal.id, communityId);
    if (role === undefined) fail('FORBIDDEN', 'Akun ini bukan anggota komunitas penyelenggara turnamen ini');
  }

  const played = (row: typeof matches.$inferSelect) => row.status === 'IN_PROGRESS' || (row.status === 'COMPLETED' && row.resultType !== 'WALKOVER');

  async function scorerView(row: typeof matches.$inferSelect) {
    const rules = await rulesFor(row);
    return {
      enabled: rules !== null,
      used: shuttlesCounted(row.shuttlesUsed, played(row)),
      freePerMatch: rules?.freePerMatch ?? 0,
      verified: row.shuttlesVerifiedAt !== null,
    };
  }

  return {
    async getForScorer(id: string, principal: Principal) {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row.tournamentId);
      return scorerView(row);
    },

    /** The referee's count, sent as a total so a resend is harmless. */
    async setFromScorer(id: string, count: number, principal: Principal, device: string | undefined) {
      const row = await loadMatch(id);
      await assertScorerAccess(principal, row.tournamentId);
      if (row.status !== 'IN_PROGRESS' && row.status !== 'COMPLETED') fail('INVALID_MATCH_TRANSITION', 'Kok dicatat setelah pertandingan dimulai.');
      if (device !== undefined && row.status === 'IN_PROGRESS' && row.scorerDeviceId !== null && row.scorerDeviceId !== device) {
        fail('MATCH_LOCKED_BY_DEVICE', 'Pertandingan ini sedang dicatat dari HP lain. Pilih "Ambil alih" jika HP tersebut sudah tidak dipakai.');
      }
      if (row.shuttlesVerifiedAt !== null) fail('INVALID_MATCH_TRANSITION', 'Jumlah kok pertandingan ini sudah divalidasi meja pertandingan. Minta meja untuk mengubahnya.');
      const used = Math.max(count, 1);
      await context.db.update(matches).set({ shuttlesUsed: used }).where(eq(matches.id, id));
      return scorerView({ ...row, shuttlesUsed: used });
    },

    /** The match desk confirms (or corrects) a finished match's count. */
    async verify(id: string, count: number, actor: Principal, requestId?: string) {
      const row = await loadMatch(id);
      if (row.status !== 'COMPLETED') fail('INVALID_MATCH_TRANSITION', 'Kok divalidasi setelah pertandingan selesai.');
      const now = context.now().toISOString();
      await context.db.transaction(async (transaction) => {
        await transaction.update(matches).set({ shuttlesUsed: count, shuttlesVerifiedAt: now, shuttlesVerifiedBy: actor.id }).where(eq(matches.id, id));
        await writeAudit(context, transaction, actor, {
          action: 'SHUTTLES_VERIFY', entityType: 'MATCH', entityId: id, tournamentId: row.tournamentId, categoryId: row.categoryId,
          beforeState: { shuttlesUsed: row.shuttlesUsed, verifiedAt: row.shuttlesVerifiedAt }, afterState: { shuttlesUsed: count, verifiedAt: now }, requestId,
        });
      });
      return { matchId: id, used: count, verified: true };
    },

    async updateRules(tournamentId: string, rules: ShuttleRules | null, actor: Principal, requestId?: string) {
      const before = (await context.db.select({ rules: tournaments.shuttleRules }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
      if (before === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
      await context.db.transaction(async (transaction) => {
        await transaction.update(tournaments).set({ shuttleRules: rules, updatedAt: context.now().toISOString() }).where(eq(tournaments.id, tournamentId));
        await writeAudit(context, transaction, actor, { action: 'SHUTTLE_RULES', entityType: 'TOURNAMENT', entityId: tournamentId, tournamentId, beforeState: before.rules, afterState: rules, requestId });
      });
      return { rules };
    },

    async updateCategoryOverride(categoryId: string, override: ShuttleOverride | null, actor: Principal, requestId?: string) {
      const before = (await context.db.select({ tournamentId: tournamentCategories.tournamentId, override: tournamentCategories.shuttleOverride }).from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)).limit(1))[0];
      if (before === undefined) fail('NOT_FOUND', 'Kategori tidak ditemukan');
      await context.db.transaction(async (transaction) => {
        await transaction.update(tournamentCategories).set({ shuttleOverride: override, updatedAt: context.now().toISOString() }).where(eq(tournamentCategories.id, categoryId));
        await writeAudit(context, transaction, actor, { action: 'SHUTTLE_RULES', entityType: 'CATEGORY', entityId: categoryId, tournamentId: before.tournamentId, categoryId, beforeState: before.override, afterState: override, requestId });
      });
      return { override };
    },

    async recordPayment(tournamentId: string, input: RecordShuttlePaymentRequest, actor: Principal, requestId?: string) {
      const team = (await context.db.select({ id: teams.id, categoryId: teams.categoryId }).from(teams)
        .innerJoin(tournamentCategories, eq(tournamentCategories.id, teams.categoryId))
        .where(and(eq(teams.id, input.teamId), eq(tournamentCategories.tournamentId, tournamentId))).limit(1))[0];
      if (team === undefined) fail('NOT_FOUND', 'Tim tidak ditemukan di turnamen ini');
      const id = context.id();
      const row = await context.db.transaction(async (transaction) => {
        const [inserted] = await transaction.insert(shuttlePayments).values({ id, tournamentId, teamId: input.teamId, amount: input.amount, note: input.note || null, recordedBy: actor.id }).returning();
        await writeAudit(context, transaction, actor, { action: 'SHUTTLE_PAYMENT', entityType: 'TEAM', entityId: input.teamId, tournamentId, categoryId: team.categoryId, afterState: { paymentId: id, amount: input.amount, note: input.note ?? null }, requestId });
        return inserted!;
      });
      return { id: row.id, teamId: row.teamId, amount: row.amount, note: row.note, createdAt: toIsoString(row.createdAt) };
    },

    async deletePayment(tournamentId: string, paymentId: string, actor: Principal, requestId?: string) {
      const row = (await context.db.select().from(shuttlePayments).where(and(eq(shuttlePayments.id, paymentId), eq(shuttlePayments.tournamentId, tournamentId))).limit(1))[0];
      if (row === undefined) fail('NOT_FOUND', 'Pembayaran tidak ditemukan');
      await context.db.transaction(async (transaction) => {
        await transaction.delete(shuttlePayments).where(eq(shuttlePayments.id, paymentId));
        await writeAudit(context, transaction, actor, { action: 'SHUTTLE_PAYMENT_DELETE', entityType: 'TEAM', entityId: row.teamId, tournamentId, beforeState: { paymentId, amount: row.amount, note: row.note }, requestId });
      });
      return { deleted: true };
    },

    /**
     * Empties the tournament's shuttle recap after a test run: every match's count and
     * validation back to nothing, every payment deleted. Scores, results and the rules stay.
     */
    async resetTournament(tournamentId: string, reason: string, actor: Principal, requestId?: string) {
      const tournament = (await context.db.select({ id: tournaments.id }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
      if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
      return context.db.transaction(async (transaction) => {
        const counted = await transaction.update(matches)
          .set({ shuttlesUsed: 0, shuttlesVerifiedAt: null, shuttlesVerifiedBy: null })
          .where(eq(matches.tournamentId, tournamentId))
          .returning({ id: matches.id });
        const payments = await transaction.delete(shuttlePayments).where(eq(shuttlePayments.tournamentId, tournamentId)).returning({ id: shuttlePayments.id, teamId: shuttlePayments.teamId, amount: shuttlePayments.amount, note: shuttlePayments.note });
        await writeAudit(context, transaction, actor, {
          action: 'SHUTTLE_RESET',
          entityType: 'TOURNAMENT',
          entityId: tournamentId,
          tournamentId,
          beforeState: { payments },
          afterState: { matches: counted.length, paymentsDeleted: payments.length },
          reason,
          requestId,
        });
        return { matches: counted.length, paymentsDeleted: payments.length };
      });
    },

    /** Every counted match and what each team owes and has paid. */
    async report(tournamentId: string): Promise<ShuttleReport> {
      const tournament = (await context.db.select({ rules: tournaments.shuttleRules }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
      if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
      const rules = readRules(tournament.rules);
      const categoryRows = await context.db.select({ id: tournamentCategories.id, name: tournamentCategories.name, code: tournamentCategories.code, override: tournamentCategories.shuttleOverride })
        .from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId)).orderBy(asc(tournamentCategories.displayOrder), asc(tournamentCategories.name));
      const categories = categoryRows.map((category) => ({ id: category.id, name: category.name, code: category.code, override: readOverride(category.override) }));
      const paymentRows = await context.db.select().from(shuttlePayments).where(eq(shuttlePayments.tournamentId, tournamentId)).orderBy(asc(shuttlePayments.createdAt));
      const payments = paymentRows.map((payment) => ({ id: payment.id, teamId: payment.teamId, amount: payment.amount, note: payment.note, createdAt: toIsoString(payment.createdAt) }));
      if (rules === null) return { rules, categories, matches: [], teams: [], payments };

      const categoryIds = categories.map((category) => category.id);
      const [matchRows, teamRows] = categoryIds.length === 0 ? [[], []] : await Promise.all([
        context.db.select({ match: matches, courtName: courts.name }).from(matches).leftJoin(courts, eq(courts.id, matches.courtId))
          .where(and(eq(matches.tournamentId, tournamentId), ne(matches.kind, 'TIE'), inArray(matches.status, ['IN_PROGRESS', 'COMPLETED'])))
          .orderBy(asc(matches.completedAt), asc(matches.matchNumber), asc(matches.rubberNumber)),
        context.db.select({ id: teams.id, name: teams.displayName, categoryId: teams.categoryId }).from(teams).where(inArray(teams.categoryId, categoryIds)),
      ]);
      const teamName = new Map(teamRows.map((team) => [team.id, team.name]));
      const overrides = new Map(categories.map((category) => [category.id, category.override]));

      const rows: ShuttleMatchRow[] = matchRows.map(({ match, courtName }) => {
        const effective = effectiveShuttleRules(rules, overrides.get(match.categoryId) ?? null);
        const walkover = match.status === 'COMPLETED' && match.resultType === 'WALKOVER';
        const used = shuttlesCounted(match.shuttlesUsed, !walkover);
        const winner = match.winnerTeamId === null ? null : match.winnerTeamId === match.homeTeamId ? 'HOME' as const : match.winnerTeamId === match.awayTeamId ? 'AWAY' as const : null;
        const charges = walkover ? { excess: 0, home: 0, away: 0 } : shuttleCharges(used, effective, match.status === 'COMPLETED' ? winner : null);
        const side = (teamId: string | null) => (teamId === null ? null : { teamId, name: teamName.get(teamId) ?? 'Tim' });
        return {
          matchId: match.id,
          matchNumber: match.matchNumber,
          categoryId: match.categoryId,
          roundLabel: match.roundLabel,
          rubberNumber: match.rubberNumber,
          courtName,
          home: side(match.homeTeamId),
          away: side(match.awayTeamId),
          status: match.status as 'IN_PROGRESS' | 'COMPLETED',
          walkover,
          winner,
          used,
          freePerMatch: effective.freePerMatch,
          pricePerShuttle: effective.pricePerShuttle,
          excess: charges.excess,
          homeCharge: charges.home,
          awayCharge: charges.away,
          verified: match.shuttlesVerifiedAt !== null,
          completedAt: toIsoStringOrNull(match.completedAt),
        };
      });

      const totals = new Map<string, ShuttleTeamRow>();
      const entry = (teamId: string): ShuttleTeamRow => {
        let row = totals.get(teamId);
        if (row === undefined) {
          const team = teamRows.find((candidate) => candidate.id === teamId);
          row = { teamId, name: team?.name ?? 'Tim', categoryId: team?.categoryId ?? '', matches: 0, shuttles: 0, excessShare: 0, charge: 0, paid: 0, balance: 0, unverified: 0 };
          totals.set(teamId, row);
        }
        return row;
      };
      for (const row of rows) {
        // Only finished matches are billed; a walkover used no shuttles.
        if (row.status !== 'COMPLETED' || row.walkover) continue;
        for (const [side, charge] of [[row.home, row.homeCharge], [row.away, row.awayCharge]] as const) {
          if (side === null) continue;
          const team = entry(side.teamId);
          team.matches += 1;
          team.shuttles += row.used;
          team.charge += charge;
          team.excessShare += row.pricePerShuttle > 0 ? charge / row.pricePerShuttle : rules.billing === 'LOSER' && row.winner !== null ? (row.winner === (side === row.home ? 'HOME' : 'AWAY') ? 0 : row.excess) : row.excess / 2;
          if (!row.verified) team.unverified += 1;
        }
      }
      for (const payment of payments) entry(payment.teamId).paid += payment.amount;
      const teamsOut = [...totals.values()]
        .map((team) => ({ ...team, excessShare: Math.round(team.excessShare * 2) / 2, balance: team.charge - team.paid }))
        .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'id'));
      return { rules, categories, matches: rows, teams: teamsOut, payments };
    },
  };
}

export type ShuttleService = ReturnType<typeof createShuttleService>;
