import { isApiErrorCode, type ApiErrorCode } from '@tournament/contracts';
import type { DomainError } from '@tournament/domain';

export class ApplicationError extends Error {
  public constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'ApplicationError';
  }
}

export function fail(
  code: ApiErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new ApplicationError(code, message, details);
}

export function unwrapDomain<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DomainError }): T {
  if (result.ok) return result.value;
  throw new ApplicationError(result.error.code, result.error.message, result.error.details);
}

export function isDomainError(value: unknown): value is DomainError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return typeof candidate.code === 'string' && isApiErrorCode(candidate.code) && typeof candidate.message === 'string';
}
