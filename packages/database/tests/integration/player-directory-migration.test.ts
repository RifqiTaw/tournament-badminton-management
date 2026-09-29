import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { applyPlayerDirectoryBackfill } from '../../src/player-directory-backfill.js';
import {
  clubs,
  communities,
  communityPlayerProfiles,
  playerAffiliations,
  players,
  playerStewardships,
  registrations,
  teamMembers,
} from '../../src/schema.js';
import { connection, expectDatabaseError, insertBaseRecords, resetDatabase } from './support.js';

beforeEach(resetDatabase);
afterAll(() => connection.client.end());

/**
 * Seeds pre-directory ("legacy") rows exactly as the previous application version wrote
 * them — private fields and free-text club on `players`, no stewardship, no profiles, no
 * snapshots — then runs the real 0008 backfill SQL against them.
 */
async function seedLegacyState() {
  const base = await insertBaseRecords(); // base.communityId organises the tournament
  const provenanceId = randomUUID();
  await connection.db.insert(communities).values({ id: provenanceId, name: 'PB Bedahulu Organiser', slug: `c-${provenanceId}` });
  const rifqi = randomUUID();
  const made = randomUUID();
  const orphan = randomUUID();
  await connection.db.insert(players).values([
    { id: rifqi, originCommunityId: provenanceId, fullName: 'Rifqi', displayName: 'Rifqi T', legacyClubName: 'PB Bedahulu', legacyContactEmail: 'rifqi@private.test', legacyContactPhone: '0811', legacyBirthDate: '1999-02-03', legacyGender: 'MALE', city: 'Denpasar', country: 'ID' },
    { id: made, originCommunityId: provenanceId, fullName: 'Made', legacyClubName: 'PB Bedahulu' },
    { id: orphan, originCommunityId: null, fullName: 'Orphan Player' },
  ]);
  const registrationId = randomUUID();
  await connection.db.insert(registrations).values({ id: registrationId, categoryId: base.categoryId, status: 'CONFIRMED', playerOneId: rifqi, playerTwoId: made, teamId: base.homeTeamId });
  const memberIds = [randomUUID(), randomUUID(), randomUUID()];
  await connection.db.insert(teamMembers).values([
    { id: memberIds[0]!, teamId: base.homeTeamId, categoryId: base.categoryId, playerId: rifqi, position: 1 },
    { id: memberIds[1]!, teamId: base.homeTeamId, categoryId: base.categoryId, playerId: made, position: 2 },
    { id: memberIds[2]!, teamId: base.awayTeamId, categoryId: base.categoryId, playerId: orphan, position: 1 },
  ]);
  return { base, provenanceId, rifqi, made, orphan, registrationId, memberIds };
}

describe('player directory backfill (migration 0008)', () => {
  it('grants stewardship and private profiles to the provenance community only', async () => {
    const seeded = await seedLegacyState();
    await applyPlayerDirectoryBackfill(connection.client);

    const stewards = await connection.db.select().from(playerStewardships);
    expect(stewards.map((row) => [row.playerId, row.communityId, row.grantReason]).sort()).toEqual(
      [[seeded.rifqi, seeded.provenanceId, 'BACKFILL_PROVENANCE'], [seeded.made, seeded.provenanceId, 'BACKFILL_PROVENANCE']].sort(),
    );

    // Only a player that actually had private data gets a profile, and only in its
    // provenance community — never in the community that registered it.
    const profiles = await connection.db.select().from(communityPlayerProfiles);
    expect(profiles).toEqual([expect.objectContaining({ playerId: seeded.rifqi, communityId: seeded.provenanceId, contactEmail: 'rifqi@private.test', contactPhone: '0811', birthDate: '1999-02-03', gender: 'MALE' })]);
    expect(profiles.some((row) => row.communityId === seeded.base.communityId)).toBe(false);
  });

  it('never merges or creates clubs from equal free-text names and preserves the original text', async () => {
    const seeded = await seedLegacyState();
    await applyPlayerDirectoryBackfill(connection.client);
    expect(await connection.db.select().from(clubs)).toHaveLength(0);
    const [rifqi] = await connection.db.select().from(players).where(eq(players.id, seeded.rifqi));
    expect(rifqi?.legacyClubName).toBe('PB Bedahulu');
    expect(rifqi?.legacyContactEmail).toBe('rifqi@private.test');
  });

  it('backfills marked snapshots without changing any id or reference', async () => {
    const seeded = await seedLegacyState();
    await applyPlayerDirectoryBackfill(connection.client);

    const [registration] = await connection.db.select().from(registrations).where(eq(registrations.id, seeded.registrationId));
    expect(registration).toMatchObject({ playerOneId: seeded.rifqi, playerTwoId: seeded.made, teamId: seeded.base.homeTeamId });
    expect(registration?.playerOneSnapshot).toMatchObject({ schemaVersion: 1, source: 'BACKFILL', playerId: seeded.rifqi, fullName: 'Rifqi', displayName: 'Rifqi T', club: { id: null, name: 'PB Bedahulu' }, city: 'Denpasar' });
    expect(registration?.playerTwoSnapshot).toMatchObject({ source: 'BACKFILL', playerId: seeded.made });
    for (const snapshot of [registration?.playerOneSnapshot, registration?.playerTwoSnapshot]) {
      const text = JSON.stringify(snapshot);
      for (const secret of ['rifqi@private.test', '0811', '1999-02-03', 'MALE']) expect(text).not.toContain(secret);
    }

    const members = await connection.db.select().from(teamMembers);
    expect(members.map((row) => row.id).sort()).toEqual([...seeded.memberIds].sort());
    const byPlayer = new Map(members.map((row) => [row.playerId, row]));
    expect(byPlayer.get(seeded.rifqi)?.snapshot).toEqual(registration?.playerOneSnapshot);
    expect(byPlayer.get(seeded.made)?.snapshot).toEqual(registration?.playerTwoSnapshot);
    expect(byPlayer.get(seeded.orphan)?.snapshot).toMatchObject({ source: 'BACKFILL', playerId: seeded.orphan, fullName: 'Orphan Player', club: null });
  });

  it('is idempotent and never overwrites existing data when re-run', async () => {
    const seeded = await seedLegacyState();
    await applyPlayerDirectoryBackfill(connection.client);
    const before = await connection.db.select().from(registrations).where(eq(registrations.id, seeded.registrationId));
    await connection.db.update(communityPlayerProfiles).set({ notes: 'edited after cutover' }).where(eq(communityPlayerProfiles.playerId, seeded.rifqi));

    await applyPlayerDirectoryBackfill(connection.client);
    await applyPlayerDirectoryBackfill(connection.client);

    expect(await connection.db.select().from(playerStewardships)).toHaveLength(2);
    const profiles = await connection.db.select().from(communityPlayerProfiles);
    expect(profiles).toEqual([expect.objectContaining({ notes: 'edited after cutover' })]);
    const after = await connection.db.select().from(registrations).where(eq(registrations.id, seeded.registrationId));
    expect(after[0]?.playerOneSnapshot).toEqual(before[0]?.playerOneSnapshot);
  });

  it('enforces one current primary club, unique stewardship and one profile per community', async () => {
    const seeded = await seedLegacyState();
    const clubA = randomUUID();
    const clubB = randomUUID();
    await connection.db.insert(clubs).values([{ id: clubA, name: 'PB Bedahulu' }, { id: clubB, name: 'PB Bedahulu' }]);
    await connection.db.insert(playerAffiliations).values({ id: randomUUID(), playerId: seeded.rifqi, clubId: clubA });
    await expectDatabaseError(connection.db.insert(playerAffiliations).values({ id: randomUUID(), playerId: seeded.rifqi, clubId: clubB }), '23505');
    // A second *non-primary* current club is allowed; ending the primary frees the slot.
    await connection.db.insert(playerAffiliations).values({ id: randomUUID(), playerId: seeded.rifqi, clubId: clubB, isPrimary: false });
    await expectDatabaseError(connection.db.insert(clubs).values({ id: randomUUID(), name: '   ' }), '23514');

    await connection.db.insert(playerStewardships).values({ id: randomUUID(), communityId: seeded.provenanceId, playerId: seeded.rifqi, grantReason: 'CREATED' });
    await expectDatabaseError(connection.db.insert(playerStewardships).values({ id: randomUUID(), communityId: seeded.provenanceId, playerId: seeded.rifqi, grantReason: 'CREATED' }), '23505');
    await expectDatabaseError(connection.db.insert(playerStewardships).values({ id: randomUUID(), communityId: seeded.base.communityId, playerId: seeded.rifqi, grantReason: 'REGISTERED' }), '23514');

    await connection.db.insert(communityPlayerProfiles).values({ id: randomUUID(), communityId: seeded.base.communityId, playerId: seeded.rifqi });
    await expectDatabaseError(connection.db.insert(communityPlayerProfiles).values({ id: randomUUID(), communityId: seeded.base.communityId, playerId: seeded.rifqi }), '23505');
    await expectDatabaseError(connection.db.insert(communityPlayerProfiles).values({ id: randomUUID(), communityId: seeded.provenanceId, playerId: seeded.made, gender: 'X' }), '23514');
  });

  it('keeps a global player when its provenance community is deleted', async () => {
    const seeded = await seedLegacyState();
    await applyPlayerDirectoryBackfill(connection.client);
    await connection.db.delete(communities).where(eq(communities.id, seeded.provenanceId));

    const [rifqi] = await connection.db.select().from(players).where(eq(players.id, seeded.rifqi));
    expect(rifqi).toMatchObject({ id: seeded.rifqi, originCommunityId: null });
    expect(await connection.db.select().from(playerStewardships)).toHaveLength(0);
    expect(await connection.db.select().from(communityPlayerProfiles)).toHaveLength(0);
    expect(await connection.db.select().from(registrations).where(eq(registrations.id, seeded.registrationId))).toHaveLength(1);
  });
});
