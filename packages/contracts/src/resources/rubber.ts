import { z } from 'zod';

import { categoryDisciplineSchema, disciplineSchema, rubberGenderSchema } from '../enums.js';

/** What one partai of a team tie is played as: singles or doubles, never three a side. */
export const tieRubberDefinitionSchema = z
  .object({ discipline: categoryDisciplineSchema, /** Omitted or null: open to anyone. */ gender: rubberGenderSchema.nullable().optional() })
  .refine((rubber) => rubber.gender !== 'MIXED' || rubber.discipline === 'DOUBLES', { message: 'Campuran hanya untuk partai ganda', path: ['gender'] });
export type TieRubberDefinition = z.infer<typeof tieRubberDefinitionSchema>;

/** What one segment of a relay is played as; unlike a tie rubber it can also be three a side. */
export const relaySegmentKindSchema = z
  .object({ discipline: disciplineSchema, /** Omitted or null: open to anyone. */ gender: rubberGenderSchema.nullable().optional() })
  .refine((segment) => segment.gender !== 'MIXED' || segment.discipline === 'DOUBLES', { message: 'Campuran hanya untuk segmen ganda', path: ['gender'] });
export type RelaySegmentKind = z.infer<typeof relaySegmentKindSchema>;
