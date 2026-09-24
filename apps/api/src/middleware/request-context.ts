import type { RequestHandler } from 'express';
import { v7 as uuidv7 } from 'uuid';

export const requestContext: RequestHandler = (request, response, next) => {
  const supplied = request.header('x-request-id');
  request.requestId = supplied !== undefined && supplied.trim() !== '' ? supplied : uuidv7();
  response.setHeader('x-request-id', request.requestId);
  next();
};
