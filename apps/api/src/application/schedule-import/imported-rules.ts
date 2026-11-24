import { IMPORTED_KNOCKOUT_ROUND_BASE } from '@tournament/contracts';
import { matches, type Transaction } from '@tournament/database';
import { resolveRoundScoring, type TournamentConfiguration } from '@tournament/domain';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';

/**
 * The scoring rules of an imported match: the category's rules, with its rules for that
 * round when the match is a knockout round (numbered above 100). Group rounds always use
 * the category's rules.
 */
export function importedScoring(configuration: TournamentConfiguration, roundNumber: number) {
  return roundNumber > IMPORTED_KNOCKOUT_ROUND_BASE
    ? resolveRoundScoring(configuration.scoring, configuration.knockout.roundOverrides, roundNumber)
    : configuration.scoring;
}

/**
 * Brings every imported match not started yet onto the category's current rules, so
 * changing "Format & aturan" is safe at any time: played and running matches keep the
 * rules they were played under. Returns the matches that changed.
 */
export async function refreshImportedRules(transaction: Transaction, categoryId: string, configuration: TournamentConfiguration, now: string) {
  const open = await transaction
    .select({ id: matches.id, roundNumber: matches.roundNumber, rules: matches.scoringRulesSnapshot })
    .from(matches)
    .where(and(eq(matches.categoryId, categoryId), isNotNull(matches.externalRef), inArray(matches.status, ['SCHEDULED', 'READY'])));
  const changed: string[] = [];
  for (const match of open) {
    const rules = importedScoring(configuration, match.roundNumber);
    if (JSON.stringify(rules) === JSON.stringify(match.rules)) continue;
    await transaction.update(matches).set({ scoringRulesSnapshot: rules, revision: sql`${matches.revision} + 1`, updatedAt: now }).where(eq(matches.id, match.id));
    changed.push(match.id);
  }
  return changed;
}
