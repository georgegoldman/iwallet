import React from 'react';
import type { Viewport } from 'next';
import { Providers } from './providers';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#0a0a0a',
};

export const metadata = {
  title: 'iWallet | Secure Wallet Infrastructure for AI Agents',
  description: 'Create, fund, monitor, and audit iWallets for existing AI agents on Sui without exposing private keys.',
  icons: {
    icon: [
      { url: '/icon.svg?v=3', type: 'image/svg+xml' },
      { url: '/favicon-32x32.png?v=3', sizes: '32x32', type: 'image/png' },
      { url: '/favicon.ico?v=3', sizes: 'any' },
    ],
    shortcut: '/favicon.ico?v=3',
    apple: [{ url: '/apple-touch-icon.png?v=3', sizes: '180x180', type: 'image/png' }],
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
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&display=swap"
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
            scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
          }
          .luma-center-scroll::-webkit-scrollbar {
            width: 6px;
          }
          .luma-center-scroll::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.22);
            border-radius: 999px;
          }
          .luma-modal-card {
            scrollbar-width: thin;
            scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
          }
          .luma-modal-card::-webkit-scrollbar {
            width: 5px;
          }
          .luma-modal-card::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.16);
            border-radius: 999px;
          }
          @media (max-width: 768px) {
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
          }
          @media (max-width: 640px) {
            .luma-header {
              padding: calc(12px + env(safe-area-inset-top, 0px)) 14px 12px !important;
              gap: 8px !important;
            }
            .luma-landing-main {
              padding: 0 18px calc(20px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .luma-main {
              padding: 6px 12px calc(14px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .iwallet-settings-scroll {
              padding-bottom: calc(34px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .luma-modal-overlay {
              padding: 12px !important;
              align-items: flex-end !important;
            }
            .luma-modal-card {
              width: 100% !important;
              max-width: calc(100vw - 24px) !important;
              max-height: calc(100dvh - 28px - env(safe-area-inset-top, 0px)) !important;
              padding: 18px 16px calc(18px + env(safe-area-inset-bottom, 0px)) !important;
              border-radius: 22px !important;
              overflow-y: auto !important;
            }
            /* Prevent iOS Safari auto-zoom on form field focus */
            .luma-composer input,
            .luma-chat-search input,
            .iwallet-zk-banner input:not([type="checkbox"]):not([type="file"]),
            .iwallet-zk-banner textarea,
            .iwallet-settings-scroll input:not([type="checkbox"]):not([type="file"]),
            .iwallet-settings-scroll select,
            .iwallet-settings-scroll textarea,
            .luma-modal-card input:not([type="checkbox"]):not([type="file"]),
            .luma-modal-card select {
              font-size: 16px !important;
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
              padding: 14px 14px 12px !important;
              border-radius: 24px !important;
              gap: 12px !important;
            }
            .luma-header-actions {
              gap: 6px !important;
              flex-shrink: 1 !important;
              min-width: 0 !important;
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
            /* Prevent stacked mobile GPU blur stalls across scrolled headers & settings cards */
            .luma-header *,
            .iwallet-settings-scroll * {
              backdrop-filter: none !important;
              -webkit-backdrop-filter: none !important;
            }
          }
          @media (max-width: 390px) {
            .luma-composer-icon-btn {
              width: 44px !important;
              height: 44px !important;
            }
            .luma-composer-mic-btn {
              width: 46px !important;
              height: 46px !important;
            }
          }
        `}</style>
      </head>
      <body style={{ margin: 0, background: '#0a0a0a', color: '#f5f5f5', fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif' }}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
