import React from 'react';
import type { Viewport } from 'next';
import { Providers } from './providers';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#120501',
};

export const metadata = {
  title: 'iWallet | Secure Wallet Infrastructure for AI Agents',
  description: 'Create, fund, monitor, and audit iWallets for existing AI agents on Sui without exposing private keys.',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/favicon.svg', type: 'image/svg+xml' },
    ],
    shortcut: '/icon.svg',
    apple: '/icon.svg',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,300..600,0..1,-50..200"
        />
        <style>{`
          *, *::before, *::after {
            box-sizing: border-box;
          }
          html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            min-height: 100dvh;
            overflow-x: hidden;
            -webkit-tap-highlight-color: transparent;
          }
          .luma-center-scroll {
            scrollbar-width: thin;
            scrollbar-color: rgba(255, 138, 43, 0.35) transparent;
          }
          .luma-center-scroll::-webkit-scrollbar {
            width: 6px;
          }
          .luma-center-scroll::-webkit-scrollbar-thumb {
            background: rgba(255, 138, 43, 0.35);
            border-radius: 999px;
          }
          @media (max-width: 640px) {
            .luma-header {
              padding: 14px 16px !important;
            }
            .luma-landing-main {
              padding: 0 18px calc(20px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .luma-main {
              padding: 8px 14px calc(18px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .luma-drawer {
              top: 66px !important;
              left: 12px !important;
              right: 12px !important;
              width: auto !important;
              max-width: calc(100vw - 24px) !important;
              max-height: calc(100dvh - 82px) !important;
              padding: 16px !important;
              overflow-y: auto !important;
            }
            .luma-receipt-card {
              padding: 12px 13px !important;
              border-radius: 16px !important;
            }
            .luma-receipt-metrics {
              grid-template-columns: repeat(2, 1fr) !important;
            }
            .luma-receipt-objects {
              grid-template-columns: 1fr !important;
            }
            .luma-composer {
              padding: 13px 14px 10px !important;
              border-radius: 22px !important;
              gap: 14px !important;
            }
            .luma-header-actions {
              gap: 6px !important;
              flex-shrink: 0 !important;
            }
            .luma-docs-pill {
              padding: 7px 11px !important;
              font-size: 11.5px !important;
            }
            .luma-start-btn {
              padding: 8px 13px !important;
              font-size: 12px !important;
              white-space: nowrap !important;
            }
          }
        `}</style>
      </head>
      <body style={{ margin: 0, background: '#120501', color: '#ffffff', fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif' }}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
