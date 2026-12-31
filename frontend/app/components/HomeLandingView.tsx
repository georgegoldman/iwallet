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

const HERO_EYEBROW_WORDS = ['Nigeria', 'First', '·', 'Hands-Free', '·', '₦', 'NGN', '·', 'Stellar', '·', 'Sui'];
const HERO_H1_WORDS = ['Your', 'hands', 'are', 'full.', 'Your', 'money', 'shouldn’t', 'stop.'];
const HERO_SUB_WORDS =
  'Driving in traffic, riding a bike, cooking, or in the shower—you can’t tap through bank apps, P2P chats, bridges, or market charts while life is moving.'.split(
    ' '
  );

export default function HomeLandingView() {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [userPicked, setUserPicked] = useState(false);
  const [pulseSeq, setPulseSeq] = useState(0);
  const [revealArmed, setRevealArmed] = useState(false);
  const [activeChapterId, setActiveChapterId] = useState<string>('');
  const mainRef = useRef<HTMLElement | null>(null);
  const runwayRef = useRef<HTMLDivElement | null>(null);
  const heroRef = useRef<HTMLElement | null>(null);
  const heroCopyRef = useRef<HTMLDivElement | null>(null);
  const wavePocketRef = useRef<HTMLDivElement | null>(null);
  const tickerBarRef = useRef<HTMLDivElement | null>(null);

  const safeIdx = selectedIdx % SUPPORTED_ASSETS.length;
  const activeAsset = SUPPORTED_ASSETS[safeIdx] || SUPPORTED_ASSETS[0]!;

  useEffect(() => {
    if (userPicked) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => {
      // Keep active ticker text steady while the user is scrolling through the vacuum animation
      if ((window.scrollY || 0) > 16) return;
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
          }
        });
      },
      { threshold: 0.02, rootMargin: '0px 0px -2% 0px' }
    );
    items.forEach((el) => io.observe(el));

    // Allow Chapter 01 to replay its arrival animation cleanly if the user scrolls all the way back to the top
    const firstChapter = root.querySelector<HTMLElement>('.iws-chapter[data-first-chapter="true"]');
    const onScrollReset = () => {
      if (firstChapter && (window.scrollY || 0) < 32 && firstChapter.getAttribute('data-visible') === 'true') {
        firstChapter.removeAttribute('data-visible');
      }
    };
    window.addEventListener('scroll', onScrollReset, { passive: true });
    return () => {
      io.disconnect();
      window.removeEventListener('scroll', onScrollReset);
    };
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

  // Real Vacuum-Cleaner Particle Suction Physics (ZERO zoom-out, background stays standing still!):
  // Every individual word in the headline/subcopy/eyebrow, every token value in the live bar, and
  // every chain pill sits 100% STILL and FULL SIZE until the vacuum airflow from the center nozzle
  // reaches its radial distance — then it tugs slightly, breaks loose, accelerates exponentially
  // (1/r² vacuum airflow) along a curved streamline straight into the center nozzle, and vanishes
  // right inside the hole while the page & frosted card background remain completely standing still!
  useEffect(() => {
    const runwayEl = runwayRef.current;
    const heroEl = heroRef.current;
    const copyEl = heroCopyRef.current;
    const pocketEl = wavePocketRef.current;
    const tickerEl = tickerBarRef.current;
    if (!runwayEl || !heroEl || !copyEl || !pocketEl || !tickerEl) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    interface VacuumParticle {
      el: HTMLElement;
      dx: number;
      dy: number;
      distNorm: number; // 0 (closest to nozzle) .. 1 (farthest outer particle)
      jitter: number; // tiny deterministic breakaway variance like real individual crumbs
      isBelowNozzle: boolean;
      state: 0 | 1 | 2; // 0 = at rest, 1 = actively flying, 2 = swallowed (avoids redundant style writes)
    }

    let particles: VacuumParticle[] = [];
    let measuredForFlight = false;
    let rafId = 0;
    let springP = 0;
    let springVel = 0;
    let targetP = 0;
    let lastTs = performance.now();

    const railEl = tickerEl.querySelector<HTMLElement>('.iws-ticker-rail');

    const smoothstep = (x: number) => {
      const c = Math.min(1, Math.max(0, x));
      return c * c * (3 - 2 * c);
    };

    // C2-continuous quintic smootherstep (zero velocity AND zero acceleration at both ends = ultra buttery!)
    const smootherstep = (x: number) => {
      const c = Math.min(1, Math.max(0, x));
      return c * c * c * (c * (c * 6 - 15) + 10);
    };

    const resetParticleStyles = () => {
      for (const pt of particles) {
        if (pt.state !== 0) {
          pt.el.style.transform = '';
          pt.el.style.opacity = '';
          pt.el.style.transition = '';
          pt.el.style.visibility = '';
          pt.state = 0;
        }
      }
      copyEl.style.pointerEvents = '';
      tickerEl.style.opacity = '';
      tickerEl.style.visibility = '';
      tickerEl.style.pointerEvents = '';
      if (railEl) railEl.style.overflow = '';
    };

    const measureParticles = () => {
      // Read true resting layout coordinates once before flight (zero layout thrashing during scroll!)
      const allEls = Array.from(heroEl.querySelectorAll<HTMLElement>('[data-iws-vac]'));
      for (const el of allEls) {
        el.style.transform = '';
        el.style.opacity = '';
        el.style.visibility = '';
      }

      const pocketRect = pocketEl.getBoundingClientRect();
      const nozzleX = pocketRect.left + pocketRect.width * 0.5;
      const nozzleY = pocketRect.top + pocketRect.height * 0.5;

      const rawList = allEls.map((el, idx) => {
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const dx = nozzleX - cx;
        const dy = nozzleY - cy;
        const dist = Math.hypot(dx, dy);
        const hash = Math.sin((idx + 1) * 12.9898) * 43758.5453;
        const frac = hash - Math.floor(hash);
        return {
          el,
          dx,
          dy,
          dist,
          jitter: (frac - 0.5) * 0.055,
          isBelowNozzle: cy > nozzleY,
        };
      });

      let minD = Infinity;
      let maxD = 1;
      for (const item of rawList) {
        if (item.dist < minD) minD = item.dist;
        if (item.dist > maxD) maxD = item.dist;
      }
      const spanD = Math.max(1, maxD - minD);

      particles = rawList.map((item) => ({
        el: item.el,
        dx: item.dx,
        dy: item.dy,
        distNorm: (item.dist - minD) / spanD,
        jitter: item.jitter,
        isBelowNozzle: item.isBelowNozzle,
        state: 0,
      }));
    };

    const measureTarget = () => {
      const y = window.scrollY || 0;
      const vh = window.innerHeight || 720;
      const runwayTravel = Math.max(380, runwayEl.offsetHeight - vh);
      targetP = Math.min(1, Math.max(0, y / (runwayTravel * 0.96)));
    };

    const applyStyle = (rawSpringP: number, vel: number) => {
      if (rawSpringP <= 0.0008 && Math.abs(vel) < 0.002 && targetP <= 0.0008) {
        resetParticleStyles();
        return;
      }

      const p = Math.min(1, Math.max(0, rawSpringP));
      const velBoost = Math.min(0.24, Math.abs(vel) * 0.14);

      for (let i = 0; i < particles.length; i += 1) {
        const pt = particles[i]!;
        // Closest crumbs lift off first (p ~ 0.02); farthest outer words/pills stay 100% still until p ~ 0.58
        const pStart = Math.max(0.01, 0.02 + pt.distNorm * 0.56 + pt.jitter);
        const flightDur = 0.28 + pt.distNorm * 0.08;

        if (p <= pStart) {
          if (pt.state !== 0) {
            pt.el.style.transform = '';
            pt.el.style.opacity = '';
            pt.el.style.transition = '';
            pt.el.style.visibility = '';
            pt.state = 0;
          }
          continue;
        }

        const u = Math.min(1, (p - pStart) / flightDur);
        if (u >= 0.996) {
          if (pt.state !== 2) {
            pt.el.style.opacity = '0';
            pt.el.style.visibility = 'hidden';
            pt.el.style.transform = `translate3d(${pt.dx.toFixed(2)}px, ${pt.dy.toFixed(2)}px, 0) scale(0.06)`;
            pt.state = 2;
          }
          continue;
        }

        // SINGLE C2-CONTINUOUS UNIFIED TRAJECTORY (ZERO seam / ZERO backwards micro-jump!):
        // Starts at zero velocity & zero acceleration (quintic smootherstep), gently tugs off the surface,
        // curves along a silky aerodynamic intake streamline, then accelerates exponentially (1/r²) into the hole!
        const s = smootherstep(u);
        const progX = s * 0.08 + Math.pow(s, 1.75) * 0.92;
        const progY = s * 0.06 + Math.pow(s, 2.20) * 0.94;
        const arcBell = Math.sin(s * Math.PI);
        const arc =
          arcBell *
          (pt.isBelowNozzle ? -1 : 1) *
          Math.min(24, Math.abs(pt.dx) * 0.08);
        const tx = pt.dx * progX;
        const ty = pt.dy * progY + arc;

        const airflowAngle =
          arcBell *
          Math.max(-30, Math.min(30, (pt.dx / Math.max(90, Math.abs(pt.dy))) * 24));

        // ZERO EARLY ZOOM-OUT: stays full size while gliding in, stretches smoothly along its flight curve,
        // and ONLY pinches cleanly at the very nozzle lip (u > 0.70) as it slips inside!
        const speedStretch = arcBell * (0.30 + velBoost * 0.55);
        const mouthS = smootherstep((u - 0.68) / 0.32);
        const mouthPinch = 1 - mouthS * 0.88;
        const scaleY = (1 + speedStretch) * (0.28 + 0.72 * mouthPinch);
        const scaleX = Math.max(0.08, (1 - speedStretch * 0.28) * mouthPinch);

        const alpha = u > 0.78 ? Math.max(0, 1 - smoothstep((u - 0.78) / 0.22)) : 1;

        if (pt.state !== 1) {
          pt.el.style.transition = 'none';
          pt.el.style.visibility = 'visible';
          pt.state = 1;
        }
        pt.el.style.opacity = alpha.toFixed(3);
        pt.el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) rotate(${airflowAngle.toFixed(2)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;
      }

      // KEEP THE FROSTED CARD BACKGROUND STANDING 100% STILL (NO scale, NO translate, NO zoom-out!)
      // Smoothly fade the empty frosted shell AFTER all content inside has been vacuumed clean off it.
      if (railEl) railEl.style.overflow = p > 0.008 ? 'visible' : '';
      const cardFade = Math.max(0, 1 - smoothstep((p - 0.74) / 0.20));
      tickerEl.style.opacity = cardFade.toFixed(3);
      tickerEl.style.visibility = cardFade < 0.005 ? 'hidden' : 'visible';
      tickerEl.style.pointerEvents = p > 0.06 ? 'none' : '';
      copyEl.style.pointerEvents = p > 0.06 ? 'none' : '';
    };

    const step = (now: number) => {
      rafId = 0;
      const dt = Math.min(0.033, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      measureTarget();

      // Silky cinema critically-damped inertia spring (k = 72, damping = 15.5, ζ ≈ 0.91):
      // turns even clicky discrete mouse-wheel notches into liquid 120fps continuous flow!
      const force = (targetP - springP) * 72;
      springVel = (springVel + force * dt) * Math.exp(-15.5 * dt);
      springP += springVel * dt;

      const settled = Math.abs(targetP - springP) < 0.0004 && Math.abs(springVel) < 0.0012;
      if (settled) {
        springP = targetP;
        springVel = 0;
        if (targetP <= 0.0008) {
          measuredForFlight = false;
        }
      }

      applyStyle(springP, springVel);

      if (!settled) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    const schedule = () => {
      measureTarget();
      if (!measuredForFlight && targetP > 0.001 && springP <= 0.002) {
        measureParticles();
        measuredForFlight = true;
      }
      if (!rafId) {
        lastTs = performance.now();
        rafId = window.requestAnimationFrame(step);
      }
    };

    const onResize = () => {
      measureParticles();
      measureTarget();
      applyStyle(springP, springVel);
    };

    measureParticles();
    measureTarget();
    springP = targetP;
    springVel = 0;
    applyStyle(springP, 0);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', onResize);
      resetParticleStyles();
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

        /* 01 · Hands-Full: Emerges cleanly out of depth right as the hero hole-fall completes */
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-chapter-bar {
          transform: translate3d(0, 32px, 0) scale(0.92);
          filter: blur(7px);
          transition:
            opacity 0.68s cubic-bezier(0.16, 1, 0.3, 1),
            transform 0.82s cubic-bezier(0.16, 1, 0.3, 1),
            filter 0.72s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-reveal-visual {
          transform: translate3d(0, 40px, 0) scale(0.93);
          filter: blur(6px);
          transition:
            opacity 0.7s cubic-bezier(0.16, 1, 0.3, 1) 120ms,
            transform 0.84s cubic-bezier(0.16, 1, 0.3, 1) 120ms,
            filter 0.74s cubic-bezier(0.16, 1, 0.3, 1) 120ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-item:nth-child(1) {
          transform: translate3d(-24px, 28px, 0) scale(0.95);
          transition:
            opacity 0.68s cubic-bezier(0.16, 1, 0.3, 1) 210ms,
            transform 0.8s cubic-bezier(0.16, 1, 0.3, 1) 210ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"] .iws-item:nth-child(2) {
          transform: translate3d(24px, 28px, 0) scale(0.95);
          transition:
            opacity 0.68s cubic-bezier(0.16, 1, 0.3, 1) 300ms,
            transform 0.8s cubic-bezier(0.16, 1, 0.3, 1) 300ms;
        }
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"][data-visible="true"] .iws-chapter-bar,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"][data-visible="true"] .iws-reveal-visual,
        .iws-main[data-reveal-armed="true"] [data-reveal-kind="curtain-glide"][data-visible="true"] .iws-item {
          opacity: 1;
          transform: translate3d(0, 0, 0) scale(1);
          filter: blur(0px);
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
          .iws-hero-portal-runway {
            height: auto !important;
          }
          .iws-chapters-curtain {
            margin-top: 0 !important;
          }
          .iws-hero {
            position: relative !important;
          }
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

        /* Minimal Top-Left Brand Mark docked cleanly at top-left of the full-screen hero */
        .iws-top-mark {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: flex-start;
          padding: calc(22px + env(safe-area-inset-top, 0px)) 0 0;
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
          width: 100%;
        }

        /* Luxurious Apple-flagship scroll runway (360svh) so visitors genuinely feel every word, pill,
           mascot, and ribbon vacuuming smoothly into the center nozzle before Chapter 01 blooms in */
        .iws-hero-portal-runway {
          position: relative;
          width: 100%;
          height: 360svh;
        }

        /* FULL-SCREEN PINNED APPLE HIG HERO BANNER — outer pin has NO transform so position:sticky is 100% browser-safe */
        .iws-hero {
          position: sticky;
          top: 0;
          z-index: 2;
          max-width: 1040px;
          margin: 0 auto;
          height: 100svh;
          padding: 0 24px clamp(18px, 2.6vh, 28px);
          display: flex;
          flex-direction: column;
        }
        .iws-hero-inner {
          width: 100%;
          flex: 1 1 auto;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: space-between;
          text-align: center;
        }

        /* Full-bleed solid editorial curtain overlapping the tail of the portal runway so Chapter 01
           arrives immediately as the portal closes (eliminating any blank white gap) */
        .iws-chapters-curtain {
          position: relative;
          z-index: 5;
          width: 100%;
          margin-top: -16svh;
          background: var(--iws-bg);
        }
        .iws-chapters-curtain::before {
          content: '';
          position: absolute;
          top: -64px;
          left: 0;
          right: 0;
          height: 64px;
          background: linear-gradient(180deg, transparent 0%, var(--iws-bg) 100%);
          pointer-events: none;
        }
        .iws-chapters-inner {
          max-width: 1040px;
          margin: 0 auto;
          padding: 0 24px;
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
          transform-origin: center bottom;
          will-change: transform, opacity, clip-path;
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
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          column-gap: 0.48em;
          row-gap: 2px;
        }
        .iws-h1 {
          margin: 0 0 12px;
          font-size: clamp(34px, 5.2vw, 62px);
          font-weight: 650;
          line-height: 1.06;
          letter-spacing: -0.045em;
          max-width: 780px;
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          column-gap: 0.24em;
          row-gap: 0.04em;
        }
        .iws-h1 .iws-vac-word {
          background: var(--iws-h1-grad);
          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
        }
        .iws-hero-sub {
          margin: 0;
          font-size: clamp(14.5px, 1.65vw, 17.5px);
          font-weight: 450;
          color: var(--iws-muted);
          letter-spacing: -0.012em;
          max-width: 610px;
          line-height: 1.48;
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          column-gap: 0.3em;
          row-gap: 1px;
        }
        .iws-vac-word {
          display: inline-block;
          will-change: transform, opacity;
        }

        /* APPLE HIG FROSTED GLASS ASSET DOCK — cleanly at the base of the first screen below the wave */
        .iws-ticker-bar {
          position: relative;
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
          transform-origin: center top;
          will-change: transform, opacity, clip-path, border-radius;
        }
        .iws-ticker-live {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px;
          font-size: 13px;
          font-variant-numeric: tabular-nums;
          transform-origin: center top;
          will-change: transform;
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
          margin-top: 0;
          padding-top: clamp(28px, 4vh, 48px);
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
            padding: calc(18px + env(safe-area-inset-top, 0px)) 0 0;
          }
          .iws-chapters-inner {
            padding: 0 16px;
          }
          .iws-hero-portal-runway {
            height: 300svh;
          }
          .iws-chapters-curtain {
            margin-top: -14svh;
          }
          .iws-hero {
            height: 100svh;
            padding: 0 16px calc(16px + env(safe-area-inset-bottom, 0px));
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
            margin-top: 0;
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

      {/* Legible Rust/WASM Bidirectional Sand-Timer Wave — Silky 120fps Vacuum-Cleaner Particle Suction */}
      <RustHorizonCanvas key="chains-v31-silky-vacuum" mode={0} pulseSeq={pulseSeq} />

      {/* Consistent Top-Right Floating Pill Navigation */}
      <LiquidCurveNav context="home" />

      <main
        ref={mainRef}
        className="iws-main"
        data-reveal-armed={revealArmed ? 'true' : undefined}
      >
        {/* DEDICATED PORTAL RUNWAY — entire hero section (wave, headline, ticker) converges neatly into the center portal slit */}
        <div ref={runwayRef} className="iws-hero-portal-runway" data-iws-portal-runway="">
          <section ref={heroRef} className="iws-hero" data-iws-hero="" aria-label="Overview">
            <div className="iws-hero-inner">
              <div className="iws-top-mark">
                <Link href="/" className="iws-brand">
                  <IWalletLogo variant="mark" size={18} title="iWallet" />
                  <span>iWallet</span>
                </Link>
              </div>

              <div className="iws-hero-stage">
                <div ref={heroCopyRef} className="iws-hero-copy">
                  <p className="iws-eyebrow">
                    {HERO_EYEBROW_WORDS.map((word, idx) => (
                      <span key={`eye-${idx}`} className="iws-vac-word" data-iws-vac="">
                        {word}
                      </span>
                    ))}
                  </p>
                  <h1 className="iws-h1">
                    {HERO_H1_WORDS.map((word, idx) => (
                      <span key={`h1-${idx}`} className="iws-vac-word" data-iws-vac="">
                        {word}
                      </span>
                    ))}
                  </h1>
                  <p className="iws-hero-sub">
                    {HERO_SUB_WORDS.map((word, idx) => (
                      <span key={`sub-${idx}`} className="iws-vac-word" data-iws-vac="">
                        {word}
                      </span>
                    ))}
                  </p>
                </div>

                <div
                  ref={wavePocketRef}
                  className="iws-wave-pocket"
                  data-iws-wave-pocket=""
                  aria-hidden="true"
                />
              </div>

              <div ref={tickerBarRef} className="iws-ticker-bar" aria-live="polite">
              <div className="iws-ticker-live">
                <div className="iws-ticker-pair">
                  <span className="iws-vac-word" data-iws-vac="" style={{ color: 'var(--iws-subtle)' }}>HAVE</span>
                  <strong className="iws-vac-word" data-iws-vac="" style={{ color: 'var(--iws-text)' }}>{activeAsset.have}</strong>
                  <span className="iws-vac-word" data-iws-vac="" style={{ color: 'var(--iws-accent)' }}>→</span>
                  <span className="iws-vac-word" data-iws-vac="" style={{ color: 'var(--iws-subtle)' }}>NEED</span>
                  <strong className="iws-vac-word" data-iws-vac="" style={{ color: 'var(--iws-ngn)' }}>{activeAsset.need}</strong>
                </div>
                <span className="iws-vac-word" data-iws-vac="" style={{ color: 'var(--iws-muted)' }}>{activeAsset.friction}</span>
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
                    data-iws-vac=""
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
          </div>
        </section>
        </div>

        {/* FULL-BLEED EDITORIAL CURTAIN — rises cleanly over the sinking wave hero */}
        <div className="iws-chapters-curtain">
          <div className="iws-chapters-inner">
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
          </div>

          <SiteFooter activePath="home" />
        </div>
      </main>
    </div>
  );
}
