'use client';

import React from 'react';
import DocMotionStage from './DocMotionStage';

interface MatrixColumn {
  heading: string;
  links: Array<{ label: string; href: string }>;
}

const MATRIX_COLUMNS: MatrixColumn[] = [
  {
    heading: 'INTELLIGENCE & MODES',
    links: [
      { label: 'Voice Sphere (/voice)', href: '#voice-chat' },
      { label: 'Conversational Chat (/chat)', href: '#voice-chat' },
      { label: '@username.iwallet.sui', href: '#identity' },
      { label: 'Live Balances & Receipts', href: '#payments' },
    ],
  },
  {
    heading: 'WHAT IT CAN DO',
    links: [
      { label: 'Send SUI, USDC & Tokens', href: '#payments' },
      { label: 'Swap on Bonding Curves', href: '#trading-launchpad' },
      { label: 'Launch Custom Tokens', href: '#trading-launchpad' },
      { label: 'Market Feed & Graduation', href: '#trading-launchpad' },
      { label: 'Mint NFTs & Save Objects', href: '#collectibles' },
    ],
  },
  {
    heading: 'GUARDRAILS & KEYS',
    links: [
      { label: 'Spending Budget Calibration', href: '#guardrails' },
      { label: 'Multi-Coin Per-Asset Caps', href: '#guardrails' },
      { label: 'Mysten Seal', href: '#autonomous-mcp' },
      { label: 'Export & Import Backup', href: '#export-import' },
    ],
  },
  {
    heading: 'GUIDES & SAFETY',
    links: [
      { label: '5-Step First-Run Quickstart', href: '#quickstart' },
      { label: 'Verified Prompts to Try', href: '#prompts' },
      { label: 'Avoid Vault Rotation Loss', href: '#recovery-rules' },
      { label: 'Passkey Origin (rpId)', href: '#passkeys' },
      { label: 'Frequently Asked', href: '#faq' },
    ],
  },
];

const SAMPLE_PROMPTS = [
  {
    prompt: '"Send 0.5 SUI to @david"',
    action: 'Resolves david.iwallet.sui on-chain and executes an autonomous ZK-verified transfer within your SUI cap.',
  },
  {
    prompt: '"Stage my incoming coins"',
    action: 'Absorbs pending Slush Wallet transfers (Receiving<Coin<T>> & send_funds) into staged vault balances.',
  },
  {
    prompt: '"Launch GOLDMAN token with 0.1 SUI"',
    action: 'Compiles and deploys a dynamic Move coin, burns UpgradeCap & TreasuryCap, and seeds a BondingCurveTunnel.',
  },
  {
    prompt: '"Buy 0.05 SUI of GOLDMAN"',
    action: 'Swaps SUI for GOLDMAN on the constant-product bonding curve and stages tokens directly into your vault.',
  },
  {
    prompt: '"Show token market feed"',
    action: 'Fetches live bonding-curve reserves, spot pricing, recent trades, and 500 SUI Cetus graduation progress.',
  },
  {
    prompt: '"Check my balance and recent transfers"',
    action: 'Reads live on-chain SUI, USDC, and custom token holdings plus recent Suiscan transaction receipts.',
  },
  {
    prompt: '"Mint an iWallet NFT to @david"',
    action: 'Mints an on-chain Sui Testnet collectible object and delivers it to @david or your own vault.',
  },
];

export default function DocLandingView({ isHome = true }: { isHome?: boolean }) {
  return (
    <div className={isHome ? 'doc-root doc-home-root' : 'doc-root'}>
      <style>{`
        .doc-root,
        .doc-root *,
        .doc-root *::before,
        .doc-root *::after {
          box-sizing: border-box;
        }
        .doc-root {
          min-height: 100vh;
          background: #0a0a0a;
          color: #e5e5e5;
          position: relative;
          overflow-x: clip;
        }
        .doc-grain {
          position: fixed;
          inset: 0;
          pointer-events: none;
          opacity: 0.04;
          background-image: radial-gradient(rgba(255, 255, 255, 0.7) 0.55px, transparent 0.55px);
          background-size: 3px 3px;
          z-index: 15;
        }
        .doc-preloader {
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          z-index: 999;
          pointer-events: none;
          user-select: none;
          padding: 10px 18px;
        }
        .doc-preloader-track {
          width: 100%;
          display: flex;
          justify-content: flex-start;
        }
        .doc-preloader-runner {
          width: 100%;
          padding-left: 1.5ch;
          position: relative;
        }
        .doc-preloader-digits {
          margin: 0;
          width: 3ch;
          text-align: right;
          font-variant-numeric: tabular-nums;
          font-size: 13px;
          font-weight: 500;
          color: var(--iw-brand-400, #ff5c2b);
          text-shadow: 0 0 12px rgba(251, 52, 1, 0.45);
          transition: margin-left 210ms cubic-bezier(0.2, 0.6, 0.15, 1), opacity 240ms ease;
        }
        .doc-container {
          position: relative;
          z-index: 2;
          max-width: 1060px;
          margin: 0 auto;
          padding: 0 28px;
        }
        .doc-topbar-wrap {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 40;
          background: rgba(10, 10, 10, 0);
          border-bottom: 1px solid rgba(255, 255, 255, 0);
          transition: background 0.32s ease, border-color 0.32s ease, backdrop-filter 0.32s ease;
          pointer-events: none;
        }
        .doc-topbar-wrap[data-scrolled="true"] {
          background: rgba(10, 10, 10, 0.78);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          border-bottom-color: rgba(255, 255, 255, 0.07);
        }
        .doc-topbar {
          width: 100%;
          max-width: 1060px;
          margin: 0 auto;
          padding: 14px 28px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
        }
        .doc-topbar a {
          pointer-events: auto;
        }
        .doc-brand {
          display: inline-flex;
          align-items: center;
          gap: 10px;
          min-height: 36px;
          text-decoration: none;
          color: #f5f5f5;
          font-size: 13px;
          font-weight: 500;
          letter-spacing: -0.01em;
        }
        .doc-brand-sep {
          color: #4a4a4a;
        }
        .doc-brand-tag {
          color: #7c7c7c;
          font-weight: 400;
        }
        .doc-back-link {
          display: inline-flex;
          align-items: center;
          min-height: 36px;
          text-decoration: none;
          color: #a3a3a3;
          font-size: 12.5px;
          white-space: nowrap;
          transition: color 0.16s ease;
        }
        .doc-back-link:hover {
          color: var(--iw-brand-400, #ff5c2b);
        }
        .doc-auth-actions {
          display: inline-flex;
          align-items: center;
          gap: 16px;
        }
        .doc-signup-cta {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 32px;
          padding: 6px 14px;
          border-radius: 2px;
          background: var(--iw-p400, #d42b00);
          border: 1px solid var(--iw-p400, #d42b00);
          color: #ffffff;
          text-decoration: none;
          font-size: 12px;
          font-weight: 500;
          letter-spacing: -0.01em;
          white-space: nowrap;
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .doc-signup-cta:hover {
          background: var(--iw-p300, #fb3401);
          border-color: var(--iw-p300, #fb3401);
        }
        .doc-signup-cta:active {
          background: var(--iw-p500, #9e2000);
          border-color: var(--iw-p500, #9e2000);
        }
        .doc-scroll-progress {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          height: 1.5px;
          z-index: 60;
          pointer-events: none;
          background: rgba(255, 255, 255, 0.04);
          opacity: 0;
          transition: opacity 0.35s ease;
        }
        .doc-scroll-progress[data-visible="true"] {
          opacity: 1;
        }
        .doc-scroll-progress-bar {
          width: 100%;
          height: 100%;
          background: var(--iw-p300, #fb3401);
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
        }
        .doc-opening-stage {
          position: fixed;
          inset: 0;
          z-index: 1;
          width: 100%;
          height: 100vh;
          height: 100svh;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          box-sizing: border-box;
          overflow: hidden;
        }
        .doc-opening-canvas {
          width: 100%;
          transform-origin: center center;
          will-change: transform, opacity, filter;
        }
        .doc-opening-spacer {
          position: relative;
          z-index: 2;
          height: 100vh;
          height: 100svh;
          width: 100%;
          pointer-events: none;
        }
        .doc-curtain-sheet {
          position: relative;
          z-index: 5;
          background: linear-gradient(
            180deg,
            rgba(10, 10, 10, 0) 0%,
            rgba(10, 10, 10, 0.18) 170px,
            rgba(10, 10, 10, 0.34) 480px,
            rgba(10, 10, 10, 0.44) 100%
          );
        }
        .doc-scroll-cue {
          position: absolute;
          bottom: 24px;
          left: 50%;
          transform: translate3d(-50%, 0, 0);
          display: inline-flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
          background: transparent;
          border: none;
          padding: 8px 14px;
          cursor: pointer;
          pointer-events: auto;
          color: #5a5a5a;
          font-size: 9.5px;
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          letter-spacing: 0.18em;
          text-transform: uppercase;
          transition: opacity 0.45s cubic-bezier(0.22, 1, 0.36, 1), transform 0.45s cubic-bezier(0.22, 1, 0.36, 1), color 0.2s ease;
          z-index: 10;
        }
        .doc-scroll-cue:hover {
          color: var(--iw-p100, #ffa88c);
        }
        .doc-scroll-cue[data-hidden="true"] {
          opacity: 0;
          transform: translate3d(-50%, 8px, 0);
          pointer-events: none;
        }
        .doc-scroll-cue-track {
          position: relative;
          width: 1px;
          height: 30px;
          background: rgba(255, 255, 255, 0.12);
          overflow: hidden;
        }
        .doc-scroll-cue-tick {
          position: absolute;
          top: -12px;
          left: 0;
          width: 1px;
          height: 12px;
          background: var(--iw-p300, #fb3401);
          animation: docScrollTick 2.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }
        @keyframes docScrollTick {
          0% {
            transform: translate3d(0, 0, 0);
            opacity: 0;
          }
          20% {
            opacity: 1;
          }
          80% {
            opacity: 0.9;
          }
          100% {
            transform: translate3d(0, 44px, 0);
            opacity: 0;
          }
        }
        .doc-hero-split {
          position: relative;
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          gap: 32px;
          margin-top: 0;
          padding-top: clamp(82px, 11.5vh, 122px);
          padding-bottom: 64px;
          scroll-margin-top: 0;
        }
        .doc-hero-copy {
          display: flex;
          flex-direction: column;
          max-width: 600px;
        }
        .doc-hero-headline {
          margin: 0;
          font-size: clamp(28px, 3.85vw, 46px);
          font-weight: 400;
          line-height: 1.16;
          letter-spacing: -0.026em;
          color: #848484;
          max-width: 600px;
          perspective: 900px;
          text-shadow: 0 2px 20px rgba(0, 0, 0, 0.88);
        }
        .doc-hero-headline strong {
          font-weight: 400;
          color: #ffffff;
          transition: color 0.95s cubic-bezier(0.16, 1, 0.3, 1) 200ms;
        }
        .doc-hero-line {
          display: block;
          overflow: hidden;
          padding-bottom: 0.08em;
          margin-bottom: -0.08em;
        }
        .doc-hero-line-inner {
          display: block;
        }
        .doc-hero-cta-wrap {
          flex-shrink: 0;
        }
        .doc-primary-cta {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: var(--iw-p400, #d42b00);
          border: 1px solid var(--iw-p400, #d42b00);
          color: #ffffff;
          text-decoration: none;
          font-size: 12.5px;
          font-weight: 500;
          letter-spacing: -0.01em;
          padding: 12px 22px;
          min-height: 42px;
          border-radius: 2px;
          white-space: nowrap;
          flex-shrink: 0;
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .doc-primary-cta:hover {
          background: var(--iw-p300, #fb3401);
          border-color: var(--iw-p300, #fb3401);
        }
        .doc-primary-cta:active {
          background: var(--iw-p500, #9e2000);
          border-color: var(--iw-p500, #9e2000);
        }
        .doc-matrix {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 32px;
          padding-bottom: 56px;
        }
        .doc-matrix-heading {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          margin: 0 0 14px;
          font-size: 10.5px;
          font-weight: 500;
          letter-spacing: 0.11em;
          text-transform: uppercase;
          color: #6a6a6a;
        }
        .doc-matrix-heading::before {
          content: '';
          width: 0;
          height: 1px;
          background: var(--iw-p300, #fb3401);
          opacity: 0;
          transition: width 0.65s cubic-bezier(0.16, 1, 0.3, 1) calc(var(--reveal-delay, 0ms) + 180ms), opacity 0.45s ease calc(var(--reveal-delay, 0ms) + 180ms);
        }
        .doc-matrix-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .doc-matrix-link {
          display: inline-flex;
          align-items: center;
          min-height: 30px;
          color: #dcdcdc;
          text-decoration: none;
          font-size: 12.5px;
          line-height: 1.4;
          overflow-wrap: anywhere;
          transition: color 0.16s ease;
        }
        .doc-matrix-link:hover {
          color: var(--iw-brand-400, #ff5c2b);
        }
        .doc-hairline-footer {
          border-top: 1px solid #1d1d1d;
          padding: 14px 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          font-size: 10.5px;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: #4f4f4f;
        }
        .doc-hairline-footer a {
          color: #7c7c7c;
          text-decoration: none;
          white-space: nowrap;
          transition: color 0.15s ease;
        }
        .doc-hairline-footer a:hover {
          color: var(--iw-brand-400, #ff5c2b);
        }
        .doc-sticky-nav {
          position: sticky;
          top: 0;
          z-index: 20;
          background: rgba(10, 10, 10, 0.9);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          border-top: 1px solid #191919;
          border-bottom: 1px solid #191919;
          margin-bottom: 56px;
        }
        .doc-sticky-inner {
          max-width: 1060px;
          margin: 0 auto;
          padding: 8px 28px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 20px;
        }
        .doc-sticky-links {
          display: flex;
          align-items: center;
          gap: 20px;
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
          scrollbar-width: none;
          -ms-overflow-style: none;
          white-space: nowrap;
          min-width: 0;
          flex: 1;
        }
        .doc-sticky-links::-webkit-scrollbar {
          display: none;
        }
        .doc-sticky-links a {
          display: inline-flex;
          align-items: center;
          min-height: 36px;
          color: #888888;
          text-decoration: none;
          font-size: 12px;
          flex-shrink: 0;
          transition: color 0.15s ease;
        }
        .doc-sticky-links a:hover {
          color: var(--iw-brand-400, #ff5c2b);
        }
        .doc-sticky-launch {
          display: inline-flex;
          align-items: center;
          min-height: 36px;
          color: var(--iw-brand-400, #ff5c2b);
          text-decoration: none;
          font-size: 11.5px;
          white-space: nowrap;
          flex-shrink: 0;
          transition: color 0.15s ease;
        }
        .doc-sticky-launch:hover {
          color: var(--iw-brand-300, #ff8d69);
        }
        .doc-manual {
          padding-top: 0;
          padding-bottom: 56px;
          display: flex;
          flex-direction: column;
          gap: 72px;
        }
        .doc-bottom-footer {
          border-top: 1px solid #1d1d1d;
          padding: 18px 0 calc(36px + env(safe-area-inset-bottom, 0px));
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          font-size: 10.5px;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: #4f4f4f;
        }
        .doc-bottom-footer a {
          color: #7c7c7c;
          text-decoration: none;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          white-space: nowrap;
          transition: color 0.15s ease;
        }
        .doc-bottom-footer a:hover {
          color: var(--iw-brand-400, #ff5c2b);
        }
        .doc-section {
          position: relative;
          scroll-margin-top: 84px;
          display: grid;
          grid-template-columns: 230px minmax(0, 1fr);
          gap: 40px;
          padding-top: 32px;
          border-top: 1px solid #1a1a1a;
        }
        .doc-section-rail {
          display: flex;
          flex-direction: column;
          gap: 8px;
          position: sticky;
          top: 84px;
          align-self: start;
        }
        .doc-section-kicker {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          font-size: 10.5px;
          font-weight: 500;
          letter-spacing: 0.11em;
          text-transform: uppercase;
          color: #6e6e6e;
          transition: color 0.45s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .doc-section-kicker::before {
          content: '';
          width: 0;
          height: 1px;
          background: var(--iw-p300, #fb3401);
          transition: width 0.55s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.45s ease;
          opacity: 0;
        }
        .doc-section[data-active="true"] .doc-section-kicker {
          color: var(--iw-p200, #ff6d42);
        }
        .doc-section[data-active="true"] .doc-section-kicker::before {
          width: 14px;
          opacity: 1;
        }
        .doc-section-title {
          margin: 0;
          font-size: 20px;
          font-weight: 400;
          letter-spacing: -0.02em;
          line-height: 1.28;
          color: #f5f5f5;
          text-shadow: 0 2px 16px rgba(0, 0, 0, 0.85);
        }
        .doc-section-body {
          display: flex;
          flex-direction: column;
          gap: 20px;
          color: #b5b5b5;
          font-size: 14.5px;
          line-height: 1.72;
          min-width: 0;
          text-shadow: 0 1px 12px rgba(0, 0, 0, 0.82);
        }
        .doc-section-body p {
          margin: 0;
        }
        .doc-section-body strong {
          color: #f3f3f3;
          font-weight: 500;
        }
        .doc-code {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 12.5px;
          color: #efefef;
          background: #151515;
          border: 1px solid #262626;
          padding: 1px 6px;
          border-radius: 3px;
          overflow-wrap: anywhere;
        }
        .doc-steps {
          display: flex;
          flex-direction: column;
          border-top: 1px solid #1a1a1a;
        }
        .doc-step {
          display: grid;
          grid-template-columns: 44px minmax(0, 1fr);
          gap: 16px;
          padding: 18px 0;
          border-bottom: 1px solid #171717;
        }
        .doc-step-num {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 12px;
          color: var(--iw-brand-400, #ff5c2b);
          padding-top: 2px;
        }
        .doc-step-title {
          margin: 0 0 4px;
          font-size: 14.5px;
          font-weight: 500;
          color: #f2f2f2;
        }
        .doc-step-desc {
          margin: 0;
          font-size: 13.5px;
          color: #8f8f8f;
          line-height: 1.62;
        }
        .doc-prompts-list {
          display: flex;
          flex-direction: column;
          border-top: 1px solid #1a1a1a;
        }
        .doc-prompt-row {
          display: grid;
          grid-template-columns: minmax(210px, 0.95fr) minmax(0, 1.35fr);
          gap: 20px;
          padding: 16px 0;
          border-bottom: 1px solid #171717;
          align-items: baseline;
          transition: border-color 0.25s ease, padding-left 0.28s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .doc-prompt-row:hover {
          border-bottom-color: rgba(251, 52, 1, 0.28);
          padding-left: 6px;
        }
        .doc-prompt-cmd {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 12.5px;
          color: #f5f5f5;
          overflow-wrap: anywhere;
          transition: color 0.2s ease;
        }
        .doc-prompt-row:hover .doc-prompt-cmd {
          color: var(--iw-p50, #ffefe9);
        }
        .doc-prompt-outcome {
          font-size: 13.5px;
          color: #8f8f8f;
          line-height: 1.58;
        }
        .doc-callout {
          border-left: 2px solid var(--iw-p300, #fb3401);
          padding: 4px 0 4px 18px;
          color: #b5b5b5;
          font-size: 13.5px;
          line-height: 1.65;
        }
        .doc-callout-warn {
          border-left-color: var(--iw-p200, #ff6d42);
        }
        .doc-callout-safe {
          border-left-color: #10b981;
        }
        .doc-comparison {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
        }
        .doc-panel {
          border: 1px solid rgba(255, 255, 255, 0.1);
          background: rgba(14, 14, 14, 0.78);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          padding: 18px 20px;
          border-radius: 2px;
          transition: border-color 0.28s ease, background 0.28s ease;
        }
        .doc-panel:hover {
          border-color: rgba(251, 52, 1, 0.3);
          background: rgba(18, 18, 18, 0.86);
        }
        .doc-panel-label {
          font-size: 10.5px;
          letter-spacing: 0.1em;
          text-transform: uppercase;
          color: #6a6a6a;
          margin-bottom: 8px;
        }
        .doc-panel-heading {
          font-size: 14.5px;
          font-weight: 500;
          color: #f5f5f5;
          margin: 0 0 8px;
        }
        .doc-panel-copy {
          font-size: 13px;
          color: #8e8e8e;
          line-height: 1.6;
          margin: 0;
        }
        .doc-faq-list {
          display: flex;
          flex-direction: column;
          border-top: 1px solid #1b1b1b;
        }
        .doc-faq-item {
          border-bottom: 1px solid #181818;
          padding: 6px 0;
        }
        .doc-faq-item summary {
          cursor: pointer;
          list-style: none;
          min-height: 44px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          color: #ededed;
          font-size: 14px;
          font-weight: 500;
          padding: 8px 0;
        }
        .doc-faq-item summary::-webkit-details-marker {
          display: none;
        }
        .doc-faq-plus {
          color: #666666;
          font-size: 16px;
          line-height: 1;
          transition: transform 0.18s ease, color 0.18s ease;
          flex-shrink: 0;
        }
        .doc-faq-item[open] .doc-faq-plus {
          transform: rotate(45deg);
          color: var(--iw-brand-500, #fb3401);
        }
        .doc-faq-item p {
          margin: 4px 0 14px;
          font-size: 13.5px;
          color: #8f8f8f;
          line-height: 1.65;
        }

        /* Mature, minimalist optical focus-pull scroll choreography (SSR stays 100% visible) */
        [data-doc-scroll-ready="true"] .doc-hero-split::before {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: 1px;
          background: linear-gradient(90deg, rgba(251, 52, 1, 0.62) 0%, rgba(255, 109, 66, 0.2) 16%, rgba(255, 255, 255, 0.08) 42%, rgba(255, 255, 255, 0) 100%);
          transform-origin: left center;
          transform: scaleX(0);
          opacity: 0;
          transition:
            transform 1.1s cubic-bezier(0.16, 1, 0.3, 1),
            opacity 0.65s ease;
        }
        [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"]::before {
          transform: scaleX(1);
          opacity: 1;
        }
        [data-doc-scroll-ready="true"] .doc-hero-split .doc-hero-line-inner {
          opacity: 0;
          filter: blur(9px);
          letter-spacing: 0.008em;
          transform: translate3d(0, 118%, 0) rotateX(11deg) scale(1.015);
          transform-origin: left bottom;
          transition:
            opacity 0.9s cubic-bezier(0.16, 1, 0.3, 1) var(--line-delay, 0ms),
            filter 0.94s cubic-bezier(0.16, 1, 0.3, 1) var(--line-delay, 0ms),
            letter-spacing 1.08s cubic-bezier(0.16, 1, 0.3, 1) var(--line-delay, 0ms),
            transform 1.08s cubic-bezier(0.16, 1, 0.3, 1) var(--line-delay, 0ms);
          will-change: transform, opacity, filter;
        }
        [data-doc-scroll-ready="true"] .doc-hero-split .doc-hero-headline strong {
          color: #848484;
        }
        [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"] .doc-hero-line-inner {
          opacity: 1;
          filter: none;
          letter-spacing: -0.026em;
          transform: translate3d(0, 0, 0) rotateX(0deg) scale(1);
        }
        [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"] .doc-hero-headline strong {
          color: #ffffff;
        }
        [data-doc-scroll-ready="true"] .doc-hero-split .doc-hero-cta-wrap {
          opacity: 0;
          clip-path: inset(0 100% 0 0);
          transform: translate3d(-12px, 0, 0);
          transition:
            opacity 0.72s cubic-bezier(0.16, 1, 0.3, 1) 310ms,
            clip-path 0.88s cubic-bezier(0.16, 1, 0.3, 1) 310ms,
            transform 0.88s cubic-bezier(0.16, 1, 0.3, 1) 310ms;
          will-change: transform, opacity, clip-path;
        }
        [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"] .doc-hero-cta-wrap {
          opacity: 1;
          clip-path: inset(0 0 0 0);
          transform: translate3d(0, 0, 0);
        }
        [data-doc-scroll-ready="true"] .doc-matrix-col[data-in-view="true"] .doc-matrix-heading::before {
          width: 10px;
          opacity: 0.9;
        }
        [data-doc-scroll-ready="true"] .doc-section {
          border-top-color: transparent;
        }
        [data-doc-scroll-ready="true"] .doc-section::before {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: 1px;
          background: linear-gradient(90deg, rgba(251, 52, 1, 0.55) 0%, rgba(255, 109, 66, 0.22) 12%, #222222 28%, #1a1a1a 100%);
          transform-origin: left center;
          transform: scaleX(0);
          opacity: 0.35;
          transition:
            transform 0.98s cubic-bezier(0.16, 1, 0.3, 1),
            opacity 0.65s ease;
        }
        [data-doc-scroll-ready="true"] .doc-section[data-in-view="true"]::before {
          transform: scaleX(1);
          opacity: 1;
        }
        [data-doc-scroll-ready="true"] .doc-matrix-col,
        [data-doc-scroll-ready="true"] .doc-section-rail {
          opacity: 0;
          filter: blur(7px);
          transform: translate3d(0, 26px, 0);
          transition:
            opacity 0.82s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            filter 0.86s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            transform 0.92s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms);
          will-change: opacity, transform, filter;
        }
        [data-doc-scroll-ready="true"] .doc-matrix-col[data-in-view="true"],
        [data-doc-scroll-ready="true"] .doc-section-rail[data-in-view="true"] {
          opacity: 1;
          filter: none;
          transform: translate3d(0, 0, 0);
        }
        [data-doc-scroll-ready="true"] .doc-panel {
          opacity: 0;
          clip-path: inset(0 0 16% 0);
          transform: translate3d(0, 26px, 0) scale(0.985);
          transition:
            opacity 0.78s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            clip-path 0.88s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            transform 0.88s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            border-color 0.28s ease,
            background 0.28s ease;
          will-change: opacity, transform, clip-path;
        }
        [data-doc-scroll-ready="true"] .doc-panel[data-in-view="true"] {
          opacity: 1;
          clip-path: inset(0 0 0 0);
          transform: translate3d(0, 0, 0) scale(1);
        }
        [data-doc-scroll-ready="true"] .doc-step {
          opacity: 0;
          transform: translate3d(0, 24px, 0);
          transition:
            opacity 0.76s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            transform 0.86s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms);
          will-change: opacity, transform;
        }
        [data-doc-scroll-ready="true"] .doc-step .doc-step-num {
          transform: translate3d(-10px, 0, 0);
          opacity: 0;
          transition:
            opacity 0.64s cubic-bezier(0.16, 1, 0.3, 1) calc(var(--reveal-delay, 0ms) + 90ms),
            transform 0.78s cubic-bezier(0.16, 1, 0.3, 1) calc(var(--reveal-delay, 0ms) + 90ms);
        }
        [data-doc-scroll-ready="true"] .doc-step[data-in-view="true"] {
          opacity: 1;
          transform: translate3d(0, 0, 0);
        }
        [data-doc-scroll-ready="true"] .doc-step[data-in-view="true"] .doc-step-num {
          transform: translate3d(0, 0, 0);
          opacity: 1;
        }
        [data-doc-scroll-ready="true"] .doc-prompt-row,
        [data-doc-scroll-ready="true"] .doc-callout {
          opacity: 0;
          transform: translate3d(-12px, 16px, 0);
          transition:
            opacity 0.74s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            transform 0.84s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            border-color 0.25s ease,
            padding-left 0.28s cubic-bezier(0.22, 1, 0.36, 1);
          will-change: opacity, transform;
        }
        [data-doc-scroll-ready="true"] .doc-prompt-row[data-in-view="true"],
        [data-doc-scroll-ready="true"] .doc-callout[data-in-view="true"] {
          opacity: 1;
          transform: translate3d(0, 0, 0);
        }
        [data-doc-scroll-ready="true"] .doc-hairline-footer,
        [data-doc-scroll-ready="true"] .doc-section-body > p,
        [data-doc-scroll-ready="true"] .doc-faq-item,
        [data-doc-scroll-ready="true"] .doc-bottom-footer {
          opacity: 0;
          transform: translate3d(0, 20px, 0);
          transition:
            opacity 0.76s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms),
            transform 0.84s cubic-bezier(0.16, 1, 0.3, 1) var(--reveal-delay, 0ms);
          will-change: opacity, transform;
        }
        [data-doc-scroll-ready="true"] .doc-hairline-footer[data-in-view="true"],
        [data-doc-scroll-ready="true"] .doc-section-body > p[data-in-view="true"],
        [data-doc-scroll-ready="true"] .doc-faq-item[data-in-view="true"],
        [data-doc-scroll-ready="true"] .doc-bottom-footer[data-in-view="true"] {
          opacity: 1;
          transform: translate3d(0, 0, 0);
        }
        @media (prefers-reduced-motion: reduce) {
          .doc-scroll-progress,
          .doc-scroll-cue-tick {
            display: none;
          }
          [data-doc-scroll-ready="true"] .doc-hero-split .doc-hero-line-inner,
          [data-doc-scroll-ready="true"] .doc-hero-split .doc-hero-cta-wrap,
          [data-doc-scroll-ready="true"] .doc-matrix-col,
          [data-doc-scroll-ready="true"] .doc-hairline-footer,
          [data-doc-scroll-ready="true"] .doc-section-rail,
          [data-doc-scroll-ready="true"] .doc-section-body > p,
          [data-doc-scroll-ready="true"] .doc-panel,
          [data-doc-scroll-ready="true"] .doc-step,
          [data-doc-scroll-ready="true"] .doc-step .doc-step-num,
          [data-doc-scroll-ready="true"] .doc-prompt-row,
          [data-doc-scroll-ready="true"] .doc-callout,
          [data-doc-scroll-ready="true"] .doc-faq-item,
          [data-doc-scroll-ready="true"] .doc-bottom-footer {
            opacity: 1 !important;
            filter: none !important;
            clip-path: none !important;
            transform: none !important;
            transition: none !important;
          }
          [data-doc-scroll-ready="true"] .doc-section {
            border-top-color: #1a1a1a;
          }
          [data-doc-scroll-ready="true"] .doc-hero-split::before,
          [data-doc-scroll-ready="true"] .doc-section::before {
            display: none;
          }
        }
        @media (min-width: 769px) and (max-width: 1180px) {
          .doc-home-root .doc-container,
          .doc-home-root .doc-topbar {
            padding-right: 64px;
          }
        }
        @media (max-width: 860px) {
          .doc-matrix {
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 28px 20px;
          }
          .doc-section {
            grid-template-columns: 1fr;
            gap: 18px;
          }
          .doc-section-rail {
            position: static;
          }
          .doc-comparison {
            grid-template-columns: 1fr;
          }
          .doc-prompt-row {
            grid-template-columns: 1fr;
            gap: 6px;
          }
        }
        @media (max-width: 640px) {
          .doc-container,
          .doc-topbar,
          .doc-sticky-inner {
            padding-left: 18px;
            padding-right: 18px;
          }
          .doc-topbar {
            padding-top: calc(14px + env(safe-area-inset-top, 0px));
            padding-bottom: 14px;
          }
          .doc-sticky-nav {
            margin-bottom: 40px;
          }
          .doc-sticky-launch {
            display: none;
          }
          .doc-hero-split {
            flex-direction: column;
            align-items: flex-start;
            gap: 22px;
            margin-top: 0;
            padding-top: 72px;
            padding-bottom: 28px;
          }
          .doc-opening-stage,
          .doc-opening-spacer {
            height: 100vh;
            height: 100svh;
          }
          .doc-matrix {
            display: none;
          }
          .doc-hairline-footer {
            flex-direction: column;
            align-items: flex-start;
            gap: 8px;
            padding: 12px 0;
          }
          .doc-manual {
            gap: 48px;
            padding-bottom: 40px;
          }
          .doc-bottom-footer {
            flex-direction: column;
            align-items: flex-start;
            gap: 10px;
            padding: 16px 0 calc(28px + env(safe-area-inset-bottom, 0px));
          }
          .doc-section {
            padding-top: 24px;
          }
          .doc-step {
            grid-template-columns: 28px minmax(0, 1fr);
            gap: 12px;
          }
        }
        @media (max-width: 480px) {
          .doc-primary-cta {
            width: 100%;
            min-height: 44px;
          }
        }
        @media (max-width: 350px) {
          .doc-matrix {
            grid-template-columns: 1fr;
          }
        }
        /* System-wide Light theme for Landing & Docs */
        html[data-theme="light"] .doc-root {
          background: #ffffff;
          color: #111827;
        }
        html[data-theme="light"] .doc-grain {
          opacity: 0;
        }
        html[data-theme="light"] .doc-scroll-progress {
          background: rgba(17, 24, 39, 0.06);
        }
        html[data-theme="light"] .doc-topbar-wrap[data-scrolled="true"] {
          background: rgba(255, 255, 255, 0.9);
          border-bottom-color: #e5e7eb;
        }
        html[data-theme="light"] .doc-curtain-sheet {
          background: linear-gradient(
            180deg,
            rgba(255, 255, 255, 0) 0%,
            rgba(255, 255, 255, 0.78) 150px,
            rgba(255, 255, 255, 0.96) 360px,
            #ffffff 100%
          );
        }
        html[data-theme="light"] .doc-hero-headline {
          color: #6b7280;
          text-shadow: none;
        }
        html[data-theme="light"] .doc-hero-headline strong,
        html[data-theme="light"] [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"] .doc-hero-headline strong {
          color: #111827;
        }
        html[data-theme="light"] [data-doc-scroll-ready="true"] .doc-hero-split .doc-hero-headline strong {
          color: #6b7280;
        }
        html[data-theme="light"] [data-doc-scroll-ready="true"] .doc-hero-split::before {
          background: linear-gradient(90deg, rgba(212, 43, 0, 0.55) 0%, rgba(212, 43, 0, 0.16) 16%, #e5e7eb 42%, rgba(229, 231, 235, 0) 100%);
        }
        html[data-theme="light"] [data-doc-scroll-ready="true"] .doc-section::before {
          background: linear-gradient(90deg, rgba(212, 43, 0, 0.5) 0%, rgba(212, 43, 0, 0.16) 12%, #e5e7eb 28%, #eceef2 100%);
        }
        html[data-theme="light"] .doc-brand,
        html[data-theme="light"] .doc-section-title,
        html[data-theme="light"] .doc-panel-heading,
        html[data-theme="light"] .doc-step-title,
        html[data-theme="light"] .doc-prompt-cmd,
        html[data-theme="light"] .doc-faq-item summary,
        html[data-theme="light"] .doc-section-body strong {
          color: #111827;
          text-shadow: none;
        }
        html[data-theme="light"] .doc-section-body,
        html[data-theme="light"] .doc-panel-copy,
        html[data-theme="light"] .doc-step-desc,
        html[data-theme="light"] .doc-prompt-outcome,
        html[data-theme="light"] .doc-faq-item p,
        html[data-theme="light"] .doc-matrix-link,
        html[data-theme="light"] .doc-back-link,
        html[data-theme="light"] .doc-sticky-links a {
          color: #4b5563;
          text-shadow: none;
        }
        html[data-theme="light"] .doc-matrix-link:hover,
        html[data-theme="light"] .doc-back-link:hover,
        html[data-theme="light"] .doc-sticky-links a:hover,
        html[data-theme="light"] .doc-prompt-row:hover .doc-prompt-cmd,
        html[data-theme="light"] .doc-hairline-footer a:hover,
        html[data-theme="light"] .doc-bottom-footer a:hover {
          color: #d42b00;
        }
        html[data-theme="light"] .doc-brand-tag,
        html[data-theme="light"] .doc-matrix-heading,
        html[data-theme="light"] .doc-section-kicker,
        html[data-theme="light"] .doc-panel-label,
        html[data-theme="light"] .doc-faq-plus,
        html[data-theme="light"] .doc-hairline-footer,
        html[data-theme="light"] .doc-bottom-footer {
          color: #6b7280;
        }
        html[data-theme="light"] .doc-hairline-footer a,
        html[data-theme="light"] .doc-bottom-footer a {
          color: #4b5563;
        }
        html[data-theme="light"] .doc-panel {
          background: #ffffff;
          border-color: #e5e7eb;
          color: #111827;
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
          box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
        }
        html[data-theme="light"] .doc-panel:hover {
          background: #f9fafb;
          border-color: #d1d5db;
        }
        html[data-theme="light"] .doc-callout {
          background: #f9fafb;
          border-radius: 6px;
          padding: 12px 18px;
          color: #374151;
          border-left-color: #d42b00;
        }
        html[data-theme="light"] .doc-callout-warn {
          border-left-color: #ea580c;
        }
        html[data-theme="light"] .doc-callout-safe {
          border-left-color: #059669;
        }
        html[data-theme="light"] .doc-sticky-nav {
          background: rgba(255, 255, 255, 0.92);
          border-color: #e5e7eb;
        }
        html[data-theme="light"] .doc-section,
        html[data-theme="light"] .doc-steps,
        html[data-theme="light"] .doc-step,
        html[data-theme="light"] .doc-prompts-list,
        html[data-theme="light"] .doc-prompt-row,
        html[data-theme="light"] .doc-faq-list,
        html[data-theme="light"] .doc-faq-item,
        html[data-theme="light"] .doc-hairline-footer,
        html[data-theme="light"] .doc-bottom-footer {
          border-color: #e5e7eb;
        }
        html[data-theme="light"] .doc-prompt-row,
        html[data-theme="light"] .doc-faq-item {
          background: transparent;
        }
        html[data-theme="light"] .doc-code {
          background: #f3f4f6;
          border-color: #e5e7eb;
          color: #111827;
        }
        html[data-theme="light"] .iw-bridge-dissolve {
          background: linear-gradient(180deg, rgba(255,255,255,0.45) 0%, rgba(255,255,255,0) 16%, rgba(255,255,255,0) 80%, rgba(255,255,255,0.92) 96%, #ffffff 100%) !important;
        }
        html[data-theme="light"] .doc-scroll-cue {
          color: #6b7280;
          background: transparent;
          border: none;
        }
        html[data-theme="light"] .doc-scroll-cue:hover {
          color: #111827;
        }
        html[data-theme="light"] .doc-scroll-cue-track {
          background: rgba(17, 24, 39, 0.16);
        }
      `}</style>

      <div className="doc-grain" aria-hidden="true" />

      <DocMotionStage matrixColumns={MATRIX_COLUMNS} isHome={isHome}>
        {/* Complete Feature & Security Guide */}
        <main className="doc-container">
        <div className="doc-manual">
          {/* Section 1: Voice Sphere, Chat & Identity */}
          <section id="voice-chat" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">01 · Intelligence</span>
              <h2 className="doc-section-title">Voice Sphere, Chat &amp; Identity</h2>
            </div>
            <div className="doc-section-body">
              <p>
                iWallet replaces raw addresses and multi-screen DEX forms with an intelligent AI
                agent backed directly by on-chain MCP tools. Once signed in, switch freely between{' '}
                <strong>Voice Mode</strong> (<span className="doc-code">/voice</span>) and{' '}
                <strong>Conversational Chat</strong> (<span className="doc-code">/chat</span>)—both
                connect to the exact same on-chain Sui vault and transaction receipts.
              </p>

              <div id="identity" className="doc-comparison">
                <div className="doc-panel">
                  <div className="doc-panel-label">Modes</div>
                  <h3 className="doc-panel-heading">Voice Sphere &amp; Live Chat</h3>
                  <p className="doc-panel-copy">
                    In <strong>Voice</strong>, tap the center orb to speak hands-free commands and
                    hear natural spoken summaries. In <strong>Chat</strong>, type requests, review
                    structured execution receipts with Suiscan links, or copy vault IDs cleanly.
                  </p>
                </div>
                <div className="doc-panel">
                  <div className="doc-panel-label">SuiNS &amp; Persona</div>
                  <h3 className="doc-panel-heading">@username.iwallet.sui</h3>
                  <p className="doc-panel-copy">
                    Your identity registers an on-chain <span className="doc-code">.iwallet.sui</span>{' '}
                    SuiNS Subdomain NFT plus an optional custom voice call-name and pronunciation so
                    peers and agents address you without hex strings.
                  </p>
                </div>
              </div>

              <div className="doc-callout">
                <strong>Safe Name Resolution:</strong> Sending to an exact{' '}
                <span className="doc-code">@username</span>,{' '}
                <span className="doc-code">name.iwallet.sui</span>, or{' '}
                <span className="doc-code">0x...</span> address executes immediately. If a typo
                matches closely by similarity only, the agent pauses cleanly to confirm which handle
                you meant before moving funds.
              </div>
            </div>
          </section>

          {/* Section 2: Funding, Staging & Autonomous Multi-Asset Payments */}
          <section id="payments" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">02 · Payments</span>
              <h2 className="doc-section-title">Fund, stage, and send across Sui</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Your vault acts as a programmable <span className="doc-code">IIdentityV2</span>{' '}
                account capable of holding <span className="doc-code">SUI</span>,{' '}
                <span className="doc-code">USDC</span>, <span className="doc-code">DEEP</span>, and
                any newly launched Move tokens—with Gas Station sponsorship covering execution fees.
              </p>
              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Receive from Slush Wallet or external wallets</h3>
                    <p className="doc-step-desc">
                      Open <strong>Profile → Fund Agent iWallet</strong>, copy your{' '}
                      <span className="doc-code">.iwallet.sui</span> address, and send SUI or USDC
                      from Slush Wallet just like any Sui transfer.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Stage incoming coins into vault custody</h3>
                    <p className="doc-step-desc">
                      Incoming coins arrive as <span className="doc-code">Pending Incoming</span>.
                      Click <strong>Stage Incoming Coins</strong> in Profile or ask the assistant{' '}
                      <em>&ldquo;Stage my incoming coins&rdquo;</em> to absorb both{' '}
                      <span className="doc-code">Receiving&lt;Coin&lt;T&gt;&gt;</span> and{' '}
                      <span className="doc-code">send_funds</span> balances into spendable vault
                      reserves.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Autonomous multi-asset transfers &amp; receipts</h3>
                    <p className="doc-step-desc">
                      Say or type any transfer (for example{' '}
                      <em>&ldquo;Send 2 USDC to @david&rdquo;</em>). iWallet verifies your
                      recipient, generates a BN254 Groth16 ZK withdrawal proof, settles on Sui
                      Testnet, and posts a clickable Suiscan receipt card.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 3: Bonding Curves, Token Launchpad & Collectibles */}
          <section id="trading-launchpad" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">03 · DeFi &amp; Launch</span>
              <h2 className="doc-section-title">Swap curves, launch tokens &amp; mint NFTs</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Beyond peer-to-peer transfers, your iWallet intelligence directly operates Sui Move
                token deployment, constant-product bonding-curve markets, live price/liquidity
                discovery, and collectible minting from the same chat or voice prompt bar.
              </p>

              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Anti-rug dynamic Token Launchpad</h3>
                    <p className="doc-step-desc">
                      Ask the agent to launch a ticker (for example{' '}
                      <em>&ldquo;Launch PEPE coin seeded with 0.1 SUI&rdquo;</em>). It compiles a
                      Move coin module, withdraws seed liquidity from your vault, burns both{' '}
                      <span className="doc-code">UpgradeCap</span> and{' '}
                      <span className="doc-code">TreasuryCap</span>, and opens a live{' '}
                      <span className="doc-code">BondingCurveTunnel</span>.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Buy &amp; sell directly on Bonding Curves</h3>
                    <p className="doc-step-desc">
                      Prompt <em>&ldquo;Buy 0.05 SUI of GOLDMAN&rdquo;</em> or{' '}
                      <em>&ldquo;Sell 500 GOLDMAN&rdquo;</em>. Swaps execute against the{' '}
                      <span className="doc-code">x * y = k</span> tunnel curve, crediting bought
                      tokens straight into your vault&apos;s{' '}
                      <span className="doc-code">staged_balances</span>.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Live Market Feed &amp; 500 SUI Cetus graduation</h3>
                    <p className="doc-step-desc">
                      Query <em>&ldquo;Show token market feed&rdquo;</em> to inspect real-time SUI
                      and token reserves, spot price, recent trades, and progress toward the{' '}
                      <span className="doc-code">500 SUI</span> Cetus graduation threshold.
                    </p>
                  </div>
                </div>
                <div id="collectibles" className="doc-step">
                  <span className="doc-step-num">04</span>
                  <div>
                    <h3 className="doc-step-title">Mint NFTs &amp; remember Sui objects</h3>
                    <p className="doc-step-desc">
                      Ask <em>&ldquo;Mint an NFT for @david&rdquo;</em> to deploy an on-chain badge,
                      or save frequently referenced tunnel/pool IDs so your assistant remembers them
                      across conversations.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 4: Actionable Prompt Reference */}
          <section id="prompts" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">04 · Command Guide</span>
              <h2 className="doc-section-title">Prompts you can try today</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Speak or type naturally—here are exact examples wired directly to verified MCP
                tools:
              </p>
              <div className="doc-prompts-list">
                {SAMPLE_PROMPTS.map((item) => (
                  <div key={item.prompt} className="doc-prompt-row">
                    <div className="doc-prompt-cmd">{item.prompt}</div>
                    <div className="doc-prompt-outcome">{item.action}</div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Section 5: Quickstart */}
          <section id="quickstart" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">05 · First Run</span>
              <h2 className="doc-section-title">Five steps from zero to live</h2>
            </div>
            <div className="doc-section-body">
              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Sign in with Google</h3>
                    <p className="doc-step-desc">
                      Open Studio and click <strong>Start transacting</strong> to authenticate.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Claim @username.iwallet.sui &amp; Passkey</h3>
                    <p className="doc-step-desc">
                      Pick your SuiNS handle and confirm Face ID, Touch ID, or device Passkey once
                      to create your on-chain <span className="doc-code">IIdentityV2</span> vault
                      with Mysten Seal autonomy enabled.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Fund &amp; Stage from Slush</h3>
                    <p className="doc-step-desc">
                      Send SUI or USDC to <span className="doc-code">username.iwallet.sui</span>{' '}
                      and click <strong>Stage Incoming Coins</strong> in Profile.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">04</span>
                  <div>
                    <h3 className="doc-step-title">Calibrate your coin limits once</h3>
                    <p className="doc-step-desc">
                      Set your preferred caps for <span className="doc-code">SUI</span>,{' '}
                      <span className="doc-code">USDC</span>, or custom tokens using the Passkey
                      volume fader in Profile.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">05</span>
                  <div>
                    <h3 className="doc-step-title">Run Voice or Chat freely</h3>
                    <p className="doc-step-desc">
                      Send assets, trade bonding curves, and query live holdings effortlessly within
                      your Passkey-approved limits.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 6: Guardrails & Mysten Seal Execution (Security Sub-Section) */}
          <section id="guardrails" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">06 · Security Layer</span>
              <h2 className="doc-section-title">Guardrails &amp; Mysten Seal</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Autonomy does not mean unconstrained risk. iWallet separates{' '}
                <strong>human guardrail configuration</strong> from{' '}
                <strong>day-to-day agent execution</strong>:
              </p>

              <div className="doc-comparison">
                <div className="doc-panel">
                  <div className="doc-panel-label">Passkey Control</div>
                  <h3 className="doc-panel-heading">Per-Coin Spending Limits (v3)</h3>
                  <p className="doc-panel-copy">
                    In <strong>Profile → Spending Budget Calibration (Passkey)</strong>, pick{' '}
                    <span className="doc-code">SUI</span>, <span className="doc-code">USDC</span>,{' '}
                    <span className="doc-code">DEEP</span>, or any custom token (or click a coin in{' '}
                    <strong>All Vault Balances</strong>), drag the vertical fader, and sign once.
                    Limits enforce independently per asset under Move contract v3.
                  </p>
                </div>
                <div id="autonomous-mcp" className="doc-panel">
                  <div className="doc-panel-label">Mysten Seal (`agent-seal`)</div>
                  <h3 className="doc-panel-heading">Zero-Interference Execution</h3>
                  <p className="doc-panel-copy">
                    Once your vault delegates execution access via Mysten Seal (automatic on new
                    vaults, or 1-click inside Profile on legacy browser vaults), MCP tools execute
                    Groth16 proofs autonomously under the hood—strictly capped by your on-chain
                    Passkey guardrails.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Section 7: .iwallet-key.json Backup & Passkey Origin Guide */}
          <section id="iwallet-key-json" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">07 · Key Custody</span>
              <h2 className="doc-section-title">.iwallet-key.json &amp; Passkey Domains</h2>
            </div>
            <div className="doc-section-body">
              <p>
                <span className="doc-code">.iwallet-key.json</span> is a direct client-only ZK
                secret export (<span className="doc-code">iwallet-zk-secret-v1</span>) — or compact{' '}
                <span className="doc-code">iwallet-secret-v1:...</span> string — with{' '}
                <strong>no export passphrase or mnemonic required</strong>. Inside each browser,
                your secret is wrapped at rest by an origin-bound WebCrypto{' '}
                <strong>AES-256-GCM</strong> key inside IndexedDB.
              </p>

              <div className="doc-callout doc-callout-safe">
                <strong>Machine-Local Custody (Origin-Independent on Desktop):</strong>
                <br />
                Neither Railway nor Vercel ever stores your{' '}
                <span className="doc-code">zk_secret</span>, <span className="doc-code">salt</span>,
                or exported <span className="doc-code">.iwallet-key.json</span> file. On desktop,
                the loopback Machine Signer (<span className="doc-code">127.0.0.1:4789</span>)
                stores keys in <span className="doc-code">~/.iwallet/zk-keys/</span> (
                <span className="doc-code">chmod 0600</span>) and generates Groth16 proofs directly
                on your machine — shared across <span className="doc-code">localhost:3000</span>,{' '}
                <span className="doc-code">iwalletfi.vercel.app</span>, and all browsers. On mobile,
                your key stays wrapped inside WebCrypto IndexedDB.
              </div>

              <div id="export-import">
                <p style={{ marginBottom: 14 }}>
                  <strong>
                    How to move your ZK key to another device (or reset it with your Passkey)
                  </strong>
                </p>
                <div className="doc-steps">
                  <div className="doc-step">
                    <span className="doc-step-num">01</span>
                    <div>
                      <h3 className="doc-step-title">Export ZK Secret on original device</h3>
                      <p className="doc-step-desc">
                        Open <strong>Settings → Security → Export ZK Secret</strong> where your key
                        lives and tap <strong>Download .iwallet-key.json</strong>,{' '}
                        <strong>Copy ZK Secret</strong>, or <strong>Share ZK Key</strong> (1 click,
                        no password).
                      </p>
                    </div>
                  </div>
                  <div className="doc-step">
                    <span className="doc-step-num">02</span>
                    <div>
                      <h3 className="doc-step-title">1-Click Import on destination device</h3>
                      <p className="doc-step-desc">
                        Sign into the same Google account on your phone or new browser, open{' '}
                        <strong>Settings → Security</strong>, and select{' '}
                        <span className="doc-code">.iwallet-key.json</span> or paste your{' '}
                        <span className="doc-code">iwallet-secret-v1:...</span> string. Your browser
                        verifies the Poseidon commitment locally and saves it to WebCrypto IndexedDB
                        automatically.
                      </p>
                    </div>
                  </div>
                  <div className="doc-step">
                    <span className="doc-step-num">03</span>
                    <div>
                      <h3 className="doc-step-title">Lost old device? Reset ZK Key with Passkey</h3>
                      <p className="doc-step-desc">
                        Click <strong>Reset ZK Key with Passkey</strong> in{' '}
                        <strong>Settings → Security</strong>. Your browser generates a fresh
                        Poseidon key locally and signs{' '}
                        <span className="doc-code">prototype::rotate_identity_hash_v6</span> with
                        your Passkey — keeping your exact vault ID, balances, spending caps, and{' '}
                        <span className="doc-code">.iwallet.sui</span> handle intact while
                        permanently revoking the old key.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div id="recovery-rules" className="doc-callout doc-callout-warn">
                <strong>Keep your exported ZK secret private:</strong>
                <br />
                Anyone with your <span className="doc-code">.iwallet-key.json</span> or{' '}
                <span className="doc-code">iwallet-secret-v1:...</span> string can generate Groth16
                proofs up to your active spending cap. Your Passkey remains the sole on-chain vault
                owner and can rotate/revoke the ZK key in place anytime via{' '}
                <strong>Reset ZK Key with Passkey</strong>.
              </div>

              <div id="passkeys" className="doc-panel">
                <div className="doc-panel-label">WebAuthn Origin Lock (rpId)</div>
                <h3 className="doc-panel-heading">Why online Passkeys cannot sign on localhost</h3>
                <p className="doc-panel-copy">
                  Browsers bind WebAuthn Passkeys to the creation hostname (such as your production
                  URL vs <span className="doc-code">localhost</span>). Calibrate Passkey budgets on
                  the same origin where that Passkey was created—or create a separate test identity
                  when developing on <span className="doc-code">http://localhost:3000</span>.
                </p>
              </div>
            </div>
          </section>

          {/* Section 8: FAQ */}
          <section id="faq" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">08 · Questions</span>
              <h2 className="doc-section-title">Frequently asked</h2>
            </div>
            <div className="doc-section-body">
              <div className="doc-faq-list">
                <details className="doc-faq-item" open>
                  <summary>
                    <span>What network does iWallet currently run on?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    iWallet runs on Sui Testnet with Gas Station sponsorship enabled, SuiNS{' '}
                    <span className="doc-code">.iwallet.sui</span> handles, Move v3 per-coin
                    policies, bonding-curve token pools, and BN254 Groth16 ZK withdrawal verification.
                  </p>
                </details>
                <details className="doc-faq-item">
                  <summary>
                    <span>Do I have to click approve on every send or swap?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    No. When <strong>Autonomous MCP (Seal ✓)</strong> is active and your request
                    targets a clear recipient within your active per-coin spending limit, sends and
                    bonding-curve swaps execute autonomously without popups.
                  </p>
                </details>
                <details className="doc-faq-item">
                  <summary>
                    <span>Can the AI agent spend more than my Passkey limit?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    No. On-chain Move smart contracts verify every withdrawal against your
                    Passkey-signed per-coin cap and active epoch window regardless of how a tool is
                    called.
                  </p>
                </details>
                <details className="doc-faq-item">
                  <summary>
                    <span>Why didn&apos;t funds sent from Slush Wallet show as spendable yet?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    Direct transfers to your vault ID or <span className="doc-code">.iwallet.sui</span>{' '}
                    handle first appear as <strong>Pending Incoming</strong>. Click{' '}
                    <strong>Stage Incoming Coins</strong> in Profile (or say{' '}
                    <em>&ldquo;stage my incoming coins&rdquo;</em>) to absorb them into staged vault
                    balances.
                  </p>
                </details>
              </div>
            </div>
          </section>
        </div>

        <footer className="doc-bottom-footer">
          <span>iWallet · Autonomous Sui Finance</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
            <a
              href="https://x.com/iwalletfi"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Follow iWallet on X (@iwalletfi)"
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
              <span>@iwalletfi ↗</span>
            </a>
            <a href="/login">Open Studio ↗</a>
          </div>
        </footer>
      </main>
      </DocMotionStage>
    </div>
  );
}
