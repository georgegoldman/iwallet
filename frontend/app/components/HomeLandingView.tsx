'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import IWalletLogo from './IWalletLogo';
import LiquidCurveNav from '../doc/LiquidCurveNav';
import RustHorizonCanvas from './RustHorizonCanvas';
import {
  ScrollCustodyVisual,
  ScrollHandsBusyVisual,
  ScrollMarketSpeedVisual,
  ScrollScheduleMemoryVisual,
} from './ScrollChapterVisuals';
import SiteFooter from './SiteFooter';
import { TokenLogo, type SupportedTokenLogoId } from './TokenLogo';

interface AssetTickerItem {
  id: string;
  logoId: SupportedTokenLogoId;
  symbol: string;
  chain: 'Nigeria' | 'Stellar' | 'Sui' | 'Solana' | 'Polygon' | 'Base' | 'BNB' | 'Arbitrum';
  have: string;
  need: string;
  friction: string;
}

const SUPPORTED_ASSETS: AssetTickerItem[] = [
  { id: 'NGN-Nigeria', logoId: 'NGN', symbol: '₦ NGN', chain: 'Nigeria', have: '₦75,000 GTBank', need: '50.0 USDC (Sui)', friction: 'P2P freeze risk · 45m wait' },
  { id: 'Stellar-Chain', logoId: 'XLM', symbol: 'Stellar', chain: 'Stellar', have: '₦120,000 Kuda', need: '340 XLM (Stellar)', friction: 'P2P chat · memo risk' },
  { id: 'Sui-Chain', logoId: 'SUI', symbol: 'Sui', chain: 'Sui', have: '26.1 XLM (Stellar)', need: '5.0 SUI (Sui)', friction: 'Bridge · 2 gas tokens' },
  { id: 'Solana-Chain', logoId: 'SOLANA', symbol: 'Solana', chain: 'Solana', have: '₦96,000 OPay', need: '0.42 SOL (Solana)', friction: 'P2P strangers · 4 apps' },
  { id: 'Polygon-Chain', logoId: 'POLYGON', symbol: 'Polygon', chain: 'Polygon', have: '45.0 USDC (Stellar)', need: '45.0 USDC (Polygon)', friction: 'Bridge · POL gas stuck' },
  { id: 'Base-Chain', logoId: 'BASE', symbol: 'Base', chain: 'Base', have: '₦64,000 Access', need: '40.0 USDC (Base)', friction: 'CEX → ETH gas → bridge' },
  { id: 'BNB-Chain', logoId: 'BNB', symbol: 'BNB', chain: 'BNB', have: '38.0 USDC (Sui)', need: '0.06 BNB (BNB Chain)', friction: '2 bridges · gas shortfall' },
  { id: 'Arbitrum-Chain', logoId: 'ARBITRUM', symbol: 'Arbitrum', chain: 'Arbitrum', have: '₦85,000 Zenith', need: '55.0 USDC (Arbitrum)', friction: '5 jumps from Naira' },
];

interface Chapter {
  id: string;
  index: string;
  kicker: string;
  heading: string;
  items: Array<{
    title: string;
    body: string;
    context: string;
  }>;
}

const CHAPTERS: Chapter[] = [
  {
    id: 'problems',
    index: '01',
    kicker: 'Hands Full · Clock Ticking',
    heading: 'Life doesn’t pause so you can tap through apps.',
    items: [
      {
        title: 'You can’t send money while driving, riding a bike, cooking, or bathing.',
        body: 'In Nigeria, the day never stops. Someone calls urgently for a transfer while you’re in traffic, on a bike, over a pot, or in the shower—you literally cannot unlock banking apps, wait for OTPs, or type 10-digit account numbers with wet or busy hands.',
        context: 'Driving · Riding a bike · Cooking · Bathing',
      },
      {
        title: 'Starting from Naira—or the wrong token—turns one payment into four apps.',
        body: 'You hold ₦50,000 in GTBank, OPay, or Kuda—or XLM on Stellar—while someone asks for USDC or SUI. Suddenly you’re stuck bargaining in risky P2P chats, worrying about frozen bank accounts, bridges, gas tokens, and mistyped 0x addresses.',
        context: '₦50,000 GTBank · P2P freeze risk · Wrong chain',
      },
    ],
  },
  {
    id: 'chains',
    index: '02',
    kicker: 'Debts, Student Lists & Payroll',
    heading: 'Alert drops—and promises slip your mind.',
    items: [
      {
        title: 'Students forget debts and “to-get” lists the moment money enters.',
        body: 'You carry a whole bucket of essentials—handouts, food, hostel data, rent, and a friend you promised ₦15,000 “once alert drops.” By the time funds arrive, the promise slips your mind and the money gets spent elsewhere.',
        context: 'Repay Tunde ₦15,000 · Handouts · Data & groceries',
      },
      {
        title: 'Repeating weekly bills, allowances, and team payroll by hand.',
        body: 'Paying a small team every Friday, splitting group bills, or sending family upkeep means repeating the exact same manual transfers week after week—inviting late payouts and copy-paste mistakes.',
        context: 'Friday payroll · Recurring bills · Manual repeats',
      },
    ],
  },
  {
    id: 'markets',
    index: '03',
    kicker: 'Blind Bets & Slow Clicks',
    heading: 'Placing bets without research—or losing to slow fingers and gas.',
    items: [
      {
        title: 'Jumping into tokens or bets without deep research first.',
        body: 'Because the clock is always ticking, most people buy or place a bet off hype alone—never checking liquidity depth, perp funding rates, token risks, or breaking news until after the loss hits.',
        context: '0 deep research · Hype entry · Hidden risk',
      },
      {
        title: '3 AM WAT moves, fat-finger clicks, and bloated 4-hop DEX gas.',
        body: 'Markets move while Nigeria sleeps. Trying to click fast under volatility invites late entries and fat-finger mistakes—while default 4-hop pools quietly burn extra gas and fees on every swap.',
        context: '03:14 AM WAT · Fat-finger risk · 4-hop gas bleed',
      },
    ],
  },
  {
    id: 'custody',
    index: '04',
    kicker: 'Custody & Control',
    heading: 'Why people are afraid to let tools touch their money.',
    items: [
      {
        title: 'Automated bots demand full access to your entire wallet.',
        body: 'Most trading bots take an unrestricted private key with zero spending cap. One bug, exploit, or bad prompt can drain everything you saved instead of staying inside a fixed budget.',
        context: 'No spend cap · Full wallet exposure',
      },
      {
        title: 'Lose 12 words on paper, lose everything forever.',
        body: 'Changing phones, clearing browser storage, or misplacing a written recovery note permanently locks everyday people out of their own funds.',
        context: '12-word paper seed · Single point of failure',
      },
    ],
  },
];

export default function HomeLandingView() {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [userPicked, setUserPicked] = useState(false);
  const [pulseSeq, setPulseSeq] = useState(0);
  const [revealArmed, setRevealArmed] = useState(false);
  const [activeChapterId, setActiveChapterId] = useState<string>('');
  const mainRef = useRef<HTMLElement | null>(null);
  const heroRef = useRef<HTMLElement | null>(null);

  const safeIdx = selectedIdx % SUPPORTED_ASSETS.length;
  const activeAsset = SUPPORTED_ASSETS[safeIdx] || SUPPORTED_ASSETS[0]!;

  useEffect(() => {
    if (userPicked) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => {
      setSelectedIdx((prev) => (prev + 1) % SUPPORTED_ASSETS.length);
    }, 2400);
    return () => window.clearInterval(id);
  }, [userPicked]);

  useEffect(() => {
    const root = mainRef.current;
    if (!root) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    setRevealArmed(true);
    const items = Array.from(root.querySelectorAll<HTMLElement>('[data-iws-reveal]'));
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.setAttribute('data-visible', 'true');
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }
    );
    items.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  // Track active editorial chapter (matching /doc active kicker accent) and toggle frosted glass
  // directly on each sticky chapter heading rail once it latches at top: 0 (zero React re-renders).
  useEffect(() => {
    const root = mainRef.current;
    if (!root) return;
    const chapters = Array.from(root.querySelectorAll<HTMLElement>('.iws-chapter[id]'));
    if (chapters.length === 0) return;

    let rafId = 0;
    const syncActiveChapter = () => {
      rafId = 0;
      const anchorLine = Math.min(260, (window.innerHeight || 800) * 0.34);
      let currentId = '';
      for (let i = 0; i < chapters.length; i += 1) {
        const ch = chapters[i]!;
        const rect = ch.getBoundingClientRect();
        if (rect.top <= anchorLine && rect.bottom > 80) {
          currentId = ch.id;
        }
        const rail = ch.querySelector<HTMLElement>('.iws-chapter-rail');
        if (rail) {
          const padTop = Number.parseFloat(window.getComputedStyle(ch).paddingTop) || 0;
          const naturalRailTop = rect.top + padTop;
          const nextStuck = naturalRailTop <= -1 && rect.bottom > 4 ? 'true' : 'false';
          if (rail.getAttribute('data-stuck') !== nextStuck) {
            rail.setAttribute('data-stuck', nextStuck);
          }
        }
      }
      setActiveChapterId((prev) => (prev === currentId ? prev : currentId));
    };

    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(syncActiveChapter);
    };

    syncActiveChapter();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  // Apple HIG scroll choreography: keep the hero & ticker dock crisp while onscreen,
  // then softly lift and dissolve only as the ticker dock itself exits the top edge
  // (preventing any premature blank gap above Chapter 01 during scroll).
  useEffect(() => {
    const heroEl = heroRef.current;
    if (!heroEl) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    let rafId = 0;
    const applyHeroExit = () => {
      rafId = 0;
      const y = window.scrollY || 0;
      const parentTop =
        heroEl.offsetParent instanceof HTMLElement ? heroEl.offsetParent.offsetTop : 0;
      const layoutBottom = parentTop + heroEl.offsetTop + heroEl.offsetHeight - y;
      const fadeZone = 160;

      if (layoutBottom >= fadeZone) {
        heroEl.style.opacity = '';
        heroEl.style.transform = '';
        heroEl.style.filter = '';
        heroEl.style.pointerEvents = '';
        return;
      }

      const rawP = Math.min(1, Math.max(0, 1 - layoutBottom / fadeZone));
      // Smooth Apple cubic ease
      const eased = rawP * rawP * (3 - 2 * rawP);
      const opacity = Math.max(0, 1 - eased);
      const liftY = -(eased * 14);
      const scale = 1 - eased * 0.02;
      const blurPx = eased * 4;

      heroEl.style.opacity = opacity.toFixed(3);
      heroEl.style.transform = `translate3d(0, ${liftY.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
      heroEl.style.filter = blurPx > 0.15 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
      heroEl.style.pointerEvents = opacity < 0.08 ? 'none' : '';
    };

    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(applyHeroExit);
    };

    applyHeroExit();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      heroEl.style.opacity = '';
      heroEl.style.transform = '';
      heroEl.style.filter = '';
      heroEl.style.pointerEvents = '';
    };
  }, []);

  return (
    <div className="iws-root">
      <style>{`
        .iws-root,
        .iws-root *,
        .iws-root *::before,
        .iws-root *::after {
          box-sizing: border-box;
        }
        .iws-root {
          --iws-bg: var(--hig-bg, #000000);
          --iws-surface: var(--hig-glass-material, rgba(28, 28, 30, 0.78));
          --iws-surface-solid: var(--hig-surface, #1c1c1e);
          --iws-surface-hover: var(--hig-fill-secondary, rgba(118, 118, 128, 0.24));
          --iws-border: var(--hig-separator, rgba(84, 84, 88, 0.48));
          --iws-border-hi: var(--hig-separator-opaque, #38383a);
          --iws-text: var(--hig-label, #f5f5f7);
          --iws-muted: var(--hig-label-secondary, #a1a1a6);
          --iws-subtle: var(--hig-label-tertiary, #8e8e93);
          --iws-accent: var(--hig-tint, #18181b);
          --iws-accent-fg: var(--hig-tint-fg, #ffffff);
          --iws-accent-soft: var(--hig-tint-soft, rgba(24, 24, 27, 0.08));
          --iws-accent-border: var(--hig-tint-border, rgba(24, 24, 27, 0.24));
          --iws-ngn: var(--hig-green, #30d158);
          --iws-ngn-soft: var(--hig-green-soft, rgba(48, 209, 88, 0.15));
          --iws-h1-grad: linear-gradient(180deg, #ffffff 30%, #d1d1d6 100%);

          min-height: 100vh;
          background: var(--iws-bg);
          color: var(--iws-text);
          font-family: var(--iw-font-sans);
          -webkit-font-smoothing: antialiased;
          position: relative;
          overflow-x: clip;
        }
        html[data-theme="light"] .iws-root {
          --iws-h1-grad: linear-gradient(180deg, #1d1d1f 35%, #424245 100%);
        }

        /* 5 DISTINCT APPLE HIG SECTION ENTRANCE CHOREOGRAPHIES */
        .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-chapter-bar,
        .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-reveal-visual,
        .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-item,
        .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-closing-h2,
        .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-closing-sub,
        .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-closing-actions {
          opacity: 0;
          will-change: transform, opacity, filter, clip-path;
        }

        /* 01 · Hands-Full: Directional Curtain Glide + Split-Slide Columns */
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-chapter-bar {
          transform: translate3d(-34px, 0, 0);
          clip-path: inset(0 22% 0 0);
          transition:
            opacity 0.62s cubic-bezier(0.22, 1, 0.36, 1),
            transform 0.72s cubic-bezier(0.22, 1, 0.36, 1),
            clip-path 0.78s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-reveal-visual {
          transform: translate3d(0, 22px, 0);
          transition:
            opacity 0.6s cubic-bezier(0.22, 1, 0.36, 1) 110ms,
            transform 0.7s cubic-bezier(0.22, 1, 0.36, 1) 110ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-item:nth-child(1) {
          transform: translate3d(-28px, 8px, 0);
          transition:
            opacity 0.64s cubic-bezier(0.22, 1, 0.36, 1) 180ms,
            transform 0.74s cubic-bezier(0.22, 1, 0.36, 1) 180ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-item:nth-child(2) {
          transform: translate3d(28px, 8px, 0);
          transition:
            opacity 0.64s cubic-bezier(0.22, 1, 0.36, 1) 270ms,
            transform 0.74s cubic-bezier(0.22, 1, 0.36, 1) 270ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"][data-visible="true"] .iws-chapter-bar,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"][data-visible="true"] .iws-reveal-visual,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"][data-visible="true"] .iws-item {
          opacity: 1;
          transform: translate3d(0, 0, 0);
          clip-path: inset(0 0 0 0);
        }

        /* 02 · Debts & Payroll: Apple Depth-of-Field Rack Focus */
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"] .iws-chapter-bar {
          transform: translate3d(0, 20px, 0) scale(0.95);
          filter: blur(8px);
          transition:
            opacity 0.68s cubic-bezier(0.25, 0.1, 0.25, 1),
            transform 0.78s cubic-bezier(0.16, 1, 0.3, 1),
            filter 0.72s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"] .iws-reveal-visual {
          transform: translate3d(0, 26px, 0) scale(0.93);
          filter: blur(10px);
          transition:
            opacity 0.7s cubic-bezier(0.25, 0.1, 0.25, 1) 120ms,
            transform 0.82s cubic-bezier(0.16, 1, 0.3, 1) 120ms,
            filter 0.76s cubic-bezier(0.16, 1, 0.3, 1) 120ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"] .iws-item:nth-child(1) {
          transform: translate3d(0, 22px, 0) scale(0.94);
          filter: blur(8px);
          transition:
            opacity 0.66s ease 210ms,
            transform 0.76s cubic-bezier(0.16, 1, 0.3, 1) 210ms,
            filter 0.7s ease 210ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"] .iws-item:nth-child(2) {
          transform: translate3d(0, 22px, 0) scale(0.94);
          filter: blur(8px);
          transition:
            opacity 0.66s ease 300ms,
            transform 0.76s cubic-bezier(0.16, 1, 0.3, 1) 300ms,
            filter 0.7s ease 300ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"][data-visible="true"] .iws-chapter-bar,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"][data-visible="true"] .iws-reveal-visual,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="depth-focus"][data-visible="true"] .iws-item {
          opacity: 1;
          transform: translate3d(0, 0, 0) scale(1);
          filter: blur(0px);
        }

        /* 03 · Research & Markets: Spring-Overshoot Kinetic Breakout Rise */
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"] .iws-chapter-bar {
          transform: translate3d(0, 42px, 0);
          transition:
            opacity 0.5s ease,
            transform 0.68s cubic-bezier(0.16, 1.12, 0.3, 1);
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"] .iws-reveal-visual {
          transform-origin: bottom center;
          transform: translate3d(0, 52px, 0) scaleY(0.9);
          transition:
            opacity 0.52s ease 90ms,
            transform 0.74s cubic-bezier(0.16, 1.12, 0.3, 1) 90ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"] .iws-item:nth-child(1) {
          transform: translate3d(0, 44px, 0);
          transition:
            opacity 0.5s ease 170ms,
            transform 0.68s cubic-bezier(0.16, 1.12, 0.3, 1) 170ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"] .iws-item:nth-child(2) {
          transform: translate3d(0, 44px, 0);
          transition:
            opacity 0.5s ease 250ms,
            transform 0.68s cubic-bezier(0.16, 1.12, 0.3, 1) 250ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"][data-visible="true"] .iws-chapter-bar,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"][data-visible="true"] .iws-reveal-visual,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="kinetic-rise"][data-visible="true"] .iws-item {
          opacity: 1;
          transform: translate3d(0, 0, 0) scaleY(1);
        }

        /* 04 · Trust & Custody: 3D Architectural Vault Hinge Unfold */
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"] .iws-chapter-bar {
          transform-origin: top center;
          transform: perspective(1100px) rotateX(12deg) translate3d(0, 24px, 0);
          transition:
            opacity 0.68s ease,
            transform 0.84s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"] .iws-reveal-visual {
          transform-origin: top center;
          transform: perspective(1100px) rotateX(10deg) translate3d(0, 30px, 0);
          transition:
            opacity 0.7s ease 130ms,
            transform 0.86s cubic-bezier(0.22, 1, 0.36, 1) 130ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"] .iws-item:nth-child(1) {
          transform-origin: top left;
          transform: perspective(1100px) rotateX(9deg) translate3d(0, 26px, 0);
          transition:
            opacity 0.66s ease 220ms,
            transform 0.82s cubic-bezier(0.22, 1, 0.36, 1) 220ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"] .iws-item:nth-child(2) {
          transform-origin: top right;
          transform: perspective(1100px) rotateX(9deg) translate3d(0, 26px, 0);
          transition:
            opacity 0.66s ease 310ms,
            transform 0.82s cubic-bezier(0.22, 1, 0.36, 1) 310ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"][data-visible="true"] .iws-chapter-bar,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"][data-visible="true"] .iws-reveal-visual,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="vault-hinge"][data-visible="true"] .iws-item {
          opacity: 1;
          transform: perspective(1100px) rotateX(0deg) translate3d(0, 0, 0);
        }

        /* Closing CTA: Centered Keynote Spotlight Bloom */
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="spotlight-bloom"] .iws-closing-h2 {
          transform: translate3d(0, 24px, 0) scale(0.93);
          filter: blur(6px);
          transition:
            opacity 0.72s ease,
            transform 0.84s cubic-bezier(0.16, 1, 0.3, 1),
            filter 0.72s ease;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="spotlight-bloom"] .iws-closing-sub {
          transform: translate3d(0, 18px, 0);
          transition:
            opacity 0.64s ease 140ms,
            transform 0.72s cubic-bezier(0.16, 1, 0.3, 1) 140ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="spotlight-bloom"] .iws-closing-actions {
          transform: translate3d(0, 20px, 0) scale(0.94);
          transition:
            opacity 0.62s ease 250ms,
            transform 0.74s cubic-bezier(0.16, 1.12, 0.3, 1) 250ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="spotlight-bloom"][data-visible="true"] .iws-closing-h2,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="spotlight-bloom"][data-visible="true"] .iws-closing-sub,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="spotlight-bloom"][data-visible="true"] .iws-closing-actions {
          opacity: 1;
          transform: translate3d(0, 0, 0) scale(1);
          filter: blur(0px);
        }

        @media (prefers-reduced-motion: reduce) {
          .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-chapter-bar,
          .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-reveal-visual,
          .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-item,
          .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-closing-h2,
          .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-closing-sub,
          .iws-main[data-reveal-armed="true"] [data-iws-reveal] .iws-closing-actions {
            opacity: 1 !important;
            transform: none !important;
            filter: none !important;
            clip-path: none !important;
            transition: none !important;
          }
        }

        /* Minimal Top-Left Brand Mark (Sidebar handles navigation) */
        .iws-top-mark {
          position: relative;
          z-index: 10;
          max-width: 1040px;
          margin: 0 auto;
          padding: calc(22px + env(safe-area-inset-top, 0px)) 24px 0;
        }
        .iws-brand {
          display: inline-flex;
          align-items: center;
          gap: 9px;
          text-decoration: none;
          color: var(--iws-text);
          font-size: 15px;
          font-weight: 600;
          letter-spacing: -0.025em;
        }

        .iws-main {
          position: relative;
          z-index: 2;
          max-width: 1040px;
          margin: 0 auto;
          padding: 0 24px;
        }

        /* FULL-SCREEN APPLE HIG HERO BANNER — fills first viewport with centered headline + wave and bottom-docked ticker */
        .iws-hero {
          min-height: calc(100svh - 48px);
          padding: 0 0 clamp(18px, 2.6vh, 28px);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: space-between;
          text-align: center;
          transform-origin: center top;
          will-change: transform, opacity, filter;
        }
        /* Vertically centered stage inside the banner so headline, subcopy, and orbital wave sit dead-center on the screen */
        .iws-hero-stage {
          width: 100%;
          flex: 1 1 auto;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: clamp(16px, 2.8vh, 30px);
          padding: clamp(16px, 3vh, 32px) 0;
        }
        .iws-hero-copy {
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        /* Measured orbital wave pocket paired directly with the centered headline inside the banner stage */
        .iws-wave-pocket {
          width: 100%;
          height: clamp(228px, 35vh, 365px);
          flex-shrink: 0;
          pointer-events: none;
        }
        .iws-eyebrow {
          font-family: var(--iw-font-mono);
          font-size: 11px;
          font-weight: 500;
          letter-spacing: 0.1em;
          text-transform: uppercase;
          color: var(--iws-muted);
          margin: 0 0 12px;
        }
        .iws-h1 {
          margin: 0 0 12px;
          font-size: clamp(34px, 5.2vw, 62px);
          font-weight: 650;
          line-height: 1.04;
          letter-spacing: -0.045em;
          background: var(--iws-h1-grad);
          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
          max-width: 780px;
        }
        .iws-hero-sub {
          margin: 0;
          font-size: clamp(14.5px, 1.65vw, 17.5px);
          font-weight: 450;
          color: var(--iws-muted);
          letter-spacing: -0.012em;
          max-width: 610px;
          line-height: 1.48;
        }

        /* APPLE HIG FROSTED GLASS ASSET DOCK — cleanly at the base of the first screen below the wave */
        .iws-ticker-bar {
          width: 100%;
          border-radius: var(--hig-radius-lg, 20px);
          border: 1px solid var(--iws-border);
          background: var(--iws-surface);
          backdrop-filter: saturate(180%) blur(24px);
          -webkit-backdrop-filter: saturate(180%) blur(24px);
          box-shadow: var(--hig-shadow-md);
          padding: 14px 18px 16px;
          display: flex;
          flex-direction: column;
          gap: 11px;
          text-align: left;
        }
        .iws-ticker-live {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px;
          font-size: 13px;
          font-variant-numeric: tabular-nums;
        }
        .iws-ticker-pair {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
          animation: iwsSlotIn 0.32s var(--hig-ease, cubic-bezier(0.25, 0.1, 0.25, 1));
        }
        @keyframes iwsSlotIn {
          from { opacity: 0.35; transform: translate3d(0, 3px, 0); }
          to { opacity: 1; transform: translate3d(0, 0, 0); }
        }
        .iws-ticker-rail {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }
        .iws-rail-btn {
          appearance: none;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          min-height: 30px;
          background: var(--hig-fill-tertiary);
          border: 1px solid transparent;
          border-radius: var(--hig-radius-pill, 9999px);
          color: var(--iws-muted);
          font-family: var(--iw-font-sans);
          font-size: 12px;
          font-weight: 500;
          letter-spacing: -0.01em;
          padding: 4px 10px;
          cursor: pointer;
          transition:
            transform 0.14s var(--hig-ease),
            border-color 0.16s ease,
            color 0.16s ease,
            background-color 0.16s ease;
        }
        .iws-rail-btn:hover {
          background: var(--iws-surface-hover);
          color: var(--iws-text);
        }
        .iws-rail-btn:active {
          transform: scale(0.96);
        }
        .iws-rail-btn[data-active="true"] {
          background: var(--iws-accent-soft);
          border-color: var(--iws-accent-border);
          color: var(--iws-text);
          font-weight: 600;
        }
        .iws-rail-btn[data-ngn="true"][data-active="true"] {
          background: var(--iws-ngn-soft);
          border-color: var(--hig-green-border);
          color: var(--iws-ngn);
        }

        /* STICKY-HEADING FULL-WIDTH EDITORIAL PROBLEM CHAPTERS
           Content renders full-width (wide visual strip + 2-column side-by-side items),
           while each chapter heading hangs cleanly at the top edge until the next chapter pushes it up. */
        .iws-chapter {
          position: relative;
          scroll-margin-top: 12px;
          padding: clamp(44px, 6.5vh, 72px) 0 clamp(24px, 4vh, 44px);
        }
        .iws-chapter[data-first-chapter="true"] {
          margin-top: clamp(12px, 2vh, 22px);
          padding-top: clamp(20px, 3vh, 34px);
        }
        /* Sticky outer rail has NO transform/clip-path so native browser position:sticky hangs rock-solid */
        .iws-chapter-rail {
          position: sticky;
          top: 0;
          z-index: 20;
          margin: 0 -24px 20px;
          /* Reserve right clearance so the hanging heading never collides with the top-right nav pill */
          padding: calc(18px + env(safe-area-inset-top, 0px)) 340px 18px 24px;
          background: transparent;
          transition:
            background-color 0.24s cubic-bezier(0.22, 1, 0.36, 1),
            backdrop-filter 0.24s ease;
        }
        .iws-chapter-rail::before {
          content: '';
          position: absolute;
          top: 0;
          left: 24px;
          right: 24px;
          height: 1px;
          background: var(--iws-border-hi);
          opacity: 1;
          transition: opacity 0.22s ease;
          pointer-events: none;
        }
        .iws-chapter-rail::after {
          content: '';
          position: absolute;
          bottom: 0;
          left: 24px;
          right: 24px;
          height: 1px;
          background: var(--iws-border);
          opacity: 0;
          transition: opacity 0.24s ease;
          pointer-events: none;
        }
        .iws-chapter-rail[data-stuck="true"] {
          background: var(--iws-surface);
          background: color-mix(in srgb, var(--iws-bg) 86%, transparent);
          backdrop-filter: saturate(180%) blur(20px);
          -webkit-backdrop-filter: saturate(180%) blur(20px);
        }
        .iws-chapter-rail[data-stuck="true"]::before {
          opacity: 0;
        }
        .iws-chapter-rail[data-stuck="true"]::after {
          opacity: 1;
        }
        .iws-chapter-bar {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .iws-chapter-meta {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          font-family: var(--iw-font-mono);
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--iws-subtle);
          transition: color 0.35s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .iws-chapter-meta::before {
          content: '';
          width: 0;
          height: 1.5px;
          background: var(--iws-accent);
          opacity: 0;
          transition: width 0.45s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.35s ease;
        }
        .iws-chapter[data-active="true"] .iws-chapter-meta {
          color: var(--iws-accent);
        }
        .iws-chapter[data-active="true"] .iws-chapter-meta::before {
          width: 14px;
          opacity: 1;
        }
        .iws-h2 {
          margin: 0;
          font-size: clamp(24px, 3.4vw, 38px);
          font-weight: 600;
          letter-spacing: -0.035em;
          line-height: 1.1;
          color: var(--iws-text);
          max-width: 720px;
        }
        .iws-chapter-body {
          position: relative;
          z-index: 1;
          display: flex;
          flex-direction: column;
          min-width: 0;
        }
        .iws-grid-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: clamp(28px, 4vw, 52px);
        }
        /* Minimalist Open Hairline Scroll-Driven Graphs (zero boxed cards) */
        .iws-graph-strip {
          margin-bottom: 32px;
          padding: 18px 0 22px;
          border-top: 1px solid var(--iws-border);
          border-bottom: 1px solid var(--iws-border);
          background: transparent;
          display: flex;
          flex-direction: column;
        }
        .iws-graph-split {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: clamp(24px, 3.5vw, 44px);
          margin-bottom: 32px;
        }
        .iws-graph-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px;
          margin-bottom: 16px;
          font-family: var(--iw-font-mono);
          font-size: 11.5px;
        }
        .iws-graph-endpoint {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          color: var(--iws-text);
        }
        .iws-graph-kicker {
          font-size: 10px;
          font-weight: 600;
          letter-spacing: 0.08em;
          color: var(--iws-subtle);
        }
        .iws-graph-metrics {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          color: var(--iws-muted);
          font-size: 11px;
        }
        .iws-graph-sep {
          opacity: 0.45;
        }
        .iws-rail-track {
          position: relative;
          height: 3px;
          border-radius: 9999px;
          width: 100%;
          background: var(--hig-fill-secondary);
          margin: 18px 0 26px;
        }
        .iws-rail-fill {
          position: absolute;
          inset: 0;
          border-radius: 9999px;
          background: linear-gradient(90deg, var(--iws-ngn), var(--iws-accent));
          transform-origin: left center;
          will-change: transform;
        }
        .iws-rail-convoy {
          position: absolute;
          top: 50%;
          transform: translate(-50%, -50%);
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 8px;
          border-radius: 9999px;
          background: var(--iws-surface-solid);
          border: 1px solid var(--iws-border);
          box-shadow: var(--hig-shadow-sm);
          will-change: left;
        }
        .iws-rail-token {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border-radius: 50%;
        }
        .iws-step-row {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 12px;
        }
        .iws-step-node {
          display: flex;
          align-items: center;
          gap: 7px;
          padding: 10px 0 6px;
          border-top: 1.5px solid var(--iws-border);
          font-size: 12px;
          font-weight: 500;
          font-variant-numeric: tabular-nums;
          color: var(--iws-subtle);
          transition: border-color 0.25s var(--hig-ease), color 0.25s var(--hig-ease);
        }
        .iws-step-node[data-active="true"] {
          border-top-color: var(--iws-accent);
          color: var(--iws-text);
        }
        .iws-step-code {
          font-family: var(--iw-font-mono);
          font-size: 10.5px;
          font-weight: 700;
          color: var(--iws-accent);
        }
        .iws-bar-meta {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 6px;
          font-size: 12px;
          font-variant-numeric: tabular-nums;
          color: var(--iws-muted);
        }
        .iws-bar-track {
          position: relative;
          height: 6px;
          border-radius: 9999px;
          background: var(--hig-fill-secondary);
          overflow: hidden;
        }
        .iws-bar-fill {
          position: absolute;
          inset: 0;
          border-radius: 9999px;
          transform-origin: left center;
          will-change: transform;
        }
        .iws-bar-fill[data-tone="accent"] {
          background: linear-gradient(90deg, var(--iws-accent), #ff7e5c);
        }
        .iws-bar-fill[data-tone="muted"] {
          background: var(--iws-subtle);
        }
        .iws-seed-grid {
          display: grid;
          grid-template-columns: repeat(6, minmax(0, 1fr));
          gap: 8px;
        }
        .iws-seed-slot {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 30px;
          border-radius: 8px;
          border: 1px solid var(--iws-border);
          background: var(--hig-fill-tertiary);
          font-family: var(--iw-font-mono);
          font-size: 11px;
          font-variant-numeric: tabular-nums;
          color: var(--iws-muted);
          transition: border-color 0.2s ease, color 0.2s ease, background-color 0.2s ease;
        }
        .iws-seed-slot[data-missing="true"] {
          border-color: var(--iws-accent-border);
          background: var(--iws-accent-soft);
          color: var(--iws-accent);
        }
        .iws-item {
          padding: 4px 0 8px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 16px;
        }
        .iws-card-title {
          margin: 0 0 10px;
          font-size: 20px;
          font-weight: 600;
          letter-spacing: -0.024em;
          line-height: 1.26;
          color: var(--iws-text);
        }
        .iws-card-body {
          margin: 0;
          font-size: 15.5px;
          line-height: 1.62;
          color: var(--iws-muted);
        }
        .iws-card-context {
          font-size: 12px;
          font-weight: 500;
          color: var(--iws-subtle);
          padding-top: 12px;
          border-top: 1px solid var(--iws-border);
        }

        /* APPLE HIG CLOSING CALLOUT — generous negative space, 48px pill CTAs */
        .iws-closing {
          margin: clamp(80px, 11vh, 128px) 0 clamp(68px, 9vh, 96px);
          padding: clamp(48px, 7vw, 76px) 0 12px;
          border-top: 1px solid var(--iws-border);
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 16px;
        }
        .iws-closing-h2 {
          margin: 0;
          font-size: clamp(28px, 4.4vw, 46px);
          font-weight: 650;
          letter-spacing: -0.034em;
          line-height: 1.08;
          color: var(--iws-text);
          max-width: 680px;
        }
        .iws-closing-sub {
          margin: 0;
          font-size: 16px;
          color: var(--iws-muted);
          max-width: 560px;
          line-height: 1.52;
        }
        .iws-closing-actions {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 12px;
          flex-wrap: wrap;
          margin-top: 8px;
        }
        .iws-btn-primary {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 48px;
          padding: 0 26px;
          border-radius: var(--hig-radius-pill, 9999px);
          background: var(--iws-accent);
          border: 1px solid transparent;
          color: var(--iws-accent-fg);
          text-decoration: none;
          font-size: 15px;
          font-weight: 600;
          letter-spacing: -0.012em;
          box-shadow: var(--hig-tint-shadow, 0 4px 16px rgba(15, 23, 42, 0.16));
          transition: transform 0.14s var(--hig-ease), filter 0.16s ease;
        }
        .iws-btn-primary:hover {
          filter: brightness(1.06);
        }
        .iws-btn-primary:active {
          transform: scale(0.975);
        }
        .iws-btn-ghost {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 48px;
          padding: 0 24px;
          border-radius: var(--hig-radius-pill, 9999px);
          border: 1px solid var(--iws-border-hi);
          background: var(--hig-fill-tertiary);
          color: var(--iws-text);
          text-decoration: none;
          font-size: 15px;
          font-weight: 550;
          letter-spacing: -0.012em;
          transition: transform 0.14s var(--hig-ease), background-color 0.16s ease, border-color 0.16s ease;
        }
        .iws-btn-ghost:hover {
          background: var(--iws-surface-hover);
          border-color: var(--iws-border-hi);
        }
        .iws-btn-ghost:active {
          transform: scale(0.975);
        }

        @media (max-width: 900px) {
          .iws-chapter-rail {
            padding-right: 320px;
          }
          .iws-h2 {
            font-size: clamp(22px, 3vw, 30px);
            line-height: 1.14;
          }
        }
        @media (max-width: 720px) {
          .iws-grid-2,
          .iws-graph-split {
            grid-template-columns: 1fr;
          }
          .iws-chapter {
            padding: 36px 0 24px;
            scroll-margin-top: 8px;
          }
          .iws-chapter-rail {
            margin: 0 -16px 14px;
            /* Reserve right clearance so sticky mobile headings never collide with the top-right nav controls */
            padding: calc(12px + env(safe-area-inset-top, 0px)) 124px 12px 16px;
          }
          .iws-chapter-rail::before,
          .iws-chapter-rail::after {
            left: 16px;
            right: 16px;
          }
          .iws-h2 {
            font-size: clamp(19px, 5vw, 26px);
            line-height: 1.16;
          }
          .iws-step-row {
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 8px;
          }
          .iws-top-mark {
            padding: calc(18px + env(safe-area-inset-top, 0px)) 16px 0;
          }
          .iws-main {
            padding: 0 16px;
          }
          .iws-hero {
            min-height: calc(100svh - 48px);
            padding: 0 0 calc(16px + env(safe-area-inset-bottom, 0px));
          }
          .iws-hero-stage {
            gap: 12px;
            padding: 10px 0 6px;
          }
          .iws-eyebrow {
            font-size: 10px;
            letter-spacing: 0.08em;
            margin-bottom: 8px;
          }
          .iws-h1 {
            font-size: clamp(28px, 7.6vw, 40px);
            line-height: 1.06;
            margin-bottom: 10px;
          }
          .iws-hero-sub {
            font-size: 14px;
            line-height: 1.44;
          }
          .iws-wave-pocket {
            height: clamp(160px, 26vh, 224px);
          }
          .iws-ticker-bar {
            padding: 11px 13px 12px;
            gap: 9px;
            border-radius: 16px;
          }
          .iws-ticker-live {
            font-size: 12px;
            gap: 6px;
          }
          .iws-ticker-rail {
            flex-wrap: nowrap;
            overflow-x: auto;
            -webkit-overflow-scrolling: touch;
            scrollbar-width: none;
            -ms-overflow-style: none;
            padding-bottom: 2px;
          }
          .iws-ticker-rail::-webkit-scrollbar {
            display: none;
          }
          .iws-rail-btn {
            flex-shrink: 0;
            min-height: 32px;
            padding: 4px 10px;
            font-size: 11.5px;
          }
          .iws-chapter[data-first-chapter="true"] {
            margin-top: 6px;
            padding-top: 18px;
          }
          .iws-graph-strip {
            margin-bottom: 18px;
            padding: 14px 0 16px;
          }
          .iws-graph-top {
            font-size: 10.5px;
            gap: 6px;
          }
          .iws-rail-convoy {
            gap: 3px;
            padding: 3px 6px;
            max-width: calc(100% - 16px);
          }
          .iws-item {
            padding: 4px 0 8px;
          }
          .iws-card-title {
            font-size: 18px;
          }
          .iws-card-body {
            font-size: 14.5px;
          }
          .iws-closing {
            margin: 56px 0 48px;
            padding: 36px 0 8px;
          }
          .iws-closing-actions {
            width: 100%;
          }
          .iws-btn-primary,
          .iws-btn-ghost {
            flex: 1 1 140px;
          }
        }
        @media (max-width: 520px) {
          .iws-seed-grid {
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 6px;
          }
        }
      `}</style>

      {/* Legible Rust/WASM Bidirectional Sand-Timer Wave — Mobile-Responsive Pushing Mascots */}
      <RustHorizonCanvas key="chains-v21-mobile-responsive" mode={0} pulseSeq={pulseSeq} />

      {/* Consistent Right-Edge Sidebar Navigation */}
      <LiquidCurveNav context="home" />

      {/* Minimal Top-Left Brand Mark */}
      <div className="iws-top-mark">
        <Link href="/" className="iws-brand">
          <IWalletLogo variant="mark" size={18} title="iWallet" />
          <span>iWallet</span>
        </Link>
      </div>

      <main
        ref={mainRef}
        className="iws-main"
        data-reveal-armed={revealArmed ? 'true' : undefined}
      >
        {/* FULL-SCREEN BANNER HERO — centered headline + wave stage, bottom-anchored ticker dock */}
        <section ref={heroRef} className="iws-hero" data-iws-hero="" aria-label="Overview">
          <div className="iws-hero-stage">
            <div className="iws-hero-copy">
              <p className="iws-eyebrow">Nigeria First · Hands-Free · ₦ NGN · Stellar · Sui</p>
              <h1 className="iws-h1">Your hands are full. Your money shouldn’t stop.</h1>
              <p className="iws-hero-sub">
                Driving in traffic, riding a bike, cooking, or in the shower—you can’t tap through
                bank apps, P2P chats, bridges, or market charts while life is moving.
              </p>
            </div>

            <div className="iws-wave-pocket" data-iws-wave-pocket="" aria-hidden="true" />
          </div>

          <div className="iws-ticker-bar" aria-live="polite">
            <div className="iws-ticker-live">
              <div key={activeAsset.id} className="iws-ticker-pair">
                <span style={{ color: 'var(--iws-subtle)' }}>HAVE</span>
                <strong style={{ color: 'var(--iws-text)' }}>{activeAsset.have}</strong>
                <span style={{ color: 'var(--iws-accent)' }}>→</span>
                <span style={{ color: 'var(--iws-subtle)' }}>NEED</span>
                <strong style={{ color: 'var(--iws-ngn)' }}>{activeAsset.need}</strong>
              </div>
              <span style={{ color: 'var(--iws-muted)' }}>{activeAsset.friction}</span>
            </div>

            <div
              className="iws-ticker-rail"
              aria-label="Naira and supported blockchains"
            >
              {SUPPORTED_ASSETS.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  className="iws-rail-btn"
                  data-ngn={item.chain === 'Nigeria' ? 'true' : 'false'}
                  data-active={idx === safeIdx ? 'true' : 'false'}
                  onClick={() => {
                    setUserPicked(true);
                    setSelectedIdx(idx);
                    setPulseSeq((n) => n + 1);
                  }}
                >
                  <TokenLogo token={item.logoId} size={15} />
                  <span>{item.symbol}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* FOUR EDITORIAL PROBLEM CHAPTERS — full-width visual & 2-col content with sticky top heading bar */}
        {CHAPTERS.map((chapter, chapterIdx) => {
          const revealKind =
            chapter.id === 'problems'
              ? 'curtain-glide'
              : chapter.id === 'chains'
                ? 'depth-focus'
                : chapter.id === 'markets'
                  ? 'kinetic-rise'
                  : 'vault-hinge';
          return (
            <section
              key={chapter.id}
              id={chapter.id}
              className="iws-chapter"
              data-first-chapter={chapterIdx === 0 ? 'true' : undefined}
              data-active={activeChapterId === chapter.id ? 'true' : undefined}
              aria-label={chapter.kicker}
              data-iws-reveal=""
              data-reveal-kind={revealKind}
            >
              <div className="iws-chapter-rail">
                <div className="iws-chapter-bar">
                  <div className="iws-chapter-meta">
                    <span>{chapter.index}</span>
                    <span>·</span>
                    <span>{chapter.kicker}</span>
                  </div>
                  <h2 className="iws-h2">{chapter.heading}</h2>
                </div>
              </div>

              <div className="iws-chapter-body">
                <div className="iws-reveal-visual">
                  {chapter.id === 'problems' && (
                    <ScrollHandsBusyVisual
                      fromLabel={activeAsset.have}
                      toLabel={activeAsset.need}
                    />
                  )}
                  {chapter.id === 'chains' && <ScrollScheduleMemoryVisual />}
                  {chapter.id === 'markets' && <ScrollMarketSpeedVisual />}
                  {chapter.id === 'custody' && <ScrollCustodyVisual />}
                </div>

                <div className="iws-grid-2">
                  {chapter.items.map((item) => (
                    <article key={item.title} className="iws-item">
                      <div>
                        <h3 className="iws-card-title">{item.title}</h3>
                        <p className="iws-card-body">{item.body}</p>
                      </div>
                      <span className="iws-card-context">{item.context}</span>
                    </article>
                  ))}
                </div>
              </div>
            </section>
          );
        })}

        {/* SINGLE CALM CLOSING CTA — centered keynote spotlight bloom */}
        <section
          className="iws-closing"
          aria-label="Get started"
          data-iws-reveal=""
          data-reveal-kind="spotlight-bloom"
        >
          <h2 className="iws-closing-h2">
            Just talk—and let your money move while life moves.
          </h2>
          <p className="iws-closing-sub">
            Sign in with Google or any personal email to get started.
          </p>
          <div className="iws-closing-actions">
            <Link href="/login" className="iws-btn-primary">
              Get Started →
            </Link>
            <Link href="/doc" className="iws-btn-ghost">
              Read Docs
            </Link>
          </div>
        </section>
      </main>

      <SiteFooter activePath="home" />
    </div>
  );
}
