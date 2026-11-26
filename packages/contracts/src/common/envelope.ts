import { z } from 'zod';
import { apiErrorCodeSchema } from '../errors/codes.js';
import { isoDateTimeSchema, paginationMetaSchema } from './primitives.js';

/**
 * Response envelopes (api-design.md §7).
 *
 * Every response — success, collection or error — has the same outer shape, so a
 * client can unwrap it without knowing which endpoint it called.
 */

export const responseMetaSchema = z.object({
  requestId: z.string().min(1),
  timestamp: isoDateTimeSchema.optional(),
  /**
   * Public live-score answers only: how often viewers should ask again, when the organisers
   * slowed public live scores down (absent at the normal pace).
   */
  livePollSeconds: z.number().int().min(1).max(3600).optional(),
});
export type ResponseMeta = z.infer<typeof responseMetaSchema>;

export const collectionMetaSchema = responseMetaSchema.extend({
  pagination: paginationMetaSchema,
});
export type CollectionMeta = z.infer<typeof collectionMetaSchema>;

/**
 * The error body.
 *
 * `details` is deliberately open: the engine already puts structured context there
 * (which teams are tied, which sets were rejected), and constraining it per code
 * would mean duplicating engine internals in the wire contract.
 */
export const apiErrorSchema = z.object({
  code: apiErrorCodeSchema,
  message: z.string().min(1),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const errorResponseSchema = z.object({
  error: apiErrorSchema,
  meta: responseMetaSchema,
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** Wraps a payload schema in the success envelope. */
export function successResponse<T extends z.ZodTypeAny>(data: T) {
  return z.object({ data, meta: responseMetaSchema });
}

/** Wraps an item schema in the paginated collection envelope. */
export function collectionResponse<T extends z.ZodTypeAny>(item: T) {
  return z.object({ data: z.array(item), meta: collectionMetaSchema });
}

/**
 * A response that is either a success or an error.
 *
 * Useful for a typed client that wants one schema covering both outcomes.
 */
export function apiResponse<T extends z.ZodTypeAny>(data: T) {
  return z.union([successResponse(data), errorResponseSchema]);
}
