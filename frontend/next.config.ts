import type { NextConfig } from 'next';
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

const nextConfig: NextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    '*.trycloudflare.com',
    '*.ngrok-free.app',
    ...(process.env.NEXT_DEV_ALLOWED_ORIGIN ? [process.env.NEXT_DEV_ALLOWED_ORIGIN] : []),
  ],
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
    if (!isServer) {
      config.resolve = config.resolve || {};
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

export default nextConfig;
