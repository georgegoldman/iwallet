import React from 'react';
import type { Metadata, Viewport } from 'next';
import { Providers } from './providers';

const SITE_URL = 'https://iwalletfi.vercel.app';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#0a0a0a',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: 'iWallet | One Intelligent Wallet for Autonomous Finance',
  description:
    'Speak. Send. Trade. Money at the speed of thought—send assets, trade, launch tokens, and mint NFTs effortlessly on Sui.',
  openGraph: {
    type: 'website',
    url: SITE_URL,
    siteName: 'iWallet',
    title: 'iWallet — Speak. Send. Trade.',
    description:
      'One intelligent wallet for transfers, trading, and autonomous finance. Money at the speed of thought.',
    images: [
      {
        url: '/og-image.png',
        width: 1200,
        height: 630,
        alt: 'iWallet — Speak. Send. Trade. Money at the speed of thought.',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@iwalletfi',
    creator: '@iwalletfi',
    title: 'iWallet — Speak. Send. Trade.',
    description:
      'One intelligent wallet for transfers, trading, and autonomous finance. Money at the speed of thought.',
    images: ['/og-image.png'],
  },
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
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,300..600,0..1,-50..200&display=block"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&display=swap"
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var d=document.documentElement;var f=document.fonts;var done=function(){d.classList.add('iw-icons-ready');};if(!f||typeof f.check!=='function'){done();return;}if(f.check('20px "Material Symbols Rounded"')){done();return;}var settled=false;var mark=function(){if(settled)return;settled=true;done();};if(typeof f.load==='function'){f.load('20px "Material Symbols Rounded"').then(function(list){if(list&&list.length>0)mark();}).catch(function(){});}if(f.ready&&typeof f.ready.then==='function'){f.ready.then(function(){if(f.check('20px "Material Symbols Rounded"'))mark();}).catch(function(){});}setTimeout(mark,3500);}catch(_e){document.documentElement.classList.add('iw-icons-ready');}})();`,
          }}
        />
        <style>{`
          :root {
            /* Canonical iWallet Vermilion P-Scale derived from logo #fb3401 */
            --iw-p50: #ffefe9;
            --iw-p75: #ffd6c7;
            --iw-p100: #ffa88c;
            --iw-p200: #ff6d42;
            --iw-p300: #fb3401;
            --iw-p400: #d42b00;
            --iw-p500: #9e2000;
            --iw-p600: #330a00;
            --iw-p700: #1c0600;
            /* Semantic aliases */
            --iw-brand-50: var(--iw-p50);
            --iw-brand-100: var(--iw-p75);
            --iw-brand-200: var(--iw-p100);
            --iw-brand-300: var(--iw-p100);
            --iw-brand-400: var(--iw-p200);
            --iw-brand-500: var(--iw-p300);
            --iw-brand-600: var(--iw-p400);
            --iw-brand-700: var(--iw-p500);
            --iw-brand-800: var(--iw-p600);
            --iw-brand-900: var(--iw-p700);
            --iw-brand-950: var(--iw-p700);
            --iw-brand-surface: rgba(251, 52, 1, 0.1);
            --iw-brand-surface-strong: rgba(251, 52, 1, 0.18);
            --iw-brand-border: rgba(251, 52, 1, 0.3);
            --iw-brand-border-strong: rgba(251, 52, 1, 0.5);
            --iw-brand-glow: rgba(251, 52, 1, 0.22);
          }
          ::selection {
            background: rgba(251, 52, 1, 0.32);
            color: var(--iw-p50);
          }
          .iw-brand-link:hover {
            color: var(--iw-p200) !important;
          }
          .iw-header-x-link:hover {
            background: var(--iw-brand-surface) !important;
            border-color: var(--iw-brand-border-strong) !important;
            color: var(--iw-p200) !important;
          }
          *, *::before, *::after {
            box-sizing: border-box;
          }
          html {
            scroll-behavior: smooth;
          }
          @keyframes iwIconShimmer {
            0% {
              background-position: -180% 0;
            }
            100% {
              background-position: 180% 0;
            }
          }
          @keyframes iwIconFadeIn {
            from {
              opacity: 0.25;
            }
            to {
              opacity: 1;
            }
          }
          /* Prevent FOUT ligature words ("search", "mic", "attachment") while Material Symbols Rounded loads:
             display a clean neutral shimmer placeholder inside the exact 1em x 1em icon slot. */
          html:not(.iw-icons-ready) .material-symbols-rounded {
            position: relative !important;
            display: inline-block !important;
            width: 1em !important;
            height: 1em !important;
            min-width: 1em !important;
            color: transparent !important;
            overflow: hidden !important;
            white-space: nowrap !important;
            user-select: none !important;
            vertical-align: middle;
          }
          html:not(.iw-icons-ready) .material-symbols-rounded::after {
            content: '';
            position: absolute;
            inset: 10%;
            border-radius: 999px;
            background: linear-gradient(
              110deg,
              rgba(136, 136, 136, 0.2) 18%,
              rgba(192, 192, 192, 0.44) 50%,
              rgba(136, 136, 136, 0.2) 82%
            );
            background-size: 240% 100%;
            animation: iwIconShimmer 1.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
          }
          html.iw-icons-ready .material-symbols-rounded {
            animation: iwIconFadeIn 180ms ease-out both;
          }
          @media (prefers-reduced-motion: reduce) {
            html {
              scroll-behavior: auto;
            }
            html:not(.iw-icons-ready) .material-symbols-rounded::after,
            html.iw-icons-ready .material-symbols-rounded {
              animation: none !important;
            }
          }
          html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            min-height: 100dvh;
            overflow-x: clip;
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
