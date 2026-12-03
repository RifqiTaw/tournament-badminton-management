import { httpStatusFor } from '@tournament/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

import { ApplicationError, isDomainError } from '../application/errors.js';
import { validationMessage } from './validation.js';

/** Names of the tables as the organiser knows them. */
const TABLE_LABEL: Record<string, string> = {
  matches: 'jadwal pertandingan',
  match_sets: 'skor gim',
  teams: 'tim',
  team_members: 'anggota tim',
  registrations: 'pendaftaran',
  tournament_categories: 'kategori',
  stages: 'tahap',
  groups: 'grup',
  players: 'pemain',
  courts: 'lapangan',
};

/**
 * Says which storage rule a write broke, in words the organiser can act on: what is
 * still in use (a reference), or which check failed. Unknown rules are still named.
 */
function storageRuleMessage(code: string, constraint: string | null, table: string | null): string {
  if (code === '22P02') return 'Ada nilai dengan format yang salah (misalnya ID atau pilihan yang tidak dikenal), jadi data tidak disimpan.';
  if (code === '23503') {
    // fk_<referencing table>_<column>: a row is still pointed at by another table.
    if (constraint !== null && /^fk_matches_(home|away|winner)_team/.test(constraint)) {
      return 'Tim ini masih dipakai di jadwal pertandingan, jadi tidak bisa dihapus atau diganti. Hapus atau ubah partainya dulu, lalu coba lagi.';
    }
    const user = constraint?.match(/^fk_([a-z_]+?)_[a-z]+(_id)?$/)?.[1] ?? null;
    const where = user !== null ? TABLE_LABEL[user] ?? user : null;
    const what = table !== null ? TABLE_LABEL[table] ?? table : 'data';
    return where !== null
      ? `Data ini masih dipakai di ${where} (aturan ${constraint}), jadi tidak bisa dihapus atau diubah. Lepaskan dulu dari ${where}, lalu coba lagi.`
      : `Data ini masih terhubung dengan ${what} lain (aturan ${constraint ?? 'referensi'}), jadi tidak bisa dihapus atau diubah.`;
  }
  return `Data tidak memenuhi aturan penyimpanan${constraint === null ? '' : ` (aturan ${constraint}${table === null ? '' : ` di ${TABLE_LABEL[table] ?? table}`})`}.`;
}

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
      const constraint = typeof (record.constraint_name ?? record.constraint) === 'string' ? String(record.constraint_name ?? record.constraint) : null;
      const table = typeof (record as { table_name?: unknown }).table_name === 'string' ? String((record as { table_name?: unknown }).table_name) : null;
      return new ApplicationError('VALIDATION_FAILED', storageRuleMessage(String(record.code), constraint, table), {
        rule: constraint ?? String(record.code),
        ...(table === null ? {} : { table }),
      });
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
    // A broken storage rule is a bug or a missing check: log it with the request id so it can be found.
    if (process.env.NODE_ENV !== 'test') {
      if (applicationError.code === 'INTERNAL_ERROR') console.error(error);
      else console.error(`[${request.requestId}] ${request.method} ${request.path}: ${applicationError.message}`, error);
    }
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
