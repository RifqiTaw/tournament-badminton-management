/**
 * Development helper: fills one INDIVIDUAL category with confirmed registrations built
 * from players already in the directory, so an organiser can try the draw, schedule and
 * bracket without typing every entry by hand.
 *
 * Usage: npm run db:seed:registrations -w @tournament/database -- <categoryId> [count]
 *
 * It writes exactly what the API's register + confirm flow writes: the registration with
 * frozen player snapshots, the team, and its members (snapshot copied). It refuses a
 * category that already has registrations or teams, so it never runs twice by accident.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { createDatabase } from './connection.js';
import {
  clubs,
  playerAffiliations,
  players,
  registrations,
  teamMembers,
  teams,
  tournamentCategories,
} from './schema.js';

/** Players picked first, best grade first; anyone else follows. */
const GRADE_PRIORITY = ['B+', 'C+'];

async function main(): Promise<void> {
  const [categoryId, countArgument] = process.argv.slice(2);
  if (categoryId === undefined) throw new Error('Pakai: seed-category-registrations <categoryId> [jumlah]');
  const count = countArgument === undefined ? 64 : Number(countArgument);
  if (!Number.isInteger(count) || count < 1) throw new Error('Jumlah pendaftaran harus bilangan bulat positif');

  const connection = createDatabase();
  try {
    const { db } = connection;
    const category = (await db.select().from(tournamentCategories).where(eq(tournamentCategories.id, categoryId)))[0];
    if (category === undefined) throw new Error('Kategori tidak ditemukan');
    if (category.competitionMode !== 'INDIVIDUAL') throw new Error('Hanya untuk kategori perorangan (tunggal/ganda)');
    if (category.maxTeams !== null && count > category.maxTeams) throw new Error(`Kategori ini maksimal ${category.maxTeams} tim`);

    const existing = [
      ...(await db.select({ id: registrations.id }).from(registrations).where(eq(registrations.categoryId, categoryId)).limit(1)),
      ...(await db.select({ id: teams.id }).from(teams).where(eq(teams.categoryId, categoryId)).limit(1)),
    ];
    if (existing.length > 0) throw new Error('Kategori ini sudah punya pendaftaran atau tim; seeder dibatalkan agar data tidak dobel');

    const perTeam = category.discipline === 'DOUBLES' ? 2 : 1;
    const needed = count * perTeam;
    const candidates = await db.select().from(players).where(isNull(players.deletedAt)).orderBy(asc(players.fullName));
    const rank = (grade: string | null) => {
      const index = grade === null ? -1 : GRADE_PRIORITY.indexOf(grade);
      return index === -1 ? GRADE_PRIORITY.length : index;
    };
    const picked = [...candidates].sort((a, b) => rank(a.gradeLabel) - rank(b.gradeLabel)).slice(0, needed);
    if (picked.length < needed) throw new Error(`Butuh ${needed} pemain, hanya ada ${picked.length}`);

    // Same club label the API snapshots: current primary club, else the legacy free text.
    const affiliations = await db
      .select({ playerId: playerAffiliations.playerId, club: clubs })
      .from(playerAffiliations)
      .innerJoin(clubs, eq(playerAffiliations.clubId, clubs.id))
      .where(and(inArray(playerAffiliations.playerId, picked.map((player) => player.id)), eq(playerAffiliations.isPrimary, true), isNull(playerAffiliations.endedAt)));
    const primaryClub = new Map(affiliations.map((row) => [row.playerId, row.club]));

    const start = Date.now();
    const snapshotOf = (player: (typeof picked)[number]) => {
      const club = primaryClub.get(player.id);
      const legacy = player.legacyClubName?.trim();
      return {
        schemaVersion: 1,
        source: 'REGISTRATION',
        capturedAt: new Date(start).toISOString(),
        playerId: player.id,
        fullName: player.fullName,
        displayName: player.displayName,
        gradeLabel: player.gradeLabel,
        gradeScheme: player.gradeScheme,
        club: club !== undefined ? { id: club.id, name: club.name } : legacy ? { id: null, name: legacy } : null,
        city: player.city,
        country: player.country,
      };
    };

    await db.transaction(async (transaction) => {
      for (let index = 0; index < count; index += 1) {
        const members = picked.slice(index * perTeam, index * perTeam + perTeam);
        const snapshots = members.map(snapshotOf);
        const teamId = randomUUID();
        // A second apart, so the registration list keeps the seeded order.
        const at = new Date(start + index * 1000).toISOString();
        await transaction.insert(teams).values({
          id: teamId,
          categoryId,
          displayName: snapshots.map((snapshot) => snapshot.displayName ?? snapshot.fullName).join(' / '),
          clubName: snapshots[0]?.club?.name ?? null,
        });
        await transaction.insert(teamMembers).values(members.map((player, position) => ({
          id: randomUUID(),
          teamId,
          categoryId,
          playerId: player.id,
          position: position + 1,
          snapshot: snapshots[position],
        })));
        await transaction.insert(registrations).values({
          id: randomUUID(),
          categoryId,
          status: 'CONFIRMED',
          playerOneId: members[0]!.id,
          playerTwoId: members[1]?.id ?? null,
          teamId,
          playerOneSnapshot: snapshots[0],
          playerTwoSnapshot: snapshots[1] ?? null,
          submittedAt: at,
          decidedAt: at,
        });
      }
    });
    console.log(`Selesai: ${count} pendaftaran terkonfirmasi (${needed} pemain) di kategori ${category.name}.`);
  } finally {
    await connection.client.end();
  }
}

await main();
