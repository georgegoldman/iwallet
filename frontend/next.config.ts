import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import { normalizeBackendOrigin } from './app/lib/backendUrl';

const internalBackendOrigin = normalizeBackendOrigin(
  process.env.INTERNAL_BACKEND_URL || process.env.NEXT_PUBLIC_BACKEND_URL || 'http://127.0.0.1:3001'
);

function isSelfVercelOrigin(origin: string): boolean {
  if (!origin) return true;
  try {
    const host = new URL(origin).hostname.toLowerCase();
    const vercelHosts = [
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.VERCEL_URL,
      process.env.VERCEL_BRANCH_URL,
    ]
      .map((h) => (h || '').trim().toLowerCase())
      .filter(Boolean);
    return vercelHosts.includes(host);
  } catch {
    return true;
  }
}

export default function createNextConfig(phase: string): NextConfig {
  const isDevServer = phase === PHASE_DEVELOPMENT_SERVER;

  return {
    // Isolate `next dev` output in `.next-dev` so running `next build` (`.next`) can never
    // corrupt active dev manifests (`routes-manifest.json`, `webpack-runtime.js`, `.pack`).
    // Production `next build` and Vercel builds continue writing to `.next`.
    distDir: isDevServer ? '.next-dev' : '.next',
    reactStrictMode: true,
    allowedDevOrigins: [
      'localhost',
      '127.0.0.1',
      '*.trycloudflare.com',
      '*.ngrok-free.app',
      ...(process.env.NEXT_DEV_ALLOWED_ORIGIN ? [process.env.NEXT_DEV_ALLOWED_ORIGIN] : []),
    ],
    async headers() {
      return [
        {
          source: '/sw.js',
          headers: [
            { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
            { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
            { key: 'Service-Worker-Allowed', value: '/' },
          ],
        },
        {
          source: '/manifest.webmanifest',
          headers: [
            { key: 'Cache-Control', value: 'public, max-age=3600, must-revalidate' },
          ],
        },
        {
          source: '/.well-known/webauthn',
          headers: [
            { key: 'Content-Type', value: 'application/json; charset=utf-8' },
            { key: 'Cache-Control', value: 'public, max-age=3600, must-revalidate' },
            { key: 'Access-Control-Allow-Origin', value: '*' },
          ],
        },
      ];
    },
    async rewrites() {
      if (!internalBackendOrigin || isSelfVercelOrigin(internalBackendOrigin)) {
        return { beforeFiles: [], afterFiles: [], fallback: [] };
      }
      return {
        beforeFiles: [],
        afterFiles: [],
        fallback: [
          { source: '/api/:path*', destination: `${internalBackendOrigin}/api/:path*` },
          { source: '/auth/:path*', destination: `${internalBackendOrigin}/auth/:path*` },
        ],
      };
    },
    webpack: (config, { isServer }) => {
      config.resolve = config.resolve || {};
      if (isServer) {
        // Poseidon/Groth16 client proving (`snarkjs`, `circomlibjs`, `ffjavascript`) runs strictly
        // in the browser with `window.crypto` + IndexedDB. Excluding them from Node SSR eliminates
        // `web-worker/cjs/node.js` critical dependency warnings and massive SSR curve compilation.
        config.resolve.alias = {
          ...(config.resolve.alias || {}),
          snarkjs: false,
          circomlibjs: false,
          ffjavascript: false,
          'web-worker': false,
        };
      } else {
        config.resolve.fallback = {
          ...config.resolve.fallback,
          fs: false,
          path: false,
          os: false,
          crypto: false,
          stream: false,
          readline: false,
        };
      }
      return config;
    },
  };
}
