import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';

import { ApplicationError } from '../application/errors.js';

type RequestLocation = 'body' | 'params' | 'query';

export function validate(location: RequestLocation, schema: ZodType): RequestHandler {
  return (request, _response, next) => {
    const result = schema.safeParse(request[location]);
    if (!result.success) {
      next(
        new ApplicationError('VALIDATION_FAILED', 'Request validation failed', {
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
