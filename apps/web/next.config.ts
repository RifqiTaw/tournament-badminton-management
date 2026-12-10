import type { NextConfig } from 'next';

const apiOrigin = (process.env.API_ORIGIN ?? 'http://localhost:3002').replace(/\/+$/, '');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Development only: lets a phone or TV on the same Wi-Fi open the dev server.
  allowedDevOrigins: ['192.168.*.*'],
  transpilePackages: ['@tournament/contracts'],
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
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiOrigin}/api/v1/:path*` }];
  },
};

export default nextConfig;
