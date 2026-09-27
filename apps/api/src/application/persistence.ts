import { auditLog, type Transaction } from '@tournament/database';

import type { ApplicationContext, Principal } from './context.js';
import { getMembershipRole, resolveCommunityId } from './tenant-access.js';

export interface AuditInput {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly tournamentId: string;
  readonly categoryId?: string | null | undefined;
  readonly beforeState?: unknown;
  readonly afterState?: unknown;
  readonly reason?: string | undefined;
  readonly requestId?: string | undefined;
}

export async function writeAudit(
  context: ApplicationContext,
  transaction: Transaction,
  actor: Principal,
  input: AuditInput,
): Promise<void> {
  // Resolved fresh rather than threaded through every call site: a `Principal` no
  // longer carries a role (multi-community migration), and the actor's community role
  // at the time of the action is exactly "their membership role in the community that
  // owns this tournament", which the tenant-authorization check already verified.
  const communityId = await resolveCommunityId(transaction, 'tournament', input.tournamentId);
  const actorRole = communityId === undefined ? null : (await getMembershipRole(transaction, actor.id, communityId)) ?? null;
  await transaction.insert(auditLog).values({
    id: context.id(),
    actorId: actor.id,
    actorRole,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    tournamentId: input.tournamentId,
    categoryId: input.categoryId ?? null,
    beforeState: input.beforeState,
    afterState: input.afterState,
    reason: input.reason,
    requestId: input.requestId,
  });
}
