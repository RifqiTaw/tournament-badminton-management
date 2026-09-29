import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { communities, players } from '../../src/schema.js';
import { withTransaction } from '../../src/transaction.js';
import { connection, resetDatabase } from './support.js';

beforeEach(resetDatabase);
afterAll(() => connection.client.end());

async function insertCommunity(): Promise<string> {
  const id = randomUUID();
  await connection.db.insert(communities).values({ id, name: 'Transaction Community', slug: `c-${id}` });
  return id;
}

describe('transaction helper', () => {
  it('commits a successful transaction', async () => {
    const communityId = await insertCommunity();
    const id = randomUUID();
    await withTransaction(connection.db, async (transaction) => {
      await transaction.insert(players).values({ id, originCommunityId: communityId, fullName: 'Committed Player' });
    });

    const rows = await connection.db.select().from(players).where(eq(players.id, id));
    expect(rows).toHaveLength(1);
  });

  it('rolls back a failed transaction', async () => {
    const communityId = await insertCommunity();
    const id = randomUUID();
    await expect(
      withTransaction(connection.db, async (transaction) => {
        await transaction.insert(players).values({ id, originCommunityId: communityId, fullName: 'Rolled Back Player' });
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    const rows = await connection.db.select().from(players).where(eq(players.id, id));
    expect(rows).toHaveLength(0);
  });
});
