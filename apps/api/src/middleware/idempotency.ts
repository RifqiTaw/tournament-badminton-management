import { idempotencyRecords } from '@tournament/database';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from 'express';

import type { ApplicationContext } from '../application/context.js';
import { hashValue, stableJson } from '../application/context.js';
import { ApplicationError } from '../application/errors.js';

interface StoredEnvelope {
  readonly data?: unknown;
  readonly error?: unknown;
  readonly meta?: unknown;
}

export function idempotent(context: ApplicationContext): RequestHandler {
  return async (request, response, next) => {
    const principal = request.principal;
    const key = request.header('idempotency-key');
    if (principal === undefined || key === undefined || key.trim() === '') {
      next();
      return;
    }
    if (key.length > 200) {
      next(new ApplicationError('VALIDATION_FAILED', 'Idempotency-Key maksimal 200 karakter'));
      return;
    }

    const routeKey = `${request.method}:${request.baseUrl}${request.path}`;
    const requestHash = hashValue(stableJson({ body: request.body, params: request.params, query: request.query }));
    const expiresAt = new Date(context.now().getTime() + 24 * 60 * 60 * 1000).toISOString();
    const reservationId = context.id();
    const reservation = await context.db
      .insert(idempotencyRecords)
      .values({
        id: reservationId,
        actorId: principal.id,
        routeKey,
        idempotencyKey: key,
        requestHash,
        responseStatus: null,
        responseBody: null,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning({ id: idempotencyRecords.id });

    const existing = reservation.length > 0 ? undefined : await context.db.query.idempotencyRecords.findFirst({
      where: (table, operators) => operators.and(
        operators.eq(table.actorId, principal.id),
        operators.eq(table.routeKey, routeKey),
        operators.eq(table.idempotencyKey, key),
        operators.gt(table.expiresAt, context.now().toISOString()),
      ),
    });
    if (existing !== undefined) {
      if (existing.requestHash !== requestHash) {
        next(new ApplicationError('VALIDATION_FAILED', 'Permintaan ganda terdeteksi. Muat ulang halaman lalu coba lagi.'));
        return;
      }
      if (existing.responseStatus === null || existing.responseBody === null) {
        next(new ApplicationError('RATE_LIMITED', 'Permintaan yang sama sedang diproses. Tunggu sebentar.'));
        return;
      }
      response.status(existing.responseStatus).json(existing.responseBody);
      return;
    }

    const originalJson = response.json.bind(response);
    response.json = ((body: StoredEnvelope) => {
      response.json = originalJson;
      if (response.statusCode < 200 || response.statusCode >= 300) {
        void context.db.delete(idempotencyRecords).where(eq(idempotencyRecords.id, reservationId)).then(() => originalJson(body), next);
        return response;
      }
      void context.db
        .update(idempotencyRecords)
        .set({ responseStatus: response.statusCode, responseBody: body, completedAt: context.now().toISOString() })
        .where(eq(idempotencyRecords.id, reservationId))
        .then(() => originalJson(body), next);
      return response;
    }) as typeof response.json;
    next();
  };
}
