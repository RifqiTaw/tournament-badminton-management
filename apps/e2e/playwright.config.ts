import { defineConfig, devices } from '@playwright/test';

import { API_ORIGIN, API_PORT, WEB_ORIGIN, WEB_PORT, e2eDatabaseUrl, JWT_SECRET } from './fixtures.js';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI !== undefined ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI !== undefined ? [['line'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './global-setup.ts',
  use: {
    baseURL: WEB_ORIGIN,
    // A label that no longer exists should fail in seconds, not wait out the whole test timeout.
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // A production build, not `next dev`: React's dev-only StrictMode double-invokes
      // effects, which double-fires the realtime socket connect/cleanup and the auth
      // refresh call on every mount — harmless in isolation, but it races Socket.IO's
      // long-polling transport hard enough to trip a real upstream engine.io bug
      // (two in-flight polls both trying to end the same response). E2E should exercise
      // the app the way it actually runs in production anyway.
      // Build output is redirected to a file rather than left on the inherited
      // stdout/stderr pipes Playwright reads from: piping a verbose build directly
      // through Playwright's webServer log capture has been observed to deadlock on
      // Windows (the child blocks on a full pipe buffer that nothing is draining fast
      // enough before the health check even starts polling).
      command: 'npm run build > build.log 2>&1 && node dist/server.js',
      cwd: '../api',
      url: `${API_ORIGIN}/health`,
      reuseExistingServer: process.env.CI === undefined,
      timeout: 120_000,
      env: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(API_PORT),
        DATABASE_URL: e2eDatabaseUrl(),
        JWT_SECRET,
        ACCESS_TOKEN_TTL_SECONDS: '900',
        REFRESH_TOKEN_TTL_SECONDS: '3600',
        CORS_ORIGIN: WEB_ORIGIN,
        SOCKET_PATH: '/socket.io',
        COOKIE_SECURE: 'false',
        // Specs create their owners straight through the API.
        OPEN_REGISTRATION: 'true',
      },
    },
    {
      command: `npx next build > build.log 2>&1 && npx next start -p ${WEB_PORT}`,
      cwd: '../web',
      url: `${WEB_ORIGIN}/login`,
      reuseExistingServer: process.env.CI === undefined,
      timeout: 120_000,
      env: {
        API_ORIGIN,
        NEXT_PUBLIC_API_BASE_URL: '/api/v1',
        NEXT_PUBLIC_SOCKET_URL: API_ORIGIN,
        NEXT_PUBLIC_SOCKET_PATH: '/socket.io',
      },
    },
  ],
});
