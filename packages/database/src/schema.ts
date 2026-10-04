import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow();

export const tournamentStatusEnum = pgEnum('tournament_status', [
  'DRAFT',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);
export const categoryStatusEnum = pgEnum('category_status', [
  'DRAFT',
  'REGISTRATION',
  'DRAW_COMPLETE',
  'GROUP_STAGE',
  'KNOCKOUT_STAGE',
  'COMPLETED',
]);
export const disciplineEnum = pgEnum('discipline', ['SINGLES', 'DOUBLES']);
export const tournamentFormatEnum = pgEnum('tournament_format', [
  'GROUP_KNOCKOUT',
  'SINGLE_ELIMINATION',
]);
export const stageTypeEnum = pgEnum('stage_type', ['GROUP', 'KNOCKOUT']);
export const stageStatusEnum = pgEnum('stage_status', ['PENDING', 'ACTIVE', 'COMPLETED']);
export const groupStatusEnum = pgEnum('group_status', ['PENDING', 'IN_PROGRESS', 'COMPLETED']);
export const registrationStatusEnum = pgEnum('registration_status', [
  'PENDING',
  'CONFIRMED',
  'WAITLISTED',
  'REJECTED',
  'CANCELLED',
]);
export const paymentStatusEnum = pgEnum('payment_status', ['UNPAID', 'PAID', 'WAIVED']);
export const teamStatusEnum = pgEnum('team_status', ['ACTIVE', 'WITHDRAWN', 'DISQUALIFIED']);
export const matchStatusEnum = pgEnum('match_status', [
  'SCHEDULED',
  'READY',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);
export const matchResultTypeEnum = pgEnum('match_result_type', [
  'NORMAL',
  'WALKOVER',
  'RETIREMENT',
  'DISQUALIFICATION',
  'NO_RESULT',
]);
export const setStatusEnum = pgEnum('set_status', ['IN_PROGRESS', 'COMPLETED']);
export const courtStatusEnum = pgEnum('court_status', ['AVAILABLE', 'IN_USE', 'UNAVAILABLE']);
/**
 * Community roles (multi-community migration). Not the same set as the old, removed
 * `user_role` — a `User` carries no role of its own; this is scoped per
 * `community_memberships` row, so one user can hold different roles in different
 * communities. `OWNER` is never grantable through an invitation (see
 * `community_invitations` below) — only through community creation.
 */
export const communityRoleEnum = pgEnum('community_role', ['OWNER', 'ADMIN', 'MEMBER']);
export const invitationStatusEnum = pgEnum('invitation_status', ['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED']);
export const slotSourceTypeEnum = pgEnum('slot_source_type', [
  'QUALIFIER',
  'BYE',
  'WINNER_OF',
  'LOSER_OF',
]);
export const assignmentMethodEnum = pgEnum('assignment_method', [
  'RANDOM',
  'SEEDED',
  'MANUAL',
  'REPLACEMENT',
]);
export const bracketSectionEnum = pgEnum('bracket_section', ['MAIN', 'THIRD_PLACE']);
export const sideEnum = pgEnum('side', ['HOME', 'AWAY']);
export const qualificationStatusEnum = pgEnum('qualification_status', [
  'QUALIFIED',
  'ELIMINATED',
  'UNDECIDED',
  'TIE_UNRESOLVED',
]);
export const tieBreakMethodEnum = pgEnum('tie_break_method', [
  'DRAWN_LOT',
  'COMMITTEE_DECISION',
  'PLAYOFF_RESULT',
]);

/**
 * `User` is identity only — no role, no privilege. Authority is granted per community
 * via `community_memberships` and per tournament/match/court via `scorer_assignments`.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true, mode: 'string' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex('uniq_users_email_ci').on(sql`lower(${table.email})`)],
);

/** The tenant boundary. Everything else in the ownership graph belongs to exactly one. */
export const communities = pgTable(
  'communities',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [unique('uniq_communities_slug').on(table.slug)],
);

/**
 * A user's role within one community. `UNIQUE(community_id, user_id)` is the whole
 * authorization model's foundation: a user has at most one role per community, and
 * every tenant-scoped permission check is a lookup against this row.
 */
export const communityMemberships = pgTable(
  'community_memberships',
  {
    id: uuid('id').primaryKey(),
    communityId: uuid('community_id').notNull().references(() => communities.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: communityRoleEnum('role').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('uniq_community_memberships_scope').on(table.communityId, table.userId),
    index('idx_community_memberships_user').on(table.userId),
  ],
);

/**
 * A pending offer of community membership by email. Accepting one is how a user who
 * is not yet a member becomes one, at the invited role — never a role the acceptor
 * chooses. Only `ADMIN`/`MEMBER` are invitable (see `invitableRoleSchema`); `OWNER` is
 * granted only by community creation. The application enforces the invitable-role
 * subset (Postgres compares enum values as text, so a `CHECK` works directly on the
 * `community_role` column without a second enum type).
 */
export const communityInvitations = pgTable(
  'community_invitations',
  {
    id: uuid('id').primaryKey(),
    communityId: uuid('community_id').notNull().references(() => communities.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: communityRoleEnum('role').notNull(),
    status: invitationStatusEnum('status').notNull().default('PENDING'),
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
    acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'string' }),
    createdAt: createdAt(),
  },
  (table) => [
    unique('uniq_community_invitations_token_hash').on(table.tokenHash),
    check('chk_community_invitations_role', sql`${table.role} <> 'OWNER'`),
    check('chk_community_invitations_accepted_state', sql`(${table.status} <> 'ACCEPTED') or (${table.acceptedAt} is not null and ${table.acceptedBy} is not null)`),
    // Only one live (pending, unexpired) invitation per community/email at a time —
    // re-inviting after expiry or revocation is allowed, silently double-inviting isn't.
    uniqueIndex('uniq_community_invitations_pending').on(sql`${table.communityId}, lower(${table.email})`).where(sql`${table.status} = 'PENDING'`),
    index('idx_community_invitations_community').on(table.communityId, table.status),
  ],
);

export const tournaments = pgTable(
  'tournaments',
  {
    id: uuid('id').primaryKey(),
    // The tenant root: every descendant (category, team, stage, match, court, ...)
    // derives its community transitively through this column rather than carrying its
    // own — see docs/database/database-design.md §"Multi-community" for why that is
    // safe here (every child already composite-FK-chains up to a single tournament).
    // The tenant root: every descendant (category, team, stage, match, court, ...)
    // derives its community transitively through this column rather than carrying its
    // own — see docs/database/database-design.md §"Multi-community" for why that is
    // safe here (every child already composite-FK-chains up to a single tournament).
    communityId: uuid('community_id').notNull().references(() => communities.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    status: tournamentStatusEnum('status').notNull().default('DRAFT'),
    startDate: date('start_date', { mode: 'string' }),
    endDate: date('end_date', { mode: 'string' }),
    venue: text('venue'),
    organizerName: text('organizer_name'),
    timezone: text('timezone').notNull().default('Asia/Jakarta'),
    drawSeed: bigint('draw_seed', { mode: 'number' }).notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'string' }),
    hasBeenReopened: boolean('has_been_reopened').notNull().default(false),
    /** Estimated length of one match: how long a scheduled match occupies its court. */
    matchDurationMinutes: integer('match_duration_minutes').notNull().default(30),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // Slugs stay globally unique, not per-community: the public tournament URL
    // (`/tournaments/:slug`) carries no community segment, so two communities cannot
    // share one without breaking that route.
    unique('uniq_tournaments_slug').on(table.slug),
    check('chk_tournament_dates', sql`${table.endDate} is null or ${table.startDate} is null or ${table.endDate} >= ${table.startDate}`),
    index('idx_tournaments_status').on(table.status),
    index('idx_tournaments_start_date').on(table.startDate),
    index('idx_tournaments_community').on(table.communityId),
  ],
);

export const tournamentCategories = pgTable(
  'tournament_categories',
  {
    id: uuid('id').primaryKey(),
    tournamentId: uuid('tournament_id').notNull().references(() => tournaments.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    discipline: disciplineEnum('discipline').notNull(),
    format: tournamentFormatEnum('format').notNull(),
    status: categoryStatusEnum('status').notNull().default('DRAFT'),
    minTeams: integer('min_teams').notNull().default(2),
    maxTeams: integer('max_teams'),
    displayOrder: integer('display_order').notNull().default(0),
    /** False until an organiser picks the format; categories imported from TMS start unchosen. */
    formatChosen: boolean('format_chosen').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('uniq_categories_tournament_code').on(table.tournamentId, table.code),
    unique('uniq_categories_id_tournament').on(table.id, table.tournamentId),
    check('chk_categories_min_teams', sql`${table.minTeams} >= 2`),
    check('chk_categories_max_teams', sql`${table.maxTeams} is null or ${table.maxTeams} >= ${table.minTeams}`),
    index('idx_categories_tournament').on(table.tournamentId),
  ],
);

export const tournamentConfigurations = pgTable(
  'tournament_configurations',
  {
    id: uuid('id').primaryKey(),
    tournamentId: uuid('tournament_id').notNull().references(() => tournaments.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id'),
    version: integer('version').notNull(),
    isCurrent: boolean('is_current').notNull().default(true),
    format: tournamentFormatEnum('format').notNull(),
    groupStage: jsonb('group_stage').notNull(),
    qualification: jsonb('qualification').notNull(),
    knockout: jsonb('knockout').notNull(),
    scoring: jsonb('scoring').notNull(),
    standings: jsonb('standings').notNull(),
    draw: jsonb('draw').notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'string' }),
    supersededAt: timestamp('superseded_at', { withTimezone: true, mode: 'string' }),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'fk_configurations_category_owner',
      columns: [table.categoryId, table.tournamentId],
      foreignColumns: [tournamentCategories.id, tournamentCategories.tournamentId],
    }).onDelete('cascade'),
    check('chk_configurations_version', sql`${table.version} >= 1`),
    check('chk_configurations_current_state', sql`(${table.isCurrent} and ${table.supersededAt} is null) or (not ${table.isCurrent} and ${table.supersededAt} is not null)`),
    check('chk_configurations_group_stage_json', sql`jsonb_typeof(${table.groupStage}) = 'object'`),
    check('chk_configurations_qualification_json', sql`jsonb_typeof(${table.qualification}) = 'object'`),
    check('chk_configurations_knockout_json', sql`jsonb_typeof(${table.knockout}) = 'object'`),
    check('chk_configurations_scoring_json', sql`jsonb_typeof(${table.scoring}) = 'object'`),
    check('chk_configurations_standings_json', sql`jsonb_typeof(${table.standings}) = 'object'`),
    check('chk_configurations_draw_json', sql`jsonb_typeof(${table.draw}) = 'object'`),
    uniqueIndex('uniq_config_default_version').on(table.tournamentId, table.version).where(sql`${table.categoryId} is null`),
    uniqueIndex('uniq_config_category_version').on(table.categoryId, table.version).where(sql`${table.categoryId} is not null`),
    uniqueIndex('uniq_config_current_default').on(table.tournamentId).where(sql`${table.categoryId} is null and ${table.isCurrent}`),
    uniqueIndex('uniq_config_current_category').on(table.categoryId).where(sql`${table.categoryId} is not null and ${table.isCurrent}`),
    index('idx_configs_category').on(table.categoryId),
  ],
);

/**
 * A global master badminton identity (player directory, migration 0007). Any
 * community may search for and register any non-archived player; tournament
 * participation is never gated on who created the row.
 *
 * Only shared identity lives here. Community-private data lives in
 * `community_player_profiles`, club membership in `player_affiliations`, and the right
 * to edit these shared fields in `player_stewardships`.
 *
 * `originCommunityId` (SQL `community_id`) is provenance only — which community first
 * created the player. It grants nothing, and deleting that community leaves the player
 * in place (`SET NULL`).
 *
 * The `legacy*` columns are the pre-directory, community-owned fields. They are
 * retained unchanged during cutover so a previous application version can still read
 * them, are never read or written by the directory code, and are dropped by a later
 * contract migration. Their values were copied into the origin community's private
 * profile (and `legacyClubName` is shown only as an unverified fallback club label).
 */
export const players = pgTable(
  'players',
  {
    id: uuid('id').primaryKey(),
    originCommunityId: uuid('community_id').references(() => communities.id, { onDelete: 'set null' }),
    fullName: text('full_name').notNull(),
    displayName: text('display_name'),
    gradeLabel: text('grade_label'),
    gradeScheme: text('grade_scheme'),
    city: text('city'),
    country: text('country'),
    legacyGender: text('gender'),
    legacyBirthDate: date('birth_date', { mode: 'string' }),
    legacyClubName: text('club'),
    legacyContactEmail: text('contact_email'),
    legacyContactPhone: text('contact_phone'),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'string' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check('chk_players_gender', sql`${table.legacyGender} is null or ${table.legacyGender} in ('MALE', 'FEMALE', 'OTHER')`),
    index('idx_players_name').on(sql`lower(${table.fullName})`),
    index('idx_players_club').on(table.legacyClubName),
    index('idx_players_community').on(table.originCommunityId),
  ],
);

/**
 * Global club / badminton organisation master data. Independent of `communities`: a
 * club needs no organiser account, and a community (a tournament organiser) is never
 * implicitly a club. Names are deliberately not unique — two real clubs can share a
 * name, and merging on name equality is exactly what the directory must not do.
 */
export const clubs = pgTable(
  'clubs',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city'),
    createdByCommunityId: uuid('created_by_community_id').references(() => communities.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check('chk_clubs_name', sql`length(btrim(${table.name})) > 0`),
    index('idx_clubs_name').on(sql`lower(${table.name})`),
  ],
);

/**
 * A player's club membership over time. No current row means "independent". At most
 * one *current* primary affiliation per player; ending an affiliation keeps it as
 * history. Never inferred from the acting community.
 */
export const playerAffiliations = pgTable(
  'player_affiliations',
  {
    id: uuid('id').primaryKey(),
    playerId: uuid('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
    clubId: uuid('club_id').notNull().references(() => clubs.id, { onDelete: 'restrict' }),
    isPrimary: boolean('is_primary').notNull().default(true),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true, mode: 'string' }),
    recordedByCommunityId: uuid('recorded_by_community_id').references(() => communities.id, { onDelete: 'set null' }),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [
    check('chk_player_affiliations_period', sql`${table.endedAt} is null or ${table.endedAt} >= ${table.startedAt}`),
    uniqueIndex('uniq_player_affiliations_current_primary').on(table.playerId).where(sql`${table.isPrimary} and ${table.endedAt} is null`),
    uniqueIndex('uniq_player_affiliations_current_club').on(table.playerId, table.clubId).where(sql`${table.endedAt} is null`),
    index('idx_player_affiliations_club').on(table.clubId),
  ],
);

/**
 * The explicit right of a community to maintain a player's *shared* identity fields and
 * affiliations. Granted to the creating community; never granted by registering,
 * selecting, affiliating, or keeping a private profile.
 */
export const playerStewardships = pgTable(
  'player_stewardships',
  {
    id: uuid('id').primaryKey(),
    communityId: uuid('community_id').notNull().references(() => communities.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
    grantReason: text('grant_reason').notNull(),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: timestamp('granted_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    unique('uniq_player_stewardships_scope').on(table.communityId, table.playerId),
    check('chk_player_stewardships_reason', sql`${table.grantReason} in ('CREATED', 'BACKFILL_PROVENANCE')`),
    index('idx_player_stewardships_player').on(table.playerId),
  ],
);

/**
 * What one community privately knows about a global player. Readable and writable only
 * by OWNER/ADMIN of exactly `communityId`; never copied to another community, not even
 * one that registers the player.
 */
export const communityPlayerProfiles = pgTable(
  'community_player_profiles',
  {
    id: uuid('id').primaryKey(),
    communityId: uuid('community_id').notNull().references(() => communities.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    birthDate: date('birth_date', { mode: 'string' }),
    gender: text('gender'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('uniq_community_player_profiles_scope').on(table.communityId, table.playerId),
    check('chk_community_player_profiles_gender', sql`${table.gender} is null or ${table.gender} in ('MALE', 'FEMALE', 'OTHER')`),
    index('idx_community_player_profiles_player').on(table.playerId),
  ],
);

export const teams = pgTable(
  'teams',
  {
    id: uuid('id').primaryKey(),
    categoryId: uuid('category_id').notNull().references(() => tournamentCategories.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    seed: integer('seed'),
    status: teamStatusEnum('status').notNull().default('ACTIVE'),
    clubName: text('club_name'),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true, mode: 'string' }),
    withdrawalReason: text('withdrawal_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('uniq_teams_id_category').on(table.id, table.categoryId),
    uniqueIndex('uniq_teams_category_seed').on(table.categoryId, table.seed).where(sql`${table.seed} is not null`),
    check('chk_teams_seed', sql`${table.seed} is null or ${table.seed} >= 1`),
    check('chk_teams_withdrawn_at', sql`${table.status} <> 'WITHDRAWN' or ${table.withdrawnAt} is not null`),
    index('idx_teams_category').on(table.categoryId),
    index('idx_teams_category_status').on(table.categoryId, table.status),
  ],
);

export const registrations = pgTable(
  'registrations',
  {
    id: uuid('id').primaryKey(),
    categoryId: uuid('category_id').notNull().references(() => tournamentCategories.id, { onDelete: 'cascade' }),
    status: registrationStatusEnum('status').notNull().default('PENDING'),
    playerOneId: uuid('player_one_id').notNull().references(() => players.id, { onDelete: 'restrict' }),
    playerTwoId: uuid('player_two_id').references(() => players.id, { onDelete: 'restrict' }),
    teamId: uuid('team_id'),
    paymentStatus: paymentStatusEnum('payment_status').notNull().default('UNPAID'),
    notes: text('notes'),
    // Event-time shared identity of each player, captured on submission and never
    // silently refreshed from the master player (see `RegistrationPlayerSnapshot`).
    // Nullable only for rows written before migration 0008 backfilled them.
    playerOneSnapshot: jsonb('player_one_snapshot'),
    playerTwoSnapshot: jsonb('player_two_snapshot'),
    submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    foreignKey({
      name: 'fk_registrations_team_category',
      columns: [table.teamId, table.categoryId],
      foreignColumns: [teams.id, teams.categoryId],
    }).onDelete('restrict'),
    uniqueIndex('uniq_registrations_team').on(table.teamId).where(sql`${table.teamId} is not null`),
    check('chk_registrations_players_distinct', sql`${table.playerTwoId} is null or ${table.playerOneId} <> ${table.playerTwoId}`),
    check('chk_registrations_confirmed_team', sql`${table.status} <> 'CONFIRMED' or ${table.teamId} is not null`),
    check('chk_registrations_player_one_snapshot', sql`${table.playerOneSnapshot} is null or jsonb_typeof(${table.playerOneSnapshot}) = 'object'`),
    check('chk_registrations_player_two_snapshot', sql`${table.playerTwoSnapshot} is null or jsonb_typeof(${table.playerTwoSnapshot}) = 'object'`),
    index('idx_registrations_category_status').on(table.categoryId, table.status),
    index('idx_registrations_player_one').on(table.playerOneId),
    index('idx_registrations_player_two').on(table.playerTwoId),
  ],
);

export const teamMembers = pgTable(
  'team_members',
  {
    id: uuid('id').primaryKey(),
    teamId: uuid('team_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    playerId: uuid('player_id').notNull().references(() => players.id, { onDelete: 'restrict' }),
    position: smallint('position').notNull(),
    // Frozen copy of the registration snapshot taken in the confirmation transaction,
    // so historical results keep the event-time name/grade/club.
    snapshot: jsonb('snapshot'),
  },
  (table) => [
    foreignKey({
      name: 'fk_team_members_team_category',
      columns: [table.teamId, table.categoryId],
      foreignColumns: [teams.id, teams.categoryId],
    }).onDelete('cascade'),
    unique('uniq_team_members_position').on(table.teamId, table.position),
    unique('uniq_team_members_player').on(table.teamId, table.playerId),
    unique('uniq_team_members_category_player').on(table.categoryId, table.playerId),
    check('chk_team_members_position', sql`${table.position} in (1, 2)`),
    check('chk_team_members_snapshot', sql`${table.snapshot} is null or jsonb_typeof(${table.snapshot}) = 'object'`),
    index('idx_team_members_player').on(table.playerId),
  ],
);

export const stages = pgTable(
  'stages',
  {
    id: uuid('id').primaryKey(),
    categoryId: uuid('category_id').notNull().references(() => tournamentCategories.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    name: text('name').notNull(),
    type: stageTypeEnum('type').notNull(),
    status: stageStatusEnum('status').notNull().default('PENDING'),
    configSnapshot: jsonb('config_snapshot'),
    activatedAt: timestamp('activated_at', { withTimezone: true, mode: 'string' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('uniq_stages_id_category').on(table.id, table.categoryId),
    unique('uniq_stages_category_sequence').on(table.categoryId, table.sequence),
    check('chk_stages_sequence', sql`${table.sequence} >= 1`),
    check('chk_stages_snapshot', sql`${table.status} = 'PENDING' or ${table.configSnapshot} is not null`),
    index('idx_stages_category').on(table.categoryId, table.sequence),
  ],
);

export const groups = pgTable(
  'groups',
  {
    id: uuid('id').primaryKey(),
    stageId: uuid('stage_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    name: text('name').notNull(),
    displayOrder: integer('display_order').notNull(),
    status: groupStatusEnum('status').notNull().default('PENDING'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'fk_groups_stage_category',
      columns: [table.stageId, table.categoryId],
      foreignColumns: [stages.id, stages.categoryId],
    }).onDelete('cascade'),
    unique('uniq_groups_id_category').on(table.id, table.categoryId),
    unique('uniq_groups_id_stage_category').on(table.id, table.stageId, table.categoryId),
    unique('uniq_groups_stage_name').on(table.stageId, table.name),
    unique('uniq_groups_stage_order').on(table.stageId, table.displayOrder),
    index('idx_groups_stage').on(table.stageId),
  ],
);

export const groupMemberships = pgTable(
  'group_memberships',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id').notNull(),
    teamId: uuid('team_id').notNull(),
    stageId: uuid('stage_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    position: integer('position').notNull(),
    assignmentMethod: assignmentMethodEnum('assignment_method').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    assignedBy: uuid('assigned_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    foreignKey({
      name: 'fk_memberships_group_owner',
      columns: [table.groupId, table.stageId, table.categoryId],
      foreignColumns: [groups.id, groups.stageId, groups.categoryId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_memberships_team_category',
      columns: [table.teamId, table.categoryId],
      foreignColumns: [teams.id, teams.categoryId],
    }).onDelete('restrict'),
    unique('uniq_memberships_group_position').on(table.groupId, table.position),
    unique('uniq_memberships_group_team').on(table.groupId, table.teamId),
    unique('uniq_memberships_stage_team').on(table.stageId, table.teamId),
    check('chk_memberships_position', sql`${table.position} >= 1`),
    index('idx_memberships_team').on(table.teamId),
  ],
);

export const courts = pgTable(
  'courts',
  {
    id: uuid('id').primaryKey(),
    tournamentId: uuid('tournament_id').notNull().references(() => tournaments.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    displayOrder: integer('display_order').notNull().default(0),
    status: courtStatusEnum('status').notNull().default('AVAILABLE'),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'string' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('uniq_courts_tournament_name').on(table.tournamentId, table.name),
    unique('uniq_courts_id_tournament').on(table.id, table.tournamentId),
  ],
);

export const brackets = pgTable(
  'brackets',
  {
    id: uuid('id').primaryKey(),
    stageId: uuid('stage_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    size: integer('size').notNull(),
    roundCount: integer('round_count').notNull(),
    seedingStrategy: text('seeding_strategy').notNull(),
    thirdPlaceMatch: boolean('third_place_match').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'fk_brackets_stage_category',
      columns: [table.stageId, table.categoryId],
      foreignColumns: [stages.id, stages.categoryId],
    }).onDelete('cascade'),
    unique('uniq_brackets_stage').on(table.stageId),
    unique('uniq_brackets_id_category').on(table.id, table.categoryId),
    check('chk_brackets_size', sql`${table.size} >= 2 and (${table.size} & (${table.size} - 1)) = 0`),
    check('chk_brackets_round_count', sql`${table.roundCount} >= 1`),
  ],
);

export const bracketRounds = pgTable(
  'bracket_rounds',
  {
    id: uuid('id').primaryKey(),
    bracketId: uuid('bracket_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    roundNumber: integer('round_number').notNull(),
    name: text('name').notNull(),
    section: bracketSectionEnum('section').notNull(),
    slotCount: integer('slot_count').notNull(),
    hasMatches: boolean('has_matches').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'fk_bracket_rounds_bracket_category',
      columns: [table.bracketId, table.categoryId],
      foreignColumns: [brackets.id, brackets.categoryId],
    }).onDelete('cascade'),
    unique('uniq_bracket_rounds_id_owner').on(table.id, table.bracketId, table.categoryId),
    unique('uniq_bracket_rounds_section_number').on(table.bracketId, table.section, table.roundNumber),
    check('chk_bracket_rounds_number', sql`${table.roundNumber} >= 1`),
    check('chk_bracket_rounds_slot_count', sql`${table.slotCount} >= 1`),
  ],
);

export const bracketSlots = pgTable(
  'bracket_slots',
  {
    id: uuid('id').primaryKey(),
    bracketId: uuid('bracket_id').notNull(),
    roundId: uuid('round_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    structuralKey: text('structural_key').notNull(),
    slotIndex: integer('slot_index').notNull(),
    teamId: uuid('team_id'),
    sourceType: slotSourceTypeEnum('source_type').notNull(),
    sourceRef: jsonb('source_ref'),
    feedsIntoSlotId: uuid('feeds_into_slot_id').references(
      (): AnyPgColumn => bracketSlots.id,
      { onDelete: 'restrict' },
    ),
    isBye: boolean('is_bye').notNull().default(false),
    seedNumber: integer('seed_number'),
  },
  (table) => [
    foreignKey({
      name: 'fk_bracket_slots_round_owner',
      columns: [table.roundId, table.bracketId, table.categoryId],
      foreignColumns: [bracketRounds.id, bracketRounds.bracketId, bracketRounds.categoryId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_bracket_slots_team_category',
      columns: [table.teamId, table.categoryId],
      foreignColumns: [teams.id, teams.categoryId],
    }).onDelete('restrict'),
    unique('uniq_bracket_slots_id_owner').on(table.id, table.bracketId, table.categoryId),
    unique('uniq_bracket_slots_structural_key').on(table.bracketId, table.structuralKey),
    unique('uniq_bracket_slots_round_index').on(table.bracketId, table.roundId, table.slotIndex),
    check('chk_bracket_slots_bye', sql`not ${table.isBye} or ${table.teamId} is null`),
    check('chk_bracket_slots_index', sql`${table.slotIndex} >= 1`),
    check('chk_bracket_slots_seed', sql`${table.seedNumber} is null or ${table.seedNumber} >= 1`),
    index('idx_slots_bracket_round').on(table.bracketId, table.roundId, table.slotIndex),
    index('idx_slots_feeds_into').on(table.feedsIntoSlotId),
    index('idx_slots_team').on(table.teamId),
  ],
);

export const matches = pgTable(
  'matches',
  {
    id: uuid('id').primaryKey(),
    tournamentId: uuid('tournament_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    stageId: uuid('stage_id').notNull(),
    groupId: uuid('group_id'),
    bracketId: uuid('bracket_id'),
    bracketSlotId: uuid('bracket_slot_id'),
    roundNumber: integer('round_number').notNull(),
    roundLabel: text('round_label').notNull(),
    matchNumber: integer('match_number').notNull(),
    homeTeamId: uuid('home_team_id'),
    awayTeamId: uuid('away_team_id'),
    courtId: uuid('court_id'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true, mode: 'string' }),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    status: matchStatusEnum('status').notNull().default('SCHEDULED'),
    resultType: matchResultTypeEnum('result_type'),
    winnerTeamId: uuid('winner_team_id'),
    walkoverAgainstTeamId: uuid('walkover_against_team_id'),
    retiredTeamId: uuid('retired_team_id'),
    homeSetsWon: smallint('home_sets_won').notNull().default(0),
    awaySetsWon: smallint('away_sets_won').notNull().default(0),
    scoringRulesSnapshot: jsonb('scoring_rules_snapshot').notNull(),
    assignedScorerId: uuid('assigned_scorer_id').references(() => users.id, { onDelete: 'set null' }),
    revision: integer('revision').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'fk_matches_category_tournament',
      columns: [table.categoryId, table.tournamentId],
      foreignColumns: [tournamentCategories.id, tournamentCategories.tournamentId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_matches_stage_category',
      columns: [table.stageId, table.categoryId],
      foreignColumns: [stages.id, stages.categoryId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_matches_group_owner',
      columns: [table.groupId, table.stageId, table.categoryId],
      foreignColumns: [groups.id, groups.stageId, groups.categoryId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_matches_bracket_slot_owner',
      columns: [table.bracketSlotId, table.bracketId, table.categoryId],
      foreignColumns: [bracketSlots.id, bracketSlots.bracketId, bracketSlots.categoryId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fk_matches_court_tournament',
      columns: [table.courtId, table.tournamentId],
      foreignColumns: [courts.id, courts.tournamentId],
    }).onDelete('restrict'),
    foreignKey({ name: 'fk_matches_home_team', columns: [table.homeTeamId, table.categoryId], foreignColumns: [teams.id, teams.categoryId] }).onDelete('restrict'),
    foreignKey({ name: 'fk_matches_away_team', columns: [table.awayTeamId, table.categoryId], foreignColumns: [teams.id, teams.categoryId] }).onDelete('restrict'),
    foreignKey({ name: 'fk_matches_winner_team', columns: [table.winnerTeamId, table.categoryId], foreignColumns: [teams.id, teams.categoryId] }).onDelete('restrict'),
    foreignKey({ name: 'fk_matches_walkover_team', columns: [table.walkoverAgainstTeamId, table.categoryId], foreignColumns: [teams.id, teams.categoryId] }).onDelete('restrict'),
    foreignKey({ name: 'fk_matches_retired_team', columns: [table.retiredTeamId, table.categoryId], foreignColumns: [teams.id, teams.categoryId] }).onDelete('restrict'),
    check('chk_matches_distinct_teams', sql`${table.homeTeamId} is null or ${table.awayTeamId} is null or ${table.homeTeamId} <> ${table.awayTeamId}`),
    check('chk_matches_winner_competitor', sql`${table.winnerTeamId} is null or (${table.homeTeamId} is not null and ${table.awayTeamId} is not null and (${table.winnerTeamId} = ${table.homeTeamId} or ${table.winnerTeamId} = ${table.awayTeamId}))`),
    check('chk_matches_completed_result', sql`${table.status} <> 'COMPLETED' or ${table.resultType} is not null`),
    check('chk_matches_completed_winner', sql`${table.status} <> 'COMPLETED' or ${table.resultType} = 'NO_RESULT' or ${table.winnerTeamId} is not null`),
    check('chk_matches_walkover_team', sql`${table.resultType} <> 'WALKOVER' or ${table.walkoverAgainstTeamId} is not null`),
    check('chk_matches_retired_team', sql`${table.resultType} not in ('RETIREMENT', 'DISQUALIFICATION') or ${table.retiredTeamId} is not null`),
    check('chk_matches_structure', sql`(${table.groupId} is not null and ${table.bracketId} is null and ${table.bracketSlotId} is null) or (${table.groupId} is null and ${table.bracketId} is not null and ${table.bracketSlotId} is not null)`),
    check('chk_matches_completed_time', sql`${table.completedAt} is null or ${table.startedAt} is null or ${table.completedAt} >= ${table.startedAt}`),
    check('chk_matches_revision', sql`${table.revision} >= 0`),
    check('chk_matches_round_number', sql`${table.roundNumber} >= 1`),
    check('chk_matches_match_number', sql`${table.matchNumber} >= 1`),
    uniqueIndex('uniq_court_in_progress').on(table.courtId).where(sql`${table.status} = 'IN_PROGRESS' and ${table.courtId} is not null`),
    index('idx_matches_category_status').on(table.categoryId, table.status),
    index('idx_matches_stage').on(table.stageId),
    index('idx_matches_group').on(table.groupId),
    index('idx_matches_bracket_slot').on(table.bracketSlotId),
    index('idx_matches_scheduled').on(table.scheduledAt),
    index('idx_matches_court_scheduled').on(table.courtId, table.scheduledAt),
    index('idx_matches_scorer').on(table.assignedScorerId, table.status),
    index('idx_matches_home_team').on(table.homeTeamId),
    index('idx_matches_away_team').on(table.awayTeamId),
    index('idx_matches_live').on(table.categoryId).where(sql`${table.status} = 'IN_PROGRESS'`),
  ],
);

export const matchSets = pgTable(
  'match_sets',
  {
    id: uuid('id').primaryKey(),
    matchId: uuid('match_id').notNull().references(() => matches.id, { onDelete: 'cascade' }),
    setNumber: smallint('set_number').notNull(),
    homeScore: smallint('home_score').notNull().default(0),
    awayScore: smallint('away_score').notNull().default(0),
    status: setStatusEnum('status').notNull().default('IN_PROGRESS'),
    winner: sideEnum('winner'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    unique('uniq_match_sets_number').on(table.matchId, table.setNumber),
    check('chk_match_sets_number', sql`${table.setNumber} >= 1`),
    check('chk_match_sets_scores', sql`${table.homeScore} >= 0 and ${table.awayScore} >= 0`),
    index('idx_match_sets_match').on(table.matchId, table.setNumber),
  ],
);

export const standingsSnapshots = pgTable(
  'standings_snapshots',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id').notNull(),
    teamId: uuid('team_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    rank: integer('rank').notNull(),
    played: integer('played').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    setsWon: integer('sets_won').notNull().default(0),
    setsLost: integer('sets_lost').notNull().default(0),
    pointsFor: integer('points_for').notNull().default(0),
    pointsAgainst: integer('points_against').notNull().default(0),
    matchPoints: integer('match_points').notNull().default(0),
    walkoversAgainst: integer('walkovers_against').notNull().default(0),
    isTied: boolean('is_tied').notNull().default(false),
    tieGroupId: text('tie_group_id'),
    qualificationStatus: qualificationStatusEnum('qualification_status').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true, mode: 'string' }).notNull(),
    configVersion: integer('config_version').notNull(),
    sourceRevision: bigint('source_revision', { mode: 'number' }).notNull(),
  },
  (table) => [
    foreignKey({ name: 'fk_standings_group_category', columns: [table.groupId, table.categoryId], foreignColumns: [groups.id, groups.categoryId] }).onDelete('cascade'),
    foreignKey({ name: 'fk_standings_team_category', columns: [table.teamId, table.categoryId], foreignColumns: [teams.id, teams.categoryId] }).onDelete('cascade'),
    unique('uniq_standings_group_team').on(table.groupId, table.teamId),
    check('chk_standings_rank', sql`${table.rank} >= 1`),
    check('chk_standings_record', sql`${table.wins} + ${table.losses} = ${table.played}`),
    check('chk_standings_walkovers', sql`${table.walkoversAgainst} >= 0`),
    index('idx_standings_group_rank').on(table.groupId, table.rank),
  ],
);

export const tieBreakDecisions = pgTable(
  'tie_break_decisions',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    tieGroupId: text('tie_group_id').notNull(),
    orderedTeamIds: uuid('ordered_team_ids').array().notNull(),
    method: tieBreakMethodEnum('method').notNull(),
    reason: text('reason').notNull(),
    decidedBy: uuid('decided_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    isActive: boolean('is_active').notNull().default(true),
  },
  (table) => [
    foreignKey({ name: 'fk_tie_break_group_category', columns: [table.groupId, table.categoryId], foreignColumns: [groups.id, groups.categoryId] }).onDelete('cascade'),
    uniqueIndex('uniq_tie_break_active').on(table.groupId, table.tieGroupId).where(sql`${table.isActive}`),
    check('chk_tie_break_team_count', sql`cardinality(${table.orderedTeamIds}) >= 2`),
  ],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    // Free text, not an enum: a `User` no longer carries a role, so this records the
    // caller's *community* role at the time of the action (e.g. "OWNER", "ADMIN"),
    // resolved by the tenant-authorization check that already ran for the request.
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    // Historical identifiers intentionally outlive deleted draft aggregates.
    tournamentId: uuid('tournament_id').notNull(),
    categoryId: uuid('category_id'),
    beforeState: jsonb('before_state'),
    afterState: jsonb('after_state'),
    reason: text('reason'),
    requestId: text('request_id'),
  },
  (table) => [
    index('idx_audit_tournament_time').on(table.tournamentId, table.occurredAt.desc()),
    index('idx_audit_entity').on(table.entityType, table.entityId),
  ],
);

export const scorerAssignments = pgTable(
  'scorer_assignments',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id').notNull().references(() => tournaments.id, { onDelete: 'cascade' }),
    courtId: uuid('court_id'),
    categoryId: uuid('category_id'),
    assignedAt: timestamp('assigned_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ name: 'fk_assignments_court_tournament', columns: [table.courtId, table.tournamentId], foreignColumns: [courts.id, courts.tournamentId] }).onDelete('cascade'),
    foreignKey({ name: 'fk_assignments_category_tournament', columns: [table.categoryId, table.tournamentId], foreignColumns: [tournamentCategories.id, tournamentCategories.tournamentId] }).onDelete('cascade'),
    // Equivalent to UNIQUE NULLS NOT DISTINCT, which needs PostgreSQL 15+; this works on older servers.
    uniqueIndex('uniq_scorer_assignment_scope').on(
      table.userId,
      table.tournamentId,
      sql`coalesce(${table.courtId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${table.categoryId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index('idx_scorer_assignments_user').on(table.userId, table.tournamentId),
  ],
);

/** Rotating, revocable refresh sessions. Only a SHA-256 token digest is stored. */
export const refreshSessions = pgTable(
  'refresh_sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
    replacedById: uuid('replaced_by_id').references(
      (): AnyPgColumn => refreshSessions.id,
      { onDelete: 'set null' },
    ),
    createdAt: createdAt(),
  },
  (table) => [
    unique('uniq_refresh_sessions_token_hash').on(table.tokenHash),
    index('idx_refresh_sessions_user').on(table.userId, table.expiresAt),
  ],
);

/** Completed mutation responses keyed by caller and endpoint for safe retries. */
export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    id: uuid('id').primaryKey(),
    actorId: uuid('actor_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    routeKey: text('route_key').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique('uniq_idempotency_actor_route_key').on(
      table.actorId,
      table.routeKey,
      table.idempotencyKey,
    ),
    index('idx_idempotency_expiry').on(table.expiresAt),
  ],
);

/**
 * Which local row an entity imported from an external system (today only the TMS
 * registration app) became, so a later sync updates that row instead of duplicating it.
 * `local_id` is polymorphic (no FK): a link whose row was deleted is treated as absent.
 * `scope_id` is the community (EVENT) or tournament (CATEGORY, REGISTRATION) the link
 * belongs to; global entities (PLAYER, CLUB) have none.
 */
export const externalLinks = pgTable(
  'external_links',
  {
    id: uuid('id').primaryKey(),
    source: text('source').notNull(),
    entityType: text('entity_type').notNull(),
    externalId: text('external_id').notNull(),
    scopeId: uuid('scope_id'),
    localId: uuid('local_id').notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (table) => [
    check('chk_external_links_source', sql`${table.source} in ('TMS')`),
    check('chk_external_links_entity_type', sql`${table.entityType} in ('EVENT', 'CATEGORY', 'REGISTRATION', 'PLAYER', 'CLUB')`),
    uniqueIndex('uniq_external_links_scope').on(
      table.source,
      table.entityType,
      table.externalId,
      sql`coalesce(${table.scopeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index('idx_external_links_local').on(table.localId),
  ],
);

export type TournamentConfigurationRow = typeof tournamentConfigurations.$inferSelect;
export type MatchRow = typeof matches.$inferSelect;
export type MatchSetRow = typeof matchSets.$inferSelect;
export type BracketRow = typeof brackets.$inferSelect;
export type BracketRoundRow = typeof bracketRounds.$inferSelect;
export type BracketSlotRow = typeof bracketSlots.$inferSelect;
