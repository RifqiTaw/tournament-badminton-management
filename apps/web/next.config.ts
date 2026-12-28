import type { NextConfig } from 'next';

const apiOrigin = (process.env.API_ORIGIN ?? 'http://localhost:3002').replace(/\/+$/, '');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Development only: lets a phone or TV on the same Wi-Fi open the dev server.
  allowedDevOrigins: ['192.168.*.*'],
  transpilePackages: ['@tournament/contracts'],
  experimental: {
    // Going back to a page seen moments ago (a tournament's tabs) shows it at once. A
    // realtime change refreshes the open page, which also empties this memory.
    staleTimes: { dynamic: 30 },
  },
  async headers() {
    return [
      {
        // The scorer service worker must never be served stale, or a fix would not reach phones.
        source: '/scorer-sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
        ],
      },
      {
        source: '/scorer.webmanifest',
        headers: [{ key: 'Content-Type', value: 'application/manifest+json' }],
      },
    ];
  },
  // The TV version is the monitor: it runs on every screen, so an operator setting one up
  // lands on it straight away. The React monitor is one step aside, at /monitor/modern.
  async redirects() {
    return [{ source: '/monitor', destination: '/monitor/tv', permanent: false }];
  },
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiOrigin}/api/v1/:path*` }];
  },
};

export default nextConfig;
