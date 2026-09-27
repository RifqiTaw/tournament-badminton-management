import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { eq, sql } from 'drizzle-orm';
import { createDatabase } from './connection.js';
import { communities, communityMemberships, users } from './schema.js';

/**
 * Dev-only convenience seeder. There is no global admin role or "first admin"
 * bootstrap in production (multi-community migration, MC-4): a normal user
 * registers, then creates a community and is granted `OWNER` on it atomically.
 * This script exists only to save that manual round trip in local dev/tests —
 * it creates one identity-only user plus one community that user owns.
 */
const OWNER_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'owner@dev.local';
const COMMUNITY_NAME = process.env.SEED_ADMIN_COMMUNITY_NAME ?? 'Development Community';
const COMMUNITY_SLUG = process.env.SEED_ADMIN_COMMUNITY_SLUG ?? 'development';

async function seedOwner(): Promise<void> {
  const password = randomBytes(12).toString('base64url');
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

  const connection = createDatabase();
  try {
    await connection.db.transaction(async (transaction) => {
      const existing = await transaction
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = lower(${OWNER_EMAIL})`);

      const userId = existing[0]?.id ?? randomUUID();
      if (existing[0] !== undefined) {
        await transaction.update(users).set({ passwordHash }).where(eq(users.id, userId));
      } else {
        await transaction.insert(users).values({
          id: userId,
          email: OWNER_EMAIL,
          passwordHash,
          fullName: 'Dev Owner',
        });
      }

      const existingCommunity = await transaction
        .select({ id: communities.id })
        .from(communities)
        .where(eq(communities.slug, COMMUNITY_SLUG));

      const communityId = existingCommunity[0]?.id ?? randomUUID();
      if (existingCommunity[0] === undefined) {
        await transaction.insert(communities).values({
          id: communityId,
          name: COMMUNITY_NAME,
          slug: COMMUNITY_SLUG,
          createdBy: userId,
        });
        await transaction.insert(communityMemberships).values({
          id: randomUUID(),
          communityId,
          userId,
          role: 'OWNER',
        });
      }
    });
  } finally {
    await connection.client.end();
  }

  console.log('');
  console.log('Owner account ready:');
  console.log(`  email:      ${OWNER_EMAIL}`);
  console.log(`  password:   ${password}`);
  console.log(`  community:  ${COMMUNITY_SLUG}`);
  console.log('');
}

await seedOwner();
