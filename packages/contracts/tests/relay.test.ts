import { describe, expect, it } from 'vitest';
import { relayCommandRequestSchema, createCategoryRequestSchema, relayConfigurationSchema, relayMatchStateSchema, relayProjectionSchema, relaySegmentSchema, tieRubberDefinitionSchema, updateCategoryRequestSchema } from '../src/index.js';

const homeLineup = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
const awayLineup = ['00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004'];
const third = '00000000-0000-4000-8000-000000000005';
const sixth = '00000000-0000-4000-8000-000000000006';
describe('relay contracts', () => {
  it('accepts configurable checkpoints and rejects invalid ordering/ranges', () => {
    for (const checkpoints of [[1], [20, 40, 60], [5, 7, 12, 19]]) expect(relayConfigurationSchema.safeParse({ checkpoints }).success).toBe(true);
    for (const checkpoints of [[], [0], [2, 2], [3, 1], [1.2], [2147483648]]) expect(relayConfigurationSchema.safeParse({ checkpoints }).success).toBe(false);
  });
  it('uses one- or two-player lineups, entity identities and cumulative integer scores', () => {
    const segment = { segmentNumber: 2, homeLineup, awayLineup, homeScore: 40, awayScore: 37 };
    expect(relaySegmentSchema.safeParse(segment).success).toBe(true);
    expect(relaySegmentSchema.safeParse({ ...segment, homeLineup: [homeLineup[0]], awayLineup: [awayLineup[0]] }).success).toBe(true);
    for (const patch of [{ homeLineup: [] }, { homeLineup: [...homeLineup, ...awayLineup] }, { homeLineup: [homeLineup[0], homeLineup[0]] }, { homeLineup: ['', 'h2'] }, { awayScore: -1 }, { segmentNumber: 0 }]) expect(relaySegmentSchema.safeParse({ ...segment, ...patch }).success).toBe(false);
  });
  it('takes a three-player lineup for three a side, but never four', () => {
    const segment = { segmentNumber: 4, homeLineup: [...homeLineup, third], awayLineup: [...awayLineup, sixth], homeScore: 50, awayScore: 44 };
    expect(relaySegmentSchema.safeParse(segment).success).toBe(true);
    expect(relayCommandRequestSchema.safeParse({ expectedRevision: 1, command: { type: 'START_SEGMENT', homeLineup: segment.homeLineup, awayLineup: segment.awayLineup } }).success).toBe(true);
    expect(relaySegmentSchema.safeParse({ ...segment, homeLineup: [...segment.homeLineup, sixth] }).success).toBe(false);
    expect(relaySegmentSchema.safeParse({ ...segment, homeLineup: [homeLineup[0], third, homeLineup[0]] }).success).toBe(false);
  });
  it('carries the owning match revision and independent relay state', () => {
    const value = { matchId: homeLineup[0], revision: 3, state: { configuration: { checkpoints: [20, 40] }, status: 'READY', segments: [], winner: null, resultType: null, forfeitingSide: null } };
    expect(relayMatchStateSchema.safeParse(value).success).toBe(true);
    expect(relayMatchStateSchema.safeParse({ ...value, revision: -1 }).success).toBe(false);
  });
});

 describe('relay commands and category integration', () => {
  it('requires revision, legal command shape, and a reason for corrections', () => {
    const command = { type: 'CORRECT_SCORE', segmentNumber: 1, homeScore: 2, awayScore: 1 };
    expect(relayCommandRequestSchema.safeParse({ command, expectedRevision: 2, reason: 'Correction' }).success).toBe(true);
    expect(relayCommandRequestSchema.safeParse({ command, expectedRevision: 2 }).success).toBe(false);
    expect(relayCommandRequestSchema.safeParse({ command, reason: 'Correction' }).success).toBe(false);
    expect(relayCommandRequestSchema.safeParse({ expectedRevision: 0, command: { type: 'START_SEGMENT', homeLineup: [homeLineup[0], homeLineup[0]], awayLineup } }).success).toBe(false);
  });
  it('lets a relay segment be three a side, but no other discipline can be', () => {
    const category = { name: 'Relay', code: 'RLY', discipline: 'DOUBLES', competitionMode: 'TEAM', teamMatchFormat: 'RELAY', rosterSize: 3, relayCheckpoints: [15, 30, 45, 60] };
    const segments = [{ discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'DOUBLES' }, { discipline: 'TRIPLES' }];
    expect(relayConfigurationSchema.safeParse({ checkpoints: [15, 30, 45, 60], segments }).success).toBe(true);
    expect(createCategoryRequestSchema.safeParse({ ...category, relaySegments: segments }).success).toBe(true);
    expect(updateCategoryRequestSchema.safeParse({ relaySegments: segments }).success).toBe(true);
    // Mixed is for doubles only, three a side included in the refusal.
    expect(relayConfigurationSchema.safeParse({ checkpoints: [15], segments: [{ discipline: 'TRIPLES', gender: 'MIXED' }] }).success).toBe(false);
    // The squad must be able to field three.
    expect(createCategoryRequestSchema.safeParse({ ...category, rosterSize: 2, relaySegments: segments }).success).toBe(false);
    // A category, a tie rubber and an import row stay singles or doubles.
    expect(createCategoryRequestSchema.safeParse({ ...category, discipline: 'TRIPLES' }).success).toBe(false);
    expect(tieRubberDefinitionSchema.safeParse({ discipline: 'TRIPLES' }).success).toBe(false);
  });
  it('shows each roster player\'s level beside the name', () => {
    const player = { id: homeLineup[0], name: 'Budi', gender: 'MALE', gradeLabel: 'B' };
    const state = { configuration: { checkpoints: [15] }, status: 'READY', segments: [], winner: null, resultType: null, forfeitingSide: null };
    const projection = { state, homeScore: 0, awayScore: 0, activeSegment: 1, checkpoint: 15, canScore: false, canStartSegment: true, canCorrect: false, rosters: { home: [player], away: [{ id: awayLineup[0], name: 'Ani' }] } };
    const parsed = relayProjectionSchema.parse(projection);
    expect(parsed.rosters.home[0]?.gradeLabel).toBe('B');
    expect(parsed.rosters.away[0]?.gradeLabel).toBeUndefined();
  });
  it('restricts checkpoints to TEAM RELAY and requires doubles-capable rosters', () => {
    const category = { name: 'Relay', code: 'RLY', discipline: 'DOUBLES', competitionMode: 'TEAM', teamMatchFormat: 'RELAY', rosterSize: 3, relayCheckpoints: [20, 40, 60] };
    expect(createCategoryRequestSchema.safeParse(category).success).toBe(true);
    expect(createCategoryRequestSchema.safeParse({ ...category, rosterSize: 1 }).success).toBe(false);
    expect(createCategoryRequestSchema.safeParse({ ...category, teamMatchFormat: 'NORMAL' }).success).toBe(false);
    expect(createCategoryRequestSchema.safeParse({ ...category, competitionMode: 'INDIVIDUAL' }).success).toBe(false);
  });
 });
