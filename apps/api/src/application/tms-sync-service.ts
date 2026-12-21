import type { CategoryDiscipline, TmsCategoryPlan, TmsEventSummary, TmsSkippedRegistration, TmsSyncPlan } from '@tournament/contracts';
import type { Database, Transaction } from '@tournament/database';
import {
  clubs,
  communities,
  communityPlayerProfiles,
  externalLinks,
  playerAffiliations,
  players,
  playerStewardships,
  registrations,
  teamMembers,
  teams,
  tournamentCategories,
  tournaments,
} from '@tournament/database';
import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { tmsPlayerSchema, tmsRegistrationSchema, type TmsClient, type TmsEvent, type TmsPlayer } from '../integrations/tms-client.js';
import type { ApplicationContext, Principal } from './context.js';
import { toIsoString } from './context.js';
import { readSnapshot } from './player-directory-service.js';
import { ApplicationError, fail } from './errors.js';
import { writeAudit } from './persistence.js';
import { scheduledMatchesOf, type RegistrationService } from './registration-service.js';
import { acceptsCategories, type TournamentService } from './tournament-service.js';

type Queryable = Database | Transaction;
type EntityType = 'EVENT' | 'CATEGORY' | 'REGISTRATION' | 'PLAYER' | 'CLUB';
type RegistrationRow = typeof registrations.$inferSelect;

/** A TMS registration that passed validation, ready to map onto local rows. */
interface DesiredRegistration {
  readonly externalId: number;
  readonly categoryExternalId: number;
  readonly paid: boolean;
  readonly teamName: string | null;
  readonly clubName: string | null;
  /** Ordered: player_1 first. */
  readonly players: readonly TmsPlayer[];
}

interface DesiredCategory {
  readonly externalId: number;
  readonly name: string;
  readonly discipline: CategoryDiscipline;
  readonly order: number;
}

interface NormalisedEvent {
  readonly categories: readonly DesiredCategory[];
  readonly registrations: readonly DesiredRegistration[];
  readonly skipped: readonly TmsSkippedRegistration[];
  /** TMS community id → name, for player club affiliations. */
  readonly communityNames: ReadonlyMap<number, string>;
}

const TIMEZONE = 'Asia/Makassar';
const ACTIVE_REGISTRATION = ['PENDING', 'CONFIRMED', 'WAITLISTED'] as const;

function lower(value: string | null): string {
  return (value ?? '').trim().toLowerCase();
}

function disciplineOf(matchFormat: string | null): CategoryDiscipline | null {
  const format = lower(matchFormat);
  if (format === 'double' || format === 'doubles' || format === 'ganda') return 'DOUBLES';
  if (format === 'single' || format === 'singles' || format === 'tunggal') return 'SINGLES';
  return null;
}

function pairLabel(people: readonly { name: string }[]): string {
  return people.map((person) => person.name).join(' / ');
}

/** Reads the TMS payload into validated registrations; everything unusable is reported, never guessed. */
export function normaliseEvent(event: TmsEvent): NormalisedEvent & { readonly confirmed: number; readonly paid: number } {
  const skipped: TmsSkippedRegistration[] = [];
  const categories = new Map<number, DesiredCategory>();
  const communityNames = new Map<number, string>();
  const candidates: DesiredRegistration[] = [];
  let confirmed = 0;
  let paid = 0;

  for (const raw of event.registrations) {
    const rawId = typeof raw === 'object' && raw !== null && typeof (raw as { id?: unknown }).id === 'number' ? (raw as { id: number }).id : 0;
    const parsed = tmsRegistrationSchema.safeParse(raw);
    if (!parsed.success) {
      skipped.push({ registrationId: rawId, reason: 'Data pendaftaran dari TMS tidak bisa dibaca' });
      continue;
    }
    const registration = parsed.data;
    if (registration.community !== null) communityNames.set(registration.community.id, registration.community.name.trim());
    // Only registrations TMS has confirmed are imported, and each becomes a team: TMS
    // has already checked them, so payment is recorded but never gates the import.
    if (lower(registration.final_status) !== 'confirmed') continue;
    confirmed += 1;
    const isPaid = lower(registration.step) === 'paid';
    if (isPaid) paid += 1;
    const category = registration.tournament_category;
    const discipline = disciplineOf(category.match_format);
    if (discipline === null) {
      skipped.push({ registrationId: registration.id, reason: `Kategori "${category.name}" punya jenis pertandingan yang tidak dikenal: "${category.match_format ?? ''}"` });
      continue;
    }
    const people = registration.players.map((player) => tmsPlayerSchema.safeParse(player));
    if (people.some((player) => !player.success)) {
      skipped.push({ registrationId: registration.id, reason: 'Data salah satu pemain di pendaftaran ini tidak bisa dibaca' });
      continue;
    }
    const roster = people
      .flatMap((player) => (player.success ? [player.data] : []))
      .sort((a, b) => (a.pivot?.role ?? '').localeCompare(b.pivot?.role ?? '') || a.id - b.id);
    const required = discipline === 'DOUBLES' ? 2 : 1;
    if (roster.length !== required) {
      skipped.push({ registrationId: registration.id, reason: `${discipline === 'DOUBLES' ? 'Ganda' : 'Tunggal'} butuh ${required} pemain, tetapi TMS mencantumkan ${roster.length}` });
      continue;
    }
    if (new Set(roster.map((player) => player.id)).size !== roster.length) {
      skipped.push({ registrationId: registration.id, reason: 'Pemain yang sama tercantum dua kali' });
      continue;
    }
    categories.set(category.id, { externalId: category.id, name: category.name.slice(0, 120), discipline, order: category.order_index ?? category.id });
    candidates.push({
      externalId: registration.id,
      categoryExternalId: category.id,
      paid: isPaid,
      teamName: registration.team_name?.trim() || null,
      clubName: registration.community?.name.trim() || null,
      players: roster,
    });
  }

  // A player can be in only one team per category: the oldest registration wins.
  const accepted: DesiredRegistration[] = [];
  const taken = new Map<string, number>();
  for (const candidate of [...candidates].sort((a, b) => a.externalId - b.externalId)) {
    const clash = candidate.players.find((player) => taken.has(`${candidate.categoryExternalId}:${player.id}`));
    if (clash !== undefined) {
      skipped.push({ registrationId: candidate.externalId, reason: `${clash.name} sudah ada di pendaftaran TMS #${taken.get(`${candidate.categoryExternalId}:${clash.id}`)} di kategori ini` });
      continue;
    }
    for (const player of candidate.players) taken.set(`${candidate.categoryExternalId}:${player.id}`, candidate.externalId);
    accepted.push(candidate);
  }

  return {
    categories: [...categories.values()].sort((a, b) => a.order - b.order),
    registrations: accepted.sort((a, b) => a.externalId - b.externalId),
    skipped: skipped.sort((a, b) => a.registrationId - b.registrationId),
    communityNames,
    confirmed,
    paid,
  };
}

/** `Grade B - Ganda Umum` → `B_GU`; `Open - Ganda Umum` → `OPEN_GU`. */
export function categoryCode(name: string): string {
  const [head = '', ...rest] = name.split(/\s+-\s+/);
  const grade = /^grade\s+(\S+)$/i.exec(head.trim());
  const first = (grade?.[1] ?? head).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const initials = rest.join(' ').split(/\s+/).map((word) => word.charAt(0).toUpperCase()).join('').replace(/[^A-Z0-9]/g, '');
  return [first, initials].filter(Boolean).join('_').slice(0, 12) || 'TMS';
}

export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '');
}

class DryRun extends Error {
  public constructor(public readonly plan: TmsSyncPlan) {
    super('dry run');
  }
}

export function createTmsSyncService(
  context: ApplicationContext,
  tournamentService: TournamentService,
  registrationService: RegistrationService,
  client: TmsClient | null,
) {
  function requireClient(): TmsClient {
    if (client === null) fail('INTEGRATION_NOT_CONFIGURED', 'Sinkronisasi TMS belum diatur: isi TMS_API_BASE_URL dan TMS_API_PASSKEY di server API');
    return client;
  }

  async function findLink(db: Queryable, entityType: EntityType, externalId: number, scopeId: string | null) {
    const rows = await db.select().from(externalLinks).where(and(
      eq(externalLinks.source, 'TMS'),
      eq(externalLinks.entityType, entityType),
      eq(externalLinks.externalId, String(externalId)),
      scopeId === null ? isNull(externalLinks.scopeId) : eq(externalLinks.scopeId, scopeId),
    )).limit(1);
    return rows[0];
  }

  async function saveLink(db: Transaction, entityType: EntityType, externalId: number, scopeId: string | null, localId: string) {
    const existing = await findLink(db, entityType, externalId, scopeId);
    const now = context.now().toISOString();
    if (existing === undefined) {
      await db.insert(externalLinks).values({ id: context.id(), source: 'TMS', entityType, externalId: String(externalId), scopeId, localId, lastSyncedAt: now });
    } else {
      await db.update(externalLinks).set({ localId, lastSyncedAt: now }).where(eq(externalLinks.id, existing.id));
    }
  }

  /**
   * TMS lists an event only until it is synced, and serves it by id only after: an event
   * this community already imported is read through refresh, a new one from the list.
   * Each falls back to the other (e.g. TMS was never told about an earlier import).
   */
  async function loadEvent(communityId: string, eventId: number): Promise<TmsEvent> {
    const tms = requireClient();
    const fromList = async () => (await tms.listEvents()).find((event) => event.id === eventId) ?? null;
    const imported = (await findLink(context.db, 'EVENT', eventId, communityId)) !== undefined;
    const event = imported
      ? (await tms.refreshEvent(eventId)) ?? (await fromList())
      : (await fromList()) ?? (await tms.refreshEvent(eventId));
    if (event === null) fail('NOT_FOUND', `Event TMS #${eventId} tidak ditemukan, atau sudah tidak aktif di TMS`);
    return event;
  }

  async function uniqueSlug(db: Transaction, event: TmsEvent): Promise<string> {
    const base = slugify(event.name) || `tms-event-${event.id}`;
    for (let attempt = 1; ; attempt += 1) {
      const candidate = attempt === 1 ? base : `${base}-${attempt}`;
      const rows = await db.select({ id: tournaments.id }).from(tournaments).where(eq(tournaments.slug, candidate)).limit(1);
      if (rows.length === 0) return candidate;
    }
  }

  async function uniqueCode(db: Transaction, tournamentId: string, name: string): Promise<string> {
    const base = categoryCode(name);
    for (let attempt = 1; ; attempt += 1) {
      const suffix = attempt === 1 ? '' : String(attempt);
      const candidate = `${base.slice(0, 12 - suffix.length)}${suffix}`;
      const rows = await db.select({ id: tournamentCategories.id }).from(tournamentCategories).where(and(eq(tournamentCategories.tournamentId, tournamentId), eq(tournamentCategories.code, candidate))).limit(1);
      if (rows.length === 0) return candidate;
    }
  }

  /** The local club for a TMS community: linked, else an existing club of the same name, else a new one. */
  async function resolveClub(db: Transaction, externalId: number, name: string, communityId: string, actor: Principal): Promise<string> {
    const link = await findLink(db, 'CLUB', externalId, null);
    if (link !== undefined) {
      const linked = await db.select({ id: clubs.id }).from(clubs).where(eq(clubs.id, link.localId)).limit(1);
      if (linked.length > 0) return link.localId;
    }
    const sameName = await db.select({ id: clubs.id }).from(clubs).where(sql`lower(${clubs.name}) = ${name.toLowerCase()}`).limit(1);
    const clubId = sameName[0]?.id ?? context.id();
    if (sameName.length === 0) await db.insert(clubs).values({ id: clubId, name, createdByCommunityId: communityId, createdBy: actor.id });
    await saveLink(db, 'CLUB', externalId, null, clubId);
    return clubId;
  }

  /**
   * Maps TMS players onto global players by TMS id only — never by name, which is far
   * too ambiguous ("Eko", "Huda"). New players are stewarded by the importing community.
   */
  async function resolvePlayers(db: Transaction, normal: NormalisedEvent, communityId: string, actor: Principal, plan: TmsSyncPlan) {
    const local = new Map<number, string>();
    const unique = new Map<number, TmsPlayer>();
    for (const registration of normal.registrations) for (const player of registration.players) unique.set(player.id, player);
    for (const player of unique.values()) {
      const fullName = player.name.slice(0, 200);
      const gradeLabel = player.grade?.slice(0, 40) ?? null;
      const link = await findLink(db, 'PLAYER', player.id, null);
      const existing = link === undefined ? undefined : (await db.select().from(players).where(and(eq(players.id, link.localId), isNull(players.deletedAt))).limit(1))[0];
      if (existing !== undefined) {
        local.set(player.id, existing.id);
        plan.playersMatched += 1;
        const stewarded = (await db.select({ id: playerStewardships.id }).from(playerStewardships).where(and(eq(playerStewardships.communityId, communityId), eq(playerStewardships.playerId, existing.id))).limit(1)).length > 0;
        if (stewarded && (existing.fullName !== fullName || existing.gradeLabel !== gradeLabel)) {
          await db.update(players).set({ fullName, gradeLabel, gradeScheme: 'TMS', updatedAt: context.now().toISOString() }).where(eq(players.id, existing.id));
          plan.playersToUpdate += 1;
        }
        await saveLink(db, 'PLAYER', player.id, null, existing.id);
        continue;
      }
      const playerId = context.id();
      await db.insert(players).values({ id: playerId, originCommunityId: communityId, fullName, gradeLabel, gradeScheme: gradeLabel === null ? null : 'TMS' });
      await db.insert(playerStewardships).values({ id: context.id(), communityId, playerId, grantReason: 'CREATED', grantedBy: actor.id });
      const clubName = player.community_id === null ? undefined : normal.communityNames.get(player.community_id);
      if (player.community_id !== null && clubName) {
        const clubId = await resolveClub(db, player.community_id, clubName.slice(0, 200), communityId, actor);
        await db.insert(playerAffiliations).values({ id: context.id(), playerId, clubId, isPrimary: true, recordedByCommunityId: communityId, recordedBy: actor.id });
      }
      const gender = lower(player.gender) === 'l' ? 'MALE' : lower(player.gender) === 'p' ? 'FEMALE' : null;
      if (gender !== null) await db.insert(communityPlayerProfiles).values({ id: context.id(), communityId, playerId, gender });
      await saveLink(db, 'PLAYER', player.id, null, playerId);
      local.set(player.id, playerId);
      plan.playersToCreate += 1;
    }
    return local;
  }

  /** Active registrations or teams in this category that already hold one of these players. */
  async function occupied(db: Transaction, categoryId: string, playerIds: readonly string[]): Promise<boolean> {
    const teamRows = await db.select({ id: teamMembers.id }).from(teamMembers).where(and(eq(teamMembers.categoryId, categoryId), inArray(teamMembers.playerId, [...playerIds]))).limit(1);
    if (teamRows.length > 0) return true;
    const registrationRows = await db.select({ id: registrations.id }).from(registrations).where(and(
      eq(registrations.categoryId, categoryId),
      inArray(registrations.status, [...ACTIVE_REGISTRATION]),
      or(inArray(registrations.playerOneId, [...playerIds]), inArray(registrations.playerTwoId, [...playerIds])),
    )).limit(1);
    return registrationRows.length > 0;
  }

  async function hasCapacity(db: Transaction, category: typeof tournamentCategories.$inferSelect): Promise<boolean> {
    if (category.maxTeams === null) return true;
    const active = await db.select({ value: count() }).from(teams).where(and(eq(teams.categoryId, category.id), eq(teams.status, 'ACTIVE')));
    return (active[0]?.value ?? 0) < category.maxTeams;
  }

  async function run(communityId: string, eventId: number, actor: Principal, apply: boolean, requestId?: string): Promise<TmsSyncPlan> {
    const event = await loadEvent(communityId, eventId);
    const normal = normaliseEvent(event);
    const touchedCategories = new Set<string>();
    // Matches whose team took new players: open screens read the names again.
    const touchedMatches = new Set<string>();
    let createdTournament = false;

    const execute = async (db: Transaction): Promise<TmsSyncPlan> => {
      // One sync per community and event at a time.
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`tms-event:${communityId}:${eventId}`}))`);
      const plan: TmsSyncPlan = {
        eventId,
        eventName: event.name,
        tournamentId: null,
        tournamentAction: 'UPDATE',
        categories: [],
        playersToCreate: 0,
        playersMatched: 0,
        playersToUpdate: 0,
        skipped: [...normal.skipped],
        warnings: [],
        applied: apply,
      };

      // --- Tournament ------------------------------------------------------------------
      const eventLink = await findLink(db, 'EVENT', eventId, communityId);
      let tournament = eventLink === undefined
        ? undefined
        : (await db.select().from(tournaments).where(and(eq(tournaments.id, eventLink.localId), eq(tournaments.communityId, communityId))).limit(1))[0];
      const endDate = event.start_date !== null && event.end_date !== null && event.end_date < event.start_date ? null : event.end_date;
      if (tournament === undefined) {
        const community = (await db.select({ name: communities.name }).from(communities).where(eq(communities.id, communityId)).limit(1))[0];
        const created = await tournamentService.insertTournament(db, {
          communityId,
          name: event.name.slice(0, 200),
          slug: await uniqueSlug(db, event),
          ...(event.description === null ? {} : { description: event.description.slice(0, 4000) }),
          ...(event.start_date === null ? {} : { startDate: event.start_date }),
          ...(endDate === null ? {} : { endDate }),
          ...(event.location === null ? {} : { venue: event.location.slice(0, 200) }),
          ...(community === undefined ? {} : { organizerName: community.name.slice(0, 200) }),
          timezone: TIMEZONE,
        }, actor, requestId);
        tournament = created;
        plan.tournamentAction = 'CREATE';
        createdTournament = true;
      } else if (tournament.status !== 'COMPLETED' && tournament.status !== 'CANCELLED') {
        const changes = {
          name: event.name.slice(0, 200),
          description: event.description?.slice(0, 4000) ?? null,
          venue: event.location?.slice(0, 200) ?? null,
          startDate: event.start_date,
          endDate,
        };
        const before = tournament;
        if (Object.entries(changes).some(([key, value]) => before[key as keyof typeof changes] !== value)) {
          const updated = await db.update(tournaments).set({ ...changes, updatedAt: context.now().toISOString() }).where(eq(tournaments.id, before.id)).returning();
          tournament = updated[0] ?? before;
          await writeAudit(context, db, actor, { action: 'UPDATE', entityType: 'TOURNAMENT', entityId: before.id, tournamentId: before.id, beforeState: before, afterState: tournament, reason: 'Disinkronkan dari TMS', requestId });
        }
      }
      if (endDate !== event.end_date) plan.warnings.push('Di TMS tanggal selesai lebih awal dari tanggal mulai; tanggal selesai dikosongkan.');
      await saveLink(db, 'EVENT', eventId, communityId, tournament.id);
      plan.tournamentId = tournament.id;
      const tournamentId = tournament.id;

      const localPlayers = await resolvePlayers(db, normal, communityId, actor, plan);
      const playerIdsOf = (registration: DesiredRegistration) => registration.players.map((player) => localPlayers.get(player.id)!);

      // Every registration this tournament imported before, keyed by TMS id.
      const linkRows = await db.select().from(externalLinks).where(and(eq(externalLinks.source, 'TMS'), eq(externalLinks.entityType, 'REGISTRATION'), eq(externalLinks.scopeId, tournamentId)));
      const linkedRows = linkRows.length === 0 ? [] : await db.select().from(registrations).where(inArray(registrations.id, linkRows.map((link) => link.localId)));
      const linked = new Map<number, RegistrationRow>();
      for (const link of linkRows) {
        const row = linkedRows.find((candidate) => candidate.id === link.localId);
        if (row !== undefined) linked.set(Number(link.externalId), row);
      }
      const desiredIds = new Set(normal.registrations.map((registration) => registration.externalId));
      const skippedIds = new Set(normal.skipped.map((entry) => entry.registrationId));
      const handled = new Set<string>();
      const categoryPlans = new Map<string, TmsCategoryPlan>();

      // --- Categories ------------------------------------------------------------------
      const localCategories = new Map<number, typeof tournamentCategories.$inferSelect>();
      for (const [index, desired] of normal.categories.entries()) {
        const entry: TmsCategoryPlan = { externalId: desired.externalId, name: desired.name, categoryId: null, action: 'SYNC', teamsToCreate: 0, pendingToCreate: 0, registrationsToCancel: 0, unchanged: 0, differences: [] };
        plan.categories.push(entry);
        const link = await findLink(db, 'CATEGORY', desired.externalId, tournamentId);
        let category = link === undefined ? undefined : (await db.select().from(tournamentCategories).where(and(eq(tournamentCategories.id, link.localId), eq(tournamentCategories.tournamentId, tournamentId))).limit(1))[0];
        const waiting = normal.registrations.filter((registration) => registration.categoryExternalId === desired.externalId).length;
        if (category === undefined) {
          if (!acceptsCategories(tournament.status)) {
            entry.action = 'BLOCKED';
            entry.differences.push(`Baru di TMS dengan ${waiting} pendaftaran, tetapi turnamen ini sudah tidak menerima kategori baru.`);
            continue;
          }
          // No format: TMS does not know it, so the organiser picks one per category.
          category = await tournamentService.insertCategory(db, tournamentId, {
            name: desired.name,
            code: await uniqueCode(db, tournamentId, desired.name),
            discipline: desired.discipline,
            // TMS has no concept of competition mode; every synced category is INDIVIDUAL.
            competitionMode: 'INDIVIDUAL',
            minTeams: 2,
            displayOrder: index,
          }, actor, requestId);
          await saveLink(db, 'CATEGORY', desired.externalId, tournamentId, category.id);
          entry.action = 'CREATE';
        } else if (category.discipline !== desired.discipline) {
          entry.action = 'BLOCKED';
          entry.categoryId = category.id;
          entry.differences.push(`Di TMS kategori ini ${desired.discipline === 'DOUBLES' ? 'ganda' : 'tunggal'}, tetapi di sini ${category.discipline === 'DOUBLES' ? 'ganda' : 'tunggal'}; ${waiting} pendaftarannya tidak disinkronkan.`);
          continue;
        } else if (category.status !== 'DRAFT' && category.status !== 'REGISTRATION') {
          entry.action = 'LOCKED';
        }
        entry.categoryId = category.id;
        localCategories.set(desired.externalId, category);
        categoryPlans.set(category.id, entry);
      }

      const planFor = (categoryId: string) => categoryPlans.get(categoryId);
      /** Withdraws an imported registration unless its category's draw is done (then only reported). */
      const cancel = async (row: RegistrationRow, why: string, label: string) => {
        handled.add(row.id);
        const owner = planFor(row.categoryId);
        const status = (await db.select({ status: tournamentCategories.status }).from(tournamentCategories).where(eq(tournamentCategories.id, row.categoryId)).limit(1))[0]?.status;
        const report = (note: string) => {
          if (owner === undefined) plan.warnings.push(note);
          else owner.differences.push(note);
          return false;
        };
        if (status !== 'DRAFT' && status !== 'REGISTRATION') return report(`${why}: ${label} — tidak dibatalkan karena undian sudah dilakukan.`);
        // An imported schedule still names this team: cancelling would delete it under them.
        const scheduled = row.teamId === null ? [] : await scheduledMatchesOf(db, row.teamId);
        if (scheduled.length > 0) {
          return report(`${why}: ${label} — tidak dibatalkan karena timnya masih ada di ${scheduled.length} partai jadwal (${scheduled.slice(0, 3).join(', ')}${scheduled.length > 3 ? ', …' : ''}). Hapus partai itu dulu (mis. "Hapus semua partai yang belum dimulai" di halaman kategori), lalu sinkronkan lagi.`);
        }
        await registrationService.setStatusIn(db, row.id, 'CANCELLED', actor, { reason: `${why} (sinkronisasi TMS)` }, requestId);
        touchedCategories.add(row.categoryId);
        if (owner !== undefined) owner.registrationsToCancel += 1;
        return true;
      };
      const isActive = (row: RegistrationRow) => (ACTIVE_REGISTRATION as readonly string[]).includes(row.status);
      const samePairIn = (row: RegistrationRow, categoryId: string, playerIds: readonly string[]) =>
        row.categoryId === categoryId
        && [row.playerOneId, row.playerTwoId].filter((id): id is string => id !== null).sort().join() === [...playerIds].sort().join();
      /**
       * A partner changed in TMS while the team is already in the schedule (an imported
       * order of play) and has finished no match: the new players take the team's place,
       * so its matches stay (one being played goes on) and simply show the new pair.
       * Otherwise (no schedule, a match finished, a new player taken elsewhere) the usual
       * withdraw-and-add runs.
       */
      const replaceInPlace = async (row: RegistrationRow, desired: DesiredRegistration, categoryId: string) => {
        if (row.teamId === null || (await scheduledMatchesOf(db, row.teamId)).length === 0) return false;
        try {
          const updated = await registrationService.replacePlayersIn(db, row.id, playerIdsOf(desired), { teamDisplayName: desired.teamName?.slice(0, 200) ?? null }, actor, requestId);
          linked.set(desired.externalId, updated);
          for (const matchId of updated.touchedMatches) touchedMatches.add(matchId);
          touchedCategories.add(categoryId);
          planFor(categoryId)?.differences.push(`Pemain diganti di TMS: sekarang ${pairLabel(desired.players)} — tim dan jadwalnya tetap.`);
          return true;
        } catch (error) {
          // Refused before any write (played already, or a player taken): fall back.
          if (error instanceof ApplicationError) return false;
          throw error;
        }
      };
      const confirm = async (registrationId: string, desired: DesiredRegistration) => {
        await registrationService.confirmIn(db, registrationId, { ...(desired.teamName === null ? {} : { teamDisplayName: desired.teamName.slice(0, 200) }), clubName: desired.clubName }, actor, requestId);
      };

      // --- Registrations, pass 1: withdraw what TMS changed or dropped ------------------
      // Done before anything is created, so a pair swap in TMS (A/B + C/D → A/C + B/D)
      // frees every player first.
      for (const desired of normal.registrations) {
        const category = localCategories.get(desired.categoryExternalId);
        const existing = linked.get(desired.externalId);
        if (category === undefined || existing === undefined || !isActive(existing)) continue;
        if (samePairIn(existing, category.id, playerIdsOf(desired))) continue;
        if (planFor(category.id)?.action === 'LOCKED') continue; // reported in pass 2
        if (await replaceInPlace(existing, desired, category.id)) continue;
        await cancel(existing, 'Diubah di TMS', pairLabel(desired.players));
      }
      for (const [externalId, row] of linked) {
        // Unreadable rows are left alone: a temporary data problem must not withdraw a team.
        if (desiredIds.has(externalId) || skippedIds.has(externalId) || !isActive(row)) continue;
        await cancel(row, 'Tidak lagi terkonfirmasi di TMS', `pendaftaran TMS #${externalId}`);
      }

      // --- Registrations, pass 2: create, confirm, or report ---------------------------
      for (const desired of normal.registrations) {
        const category = localCategories.get(desired.categoryExternalId);
        if (category === undefined) continue; // BLOCKED: already reported on the category
        const entry = planFor(category.id)!;
        const label = pairLabel(desired.players);
        const playerIds = playerIdsOf(desired);
        const existing = linked.get(desired.externalId);
        const kept = existing !== undefined && isActive(existing) && !handled.has(existing.id) && samePairIn(existing, category.id, playerIds);

        if (entry.action === 'LOCKED') {
          if (!kept) entry.differences.push(existing !== undefined && isActive(existing) ? `Pemain diganti di TMS: sekarang ${label}` : `Baru di TMS: ${label}`);
          else if (existing.status !== 'CONFIRMED') entry.differences.push(`Terkonfirmasi di TMS, tetapi undian sudah dilakukan: ${label}`);
          else entry.unchanged += 1;
          continue;
        }

        if (kept) {
          handled.add(existing.id);
          if (desired.paid && existing.paymentStatus !== 'PAID') {
            await db.update(registrations).set({ paymentStatus: 'PAID' }).where(eq(registrations.id, existing.id));
            touchedCategories.add(category.id);
          }
          if (existing.status !== 'CONFIRMED') {
            if (!(await hasCapacity(db, category))) {
              plan.warnings.push(`${category.name} sudah penuh (${category.maxTeams} tim): ${label} tetap menunggu.`);
              entry.unchanged += 1;
              continue;
            }
            await confirm(existing.id, desired);
            entry.teamsToCreate += 1;
          } else {
            entry.unchanged += 1;
          }
          continue;
        }

        if (await occupied(db, category.id, playerIds)) {
          plan.skipped.push({ registrationId: desired.externalId, reason: `${label}: salah satu pemain sudah terdaftar di ${category.name} (ditambahkan di luar TMS)` });
          continue;
        }
        const created = await registrationService.insertRegistration(db, category.id, {
          playerOneId: playerIds[0]!,
          ...(playerIds[1] === undefined ? {} : { playerTwoId: playerIds[1] }),
          paymentStatus: desired.paid ? 'PAID' : 'UNPAID',
          notes: `Diimpor dari pendaftaran TMS #${desired.externalId}`,
        });
        await saveLink(db, 'REGISTRATION', desired.externalId, tournamentId, created.id);
        handled.add(created.id);
        touchedCategories.add(category.id);
        if (await hasCapacity(db, category)) {
          await confirm(created.id, desired);
          entry.teamsToCreate += 1;
        } else {
          plan.warnings.push(`${category.name} sudah penuh (${category.maxTeams} tim): ${label} ditambahkan sebagai menunggu.`);
          entry.pendingToCreate += 1;
        }
      }

      // --- Names corrected in TMS --------------------------------------------------------
      // A tournament freezes its players' names when a registration is confirmed (event-time
      // snapshots), so renaming the master player alone changes nothing on the schedule.
      // TMS is where these names are kept, so a name corrected there is carried into this
      // tournament's registrations, team members and the team name built from them.
      const tmsName = new Map<string, string>();
      for (const registration of normal.registrations) {
        for (const player of registration.players) {
          const localId = localPlayers.get(player.id);
          if (localId !== undefined) tmsName.set(localId, player.name.slice(0, 200).trim());
        }
      }
      const renamed = (value: unknown) => {
        const snapshot = readSnapshot(value);
        const name = snapshot === undefined ? undefined : tmsName.get(snapshot.playerId);
        return snapshot !== undefined && name !== undefined && name !== '' && snapshot.fullName !== name ? { ...snapshot, fullName: name } : null;
      };
      if (tmsName.size > 0) {
        const ids = [...tmsName.keys()];
        const categoryIds = (await db.select({ id: tournamentCategories.id }).from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId))).map((row) => row.id);
        if (categoryIds.length > 0) {
          const regRows = await db.select({ id: registrations.id, one: registrations.playerOneSnapshot, two: registrations.playerTwoSnapshot }).from(registrations)
            .where(and(inArray(registrations.categoryId, categoryIds), or(inArray(registrations.playerOneId, ids), inArray(registrations.playerTwoId, ids))));
          for (const row of regRows) {
            const one = renamed(row.one);
            const two = renamed(row.two);
            if (one !== null || two !== null) {
              await db.update(registrations).set({ ...(one === null ? {} : { playerOneSnapshot: one }), ...(two === null ? {} : { playerTwoSnapshot: two }) }).where(eq(registrations.id, row.id));
            }
          }
          const memberRows = await db.select({ id: teamMembers.id, teamId: teamMembers.teamId, snapshot: teamMembers.snapshot }).from(teamMembers)
            .where(and(inArray(teamMembers.categoryId, categoryIds), inArray(teamMembers.playerId, ids)));
          const changedTeams = new Set<string>();
          for (const row of memberRows) {
            const next = renamed(row.snapshot);
            if (next === null) continue;
            await db.update(teamMembers).set({ snapshot: next }).where(eq(teamMembers.id, row.id));
            changedTeams.add(row.teamId);
          }
          for (const teamId of changedTeams) {
            const team = (await db.select().from(teams).where(eq(teams.id, teamId)).limit(1))[0];
            if (team === undefined) continue;
            const members = await db.select({ snapshot: teamMembers.snapshot }).from(teamMembers).where(eq(teamMembers.teamId, teamId)).orderBy(teamMembers.position);
            const nameOf = (snapshot: ReturnType<typeof readSnapshot>) => snapshot === undefined ? null : snapshot.displayName ?? snapshot.fullName;
            const current = members.map((member) => readSnapshot(member.snapshot));
            const fresh = current.map(nameOf);
            // What the team name was built from before this sync: the old TMS names.
            const old = current.map((snapshot) => {
              if (snapshot === undefined) return null;
              const before = memberRows.find((row) => readSnapshot(row.snapshot)?.playerId === snapshot.playerId);
              return before === undefined ? nameOf(snapshot) : nameOf(readSnapshot(before.snapshot));
            });
            if (fresh.some((name) => name === null)) continue;
            const freshName = fresh.join(' / ').slice(0, 200);
            // A team name the organisers typed themselves is left alone.
            if (team.displayName === old.join(' / ') && team.displayName !== freshName) {
              await db.update(teams).set({ displayName: freshName }).where(eq(teams.id, teamId));
              planFor(team.categoryId)?.differences.push(`Nama diperbarui dari TMS: ${team.displayName} → ${freshName}`);
            } else if (team.displayName !== freshName) {
              planFor(team.categoryId)?.differences.push(`Nama pemain diperbarui dari TMS (${freshName}); nama tim "${team.displayName}" diatur manual, jadi tidak diubah.`);
            }
            touchedCategories.add(team.categoryId);
          }
        }
      }

      for (const entry of plan.categories) {
        if (entry.categoryId !== null) touchedCategories.add(entry.categoryId);
      }
      if (!apply) throw new DryRun(plan);
      return plan;
    };

    let plan: TmsSyncPlan;
    try {
      plan = await context.db.transaction(execute);
    } catch (cause) {
      if (cause instanceof DryRun) return cause.plan;
      throw cause;
    }

    await context.realtime.tournamentChanged(plan.tournamentId!);
    for (const categoryId of touchedCategories) await context.realtime.categoryChanged(categoryId);
    for (const matchId of touchedMatches) await context.realtime.matchChanged(matchId);
    if (createdTournament) {
      try {
        await requireClient().markSynced(eventId);
      } catch (cause) {
        plan.warnings.push(`Sudah diimpor, tetapi TMS gagal diberi tahu bahwa event sudah disinkronkan: ${cause instanceof Error ? cause.message : 'kesalahan tidak diketahui'}.`);
      }
    }
    return plan;
  }

  return {
    async listEvents(communityId: string): Promise<TmsEventSummary[]> {
      const events = await requireClient().listEvents();
      const imported = await context.db
        .select({ externalId: externalLinks.externalId, lastSyncedAt: externalLinks.lastSyncedAt, tournament: tournaments })
        .from(externalLinks)
        .innerJoin(tournaments, and(eq(tournaments.id, externalLinks.localId), eq(tournaments.communityId, communityId)))
        .where(and(eq(externalLinks.source, 'TMS'), eq(externalLinks.entityType, 'EVENT'), eq(externalLinks.scopeId, communityId)))
        .orderBy(desc(externalLinks.lastSyncedAt));
      const linkOf = (externalId: number) => {
        const row = imported.find((candidate) => candidate.externalId === String(externalId));
        return row === undefined ? null : { tournamentId: row.tournament.id, tournamentName: row.tournament.name, lastSyncedAt: toIsoString(row.lastSyncedAt) };
      };
      const listed: TmsEventSummary[] = events.map((event) => {
        const normal = normaliseEvent(event);
        return {
          externalId: event.id,
          name: event.name,
          description: event.description,
          venue: event.location,
          startDate: event.start_date,
          endDate: event.end_date,
          tms: {
            categories: normal.categories.map((category) => {
              const inCategory = normal.registrations.filter((registration) => registration.categoryExternalId === category.externalId);
              return { externalId: category.externalId, name: category.name, discipline: category.discipline, registrations: inCategory.length, paid: inCategory.filter((registration) => registration.paid).length };
            }),
            registrations: normal.confirmed,
            paid: normal.paid,
          },
          link: linkOf(event.id),
        };
      });
      // Synced events are no longer listed by TMS; show them from the local tournament.
      const alreadySynced: TmsEventSummary[] = imported
        .filter((row) => !events.some((event) => String(event.id) === row.externalId))
        .map((row) => ({
          externalId: Number(row.externalId),
          name: row.tournament.name,
          description: row.tournament.description,
          venue: row.tournament.venue,
          startDate: row.tournament.startDate,
          endDate: row.tournament.endDate,
          tms: null,
          link: linkOf(Number(row.externalId)),
        }));
      return [...listed, ...alreadySynced];
    },

    /** Exactly what `sync` would do, computed by running it in a transaction that is rolled back. */
    preview: (communityId: string, eventId: number, actor: Principal) => run(communityId, eventId, actor, false),
    sync: (communityId: string, eventId: number, actor: Principal, requestId?: string) => run(communityId, eventId, actor, true, requestId),
  };
}

export type TmsSyncService = ReturnType<typeof createTmsSyncService>;
