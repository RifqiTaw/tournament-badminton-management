import { httpStatusFor } from '@tournament/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

import { ApplicationError, isDomainError } from '../application/errors.js';
import { validationMessage } from './validation.js';

function databaseError(error: unknown): ApplicationError | undefined {
  let candidate = error;
  while (typeof candidate === 'object' && candidate !== null) {
    const record = candidate as { code?: unknown; constraint_name?: unknown; constraint?: unknown; cause?: unknown; type?: unknown };
    if (record.type === 'entity.parse.failed') return new ApplicationError('VALIDATION_FAILED', 'Isi permintaan bukan JSON yang valid');
    if (record.code === '23505') {
      const constraint = String(record.constraint_name ?? record.constraint ?? 'unique constraint');
      if (constraint === 'uniq_court_in_progress') return new ApplicationError('COURT_OCCUPIED', 'Lapangan ini sedang dipakai pertandingan yang berlangsung');
      return new ApplicationError('VALIDATION_FAILED', 'Nilai ini sudah dipakai data lain (harus unik)', { constraint });
    }
    if (record.code === '23503' || record.code === '23514' || record.code === '22P02') {
      return new ApplicationError('VALIDATION_FAILED', 'Data tidak memenuhi aturan penyimpanan');
    }
    candidate = record.cause;
  }
  return undefined;
}

export const notFoundHandler: RequestHandler = (request, _response, next) => {
  next(new ApplicationError('NOT_FOUND', `Alamat ${request.method} ${request.path} tidak ditemukan`));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, request, response, _next) => {
  void _next;
  let applicationError: ApplicationError;
  if (error instanceof ApplicationError) {
    applicationError = error;
  } else if (error instanceof ZodError) {
    applicationError = new ApplicationError('VALIDATION_FAILED', validationMessage(error.issues), {
      issues: error.issues,
    });
  } else if (isDomainError(error)) {
    applicationError = new ApplicationError(error.code, error.message, error.details);
  } else {
    applicationError = databaseError(error) ?? new ApplicationError('INTERNAL_ERROR', 'Terjadi kesalahan tak terduga di server');
    if (applicationError.code === 'INTERNAL_ERROR' && process.env.NODE_ENV !== 'test') console.error(error);
  }

  response.status(httpStatusFor(applicationError.code)).json({
    error: {
      code: applicationError.code,
      message: applicationError.message,
      ...(applicationError.details === undefined ? {} : { details: applicationError.details }),
    },
    meta: { requestId: request.requestId, timestamp: new Date().toISOString() },
  });
};
