import type { NextConfig } from 'next';

const internalBackendOrigin = (
  process.env.INTERNAL_BACKEND_URL ||
  process.env.NEXT_PUBLIC_BACKEND_URL ||
  'http://127.0.0.1:3001'
).replace(/\/$/, '');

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
