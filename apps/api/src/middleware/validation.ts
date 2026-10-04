import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';

import { ApplicationError } from '../application/errors.js';

type RequestLocation = 'body' | 'params' | 'query';

/** "Data yang dikirim tidak valid (maxTeams: Terlalu kecil: …)" — the first issue says what to fix. */
export function validationMessage(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  const first = issues[0];
  if (first === undefined) return 'Data yang dikirim tidak valid';
  const field = first.path.map(String).join('.');
  return `Data yang dikirim tidak valid (${field === '' ? '' : `${field}: `}${first.message})`;
}

export function validate(location: RequestLocation, schema: ZodType): RequestHandler {
  return (request, _response, next) => {
    const result = schema.safeParse(request[location]);
    if (!result.success) {
      next(
        new ApplicationError('VALIDATION_FAILED', validationMessage(result.error.issues), {
          issues: result.error.issues,
        }),
      );
      return;
    }
    if (location === 'query') {
      // Express 5 exposes `query` through a prototype getter, so assignment throws.
      Object.defineProperty(request, 'query', { value: result.data, writable: true, configurable: true });
    } else {
      request[location] = result.data as typeof request[typeof location];
    }
    next();
  };
}
