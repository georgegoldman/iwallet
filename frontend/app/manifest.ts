import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'iWallet — Multi-Chain Smart Wallet',
    short_name: 'iWallet',
    description:
      'One intelligent, non-custodial multi-chain smart wallet for autonomous finance, real-time market intelligence, and voice execution.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    orientation: 'portrait-primary',
    background_color: '#0b0b0d',
    theme_color: '#fb3401',
    categories: ['finance', 'productivity', 'utilities'],
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/apple-touch-icon.png',
        sizes: '180x180',
        type: 'image/png',
        purpose: 'any',
      },
    ],
    shortcuts: [
      {
        name: 'Voice Mode',
        short_name: 'Voice',
        description: 'Open hands-free iWallet voice execution',
        url: '/voice',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
      {
        name: 'Chat Studio',
        short_name: 'Chat',
        description: 'Open iWallet autonomous chat studio',
        url: '/chat',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
      {
        name: 'Settings & Vaults',
        short_name: 'Settings',
        description: 'Manage multi-chain ZK vaults, limits, and watchers',
        url: '/settings',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
    ],
  };
}
