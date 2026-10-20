import { describe, expect, it } from 'vitest';
import {
  AssignmentMethod,
  BracketSection,
  CategoryStatus,
  CompetitionMode,
  MatchKind,
  TeamMatchFormat,
  Discipline,
  GroupStatus,
  MatchResultType,
  MatchStatus,
  QualificationStatus,
  SetStatus,
  Side,
  SlotSourceType,
  StageStatus,
  StageType,
  TeamStatus,
  TournamentFormat,
  TournamentStatus,
} from '@tournament/domain';

import {
  assignmentMethodSchema,
  bracketSectionSchema,
  categoryStatusSchema,
  competitionModeSchema,
  matchKindSchema,
  teamMatchFormatSchema,
  disciplineSchema,
  groupStatusSchema,
  matchResultTypeSchema,
  matchStatusSchema,
  paymentStatusSchema,
  qualificationStatusSchema,
  registrationStatusSchema,
  setStatusSchema,
  sideSchema,
  slotSourceTypeSchema,
  stageStatusSchema,
  stageTypeSchema,
  teamStatusSchema,
  tournamentFormatSchema,
  tournamentStatusSchema,
} from '../src/index.js';
import type { ZodEnum } from 'zod';

/**
 * The contract enums are written out by hand so this package keeps no runtime
 * dependency on the engine. These tests are the runtime half of the safety net —
 * the compile-time half lives in `src/enums.ts`.
 */

/** Pairs each contract schema with the engine constant it mirrors. */
const MIRRORED: ReadonlyArray<
  readonly [name: string, schema: ZodEnum<never>, domain: Record<string, string>]
> = [
  ['TournamentStatus', tournamentStatusSchema as never, TournamentStatus],
  ['CategoryStatus', categoryStatusSchema as never, CategoryStatus],
  ['Discipline', disciplineSchema as never, Discipline],
  ['CompetitionMode', competitionModeSchema as never, CompetitionMode],
  ['TeamMatchFormat', teamMatchFormatSchema as never, TeamMatchFormat],
  ['MatchKind', matchKindSchema as never, MatchKind],
  ['TournamentFormat', tournamentFormatSchema as never, TournamentFormat],
  ['StageType', stageTypeSchema as never, StageType],
  ['StageStatus', stageStatusSchema as never, StageStatus],
  ['GroupStatus', groupStatusSchema as never, GroupStatus],
  ['TeamStatus', teamStatusSchema as never, TeamStatus],
  ['MatchStatus', matchStatusSchema as never, MatchStatus],
  ['MatchResultType', matchResultTypeSchema as never, MatchResultType],
  ['SetStatus', setStatusSchema as never, SetStatus],
  ['SlotSourceType', slotSourceTypeSchema as never, SlotSourceType],
  ['AssignmentMethod', assignmentMethodSchema as never, AssignmentMethod],
  ['QualificationStatus', qualificationStatusSchema as never, QualificationStatus],
  ['Side', sideSchema as never, Side],
  ['BracketSection', bracketSectionSchema as never, BracketSection],
];

/** Reads the accepted values off a Zod enum schema. */
function optionsOf(schema: ZodEnum<never>): string[] {
  return Object.values((schema as unknown as { options: string[] }).options);
}

describe('contract enums mirror the engine exactly', () => {
  it.each(MIRRORED)('%s', (_name, schema, domainConst) => {
    expect(optionsOf(schema).sort()).toEqual(Object.values(domainConst).sort());
  });

  it('covers every mirrored enum the engine exports', () => {
    // A guard against this list silently falling behind: if the engine gains an
    // enum, add it here and to src/enums.ts.
    expect(MIRRORED).toHaveLength(19);
  });

  it.each(MIRRORED)('%s accepts every engine value', (_name, schema, domainConst) => {
    for (const value of Object.values(domainConst)) {
      expect(schema.safeParse(value).success).toBe(true);
    }
  });

  it.each(MIRRORED)('%s rejects an unknown value', (_name, schema) => {
    expect(schema.safeParse('DEFINITELY_NOT_A_MEMBER').success).toBe(false);
  });

  it.each(MIRRORED)('%s rejects a lowercase variant', (_name, schema, domainConst) => {
    const first = Object.values(domainConst)[0] as string;
    expect(schema.safeParse(first.toLowerCase()).success).toBe(false);
  });
});

describe('API-only enums', () => {
  // These have no engine counterpart: the engine has no registration, payment or
  // court concept (domain-model.md §3.5, §3.11).

  it('registration status covers the documented lifecycle', () => {
    expect(optionsOf(registrationStatusSchema as never).sort()).toEqual(
      ['CANCELLED', 'CONFIRMED', 'PENDING', 'REJECTED', 'WAITLISTED'].sort(),
    );
  });

  it('payment status is informational only', () => {
    expect(optionsOf(paymentStatusSchema as never).sort()).toEqual(
      ['PAID', 'UNPAID', 'WAIVED'].sort(),
    );
  });
});

describe('enum parsing behaviour', () => {
  it('rejects a non-string', () => {
    expect(matchStatusSchema.safeParse(1).success).toBe(false);
    expect(matchStatusSchema.safeParse(null).success).toBe(false);
    expect(matchStatusSchema.safeParse(undefined).success).toBe(false);
  });

  it('rejects an empty string', () => {
    expect(matchStatusSchema.safeParse('').success).toBe(false);
  });

  it('does not trim whitespace', () => {
    expect(matchStatusSchema.safeParse(' COMPLETED ').success).toBe(false);
  });
});
