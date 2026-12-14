import { z } from 'zod';

import { disciplineSchema, rubberGenderSchema } from '../enums.js';

/** What one partai of a team tie, or one segment of a relay, is played as. */
export const tieRubberDefinitionSchema = z
  .object({ discipline: disciplineSchema, /** Omitted or null: open to anyone. */ gender: rubberGenderSchema.nullable().optional() })
  .refine((rubber) => rubber.gender !== 'MIXED' || rubber.discipline === 'DOUBLES', { message: 'Campuran hanya untuk partai ganda', path: ['gender'] });
export type TieRubberDefinition = z.infer<typeof tieRubberDefinitionSchema>;
