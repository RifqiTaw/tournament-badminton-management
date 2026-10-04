import { z } from 'zod';

/**
 * Shared primitive schemas.
 *
 * Defined once so that "what is a valid id" has exactly one answer across every
 * request and response in the system.
 */

/**
 * An opaque entity identifier.
 *
 * Deliberately **not** a UUID schema. Identifiers are opaque strings (ADR-020), and
 * bracket slot ids are structural keys such as `r2s1` rather than UUIDs. Constraining
 * this to a UUID format would reject valid bracket references.
 */
export const entityIdSchema = z
  .string()
  .min(1, 'ID tidak boleh kosong')
  .max(128, 'ID maksimal 128 karakter');

/** A public URL key: lowercase alphanumerics and single hyphens. */
export const slugSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Alamat (slug) hanya boleh huruf kecil dan angka, dipisah satu tanda hubung (mis. turnamen-agustus)',
  );

/**
 * An ISO-8601 UTC timestamp.
 *
 * Matched with an explicit pattern rather than a date-library check: the engine
 * treats timestamps as opaque ISO strings, and a regex keeps the contract free of
 * any date dependency.
 */
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const isoDateTimeSchema = z
  .string()
  .regex(ISO_DATE_TIME, 'Format tanggal dan jam tidak valid');

/** A calendar date with no time component. */
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Format tanggal tidak valid (contoh: 2026-09-20)');

/** Human-supplied free text that must actually contain something. */
export const nonEmptyTextSchema = z.string().trim().min(1, 'Wajib diisi');

/**
 * A written reason.
 *
 * Required wherever the API documents an audited action. The minimum length is
 * deliberate: "x" is not a reason, and the audit trail is worthless if it is.
 */
export const reasonSchema = z
  .string()
  .trim()
  .min(3, 'Alasan minimal 3 karakter')
  .max(1000, 'Alasan maksimal 1000 karakter');

/** A non-negative integer count. */
export const countSchema = z.number().int().min(0);

/** A 1-based positive integer position. */
export const positiveIntSchema = z.number().int().min(1);

/**
 * The optimistic-concurrency token (api-design.md §8).
 *
 * A scorer mutation may carry the revision it believes the match is at; a mismatch
 * returns `409 STALE_REVISION`.
 */
export const revisionSchema = z.number().int().min(0);

/** Seed for a deterministic draw (ADR-009). */
export const drawSeedSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Pagination request parameters. */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/** Pagination metadata returned with a collection. */
export const paginationMetaSchema = z.object({
  page: positiveIntSchema,
  pageSize: positiveIntSchema,
  total: countSchema,
  totalPages: countSchema,
});

export type PaginationMeta = z.infer<typeof paginationMetaSchema>;
