import { z } from 'zod';

import { countSchema, nonEmptyTextSchema } from '../common/primitives.js';
import { sideSchema } from '../enums.js';
import { adminMatchDetailSchema, scorerMatchContextSchema, serviceStateSchema } from './match.js';

/** One rally: who won it, and who was serving (null when the phone did not know). */
export const rallySchema = z.object({ side: sideSchema, service: serviceStateSchema.nullable() });
export type Rally = z.infer<typeof rallySchema>;

/**
 * `PUT /rally-logs/matches/:id/sets/:setNumber`: a game's rallies from 0-0, in order, sent
 * by the court phone once the game is over. Only for the printed scoresheet: the score
 * itself never depends on it. Sending again replaces it.
 */
export const saveRalliesRequestSchema = z.object({ rallies: z.array(rallySchema).min(1).max(150) });
export type SaveRalliesRequest = z.infer<typeof saveRalliesRequestSchema>;
export const savedRalliesSchema = z.object({ saved: z.boolean() });

/** `GET /admin/matches/:id/scoresheet`: everything the printed scoresheet shows. */
export const scoresheetSchema = z.object({
  match: adminMatchDetailSchema,
  context: scorerMatchContextSchema,
  timezone: nonEmptyTextSchema,
  shuttlesUsed: countSchema,
  /** Only games whose rallies add up to the final score; the others are filled in by hand. */
  games: z.array(z.object({ setNumber: z.number().int(), rallies: z.array(rallySchema) })),
});
export type Scoresheet = z.infer<typeof scoresheetSchema>;
