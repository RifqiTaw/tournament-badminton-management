import { z } from 'zod';
import { sideSchema } from '../enums.js';

/** Who serves, and who stands in the right service court on each side (indexes into the side's players). */
export const serviceStateSchema = z.object({
  side: sideSchema,
  playerIndex: z.number().int().min(0).max(1),
  homeRight: z.number().int().min(0).max(1),
  awayRight: z.number().int().min(0).max(1),
});
export type ServiceState = z.infer<typeof serviceStateSchema>;
