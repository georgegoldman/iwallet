'use client';

import React from 'react';
import SiteFooter from '../components/SiteFooter';
import DocMotionStage from './DocMotionStage';

interface MatrixColumn {
  heading: string;
  links: Array<{ label: string; href: string }>;
}

const MATRIX_COLUMNS: MatrixColumn[] = [
  {
    heading: 'ARCHITECTURE & EXPERIENCE',
    links: [
      { label: 'System Architecture', href: '#architecture' },
      { label: 'AI Memory & MemWal Sync', href: '#memwal-memory' },
      { label: 'Live Mainnet Contracts', href: '#mainnet-contracts' },
      { label: 'Hands-Free Voice & Chat', href: '#voice-chat' },
      { label: 'Simple @username Handles', href: '#identity' },
    ],
  },
  {
    heading: 'MONEY & TRADING',
    links: [
      { label: 'Send & Split Group Payouts', href: '#payments' },
      { label: 'Best-Price Token Swaps', href: '#trading-defi' },
      { label: 'Smart Market Checkups', href: '#trading-defi' },
      { label: 'Auto-Earn & 24/7 Monitor', href: '#autopilot' },
    ],
  },
  {
    heading: 'CREATE & COLLECT',
    links: [
      { label: 'Avatar & Art Studio', href: '#nft-launchpad' },
      { label: 'Launch Passes & Drops', href: '#nft-launchpad' },
      { label: 'Browse & Trade Collectibles', href: '#nft-launchpad' },
      { label: 'Launch Community Tokens', href: '#nft-launchpad' },
    ],
  },
  {
    heading: 'SAFETY & HELP',
    links: [
      { label: 'Things You Can Say', href: '#prompts' },
      { label: '5-Step Getting Started', href: '#quickstart' },
      { label: 'Spending Limits & Face ID', href: '#guardrails' },
      { label: 'Easy Backup & Recovery', href: '#iwallet-key-json' },
      { label: 'Frequently Asked', href: '#faq' },
    ],
  },
];

const SAMPLE_PROMPTS = [
  {
    prompt: '"I have $200, help me earn daily"',
    action:
      'Gives you an honest breakdown of realistic returns and opens Auto-Earn: parks idle funds in yield pools while watching for small, safe trading gains 24/7.',
  },
  {
    prompt: '"Swap 5 SUI to USDC and send 3 USDC to @david"',
    action:
      'Finds the best exchange rate automatically, converts your tokens, and sends the exact amount to @david in one smooth step.',
  },
  {
    prompt: '"Split 3 SUI equally between @david, @johnson, and @progress and pay"',
    action:
      'Checks every recipient and pays the whole group at once — great for splitting bills, prizes, or team payouts.',
  },
  {
    prompt: '"Should I buy SUI today?"',
    action:
      'Checks live news, market trends, and price charts, then shows a clear Go / Wait / Skip card with suggested amounts and safety stop-loss levels.',
  },
  {
    prompt: '"Show me NFTs I can buy right now"',
    action:
      'Opens a live gallery of collectibles, passes, and marketplace listings you can inspect and buy directly inside chat.',
  },
  {
    prompt: '"Create an event ticket drop with custom art"',
    action:
      'Opens the built-in Art Studio with 69 animated & illustrated styles (or upload your own pictures) to launch tickets, passes, or mystery drops in minutes.',
  },
  {
    prompt: '"Launch GOLDMAN token with 0.1 SUI"',
    action:
      'Creates a fair community token with built-in trading liquidity and live price tracking — zero coding required.',
  },
  {
    prompt: '"Trust @david for larger transfers"',
    action:
      'Adds @david to your trusted contacts list so you can send them any amount instantly without extra Face ID popups.',
  },
  {
    prompt: '"Check my balance and recent activity"',
    action:
      'Shows every token and collectible you hold in real time, plus clean, searchable receipts for every past transaction.',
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
          background: var(--hig-bg);
          color: var(--hig-label);
          font-family: var(--iw-font-sans);
          -webkit-font-smoothing: antialiased;
          position: relative;
          overflow-x: clip;
        }
        .doc-grain {
          display: none;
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
          color: var(--hig-tint, #18181b);
          text-shadow: 0 0 12px var(--hig-tint-border);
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
          background: transparent;
          border-bottom: 1px solid transparent;
          transition: background 0.32s ease, border-color 0.32s ease, backdrop-filter 0.32s ease;
          pointer-events: none;
        }
        .doc-topbar-wrap[data-scrolled="true"] {
          background: var(--hig-glass-material);
          backdrop-filter: blur(20px) saturate(180%);
          -webkit-backdrop-filter: blur(20px) saturate(180%);
          border-bottom-color: var(--hig-separator);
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
          color: var(--hig-label);
          font-size: 14px;
          font-weight: 600;
          letter-spacing: -0.015em;
        }
        .doc-brand-sep {
          color: var(--hig-separator-opaque);
        }
        .doc-brand-tag {
          color: var(--hig-label-secondary);
          font-weight: 400;
        }
        .doc-back-link {
          display: inline-flex;
          align-items: center;
          min-height: 36px;
          text-decoration: none;
          color: var(--hig-label-secondary);
          font-size: 13px;
          white-space: nowrap;
          transition: color 0.16s ease;
        }
        .doc-back-link:hover {
          color: var(--hig-tint);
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
          min-height: 34px;
          padding: 0 16px;
          border-radius: var(--hig-radius-pill, 9999px);
          background: var(--hig-tint);
          border: none;
          color: var(--hig-tint-fg, #ffffff);
          text-decoration: none;
          font-size: 13px;
          font-weight: 600;
          letter-spacing: -0.01em;
          white-space: nowrap;
          transition: filter 0.15s ease;
        }
        .doc-signup-cta:hover {
          filter: brightness(1.06);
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
          background: var(--hig-tint, #18181b);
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
          background: var(--hig-bg);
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
          background: var(--hig-tint, #18181b);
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
          font-weight: 600;
          line-height: 1.12;
          letter-spacing: -0.03em;
          color: var(--hig-label-secondary);
          max-width: 600px;
          perspective: 900px;
        }
        .doc-hero-headline strong {
          font-weight: 650;
          color: var(--hig-label);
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
          background: var(--hig-tint);
          border: none;
          color: var(--hig-tint-fg, #ffffff);
          text-decoration: none;
          font-size: 14px;
          font-weight: 600;
          letter-spacing: -0.01em;
          padding: 0 24px;
          min-height: 46px;
          border-radius: var(--hig-radius-pill, 9999px);
          white-space: nowrap;
          flex-shrink: 0;
          transition: filter 0.15s ease;
        }
        .doc-primary-cta:hover {
          filter: brightness(1.06);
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
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: var(--hig-label-tertiary);
        }
        .doc-matrix-heading::before {
          content: '';
          width: 0;
          height: 1px;
          background: var(--hig-tint);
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
          min-height: 32px;
          color: var(--hig-label);
          text-decoration: none;
          font-size: 13.5px;
          line-height: 1.4;
          overflow-wrap: anywhere;
          transition: color 0.16s ease;
        }
        .doc-matrix-link:hover {
          color: var(--hig-tint);
        }
        .doc-hairline-footer {
          border-top: 1px solid var(--hig-separator);
          padding: 14px 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          font-size: 11px;
          letter-spacing: 0.05em;
          text-transform: uppercase;
          color: var(--hig-label-tertiary);
        }
        .doc-hairline-footer a {
          color: var(--hig-label-secondary);
          text-decoration: none;
          white-space: nowrap;
          transition: color 0.15s ease;
        }
        .doc-hairline-footer a:hover {
          color: var(--hig-tint);
        }
        .doc-sticky-nav {
          position: sticky;
          top: 0;
          z-index: 20;
          background: var(--hig-glass-material);
          backdrop-filter: blur(20px) saturate(180%);
          -webkit-backdrop-filter: blur(20px) saturate(180%);
          border-top: 1px solid var(--hig-separator);
          border-bottom: 1px solid var(--hig-separator);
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
          color: var(--hig-label-secondary);
          text-decoration: none;
          font-size: 13px;
          font-weight: 500;
          flex-shrink: 0;
          transition: color 0.15s ease;
        }
        .doc-sticky-links a:hover {
          color: var(--hig-tint);
        }
        .doc-sticky-launch {
          display: inline-flex;
          align-items: center;
          min-height: 36px;
          color: var(--hig-tint);
          text-decoration: none;
          font-size: 13px;
          font-weight: 600;
          white-space: nowrap;
          flex-shrink: 0;
          transition: opacity 0.15s ease;
        }
        .doc-sticky-launch:hover {
          opacity: 0.82;
        }
        .doc-manual {
          padding-top: 0;
          padding-bottom: 56px;
          display: flex;
          flex-direction: column;
          gap: 72px;
        }
        .doc-bottom-footer {
          border-top: 1px solid var(--hig-separator);
          padding: 18px 0 calc(36px + env(safe-area-inset-bottom, 0px));
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          font-size: 11px;
          letter-spacing: 0.05em;
          text-transform: uppercase;
          color: var(--hig-label-tertiary);
        }
        .doc-bottom-footer a {
          color: var(--hig-label-secondary);
          text-decoration: none;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          white-space: nowrap;
          transition: color 0.15s ease;
        }
        .doc-bottom-footer a:hover {
          color: var(--hig-tint);
        }
        .doc-section {
          position: relative;
          scroll-margin-top: 84px;
          display: grid;
          grid-template-columns: 230px minmax(0, 1fr);
          gap: 40px;
          padding-top: 32px;
          border-top: 1px solid var(--hig-separator);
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
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: var(--hig-label-tertiary);
          transition: color 0.45s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .doc-section-kicker::before {
          content: '';
          width: 0;
          height: 1px;
          background: var(--hig-tint);
          transition: width 0.55s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.45s ease;
          opacity: 0;
        }
        .doc-section[data-active="true"] .doc-section-kicker {
          color: var(--hig-tint);
        }
        .doc-section[data-active="true"] .doc-section-kicker::before {
          width: 14px;
          opacity: 1;
        }
        .doc-section-title {
          margin: 0;
          font-size: 21px;
          font-weight: 600;
          letter-spacing: -0.025em;
          line-height: 1.25;
          color: var(--hig-label);
        }
        .doc-section-body {
          display: flex;
          flex-direction: column;
          gap: 20px;
          color: var(--hig-label-secondary);
          font-size: 15px;
          line-height: 1.65;
          min-width: 0;
        }
        .doc-section-body p {
          margin: 0;
        }
        .doc-section-body strong {
          color: var(--hig-label);
          font-weight: 600;
        }
        .doc-code {
          font-family: var(--iw-font-mono);
          font-size: 13px;
          color: var(--hig-label);
          background: var(--hig-surface-secondary);
          border: 1px solid var(--hig-separator);
          padding: 2px 7px;
          border-radius: 6px;
          overflow-wrap: anywhere;
        }
        .doc-steps {
          display: flex;
          flex-direction: column;
          border-top: 1px solid var(--hig-separator);
        }
        .doc-step {
          display: grid;
          grid-template-columns: 44px minmax(0, 1fr);
          gap: 16px;
          padding: 18px 0;
          border-bottom: 1px solid var(--hig-separator);
        }
        .doc-step-num {
          font-family: var(--iw-font-mono);
          font-size: 12.5px;
          font-weight: 600;
          color: var(--hig-tint);
          padding-top: 2px;
        }
        .doc-step-title {
          margin: 0 0 4px;
          font-size: 15px;
          font-weight: 600;
          color: var(--hig-label);
        }
        .doc-step-desc {
          margin: 0;
          font-size: 14px;
          color: var(--hig-label-secondary);
          line-height: 1.6;
        }
        .doc-prompts-list {
          display: flex;
          flex-direction: column;
          border-top: 1px solid var(--hig-separator);
        }
        .doc-prompt-row {
          display: grid;
          grid-template-columns: minmax(210px, 0.95fr) minmax(0, 1.35fr);
          gap: 20px;
          padding: 16px 0;
          border-bottom: 1px solid var(--hig-separator);
          align-items: baseline;
          transition: border-color 0.25s ease, padding-left 0.28s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .doc-prompt-row:hover {
          border-bottom-color: var(--hig-tint-border);
          padding-left: 6px;
        }
        .doc-prompt-cmd {
          font-family: var(--iw-font-mono);
          font-size: 13px;
          font-weight: 500;
          color: var(--hig-label);
          overflow-wrap: anywhere;
          transition: color 0.2s ease;
        }
        .doc-prompt-row:hover .doc-prompt-cmd {
          color: var(--hig-tint);
        }
        .doc-prompt-outcome {
          font-size: 14px;
          color: var(--hig-label-secondary);
          line-height: 1.58;
        }
        .doc-callout {
          border-left: 2.5px solid var(--hig-tint);
          padding: 6px 0 6px 18px;
          color: var(--hig-label-secondary);
          font-size: 14px;
          line-height: 1.62;
        }
        .doc-callout-warn {
          border-left-color: var(--hig-orange);
        }
        .doc-callout-safe {
          border-left-color: var(--hig-green);
        }
        .doc-comparison {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
        }
        .doc-panel {
          border: 1px solid var(--hig-separator);
          background: var(--hig-surface);
          box-shadow: var(--hig-shadow-sm);
          padding: 20px 22px;
          border-radius: var(--hig-radius-md, 14px);
          transition: border-color 0.22s ease;
        }
        .doc-panel:hover {
          border-color: var(--hig-separator-opaque);
        }
        .doc-panel-label {
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: var(--hig-label-tertiary);
          margin-bottom: 8px;
        }
        .doc-panel-heading {
          font-size: 15.5px;
          font-weight: 600;
          color: var(--hig-label);
          margin: 0 0 8px;
        }
        .doc-panel-copy {
          font-size: 13.5px;
          color: var(--hig-label-secondary);
          line-height: 1.58;
          margin: 0;
        }
        .doc-arch-diagram-card {
          border: 1px solid var(--hig-separator);
          background: var(--hig-surface);
          border-radius: var(--hig-radius-md, 14px);
          padding: 18px 16px 14px;
          box-shadow: var(--hig-shadow-sm);
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
        }
        .doc-arch-svg {
          display: block;
          width: 100%;
          min-width: 620px;
          height: auto;
          font-family: var(--iw-font-sans);
        }
        .doc-arch-svg .arch-boundary {
          fill: var(--hig-surface-secondary);
          stroke: var(--hig-separator-opaque, rgba(255, 255, 255, 0.2));
          stroke-width: 1.25;
          stroke-dasharray: 5 4;
        }
        .doc-arch-svg .arch-badge-bg {
          fill: var(--hig-bg);
          stroke: var(--hig-tint-border);
          stroke-width: 1;
        }
        .doc-arch-svg .arch-badge-txt {
          fill: var(--hig-tint);
          font-family: var(--iw-font-mono);
          font-size: 9.5px;
          font-weight: 650;
          letter-spacing: 0.06em;
        }
        .doc-arch-svg .arch-box {
          fill: var(--hig-surface-secondary);
          stroke: var(--hig-separator);
          stroke-width: 1.1;
        }
        .doc-arch-svg .arch-box-core {
          fill: var(--hig-surface-secondary);
          stroke: var(--hig-tint-border);
          stroke-width: 1.35;
        }
        .doc-arch-svg .arch-box-inner {
          fill: var(--hig-surface);
          stroke: var(--hig-separator);
          stroke-width: 1;
        }
        .doc-arch-svg .arch-box-memwal {
          fill: var(--hig-green-soft, rgba(16, 185, 129, 0.1));
          stroke: var(--hig-green-border, rgba(16, 185, 129, 0.42));
          stroke-width: 1.15;
        }
        .doc-arch-svg .arch-chip {
          fill: var(--hig-surface);
          stroke: var(--hig-separator);
          stroke-width: 0.9;
        }
        .doc-arch-svg .arch-chip-txt {
          fill: var(--hig-label-secondary);
          font-size: 10.5px;
          font-weight: 500;
        }
        .doc-arch-svg .arch-kicker {
          fill: var(--hig-tint);
          font-family: var(--iw-font-mono);
          font-size: 9.5px;
          font-weight: 650;
          letter-spacing: 0.06em;
        }
        .doc-arch-svg .arch-kicker-muted {
          fill: var(--hig-label-tertiary);
          font-family: var(--iw-font-mono);
          font-size: 9.2px;
          font-weight: 600;
          letter-spacing: 0.05em;
        }
        .doc-arch-svg .arch-title {
          fill: var(--hig-label);
          font-size: 13.5px;
          font-weight: 650;
          letter-spacing: -0.015em;
        }
        .doc-arch-svg .arch-title-sm {
          fill: var(--hig-label);
          font-size: 12px;
          font-weight: 650;
        }
        .doc-arch-svg .arch-sub {
          fill: var(--hig-label-secondary);
          font-size: 11px;
        }
        .doc-arch-svg .arch-sub-sm {
          fill: var(--hig-label-secondary);
          font-size: 10.2px;
        }
        .doc-arch-svg .arch-wire {
          fill: none;
          stroke: var(--hig-label-tertiary);
          stroke-width: 1.35;
        }
        .doc-arch-svg .arch-marker-fill {
          fill: var(--hig-label-tertiary);
        }
        .doc-arch-svg .arch-wire-dashed {
          fill: none;
          stroke: var(--hig-green, #10b981);
          stroke-width: 1.3;
          stroke-dasharray: 4 3;
        }
        .doc-arch-svg .arch-wire-label {
          fill: var(--hig-label-tertiary);
          font-family: var(--iw-font-mono);
          font-size: 9.5px;
        }
        .doc-arch-caption {
          margin: 10px 4px 0;
          font-size: 11.5px;
          color: var(--hig-label-tertiary);
          text-align: center;
        }
        .doc-arch-link {
          color: var(--hig-tint);
          text-decoration: none;
          border-bottom: 1px solid transparent;
          transition: border-color 0.15s ease;
        }
        .doc-arch-link:hover {
          border-bottom-color: var(--hig-tint);
        }
        .doc-faq-list {
          display: flex;
          flex-direction: column;
          border-top: 1px solid var(--hig-separator);
        }
        .doc-faq-item {
          border-bottom: 1px solid var(--hig-separator);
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
          color: var(--hig-label);
          font-size: 15px;
          font-weight: 550;
          padding: 8px 0;
        }
        .doc-faq-item summary::-webkit-details-marker {
          display: none;
        }
        .doc-faq-plus {
          color: var(--hig-label-tertiary);
          font-size: 18px;
          line-height: 1;
          transition: transform 0.18s ease, color 0.18s ease;
          flex-shrink: 0;
        }
        .doc-faq-item[open] .doc-faq-plus {
          transform: rotate(45deg);
          color: var(--hig-tint);
        }
        .doc-faq-item p {
          margin: 4px 0 14px;
          font-size: 14px;
          color: var(--hig-label-secondary);
          line-height: 1.62;
        }

        /* Mature, minimalist optical focus-pull scroll choreography (SSR stays 100% visible) */
        [data-doc-scroll-ready="true"] .doc-hero-split::before {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: 1px;
          background: var(--hig-tint-soft) 0%, rgba(255, 109, 66, 0.2) 16%, rgba(255, 255, 255, 0.08) 42%, rgba(255, 255, 255, 0) 100%);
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
          color: var(--hig-label-secondary);
        }
        [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"] .doc-hero-line-inner {
          opacity: 1;
          filter: none;
          letter-spacing: -0.03em;
          transform: translate3d(0, 0, 0) rotateX(0deg) scale(1);
        }
        [data-doc-scroll-ready="true"] .doc-hero-split[data-in-view="true"] .doc-hero-headline strong {
          color: var(--hig-label);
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
          background: var(--hig-tint-soft) 0%, rgba(255, 109, 66, 0.22) 12%, #222222 28%, #1a1a1a 100%);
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
          background: var(--hig-tint-soft) 0%, var(--hig-tint-soft) 16%, #e5e7eb 42%, rgba(229, 231, 235, 0) 100%);
        }
        html[data-theme="light"] [data-doc-scroll-ready="true"] .doc-section::before {
          background: var(--hig-tint-soft) 0%, var(--hig-tint-soft) 12%, #e5e7eb 28%, #eceef2 100%);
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
          color: var(--hig-tint);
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
          border-left-color: var(--hig-tint);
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
        html[data-theme="light"] .doc-arch-diagram-card {
          background: #ffffff;
          border-color: #e5e7eb;
        }
        html[data-theme="light"] .doc-arch-svg .arch-boundary,
        html[data-theme="light"] .doc-arch-svg .arch-box,
        html[data-theme="light"] .doc-arch-svg .arch-box-core {
          fill: #f9fafb;
          stroke: #d1d5db;
        }
        html[data-theme="light"] .doc-arch-svg .arch-box-core {
          stroke: #111827;
        }
        html[data-theme="light"] .doc-arch-svg .arch-box-inner,
        html[data-theme="light"] .doc-arch-svg .arch-chip,
        html[data-theme="light"] .doc-arch-svg .arch-badge-bg {
          fill: #ffffff;
          stroke: #e5e7eb;
        }
        html[data-theme="light"] .doc-arch-svg .arch-box-memwal {
          fill: #ecfdf5;
          stroke: #6ee7b7;
        }
        html[data-theme="light"] .doc-arch-svg .arch-title,
        html[data-theme="light"] .doc-arch-svg .arch-title-sm {
          fill: #111827;
        }
        html[data-theme="light"] .doc-arch-svg .arch-sub,
        html[data-theme="light"] .doc-arch-svg .arch-sub-sm,
        html[data-theme="light"] .doc-arch-svg .arch-chip-txt,
        html[data-theme="light"] .doc-arch-svg .arch-wire-label,
        html[data-theme="light"] .doc-arch-svg .arch-kicker-muted,
        html[data-theme="light"] .doc-arch-caption {
          fill: #4b5563;
          color: #4b5563;
        }
        html[data-theme="light"] .doc-arch-svg .arch-wire {
          stroke: #9ca3af;
        }
        html[data-theme="light"] .doc-arch-svg .arch-marker-fill {
          fill: #9ca3af;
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
          {/* Section 1: System Architecture & Dual-Tier AI Memory (MemWal) */}
          <section id="architecture" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">01 · System Architecture</span>
              <h2 className="doc-section-title">
                End-to-end architecture &amp; MemWal AI memory
              </h2>
            </div>
            <div className="doc-section-body">
              <p>
                iWallet combines client-side <strong>BN254 Groth16 zero-knowledge proofs</strong>,{' '}
                <strong>WebAuthn hardware Passkeys</strong>, a{' '}
                <strong>5-domain federated MCP agent bus</strong>, a{' '}
                <strong>dual-tier AI memory plane (Cloudflare D1/Vectorize + MemWal on Walrus)</strong>
                , and zero-gas relayers across <strong>Sui Mainnet</strong>,{' '}
                <strong>Stellar Mainnet V2</strong>, <strong>NEAR Intents 1Click</strong>, vaultless{' '}
                <strong>EVM &amp; Cardano</strong> rails, and <strong>Linq NGN</strong> fiat rails.
              </p>

              {/* High-Level Architecture Diagram */}
              <div className="doc-arch-diagram-card">
                <svg
                  className="doc-arch-svg"
                  viewBox="0 0 760 404"
                  role="img"
                  aria-label="iWallet high-level system architecture diagram showing User Device trust boundary, Core Orchestrator and Federated MCP bus, Dual-Tier AI Memory with Cloudflare D1/Vectorize and MemWal on Walrus, and Multi-Chain plus Naira execution rails"
                >
                  <defs>
                    <marker
                      id="arch-arrow"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="arch-marker-fill" />
                    </marker>
                    <marker
                      id="arch-arrow-green"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--hig-green, #10b981)" />
                    </marker>
                  </defs>

                  {/* Row 1: User Device Trust Boundary */}
                  <rect x="24" y="18" width="712" height="72" rx="14" className="arch-boundary" />
                  <rect x="44" y="9" width="268" height="18" rx="9" className="arch-badge-bg" />
                  <text x="178" y="21" textAnchor="middle" className="arch-badge-txt">
                    TRUST BOUNDARY · DEVICE-ONLY ZK KEYS
                  </text>
                  <text x="44" y="51" className="arch-title">
                    User Device — iWallet PWA (Chat, Live Voice &amp; Settings)
                  </text>
                  <text x="44" y="72" className="arch-sub">
                    WebAuthn Passkey (iwallet.finance)  ·  On-Device BN254 Groth16 Prover  ·  Optional Local Signer (:4789)
                  </text>

                  {/* Arrows: Device -> Core & Device -> MemWal Settings */}
                  <line
                    x1="228"
                    y1="90"
                    x2="228"
                    y2="124"
                    className="arch-wire"
                    markerStart="url(#arch-arrow)"
                    markerEnd="url(#arch-arrow)"
                  />
                  <text x="240" y="112" className="arch-wire-label">
                    Signed ZK Proofs · Passkey · Voice WS
                  </text>

                  <line
                    x1="602"
                    y1="90"
                    x2="602"
                    y2="124"
                    className="arch-wire-dashed"
                    markerEnd="url(#arch-arrow-green)"
                  />
                  <text x="590" y="112" textAnchor="end" className="arch-wire-label">
                    Settings → Memory
                  </text>

                  {/* Row 2 Left: Core Runtime */}
                  <rect x="24" y="128" width="408" height="120" rx="14" className="arch-box-core" />
                  <text x="44" y="150" className="arch-kicker">
                    CORE RUNTIME · NESTJS 12
                  </text>
                  <text x="44" y="172" className="arch-title">
                    Multi-Agent Orchestrator &amp; Sponsored Relayers
                  </text>

                  <rect x="44" y="185" width="178" height="22" rx="6" className="arch-chip" />
                  <text x="133" y="200" textAnchor="middle" className="arch-chip-txt">
                    Atomic Sui PTB Assembler
                  </text>
                  <rect x="232" y="185" width="180" height="22" rx="6" className="arch-chip" />
                  <text x="322" y="200" textAnchor="middle" className="arch-chip-txt">
                    5-Domain Federated MCP
                  </text>
                  <rect x="44" y="213" width="178" height="22" rx="6" className="arch-chip" />
                  <text x="133" y="228" textAnchor="middle" className="arch-chip-txt">
                    Gemini Live Voice · Bills
                  </text>
                  <rect x="232" y="213" width="180" height="22" rx="6" className="arch-chip" />
                  <text x="322" y="228" textAnchor="middle" className="arch-chip-txt">
                    0-Gas Station &amp; Fee-Bump
                  </text>

                  {/* Connector: Core <-> Dual-Tier AI Memory */}
                  <line
                    x1="434"
                    y1="188"
                    x2="464"
                    y2="188"
                    className="arch-wire"
                    markerStart="url(#arch-arrow)"
                    markerEnd="url(#arch-arrow)"
                  />

                  {/* Row 2 Right: Dual-Tier Data & AI Memory */}
                  <rect x="468" y="128" width="268" height="120" rx="14" className="arch-box" />
                  <text x="484" y="148" className="arch-kicker">
                    DUAL-TIER DATA &amp; AI MEMORY
                  </text>

                  <rect x="482" y="156" width="240" height="39" rx="9" className="arch-box-inner" />
                  <text x="494" y="172" className="arch-title-sm">
                    Cloudflare D1 + Vectorize
                  </text>
                  <text x="494" y="187" className="arch-sub-sm">
                    Hot App DB · 512-d Recall · FTS5
                  </text>

                  <rect x="482" y="201" width="240" height="39" rx="9" className="arch-box-memwal" />
                  <text x="494" y="217" className="arch-title-sm">
                    MemWal · Mysten Seal · Walrus
                  </text>
                  <text x="494" y="232" className="arch-sub-sm">
                    Encrypted AI Memory &amp; Chat DAG
                  </text>

                  {/* Bus: Core -> Execution & Settlement Rails */}
                  <path d="M 228 248 L 228 274" className="arch-wire" />
                  <path d="M 107 274 L 653 274" className="arch-wire" />
                  <line x1="107" y1="274" x2="107" y2="294" className="arch-wire" markerEnd="url(#arch-arrow)" />
                  <line x1="289" y1="274" x2="289" y2="294" className="arch-wire" markerEnd="url(#arch-arrow)" />
                  <line x1="471" y1="274" x2="471" y2="294" className="arch-wire" markerEnd="url(#arch-arrow)" />
                  <line x1="653" y1="274" x2="653" y2="294" className="arch-wire" markerEnd="url(#arch-arrow)" />
                  <text x="240" y="267" className="arch-wire-label">
                    On-Chain, Cross-Chain &amp; Fiat Settlement Bus
                  </text>

                  {/* Row 3: 4 Execution & Settlement Rail Cards */}
                  <rect x="24" y="298" width="166" height="90" rx="12" className="arch-box" />
                  <text x="107" y="318" textAnchor="middle" className="arch-kicker-muted">
                    SUI MAINNET
                  </text>
                  <text x="107" y="339" textAnchor="middle" className="arch-title-sm">
                    Move 2024 Vaults
                  </text>
                  <text x="107" y="357" textAnchor="middle" className="arch-sub-sm">
                    ZK Vault · Autopilot
                  </text>
                  <text x="107" y="373" textAnchor="middle" className="arch-sub-sm">
                    SuiNS · NFT · Seal
                  </text>

                  <rect x="206" y="298" width="166" height="90" rx="12" className="arch-box" />
                  <text x="289" y="318" textAnchor="middle" className="arch-kicker-muted">
                    STELLAR MAINNET V2
                  </text>
                  <text x="289" y="339" textAnchor="middle" className="arch-title-sm">
                    Soroban Groth16
                  </text>
                  <text x="289" y="357" textAnchor="middle" className="arch-sub-sm">
                    BN254 Vault Factory
                  </text>
                  <text x="289" y="373" textAnchor="middle" className="arch-sub-sm">
                    CAP-0051 Passkey
                  </text>

                  <rect x="388" y="298" width="166" height="90" rx="12" className="arch-box" />
                  <text x="471" y="318" textAnchor="middle" className="arch-kicker-muted">
                    CROSS-CHAIN &amp; EVM
                  </text>
                  <text x="471" y="339" textAnchor="middle" className="arch-title-sm">
                    NEAR Intents 1Click
                  </text>
                  <text x="471" y="357" textAnchor="middle" className="arch-sub-sm">
                    39+ Chain Swaps
                  </text>
                  <text x="471" y="373" textAnchor="middle" className="arch-sub-sm">
                    EVM · Cardano
                  </text>

                  <rect x="570" y="298" width="166" height="90" rx="12" className="arch-box" />
                  <text x="653" y="318" textAnchor="middle" className="arch-kicker-muted">
                    FIAT &amp; MARKET DATA
                  </text>
                  <text x="653" y="339" textAnchor="middle" className="arch-title-sm">
                    Linq Naira (₦)
                  </text>
                  <text x="653" y="357" textAnchor="middle" className="arch-sub-sm">
                    NGN Bank On/Offramp
                  </text>
                  <text x="653" y="373" textAnchor="middle" className="arch-sub-sm">
                    CoinGecko API &amp; MCP
                  </text>
                </svg>
                <p className="doc-arch-caption">
                  High-level iWallet topology: device-bound Passkey &amp; ZK proving, federated MCP orchestration, dual-tier Cloudflare + MemWal AI memory, and multi-chain settlement.
                </p>
              </div>

              {/* Dedicated MemWal AI Memory Architecture Subsection */}
              <div id="memwal-memory" className="doc-comparison">
                <div className="doc-panel">
                  <div className="doc-panel-label">AI Memory · Hot Query Tier</div>
                  <h3 className="doc-panel-heading">Cloudflare D1 + 512-d Vectorize Recall</h3>
                  <p className="doc-panel-copy">
                    During live chat and voice turns, iWallet recalls contacts, preferences, goals,
                    and trading rules from <span className="doc-code">memory-worker/</span> using
                    hybrid vector + recency + importance scoring. Secret files, private keys, and
                    transient on-chain balances are automatically stripped before indexing. View,
                    search, edit, or delete saved items anytime under{' '}
                    <strong>Settings → Memory (What Your Assistant Remembers)</strong>.
                  </p>
                </div>
                <div className="doc-panel">
                  <div className="doc-panel-label">AI Memory · Decentralized MemWal Tier</div>
                  <h3 className="doc-panel-heading">MemWal Cloud Backup in Settings → Memory</h3>
                  <p className="doc-panel-copy">
                    In <strong>Settings → Memory → MemWal Cloud Backup</strong>, iWallet provisions
                    an isolated per-user <span className="doc-code">@mysten-incubation/memwal</span>{' '}
                    account (<span className="doc-code">iwallet-chat-dag-v1</span>) backed by{' '}
                    <strong>Mysten Seal</strong> key servers and <strong>Walrus</strong>. Toggling{' '}
                    <strong>Include Assistant Memory</strong> bundles persistent structured facts
                    and semantic memories (excluding ephemeral 72-hour watcher alerts to save WAL)
                    with conversation metadata into a gzip-compressed, AES-GCM encrypted{' '}
                    <span className="doc-code">IWALLET_MEMWAL_BACKUP_CHECKPOINT_V1</span> envelope
                    alongside cross-device Chat DAG sync (<span className="doc-code">/api/chat/memwal/push</span>{' '}
                    &amp; <span className="doc-code">/pull</span>).
                  </p>
                </div>
              </div>

              <div className="doc-callout doc-callout-safe">
                <strong>Hands-Free MemWal Backups with Any Asset:</strong> In{' '}
                <strong>Settings → Memory</strong>, you can tap <strong>Back Up Now</strong> or
                schedule automated <strong>Daily, Weekly, or Monthly</strong> backups at a chosen
                UTC hour. iWallet calculates the exact WAL storage needed from compressed byte size
                and lets you fund 1-, 7-, or 30-backup WAL reserves using any coin in your Sui vault
                (SUI, USDC, WAL, etc.) via a single 0-gas Passkey confirmation — then runs scheduled
                backups automatically from reserve with zero popups.
              </div>

              {/* Cryptographic & Execution Invariants */}
              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">BN254 Groth16 Circuit &amp; Domain Separation</h3>
                    <p className="doc-step-desc">
                      The Circom circuit (<span className="doc-code">iwallet.circom</span>) proves
                      knowledge of device-local witness <span className="doc-code">w</span> matching
                      public <span className="doc-code">identity_hash = Poseidon(w)</span> while
                      binding <span className="doc-code">intent_hash</span> (
                      <span className="doc-code">intent_hash²</span>) to the exact nonce, amount or
                      object tag, and recipient. Per-chain witnesses are cryptographically isolated
                      (Sui <span className="doc-code">domain = 1</span>, Stellar{' '}
                      <span className="doc-code">domain = 3</span>,{' '}
                      <span className="doc-code">IWALLET_STELLAR_V2</span>).
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Single-Sign Atomic PTB Execution on Sui</h3>
                    <p className="doc-step-desc">
                      Multi-step intents (such as DeepBook swap → split payout → vault change
                      return, or NFT collection boot + Kiosk royalties) fuse into a single atomic
                      Sui Programmable Transaction Block authorized in one client proving pass and
                      serialized behind a per-vault mutation lock.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Native Soroban BN254 &amp; CAP-0051 Passkey Account</h3>
                    <p className="doc-step-desc">
                      Each Stellar user gets a deterministic, non-pooled{' '}
                      <span className="doc-code">IWalletStellarVault</span> verifying Groth16 proofs
                      via native Protocol 25+ BN254 pairing host functions, optionally governed by a
                      CAP-0051 <span className="doc-code">IWalletPasskeyAccount</span> enforcing
                      hardware <span className="doc-code">secp256r1_verify</span> on-chain.
                    </p>
                  </div>
                </div>
              </div>

              {/* Verified Mainnet Smart Contracts */}
              <div id="mainnet-contracts">
                <p style={{ marginBottom: 12 }}>
                  <strong>Verified Live Mainnet Deployments</strong> (canonical manifest:{' '}
                  <span className="doc-code">backend/mainnet-deployment-manifest.json</span>):
                </p>
                <div className="doc-prompts-list">
                  <div className="doc-prompt-row">
                    <span className="doc-prompt-cmd">Sui · iwallet-protocol (ZK Vault)</span>
                    <span className="doc-prompt-outcome">
                      <a
                        className="doc-arch-link"
                        href="https://suiscan.xyz/mainnet/object/0x6b85b2199bc3f72570092d10d5bbca10840674c90d4964d974eae740f077d1fd"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span className="doc-code">0x6b85b2199bc3f72570092d10d5bbca10840674c90d4964d974eae740f077d1fd</span>
                      </a>
                    </span>
                  </div>
                  <div className="doc-prompt-row">
                    <span className="doc-prompt-cmd">Sui · SuiNS Parent (iwallet.sui)</span>
                    <span className="doc-prompt-outcome">
                      <a
                        className="doc-arch-link"
                        href="https://suiscan.xyz/mainnet/object/0x618132a718a65ee5f52a90f21533177bdf6cf4f53998e49d42cb167e9339756d"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span className="doc-code">0x618132a718a65ee5f52a90f21533177bdf6cf4f53998e49d42cb167e9339756d</span>
                      </a>
                    </span>
                  </div>
                  <div className="doc-prompt-row">
                    <span className="doc-prompt-cmd">Sui · Autopilot / Prediction / NFT / Memcoin / Seal</span>
                    <span className="doc-prompt-outcome">
                      Autopilot <span className="doc-code">0xb8c0be94...7ae6</span> · Prediction{' '}
                      <span className="doc-code">0x1574270a...8d60</span> · NFT Kiosk{' '}
                      <span className="doc-code">0x7bcaf766...2520</span> · Memcoin{' '}
                      <span className="doc-code">0x158b24b4...0eae</span> · Seal Policy{' '}
                      <span className="doc-code">0x0346b0a8...0261</span>
                    </span>
                  </div>
                  <div className="doc-prompt-row">
                    <span className="doc-prompt-cmd">Stellar Mainnet V2 · Vault Factory</span>
                    <span className="doc-prompt-outcome">
                      <a
                        className="doc-arch-link"
                        href="https://stellar.expert/explorer/public/contract/CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span className="doc-code">CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE</span>
                      </a>
                    </span>
                  </div>
                  <div className="doc-prompt-row">
                    <span className="doc-prompt-cmd">Stellar Mainnet V2 · WASM Hashes</span>
                    <span className="doc-prompt-outcome">
                      Vault <span className="doc-code">0b8e0115...5db8</span> · CAP-0051 Passkey{' '}
                      <span className="doc-code">eeae2a8f...c816</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 2: Voice, Chat & Simple Identity */}
          <section id="voice-chat" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">02 · How It Feels</span>
              <h2 className="doc-section-title">Just talk or type — no crypto menus</h2>
            </div>
            <div className="doc-section-body">
              <p>
                iWallet replaces confusing wallet addresses and complex trading screens with a
                personal money assistant you can talk to or chat with. Switch freely between{' '}
                <strong>Live Voice</strong> (<span className="doc-code">/voice</span>) and{' '}
                <strong>Chat</strong> (<span className="doc-code">/chat</span>) in light or dark
                mode — both share your same balance, interactive cards, and synced history across
                phone and desktop.
              </p>

              <div id="identity" className="doc-comparison">
                <div className="doc-panel">
                  <div className="doc-panel-label">Voice + Visuals Together</div>
                  <h3 className="doc-panel-heading">Hands-Free Voice &amp; Interactive Cards</h3>
                  <p className="doc-panel-copy">
                    Speak naturally and even choose your assistant&apos;s voice style. While you
                    talk or type, rich interactive cards appear right on screen — live price
                    charts, trade plans, Auto-Earn dashboards, collectible galleries, and clean
                    receipts.
                  </p>
                </div>
                <div className="doc-panel">
                  <div className="doc-panel-label">Human Names</div>
                  <h3 className="doc-panel-heading">@username.iwallet.sui</h3>
                  <p className="doc-panel-copy">
                    Claim a simple handle like <span className="doc-code">@david</span> instead of
                    sharing long random codes. You can also save nicknames like{' '}
                    <em>&ldquo;my brother&rdquo;</em> or <em>&ldquo;designer&rdquo;</em> so sending
                    money feels like sending a text message.
                  </p>
                </div>
              </div>

              <div className="doc-callout">
                <strong>Built-In Typo Protection:</strong> Exact{' '}
                <span className="doc-code">@names</span> and saved contacts go through right away.
                If a name looks like a close typo, iWallet always pauses and asks you to confirm
                before sending a cent.
              </div>
            </div>
          </section>

          {/* Section 2: Send Money, Split Bills & Pay Teams */}
          <section id="payments" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">03 · Send &amp; Split</span>
              <h2 className="doc-section-title">Instant sends, swaps &amp; group payouts</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Hold and send <span className="doc-code">SUI</span>,{' '}
                <span className="doc-code">USDC</span>, and other Sui tokens from one place —
                without worrying about network gas fees or juggling multiple confirmation popups.
              </p>
              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Combine multiple steps into one action</h3>
                    <p className="doc-step-desc">
                      Say <em>&ldquo;Swap 5 SUI to USDC and send 3 USDC to @david&rdquo;</em>.
                      iWallet handles the conversion and the transfer together in one seamless step
                      — either everything succeeds cleanly, or nothing moves.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Pay a whole group or team at once</h3>
                    <p className="doc-step-desc">
                      Build a payout list in chat, adjust amounts, or split a total equally across
                      up to <strong>150 people</strong> in one shot. Perfect for paying teammates,
                      splitting dinner, or sending community rewards.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Easy deposits from other wallets</h3>
                    <p className="doc-step-desc">
                      Share your <span className="doc-code">username.iwallet.sui</span> handle to
                      receive funds from Slush or any Sui wallet. New deposits are automatically
                      credited to your spendable balance with 0 gas.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 3: Best-Price Swaps & Smart Market Checkups */}
          <section id="trading-defi" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">04 · Trade Smarter</span>
              <h2 className="doc-section-title">Best-price swaps &amp; beginner-safe insights</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Whether you&apos;re making a quick swap or checking if today is a good time to buy,
                iWallet does the comparison shopping and risk checking for you before you spend.
              </p>

              <div className="doc-comparison">
                <div className="doc-panel">
                  <div className="doc-panel-label">Automatic Best Rate</div>
                  <h3 className="doc-panel-heading">Compares Top Sui Exchanges For You</h3>
                  <p className="doc-panel-copy">
                    Every swap quietly checks prices across major Sui exchanges (Cetus, Aftermath,
                    7K, Bluefin, and DeepBook) and picks the route that gives you the most back —
                    even splitting large swaps across venues automatically, or letting you set a
                    target limit price.
                  </p>
                </div>
                <div className="doc-panel">
                  <div className="doc-panel-label">Look Before You Leap</div>
                  <h3 className="doc-panel-heading">Clear Go / Wait / Skip Trade Plans</h3>
                  <p className="doc-panel-copy">
                    Ask about any token and iWallet checks breaking news, sudden crashes, and price
                    trends. You get an easy-to-read chart and a safety card showing whether to buy
                    now, wait for a dip, or skip to protect your balance — never pushing reckless
                    trades.
                  </p>
                </div>
              </div>

              <div className="doc-panel">
                <div className="doc-panel-label">More Ways to Participate</div>
                <h3 className="doc-panel-heading">Prediction Markets &amp; Advanced Trading</h3>
                <p className="doc-panel-copy">
                  Explore live event prediction markets where you can check odds and back outcomes,
                  or track perpetual futures funding and positions with built-in leverage safety
                  caps when you&apos;re ready for more advanced tools.
                </p>
              </div>
            </div>
          </section>

          {/* Section 4: Auto-Earn — Stake, Earn Yield & Monitor 24/7 */}
          <section id="autopilot" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">05 · Auto-Earn</span>
              <h2 className="doc-section-title">Put idle funds to work &amp; monitor 24/7</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Want your money working even when you aren&apos;t staring at charts? Tell iWallet
                your budget and goal — like <em>&ldquo;I have $200, help me earn daily&rdquo;</em>.
                Instead of giving vague advice, iWallet is transparent about what&apos;s realistic
                and opens an interactive <strong>Autopilot</strong> panel you control in one click.
              </p>

              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Earn passive yield while waiting</h3>
                    <p className="doc-step-desc">
                      When the market is choppy or risky, iWallet doesn&apos;t force bad trades or
                      leave your balance sitting idle. It parks funds in trusted Sui yield pools
                      (like Kriya, Suilend/STEAMM, Turbos, or Aftermath) so you keep earning steady
                      passive yield automatically.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Watch markets 24/7 for small, clean gains</h3>
                    <p className="doc-step-desc">
                      Autopilot scans liquid Sui assets around the clock looking for setups that
                      can make a real positive gain after trading fees — even modest cent-to-dollar
                      wins that add up over time — while keeping a large portion of your stake in
                      safe yield.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Automatic profit-locks &amp; 1-tap exit anytime</h3>
                    <p className="doc-step-desc">
                      As soon as a position moves into profit, a trailing safety floor locks in
                      gains and sweeps profits back into yield. Daily loss caps protect your
                      downside, and you can tap <strong>Pause to 100% Yield</strong> or{' '}
                      <strong>Recall 100% to Vault</strong> anytime.
                    </p>
                  </div>
                </div>
              </div>

              <div className="doc-callout doc-callout-safe">
                <strong>Safe Preview Mode Today:</strong> Auto-Earn currently runs in live{' '}
                <strong>Practice / Shadow Mode</strong> using real Sui prices, news alerts, and
                real yield rates so you can watch how it performs risk-free. When live Mainnet mode
                turns on, your staked funds stay locked in a closed vault that can only ever return
                back to your own wallet.
              </div>
            </div>
          </section>

          {/* Section 5: Create, Collect & Launch */}
          <section id="nft-launchpad" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">06 · Create &amp; Collect</span>
              <h2 className="doc-section-title">Digital art, tickets, passes &amp; tokens</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Whether you&apos;re a creator, event organizer, community, or collector, iWallet
                lets you design, launch, and trade digital items straight from chat — with zero
                code.
              </p>

              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Built-in Art Studio &amp; Custom Uploads</h3>
                    <p className="doc-step-desc">
                      Pick from <strong>69 illustrated &amp; animated avatar styles</strong> —
                      customize blinking, winking, or talking animations — or upload your own
                      images to create collectibles, event tickets, VIP membership passes, game
                      items, or non-transferable achievement badges.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Early-Access Drops &amp; Mystery Reveals</h3>
                    <p className="doc-step-desc">
                      Run multi-stage drops with invite codes, allowlists, holder-only access, or
                      public mints — and optionally keep artwork hidden behind a mystery cover
                      until you&apos;re ready to reveal the collection.
                    </p>
                  </div>
                </div>
                <div id="collectibles" className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Browse, Buy &amp; Sell Across Sui Marketplaces</h3>
                    <p className="doc-step-desc">
                      Explore both iWallet drops and external Sui marketplace listings right inside
                      chat. Buy, list for sale, gift to a <span className="doc-code">@friend</span>,
                      or collect creator royalties automatically.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">04</span>
                  <div>
                    <h3 className="doc-step-title">Fair Community Token Launchpad</h3>
                    <p className="doc-step-desc">
                      Launch a community token in one prompt with built-in anti-rug protections
                      (nobody can print extra supply or alter the token contract), instant buying
                      and selling, and automatic progress tracking toward major exchange listing.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 6: Things You Can Say */}
          <section id="prompts" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">07 · Try It Out</span>
              <h2 className="doc-section-title">Things you can say today</h2>
            </div>
            <div className="doc-section-body">
              <p>
                No special commands to memorize — just speak or type in plain English:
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

          {/* Section 7: Getting Started */}
          <section id="quickstart" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">08 · Getting Started</span>
              <h2 className="doc-section-title">Five easy steps to get live</h2>
            </div>
            <div className="doc-section-body">
              <div className="doc-steps">
                <div className="doc-step">
                  <span className="doc-step-num">01</span>
                  <div>
                    <h3 className="doc-step-title">Sign in with Google</h3>
                    <p className="doc-step-desc">
                      Click <strong>Open iWallet Studio</strong> — no passwords or 12-word recovery
                      phrases to write down.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">02</span>
                  <div>
                    <h3 className="doc-step-title">Pick your @username &amp; lock with Face ID</h3>
                    <p className="doc-step-desc">
                      Choose your <span className="doc-code">@username.iwallet.sui</span> handle
                      and confirm once with Face ID, Touch ID, or your device Passkey to create
                      your personal vault.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">03</span>
                  <div>
                    <h3 className="doc-step-title">Add funds anytime</h3>
                    <p className="doc-step-desc">
                      Send SUI or USDC to your <span className="doc-code">username.iwallet.sui</span>{' '}
                      handle from any wallet, or deposit ₦ Naira via bank transfer. Incoming
                      deposits are automatically credited to your spendable balance with 0 gas.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">04</span>
                  <div>
                    <h3 className="doc-step-title">Set your comfort spending limits</h3>
                    <p className="doc-step-desc">
                      Slide to choose how much your assistant can spend automatically for each
                      currency, and optionally add trusted friends or family so sending to them is
                      always effortless.
                    </p>
                  </div>
                </div>
                <div className="doc-step">
                  <span className="doc-step-num">05</span>
                  <div>
                    <h3 className="doc-step-title">Start talking or chatting</h3>
                    <p className="doc-step-desc">
                      Send money, split group payouts, swap tokens, test Auto-Earn, or launch
                      collectibles — all from one clean workspace.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 8: Safety & Limits */}
          <section id="guardrails" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">09 · Safety First</span>
              <h2 className="doc-section-title">You set the rules. You stay in control.</h2>
            </div>
            <div className="doc-section-body">
              <p>
                Convenience shouldn&apos;t mean giving up control. With iWallet, your money stays in
                your own personal vault — never pooled in a company account — and every rule is
                enforced directly on the network, not just by an AI prompt.
              </p>

              <div className="doc-comparison">
                <div className="doc-panel">
                  <div className="doc-panel-label">Your Rules</div>
                  <h3 className="doc-panel-heading">Spending Limits &amp; Trusted Contacts</h3>
                  <p className="doc-panel-copy">
                    Set separate spending caps for <span className="doc-code">SUI</span>,{' '}
                    <span className="doc-code">USDC</span>, or any token using a simple slider
                    signed with Face ID or Touch ID. Mark close contacts as <strong>Trusted</strong>{' '}
                    for smooth higher transfers, while anything else over your cap requires your
                    direct biometric confirmation.
                  </p>
                </div>
                <div id="autonomous-mcp" className="doc-panel">
                  <div className="doc-panel-label">Zero Friction</div>
                  <h3 className="doc-panel-heading">Fast Everyday Actions, Zero Popups</h3>
                  <p className="doc-panel-copy">
                    Once your limits are set, everyday sends, swaps, and mints within your rules
                    happen smoothly in the background — while strict cryptographic checks guarantee
                    no one (not even our servers) can bend your limits or redirect a payment.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Section 9: Easy Backup & Device Recovery */}
          <section id="iwallet-key-json" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">10 · Backup &amp; ZK Security</span>
              <h2 className="doc-section-title">
                Not a private key or 12-word phrase — a ZK credential gated by Passkey
              </h2>
            </div>
            <div className="doc-section-body">
              <p>
                iWallet uses <strong>no raw private keys and no 12-word seed phrases</strong>.
                Instead, your phone or computer generates a{' '}
                <strong>Zero-Knowledge (ZK) credential</strong> that stays encrypted on your device
                — <strong>never uploaded to our servers</strong> — and is strictly{' '}
                <strong>gated by your hardware Passkey</strong> (Face ID, Touch ID, or device
                biometrics).
              </p>

              <div className="doc-callout doc-callout-safe">
                <strong>ZK Gated by Passkey (Not a Master Private Key):</strong> Your Passkey is the
                true on-chain owner of your vault. The local ZK credential only proves your identity
                within the spending limits you set — it cannot override your caps, alter your
                security policy, or move funds off-platform to a bank without your Passkey. Neither
                iWallet nor our hosting providers ever see or store it. On desktop, the optional
                local helper lets you share your ZK credential seamlessly across browsers on your
                own computer; on mobile, it stays locked in your browser&apos;s encrypted vault.
              </div>

              <div id="export-import">
                <p style={{ marginBottom: 14 }}>
                  <strong>Switching phones or lost an old device? Here&apos;s how easy it is:</strong>
                </p>
                <div className="doc-steps">
                  <div className="doc-step">
                    <span className="doc-step-num">01</span>
                    <div>
                      <h3 className="doc-step-title">Save a 1-tap ZK backup file</h3>
                      <p className="doc-step-desc">
                        Open <strong>Settings → Security → Export ZK Secret</strong> to download a{' '}
                        <span className="doc-code">.iwallet-key.json</span> file or copy your
                        revocable ZK backup code in one tap.
                      </p>
                    </div>
                  </div>
                  <div className="doc-step">
                    <span className="doc-step-num">02</span>
                    <div>
                      <h3 className="doc-step-title">Import on your new phone or browser</h3>
                      <p className="doc-step-desc">
                        Sign into the same Google or email account on your new device, open{' '}
                        <strong>Settings → Security</strong>, and upload the file or paste the code.
                        Your wallet is ready immediately.
                      </p>
                    </div>
                  </div>
                  <div className="doc-step">
                    <span className="doc-step-num">03</span>
                    <div>
                      <h3 className="doc-step-title">Lost your old device? Rotate with Passkey</h3>
                      <p className="doc-step-desc">
                        Tap <strong>Reset ZK Key with Passkey</strong> in{' '}
                        <strong>Settings → Security</strong>. Because your Passkey owns the vault,
                        Face ID or Touch ID instantly mints a brand-new ZK credential and revokes
                        the old one — keeping your exact balance, collectibles, and{' '}
                        <span className="doc-code">@username</span> untouched.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div id="recovery-rules" className="doc-callout doc-callout-warn">
                <strong>Keep your ZK backup private:</strong> Unlike a traditional private key or
                12-word phrase, your <span className="doc-code">.iwallet-key.json</span> file is
                bounded by your Passkey spending limits and can be revoked at any time — still store
                it somewhere safe, and tap <strong>Reset ZK Key with Passkey</strong> to invalidate
                it immediately if you ever think someone saw it.
              </div>

              <div id="passkeys" className="doc-panel">
                <div className="doc-panel-label">Passkeys &amp; Domain Recovery</div>
                <h3 className="doc-panel-heading">Always use iwallet.finance — or recover in 1 click</h3>
                <p className="doc-panel-copy">
                  For your protection, browsers tie Face ID / Touch ID Passkeys to the exact domain
                  where you created them. On <strong>iwallet.finance</strong>, Passkeys are pinned
                  to the root domain so they work across <code>iwallet.finance</code>,{' '}
                  <code>www.iwallet.finance</code>, and <code>app.iwallet.finance</code>. If you
                  ever switch domains from an older preview URL, open{' '}
                  <strong>Settings → Security → Passkey &amp; Domain Recovery</strong> to sweep any
                  balance and re-bind a fresh Passkey with <strong>0 gas</strong> while keeping your{' '}
                  <code>.iwallet.sui</code> handle.
                </p>
              </div>
            </div>
          </section>

          {/* Section 11: FAQ */}
          <section id="faq" className="doc-section">
            <div className="doc-section-rail">
              <span className="doc-section-kicker">11 · Questions</span>
              <h2 className="doc-section-title">Frequently asked</h2>
            </div>
            <div className="doc-section-body">
              <div
                className="doc-faq-list"
                onClick={(e) => {
                  const summary = (e.target as HTMLElement | null)?.closest('summary');
                  const clickedDetails = summary?.parentElement as HTMLDetailsElement | null;
                  if (!clickedDetails || clickedDetails.tagName !== 'DETAILS') return;
                  const list = clickedDetails.parentElement;
                  if (!list) return;
                  // If it is about to open, immediately close all sibling FAQ items (works on every browser)
                  if (!clickedDetails.open) {
                    list.querySelectorAll('details[open]').forEach((el) => {
                      if (el !== clickedDetails) el.removeAttribute('open');
                    });
                  }
                }}
              >
                <details className="doc-faq-item" name="iwallet-doc-faq" open>
                  <summary>
                    <span>Why blockchain instead of a regular banking app?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    Simple: <strong>autonomous agents only scale safely with programmable assets, and the security is fundamentally better.</strong>{' '}
                    Traditional banking rails weren’t built for an AI agent to run hands-free
                    transfers, scheduled debt reminders, payroll, or 24/7 market execution without
                    handing over full account access. On blockchain rails (Sui &amp; Stellar),
                    spending caps, recipient allowlists, and Passkey ownership are enforced
                    mathematically by on-chain code—so your agent moves fast while remaining unable
                    to spend beyond your rules.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>Which networks are live on iWallet right now?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    Your non-custodial Passkey-gated ZK vaults live on{' '}
                    <strong>Sui Mainnet</strong> and <strong>Stellar Mainnet (V2)</strong> with
                    sponsored 0-gas onboarding and unified <code>@username</code>{' '}
                    (<code>&lt;name&gt;.iwallet.sui</code>) transfers. Through{' '}
                    <strong>NEAR Intents 1Click</strong>, iWallet also supports receiving, sending,
                    and swapping across <strong>Solana (SOL)</strong>,{' '}
                    <strong>Ethereum (ETH)</strong>, <strong>Bitcoin (BTC)</strong>,{' '}
                    <strong>BNB Chain</strong>, <strong>Base</strong>, <strong>Arbitrum</strong>,{' '}
                    <strong>Optimism</strong>, <strong>Polygon</strong>,{' '}
                    <strong>Cardano (ADA)</strong>, <strong>TON</strong>, <strong>TRON</strong>,
                    and 35+ other chains — settling directly into or out of your Sui or Stellar
                    vault with zero browser wallet extensions. Direct{' '}
                    <strong>₦ Naira bank deposits and cash-outs</strong> across Nigerian banks are
                    live too.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>My Passkey stopped working after moving to iwallet.finance — what do I do?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    Browsers lock WebAuthn Passkeys to the exact domain where they were created. If
                    your old-domain vault holds a balance, open that exact old URL directly on the
                    device that holds your old Passkey (check iPhone Passwords or Google Password
                    Manager for <code>iwallet</code>) and tap{' '}
                    <strong>Sweep with Original Passkey (0 Gas)</strong> — or sweep on any domain
                    using your <strong>0-Gas ZK Sweep</strong> if your{' '}
                    <span className="doc-code">.iwallet-key.json</span> is synced. Then sign in at{' '}
                    <strong>www.iwallet.finance</strong> (or open{' '}
                    <strong>Settings → Security → Re-bind Passkey</strong>) to create your permanent{' '}
                    <code>iwallet.finance</code> Passkey while keeping your reserved{' '}
                    <code>@username</code>.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>Will my vault balance be lost if I re-bind my Passkey?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    No. Re-binding never deletes or burns your previous Vault on-chain. iWallet
                    checks your live balance first and gives you both{' '}
                    <strong>Sweep via Original Passkey (0 Gas, no ZK key needed)</strong> and{' '}
                    <strong>Recover Balance via ZK (0 Gas)</strong> so you can move 100% of your
                    funds before switching your <code>.iwallet.sui</code> handle to your new Vault.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>How are my Stellar Vault spending limits protected on-chain?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    In <strong>Settings → Security</strong>, tap{' '}
                    <strong>Enable On-Chain Stellar Passkey Guardrail (0 Gas)</strong> to deploy
                    your Soroban <strong>CAP-0051 P-256 Passkey Smart-Account</strong>. Every XLM
                    and USDC limit update, pause, and owner withdrawal is verified natively inside
                    Soroban via <code>secp256r1_verify</code> — and includes a scoped recovery
                    signer so adding a Passkey on a new domain keeps the{' '}
                    <strong>exact same Stellar Vault and balance</strong>.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>How do I swap assets across Sui, Stellar, and other chains?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    Open <strong>Portfolio → Swap</strong> or ask by chat/voice (e.g.{' '}
                    <em>&ldquo;swap 10 SUI to XLM&rdquo;</em> or{' '}
                    <em>&ldquo;bridge 5 USDC from Sui to Stellar&rdquo;</em>). iWallet routes
                    non-custodially through <strong>NEAR Intents 1Click</strong> with automatic
                    Stellar <code>MEMO</code> handling and USDC trustline verification.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>How does Auto-Earn work when I have a daily profit goal?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    No legitimate tool can promise fixed daily crypto returns, so iWallet is always
                    honest with you up front. Instead of taking wild risks, Auto-Earn parks idle
                    funds in yield pools so they earn continuously, scans liquid markets 24/7 for
                    clean small gains above fees, locks in profits automatically, and lets you pause
                    or withdraw 100% back to your wallet in one click.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>Do I have to tap approve on every single transfer or swap?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    No. Anything within your chosen spending limits — or sent to a contact on your{' '}
                    <strong>Trusted</strong> list — happens smoothly right when you ask. Larger
                    transfers outside your limits simply ask for a quick Face ID or Touch ID tap.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>Can the AI ever spend more than I allow or take my money?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    No. Your spending limits are enforced directly by the wallet&apos;s on-chain
                    rules, not just AI instructions — there is no raw private key or 12-word phrase,
                    only a Passkey-gated Zero-Knowledge credential that our servers never hold. You
                    can lower limits, pause Auto-Earn, rotate your ZK credential, or withdraw
                    everything with your Passkey anytime.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>How is my AI assistant&apos;s memory stored and backed up with MemWal?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    iWallet uses a dual-tier memory design. Active facts, saved contacts, and 512-d
                    semantic recall live in Cloudflare D1 + Vectorize for instant responses (and can
                    be viewed or edited anytime in <strong>Settings → Memory</strong>). For
                    decentralized encrypted backup and cross-device sync, open{' '}
                    <strong>Settings → Memory → MemWal Cloud Backup</strong> and keep{' '}
                    <strong>Include Assistant Memory</strong> enabled — iWallet compresses and
                    AES-GCM encrypts your persistent assistant memory and chat history into your
                    personal <span className="doc-code">@mysten-incubation/memwal</span> account
                    backed by Mysten Seal and Walrus, with manual or automated Daily/Weekly/Monthly
                    backups payable from any Sui asset you hold.
                  </p>
                </details>
                <details className="doc-faq-item" name="iwallet-doc-faq">
                  <summary>
                    <span>Do I need coding or design skills to launch NFTs or tokens?</span>
                    <span className="doc-faq-plus">+</span>
                  </summary>
                  <p>
                    Not at all. Pick artwork from 69 built-in styles (or upload your own), describe
                    your event ticket, collectible drop, or community token in plain English, and
                    iWallet sets up everything automatically.
                  </p>
                </details>
              </div>
            </div>
          </section>
        </div>
      </main>
      <SiteFooter activePath="home" />
      </DocMotionStage>
    </div>
  );
}
