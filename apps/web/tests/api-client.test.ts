import { tournamentSummarySchema } from '@tournament/contracts';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ApiClient, ApiClientError, ApiContractError, ApiNetworkError } from '@/lib/api/client';

const meta = { requestId: 'request-1', timestamp: '2026-09-24T10:00:00.000Z' };

describe('ApiClient', () => {
  it('unwraps a successful contract-validated response', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: { status: 'ok' }, meta }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ baseUrl: 'http://api.test/api/v1/', fetcher });

    const response = await client.request('/health', z.object({ status: z.literal('ok') }));

    expect(response.data.status).toBe('ok');
    expect(fetcher).toHaveBeenCalledWith('http://api.test/api/v1/health', expect.objectContaining({ credentials: 'include' }));
  });

  it('maps a validated error envelope to ApiClientError', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' }, meta }), { status: 401, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ baseUrl: 'http://api.test/api/v1', fetcher });

    const request = client.request('/admin/tournaments', z.array(tournamentSummarySchema), { auth: true });

    await expect(request).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED', requestId: 'request-1' } satisfies Partial<ApiClientError>);
  });

  it('rejects successful payloads that violate their response contract', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: { status: 42 }, meta }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = new ApiClient({ baseUrl: 'http://api.test/api/v1', fetcher });

    await expect(client.request('/health', z.object({ status: z.literal('ok') }))).rejects.toBeInstanceOf(ApiContractError);
  });

  it('adds the in-memory bearer token only for authenticated requests', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: { status: 'ok' }, meta }), { status: 200 }));
    const client = new ApiClient({ baseUrl: 'http://api.test', fetcher, getAccessToken: () => 'access-token' });
    await client.request('/private', z.object({ status: z.literal('ok') }), { auth: true });

    const init = fetcher.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('classifies transport failures as retryable network errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    const client = new ApiClient({ baseUrl: 'http://api.test', fetcher });
    await expect(client.request('/scorer/matches/m1', z.unknown())).rejects.toMatchObject({ code: 'NETWORK' } satisfies Partial<ApiNetworkError>);
  });

  it('aborts and classifies requests that exceed the configured timeout', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const client = new ApiClient({ baseUrl: 'http://api.test', fetcher, timeoutMs: 5 });
    await expect(client.request('/scorer/matches/m1', z.unknown())).rejects.toMatchObject({ code: 'TIMEOUT' } satisfies Partial<ApiNetworkError>);
  });
});
