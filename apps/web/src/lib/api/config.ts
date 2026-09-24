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
