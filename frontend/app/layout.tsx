import React from 'react';
import type { Metadata, Viewport } from 'next';
import { Providers } from './providers';

const SITE_URL = 'https://iwallet.finance';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  themeColor: '#ffffff',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: 'iWallet',
  title: 'iWallet — Hands-Free Finance From Naira to Stellar & Sui',
  description:
    'Move Naira or crypto hands-free while driving, riding, cooking, or bathing—schedule debts and payroll, and research tokens before you bet.',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'iWallet',
  },
  formatDetection: {
    telephone: false,
  },
  openGraph: {
    type: 'website',
    url: SITE_URL,
    siteName: 'iWallet',
    title: 'iWallet — Your Hands Are Full. Your Money Shouldn’t Stop.',
    description:
      'Talk to move Naira, Stellar, or Sui hands-free—schedule debt reminders & payroll, and run deep token research before placing bets.',
    images: [
      {
        url: '/og-image.png',
        width: 1200,
        height: 630,
        alt: 'iWallet — Hands-free finance from Naira to Stellar & Sui.',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@iwalletfi',
    creator: '@iwalletfi',
    title: 'iWallet — Talk to Move Your Money Hands-Free.',
    description:
      'Built for busy life in Nigeria: voice transfers across ₦ NGN, Stellar & Sui, debt/payroll reminders, and deep token research.',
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
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap"
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=window.localStorage.getItem('iwallet:studio_theme:v1');if(p==='light'){window.localStorage.setItem('iwallet:studio_theme:v1','system');}var pref=p==='dark'?'dark':'system';var t=pref==='dark'?'dark':(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');var d=document.documentElement;d.dataset.theme=t;d.dataset.themePref=pref;d.style.colorScheme=t;var mc=document.querySelector('meta[name="theme-color"]');if(mc)mc.content=t==='dark'?'#0b0b0d':'#ffffff';var signedOut=window.sessionStorage.getItem('iwallet:signed_out')==='1';var hasHash=window.location.hash.indexOf('id_token=')!==-1;var tabUser=window.sessionStorage.getItem('iwallet:active_user_id');var hasTabProf=Boolean(tabUser&&window.localStorage.getItem('iwallet:profile:'+tabUser));var profCount=0;for(var i=0;i<window.localStorage.length;i++){var k=window.localStorage.key(i);if(k&&k.indexOf('iwallet:profile:')===0)profCount++;}d.dataset.hasSession=(!signedOut&&(hasHash||hasTabProf||profCount===1))?'1':'0';}catch(_e){document.documentElement.dataset.theme='light';document.documentElement.dataset.themePref='system';document.documentElement.dataset.hasSession='0';}})();`,
          }}
        />
        <style>{`
          :root {
            /* Apple HIG System Typography (SF Pro on Apple devices, Inter fallback elsewhere) */
            --iw-font-sans: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif;
            --iw-font-mono: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Monaco, Consolas, monospace;

            /* Apple Human Interface Guidelines (HIG) Semantic System Tokens — Light Mode */
            --hig-bg: #ffffff;
            --hig-bg-grouped: #f5f5f7;
            --hig-surface: #ffffff;
            --hig-surface-secondary: #f5f5f7;
            --hig-glass-material: rgba(255, 255, 255, 0.78);
            --hig-fill-secondary: rgba(118, 118, 128, 0.12);
            --hig-fill-tertiary: rgba(118, 118, 128, 0.08);
            --hig-label: #1d1d1f;
            --hig-label-secondary: #6e6e73;
            --hig-label-tertiary: #86868b;
            --hig-separator: rgba(60, 60, 67, 0.12);
            --hig-separator-opaque: #d2d2d7;
            --hig-tint: #18181b;
            --hig-tint-fg: #ffffff;
            --hig-tint-hover: #27272a;
            --hig-tint-soft: rgba(24, 24, 27, 0.08);
            --hig-tint-border: rgba(24, 24, 27, 0.24);
            --hig-tint-ring: rgba(24, 24, 27, 0.16);
            --hig-tint-shadow: 0 4px 16px rgba(15, 23, 42, 0.16);
            --hig-green: #248a3d;
            --hig-green-btn: #248a3d;
            --hig-green-soft: rgba(36, 138, 61, 0.1);
            --hig-green-border: rgba(36, 138, 61, 0.3);
            --hig-orange: #b25000;
            --hig-red: #d70015;
            --hig-shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04);
            --hig-shadow-md: 0 8px 28px rgba(0, 0, 0, 0.07), 0 1px 3px rgba(0, 0, 0, 0.04);
            --hig-shadow-sheet: 0 16px 48px rgba(0, 0, 0, 0.08), 0 2px 6px rgba(0, 0, 0, 0.04);
            --hig-radius-sm: 10px;
            --hig-radius-md: 14px;
            --hig-radius-lg: 20px;
            --hig-radius-xl: 24px;
            --hig-radius-pill: 9999px;
            --hig-ease: cubic-bezier(0.25, 0.1, 0.25, 1);

            /* Signature logo mark orange reserved strictly for the iw emblem; Obsidian Slate for UI accents */
            --iw-logo-orange: #fb3401;
            --iw-p50: #f4f4f5;
            --iw-p75: #e4e4e7;
            --iw-p100: #d4d4d8;
            --iw-p200: #52525b;
            --iw-p300: #18181b;
            --iw-p400: #111113;
            --iw-p500: #09090b;
            --iw-p600: #09090b;
            --iw-p700: #000000;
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
            --iw-brand-surface: rgba(24, 24, 27, 0.08);
            --iw-brand-surface-strong: rgba(24, 24, 27, 0.14);
            --iw-brand-border: rgba(24, 24, 27, 0.22);
            --iw-brand-border-strong: rgba(24, 24, 27, 0.42);
            --iw-brand-glow: rgba(15, 23, 42, 0.16);
            /* System-wide Apple HIG Light aliases */
            --iw-bg: var(--hig-bg);
            --iw-surface: var(--hig-surface-secondary);
            --iw-surface-2: #ececef;
            --iw-surface-hover: var(--hig-fill-tertiary);
            --iw-border: var(--hig-separator);
            --iw-border-strong: var(--hig-separator-opaque);
            --iw-text: var(--hig-label);
            --iw-text-secondary: var(--hig-label-secondary);
            --iw-text-muted: var(--hig-label-tertiary);
            --iw-shadow: var(--hig-shadow-md);
            --iw-canvas-wallpaper: #f2f2f7;
            --iw-glass-bg: var(--hig-glass-material);
            --iw-glass-bg-strong: rgba(255, 255, 255, 0.86);
            --iw-glass-border: var(--hig-separator);
            --iw-glass-shadow: var(--hig-shadow-md);
            --iw-bubble-in-bg: rgba(255, 255, 255, 0.94);
            --iw-bubble-out-bg: var(--hig-surface-secondary);
            --iw-bubble-out-border: var(--hig-separator);
            --iw-shimmer-base: rgba(118, 118, 128, 0.10);
            --iw-shimmer-hi: rgba(255, 255, 255, 0.80);
            --iw-shimmer-accent-base: rgba(24, 24, 27, 0.09);
            --iw-shimmer-accent-hi: rgba(24, 24, 27, 0.18);
          }
          html[data-theme="dark"] {
            /* Refined Graphite Slate Dark Mode — Elevated Charcoal Depth (Zero Pitch-Black Void) */
            --hig-bg: #12151c;
            --hig-bg-grouped: #101319;
            --hig-surface: #1a1e28;
            --hig-surface-secondary: #222734;
            --hig-glass-material: rgba(26, 30, 40, 0.82);
            --hig-fill-secondary: rgba(148, 163, 184, 0.16);
            --hig-fill-tertiary: rgba(148, 163, 184, 0.11);
            --hig-label: #f3f5f9;
            --hig-label-secondary: #a6aec0;
            --hig-label-tertiary: #7d8699;
            --hig-separator: rgba(255, 255, 255, 0.09);
            --hig-separator-opaque: #2f3646;
            --hig-tint: #f3f5f9;
            --hig-tint-fg: #0f1117;
            --hig-tint-hover: #ffffff;
            --hig-tint-soft: rgba(243, 245, 249, 0.12);
            --hig-tint-border: rgba(243, 245, 249, 0.28);
            --hig-tint-ring: rgba(243, 245, 249, 0.20);
            --hig-tint-shadow: 0 4px 16px rgba(0, 0, 0, 0.36);
            --hig-green: #34d399;
            --hig-green-btn: #16a34a;
            --hig-green-soft: rgba(52, 211, 153, 0.14);
            --hig-green-border: rgba(52, 211, 153, 0.34);
            --hig-orange: #fbbf24;
            --hig-red: #f87171;
            --hig-shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.28);
            --hig-shadow-md: 0 12px 32px rgba(0, 0, 0, 0.38);
            --hig-shadow-sheet: 0 24px 64px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.06);

            --iw-p50: rgba(243, 245, 249, 0.08);
            --iw-p75: rgba(243, 245, 249, 0.14);
            --iw-p100: #cbd5e1;
            --iw-p200: #e2e8f0;
            --iw-p300: #f3f5f9;
            --iw-p400: #ffffff;
            --iw-p500: #e2e8f0;
            --iw-brand-surface: rgba(243, 245, 249, 0.10);
            --iw-brand-surface-strong: rgba(243, 245, 249, 0.16);
            --iw-brand-border: rgba(243, 245, 249, 0.24);
            --iw-brand-border-strong: rgba(243, 245, 249, 0.42);
            --iw-brand-glow: rgba(0, 0, 0, 0.34);

            --iw-bg: var(--hig-bg);
            --iw-surface: var(--hig-surface);
            --iw-surface-2: var(--hig-surface-secondary);
            --iw-surface-hover: var(--hig-fill-tertiary);
            --iw-border: var(--hig-separator);
            --iw-border-strong: var(--hig-separator-opaque);
            --iw-text: var(--hig-label);
            --iw-text-secondary: var(--hig-label-secondary);
            --iw-text-muted: var(--hig-label-tertiary);
            --iw-shadow: var(--hig-shadow-md);
            --iw-canvas-wallpaper: #12151c;
            --iw-glass-bg: var(--hig-glass-material);
            --iw-glass-bg-strong: rgba(26, 30, 40, 0.90);
            --iw-glass-border: var(--hig-separator);
            --iw-glass-shadow: var(--hig-shadow-md);
            --iw-bubble-in-bg: rgba(28, 33, 44, 0.94);
            --iw-bubble-out-bg: var(--hig-surface-secondary);
            --iw-bubble-out-border: var(--hig-separator);
            --iw-shimmer-base: rgba(148, 163, 184, 0.14);
            --iw-shimmer-hi: rgba(255, 255, 255, 0.12);
            --iw-shimmer-accent-base: rgba(243, 245, 249, 0.10);
            --iw-shimmer-accent-hi: rgba(243, 245, 249, 0.20);
          }
          ::selection {
            background: var(--hig-tint-soft);
            color: var(--hig-label);
          }
          :where(a, button, select):focus-visible {
            outline: 2px solid rgba(118, 118, 128, 0.38);
            outline-offset: 2px;
          }
          :where(input, textarea):focus-visible {
            outline: none;
            box-shadow: none;
          }
          /* Apple HIG clean numeric inputs (never show jagged browser spinner arrows) */
          input[type="number"] {
            -moz-appearance: textfield;
            appearance: textfield;
            font-variant-numeric: tabular-nums;
          }
          input[type="number"]::-webkit-outer-spin-button,
          input[type="number"]::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
          }
          /* Hide native browser search clear icon so custom Apple HIG clear controls never duplicate */
          input[type="search"]::-webkit-search-decoration,
          input[type="search"]::-webkit-search-cancel-button,
          input[type="search"]::-webkit-search-results-button,
          input[type="search"]::-webkit-search-results-decoration {
            -webkit-appearance: none;
            appearance: none;
            display: none;
          }
          /* Apple HIG subtle tactile feedback, optical typography & mobile polish platform-wide */
          html,
          body {
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
            text-rendering: optimizeLegibility;
            -webkit-tap-highlight-color: transparent;
          }
          button:not(:disabled):active {
            transform: scale(0.985);
          }
          /* Apple HIG Standard Button & Control System (Platform-Wide Consistency) */
          .iw-hig-btn-primary {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            min-height: 44px;
            padding: 0 20px;
            border-radius: 9999px;
            border: none;
            background: var(--hig-tint);
            color: var(--hig-tint-fg);
            font-family: var(--iw-font-sans);
            font-size: 14px;
            font-weight: 600;
            letter-spacing: -0.012em;
            line-height: 1.2;
            white-space: nowrap;
            text-decoration: none;
            box-shadow: var(--hig-tint-shadow);
            cursor: pointer;
            transition: transform 0.14s var(--hig-ease), filter 0.16s ease, background 0.16s ease, color 0.16s ease;
          }
          .iw-hig-btn-primary:hover:not(:disabled) {
            filter: brightness(1.07);
          }
          .iw-hig-btn-primary:active:not(:disabled) {
            transform: scale(0.98);
          }
          .iw-hig-btn-primary:disabled {
            background: var(--hig-fill-secondary);
            color: var(--hig-label-tertiary);
            box-shadow: none;
            cursor: not-allowed;
          }
          .iw-hig-btn-fiat {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            min-height: 44px;
            padding: 0 20px;
            border-radius: 9999px;
            border: none;
            background: var(--hig-green-btn, #248a3d);
            color: #ffffff;
            font-family: var(--iw-font-sans);
            font-size: 14px;
            font-weight: 600;
            letter-spacing: -0.012em;
            line-height: 1.2;
            white-space: nowrap;
            text-decoration: none;
            box-shadow: 0 4px 16px rgba(36, 138, 61, 0.24);
            cursor: pointer;
            transition: transform 0.14s var(--hig-ease), filter 0.16s ease, background 0.16s ease;
          }
          .iw-hig-btn-fiat:hover:not(:disabled) {
            filter: brightness(1.06);
          }
          .iw-hig-btn-fiat:active:not(:disabled) {
            transform: scale(0.98);
          }
          .iw-hig-btn-fiat:disabled {
            background: var(--hig-fill-secondary);
            color: var(--hig-label-tertiary);
            box-shadow: none;
            cursor: not-allowed;
          }
          .iw-hig-btn-secondary {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            min-height: 36px;
            padding: 0 15px;
            border-radius: 9999px;
            border: 1px solid var(--hig-separator);
            background: var(--hig-fill-tertiary);
            color: var(--hig-label);
            font-family: var(--iw-font-sans);
            font-size: 13px;
            font-weight: 580;
            letter-spacing: -0.01em;
            line-height: 1.2;
            white-space: nowrap;
            text-decoration: none;
            cursor: pointer;
            transition: transform 0.14s var(--hig-ease), background 0.15s ease, border-color 0.15s ease;
          }
          .iw-hig-btn-secondary:hover:not(:disabled) {
            background: var(--hig-fill-secondary);
          }
          .iw-hig-btn-secondary:active:not(:disabled) {
            transform: scale(0.97);
          }
          .iw-hig-btn-secondary:disabled {
            opacity: 0.48;
            cursor: not-allowed;
          }
          .iw-hig-btn-destructive {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            min-height: 34px;
            padding: 0 14px;
            border-radius: 9999px;
            border: 1px solid rgba(215, 0, 21, 0.24);
            background: rgba(215, 0, 21, 0.08);
            color: var(--hig-red);
            font-family: var(--iw-font-sans);
            font-size: 12.5px;
            font-weight: 600;
            letter-spacing: -0.01em;
            white-space: nowrap;
            cursor: pointer;
            transition: transform 0.14s var(--hig-ease), background 0.15s ease;
          }
          .iw-hig-btn-destructive:hover:not(:disabled) {
            background: rgba(215, 0, 21, 0.14);
          }
          .iw-hig-btn-destructive:disabled {
            opacity: 0.45;
            cursor: not-allowed;
          }
          .iw-hig-chip {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 5px;
            min-height: 30px;
            padding: 0 12px;
            border-radius: 9999px;
            border: 1px solid var(--hig-separator);
            background: var(--hig-fill-tertiary);
            color: var(--hig-label);
            font-family: var(--iw-font-sans);
            font-size: 12px;
            font-weight: 560;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
            cursor: pointer;
            transition: transform 0.12s var(--hig-ease), background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
          }
          .iw-hig-chip:hover:not(:disabled) {
            background: var(--hig-fill-secondary);
          }
          .iw-hig-chip[data-active="true"] {
            background: var(--hig-tint);
            border-color: var(--hig-tint);
            color: var(--hig-tint-fg);
            font-weight: 620;
          }
          .iw-hig-chip:disabled {
            opacity: 0.45;
            cursor: not-allowed;
          }
          .iw-hig-stepper-btn {
            width: 36px;
            height: 36px;
            border-radius: 9999px;
            border: 1px solid var(--hig-separator);
            background: var(--hig-fill-tertiary);
            color: var(--hig-label);
            font-family: var(--iw-font-sans);
            font-size: 17px;
            font-weight: 500;
            line-height: 1;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            cursor: pointer;
            transition: transform 0.12s var(--hig-ease), background 0.14s ease;
          }
          .iw-hig-stepper-btn:hover:not(:disabled) {
            background: var(--hig-fill-secondary);
          }
          .iw-hig-stepper-btn:disabled {
            opacity: 0.4;
            cursor: not-allowed;
          }
          .iw-hig-segmented {
            display: inline-flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 3px;
            padding: 3px;
            border-radius: 9999px;
            background: var(--hig-fill-secondary);
          }
          .iw-hig-segmented-item {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            min-height: 34px;
            padding: 0 14px;
            border-radius: 9999px;
            border: none;
            background: transparent;
            color: var(--hig-label-secondary);
            font-family: var(--iw-font-sans);
            font-size: 13px;
            font-weight: 560;
            letter-spacing: -0.01em;
            white-space: nowrap;
            cursor: pointer;
            transition: background 150ms var(--hig-ease), color 150ms ease, box-shadow 150ms ease;
          }
          .iw-hig-segmented-item:hover:not(:disabled) {
            color: var(--hig-label);
          }
          .iw-hig-segmented-item[data-active="true"] {
            background: var(--hig-surface);
            color: var(--hig-label);
            font-weight: 640;
            box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12), 0 0.5px 1px rgba(0, 0, 0, 0.06);
          }
          .iw-hig-segmented-item:disabled {
            opacity: 0.5;
            cursor: not-allowed;
          }
          @media (max-width: 600px) {
            input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),
            textarea {
              font-size: max(16px, 1em);
            }
          }
          ::-webkit-scrollbar {
            width: 7px;
            height: 7px;
          }
          ::-webkit-scrollbar-track {
            background: transparent;
          }
          ::-webkit-scrollbar-thumb {
            background: var(--hig-fill-secondary);
            border-radius: 9999px;
          }
          ::-webkit-scrollbar-thumb:hover {
            background: var(--hig-separator-opaque);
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
          html[data-has-session="1"] .doc-home-root,
          html[data-has-session="1"] .iws-home-gate {
            visibility: hidden;
          }
          @keyframes iwShimmerSweep {
            0% {
              background-position: 200% 0;
            }
            100% {
              background-position: -200% 0;
            }
          }
          .iw-shimmer {
            background: linear-gradient(
              90deg,
              var(--iw-shimmer-base) 20%,
              var(--iw-shimmer-hi) 50%,
              var(--iw-shimmer-base) 80%
            );
            background-size: 240% 100%;
            animation: iwShimmerSweep 1.55s cubic-bezier(0.4, 0, 0.2, 1) infinite;
          }
          .iw-shimmer-dark {
            background: linear-gradient(
              90deg,
              rgba(255, 255, 255, 0.05) 20%,
              rgba(255, 255, 255, 0.125) 50%,
              rgba(255, 255, 255, 0.05) 80%
            );
            background-size: 240% 100%;
            animation: iwShimmerSweep 1.55s cubic-bezier(0.4, 0, 0.2, 1) infinite;
          }
          .iw-shimmer-accent {
            background: linear-gradient(
              90deg,
              var(--iw-shimmer-accent-base) 20%,
              var(--iw-shimmer-accent-hi) 50%,
              var(--iw-shimmer-accent-base) 80%
            );
            background-size: 240% 100%;
            animation: iwShimmerSweep 1.55s cubic-bezier(0.4, 0, 0.2, 1) infinite;
          }
          @media (max-width: 900px) {
            .iw-boot-sidebar {
              display: none !important;
            }
          }
          @media (max-width: 1180px) {
            .iw-boot-rail {
              display: none !important;
            }
          }
          @media (prefers-reduced-motion: reduce) {
            html {
              scroll-behavior: auto;
            }
            .iw-shimmer {
              animation: none !important;
              background: var(--iw-shimmer-base) !important;
            }
            .iw-shimmer-dark {
              animation: none !important;
              background: rgba(255, 255, 255, 0.06) !important;
            }
            .iw-shimmer-accent {
              animation: none !important;
              background: var(--iw-shimmer-accent-base) !important;
            }
          }
          html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            min-height: 100dvh;
            overflow-x: clip;
            overscroll-behavior-x: none;
            -webkit-tap-highlight-color: transparent;
            font-family: var(--iw-font-sans);
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
          }
          button, input, textarea, select {
            font-family: inherit;
          }
          code, pre, kbd, samp {
            font-family: var(--iw-font-mono);
          }
          .luma-center-scroll {
            scrollbar-width: thin;
            scrollbar-color: var(--iw-border-strong) transparent;
          }
          .luma-center-scroll::-webkit-scrollbar {
            width: 6px;
          }
          .luma-center-scroll::-webkit-scrollbar-thumb {
            background: var(--iw-border-strong);
            border-radius: 999px;
          }
          .luma-modal-card {
            scrollbar-width: thin;
            scrollbar-color: var(--iw-border-strong) transparent;
          }
          .luma-modal-card::-webkit-scrollbar {
            width: 5px;
          }
          .luma-modal-card::-webkit-scrollbar-thumb {
            background: var(--iw-border-strong);
            border-radius: 999px;
          }
          .iw-settings-mature {
            min-width: 0;
            max-width: 100%;
            overflow-wrap: break-word;
          }
          .iw-settings-mature > * {
            min-width: 0;
            max-width: 100%;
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
              padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px !important;
              gap: 8px !important;
            }
            .luma-landing-main {
              padding: 0 18px calc(20px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .luma-main {
              padding: 4px 12px calc(12px + env(safe-area-inset-bottom, 0px)) !important;
            }
            .iwallet-settings-scroll {
              padding-bottom: calc(40px + env(safe-area-inset-bottom, 0px)) !important;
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
            .luma-composer textarea,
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
              padding: 6px 8px !important;
              border-radius: 26px !important;
              gap: 6px !important;
            }
            .luma-header-actions {
              gap: 4px !important;
              flex-shrink: 0 !important;
              min-width: 0 !important;
            }
            .spatial-scroll-stream {
              scrollbar-width: none;
            }
            .spatial-scroll-stream::-webkit-scrollbar {
              display: none;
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
          .luma-composer textarea::placeholder {
            color: #9ca3af;
            opacity: 1;
          }
          /* =========================================================
             SYSTEM-WIDE LIGHT MODE ADAPTATION FOR SHARED PANELS,
             SETTINGS TABS, DRAWERS, MODALS & EXECUTION RECEIPTS
             (Preserves solid CTA buttons, avatars, NFTs, charts & SVGs)
             ========================================================= */
          html[data-theme="light"] .iw-light-adapt,
          html[data-theme="light"] .luma-drawer,
          html[data-theme="light"] .luma-modal-card,
          html[data-theme="light"] .luma-receipt-card {
            color: #111827 !important;
          }
          html[data-theme="light"] .luma-modal-overlay {
            background: rgba(15, 23, 42, 0.32) !important;
            backdrop-filter: blur(12px) saturate(140%) !important;
            -webkit-backdrop-filter: blur(12px) saturate(140%) !important;
          }
          html[data-theme="light"] .luma-drawer,
          html[data-theme="light"] .luma-modal-card,
          html[data-theme="light"] .luma-receipt-card {
            background: #ffffff !important;
            border-color: #e5e7eb !important;
            box-shadow: 0 14px 40px rgba(15, 23, 42, 0.1), 0 2px 6px rgba(15, 23, 42, 0.04) !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="rgba(14, 14, 14"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(12, 16, 26"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(15, 23, 42"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(16, 16, 16"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(18, 10, 8"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(22, 12, 10"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(22, 13, 8"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(24, 12, 6"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(12, 8, 6"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(56, 36, 24"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(6, 24, 18"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(10, 10, 10"],
          html[data-theme="light"] .iw-light-adapt [style*="rgb(10, 10, 10)"],
          html[data-theme="light"] .iw-light-adapt [style*="rgb(14, 14, 14)"],
          html[data-theme="light"] .iw-light-adapt [style*="rgb(20, 18, 24)"],
          html[data-theme="light"] .iw-light-adapt [style*="rgb(20, 20, 20)"],
          html[data-theme="light"] .iw-light-adapt [style*="rgb(24, 17, 13)"],
          html[data-theme="light"] .iw-light-adapt [style*="rgb(28, 6, 0)"],
          html[data-theme="light"] .luma-drawer [style*="rgba(14, 14, 14"],
          html[data-theme="light"] .luma-drawer [style*="rgba(15, 23, 42"],
          html[data-theme="light"] .luma-modal-card [style*="rgba(14, 14, 14"],
          html[data-theme="light"] .luma-receipt-card [style*="rgba(14, 14, 14"] {
            background: #ffffff !important;
            box-shadow: 0 2px 12px rgba(15, 23, 42, 0.04) !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="rgba(0, 0, 0, 0."],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(5, 6, 10"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(5, 7, 12"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(255, 255, 255, 0.0"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(255, 255, 255, 0.1)"],
          html[data-theme="light"] .luma-drawer [style*="rgba(0, 0, 0, 0."],
          html[data-theme="light"] .luma-drawer [style*="rgba(255, 255, 255, 0.0"],
          html[data-theme="light"] .luma-modal-card [style*="rgba(0, 0, 0, 0."],
          html[data-theme="light"] .luma-modal-card [style*="rgba(255, 255, 255, 0.0"],
          html[data-theme="light"] .luma-receipt-card [style*="rgba(0, 0, 0, 0."],
          html[data-theme="light"] .luma-receipt-card [style*="rgba(255, 255, 255, 0.0"] {
            background: #f5f6f8 !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="border: 1px solid rgba(255, 255, 255"],
          html[data-theme="light"] .iw-light-adapt [style*="border-color: rgba(255, 255, 255"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(255, 186, 120"],
          html[data-theme="light"] .iw-light-adapt [style*="rgba(255, 214, 165"],
          html[data-theme="light"] .luma-drawer [style*="rgba(255, 255, 255, 0."],
          html[data-theme="light"] .luma-modal-card [style*="rgba(255, 255, 255, 0."],
          html[data-theme="light"] .luma-receipt-card [style*="rgba(255, 255, 255, 0."] {
            border-color: #e5e7eb !important;
          }
          html[data-theme="light"] .iw-light-adapt input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),
          html[data-theme="light"] .iw-light-adapt textarea,
          html[data-theme="light"] .iw-light-adapt select,
          html[data-theme="light"] .luma-drawer input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),
          html[data-theme="light"] .luma-drawer textarea,
          html[data-theme="light"] .luma-drawer select,
          html[data-theme="light"] .luma-modal-card input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),
          html[data-theme="light"] .luma-modal-card textarea,
          html[data-theme="light"] .luma-modal-card select {
            background: #ffffff !important;
            border-color: #d1d5db !important;
            color: #111827 !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 247, 237)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 241, 236)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 239, 233)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(245, 245, 245)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(248, 250, 252)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(226, 232, 240)"],
          html[data-theme="light"] .luma-drawer [style*="color: rgb(255, 247, 237)"],
          html[data-theme="light"] .luma-drawer [style*="color: rgb(245, 245, 245)"],
          html[data-theme="light"] .luma-modal-card [style*="color: rgb(255, 247, 237)"],
          html[data-theme="light"] .luma-modal-card [style*="color: rgb(245, 245, 245)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(255, 247, 237)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(255, 241, 236)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(245, 245, 245)"] {
            color: #111827 !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="color: rgba(255, 247, 237"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgba(255, 241, 236"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgba(255, 221, 209"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgba(255, 255, 255, 0."],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(203, 213, 225)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(148, 163, 184)"],
          html[data-theme="light"] .luma-drawer [style*="color: rgba(255, 247, 237"],
          html[data-theme="light"] .luma-drawer [style*="color: rgba(255, 255, 255, 0."],
          html[data-theme="light"] .luma-modal-card [style*="color: rgba(255, 247, 237"],
          html[data-theme="light"] .luma-modal-card [style*="color: rgba(255, 255, 255, 0."],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgba(255, 247, 237"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgba(255, 255, 255, 0."],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(148, 163, 184)"] {
            color: #4b5563 !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(110, 231, 183)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(167, 243, 208)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(52, 211, 153)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(134, 239, 172)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(110, 231, 183)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(167, 243, 208)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(52, 211, 153)"] {
            color: #047857 !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(254, 215, 170)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(253, 230, 138)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(252, 211, 77)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 185, 161)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 221, 209)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 141, 105)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(254, 215, 170)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(255, 185, 161)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(255, 141, 105)"] {
            color: #c2410c !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(253, 164, 175)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(251, 113, 133)"],
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(255, 228, 230)"],
          html[data-theme="light"] .luma-modal-card [style*="color: rgb(253, 164, 175)"],
          html[data-theme="light"] .luma-receipt-card [style*="color: rgb(253, 164, 175)"] {
            color: #be123c !important;
          }
          html[data-theme="light"] .iw-light-adapt [style*="color: rgb(165, 180, 252)"] {
            color: #4338ca !important;
          }
          html[data-theme="light"] .iw-light-adapt code,
          html[data-theme="light"] .luma-drawer code,
          html[data-theme="light"] .luma-receipt-card code {
            background: #f3f4f6 !important;
            color: #111827 !important;
          }
          /* =========================================================
             MATURE MONOCHROME-FIRST SETTINGS POLISH (ALL 5 TABS)
             Replaces legacy neon card outlines & loud tint badges with
             calm hairline surfaces while preserving explicit hex previews
             ========================================================= */
          .iw-settings-mature > div,
          .iw-settings-mature > div > div[style*="border-radius: 20px"],
          .iw-settings-mature > div > div[style*="border-radius: 18px"] {
            border-radius: 16px !important;
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }
          html[data-theme="light"] .iw-settings-mature > div[style*="border: 1px solid rgba("],
          html[data-theme="light"] .iw-settings-mature > div > div[style*="border: 1px solid rgba("] {
            background: #ffffff !important;
            border-color: #e5e7eb !important;
            box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03) !important;
          }
          html[data-theme="dark"] .iw-settings-mature > div[style*="border: 1px solid rgba("],
          html[data-theme="dark"] .iw-settings-mature > div > div[style*="border: 1px solid rgba("] {
            background: #111114 !important;
            border-color: #24242b !important;
            box-shadow: none !important;
          }
          html[data-theme="light"] .iw-settings-mature [style*="rgba(251, 191, 36, 0."],
          html[data-theme="light"] .iw-settings-mature [style*="rgba(255, 186, 120, 0."],
          html[data-theme="light"] .iw-settings-mature [style*="rgba(251, 52, 1, 0."],
          html[data-theme="light"] .iw-settings-mature [style*="rgba(16, 185, 129, 0."],
          html[data-theme="light"] .iw-settings-mature [style*="rgba(52, 211, 153, 0."],
          html[data-theme="light"] .iw-settings-mature [style*="rgba(99, 102, 241, 0."] {
            background: #f8f9fb !important;
            border-color: #e5e7eb !important;
            color: #374151 !important;
          }
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(16, 185, 129, 0."],
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(251, 191, 36, 0."],
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(251, 52, 1, 0."],
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(99, 102, 241, 0."] {
            background: #ffffff !important;
            border-color: #d1d5db !important;
            color: #111827 !important;
          }
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(16, 185, 129, 0."]:hover,
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(251, 191, 36, 0."]:hover,
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(251, 52, 1, 0."]:hover,
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(99, 102, 241, 0."]:hover {
            background: #f3f4f6 !important;
          }
          html[data-theme="light"] .iw-settings-mature button[style*="rgba(244, 63, 94, 0."] {
            background: #ffffff !important;
            border-color: #fecdd3 !important;
            color: #be123c !important;
          }
          html[data-theme="dark"] .iw-settings-mature [style*="rgba(251, 191, 36, 0."],
          html[data-theme="dark"] .iw-settings-mature [style*="rgba(255, 186, 120, 0."],
          html[data-theme="dark"] .iw-settings-mature [style*="rgba(16, 185, 129, 0."],
          html[data-theme="dark"] .iw-settings-mature [style*="rgba(52, 211, 153, 0."] {
            border-color: #2b2b34 !important;
          }
          @media (max-width: 390px) {
            .luma-composer-icon-btn {
              width: 36px !important;
              height: 36px !important;
            }
            .luma-composer-mic-btn {
              width: 36px !important;
              height: 36px !important;
            }
          }
        `}</style>
      </head>
      <body style={{ margin: 0, background: 'var(--iw-bg)', color: 'var(--iw-text)', fontFamily: 'var(--iw-font-sans)', transition: 'background-color 0.2s ease, color 0.2s ease' }}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
