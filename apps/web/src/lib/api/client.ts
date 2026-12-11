import {
  collectionResponse,
  errorResponseSchema,
  successResponse,
  type ApiError,
  type CollectionMeta,
  type ResponseMeta,
} from '@tournament/contracts';
import type { z } from 'zod';

type Fetcher = typeof fetch;

export interface ApiClientOptions {
  baseUrl: string;
  fetcher?: Fetcher;
  getAccessToken?: () => string | null;
  /**
   * Called once when an authenticated request is refused with 401 (an expired access
   * token): renews the session and returns the new access token, or null when the
   * session is really over. The request is then retried once with the new token.
   */
  onUnauthorized?: () => Promise<string | null>;
  timeoutMs?: number;
}

export interface ApiRequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  auth?: boolean;
  /** Overrides the client's timeout for one slow request (a large import). */
  timeoutMs?: number;
}

export interface ApiSuccess<T> {
  data: T;
  meta: ResponseMeta;
}

export interface ApiCollection<T> {
  data: T[];
  meta: CollectionMeta;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiError['code'];
  readonly details: ApiError['details'];
  readonly requestId: string;

  constructor(status: number, error: ApiError, requestId: string) {
    super(error.message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = error.code;
    this.details = error.details;
    this.requestId = requestId;
  }
}

export class ApiContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiContractError';
  }
}

export class ApiNetworkError extends Error {
  readonly code: 'NETWORK' | 'TIMEOUT';

  constructor(code: 'NETWORK' | 'TIMEOUT', message: string) {
    super(message);
    this.name = 'ApiNetworkError';
    this.code = code;
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

async function decodeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    // Not our API speaking: the gateway's own page (an HTML 502) while it restarts.
    if (response.status >= 500) throw new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi. Periksa koneksi lalu coba lagi.');
    throw new ApiContractError(`API returned non-JSON content (${response.status})`);
  }
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetcher: Fetcher;
  private readonly getAccessToken: () => string | null;
  private readonly onUnauthorized: (() => Promise<string | null>) | undefined;
  private readonly timeoutMs: number;

  constructor(options: ApiClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.fetcher = options.fetcher ?? fetch.bind(globalThis);
    this.getAccessToken = options.getAccessToken ?? (() => null);
    this.onUnauthorized = options.onUnauthorized;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async request<T>(
    path: string,
    dataSchema: z.ZodType<T>,
    options: ApiRequestOptions = {},
  ): Promise<ApiSuccess<T>> {
    const payload = await this.send(path, options);
    const parsed = successResponse(dataSchema).safeParse(payload);
    if (!parsed.success) {
      throw new ApiContractError(`API response failed contract validation: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  async collection<T>(
    path: string,
    itemSchema: z.ZodType<T>,
    options: ApiRequestOptions = {},
  ): Promise<ApiCollection<T>> {
    const payload = await this.send(path, options);
    const parsed = collectionResponse(itemSchema).safeParse(payload);
    if (!parsed.success) {
      throw new ApiContractError(`API collection failed contract validation: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  private async send(path: string, options: ApiRequestOptions, retried = false): Promise<unknown> {
    const { auth = false, body, headers: initialHeaders, timeoutMs = this.timeoutMs, ...init } = options;
    const headers = new Headers(initialHeaders);
    headers.set('Accept', 'application/json');
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (auth) {
      const token = this.getAccessToken();
      if (token !== null) headers.set('Authorization', `Bearer ${token}`);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort('timeout'), timeoutMs);
    const sourceSignal = init.signal;
    const abortFromSource = () => controller.abort(sourceSignal?.reason);
    if (sourceSignal?.aborted) abortFromSource();
    else sourceSignal?.addEventListener('abort', abortFromSource, { once: true });
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        ...init,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'include',
        headers,
        signal: controller.signal,
      });
    } catch (cause) {
      if (controller.signal.aborted && !sourceSignal?.aborted) {
        throw new ApiNetworkError('TIMEOUT', 'Permintaan terlalu lama. Periksa koneksi lalu coba lagi.');
      }
      if (cause instanceof Error && cause.name === 'AbortError') throw cause;
      throw new ApiNetworkError('NETWORK', 'Server tidak bisa dihubungi. Periksa koneksi lalu coba lagi.');
    } finally {
      clearTimeout(timeout);
      sourceSignal?.removeEventListener('abort', abortFromSource);
    }
    // An access token lives minutes; a form can take longer to fill. Renew and retry once
    // rather than failing the save and pushing the user to a reload that loses their input.
    if (response.status === 401 && auth && !retried && this.onUnauthorized !== undefined) {
      const renewed = await this.onUnauthorized().catch(() => null);
      if (renewed !== null) return this.send(path, options, true);
    }

    const payload = await decodeJson(response);

    if (!response.ok) {
      const parsed = errorResponseSchema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiContractError(`API error response failed contract validation (${response.status})`);
      }
      throw new ApiClientError(response.status, parsed.data.error, parsed.data.meta.requestId);
    }

    return payload;
  }
}
