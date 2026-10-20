/**
 * Server-side API calls leave the web server, so the API sees the web server's address
 * for every visitor and shares one rate-limit bucket between all of them. When — and only
 * when — an edge proxy in front of the web app sets `X-Forwarded-For`, passing that header
 * on lets the API tell visitors apart.
 *
 * The header is client-controlled unless that proxy sets or appends it, so this is opt-in
 * (`FORWARD_CLIENT_IP=true`) and the API honours it only for the hop count it is told to
 * trust (`TRUST_PROXY`). Off, nothing is forwarded.
 */
export function withForwardedClientIp(
  fetcher: typeof fetch,
  readForwardedFor: () => Promise<string | null>,
): typeof fetch {
  return async (input, init) => {
    let forwarded: string | null = null;
    try {
      forwarded = await readForwardedFor();
    } catch {
      // Outside a request (a build-time render) there is no visitor to forward.
    }
    if (forwarded === null || forwarded.trim() === '') return fetcher(input, init);
    const headers = new Headers(init?.headers);
    headers.set('X-Forwarded-For', forwarded);
    return fetcher(input, { ...init, headers });
  };
}

export function shouldForwardClientIp(environment: Record<string, string | undefined> = process.env): boolean {
  return environment.FORWARD_CLIENT_IP === 'true';
}
