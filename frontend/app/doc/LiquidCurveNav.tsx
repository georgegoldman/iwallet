'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import IWalletLogo from '../components/IWalletLogo';
import { useStudioTheme } from '../providers';

interface NavLinkItem {
  label: string;
  href: string;
  isRoute?: boolean;
  isExternal?: boolean;
}

const HOME_NAV_ITEMS: NavLinkItem[] = [
  { label: 'Hands-Free & Naira', href: '#problems' },
  { label: 'Debts, Lists & Payroll', href: '#chains' },
  { label: 'Research & Markets', href: '#markets' },
  { label: 'Trust & Custody', href: '#custody' },
  { label: 'FAQ · Why Blockchain?', href: '/doc#faq', isRoute: true },
  { label: 'Full Docs ↗', href: '/doc', isRoute: true },
  { label: 'Terms & Fees', href: '/terms', isRoute: true },
];

const PRIMARY_NAV_ITEMS: NavLinkItem[] = [
  { label: 'Voice & Chat', href: '#voice-chat' },
  { label: 'Send & Split', href: '#payments' },
  { label: 'Swap & Insights', href: '#trading-defi' },
  { label: 'Auto-Earn', href: '#autopilot' },
  { label: 'Create & Collect', href: '#nft-launchpad' },
  { label: 'Things to Say', href: '#prompts' },
  { label: 'Getting Started', href: '#quickstart' },
  { label: 'Safety & Limits', href: '#guardrails' },
  { label: 'Backup & Keys', href: '#iwallet-key-json' },
  { label: 'FAQ', href: '#faq' },
];

const SECONDARY_NAV_ITEMS: NavLinkItem[] = [
  { label: 'Launch Studio ↗', href: '/login', isRoute: true },
  { label: 'Docs', href: '/doc', isRoute: true },
  { label: 'Log in', href: '/login', isRoute: true },
  { label: 'Sign up', href: '/signup', isRoute: true },
  { label: 'X (@iwalletfi) ↗', href: 'https://x.com/iwalletfi', isExternal: true },
];

/**
 * Converts a sequence of (x, y) vertices into a C1-smooth Catmull-Rom cubic Bezier SVG path.
 */
function buildSmoothCurvePath(points: Array<[number, number]>): string {
  if (points.length < 2) return '';
  let d = `M ${points[0]![0].toFixed(2)} ${points[0]![1].toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[Math.min(points.length - 1, i + 2)]!;

    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6;

    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  }
  return d;
}

/**
 * Generates the right-edge organic concave meniscus curve (used on desktop for both
 * the closed black tab and the open white close bulge on the right edge).
 */
function buildRightMeniscusPath(
  w: number,
  h: number,
  bulgeWidth: number,
  centerRatio: number
): string {
  const steps = 28;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const shifted = Math.max(0, Math.min(1, u + (0.5 - centerRatio) * 0.22 * Math.sin(Math.PI * u)));
    const s = Math.sin(Math.PI * shifted);
    const bell = Math.pow(s, 2.35);
    const x = w - bulgeWidth * bell;
    pts.push([x, u * h]);
  }
  return `${buildSmoothCurvePath(pts)} L ${(w + 6).toFixed(2)} ${h.toFixed(2)} L ${(w + 6).toFixed(2)} 0 Z`;
}

/**
 * Generates the desktop sweeping liquid black curtain SVG path from right-edge meniscus (p=0)
 * through an undulating multi-harmonic organic wave front (0 < p < 1) to full-screen cover (p=1).
 */
function buildLiquidCurtainPath(
  w: number,
  h: number,
  p: number,
  wavePhase: number,
  bulgeWidth: number,
  centerRatio: number,
  openingDir: number
): string {
  const steps = 32;
  const pts: Array<[number, number]> = [];

  const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  const sweepTravel = w + 180;
  const midEnvelope = Math.sin(Math.PI * p);
  const waveAmp = midEnvelope * Math.min(w * 0.16, 175);
  const tiltAmp = midEnvelope * Math.min(w * 0.09, 100) * openingDir;

  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const y = u * h;

    const closedWeight = Math.max(0, 1 - p * 3.2);
    const shifted = Math.max(0, Math.min(1, u + (0.5 - centerRatio) * 0.22 * Math.sin(Math.PI * u)));
    const meniscusOffset = bulgeWidth * Math.pow(Math.sin(Math.PI * shifted), 2.35) * closedWeight;

    const organicWave =
      Math.sin(u * Math.PI * 2.35 - wavePhase * 2.1) * 0.58 +
      Math.sin(u * Math.PI * 4.1 + wavePhase * 1.4 + 1.05) * 0.24 +
      Math.cos(u * Math.PI * 1.35 + (openingDir > 0 ? 0.45 : 2.35)) * 0.34;

    const tilt = (u - 0.5) * tiltAmp;
    const x = w - eased * sweepTravel - meniscusOffset + organicWave * waveAmp + tilt;
    pts.push([x, y]);
  }

  return `${buildSmoothCurvePath(pts)} L ${(w + 10).toFixed(2)} ${h.toFixed(2)} L ${(w + 10).toFixed(2)} 0 Z`;
}

export default function LiquidCurveNav({ context = 'doc' }: { context?: 'home' | 'doc' } = {}) {
  const router = useRouter();
  const { theme } = useStudioTheme();
  const isLight = !theme.isDark;
  const activeNavItems = context === 'home' ? HOME_NAV_ITEMS : PRIMARY_NAV_ITEMS;
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [overlayInteractive, setOverlayInteractive] = useState(false);
  const [hoveredPrimaryIdx, setHoveredPrimaryIdx] = useState<number | null>(null);
  const [hoveredSecondaryIdx, setHoveredSecondaryIdx] = useState<number | null>(null);
  const [menuRevealProgress, setMenuRevealProgress] = useState(0);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const closeSvgRef = useRef<SVGSVGElement | null>(null);
  const blackPathRef = useRef<SVGPathElement | null>(null);
  const rimPathRef = useRef<SVGPathElement | null>(null);
  const whiteClosePathRef = useRef<SVGPathElement | null>(null);
  const clipPathRef = useRef<SVGPathElement | null>(null);
  const openBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const animRef = useRef({
    progress: 0,
    target: 0,
    hover: 0,
    hoverTarget: 0,
    mouseYRatio: 0.5,
    smoothMouseYRatio: 0.5,
    wavePhase: 0,
    openingDir: 1,
    rafId: 0,
    lastTime: 0,
    schedule: () => {},
  });

  // Track desktop (> 768px) vs mobile (<= 768px) cleanly
  useEffect(() => {
    const syncViewport = () => {
      setIsMobileViewport(window.innerWidth <= 768);
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  const toggleMenu = useCallback((nextOpen: boolean) => {
    setIsOpen(nextOpen);
    animRef.current.target = nextOpen ? 1 : 0;
    animRef.current.openingDir = nextOpen ? 1 : -1;
    animRef.current.lastTime = 0;
    if (nextOpen) {
      setOverlayInteractive(true);
    } else {
      setHoveredPrimaryIdx(null);
      setHoveredSecondaryIdx(null);
    }
    animRef.current.schedule();
  }, []);

  // Lock background scroll while open & allow Escape to close
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        toggleMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, toggleMenu]);

  // Desktop demand-driven 60fps SVG bezier liquid physics loop
  useEffect(() => {
    if (isMobileViewport) {
      if (animRef.current.rafId) {
        window.cancelAnimationFrame(animRef.current.rafId);
        animRef.current.rafId = 0;
      }
      animRef.current.schedule = () => {};
      return;
    }

    let active = true;
    let lastRevealRounded = -1;

    const renderFrame = (now: number) => {
      if (!active) return;
      const st = animRef.current;
      st.rafId = 0;

      const dt = st.lastTime > 0 ? Math.min(0.05, (now - st.lastTime) / 1000) : 0.016;
      st.lastTime = now;

      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 800;
      const baseTabWidth = 52;
      const baseCloseWidth = 56;

      const pDiff = st.target - st.progress;
      const sweepSpeed = st.target > 0.5 ? 2.65 : 2.95;
      let stillMoving = false;

      if (Math.abs(pDiff) > 0.0008) {
        const step = pDiff * Math.min(1, dt * sweepSpeed * 2.15);
        const minStep = Math.sign(pDiff) * Math.min(Math.abs(pDiff), dt * 0.34);
        st.progress += Math.abs(step) > Math.abs(minStep) ? step : minStep;
        st.wavePhase += dt * (st.openingDir > 0 ? 2.4 : -2.2);
        stillMoving = true;
      } else {
        st.progress = st.target;
      }

      const hDiff = st.hoverTarget - st.hover;
      if (Math.abs(hDiff) > 0.001) {
        st.hover += hDiff * Math.min(1, dt * 11);
        stillMoving = true;
      } else {
        st.hover = st.hoverTarget;
      }

      const mDiff = st.mouseYRatio - st.smoothMouseYRatio;
      if (Math.abs(mDiff) > 0.001) {
        st.smoothMouseYRatio += mDiff * Math.min(1, dt * 8);
        stillMoving = true;
      } else {
        st.smoothMouseYRatio = st.mouseYRatio;
      }

      const p = Math.max(0, Math.min(1, st.progress));
      const hoverBoost = st.hover * 20;
      const activeBulge = baseTabWidth + hoverBoost;

      const vb = `0 0 ${w} ${h}`;
      if (svgRef.current) svgRef.current.setAttribute('viewBox', vb);
      if (closeSvgRef.current) closeSvgRef.current.setAttribute('viewBox', vb);

      const curtainD = buildLiquidCurtainPath(
        w,
        h,
        p,
        st.wavePhase,
        activeBulge,
        st.smoothMouseYRatio,
        st.openingDir
      );

      if (blackPathRef.current) {
        blackPathRef.current.setAttribute('d', curtainD);
      }
      if (rimPathRef.current) {
        rimPathRef.current.setAttribute('d', curtainD);
        const rimOpacity = Math.max(0, 1 - p * 4.5) * (0.24 + st.hover * 0.24);
        rimPathRef.current.setAttribute('stroke-opacity', rimOpacity.toFixed(3));
      }
      if (clipPathRef.current) {
        clipPathRef.current.setAttribute('d', curtainD);
      }

      const closeEmergence = Math.max(0, Math.min(1, (p - 0.56) / 0.44));
      const easedClose = 1 - Math.pow(1 - closeEmergence, 3);
      const whiteBulge = easedClose * (baseCloseWidth + hoverBoost);
      if (whiteClosePathRef.current) {
        if (whiteBulge > 0.5) {
          whiteClosePathRef.current.setAttribute(
            'd',
            buildRightMeniscusPath(w, h, whiteBulge, st.smoothMouseYRatio)
          );
          whiteClosePathRef.current.style.opacity = '1';
        } else {
          whiteClosePathRef.current.style.opacity = '0';
        }
      }

      if (openBtnRef.current) {
        const openVis = Math.max(0, 1 - p * 5);
        openBtnRef.current.style.opacity = openVis.toFixed(3);
        openBtnRef.current.style.transform = `translate3d(${(-st.hover * 6).toFixed(1)}px, -50%, 0)`;
        openBtnRef.current.style.pointerEvents = p < 0.08 ? 'auto' : 'none';
      }

      if (closeBtnRef.current) {
        const closeVis = Math.max(0, (p - 0.68) / 0.32);
        closeBtnRef.current.style.opacity = closeVis.toFixed(3);
        closeBtnRef.current.style.transform = `translate3d(${((1 - closeVis) * 18 - st.hover * 6).toFixed(1)}px, -50%, 0)`;
        closeBtnRef.current.style.pointerEvents = p > 0.72 ? 'auto' : 'none';
      }

      const revealNorm = Math.max(0, Math.min(1, (p - 0.18) / 0.72));
      const revealRounded = Math.round(revealNorm * 25) / 25;
      if (revealRounded !== lastRevealRounded) {
        lastRevealRounded = revealRounded;
        setMenuRevealProgress(revealRounded);
      }

      if (p <= 0.002 && st.target === 0) {
        setOverlayInteractive(false);
      }

      if (stillMoving) {
        st.rafId = window.requestAnimationFrame(renderFrame);
      } else {
        st.lastTime = 0;
      }
    };

    const schedule = () => {
      if (!active) return;
      if (animRef.current.rafId === 0) {
        animRef.current.rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    animRef.current.schedule = schedule;
    schedule();

    const onResize = () => schedule();
    window.addEventListener('resize', onResize);

    return () => {
      active = false;
      window.removeEventListener('resize', onResize);
      if (animRef.current.rafId) {
        window.cancelAnimationFrame(animRef.current.rafId);
        animRef.current.rafId = 0;
      }
    };
  }, [isMobileViewport]);

  const handleEdgePointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const h = window.innerHeight || 800;
    animRef.current.mouseYRatio = Math.max(0.18, Math.min(0.82, e.clientY / h));
    animRef.current.schedule();
  }, []);

  const handleNavClick = useCallback(
    (item: NavLinkItem, e: React.MouseEvent<HTMLAnchorElement>) => {
      if (item.isRoute) {
        // Let Next's Link start navigation while the menu closes.
        toggleMenu(false);
        return;
      }
      if (item.href.startsWith('#')) {
        e.preventDefault();
        const targetId = item.href.slice(1);
        toggleMenu(false);
        const existingEl = document.getElementById(targetId);
        if (existingEl) {
          window.setTimeout(() => {
            existingEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, isMobileViewport ? 180 : 320);
        } else {
          window.setTimeout(() => {
            router.push(context === 'home' ? `/${item.href}` : `/doc${item.href}`);
          }, isMobileViewport ? 140 : 220);
        }
      }
    },
    [context, router, toggleMenu, isMobileViewport]
  );

  // =========================================================================
  // MOBILE VIEW (<= 768px): Top-right ≡ / × button + Full-Screen Centered Black Menu
  // =========================================================================
  if (isMobileViewport) {
    return (
      <>
        <style>{`
          .iw-mobile-trigger {
            position: fixed;
            top: calc(14px + env(safe-area-inset-top, 0px));
            right: 16px;
            z-index: 9030;
            width: 40px;
            height: 40px;
            background: transparent;
            border: none;
            padding: 0;
            margin: 0;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            outline: none;
            -webkit-tap-highlight-color: transparent;
          }
          .iw-mobile-bars {
            display: flex;
            flex-direction: column;
            gap: 4.5px;
            width: 18px;
          }
          .iw-mobile-bars span {
            display: block;
            height: 1.6px;
            width: 100%;
            background: #ffffff;
            border-radius: 1px;
            transition: background-color 180ms ease;
          }
          .iw-mobile-close-x {
            position: relative;
            width: 16px;
            height: 16px;
          }
          .iw-mobile-close-x::before,
          .iw-mobile-close-x::after {
            content: '';
            position: absolute;
            top: 50%;
            left: 0;
            width: 100%;
            height: 1.7px;
            background: #ffffff;
            border-radius: 1px;
          }
          .iw-mobile-close-x::before {
            transform: translateY(-50%) rotate(45deg);
          }
          .iw-mobile-close-x::after {
            transform: translateY(-50%) rotate(-45deg);
          }
          .iw-mobile-overlay {
            position: fixed;
            inset: 0;
            z-index: 9020;
            background: #000000;
            color: #ffffff;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            padding: calc(16px + env(safe-area-inset-top, 0px)) 24px calc(28px + env(safe-area-inset-bottom, 0px));
            transition: opacity 280ms cubic-bezier(0.22, 1, 0.36, 1), visibility 280ms ease;
          }
          .iw-mobile-brand {
            display: inline-flex;
            align-items: center;
            gap: 9px;
            min-height: 36px;
            text-decoration: none;
            color: #ffffff;
            font-size: 13px;
            font-weight: 600;
            letter-spacing: 0.04em;
            text-transform: uppercase;
            width: fit-content;
          }
          .iw-mobile-list {
            list-style: none;
            margin: 0;
            padding: 0;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 10px;
          }
          .iw-mobile-link {
            display: inline-block;
            font-family: var(--iw-font-sans);
            font-size: clamp(23px, 6.4vw, 31px);
            font-weight: 500;
            line-height: 1.28;
            letter-spacing: -0.025em;
            color: #ffffff;
            text-decoration: none;
            text-align: center;
            transition: transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease, color 180ms ease;
          }
          .iw-mobile-link:hover,
          .iw-mobile-link:active {
            color: var(--hig-tint, #18181b);
          }
          .iw-mobile-footer {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 28px;
            flex-wrap: wrap;
          }
          .iw-mobile-footer-link {
            font-size: 12.5px;
            font-weight: 400;
            color: rgba(255, 255, 255, 0.56);
            text-decoration: none;
            transition: color 180ms ease;
          }
          .iw-mobile-footer-link:hover {
            color: var(--hig-tint, #18181b);
          }
          .iw-mobile-footer-link:first-child {
            color: var(--hig-tint, #18181b);
          }
          html[data-theme="light"] .iw-mobile-bars span,
          html[data-theme="light"] .iw-mobile-close-x::before,
          html[data-theme="light"] .iw-mobile-close-x::after {
            background: #111827;
          }
          html[data-theme="light"] .iw-mobile-overlay {
            background: #ffffff;
            color: #111827;
          }
          html[data-theme="light"] .iw-mobile-brand,
          html[data-theme="light"] .iw-mobile-link {
            color: #111827;
          }
          html[data-theme="light"] .iw-mobile-link:hover,
          html[data-theme="light"] .iw-mobile-link:active {
            color: var(--hig-tint);
          }
          html[data-theme="light"] .iw-mobile-footer-link {
            color: #4b5563;
          }
          html[data-theme="light"] .iw-mobile-footer-link:hover {
            color: #111827;
          }
          html[data-theme="light"] .iw-mobile-footer-link:first-child {
            color: var(--hig-tint);
          }
        `}</style>

        <button
          type="button"
          className="iw-mobile-trigger"
          aria-label={isOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={isOpen}
          onClick={() => toggleMenu(!isOpen)}
        >
          {isOpen ? (
            <span className="iw-mobile-close-x" aria-hidden="true" />
          ) : (
            <span className="iw-mobile-bars" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          )}
        </button>

        <div
          role="dialog"
          aria-modal={isOpen}
          aria-hidden={!isOpen}
          aria-label="Mobile navigation"
          className="iw-mobile-overlay"
          style={{
            opacity: isOpen ? 1 : 0,
            visibility: isOpen ? 'visible' : 'hidden',
            pointerEvents: isOpen ? 'auto' : 'none',
          }}
        >
          <Link
            href="/"
            className="iw-mobile-brand"
            onClick={(e) => {
              e.preventDefault();
              toggleMenu(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <IWalletLogo variant="mark" size={15} />
            <span>iWallet</span>
          </Link>

          <nav aria-label="Main navigation" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <ul className="iw-mobile-list">
              {activeNavItems.map((item, idx) => (
                <li key={item.label}>
                  <Link
                    href={item.href}
                    className="iw-mobile-link"
                    onClick={(e) => handleNavClick(item, e)}
                    style={{
                      opacity: isOpen ? 1 : 0,
                      transform: isOpen ? 'translate3d(0, 0, 0)' : 'translate3d(0, 12px, 0)',
                      transitionDelay: isOpen ? `${idx * 32}ms` : '0ms',
                    }}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <div className="iw-mobile-footer">
            {SECONDARY_NAV_ITEMS.map((item) =>
              item.isExternal ? (
                <a
                  key={item.label}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="iw-mobile-footer-link"
                  onClick={() => toggleMenu(false)}
                >
                  {item.label}
                </a>
              ) : (
                <Link
                  key={item.label}
                  href={item.href}
                  className="iw-mobile-footer-link"
                  onClick={(e) => handleNavClick(item, e)}
                >
                  {item.label}
                </Link>
              )
            )}
          </div>
        </div>
      </>
    );
  }

  // =========================================================================
  // DESKTOP VIEW (> 768px): Right-Edge Organic Liquid Curve Drawer Navigation
  // =========================================================================
  return (
    <>
      <style>{`
        .iw-liquid-nav-root {
          position: fixed;
          inset: 0;
          z-index: 9000;
          pointer-events: none;
          overflow: hidden;
        }
        .iw-liquid-svg {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          display: block;
          pointer-events: none;
        }
        .iw-edge-trigger {
          position: fixed;
          right: 0;
          top: 50%;
          z-index: 9020;
          width: 54px;
          height: 168px;
          background: transparent;
          border: none;
          padding: 0;
          margin: 0;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          outline: none;
          -webkit-tap-highlight-color: transparent;
        }
        .iw-hamburger-bars {
          display: flex;
          flex-direction: column;
          gap: 4px;
          width: 15px;
          margin-left: 8px;
        }
        .iw-hamburger-bars span {
          display: block;
          height: 1.5px;
          width: 100%;
          background: ${isLight ? '#111827' : '#ffffff'};
          border-radius: 1px;
          transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease, background-color 200ms ease;
        }
        .iw-edge-trigger:hover .iw-hamburger-bars span:nth-child(1) {
          transform: translateX(-2px);
        }
        .iw-edge-trigger:hover .iw-hamburger-bars span:nth-child(3) {
          transform: translateX(2px);
        }
        .iw-close-glyph {
          position: relative;
          width: 15px;
          height: 15px;
          margin-left: 8px;
          transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .iw-edge-trigger:hover .iw-close-glyph {
          transform: rotate(90deg);
        }
        .iw-close-glyph::before,
        .iw-close-glyph::after {
          content: '';
          position: absolute;
          top: 50%;
          left: 0;
          width: 100%;
          height: 1.6px;
          background: ${isLight ? '#111827' : '#f4f4f5'};
          border-radius: 1px;
        }
        .iw-close-glyph::before {
          transform: translateY(-50%) rotate(45deg);
        }
        .iw-close-glyph::after {
          transform: translateY(-50%) rotate(-45deg);
        }
        .iw-liquid-content {
          position: fixed;
          inset: 0;
          z-index: 9010;
          clip-path: url(#iwLiquidCurtainClip);
          -webkit-clip-path: url(#iwLiquidCurtainClip);
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 32px 44px 40px;
          color: ${isLight ? '#111827' : '#ffffff'};
        }
        .iw-liquid-brand {
          display: inline-flex;
          align-items: center;
          gap: 10px;
          text-decoration: none;
          color: ${isLight ? '#111827' : '#ffffff'};
          font-size: 13px;
          font-weight: 600;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          width: fit-content;
        }
        .iw-liquid-grid {
          flex: 1;
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(300px, 480px);
          align-items: center;
          max-width: 1120px;
          width: 100%;
          margin: 0 auto;
          padding-right: 48px;
        }
        .iw-liquid-nav-col {
          grid-column: 2;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 40px;
        }
        .iw-liquid-primary-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .iw-liquid-primary-link {
          display: inline-block;
          font-family: var(--iw-font-sans);
          font-size: clamp(28px, 3.6vw, 42px);
          font-weight: 500;
          line-height: 1.24;
          letter-spacing: -0.03em;
          color: #ffffff;
          text-decoration: none;
          transition:
            transform 320ms cubic-bezier(0.22, 1, 0.36, 1),
            opacity 260ms ease,
            color 220ms ease;
        }
        .iw-liquid-secondary-row {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 26px;
        }
        .iw-liquid-secondary-link {
          font-size: 12.5px;
          font-weight: 400;
          letter-spacing: 0.01em;
          text-decoration: none;
          transition: color 200ms ease, opacity 200ms ease;
        }
      `}</style>

      <div className="iw-liquid-nav-root">
        {/* Real-time 60fps SVG Liquid Wave Curtain (Jet Black + Subtle Closed Rim) */}
        <svg ref={svgRef} className="iw-liquid-svg" preserveAspectRatio="none">
          <defs>
            <clipPath id="iwLiquidCurtainClip" clipPathUnits="userSpaceOnUse">
              <path ref={clipPathRef} d="M 0 0 Z" />
            </clipPath>
          </defs>

          <path ref={blackPathRef} fill={isLight ? '#f9fafb' : '#0b0b0d'} d="" />
          <path
            ref={rimPathRef}
            fill="none"
            stroke={isLight ? '#111827' : '#ffffff'}
            strokeWidth="1"
            strokeOpacity={isLight ? '0.16' : '0.2'}
            d=""
          />
        </svg>

        {/* Full-Screen Editorial Menu Overlay (physically revealed by the sweeping liquid curtain clipPath) */}
        <div
          role="dialog"
          aria-modal={isOpen}
          aria-hidden={!overlayInteractive}
          aria-label="Site navigation"
          className="iw-liquid-content"
          style={{
            pointerEvents: overlayInteractive ? 'auto' : 'none',
            visibility: overlayInteractive || menuRevealProgress > 0 ? 'visible' : 'hidden',
          }}
        >
          <Link
            href="/"
            onClick={(e) => {
              e.preventDefault();
              toggleMenu(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="iw-liquid-brand"
            style={{
              opacity: Math.min(1, menuRevealProgress * 1.4),
              transform: `translate3d(${((1 - menuRevealProgress) * 18).toFixed(1)}px, 0, 0)`,
              transition: 'opacity 320ms ease',
            }}
          >
            <IWalletLogo variant="mark" size={16} />
            <span>iWallet</span>
          </Link>

          <div className="iw-liquid-grid">
            <nav className="iw-liquid-nav-col" aria-label="Main navigation">
              <ul className="iw-liquid-primary-list">
                {activeNavItems.map((item, idx) => {
                  const staggerOffset = idx * 0.065;
                  const localP = Math.max(
                    0,
                    Math.min(1, (menuRevealProgress - staggerOffset) / Math.max(0.25, 1 - staggerOffset))
                  );
                  const easedP = 1 - Math.pow(1 - localP, 3);
                  const isHovered = hoveredPrimaryIdx === idx;
                  const dimmed = hoveredPrimaryIdx !== null && !isHovered;

                  return (
                    <li key={item.label}>
                      <Link
                        href={item.href}
                        onClick={(e) => handleNavClick(item, e)}
                        onMouseEnter={() => setHoveredPrimaryIdx(idx)}
                        onMouseLeave={() => setHoveredPrimaryIdx(null)}
                        className="iw-liquid-primary-link"
                        style={{
                          color: isHovered
                            ? isLight
                              ? 'var(--hig-tint)'
                              : 'var(--hig-tint)'
                            : isLight
                              ? '#111827'
                              : '#ffffff',
                          opacity: easedP * (dimmed ? 0.34 : 1),
                          transform: `translate3d(${((1 - easedP) * 56 + (isHovered ? 12 : 0)).toFixed(1)}px, 0, 0)`,
                        }}
                      >
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>

              <div
                className="iw-liquid-secondary-row"
                style={{
                  opacity: Math.max(0, Math.min(1, (menuRevealProgress - 0.35) / 0.65)),
                  transform: `translate3d(${((1 - menuRevealProgress) * 30).toFixed(1)}px, 0, 0)`,
                }}
              >
                {SECONDARY_NAV_ITEMS.map((item, idx) => {
                  const isActive =
                    hoveredSecondaryIdx !== null ? hoveredSecondaryIdx === idx : idx === 0;
                  if (item.isExternal) {
                    return (
                      <a
                        key={item.label}
                        href={item.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => toggleMenu(false)}
                        onMouseEnter={() => setHoveredSecondaryIdx(idx)}
                        onMouseLeave={() => setHoveredSecondaryIdx(null)}
                        className="iw-liquid-secondary-link"
                        style={{
                          color: isActive
                            ? isLight
                              ? 'var(--hig-tint)'
                              : 'var(--hig-tint)'
                            : isLight
                              ? '#6b7280'
                              : 'rgba(255, 255, 255, 0.48)',
                        }}
                      >
                        {item.label}
                      </a>
                    );
                  }
                  return (
                    <Link
                      key={item.label}
                      href={item.href}
                      onClick={(e) => handleNavClick(item, e)}
                      onMouseEnter={() => setHoveredSecondaryIdx(idx)}
                      onMouseLeave={() => setHoveredSecondaryIdx(null)}
                      className="iw-liquid-secondary-link"
                      style={{
                        color: isActive
                          ? isLight
                            ? 'var(--hig-tint)'
                            : 'var(--hig-tint)'
                          : isLight
                            ? '#6b7280'
                            : 'rgba(255, 255, 255, 0.48)',
                      }}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </div>
            </nav>
          </div>

          <div aria-hidden="true" style={{ height: 12 }} />
        </div>

        {/* Top-Layer Theme-Matched Right-Edge Close Meniscus */}
        <svg
          ref={closeSvgRef}
          className="iw-liquid-svg"
          preserveAspectRatio="none"
          style={{ zIndex: 9015 }}
        >
          <path
            ref={whiteClosePathRef}
            fill={isLight ? '#eceef2' : '#191920'}
            stroke={isLight ? 'rgba(17, 24, 39, 0.16)' : 'rgba(255, 255, 255, 0.16)'}
            strokeWidth="1"
            d=""
            style={{ opacity: 0 }}
          />
        </svg>
      </div>

      {/* Closed State: Right-Edge Organic Black Curve Hamburger Trigger */}
      <button
        ref={openBtnRef}
        type="button"
        aria-label="Open navigation menu"
        aria-expanded={isOpen}
        className="iw-edge-trigger"
        onClick={() => toggleMenu(true)}
        onPointerEnter={() => {
          animRef.current.hoverTarget = 1;
          animRef.current.schedule();
        }}
        onPointerMove={handleEdgePointerMove}
        onPointerLeave={() => {
          animRef.current.hoverTarget = 0;
          animRef.current.mouseYRatio = 0.5;
          animRef.current.schedule();
        }}
        style={{
          transform: 'translate3d(0, -50%, 0)',
          pointerEvents: isOpen ? 'none' : 'auto',
        }}
      >
        <span className="iw-hamburger-bars" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      </button>

      {/* Open State: Right-Edge Inverse White Curve Close Trigger */}
      <button
        ref={closeBtnRef}
        type="button"
        aria-label="Close navigation menu"
        className="iw-edge-trigger"
        onClick={() => toggleMenu(false)}
        onPointerEnter={() => {
          animRef.current.hoverTarget = 1;
          animRef.current.schedule();
        }}
        onPointerMove={handleEdgePointerMove}
        onPointerLeave={() => {
          animRef.current.hoverTarget = 0;
          animRef.current.mouseYRatio = 0.5;
          animRef.current.schedule();
        }}
        style={{
          opacity: 0,
          transform: 'translate3d(18px, -50%, 0)',
          pointerEvents: 'none',
        }}
      >
        <span className="iw-close-glyph" aria-hidden="true" />
      </button>
    </>
  );
}
