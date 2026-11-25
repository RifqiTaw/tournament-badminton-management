const DEFAULT_BROWSER_API_BASE_URL = '/api/v1';
const DEFAULT_API_ORIGIN = 'http://localhost:3000';

export function getApiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_BASE_URL ?? DEFAULT_BROWSER_API_BASE_URL;
}

export function getServerApiBaseUrl(): string {
  const origin = (process.env.API_ORIGIN ?? DEFAULT_API_ORIGIN).replace(/\/+$/, '');
  return `${origin}/api/v1`;
}

export function getSocketOrigin(): string {
  return process.env.NEXT_PUBLIC_SOCKET_URL ?? DEFAULT_API_ORIGIN;
}

export function getSocketPath(): string {
  return process.env.NEXT_PUBLIC_SOCKET_PATH ?? '/socket.io';
}

/**
 * How signed-out visitors follow live scores. `socket` (default): a realtime connection.
 * `polling`: no connection, the live screens ask every few seconds instead — for hosts
 * where open connections are scarce (shared hosting without WebSocket, where every
 * visitor's long-poll would hold a server slot). Signed-in screens (scorer, monitor,
 * admin) keep their connection either way.
 */
export function getPublicLiveMode(): 'socket' | 'polling' {
  return process.env.NEXT_PUBLIC_PUBLIC_LIVE === 'polling' ? 'polling' : 'socket';
}

/**
 * Where visitors' browsers read live scores from. Defaults to the same address as the
 * rest of the API; pointing it straight at the API host skips the web server's proxy.
 */
export function getPublicApiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_PUBLIC_API_BASE_URL || getApiBaseUrl();
}
