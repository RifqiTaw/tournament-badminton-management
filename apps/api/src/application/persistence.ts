import { auditLog, type Transaction } from '@tournament/database';

import type { ApplicationContext, Principal } from './context.js';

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
  await transaction.insert(auditLog).values({
    id: context.id(),
    actorId: actor.id,
    actorRole: actor.role,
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
