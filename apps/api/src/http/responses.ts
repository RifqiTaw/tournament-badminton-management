import type { Response } from 'express';

/** Fields a middleware asked to add to the response meta (`response.locals.meta`). */
function extraMeta(response: Response): Record<string, unknown> {
  const meta: unknown = response.locals.meta;
  return typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : {};
}

export function success(response: Response, data: unknown, status = 200): void {
  response.status(status).json({
    data,
    meta: { requestId: response.req.requestId, timestamp: new Date().toISOString(), ...extraMeta(response) },
  });
}

export function collection(
  response: Response,
  data: readonly unknown[],
  pagination?: { page: number; pageSize: number; total: number },
): void {
  const page = pagination?.page ?? 1;
  const pageSize = pagination?.pageSize ?? Math.max(data.length, 1);
  const total = pagination?.total ?? data.length;
  response.json({
    data,
    meta: {
      requestId: response.req.requestId,
      timestamp: new Date().toISOString(),
      ...extraMeta(response),
      pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    },
  });
}
