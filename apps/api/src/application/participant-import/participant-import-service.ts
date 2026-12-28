import type { ParticipantImportCategoryPlan, ParticipantImportPlan, ParticipantImportRequest, RegistrationPlayerSnapshot } from '@tournament/contracts';
import type { Transaction } from '@tournament/database';
import {
  auditLog,
  clubs,
  communityPlayerProfiles,
  externalLinks,
  playerAffiliations,
  players,
  playerStewardships,
  registrations,
  teamMembers,
  teamRosterMembers,
  teams,
  tournamentCategories,
  tournaments,
} from '@tournament/database';
import { and, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from '../context.js';
import { fail } from '../errors.js';
import { loadSharedIdentities, snapshotOf } from '../player-directory-service.js';
import { squadSizeProblem, type RegistrationService } from '../registration-service.js';
import { readSpreadsheet } from '../schedule-import/spreadsheet.js';
import { SpreadsheetReadError } from '../schedule-import/xlsx-reader.js';
import { getMembershipRole } from '../tenant-access.js';
import { acceptsCategories, type TournamentService } from '../tournament-service.js';
import { normaliseName, parseDrawing, type DrawingEntry, type DrawingEvent, type DrawingPlayer } from './drawing.js';

type CategoryRow = typeof tournamentCategories.$inferSelect;
type ActiveRegistration = Pick<typeof registrations.$inferSelect, 'id' | 'categoryId' | 'status' | 'teamId' | 'playerOneId' | 'playerTwoId' | 'playerOneSnapshot' | 'playerTwoSnapshot'>;

const ACTIVE_REGISTRATION = ['PENDING', 'CONFIRMED', 'WAITLISTED'] as const;
/** Rows per multi-row insert: well inside PostgreSQL's 65 535 parameters. */
const CHUNK = 400;

class DryRun extends Error {
  public constructor(public readonly plan: ParticipantImportPlan) {
    super('dry run');
  }
}

/** The link that finds a player again without a member id: name and club as written. */
const nameKey = (player: DrawingPlayer) => `nama:${normaliseName(player.name)}|${normaliseName(player.club ?? '')}`.slice(0, 400);
const entryLabel = (entry: DrawingEntry) => entry.squadName ?? entry.players.map((player) => player.name).join(' / ');
/** The category a sheet goes into: by code, else by name. */
const categoryFor = <T extends { code: string; name: string }>(rows: readonly T[], code: string): T | undefined =>
  rows.find((row) => row.code === code) ?? rows.find((row) => normaliseName(row.name) === normaliseName(code));
const kind = (discipline: string) => (discipline === 'DOUBLES' ? 'ganda' : 'tunggal');

function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < rows.length; index += CHUNK) out.push(rows.slice(index, index + CHUNK));
  return out;
}

/** The team's club for the draw's same-club separation: one club, or both of a mixed pair. */
function clubNameOf(entry: DrawingEntry): string | null {
  const names: string[] = [];
  for (const player of entry.players) {
    if (player.club !== null && !names.some((name) => normaliseName(name) === normaliseName(player.club!))) names.push(player.club);
  }
  return names.length === 0 ? null : names.join(' / ').slice(0, 200);
}

/**
 * Imports a draw's participants (PBSI's per-event sheets): each sheet's code becomes a
 * category (made when missing), each player a global player (found again by PBSI member
 * id, or by name and club when the file has none), each entry a confirmed team with its
 * seed. A sheet whose category is a team event (beregu) lists squads instead: each No. is
 * one, named after its Club, with every player under it as a member. Nothing already in the tournament is removed: entries missing from the file, or
 * a player already paired differently, are only reported.
 *
 * A draw has hundreds of players, so everything is read up front and written with
 * multi-row inserts: a few dozen statements in all, not several per player.
 */
export function createParticipantImportService(context: ApplicationContext, tournamentService: TournamentService, registrationService: RegistrationService) {
  async function run(tournamentId: string, input: ParticipantImportRequest, actor: Principal, apply: boolean, requestId?: string): Promise<ParticipantImportPlan> {
    const tournament = (await context.db.select().from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');
    if (tournament.status === 'COMPLETED' || tournament.status === 'CANCELLED') fail('INVALID_STATE_TRANSITION', 'Turnamen ini sudah selesai atau dibatalkan');
    const communityId = tournament.communityId;

    // Which sheets list squads is the category's to say, so it is known before reading.
    const categoryModes = await context.db
      .select({ code: tournamentCategories.code, name: tournamentCategories.name, competitionMode: tournamentCategories.competitionMode })
      .from(tournamentCategories)
      .where(eq(tournamentCategories.tournamentId, tournamentId));
    let drawing;
    try {
      drawing = parseDrawing(readSpreadsheet(Buffer.from(input.fileBase64, 'base64'), input.fileName), (code) => categoryFor(categoryModes, code)?.competitionMode === 'TEAM');
    } catch (error) {
      if (error instanceof SpreadsheetReadError) fail('VALIDATION_FAILED', error.message);
      throw error;
    }
    if (drawing.events.length === 0) {
      fail('VALIDATION_FAILED', drawing.warnings[0] ?? 'File tidak berisi peserta: setiap sheet butuh baris judul dengan kolom Name/Nama dan daftar pemain di bawahnya.');
    }

    // One identity per person in the file: a member id, else name and club. A row
    // without an id joins a row with one when name and club agree.
    const withId = new Map<string, string>();
    for (const event of drawing.events) for (const entry of event.entries) for (const player of entry.players) {
      if (player.memberId !== null && !withId.has(nameKey(player))) withId.set(nameKey(player), player.memberId);
    }
    const identity = (player: DrawingPlayer) => {
      const memberId = player.memberId ?? withId.get(nameKey(player)) ?? null;
      return memberId === null ? nameKey(player) : `id:${memberId}`;
    };
    const memberIdOf = (key: string) => (key.startsWith('id:') ? key.slice(3) : null);

    const touchedCategories = new Set<string>();

    const execute = async (db: Transaction): Promise<ParticipantImportPlan> => {
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`participant-import:${tournamentId}`}))`);
      const plan: ParticipantImportPlan = { categories: [], playersToCreate: 0, playersMatched: 0, skipped: [...drawing.skipped], warnings: [...drawing.warnings], saved: apply };
      const now = context.now();
      const nowIso = now.toISOString();

      // --- Categories ------------------------------------------------------------------
      const existingCategories = await db.select().from(tournamentCategories).where(eq(tournamentCategories.tournamentId, tournamentId));
      let nextOrder = existingCategories.reduce((max, category) => Math.max(max, category.displayOrder + 1), 0);
      const usable: { event: DrawingEvent; entry: ParticipantImportCategoryPlan; category: CategoryRow; locked: boolean }[] = [];
      for (const event of drawing.events) {
        const entry: ParticipantImportCategoryPlan = {
          code: event.code,
          sheets: [...event.sheets],
          discipline: event.discipline,
          competitionMode: event.team || event.squadsWithoutCategory > 0 ? 'TEAM' : 'INDIVIDUAL',
          needsTeamCategory: event.squadsWithoutCategory > 0,
          categoryId: null,
          categoryName: event.code,
          action: 'UPDATE',
          entries: event.squadsWithoutCategory > 0 ? event.squadsWithoutCategory : event.entries.length,
          teamsToCreate: 0,
          unchanged: 0,
          seeded: 0,
          notes: [],
        };
        plan.categories.push(entry);
        let category: CategoryRow | undefined = categoryFor(existingCategories, event.code);
        if (event.squadsWithoutCategory > 0) {
          entry.action = 'BLOCKED';
          entry.notes.push(category === undefined
            ? `Sheet ini berisi ${event.squadsWithoutCategory} tim beregu, tetapi kategori beregu dengan kode ${event.code} belum ada di turnamen ini. Buat dulu kategorinya, lalu unggah lagi file yang sama.`
            : `Sheet ini berisi ${event.squadsWithoutCategory} tim beregu, tetapi ${category.name} di turnamen ini kategori perorangan. Buat kategori beregu dengan kode lain, samakan nama sheet dengan kode itu, lalu unggah lagi.`);
          continue;
        }
        if (category === undefined) {
          if (!acceptsCategories(tournament.status)) {
            entry.action = 'BLOCKED';
            entry.notes.push(`Kategori ${event.code} belum ada, dan turnamen ini sudah tidak menerima kategori baru.`);
            continue;
          }
          category = await tournamentService.insertCategory(db, tournamentId, {
            name: event.code,
            code: event.code,
            discipline: event.discipline,
            competitionMode: 'INDIVIDUAL',
            minTeams: 2,
            displayOrder: nextOrder,
          }, actor, requestId);
          nextOrder += 1;
          existingCategories.push(category);
          entry.action = 'CREATE';
        }
        entry.categoryId = category.id;
        entry.categoryName = category.name;
        if ((category.competitionMode === 'TEAM') !== event.team) {
          entry.action = 'BLOCKED';
          entry.notes.push(`Jenis kategori ${category.name} baru saja diubah. Unggah lagi file ini.`);
          continue;
        }
        // A team category's discipline says nothing about its squads.
        if (!event.team && category.discipline !== event.discipline) {
          entry.action = 'BLOCKED';
          entry.notes.push(`Di file ${kind(event.discipline)}, tetapi kategori ${category.name} di sini ${kind(category.discipline)}.`);
          continue;
        }
        const locked = category.status !== 'DRAFT' && category.status !== 'REGISTRATION';
        if (locked) entry.action = 'LOCKED';
        // Squads of the wrong size are dropped here, before their players are created.
        const { rosterSize, rosterMaxSize } = category;
        const fitting = !event.team || locked ? event.entries : event.entries.filter((item) => {
          const problem = squadSizeProblem(rosterSize ?? 1, rosterMaxSize, item.players.length);
          if (problem !== null) plan.skipped.push({ sheet: event.sheets[0]!, row: item.row, reason: `${entryLabel(item)}: ${problem}` });
          return problem === null;
        });
        usable.push({ event: { ...event, entries: fitting }, entry, category, locked });
      }

      // --- Players: found by link, read once ---------------------------------------------
      // Each person of the file (by identity), with every name key the file writes them under.
      const people = new Map<string, { player: DrawingPlayer; nameKeys: Set<string>; needed: boolean }>();
      for (const { event, locked } of usable) for (const entry of event.entries) for (const player of entry.players) {
        const key = identity(player);
        const person = people.get(key) ?? { player, nameKeys: new Set<string>(), needed: false };
        person.nameKeys.add(nameKey(player));
        // Only an open category creates players; a locked one only compares.
        if (!locked) person.needed = true;
        people.set(key, person);
      }
      const fileIds = [...people.keys()].map(memberIdOf).filter((id): id is string => id !== null);
      const fileNames = [...people.values()].flatMap((person) => [...person.nameKeys]);
      const idLinks = new Map<string, string>();
      const nameLinks = new Map<string, string>();
      const linkFilters = [
        ...(fileIds.length === 0 ? [] : [and(isNull(externalLinks.scopeId), inArray(externalLinks.externalId, fileIds))]),
        ...(fileNames.length === 0 ? [] : [and(eq(externalLinks.scopeId, communityId), inArray(externalLinks.externalId, fileNames))]),
      ];
      const linkRows = linkFilters.length === 0 ? [] : await db.select({ externalId: externalLinks.externalId, scopeId: externalLinks.scopeId, localId: externalLinks.localId })
        .from(externalLinks)
        .where(and(eq(externalLinks.source, 'PBSI'), eq(externalLinks.entityType, 'PLAYER'), or(...linkFilters)));
      for (const row of linkRows) (row.scopeId === null ? idLinks : nameLinks).set(row.externalId, row.localId);
      const linkedIds = [...new Set(linkRows.map((row) => row.localId))];
      const livePlayers = new Map((linkedIds.length === 0 ? [] : await db.select({ id: players.id, fullName: players.fullName }).from(players).where(and(inArray(players.id, linkedIds), isNull(players.deletedAt)))).map((row) => [row.id, row]));

      const resolved = new Map<string, string>();
      const matchedPeople: { key: string; localId: string }[] = [];
      const toCreate: string[] = [];
      for (const [key, person] of people) {
        const memberId = memberIdOf(key);
        const byId = memberId === null ? undefined : idLinks.get(memberId);
        const byName = [...person.nameKeys].map((name) => nameLinks.get(name)).find((id) => id !== undefined && livePlayers.has(id));
        const local = (byId === undefined ? undefined : livePlayers.get(byId)) ?? (byName === undefined ? undefined : livePlayers.get(byName));
        if (local !== undefined) {
          if (normaliseName(local.fullName) !== normaliseName(person.player.name)) {
            plan.warnings.push(`${memberId === null ? person.player.name : `Member ID ${memberId}`}: di aplikasi bernama "${local.fullName}", di file "${person.player.name}". Nama di aplikasi tidak diubah.`);
          }
          resolved.set(key, local.id);
          matchedPeople.push({ key, localId: local.id });
        } else if (person.needed) {
          toCreate.push(key);
        }
      }
      plan.playersMatched = matchedPeople.length;
      plan.playersToCreate = toCreate.length;

      // New players, their club, stewardship and profile: one insert per table.
      if (toCreate.length > 0) {
        const clubNames = new Map<string, string>();
        for (const key of toCreate) {
          const club = people.get(key)!.player.club;
          if (club !== null && !clubNames.has(normaliseName(club))) clubNames.set(normaliseName(club), club.trim());
        }
        const clubIds = new Map<string, string>();
        if (clubNames.size > 0) {
          const lowered = [...clubNames.values()].map((name) => name.toLowerCase());
          const found = await db.select({ id: clubs.id, name: clubs.name }).from(clubs).where(inArray(sql`lower(btrim(${clubs.name}))`, lowered));
          for (const row of found) {
            const key = normaliseName(row.name);
            if (!clubIds.has(key)) clubIds.set(key, row.id);
          }
          const missing = [...clubNames].filter(([key]) => !clubIds.has(key)).map(([key, name]) => {
            const id = context.id();
            clubIds.set(key, id);
            return { id, name, createdByCommunityId: communityId, createdBy: actor.id };
          });
          for (const rows of chunks(missing)) await db.insert(clubs).values(rows);
        }

        const playerRows: (typeof players.$inferInsert)[] = [];
        const stewardRows: (typeof playerStewardships.$inferInsert)[] = [];
        const affiliationRows: (typeof playerAffiliations.$inferInsert)[] = [];
        const profileRows: (typeof communityPlayerProfiles.$inferInsert)[] = [];
        for (const key of toCreate) {
          const { player } = people.get(key)!;
          const playerId = context.id();
          resolved.set(key, playerId);
          playerRows.push({ id: playerId, originCommunityId: communityId, fullName: player.name });
          stewardRows.push({ id: context.id(), communityId, playerId, grantReason: 'CREATED', grantedBy: actor.id });
          if (player.club !== null) affiliationRows.push({ id: context.id(), playerId, clubId: clubIds.get(normaliseName(player.club))!, isPrimary: true, recordedByCommunityId: communityId, recordedBy: actor.id });
          if (player.gender !== null || player.birthDate !== null) profileRows.push({ id: context.id(), communityId, playerId, gender: player.gender, birthDate: player.birthDate });
        }
        for (const rows of chunks(playerRows)) await db.insert(players).values(rows);
        for (const rows of chunks(stewardRows)) await db.insert(playerStewardships).values(rows);
        for (const rows of chunks(affiliationRows)) await db.insert(playerAffiliations).values(rows);
        for (const rows of chunks(profileRows)) await db.insert(communityPlayerProfiles).values(rows);
      }

      // Profiles of players found again: fill only what is still empty.
      const profileTargets = matchedPeople.filter(({ key }) => people.get(key)!.player.gender !== null || people.get(key)!.player.birthDate !== null);
      if (profileTargets.length > 0) {
        const profiles = new Map((await db.select().from(communityPlayerProfiles).where(and(eq(communityPlayerProfiles.communityId, communityId), inArray(communityPlayerProfiles.playerId, profileTargets.map((target) => target.localId))))).map((row) => [row.playerId, row]));
        const inserts: (typeof communityPlayerProfiles.$inferInsert)[] = [];
        for (const { key, localId } of profileTargets) {
          const { player } = people.get(key)!;
          const profile = profiles.get(localId);
          if (profile === undefined) {
            if (!inserts.some((row) => row.playerId === localId)) inserts.push({ id: context.id(), communityId, playerId: localId, gender: player.gender, birthDate: player.birthDate });
            continue;
          }
          const changes = {
            ...(profile.gender === null && player.gender !== null ? { gender: player.gender } : {}),
            ...(profile.birthDate === null && player.birthDate !== null ? { birthDate: player.birthDate } : {}),
          };
          if (Object.keys(changes).length > 0) await db.update(communityPlayerProfiles).set({ ...changes, updatedAt: nowIso }).where(eq(communityPlayerProfiles.id, profile.id));
        }
        for (const rows of chunks(inserts)) await db.insert(communityPlayerProfiles).values(rows);
      }

      // Links: member id (shared by every community) and name key (this community's).
      const linkInserts: (typeof externalLinks.$inferInsert)[] = [];
      const link = async (links: Map<string, string>, externalId: string, scopeId: string | null, localId: string) => {
        const current = links.get(externalId);
        if (current === localId) return;
        if (current === undefined) {
          linkInserts.push({ id: context.id(), source: 'PBSI', entityType: 'PLAYER', externalId, scopeId, localId, lastSyncedAt: nowIso });
        } else {
          await db.update(externalLinks).set({ localId, lastSyncedAt: nowIso }).where(and(
            eq(externalLinks.source, 'PBSI'),
            eq(externalLinks.entityType, 'PLAYER'),
            eq(externalLinks.externalId, externalId),
            scopeId === null ? isNull(externalLinks.scopeId) : eq(externalLinks.scopeId, scopeId),
          ));
        }
        links.set(externalId, localId);
      };
      for (const [key, localId] of resolved) {
        const memberId = memberIdOf(key);
        if (memberId !== null) await link(idLinks, memberId, null, localId);
        for (const name of people.get(key)!.nameKeys) await link(nameLinks, name, communityId, localId);
      }
      for (const rows of chunks(linkInserts)) await db.insert(externalLinks).values(rows);

      // --- Registrations and teams -----------------------------------------------------
      const categoryIds = usable.map((item) => item.category.id);
      const activeRows: ActiveRegistration[] = categoryIds.length === 0 ? [] : await db.select().from(registrations).where(and(inArray(registrations.categoryId, categoryIds), inArray(registrations.status, [...ACTIVE_REGISTRATION])));
      const teamCounts = new Map((categoryIds.length === 0 ? [] : await db.select({ categoryId: teams.categoryId, value: count() }).from(teams).where(and(inArray(teams.categoryId, categoryIds), eq(teams.status, 'ACTIVE'))).groupBy(teams.categoryId)).map((row) => [row.categoryId, row.value]));
      const playersOf = (row: ActiveRegistration) => [row.playerOneId, row.playerTwoId].filter((id): id is string => id !== null);
      const samePair = (row: ActiveRegistration, ids: readonly string[]) => [...playersOf(row)].sort().join() === [...ids].sort().join();

      // Squads have a roster instead of a registration.
      const squads = new Map<string, { teamId: string; categoryId: string; displayName: string; playerIds: string[] }>();
      const teamCategoryIds = usable.filter((item) => item.event.team).map((item) => item.category.id);
      if (teamCategoryIds.length > 0) {
        const rows = await db
          .select({ teamId: teams.id, categoryId: teams.categoryId, displayName: teams.displayName, playerId: teamRosterMembers.playerId })
          .from(teams)
          .leftJoin(teamRosterMembers, eq(teamRosterMembers.teamId, teams.id))
          .where(inArray(teams.categoryId, teamCategoryIds));
        for (const row of rows) {
          const squad = squads.get(row.teamId) ?? { teamId: row.teamId, categoryId: row.categoryId, displayName: row.displayName, playerIds: [] };
          if (row.playerId !== null) squad.playerIds.push(row.playerId);
          squads.set(row.teamId, squad);
        }
      }

      /** `registrationId` is null for a squad. */
      interface NewTeam { readonly categoryId: string; readonly teamId: string; readonly registrationId: string | null; readonly playerIds: readonly string[]; readonly item: DrawingEntry }
      interface FileSeed { teamId: string | null; readonly registrationId: string | null; readonly seed: number }
      const newTeams: NewTeam[] = [];
      const toConfirm: { registrationId: string; item: DrawingEntry; categoryId: string }[] = [];
      const fileSeeds = new Map<string, FileSeed[]>();

      for (const { event, entry, category, locked } of usable) {
        const active = activeRows.filter((row) => row.categoryId === category.id);
        const matched = new Set<string>();
        const seeds: FileSeed[] = [];
        fileSeeds.set(category.id, seeds);
        let teamsNow = teamCounts.get(category.id) ?? 0;
        const hasRoom = () => category.maxTeams === null || teamsNow < category.maxTeams;
        const sheet = event.sheets[0]!;
        let missingWhileLocked = 0;

        for (const item of event.team ? event.entries : []) {
          const ids = item.players.map((player) => resolved.get(identity(player))).filter((id): id is string => id !== undefined);
          const here = [...squads.values()].filter((squad) => squad.categoryId === category.id);
          const existing = ids.length === item.players.length ? here.find((squad) => [...squad.playerIds].sort().join() === [...ids].sort().join()) : undefined;
          if (existing !== undefined) {
            entry.unchanged += 1;
            matched.add(existing.teamId);
            if (!locked && item.seed !== null) seeds.push({ teamId: existing.teamId, registrationId: null, seed: item.seed });
            continue;
          }
          if (locked) {
            missingWhileLocked += 1;
            continue;
          }
          if (new Set(ids).size !== ids.length) {
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: dua nama mengarah ke pemain yang sama di aplikasi` });
            continue;
          }
          const namesake = here.find((squad) => normaliseName(squad.displayName) === normaliseName(item.squadName!));
          if (namesake !== undefined) {
            matched.add(namesake.teamId);
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: skuad ini sudah terdaftar dengan susunan pemain yang berbeda. Ubah skuadnya di halaman kategori.` });
            continue;
          }
          const clash = here.find((squad) => squad.playerIds.some((id) => ids.includes(id)));
          if (clash !== undefined) {
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: ada pemainnya yang sudah terdaftar di skuad ${clash.displayName}` });
            continue;
          }
          if (!hasRoom()) {
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: ${category.name} sudah penuh (${category.maxTeams} tim)` });
            continue;
          }
          const teamId = context.id();
          newTeams.push({ categoryId: category.id, teamId, registrationId: null, playerIds: ids, item });
          squads.set(teamId, { teamId, categoryId: category.id, displayName: item.squadName!, playerIds: ids });
          matched.add(teamId);
          teamsNow += 1;
          entry.teamsToCreate += 1;
          if (item.seed !== null) seeds.push({ teamId, registrationId: null, seed: item.seed });
        }

        for (const item of event.team ? [] : event.entries) {
          const ids = item.players.map((player) => resolved.get(identity(player))).filter((id): id is string => id !== undefined);
          const existing = ids.length === item.players.length ? active.find((row) => samePair(row, ids)) : undefined;
          if (locked) {
            if (existing?.status === 'CONFIRMED') {
              entry.unchanged += 1;
              matched.add(existing.id);
            } else {
              missingWhileLocked += 1;
            }
            continue;
          }
          if (new Set(ids).size !== ids.length) {
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: kedua nama mengarah ke pemain yang sama di aplikasi` });
            continue;
          }
          if (existing !== undefined) {
            matched.add(existing.id);
            if (existing.status === 'CONFIRMED') {
              entry.unchanged += 1;
              if (item.seed !== null) seeds.push({ teamId: existing.teamId, registrationId: null, seed: item.seed });
              continue;
            }
            if (!hasRoom()) {
              plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: ${category.name} sudah penuh (${category.maxTeams} tim)` });
              continue;
            }
            toConfirm.push({ registrationId: existing.id, item, categoryId: category.id });
            teamsNow += 1;
            entry.teamsToCreate += 1;
            if (item.seed !== null) seeds.push({ teamId: null, registrationId: existing.id, seed: item.seed });
            continue;
          }
          const clash = active.find((row) => playersOf(row).some((id) => ids.includes(id)));
          if (clash !== undefined) {
            const names = [clash.playerOneSnapshot, clash.playerTwoSnapshot].map((snapshot) => (snapshot as { fullName?: string } | null)?.fullName).filter(Boolean).join(' / ');
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: pemainnya sudah terdaftar di ${category.name}${names === '' ? '' : ` sebagai ${names}`}. Bila pasangannya berubah, pakai "Ganti pemain" di halaman tim.` });
            continue;
          }
          if (!hasRoom()) {
            plan.skipped.push({ sheet, row: item.row, reason: `${entryLabel(item)}: ${category.name} sudah penuh (${category.maxTeams} tim)` });
            continue;
          }
          const created = { categoryId: category.id, teamId: context.id(), registrationId: context.id(), playerIds: ids, item } satisfies NewTeam;
          newTeams.push(created);
          active.push({ id: created.registrationId, categoryId: category.id, status: 'CONFIRMED', teamId: created.teamId, playerOneId: ids[0]!, playerTwoId: ids[1] ?? null, playerOneSnapshot: null, playerTwoSnapshot: null });
          matched.add(created.registrationId);
          teamsNow += 1;
          entry.teamsToCreate += 1;
          if (item.seed !== null) seeds.push({ teamId: created.teamId, registrationId: null, seed: item.seed });
        }

        if (locked) {
          entry.notes.push(missingWhileLocked === 0
            ? 'Undian kategori ini sudah dilakukan; semua peserta di file sudah terdaftar.'
            : `Undian kategori ini sudah dilakukan, jadi ${missingWhileLocked} peserta di file yang belum terdaftar tidak ditambahkan.`);
          continue;
        }
        const notInFile = event.team
          ? [...squads.values()].filter((squad) => squad.categoryId === category.id && !matched.has(squad.teamId)).length
          : active.filter((row) => !matched.has(row.id)).length;
        if (notInFile > 0) entry.notes.push(`${notInFile} ${event.team ? 'skuad' : 'pendaftaran'} di kategori ini tidak ada di file; dibiarkan (tidak dihapus).`);
      }

      // Registrations waiting for a decision that the file confirms (rare): one by one.
      for (const { registrationId, item, categoryId } of toConfirm) {
        const confirmed = await registrationService.confirmIn(db, registrationId, { clubName: clubNameOf(item) }, actor, requestId);
        for (const seed of fileSeeds.get(categoryId) ?? []) if (seed.registrationId === registrationId) seed.teamId = confirmed.teamId;
        touchedCategories.add(categoryId);
      }

      // Seeds. On teams that already exist they are updated, a seed held by another team
      // being taken from it first; new teams get theirs when inserted below.
      const newTeamSeed = new Map<string, number>();
      for (const { entry, category, locked } of usable) {
        if (locked) continue;
        const seeds = (fileSeeds.get(category.id) ?? []).filter((seed) => seed.teamId !== null);
        if (seeds.length === 0) continue;
        entry.seeded = seeds.length;
        const fresh = new Set(newTeams.filter((team) => team.categoryId === category.id).map((team) => team.teamId));
        const wanted = new Map(seeds.map((seed) => [seed.teamId!, seed.seed]));
        for (const seed of seeds) if (fresh.has(seed.teamId!)) newTeamSeed.set(seed.teamId!, seed.seed);
        const teamRows = await db.select({ id: teams.id, seed: teams.seed, displayName: teams.displayName }).from(teams).where(eq(teams.categoryId, category.id));
        const seedOwner = new Map(seeds.map((seed) => [seed.seed, seed.teamId!]));
        for (const holder of teamRows) {
          if (holder.seed === null || wanted.get(holder.id) === holder.seed) continue;
          const owner = seedOwner.get(holder.seed);
          // Cleared when the file gives its seed to another team, or this team another seed.
          if (owner === undefined && !wanted.has(holder.id)) continue;
          await db.update(teams).set({ seed: null }).where(eq(teams.id, holder.id));
          if (!wanted.has(holder.id)) entry.notes.push(`Unggulan ${holder.seed} dipindah dari ${holder.displayName} sesuai file.`);
          holder.seed = null;
          touchedCategories.add(category.id);
        }
        for (const holder of teamRows) {
          const seed = wanted.get(holder.id);
          if (seed === undefined || holder.seed === seed) continue;
          await db.update(teams).set({ seed }).where(eq(teams.id, holder.id));
          holder.seed = seed;
          touchedCategories.add(category.id);
        }
      }

      // New teams: snapshots of every player at once, then one insert per table.
      if (newTeams.length > 0) {
        const identities = await loadSharedIdentities(db, newTeams.flatMap((team) => team.playerIds));
        const teamRows: (typeof teams.$inferInsert)[] = [];
        const memberRows: (typeof teamMembers.$inferInsert)[] = [];
        const registrationRows: (typeof registrations.$inferInsert)[] = [];
        const rosterRows: (typeof teamRosterMembers.$inferInsert)[] = [];
        const notes = `Diimpor dari drawing (${input.fileName.slice(0, 120)})`;
        for (const team of newTeams) {
          const snapshots: RegistrationPlayerSnapshot[] = team.playerIds.map((id) => snapshotOf(identities.get(id)!, team.registrationId === null ? 'CONFIRMATION' : 'REGISTRATION', now));
          teamRows.push({
            id: team.teamId,
            categoryId: team.categoryId,
            displayName: team.item.squadName ?? snapshots.map((snapshot) => snapshot.displayName ?? snapshot.fullName).join(' / ').slice(0, 200),
            clubName: clubNameOf(team.item),
            seed: newTeamSeed.get(team.teamId) ?? null,
          });
          touchedCategories.add(team.categoryId);
          if (team.registrationId === null) {
            team.playerIds.forEach((playerId, index) => {
              rosterRows.push({ id: context.id(), teamId: team.teamId, categoryId: team.categoryId, playerId, position: index + 1, snapshot: snapshots[index] });
            });
            continue;
          }
          team.playerIds.forEach((playerId, index) => {
            memberRows.push({ id: context.id(), teamId: team.teamId, categoryId: team.categoryId, playerId, position: index + 1, snapshot: snapshots[index] });
          });
          registrationRows.push({
            id: team.registrationId,
            categoryId: team.categoryId,
            status: 'CONFIRMED',
            playerOneId: team.playerIds[0]!,
            playerTwoId: team.playerIds[1] ?? null,
            teamId: team.teamId,
            paymentStatus: 'UNPAID',
            notes,
            playerOneSnapshot: snapshots[0],
            playerTwoSnapshot: snapshots[1] ?? null,
            decidedAt: nowIso,
            decidedBy: actor.id,
          });
        }
        for (const rows of chunks(teamRows)) await db.insert(teams).values(rows);
        for (const rows of chunks(memberRows)) await db.insert(teamMembers).values(rows);
        for (const rows of chunks(registrationRows)) await db.insert(registrations).values(rows);
        for (const rows of chunks(rosterRows)) await db.insert(teamRosterMembers).values(rows);

        // One audit row per confirmed registration or new squad, as doing it by hand would write.
        const actorRole = (await getMembershipRole(db, actor.id, communityId)) ?? null;
        const auditRows: (typeof auditLog.$inferInsert)[] = registrationRows.map((row) => ({
          id: context.id(),
          actorId: actor.id,
          actorRole,
          action: 'CONFIRM',
          entityType: 'REGISTRATION',
          entityId: row.id,
          tournamentId,
          categoryId: row.categoryId,
          beforeState: null,
          afterState: row,
          reason: 'Diimpor dari drawing peserta',
          requestId,
        }));
        for (const team of newTeams) {
          if (team.registrationId !== null) continue;
          auditRows.push({ id: context.id(), actorId: actor.id, actorRole, action: 'CREATE', entityType: 'TEAM', entityId: team.teamId, tournamentId, categoryId: team.categoryId, beforeState: null, afterState: { displayName: team.item.squadName, playerIds: team.playerIds }, reason: 'Diimpor dari drawing peserta', requestId });
        }
        for (const rows of chunks(auditRows)) await db.insert(auditLog).values(rows);
      }

      for (const { entry, category } of usable) if (entry.action === 'CREATE') touchedCategories.add(category.id);
      if (!apply) throw new DryRun(plan);
      return plan;
    };

    let plan: ParticipantImportPlan;
    try {
      plan = await context.db.transaction(execute);
    } catch (cause) {
      if (cause instanceof DryRun) return cause.plan;
      throw cause;
    }
    await context.realtime.tournamentChanged(tournamentId);
    for (const categoryId of touchedCategories) await context.realtime.categoryChanged(categoryId);
    return plan;
  }

  return {
    /** Exactly what `commit` would do, computed in a transaction that is rolled back. */
    preview: (tournamentId: string, input: ParticipantImportRequest, actor: Principal) => run(tournamentId, input, actor, false),
    commit: (tournamentId: string, input: ParticipantImportRequest, actor: Principal, requestId?: string) => run(tournamentId, input, actor, true, requestId),
  };
}

export type ParticipantImportService = ReturnType<typeof createParticipantImportService>;
