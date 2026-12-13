import { resolveTimeZone, type ScheduleImportOptions, type ScheduleImportPlan } from '@tournament/contracts';
import {
  importEventAliases,
  importTeamAliases,
  matches,
  players,
  stages,
  teamMembers,
  teamRosterMembers,
  teams,
  tournamentCategories,
  tournaments,
} from '@tournament/database';
import { freezeStageConfiguration, type TournamentConfiguration } from '@tournament/domain';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import type { ApplicationContext, Principal } from '../context.js';
import { fail } from '../errors.js';
import { writeAudit } from '../persistence.js';
import { loadEffectiveConfiguration } from '../tournament-service.js';
import { importedScoring, refreshImportedRules } from './imported-rules.js';
import { removeUnstartedImported } from './remove-imported.js';
import { OrderOfPlayError, parseOrderOfPlay, slotsFit, splitPairingRef, type OrderOfPlayRow, type OrderOfPlaySide } from './order-of-play.js';
import { matchTeam, normaliseName, sideKey, type TeamCandidate, type TeamSuggestion } from './team-matching.js';
import { readSpreadsheet } from './spreadsheet.js';
import { SpreadsheetReadError } from './xlsx-reader.js';

/** The stage that holds a category's imported matches; the source system keeps the draw. */
export const IMPORT_STAGE_NAME = 'Jadwal impor';

const OPEN = new Set(['SCHEDULED', 'READY']);

type MatchedBy = 'SAVED' | 'AUTO' | 'CHOSEN' | 'NONE';

interface TeamEntry {
  key: string;
  categoryId: string;
  source: string;
  teamId: string | null;
  matchedBy: MatchedBy;
  suggestions: TeamSuggestion[];
  matches: number;
}

const sideLabel = (side: OrderOfPlaySide) => side.names.join('+') + (side.clubs.length > 0 ? ` (${side.clubs.join('/')})` : '');

export function createScheduleImportService(context: ApplicationContext) {
  async function plan(tournamentId: string, input: ScheduleImportOptions) {
    const tournament = (await context.db.select({ timezone: tournaments.timezone, status: tournaments.status }).from(tournaments).where(eq(tournaments.id, tournamentId)).limit(1))[0];
    if (tournament === undefined) fail('NOT_FOUND', 'Turnamen tidak ditemukan');

    let file;
    try {
      file = parseOrderOfPlay(readSpreadsheet(Buffer.from(input.fileBase64, 'base64'), input.fileName), resolveTimeZone(tournament.timezone));
    } catch (error) {
      if (error instanceof SpreadsheetReadError || error instanceof OrderOfPlayError) fail('VALIDATION_FAILED', error.message);
      throw error;
    }
    if (file.rows.length === 0) fail('VALIDATION_FAILED', 'File tidak berisi pertandingan.');

    const categories = await context.db
      .select({ id: tournamentCategories.id, name: tournamentCategories.name, code: tournamentCategories.code, competitionMode: tournamentCategories.competitionMode })
      .from(tournamentCategories)
      .where(eq(tournamentCategories.tournamentId, tournamentId))
      .orderBy(asc(tournamentCategories.displayOrder), asc(tournamentCategories.name));
    const categoryIds = new Set(categories.map((category) => category.id));

    // Events → categories: this request's choice, then a saved one, then the same name.
    const savedEvents = new Map(
      (await context.db.select().from(importEventAliases).where(eq(importEventAliases.tournamentId, tournamentId)))
        .map((alias) => [alias.source, alias.categoryId]),
    );
    const chosenEvents = new Map(Object.entries(input.eventMappings).map(([source, categoryId]) => [normaliseName(source), categoryId]));
    const events = new Map<string, ScheduleImportPlan['events'][number]>();
    for (const row of file.rows) {
      const key = normaliseName(row.baseEvent);
      let entry = events.get(key);
      if (entry === undefined) {
        const chosen = chosenEvents.get(key);
        const saved = savedEvents.get(key);
        const named = categories.filter((category) => normaliseName(category.name) === key || normaliseName(category.code) === key);
        entry = chosen !== undefined && categoryIds.has(chosen)
          ? { source: row.baseEvent, categoryId: chosen, matchedBy: 'CHOSEN', matches: 0, groups: [] }
          : saved !== undefined && categoryIds.has(saved)
            ? { source: row.baseEvent, categoryId: saved, matchedBy: 'SAVED', matches: 0, groups: [] }
            : named.length === 1
              ? { source: row.baseEvent, categoryId: named[0]!.id, matchedBy: 'AUTO', matches: 0, groups: [] }
              : { source: row.baseEvent, categoryId: null, matchedBy: 'NONE', matches: 0, groups: [] };
        events.set(key, entry);
      }
      entry.matches += 1;
      if (row.group !== null && !entry.groups.includes(row.group)) entry.groups.push(row.group);
    }
    const categoryOf = (row: OrderOfPlayRow) => events.get(normaliseName(row.baseEvent))?.categoryId ?? null;
    const usedCategories = [...new Set([...events.values()].map((entry) => entry.categoryId).filter((id): id is string => id !== null))];

    // The teams of every category in play, with their players' names.
    const teamRows = usedCategories.length === 0 ? [] : await context.db
      .select({ id: teams.id, categoryId: teams.categoryId, displayName: teams.displayName })
      .from(teams)
      .where(and(inArray(teams.categoryId, usedCategories), eq(teams.status, 'ACTIVE')))
      .orderBy(asc(teams.displayName));
    const teamIds = teamRows.map((team) => team.id);
    const [pairs, rosters] = teamIds.length === 0 ? [[], []] : await Promise.all([
      context.db.select({ teamId: teamMembers.teamId, name: players.fullName }).from(teamMembers).innerJoin(players, eq(players.id, teamMembers.playerId)).where(inArray(teamMembers.teamId, teamIds)),
      context.db.select({ teamId: teamRosterMembers.teamId, name: players.fullName }).from(teamRosterMembers).innerJoin(players, eq(players.id, teamRosterMembers.playerId)).where(inArray(teamRosterMembers.teamId, teamIds)),
    ]);
    const playersOf = new Map<string, string[]>();
    for (const member of [...pairs, ...rosters]) playersOf.set(member.teamId, [...(playersOf.get(member.teamId) ?? []), member.name]);
    const candidates = new Map<string, TeamCandidate[]>();
    for (const team of teamRows) {
      candidates.set(team.categoryId, [...(candidates.get(team.categoryId) ?? []), { id: team.id, displayName: team.displayName, players: playersOf.get(team.id) ?? [] }]);
    }
    const teamCategory = new Map(teamRows.map((team) => [team.id, team.categoryId]));
    const savedTeams = new Map(
      (usedCategories.length === 0 ? [] : await context.db.select().from(importTeamAliases).where(inArray(importTeamAliases.categoryId, usedCategories)))
        .map((alias) => [`${alias.categoryId}::${alias.source}`, alias.teamId]),
    );

    // Each distinct team written in the file, resolved once.
    const teamEntries = new Map<string, TeamEntry>();
    const resolveSide = (categoryId: string, side: OrderOfPlaySide): TeamEntry => {
      const key = `${categoryId}::${sideKey(side.names)}`;
      let entry = teamEntries.get(key);
      if (entry === undefined) {
        const chosen = input.teamMappings[key];
        const saved = savedTeams.get(key);
        const found = matchTeam(side.names, candidates.get(categoryId) ?? []);
        const valid = (teamId: string | undefined) => teamId !== undefined && teamCategory.get(teamId) === categoryId;
        entry = valid(chosen)
          ? { key, categoryId, source: sideLabel(side), teamId: chosen!, matchedBy: 'CHOSEN', suggestions: found.suggestions, matches: 0 }
          : valid(saved)
            ? { key, categoryId, source: sideLabel(side), teamId: saved!, matchedBy: 'SAVED', suggestions: [], matches: 0 }
            : found.teamId !== null
              ? { key, categoryId, source: sideLabel(side), teamId: found.teamId, matchedBy: 'AUTO', suggestions: [], matches: 0 }
              : { key, categoryId, source: sideLabel(side), teamId: null, matchedBy: 'NONE', suggestions: found.suggestions, matches: 0 };
        teamEntries.set(key, entry);
      }
      entry.matches += 1;
      return entry;
    };

    // What is already here: imported matches to update, and app-made ones that forbid importing.
    const existing = usedCategories.length === 0 ? [] : await context.db
      .select()
      .from(matches)
      .where(and(inArray(matches.categoryId, usedCategories), isNotNull(matches.externalRef)));
    const byRef = new Map(existing.map((match) => [`${match.categoryId}|${match.externalRef!.toLowerCase()}`, match]));
    const appMade = usedCategories.length === 0 ? [] : await context.db
      .select({ categoryId: matches.categoryId, value: sql<number>`count(*)::int` })
      .from(matches)
      .where(and(inArray(matches.categoryId, usedCategories), isNull(matches.externalRef)))
      .groupBy(matches.categoryId);

    const problems: string[] = [];
    const warnings = [...file.warnings];
    const nameOf = new Map(categories.map((category) => [category.id, category.name]));
    for (const row of appMade) {
      if (row.value > 0) problems.push(`Kategori ${nameOf.get(row.categoryId)} sudah punya ${row.value} pertandingan dari undian aplikasi. Jadwal impor hanya untuk kategori yang undiannya dibuat di Tournament Planner.`);
    }
    for (const category of categories) {
      if (usedCategories.includes(category.id) && category.competitionMode === 'TEAM') problems.push(`Kategori ${category.name} adalah kategori beregu; impor jadwal belum mendukungnya.`);
    }
    if (tournament.status === 'COMPLETED') problems.push('Turnamen sudah selesai.');

    // Without match numbers, an undecided knockout slot ("A or B") is imported under the
    // pairs that may fill it. When a later file names the pair, it is that same match:
    // found here among the open matches of the same event and round, used once each.
    const exactRefs = new Set(file.rows.map((row) => row.externalRef.toLowerCase()));
    const claimed = new Set<string>();
    const undecidedMatch = (categoryId: string, row: OrderOfPlayRow) => {
      if (row.refKind !== 'PAIRING') return undefined;
      const now = splitPairingRef(row.externalRef);
      if (now === null) return undefined;
      const fits = existing.filter((match) => {
        if (match.categoryId !== categoryId || !OPEN.has(match.status) || claimed.has(match.id)) return false;
        if (exactRefs.has(match.externalRef!.toLowerCase())) return false; // still listed as it was
        const before = splitPairingRef(match.externalRef!);
        return before !== null && before.prefix === now.prefix && slotsFit(before.slots, now.slots);
      });
      return fits.length === 1 ? fits[0] : undefined;
    };

    const planned = file.rows.map((row) => {
      const categoryId = categoryOf(row);
      const home = categoryId === null || row.home === null ? null : resolveSide(categoryId, row.home);
      const away = categoryId === null || row.away === null ? null : resolveSide(categoryId, row.away);
      const homeTeamId = home?.teamId ?? null;
      const awayTeamId = away?.teamId ?? null;
      const current = categoryId === null ? undefined : byRef.get(`${categoryId}|${row.externalRef.toLowerCase()}`) ?? undecidedMatch(categoryId, row);
      if (current !== undefined) claimed.add(current.id);
      const changes: string[] = [];
      if (current !== undefined && current.externalRef!.toLowerCase() !== row.externalRef.toLowerCase()) changes.push('Lawan sudah ditentukan');
      let action: ScheduleImportPlan['matches'][number]['action'];
      if (categoryId === null || (home !== null && homeTeamId === null) || (away !== null && awayTeamId === null)) {
        action = 'BLOCKED';
      } else if (homeTeamId !== null && homeTeamId === awayTeamId) {
        action = 'BLOCKED';
        changes.push('Kedua sisi menunjuk tim yang sama');
      } else if (current === undefined) {
        action = 'CREATE';
      } else {
        const label = (teamId: string | null) => teamRows.find((team) => team.id === teamId)?.displayName ?? 'belum ditentukan';
        if (current.homeTeamId !== homeTeamId) changes.push(`Tim 1: ${label(current.homeTeamId)} → ${label(homeTeamId)}`);
        if (current.awayTeamId !== awayTeamId) changes.push(`Tim 2: ${label(current.awayTeamId)} → ${label(awayTeamId)}`);
        const before = current.scheduledAt === null ? null : new Date(current.scheduledAt).toISOString();
        if (before !== row.scheduledAt) changes.push('Jam main berubah');
        else if (row.scheduledAt === null && ((current.scheduledDay ?? null) !== row.scheduledDay || (current.turn ?? null) !== row.turn)) changes.push('Hari atau giliran berubah');
        if (current.roundLabel !== row.roundLabel) changes.push(`Babak: ${current.roundLabel} → ${row.roundLabel}`);
        action = !OPEN.has(current.status) ? 'LOCKED' : changes.length > 0 ? 'UPDATE' : 'UNCHANGED';
        if (action === 'LOCKED' && changes.length > 0) changes.unshift('Sudah dimainkan di sini; perbedaan dari file diabaikan');
      }
      return { row, categoryId, homeTeamId, awayTeamId, current, action, changes };
    });

    // One player twice at the same time, across every category: a clash in the file itself.
    const atTime = new Map<string, { ref: string; label: string }>();
    for (const { row } of planned) {
      if (row.scheduledAt === null) continue;
      const label = `${row.event} #${row.nr}`;
      for (const side of [row.home, row.away]) {
        for (const name of side?.names ?? []) {
          const key = `${row.scheduledAt}|${normaliseName(name)}`;
          const other = atTime.get(key);
          if (other !== undefined && other.ref !== row.externalRef) warnings.push(`${name} dijadwalkan di dua partai pada jam yang sama (${other.label} dan ${label}).`);
          else atTime.set(key, { ref: row.externalRef, label });
        }
      }
    }
    // Imported matches of the same days that the file no longer lists are kept, not deleted.
    const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: resolveTimeZone(tournament.timezone) });
    const days = new Set(file.rows.flatMap((row) => (row.scheduledAt !== null ? [dayOf.format(new Date(row.scheduledAt))] : row.scheduledDay !== null ? [row.scheduledDay] : [])));
    const listed = new Set(planned.filter((item) => item.categoryId !== null).map((item) => `${item.categoryId}|${item.row.externalRef.toLowerCase()}`));
    const dayOfMatch = (match: { scheduledAt: string | null; scheduledDay: string | null }) => (match.scheduledAt !== null ? dayOf.format(new Date(match.scheduledAt)) : match.scheduledDay);
    const missing = existing.filter((match) => OPEN.has(match.status) && dayOfMatch(match) !== null && days.has(dayOfMatch(match)!) && !listed.has(`${match.categoryId}|${match.externalRef!.toLowerCase()}`) && !claimed.has(match.id));
    if (missing.length > 0) warnings.push(`${missing.length} partai hasil impor sebelumnya di hari yang sama tidak ada di file ini. Partai itu tidak dihapus kecuali Anda mencentangnya di daftar "Partai lama yang tidak ada di file ini".`);
    // The same matches, named for the organiser to pick the ones to delete.
    const staleTeamIds = [...new Set(missing.flatMap((match) => [match.homeTeamId, match.awayTeamId]).filter((id): id is string => id !== null))];
    const staleTeams = new Map(
      (staleTeamIds.length === 0 ? [] : await context.db.select({ id: teams.id, displayName: teams.displayName }).from(teams).where(inArray(teams.id, staleTeamIds)))
        .map((team) => [team.id, team.displayName]),
    );
    const stale = missing
      .map((match) => ({
        id: match.id,
        categoryId: match.categoryId,
        // "EVENT#12", or "EVENT#RR1:pairs" from a file without an Nr column.
        event: match.externalRef!.replace(/#[^#]*$/, '').trim(),
        nr: match.matchNumber,
        roundLabel: match.roundLabel,
        scheduledAt: match.scheduledAt === null ? null : new Date(match.scheduledAt).toISOString(),
        scheduledDay: match.scheduledAt === null ? match.scheduledDay : null,
        turn: match.scheduledAt === null ? match.turn : null,
        home: match.homeTeamId === null ? null : staleTeams.get(match.homeTeamId) ?? 'Tim tidak dikenal',
        away: match.awayTeamId === null ? null : staleTeams.get(match.awayTeamId) ?? 'Tim tidak dikenal',
        called: match.calledAt !== null,
      }))
      .sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? '') || a.nr - b.nr);

    const unresolvedEvents = [...events.values()].filter((entry) => entry.categoryId === null).length;
    const unresolvedTeams = [...teamEntries.values()].filter((entry) => entry.teamId === null).length;
    const count = (action: string) => planned.filter((item) => item.action === action).length;
    const times = file.rows.map((row) => row.scheduledAt).filter((time): time is string => time !== null).sort();
    const result: ScheduleImportPlan = {
      file: { sheets: [...file.sheets], rows: file.rows.length, firstAt: times[0] ?? null, lastAt: times.at(-1) ?? null },
      categories: categories.map((category) => ({ id: category.id, name: category.name })),
      events: [...events.values()],
      teams: [...teamEntries.values()].sort((a, b) => Number(a.teamId !== null) - Number(b.teamId !== null) || a.source.localeCompare(b.source)),
      categoryTeams: Object.fromEntries(usedCategories.map((id) => [id, (candidates.get(id) ?? []).map((team) => ({ id: team.id, displayName: team.displayName }))])),
      matches: planned.map(({ row, categoryId, homeTeamId, awayTeamId, action, changes }) => ({
        sheet: row.sheet,
        line: row.line,
        event: row.event,
        nr: row.nr,
        round: row.round,
        roundLabel: row.roundLabel,
        scheduledAt: row.scheduledAt,
        scheduledDay: row.scheduledDay,
        turn: row.turn,
        categoryId,
        home: row.home === null ? null : sideLabel(row.home),
        away: row.away === null ? null : sideLabel(row.away),
        homeTeamId,
        awayTeamId,
        action,
        changes,
      })),
      stale,
      problems,
      warnings: [...new Set(warnings)],
      summary: { create: count('CREATE'), update: count('UPDATE'), unchanged: count('UNCHANGED'), locked: count('LOCKED'), blocked: count('BLOCKED') },
      ready: problems.length === 0 && unresolvedEvents === 0 && unresolvedTeams === 0 && count('BLOCKED') === 0,
      saved: false,
      removed: 0,
    };
    return { result, planned, events, teamEntries };
  }

  return {
    async preview(tournamentId: string, input: ScheduleImportOptions): Promise<ScheduleImportPlan> {
      return (await plan(tournamentId, input)).result;
    },

    async commit(tournamentId: string, input: ScheduleImportOptions, actor: Principal, requestId?: string): Promise<ScheduleImportPlan> {
      const { result, planned, events, teamEntries } = await plan(tournamentId, input);
      if (!result.ready) {
        fail('VALIDATION_FAILED', result.problems[0] ?? 'Masih ada kategori atau tim yang belum dipilih. Lengkapi dulu di pratinjau.');
      }
      // Only what the preview lists as stale can be deleted; one that started since
      // then is no longer listed, and the organiser looks again before saving.
      const staleIds = new Set(result.stale.map((match) => match.id));
      const removeIds = [...new Set(input.removeMatchIds)];
      if (removeIds.some((id) => !staleIds.has(id))) {
        fail('VALIDATION_FAILED', 'Sebagian partai lama yang dipilih untuk dihapus sudah tidak ada di daftar (mungkin sudah dimulai). Muat ulang pratinjau lalu pilih lagi.');
      }
      const now = context.now().toISOString();
      const touched = new Set(planned.filter((item) => item.action === 'CREATE' || item.action === 'UPDATE').map((item) => item.categoryId!));
      const refreshed: string[] = [];
      let removedRows: Awaited<ReturnType<typeof removeUnstartedImported>> = [];
      await context.db.transaction(async (transaction) => {
        // Each category gets one stage that holds its imported matches.
        const stageOf = new Map<string, string>();
        for (const categoryId of [...new Set(planned.map((item) => item.categoryId!))]) {
          const own = await transaction.select().from(stages).where(eq(stages.categoryId, categoryId));
          const holder = own.find((stage) => stage.name === IMPORT_STAGE_NAME);
          if (holder !== undefined) {
            stageOf.set(categoryId, holder.id);
            continue;
          }
          // A stage plan made for the app's own draw has no matches yet (checked above).
          if (own.length > 0) await transaction.delete(stages).where(eq(stages.categoryId, categoryId));
          const configuration = await loadEffectiveConfiguration(transaction, tournamentId, categoryId);
          const id = context.id();
          await transaction.insert(stages).values({
            id, categoryId, sequence: 1, name: IMPORT_STAGE_NAME, type: 'GROUP', status: 'ACTIVE',
            configSnapshot: freezeStageConfiguration(configuration), activatedAt: now,
          });
          stageOf.set(categoryId, id);
        }
        for (const categoryId of stageOf.keys()) {
          await transaction.update(tournamentCategories).set({ scheduleSource: 'IMPORT', updatedAt: now }).where(eq(tournamentCategories.id, categoryId));
        }

        // The organiser's pick of matches the new file no longer lists.
        removedRows = await removeUnstartedImported(context, transaction, actor, removeIds, 'Dihapus saat impor ulang jadwal', requestId);
        for (const row of removedRows) touched.add(row.categoryId);

        // Remember the organiser's choices for the next file.
        for (const [source, entry] of events) {
          if (entry.matchedBy !== 'CHOSEN' || entry.categoryId === null) continue;
          await transaction.insert(importEventAliases).values({ tournamentId, source, categoryId: entry.categoryId })
            .onConflictDoUpdate({ target: [importEventAliases.tournamentId, importEventAliases.source], set: { categoryId: entry.categoryId } });
        }
        for (const entry of teamEntries.values()) {
          if (entry.matchedBy !== 'CHOSEN' || entry.teamId === null) continue;
          const source = entry.key.slice(entry.categoryId.length + 2);
          await transaction.insert(importTeamAliases).values({ categoryId: entry.categoryId, source, teamId: entry.teamId })
            .onConflictDoUpdate({ target: [importTeamAliases.categoryId, importTeamAliases.source], set: { teamId: entry.teamId } });
        }

        const configurations = new Map<string, TournamentConfiguration>();
        const configurationOf = async (categoryId: string) => {
          if (!configurations.has(categoryId)) configurations.set(categoryId, await loadEffectiveConfiguration(transaction, tournamentId, categoryId));
          return configurations.get(categoryId)!;
        };
        for (const item of planned) {
          const { row, categoryId, homeTeamId, awayTeamId, current, action } = item;
          if (categoryId === null) continue;
          if (action === 'CREATE') {
            const configuration = await configurationOf(categoryId);
            await transaction.insert(matches).values({
              id: context.id(),
              tournamentId,
              categoryId,
              stageId: stageOf.get(categoryId)!,
              roundNumber: row.roundNumber,
              roundLabel: row.roundLabel,
              matchNumber: row.nr,
              homeTeamId,
              awayTeamId,
              scheduledAt: row.scheduledAt,
              scheduledDay: row.scheduledDay,
              turn: row.turn,
              externalRef: row.externalRef,
              playOrder: row.order,
              // The category's rules, and its rules for this round when it is a knockout round.
              scoringRulesSnapshot: importedScoring(configuration, row.roundNumber),
            });
          } else if (current !== undefined && (action === 'UPDATE' || (action === 'UNCHANGED' && current.playOrder !== row.order))) {
            await transaction.update(matches).set({
              // An undecided slot now decided keeps its match and takes the new name.
              externalRef: row.externalRef,
              homeTeamId,
              awayTeamId,
              scheduledAt: row.scheduledAt,
              scheduledDay: row.scheduledDay,
              turn: row.turn,
              roundLabel: row.roundLabel,
              roundNumber: row.roundNumber,
              matchNumber: row.nr,
              playOrder: row.order,
              revision: sql`${matches.revision} + 1`,
              updatedAt: now,
            }).where(eq(matches.id, current.id));
          }
        }
        // A moved round or rules changed since the last file: matches not started yet
        // follow the category's current rules.
        for (const categoryId of stageOf.keys()) {
          refreshed.push(...await refreshImportedRules(transaction, categoryId, await configurationOf(categoryId), now));
        }
        await writeAudit(context, transaction, actor, {
          action: 'IMPORT_SCHEDULE',
          entityType: 'TOURNAMENT',
          entityId: tournamentId,
          tournamentId,
          afterState: { fileName: input.fileName, summary: result.summary, removed: removedRows.length },
          requestId,
        });
      });
      for (const categoryId of touched) await context.realtime.categoryChanged(categoryId);
      for (const matchId of refreshed) await context.realtime.matchChanged(matchId);
      await context.realtime.tournamentChanged(tournamentId);
      return { ...result, saved: true, removed: removedRows.length, stale: result.stale.filter((match) => !removedRows.some((row) => row.id === match.id)) };
    },
  };
}

export type ScheduleImportService = ReturnType<typeof createScheduleImportService>;
