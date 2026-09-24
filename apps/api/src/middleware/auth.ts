import type { RequestHandler } from 'express';

import type { AuthService } from '../application/auth-service.js';
import { ApplicationError } from '../application/errors.js';

export function authenticate(auth: AuthService): RequestHandler {
  return async (request, _response, next) => {
    const authorization = request.header('authorization');
    if (authorization === undefined || !authorization.startsWith('Bearer ')) {
      next(new ApplicationError('UNAUTHORIZED', 'A bearer access token is required'));
      return;
    }
    try {
      request.principal = await auth.authenticate(authorization.slice('Bearer '.length));
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function authorize(...roles: Array<'ADMIN' | 'SCORER'>): RequestHandler {
  return (request, _response, next) => {
    if (request.principal === undefined) {
      next(new ApplicationError('UNAUTHORIZED', 'Authentication is required'));
      return;
    }
    if (!roles.includes(request.principal.role)) {
      next(new ApplicationError('FORBIDDEN', 'The current role cannot perform this action'));
      return;
    }
    next();
  };
}
