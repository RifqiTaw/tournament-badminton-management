import { describe, expect, it, vi } from 'vitest';

import { shouldForwardClientIp, withForwardedClientIp } from '@/lib/api/forward-client-ip';

const ok = () => new Response('{}');

describe('forwarding the visitor address on server-side API calls', () => {
  it('passes the visitor\'s X-Forwarded-For on, keeping the caller\'s own headers', async () => {
    const inner = vi.fn<typeof fetch>(async () => ok());
    const fetcher = withForwardedClientIp(inner, async () => '203.0.113.9');
    await fetcher('http://api/x', { headers: { Accept: 'application/json' } });
    const headers = new Headers(inner.mock.calls[0]![1]!.headers);
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.9');
    expect(headers.get('accept')).toBe('application/json');
  });

  it('sends nothing when there is no visitor header, or none can be read', async () => {
    const inner = vi.fn<typeof fetch>(async () => ok());
    await withForwardedClientIp(inner, async () => null)('http://api/x');
    await withForwardedClientIp(inner, async () => '  ')('http://api/x');
    await withForwardedClientIp(inner, async () => { throw new Error('outside a request'); })('http://api/x');
    expect(inner).toHaveBeenCalledTimes(3);
    for (const call of inner.mock.calls) expect(new Headers(call[1]?.headers).has('x-forwarded-for')).toBe(false);
  });

  it('is off unless explicitly enabled', () => {
    expect(shouldForwardClientIp({})).toBe(false);
    expect(shouldForwardClientIp({ FORWARD_CLIENT_IP: 'false' })).toBe(false);
    expect(shouldForwardClientIp({ FORWARD_CLIENT_IP: '1' })).toBe(false);
    expect(shouldForwardClientIp({ FORWARD_CLIENT_IP: 'true' })).toBe(true);
  });
});
