import { describe, expect, it } from 'vitest';
import { DEFAULT_EXAMPLE_CONFIGURATION } from '@tournament/domain';

import {
  assignSeedsRequestSchema,
  autoScheduleRequestSchema,
  bracketSlotSchema,
  correctMatchRequestSchema,
  createCategoryRequestSchema,
  createCommunityRequestSchema,
  createInvitationRequestSchema,
  createPlayerRequestSchema,
  createRegistrationRequestSchema,
  createTeamRosterRequestSchema,
  replaceTeamRosterRequestSchema,
  playerDirectoryDetailSchema,
  registrationPlayerSnapshotSchema,
  searchPlayerDirectoryQuerySchema,
  teamMemberPlayerSchema,
  updatePlayerRequestSchema,
  upsertCommunityPlayerProfileRequestSchema,
  createTournamentRequestSchema,
  executeDrawRequestSchema,
  generateBracketRequestSchema,
  knockoutConfigurationSchema,
  matchDetailSchema,
  matchSetParamsSchema,
  matchSetSchema,
  qualificationResultSchema,
  recordPointRequestSchema,
  recordTieBreakRequestSchema,
  reportRetirementRequestSchema,
  reportWalkoverRequestSchema,
  scorerMatchSchema,
  scorerMatchSummarySchema,
  scoringRulesSchema,
  standingsRowSchema,
  standingsTableSchema,
  teamSchema,
  tournamentConfigurationSchema,
  updateGroupMembershipsRequestSchema,
  updateSetScoreRequestSchema,
  updateMemberRoleRequestSchema,
  updateTeamRequestSchema,
  updateTournamentRequestSchema,
  matchSummarySchema,
  setRubberLineupRequestSchema,
  tieRubbersSchema,
  withdrawTeamRequestSchema,
  withdrawalPlanSchema,
} from '../src/index.js';

/** The TEAM fields every match projection carries, as they read on an ordinary match. */
const SINGLE_MATCH = {
  kind: 'SINGLE',
  parentMatchId: null,
  rubberNumber: null,
  rubberDiscipline: null,
  homeRubbersWon: 0,
  awayRubbersWon: 0,
} as const;

/**
 * Resource contract tests.
 *
 * These check **shape, range and payload coherence** — the things a schema can know
 * without tournament state. They deliberately do not re-test domain rules: whether
 * 21-20 wins a set is the engine's judgement, and duplicating it here would create a
 * second source of truth.
 */

describe('configuration contract', () => {
  it('accepts the engine default example configuration unchanged', () => {
    // The strongest check available: the contract must accept what the engine ships.
    const result = tournamentConfigurationSchema.safeParse(DEFAULT_EXAMPLE_CONFIGURATION);
    if (!result.success) {
      throw new Error(`Rejected engine default: ${JSON.stringify(result.error.issues)}`);
    }
    expect(result.success).toBe(true);
  });

  describe('scoring rules', () => {
    const base = DEFAULT_EXAMPLE_CONFIGURATION.scoring;

    it('accepts the default best of 3 to 21', () => {
      expect(scoringRulesSchema.safeParse(base).success).toBe(true);
    });

    it('accepts an alternative best of 5 to 15 with no cap', () => {
      expect(
        scoringRulesSchema.safeParse({
          ...base,
          bestOf: 5,
          pointsToWin: 15,
          maxPoints: null,
        }).success,
      ).toBe(true);
    });

    it('rejects an even bestOf', () => {
      expect(scoringRulesSchema.safeParse({ ...base, bestOf: 2 }).success).toBe(false);
      expect(scoringRulesSchema.safeParse({ ...base, bestOf: 4 }).success).toBe(false);
    });

    it('accepts odd bestOf values', () => {
      for (const bestOf of [1, 3, 5, 7]) {
        expect(scoringRulesSchema.safeParse({ ...base, bestOf }).success).toBe(true);
      }
    });

    it('rejects a cap below the target', () => {
      expect(
        scoringRulesSchema.safeParse({ ...base, pointsToWin: 21, maxPoints: 15 }).success,
      ).toBe(false);
    });

    it('accepts a cap equal to the target', () => {
      expect(
        scoringRulesSchema.safeParse({ ...base, pointsToWin: 15, maxPoints: 15 }).success,
      ).toBe(true);
    });

    it('validates the nested deciding-set override', () => {
      expect(
        scoringRulesSchema.safeParse({
          ...base,
          decidingSetRules: { pointsToWin: 15, winBy: 2, maxPoints: 20 },
        }).success,
      ).toBe(true);

      expect(
        scoringRulesSchema.safeParse({
          ...base,
          decidingSetRules: { pointsToWin: 15, winBy: 2, maxPoints: 10 },
        }).success,
      ).toBe(false);
    });

    it('rejects a non-positive pointsToWin or winBy', () => {
      expect(scoringRulesSchema.safeParse({ ...base, pointsToWin: 0 }).success).toBe(false);
      expect(scoringRulesSchema.safeParse({ ...base, winBy: 0 }).success).toBe(false);
    });

    it('rejects an unknown policy value', () => {
      expect(
        scoringRulesSchema.safeParse({ ...base, walkoverPolicy: 'MADE_UP' }).success,
      ).toBe(false);
    });
  });

  describe('cross-field coherence', () => {
    it('rejects CREDIT_FULL_SCORE with countWalkoverPoints false', () => {
      const config = {
        ...DEFAULT_EXAMPLE_CONFIGURATION,
        scoring: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.scoring,
          walkoverPolicy: 'CREDIT_FULL_SCORE',
        },
        standings: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.standings,
          countWalkoverPoints: false,
        },
      };
      expect(tournamentConfigurationSchema.safeParse(config).success).toBe(false);
    });

    it('rejects SINGLE_ELIMINATION with a group stage enabled', () => {
      expect(
        tournamentConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          format: 'SINGLE_ELIMINATION',
        }).success,
      ).toBe(false);
    });

    it('accepts a coherent SINGLE_ELIMINATION configuration', () => {
      expect(
        tournamentConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          format: 'SINGLE_ELIMINATION',
          groupStage: { ...DEFAULT_EXAMPLE_CONFIGURATION.groupStage, enabled: false },
        }).success,
      ).toBe(true);
    });

    it('rejects an empty tie breaker list', () => {
      expect(
        tournamentConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          standings: { ...DEFAULT_EXAMPLE_CONFIGURATION.standings, tieBreakers: [] },
        }).success,
      ).toBe(false);
    });

    it('rejects duplicate tie breakers', () => {
      expect(
        tournamentConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          standings: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.standings,
            tieBreakers: ['WINS', 'WINS'],
          },
        }).success,
      ).toBe(false);
    });

    it('rejects HEAD_TO_HEAD as a cross-group metric', () => {
      expect(
        tournamentConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          qualification: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
            bestThirdComparison: ['HEAD_TO_HEAD'],
          },
        }).success,
      ).toBe(false);
    });

    it('rejects bestThirdCount without includeBestThirds', () => {
      expect(
        tournamentConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          qualification: {
            ...DEFAULT_EXAMPLE_CONFIGURATION.qualification,
            includeBestThirds: false,
            bestThirdCount: 2,
          },
        }).success,
      ).toBe(false);
    });
  });

  describe('knockout round scoring overrides (Phase 12.1)', () => {
    it('defaults to an empty override list when omitted', () => {
      const { roundOverrides, ...rest } = DEFAULT_EXAMPLE_CONFIGURATION.knockout;
      void roundOverrides;
      const result = knockoutConfigurationSchema.safeParse(rest);
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.roundOverrides).toEqual([]);
    });

    it('accepts a partial override naming only one field', () => {
      expect(
        knockoutConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [{ roundNumber: 1, pointsToWin: 30 }],
        }).success,
      ).toBe(true);
    });

    it('accepts different overrides for different rounds', () => {
      expect(
        knockoutConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [
            { roundNumber: 1, pointsToWin: 30 },
            { roundNumber: 2, pointsToWin: 42, winBy: 2, maxPoints: null },
          ],
        }).success,
      ).toBe(true);
    });

    it('rejects an even bestOf override', () => {
      expect(
        knockoutConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [{ roundNumber: 1, bestOf: 4 }],
        }).success,
      ).toBe(false);
    });

    it('rejects a non-positive round number', () => {
      expect(
        knockoutConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [{ roundNumber: 0, pointsToWin: 30 }],
        }).success,
      ).toBe(false);
    });

    it('rejects two overrides for the same round', () => {
      expect(
        knockoutConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [
            { roundNumber: 2, pointsToWin: 30 },
            { roundNumber: 2, pointsToWin: 42 },
          ],
        }).success,
      ).toBe(false);
    });

    it('rejects a maxPoints override below 1', () => {
      expect(
        knockoutConfigurationSchema.safeParse({
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [{ roundNumber: 1, maxPoints: 0 }],
        }).success,
      ).toBe(false);
    });

    it('a full configuration with round overrides still parses end to end', () => {
      const result = tournamentConfigurationSchema.safeParse({
        ...DEFAULT_EXAMPLE_CONFIGURATION,
        knockout: {
          ...DEFAULT_EXAMPLE_CONFIGURATION.knockout,
          roundOverrides: [{ roundNumber: 1, pointsToWin: 30 }],
        },
      });
      expect(result.success).toBe(true);
    });
  });
});

describe('tournament contract', () => {
  const valid = { communityId: 'community-1', name: 'WBH Smash Battle', slug: 'wbh-smash-battle' };

  it('accepts a minimal create request and defaults the timezone', () => {
    const result = createTournamentRequestSchema.safeParse(valid);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.timezone).toBe('Asia/Jakarta');
  });

  it('requires a name and a slug', () => {
    expect(createTournamentRequestSchema.safeParse({ slug: 'x' }).success).toBe(false);
    expect(createTournamentRequestSchema.safeParse({ name: 'X' }).success).toBe(false);
  });

  it('rejects an invalid slug', () => {
    expect(
      createTournamentRequestSchema.safeParse({ ...valid, slug: 'Not A Slug' }).success,
    ).toBe(false);
  });

  it('rejects an end date before the start date', () => {
    expect(
      createTournamentRequestSchema.safeParse({
        ...valid,
        startDate: '2026-09-20',
        endDate: '2026-09-19',
      }).success,
    ).toBe(false);
  });

  it('accepts equal start and end dates', () => {
    expect(
      createTournamentRequestSchema.safeParse({
        ...valid,
        startDate: '2026-09-20',
        endDate: '2026-09-20',
      }).success,
    ).toBe(true);
  });

  it('rejects an empty update', () => {
    expect(updateTournamentRequestSchema.safeParse({}).success).toBe(false);
  });

  it('accepts a single-field update', () => {
    expect(updateTournamentRequestSchema.safeParse({ venue: 'GOR Cendrawasih' }).success).toBe(
      true,
    );
  });
});

describe('community contract', () => {
  it('accepts a valid create request', () => {
    expect(createCommunityRequestSchema.safeParse({ name: 'WBH', slug: 'wbh' }).success).toBe(true);
  });

  it('rejects an invalid slug', () => {
    expect(createCommunityRequestSchema.safeParse({ name: 'WBH', slug: 'Not A Slug' }).success).toBe(false);
  });

  it('requires a name', () => {
    expect(createCommunityRequestSchema.safeParse({ slug: 'wbh' }).success).toBe(false);
  });

  it('only invites ADMIN or MEMBER, never OWNER', () => {
    expect(createInvitationRequestSchema.safeParse({ email: 'a@b.com', role: 'ADMIN' }).success).toBe(true);
    expect(createInvitationRequestSchema.safeParse({ email: 'a@b.com', role: 'MEMBER' }).success).toBe(true);
    expect(createInvitationRequestSchema.safeParse({ email: 'a@b.com', role: 'OWNER' }).success).toBe(false);
  });

  it('member role updates accept the full community role set, including OWNER', () => {
    expect(updateMemberRoleRequestSchema.safeParse({ role: 'OWNER' }).success).toBe(true);
    expect(updateMemberRoleRequestSchema.safeParse({ role: 'ADMIN' }).success).toBe(true);
    expect(updateMemberRoleRequestSchema.safeParse({ role: 'SUPER_ADMIN' }).success).toBe(false);
  });
});

describe('category contract', () => {
  const valid = {
    name: "Men's Doubles",
    code: 'MD',
    discipline: 'DOUBLES',
    format: 'GROUP_KNOCKOUT',
  };

  it('accepts a valid create request', () => {
    expect(createCategoryRequestSchema.safeParse(valid).success).toBe(true);
  });

  it('rejects a lowercase code', () => {
    expect(createCategoryRequestSchema.safeParse({ ...valid, code: 'md' }).success).toBe(false);
  });

  it('rejects an unknown discipline', () => {
    expect(
      createCategoryRequestSchema.safeParse({ ...valid, discipline: 'TRIPLES' }).success,
    ).toBe(false);
  });

  it('rejects maxTeams below minTeams', () => {
    expect(
      createCategoryRequestSchema.safeParse({ ...valid, minTeams: 8, maxTeams: 4 }).success,
    ).toBe(false);
  });

  it('accepts an embedded configuration', () => {
    expect(
      createCategoryRequestSchema.safeParse({
        ...valid,
        configuration: DEFAULT_EXAMPLE_CONFIGURATION,
      }).success,
    ).toBe(true);
  });

  it('rejects an invalid embedded configuration', () => {
    expect(
      createCategoryRequestSchema.safeParse({
        ...valid,
        configuration: {
          ...DEFAULT_EXAMPLE_CONFIGURATION,
          scoring: { ...DEFAULT_EXAMPLE_CONFIGURATION.scoring, bestOf: 2 },
        },
      }).success,
    ).toBe(false);
  });

  it('defaults competitionMode to INDIVIDUAL when omitted (Phase 12.2)', () => {
    const result = createCategoryRequestSchema.safeParse(valid);
    expect(result.success && result.data.competitionMode).toBe('INDIVIDUAL');
  });

  it('accepts an explicit TEAM competitionMode with a roster size (Phase 12.2/12.3)', () => {
    const result = createCategoryRequestSchema.safeParse({ ...valid, competitionMode: 'TEAM', rosterSize: 4 });
    expect(result.success && result.data.competitionMode).toBe('TEAM');
    expect(result.success && result.data.rosterSize).toBe(4);
  });

  it('rejects an unknown competitionMode (Phase 12.2)', () => {
    expect(
      createCategoryRequestSchema.safeParse({ ...valid, competitionMode: 'CLUB' }).success,
    ).toBe(false);
  });

  it('rejects a TEAM category with no roster size (Phase 12.3)', () => {
    expect(
      createCategoryRequestSchema.safeParse({ ...valid, competitionMode: 'TEAM' }).success,
    ).toBe(false);
  });

  it('rejects an INDIVIDUAL category with a roster size (Phase 12.3)', () => {
    expect(
      createCategoryRequestSchema.safeParse({ ...valid, rosterSize: 4 }).success,
    ).toBe(false);
  });

  describe('TEAM NORMAL rubbers (Phase 12.5)', () => {
    const team = { ...valid, competitionMode: 'TEAM', rosterSize: 4 };
    const three = [{ discipline: 'SINGLES' }, { discipline: 'DOUBLES' }, { discipline: 'SINGLES' }];

    it('accepts a TEAM category with an odd rubber list, defaulting to NORMAL', () => {
      const result = createCategoryRequestSchema.safeParse({ ...team, tieRubbers: three });
      expect(result.success && result.data.tieRubbers).toHaveLength(3);
    });

    it('rejects an even rubber list', () => {
      expect(tieRubbersSchema.safeParse(three.slice(0, 2)).success).toBe(false);
      expect(tieRubbersSchema.safeParse([]).success).toBe(false);
    });

    it('rejects rubbers on a RELAY or INDIVIDUAL category', () => {
      expect(createCategoryRequestSchema.safeParse({ ...team, teamMatchFormat: 'RELAY', tieRubbers: three }).success).toBe(false);
      expect(createCategoryRequestSchema.safeParse({ ...valid, tieRubbers: three }).success).toBe(false);
    });

    it('rejects a team match format on an INDIVIDUAL category', () => {
      expect(createCategoryRequestSchema.safeParse({ ...valid, teamMatchFormat: 'NORMAL' }).success).toBe(false);
    });
  });
});

describe('player contract', () => {
  it('accepts a name-only player and defaults to no club rather than the acting community', () => {
    const result = createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'Budi Santoso' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.club).toEqual({ kind: 'NONE' });
  });

  it('requires a full name', () => {
    expect(createPlayerRequestSchema.safeParse({ communityId: 'community-1' }).success).toBe(false);
    expect(createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: '   ' }).success).toBe(false);
  });

  it('requires the acting communityId', () => {
    expect(createPlayerRequestSchema.safeParse({ fullName: 'Budi Santoso' }).success).toBe(false);
  });

  it('accepts an existing club, a new club, or no club', () => {
    for (const club of [{ kind: 'NONE' }, { kind: 'EXISTING', clubId: 'club-1' }, { kind: 'NEW', name: 'PB Bedahulu', city: 'Denpasar' }]) {
      expect(createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'A', club }).success).toBe(true);
    }
    expect(createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'A', club: { kind: 'NEW', name: ' ' } }).success).toBe(false);
    expect(createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'A', club: { kind: 'EXISTING' } }).success).toBe(false);
  });

  it('keeps private data inside the private profile and validates it', () => {
    expect(
      createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'A', privateProfile: { contactEmail: 'not-an-email' } }).success,
    ).toBe(false);
    expect(
      createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'A', privateProfile: { contactEmail: 'a@b.com', gender: 'FEMALE' } }).success,
    ).toBe(true);
    expect(
      createPlayerRequestSchema.safeParse({ communityId: 'community-1', fullName: 'A', privateProfile: { gender: 'UNKNOWN' } }).success,
    ).toBe(false);
  });

  it('keeps a shared update free of private fields and rejects an empty update', () => {
    expect(updatePlayerRequestSchema.safeParse({}).success).toBe(false);
    const parsed = updatePlayerRequestSchema.safeParse({ gradeLabel: 'C2', contactEmail: 'a@b.com' });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).not.toHaveProperty('contactEmail');
  });

  it('requires an acting community and bounds directory pagination', () => {
    expect(searchPlayerDirectoryQuerySchema.safeParse({ q: 'Rifqi' }).success).toBe(false);
    const parsed = searchPlayerDirectoryQuerySchema.safeParse({ communityId: 'c1', page: '2' });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toMatchObject({ page: 2, pageSize: 20, scope: 'ALL' });
    expect(searchPlayerDirectoryQuerySchema.safeParse({ communityId: 'c1', pageSize: '500' }).success).toBe(false);
    expect(searchPlayerDirectoryQuerySchema.safeParse({ communityId: 'c1', scope: 'EVERYTHING' }).success).toBe(false);
  });

  it('exposes no private field in the directory projection', () => {
    const shape = Object.keys(playerDirectoryDetailSchema.shape);
    for (const field of ['contactEmail', 'contactPhone', 'birthDate', 'gender', 'notes']) expect(shape).not.toContain(field);
  });

  it('requires at least one field for a private profile update', () => {
    expect(upsertCommunityPlayerProfileRequestSchema.safeParse({}).success).toBe(false);
    expect(upsertCommunityPlayerProfileRequestSchema.safeParse({ notes: null }).success).toBe(true);
  });

  it('accepts only a known snapshot version and source', () => {
    const snapshot = {
      schemaVersion: 1, source: 'REGISTRATION', capturedAt: '2026-09-29T10:00:00.000Z', playerId: 'p1', fullName: 'Rifqi',
      displayName: null, gradeLabel: 'C2', gradeScheme: null, club: { id: null, name: 'PB Bedahulu' }, city: 'Denpasar', country: 'ID',
    };
    expect(registrationPlayerSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(registrationPlayerSnapshotSchema.safeParse({ ...snapshot, schemaVersion: 2 }).success).toBe(false);
    expect(registrationPlayerSnapshotSchema.safeParse({ ...snapshot, source: 'GUESS' }).success).toBe(false);
    expect(Object.keys(registrationPlayerSnapshotSchema.shape)).not.toContain('contactPhone');
  });
});

describe('registration contract', () => {
  it('accepts a singles registration', () => {
    expect(createRegistrationRequestSchema.safeParse({ playerOneId: 'p1' }).success).toBe(true);
  });

  it('accepts a doubles registration', () => {
    expect(
      createRegistrationRequestSchema.safeParse({ playerOneId: 'p1', playerTwoId: 'p2' })
        .success,
    ).toBe(true);
  });

  it('rejects a player partnering themselves', () => {
    expect(
      createRegistrationRequestSchema.safeParse({ playerOneId: 'p1', playerTwoId: 'p1' })
        .success,
    ).toBe(false);
  });

  it('defaults payment status to UNPAID', () => {
    const result = createRegistrationRequestSchema.safeParse({ playerOneId: 'p1' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.paymentStatus).toBe('UNPAID');
  });
});

const memberPlayer = { id: 'p1', fullName: 'A', displayName: null, club: null, city: null, country: null, gradeLabel: null, gradeScheme: null };

describe('team contract', () => {
  it('keeps a team member free of private fields', () => {
    expect(Object.keys(teamMemberPlayerSchema.shape).sort()).toEqual(['city', 'club', 'country', 'displayName', 'fullName', 'gradeLabel', 'gradeScheme', 'id']);
  });

  it('accepts a doubles team with two members', () => {
    const result = teamSchema.safeParse({
      id: 't1',
      categoryId: 'c1',
      displayName: 'Budi / Andi',
      status: 'ACTIVE',
      seed: 1,
      clubName: 'Garuda',
      members: [
        { position: 1, player: { ...memberPlayer, id: 'p1', fullName: 'Budi' } },
        { position: 2, player: { ...memberPlayer, id: 'p2', fullName: 'Andi' } },
      ],
      roster: null,
    });
    expect(result.success).toBe(true);
  });

  it('rejects a team with three members', () => {
    const member = { position: 1, player: memberPlayer };
    expect(
      teamSchema.safeParse({
        id: 't1',
        categoryId: 'c1',
        displayName: 'X',
        status: 'ACTIVE',
        seed: null,
        clubName: null,
        members: [member, member, member],
        roster: null,
      }).success,
    ).toBe(false);
  });

  it('accepts a TEAM squad with members empty and a roster instead (Phase 12.3)', () => {
    const result = teamSchema.safeParse({
      id: 't1',
      categoryId: 'c1',
      displayName: 'Garuda A',
      status: 'ACTIVE',
      seed: null,
      clubName: 'Garuda',
      members: [],
      roster: [
        { position: 1, player: { ...memberPlayer, id: 'p1', fullName: 'Budi' } },
        { position: 2, player: { ...memberPlayer, id: 'p2', fullName: 'Andi' } },
        { position: 3, player: { ...memberPlayer, id: 'p3', fullName: 'Citra' } },
        { position: 4, player: { ...memberPlayer, id: 'p4', fullName: 'Dewi' } },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('rejects a member position outside 1 or 2', () => {
    expect(
      teamSchema.safeParse({
        id: 't1',
        categoryId: 'c1',
        displayName: 'X',
        status: 'ACTIVE',
        seed: null,
        clubName: null,
        members: [{ position: 3, player: memberPlayer }],
        roster: null,
      }).success,
    ).toBe(false);
  });

  it('rejects an empty update', () => {
    expect(updateTeamRequestSchema.safeParse({}).success).toBe(false);
  });

  describe('team roster requests (Phase 12.3)', () => {
    it('accepts a squad registration', () => {
      expect(
        createTeamRosterRequestSchema.safeParse({
          displayName: 'Garuda A',
          playerIds: ['p1', 'p2', 'p3', 'p4'],
        }).success,
      ).toBe(true);
    });

    it('rejects a squad with a duplicate player', () => {
      expect(
        createTeamRosterRequestSchema.safeParse({
          displayName: 'Garuda A',
          playerIds: ['p1', 'p2', 'p1', 'p4'],
        }).success,
      ).toBe(false);
    });

    it('rejects a squad registration with no players', () => {
      expect(
        createTeamRosterRequestSchema.safeParse({ displayName: 'Garuda A', playerIds: [] }).success,
      ).toBe(false);
    });

    it('accepts a roster replacement', () => {
      expect(replaceTeamRosterRequestSchema.safeParse({ playerIds: ['p1', 'p2', 'p3', 'p4'] }).success).toBe(true);
    });

    it('rejects a roster replacement with a duplicate player', () => {
      expect(replaceTeamRosterRequestSchema.safeParse({ playerIds: ['p1', 'p1'] }).success).toBe(false);
    });
  });

  describe('bulk seed assignment', () => {
    it('accepts unique seeds', () => {
      expect(
        assignSeedsRequestSchema.safeParse({
          seeds: [
            { teamId: 't1', seed: 1 },
            { teamId: 't2', seed: 2 },
          ],
        }).success,
      ).toBe(true);
    });

    it('rejects a duplicated seed number', () => {
      expect(
        assignSeedsRequestSchema.safeParse({
          seeds: [
            { teamId: 't1', seed: 1 },
            { teamId: 't2', seed: 1 },
          ],
        }).success,
      ).toBe(false);
    });

    it('rejects a repeated team', () => {
      expect(
        assignSeedsRequestSchema.safeParse({
          seeds: [
            { teamId: 't1', seed: 1 },
            { teamId: 't1', seed: 2 },
          ],
        }).success,
      ).toBe(false);
    });

    it('allows several teams to be unseeded', () => {
      expect(
        assignSeedsRequestSchema.safeParse({
          seeds: [
            { teamId: 't1', seed: null },
            { teamId: 't2', seed: null },
          ],
        }).success,
      ).toBe(true);
    });
  });
});

describe('team withdrawal contract', () => {
  const reason = 'Pemain cedera, tidak bisa melanjutkan';

  it('keeps the group results by default and lets the admin remove them', () => {
    expect(withdrawTeamRequestSchema.parse({ reason }).groupResults).toBeUndefined();
    expect(withdrawTeamRequestSchema.parse({ reason, groupResults: 'VOID' }).groupResults).toBe('VOID');
    expect(withdrawTeamRequestSchema.safeParse({ reason, groupResults: 'DELETE' }).success).toBe(false);
  });

  it('reads a plan that predates voided matches as having none', () => {
    const plan = withdrawalPlanSchema.parse({ teamId: 't1', matchesToWalkover: [], matchesLeftUnchanged: [], warnings: [] });
    expect(plan.matchesVoided).toEqual([]);
    const voided = withdrawalPlanSchema.parse({
      teamId: 't1', matchesToWalkover: [], matchesLeftUnchanged: [], matchesVoided: ['m1'],
      warnings: [{ code: 'GROUP_RESULTS_VOIDED', message: 'x' }],
    });
    expect(voided.matchesVoided).toEqual(['m1']);
  });
});

describe('stage and draw contract', () => {
  it('accepts an empty draw request', () => {
    expect(executeDrawRequestSchema.safeParse({}).success).toBe(true);
  });

  it('accepts a manual placement map', () => {
    expect(
      executeDrawRequestSchema.safeParse({ manualPlacement: { t1: 0, t2: 1 } }).success,
    ).toBe(true);
  });

  it('rejects a negative draw seed', () => {
    expect(executeDrawRequestSchema.safeParse({ drawSeed: -1 }).success).toBe(false);
  });

  describe('group membership update', () => {
    it('accepts contiguous positions from 1', () => {
      expect(
        updateGroupMembershipsRequestSchema.safeParse({
          memberships: [
            { teamId: 't1', position: 1 },
            { teamId: 't2', position: 2 },
            { teamId: 't3', position: 3 },
          ],
        }).success,
      ).toBe(true);
    });

    it('rejects a gap in positions', () => {
      // A gap makes the fixture schedule unbuildable.
      expect(
        updateGroupMembershipsRequestSchema.safeParse({
          memberships: [
            { teamId: 't1', position: 1 },
            { teamId: 't2', position: 3 },
          ],
        }).success,
      ).toBe(false);
    });

    it('rejects duplicate positions', () => {
      expect(
        updateGroupMembershipsRequestSchema.safeParse({
          memberships: [
            { teamId: 't1', position: 1 },
            { teamId: 't2', position: 1 },
          ],
        }).success,
      ).toBe(false);
    });

    it('rejects a group of one', () => {
      expect(
        updateGroupMembershipsRequestSchema.safeParse({
          memberships: [{ teamId: 't1', position: 1 }],
        }).success,
      ).toBe(false);
    });
  });
});

describe('match and scoring contract', () => {
  it('accepts a live set score', () => {
    expect(
      updateSetScoreRequestSchema.safeParse({ homeScore: 11, awayScore: 9 }).success,
    ).toBe(true);
  });

  it('accepts a score the engine will later reject as unwon', () => {
    // 21-20 is a legal *shape*. Whether it wins the set is the engine's judgement,
    // and the contract deliberately does not duplicate that rule.
    expect(
      updateSetScoreRequestSchema.safeParse({ homeScore: 21, awayScore: 20 }).success,
    ).toBe(true);
  });

  it('rejects a negative or fractional score', () => {
    expect(updateSetScoreRequestSchema.safeParse({ homeScore: -1, awayScore: 0 }).success).toBe(
      false,
    );
    expect(
      updateSetScoreRequestSchema.safeParse({ homeScore: 1.5, awayScore: 0 }).success,
    ).toBe(false);
  });

  it('carries an optional revision guard', () => {
    expect(
      updateSetScoreRequestSchema.safeParse({ homeScore: 1, awayScore: 0, expectedRevision: 7 })
        .success,
    ).toBe(true);
    expect(
      updateSetScoreRequestSchema.safeParse({
        homeScore: 1,
        awayScore: 0,
        expectedRevision: -1,
      }).success,
    ).toBe(false);
  });

  it('accepts a point for either side only', () => {
    expect(recordPointRequestSchema.safeParse({ team: 'HOME' }).success).toBe(true);
    expect(recordPointRequestSchema.safeParse({ team: 'AWAY' }).success).toBe(true);
    expect(recordPointRequestSchema.safeParse({ team: 'BOTH' }).success).toBe(false);
  });

  it('coerces the set number path parameter', () => {
    const result = matchSetParamsSchema.safeParse({ id: 'm1', setNumber: '2' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.setNumber).toBe(2);
  });

  it('rejects set number zero', () => {
    expect(matchSetParamsSchema.safeParse({ id: 'm1', setNumber: '0' }).success).toBe(false);
  });

  it('requires the forfeiting team on a walkover', () => {
    expect(reportWalkoverRequestSchema.safeParse({}).success).toBe(false);
    expect(
      reportWalkoverRequestSchema.safeParse({ walkoverAgainstTeamId: 't2' }).success,
    ).toBe(true);
  });

  it('requires the retiring team on a retirement', () => {
    expect(reportRetirementRequestSchema.safeParse({}).success).toBe(false);
    expect(reportRetirementRequestSchema.safeParse({ retiredTeamId: 't2' }).success).toBe(true);
  });

  it('models an unwon set with a null winner', () => {
    // The interrupted set of a retirement is completed but has no winner.
    expect(
      matchSetSchema.safeParse({
        setNumber: 3,
        homeScore: 11,
        awayScore: 8,
        status: 'COMPLETED',
        winner: null,
      }).success,
    ).toBe(true);
  });

  describe('admin correction', () => {
    const base = {
      sets: [
        { setNumber: 1, homeScore: 21, awayScore: 15 },
        { setNumber: 2, homeScore: 21, awayScore: 17 },
      ],
      resultType: 'NORMAL',
      reason: 'Scores were entered on the wrong side',
    };

    it('accepts a well-formed correction', () => {
      expect(correctMatchRequestSchema.safeParse(base).success).toBe(true);
    });

    it('requires a reason', () => {
      const { reason: _reason, ...withoutReason } = base;
      expect(correctMatchRequestSchema.safeParse(withoutReason).success).toBe(false);
    });

    it('rejects a token reason', () => {
      expect(correctMatchRequestSchema.safeParse({ ...base, reason: 'x' }).success).toBe(false);
    });

    it('rejects non-contiguous set numbers', () => {
      expect(
        correctMatchRequestSchema.safeParse({
          ...base,
          sets: [
            { setNumber: 1, homeScore: 21, awayScore: 15 },
            { setNumber: 3, homeScore: 21, awayScore: 17 },
          ],
        }).success,
      ).toBe(false);
    });

    it('requires the forfeiting team for a walkover correction', () => {
      expect(
        correctMatchRequestSchema.safeParse({ ...base, sets: [], resultType: 'WALKOVER' })
          .success,
      ).toBe(false);

      expect(
        correctMatchRequestSchema.safeParse({
          ...base,
          sets: [],
          resultType: 'WALKOVER',
          walkoverAgainstTeamId: 't2',
        }).success,
      ).toBe(true);
    });

    it('requires the affected team for a retirement correction', () => {
      expect(
        correctMatchRequestSchema.safeParse({ ...base, resultType: 'RETIREMENT' }).success,
      ).toBe(false);

      expect(
        correctMatchRequestSchema.safeParse({
          ...base,
          resultType: 'RETIREMENT',
          retiredTeamId: 't2',
        }).success,
      ).toBe(true);
    });

    it('requires the affected team for a disqualification correction', () => {
      expect(
        correctMatchRequestSchema.safeParse({ ...base, resultType: 'DISQUALIFICATION' })
          .success,
      ).toBe(false);
    });
  });

  it('validates a full match detail projection', () => {
    const result = matchDetailSchema.safeParse({
      id: 'm1',
      categoryId: 'c1',
      stageId: 's1',
      groupId: 'g1',
      bracketSlotId: null,
      roundNumber: 1,
      roundLabel: 'Group A - R1',
      homeTeamId: 't1',
      awayTeamId: 't2',
      courtId: null,
      scheduledAt: null,
      status: 'COMPLETED',
      resultType: 'NORMAL',
      winnerTeamId: 't1',
      homeSetsWon: 2,
      awaySetsWon: 0,
      revision: 5,
      ...SINGLE_MATCH,
      homeLineup: null,
      awayLineup: null,
      sets: [
        { setNumber: 1, homeScore: 21, awayScore: 15, status: 'COMPLETED', winner: 'HOME' },
        { setNumber: 2, homeScore: 21, awayScore: 17, status: 'COMPLETED', winner: 'HOME' },
      ],
      walkoverAgainstTeamId: null,
      retiredTeamId: null,
      startedAt: '2026-09-20T09:00:00.000Z',
      completedAt: '2026-09-20T09:40:00.000Z',
      scoringRules: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
    });
    if (!result.success) {
      throw new Error(JSON.stringify(result.error.issues));
    }
    expect(result.success).toBe(true);
  });

  it('projects a tie with rubbers won kept apart from games won (Phase 12.5)', () => {
    const tie = {
      id: 'tie-1', categoryId: 'c1', stageId: 's1', groupId: 'g1', bracketSlotId: null,
      roundNumber: 1, roundLabel: 'Putaran 1', homeTeamId: 't1', awayTeamId: 't2', courtId: null,
      scheduledAt: null, status: 'COMPLETED', resultType: 'NORMAL', winnerTeamId: 't1',
      homeSetsWon: 0, awaySetsWon: 0, revision: 3,
      kind: 'TIE', parentMatchId: null, rubberNumber: null, rubberDiscipline: null, homeRubbersWon: 2, awayRubbersWon: 1,
    };
    expect(matchSummarySchema.safeParse(tie).success).toBe(true);
    expect(matchSummarySchema.safeParse({ ...tie, kind: 'RUBBER', parentMatchId: 'tie-0', rubberNumber: 2, rubberDiscipline: 'DOUBLES' }).success).toBe(true);
    expect(matchSummarySchema.safeParse({ ...tie, kind: 'PAIR' }).success).toBe(false);
  });

  it('bounds a rubber lineup to one or two players a side (Phase 12.5)', () => {
    expect(setRubberLineupRequestSchema.safeParse({ homePlayerIds: ['p1'], awayPlayerIds: ['p2'] }).success).toBe(true);
    expect(setRubberLineupRequestSchema.safeParse({ homePlayerIds: [], awayPlayerIds: ['p2'] }).success).toBe(false);
    expect(setRubberLineupRequestSchema.safeParse({ homePlayerIds: ['a', 'b', 'c'], awayPlayerIds: ['p2'] }).success).toBe(false);
  });

  it('requires display context on scorer match projections', () => {
    const summary = {
      id: 'm1', categoryId: 'c1', stageId: 's1', groupId: null, bracketSlotId: null,
      roundNumber: 1, roundLabel: 'Final', homeTeamId: 't1', awayTeamId: 't2', courtId: 'court-1',
      scheduledAt: null, status: 'SCHEDULED', resultType: null, winnerTeamId: null,
      homeSetsWon: 0, awaySetsWon: 0, revision: 0, ...SINGLE_MATCH,
      context: {
        tournament: { id: 'event-1', name: 'City Open', slug: 'city-open' },
        category: { id: 'c1', name: 'Open Singles', code: 'OS' },
        court: { id: 'court-1', name: 'Court 1' },
        homeTeam: { id: 't1', displayName: 'Alpha' },
        awayTeam: { id: 't2', displayName: 'Bravo' },
        tie: null,
        lineup: null,
      },
    };
    expect(scorerMatchSummarySchema.safeParse(summary).success).toBe(true);
    expect(scorerMatchSummarySchema.safeParse({ ...summary, context: undefined }).success).toBe(false);
    expect(scorerMatchSchema.safeParse({
      ...summary, sets: [], walkoverAgainstTeamId: null, retiredTeamId: null, homeLineup: null, awayLineup: null,
      startedAt: null, completedAt: null, scoringRules: DEFAULT_EXAMPLE_CONFIGURATION.scoring,
    }).success).toBe(true);
  });

  it('validates auto-schedule boundaries', () => {
    const base = {
      startAt: '2026-09-20T08:00:00.000Z',
      matchDurationMinutes: 30,
      courtIds: ['court-1'],
    };
    expect(autoScheduleRequestSchema.safeParse(base).success).toBe(true);
    expect(
      autoScheduleRequestSchema.safeParse({ ...base, matchDurationMinutes: 0 }).success,
    ).toBe(false);
    expect(autoScheduleRequestSchema.safeParse({ ...base, courtIds: [] }).success).toBe(false);
  });
});

describe('standings contract', () => {
  const row = {
    teamId: 't1',
    rank: 1,
    played: 3,
    wins: 2,
    losses: 1,
    setsWon: 5,
    setsLost: 2,
    setDifference: 3,
    pointsFor: 142,
    pointsAgainst: 114,
    pointDifference: 28,
    matchPoints: 2,
    walkoversAgainst: 0,
    isTied: false,
    tieGroupId: null,
    qualificationStatus: 'QUALIFIED',
    teamStatus: 'ACTIVE',
  };

  it('accepts a well-formed row', () => {
    expect(standingsRowSchema.safeParse(row).success).toBe(true);
  });

  it('allows negative differences', () => {
    expect(
      standingsRowSchema.safeParse({ ...row, setDifference: -5, pointDifference: -39 }).success,
    ).toBe(true);
  });

  it('rejects negative counting fields', () => {
    expect(standingsRowSchema.safeParse({ ...row, wins: -1 }).success).toBe(false);
    expect(standingsRowSchema.safeParse({ ...row, played: -1 }).success).toBe(false);
  });

  it('rejects rank zero', () => {
    expect(standingsRowSchema.safeParse({ ...row, rank: 0 }).success).toBe(false);
  });

  it('accepts a table carrying an unresolved tie', () => {
    const result = standingsTableSchema.safeParse({
      groupId: 'g1',
      groupName: 'A',
      rows: [{ ...row, isTied: true, tieGroupId: 'tie:t1|t2', qualificationStatus: 'TIE_UNRESOLVED' }],
      unresolvedTies: [
        { tieGroupId: 'tie:t1|t2', teamIds: ['t1', 't2'], rank: 1, blocksQualification: true },
      ],
      isComplete: true,
    });
    expect(result.success).toBe(true);
  });

  it('rejects an unresolved tie naming fewer than two teams', () => {
    expect(
      standingsTableSchema.safeParse({
        groupId: 'g1',
        groupName: 'A',
        rows: [],
        unresolvedTies: [
          { tieGroupId: 'tie:t1', teamIds: ['t1'], rank: 1, blocksQualification: false },
        ],
        isComplete: true,
      }).success,
    ).toBe(false);
  });

  describe('tie-break decision', () => {
    const valid = {
      tieGroupId: 'tie:t1|t2|t3',
      orderedTeamIds: ['t3', 't1', 't2'],
      method: 'DRAWN_LOT',
      reason: 'Lots drawn at the venue, witnessed by the referee',
    };

    it('accepts a well-formed decision', () => {
      expect(recordTieBreakRequestSchema.safeParse(valid).success).toBe(true);
    });

    it('rejects a duplicated team in the ordering', () => {
      expect(
        recordTieBreakRequestSchema.safeParse({ ...valid, orderedTeamIds: ['t1', 't1'] })
          .success,
      ).toBe(false);
    });

    it('rejects an ordering of fewer than two teams', () => {
      expect(
        recordTieBreakRequestSchema.safeParse({ ...valid, orderedTeamIds: ['t1'] }).success,
      ).toBe(false);
    });

    it('rejects an unknown method', () => {
      expect(
        recordTieBreakRequestSchema.safeParse({ ...valid, method: 'COIN_TOSS' }).success,
      ).toBe(false);
    });

    it('requires a reason', () => {
      const { reason: _reason, ...withoutReason } = valid;
      expect(recordTieBreakRequestSchema.safeParse(withoutReason).success).toBe(false);
    });
  });
});

describe('qualification contract', () => {
  it('accepts a resolved result', () => {
    const result = qualificationResultSchema.safeParse({
      status: 'RESOLVED',
      qualifiers: [
        { teamId: 't1', groupId: 'g1', groupRank: 1, seed: 1, viaBestThird: false },
        { teamId: 't2', groupId: 'g2', groupRank: 1, seed: 2, viaBestThird: false },
      ],
      warnings: [],
    });
    expect(result.success).toBe(true);
  });

  it('accepts a resolved result carrying a seed-order warning', () => {
    const result = qualificationResultSchema.safeParse({
      status: 'RESOLVED',
      qualifiers: [
        { teamId: 't1', groupId: 'g1', groupRank: 1, seed: 1, viaBestThird: false },
        { teamId: 't2', groupId: 'g2', groupRank: 1, seed: 2, viaBestThird: true },
      ],
      warnings: [
        {
          code: 'SEED_ORDER_TIE',
          message: 'Teams at rank 1 could not be separated; seed order falls back to group order',
          details: { rank: 1, teamIds: ['t1', 't2'] },
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('rejects a resolved result with fewer than two qualifiers', () => {
    expect(
      qualificationResultSchema.safeParse({
        status: 'RESOLVED',
        qualifiers: [{ teamId: 't1', groupId: 'g1', groupRank: 1, seed: 1, viaBestThird: false }],
        warnings: [],
      }).success,
    ).toBe(false);
  });

  it('accepts a blocked result naming the tied teams', () => {
    const result = qualificationResultSchema.safeParse({
      status: 'BLOCKED',
      reason: 'UNRESOLVED_TIE_BLOCKS_QUALIFICATION',
      message: 'An unresolved tie in group A spans the qualification cut-off',
      blockedBy: { groupId: 'g1', tieGroupId: 'tie:t1|t2|t3', teamIds: ['t1', 't2', 't3'] },
    });
    expect(result.success).toBe(true);
  });

  it('rejects a blocked reason that is not a domain error code', () => {
    expect(
      qualificationResultSchema.safeParse({
        status: 'BLOCKED',
        reason: 'BECAUSE_I_SAID_SO',
        message: 'nope',
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown status discriminant', () => {
    expect(
      qualificationResultSchema.safeParse({ status: 'MAYBE', qualifiers: [], warnings: [] })
        .success,
    ).toBe(false);
  });
});

describe('bracket contract', () => {
  it('accepts the champion slot, which feeds nowhere', () => {
    const result = bracketSlotSchema.safeParse({
      id: 'r4s1',
      roundNumber: 4,
      slotIndex: 1,
      section: 'MAIN',
      teamId: 't1',
      sourceType: 'WINNER_OF',
      sourceRef: { advancedFromSlotId: 'r3s1' },
      feedsIntoSlotId: null,
      isBye: false,
      seedNumber: null,
    });
    expect(result.success).toBe(true);
  });

  it('accepts a bye slot with no team', () => {
    expect(
      bracketSlotSchema.safeParse({
        id: 'r1s2',
        roundNumber: 1,
        slotIndex: 2,
        section: 'MAIN',
        teamId: null,
        sourceType: 'BYE',
        sourceRef: null,
        feedsIntoSlotId: 'r2s1',
        isBye: true,
        seedNumber: null,
      }).success,
    ).toBe(true);
  });

  it('accepts a third-place slot fed by a losing semi-finalist', () => {
    expect(
      bracketSlotSchema.safeParse({
        id: 'tp-s1',
        roundNumber: 3,
        slotIndex: 1,
        section: 'THIRD_PLACE',
        teamId: 't3',
        sourceType: 'LOSER_OF',
        sourceRef: { feedsFromRound: 2, feedsFromSlotIndex: 1 },
        feedsIntoSlotId: null,
        isBye: false,
        seedNumber: null,
      }).success,
    ).toBe(true);
  });

  it('rejects an unknown source type', () => {
    expect(
      bracketSlotSchema.safeParse({
        id: 'r1s1',
        roundNumber: 1,
        slotIndex: 1,
        section: 'MAIN',
        teamId: null,
        sourceType: 'MAGIC',
        sourceRef: null,
        feedsIntoSlotId: null,
        isBye: false,
        seedNumber: null,
      }).success,
    ).toBe(false);
  });

  it('accepts a bracket generation request', () => {
    expect(generateBracketRequestSchema.safeParse({}).success).toBe(true);
    expect(
      generateBracketRequestSchema.safeParse({ seedingStrategy: 'CROSS_GROUP' }).success,
    ).toBe(true);
    expect(
      generateBracketRequestSchema.safeParse({ seedingStrategy: 'MADE_UP' }).success,
    ).toBe(false);
  });

  it('accepts a manual slot placement map', () => {
    expect(
      generateBracketRequestSchema.safeParse({
        seedingStrategy: 'MANUAL',
        manualPlacement: { '1': 't1', '2': 't2' },
      }).success,
    ).toBe(true);
  });
});
