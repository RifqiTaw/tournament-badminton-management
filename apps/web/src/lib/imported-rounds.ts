import { IMPORTED_KNOCKOUT_ROUND_BASE, IMPORTED_KNOCKOUT_ROUNDS, type RoundScoringOverride } from '@tournament/contracts';

/** The final's round number on an imported schedule (the last of the imported rounds). */
const IMPORTED_FINAL = Math.max(...IMPORTED_KNOCKOUT_ROUNDS.map((round) => round.roundNumber));

/**
 * Per-round rules saved under this app's own bracket numbers (1, 2, 3, …), typically set
 * before the category's schedule was imported. An imported schedule numbers its knockout
 * rounds above IMPORTED_KNOCKOUT_ROUND_BASE (32 besar 103 … final 107), so these never
 * apply: those rounds fall back to the category's own scoring.
 */
export function legacyRoundOverrides(overrides: readonly RoundScoringOverride[]): RoundScoringOverride[] {
  return overrides.filter((row) => row.roundNumber <= IMPORTED_KNOCKOUT_ROUND_BASE);
}

/**
 * Moves rules saved under bracket numbers onto the imported rounds, counted back from
 * the final: the highest bracket number becomes the final, the one before it the
 * semifinal, and so on (1–5 → 32 besar … final; 1–4 → 16 besar … final). A rule already
 * set for an imported round wins over a moved one for the same round.
 */
export function toImportedRounds(overrides: readonly RoundScoringOverride[]): RoundScoringOverride[] {
  const legacy = legacyRoundOverrides(overrides);
  if (legacy.length === 0) return [...overrides];
  const kept = overrides.filter((row) => row.roundNumber > IMPORTED_KNOCKOUT_ROUND_BASE);
  const used = new Set(kept.map((row) => row.roundNumber));
  const last = Math.max(...legacy.map((row) => row.roundNumber));
  const moved = legacy
    .map((row) => ({ ...row, roundNumber: IMPORTED_FINAL - (last - row.roundNumber) }))
    .filter((row) => row.roundNumber > IMPORTED_KNOCKOUT_ROUND_BASE && !used.has(row.roundNumber));
  return [...kept, ...moved].sort((a, b) => a.roundNumber - b.roundNumber);
}

/** "Babak 1 → 32 besar, Babak 2 → 16 besar, …": what toImportedRounds will do. */
export function importedRoundsPlan(overrides: readonly RoundScoringOverride[]): string {
  const legacy = [...legacyRoundOverrides(overrides)].sort((a, b) => a.roundNumber - b.roundNumber);
  if (legacy.length === 0) return '';
  const last = Math.max(...legacy.map((row) => row.roundNumber));
  const labelOf = (roundNumber: number) => IMPORTED_KNOCKOUT_ROUNDS.find((round) => round.roundNumber === roundNumber)?.label ?? `babak ${roundNumber}`;
  return legacy
    .map((row) => {
      const target = IMPORTED_FINAL - (last - row.roundNumber);
      return `Babak ${row.roundNumber} → ${target > IMPORTED_KNOCKOUT_ROUND_BASE ? labelOf(target) : 'tidak dipakai'}`;
    })
    .join(', ');
}
