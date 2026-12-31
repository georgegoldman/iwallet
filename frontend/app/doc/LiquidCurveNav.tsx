'use client';

import React, { useCallback, useEffect, useState } from 'react';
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
 * Apple HIG Floating Top-Right Navigation Pill + Frosted Full-Screen Editorial Overlay.
 * Sits cleanly on the top header grid aligned with the top-left brand mark so the
 * full-bleed hero canvas & orbital wave flow 100% unobstructed edge-to-edge.
 */
export default function LiquidCurveNav({ context = 'doc' }: { context?: 'home' | 'doc' } = {}) {
  const router = useRouter();
  const { theme } = useStudioTheme();
  const isLight = !theme.isDark;
  const activeNavItems = context === 'home' ? HOME_NAV_ITEMS : PRIMARY_NAV_ITEMS;
  const [isOpen, setIsOpen] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const closeMenu = useCallback(() => {
    setIsOpen(false);
    setHoveredIdx(null);
  }, []);

  // Lock background scroll while menu overlay is open & support Escape key
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, closeMenu]);

  const handleNavClick = useCallback(
    (item: NavLinkItem, e: React.MouseEvent<HTMLAnchorElement>) => {
      if (item.isExternal) {
        closeMenu();
        return;
      }
      if (item.isRoute) {
        closeMenu();
        return;
      }
      if (item.href.startsWith('#')) {
        e.preventDefault();
        const targetId = item.href.slice(1);
        closeMenu();
        const existingEl = document.getElementById(targetId);
        if (existingEl) {
          window.setTimeout(() => {
            existingEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 180);
        } else {
          window.setTimeout(() => {
            router.push(context === 'home' ? `/${item.href}` : `/doc${item.href}`);
          }, 160);
        }
      }
    },
    [context, router, closeMenu]
  );

  return (
    <>
      <style>{`
        .iw-topnav-dock {
          position: fixed;
          top: calc(14px + env(safe-area-inset-top, 0px));
          right: max(16px, calc((100vw - 1040px) / 2 + 24px));
          z-index: 9030;
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .iw-topnav-pill {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          padding: 4px;
          border-radius: 9999px;
          background: ${isLight ? 'rgba(255, 255, 255, 0.78)' : 'rgba(24, 24, 27, 0.76)'};
          border: 1px solid ${isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.12)'};
          box-shadow: ${isLight ? '0 4px 18px rgba(15, 23, 42, 0.06)' : '0 8px 24px rgba(0, 0, 0, 0.36)'};
          backdrop-filter: saturate(180%) blur(20px);
          -webkit-backdrop-filter: saturate(180%) blur(20px);
        }
        .iw-topnav-link {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 32px;
          padding: 0 12px;
          border-radius: 9999px;
          text-decoration: none;
          font-family: var(--iw-font-sans);
          font-size: 13px;
          font-weight: 500;
          letter-spacing: -0.01em;
          color: ${isLight ? '#3f3f46' : '#d4d4d8'};
          transition: background-color 160ms ease, color 160ms ease;
        }
        .iw-topnav-link:hover {
          background: ${isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.09)'};
          color: ${isLight ? '#09090b' : '#ffffff'};
        }
        .iw-topnav-cta {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 32px;
          padding: 0 14px;
          border-radius: 9999px;
          text-decoration: none;
          font-family: var(--iw-font-sans);
          font-size: 13px;
          font-weight: 600;
          letter-spacing: -0.01em;
          background: ${isLight ? '#18181b' : '#f4f4f5'};
          color: ${isLight ? '#ffffff' : '#09090b'};
          transition: transform 140ms cubic-bezier(0.25, 0.1, 0.25, 1), opacity 160ms ease;
        }
        .iw-topnav-cta:hover {
          opacity: 0.9;
        }
        .iw-topnav-cta:active {
          transform: scale(0.96);
        }
        .iw-topnav-menu-btn {
          appearance: none;
          width: 40px;
          height: 40px;
          border-radius: 9999px;
          border: 1px solid ${isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.14)'};
          background: ${isLight ? 'rgba(255, 255, 255, 0.82)' : 'rgba(24, 24, 27, 0.78)'};
          box-shadow: ${isLight ? '0 4px 18px rgba(15, 23, 42, 0.06)' : '0 8px 24px rgba(0, 0, 0, 0.36)'};
          backdrop-filter: saturate(180%) blur(20px);
          -webkit-backdrop-filter: saturate(180%) blur(20px);
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 0;
          outline: none;
          -webkit-tap-highlight-color: transparent;
          transition: transform 160ms cubic-bezier(0.25, 0.1, 0.25, 1), background-color 160ms ease;
        }
        .iw-topnav-menu-btn:hover {
          background: ${isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(39, 39, 42, 0.9)'};
        }
        .iw-topnav-menu-btn:active {
          transform: scale(0.94);
        }
        .iw-topnav-bars {
          display: flex;
          flex-direction: column;
          gap: 4px;
          width: 15px;
        }
        .iw-topnav-bars span {
          display: block;
          height: 1.6px;
          width: 100%;
          border-radius: 1px;
          background: ${isLight ? '#18181b' : '#f4f4f5'};
          transition: transform 200ms ease, opacity 160ms ease;
        }
        .iw-topnav-close-x {
          position: relative;
          width: 14px;
          height: 14px;
        }
        .iw-topnav-close-x::before,
        .iw-topnav-close-x::after {
          content: '';
          position: absolute;
          top: 50%;
          left: 0;
          width: 100%;
          height: 1.7px;
          border-radius: 1px;
          background: ${isLight ? '#18181b' : '#f4f4f5'};
        }
        .iw-topnav-close-x::before {
          transform: translateY(-50%) rotate(45deg);
        }
        .iw-topnav-close-x::after {
          transform: translateY(-50%) rotate(-45deg);
        }

        .iw-hig-nav-overlay {
          position: fixed;
          inset: 0;
          z-index: 9020;
          background: ${isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(9, 9, 11, 0.94)'};
          backdrop-filter: saturate(180%) blur(28px);
          -webkit-backdrop-filter: saturate(180%) blur(28px);
          color: ${isLight ? '#09090b' : '#ffffff'};
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: calc(20px + env(safe-area-inset-top, 0px)) max(24px, calc((100vw - 1040px) / 2 + 24px)) calc(32px + env(safe-area-inset-bottom, 0px));
          transition: opacity 260ms cubic-bezier(0.22, 1, 0.36, 1), visibility 260ms ease;
        }
        .iw-hig-nav-brand {
          display: inline-flex;
          align-items: center;
          gap: 9px;
          text-decoration: none;
          color: ${isLight ? '#09090b' : '#ffffff'};
          font-size: 15px;
          font-weight: 600;
          letter-spacing: -0.025em;
          width: fit-content;
          min-height: 36px;
        }
        .iw-hig-nav-center {
          flex: 1;
          display: flex;
          flex-direction: column;
          justify-content: center;
          max-width: 680px;
          margin: 0 auto;
          width: 100%;
          gap: 32px;
        }
        .iw-hig-nav-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .iw-hig-nav-primary {
          display: inline-block;
          font-family: var(--iw-font-sans);
          font-size: clamp(24px, 3.4vw, 38px);
          font-weight: 550;
          line-height: 1.26;
          letter-spacing: -0.03em;
          text-decoration: none;
          transition: transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease, color 180ms ease;
        }
        .iw-hig-nav-secondary-row {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 22px;
          padding-top: 16px;
          border-top: 1px solid ${isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.12)'};
        }
        .iw-hig-nav-secondary {
          font-size: 13.5px;
          font-weight: 500;
          text-decoration: none;
          color: ${isLight ? '#52525b' : 'rgba(255, 255, 255, 0.64)'};
          transition: color 160ms ease;
        }
        .iw-hig-nav-secondary:hover {
          color: ${isLight ? '#09090b' : '#ffffff'};
        }

        .iw-topnav-mobile-cta {
          display: none;
        }
        @media (max-width: 720px) {
          .iw-topnav-dock {
            top: calc(12px + env(safe-area-inset-top, 0px));
            right: 14px;
            gap: 6px;
          }
          .iw-topnav-pill {
            display: none;
          }
          .iw-topnav-mobile-cta {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            height: 38px;
            padding: 0 14px;
            border-radius: 9999px;
            text-decoration: none;
            font-family: var(--iw-font-sans);
            font-size: 13px;
            font-weight: 600;
            letter-spacing: -0.01em;
            background: ${isLight ? '#18181b' : '#f4f4f5'};
            color: ${isLight ? '#ffffff' : '#09090b'};
            box-shadow: ${isLight ? '0 4px 14px rgba(15, 23, 42, 0.14)' : '0 6px 18px rgba(0, 0, 0, 0.36)'};
            transition: transform 140ms cubic-bezier(0.25, 0.1, 0.25, 1), opacity 160ms ease;
          }
          .iw-topnav-mobile-cta:active {
            transform: scale(0.95);
          }
          .iw-topnav-menu-btn {
            width: 38px;
            height: 38px;
          }
          .iw-hig-nav-overlay {
            padding: calc(16px + env(safe-area-inset-top, 0px)) 20px calc(28px + env(safe-area-inset-bottom, 0px));
          }
          .iw-hig-nav-center {
            align-items: center;
            text-align: center;
          }
          .iw-hig-nav-list {
            align-items: center;
            gap: 8px;
          }
          .iw-hig-nav-secondary-row {
            justify-content: center;
          }
        }
      `}</style>

      {/* Top-Right Floating Apple HIG Pill Navigation — ZERO right-edge curtain interfering with the wave */}
      <div className="iw-topnav-dock">
        {!isOpen && (
          <>
            <nav className="iw-topnav-pill" aria-label="Quick navigation">
              {context !== 'doc' && (
                <Link href="/doc" className="iw-topnav-link">
                  Docs
                </Link>
              )}
              <Link href="/login" className="iw-topnav-link">
                Log in
              </Link>
              <Link href="/signup" className="iw-topnav-cta">
                Get Started
              </Link>
            </nav>
            <Link href="/signup" className="iw-topnav-mobile-cta">
              Start
            </Link>
          </>
        )}

        <button
          type="button"
          aria-label={isOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={isOpen}
          className="iw-topnav-menu-btn"
          onClick={() => setIsOpen((prev) => !prev)}
        >
          {isOpen ? (
            <span className="iw-topnav-close-x" aria-hidden="true" />
          ) : (
            <span className="iw-topnav-bars" aria-hidden="true">
              <span />
              <span />
            </span>
          )}
        </button>
      </div>

      {/* Frosted Apple HIG Full-Screen Navigation Overlay */}
      <div
        role="dialog"
        aria-modal={isOpen}
        aria-hidden={!isOpen}
        aria-label="Site navigation"
        className="iw-hig-nav-overlay"
        style={{
          opacity: isOpen ? 1 : 0,
          visibility: isOpen ? 'visible' : 'hidden',
          pointerEvents: isOpen ? 'auto' : 'none',
        }}
      >
        <Link
          href="/"
          onClick={(e) => {
            e.preventDefault();
            closeMenu();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="iw-hig-nav-brand"
        >
          <IWalletLogo variant="mark" size={18} />
          <span>iWallet</span>
        </Link>

        <nav className="iw-hig-nav-center" aria-label="Main navigation">
          <ul className="iw-hig-nav-list">
            {activeNavItems.map((item, idx) => {
              const isHovered = hoveredIdx === idx;
              const dimmed = hoveredIdx !== null && !isHovered;
              return (
                <li key={item.label}>
                  <Link
                    href={item.href}
                    onClick={(e) => handleNavClick(item, e)}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="iw-hig-nav-primary"
                    style={{
                      color: isLight ? '#09090b' : '#ffffff',
                      opacity: isOpen ? (dimmed ? 0.34 : 1) : 0,
                      transform: isOpen
                        ? `translate3d(${isHovered ? 8 : 0}px, 0, 0)`
                        : 'translate3d(0, 12px, 0)',
                      transitionDelay: isOpen ? `${idx * 28}ms` : '0ms',
                    }}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>

          <div className="iw-hig-nav-secondary-row">
            {SECONDARY_NAV_ITEMS.map((item) =>
              item.isExternal ? (
                <a
                  key={item.label}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={closeMenu}
                  className="iw-hig-nav-secondary"
                >
                  {item.label}
                </a>
              ) : (
                <Link
                  key={item.label}
                  href={item.href}
                  onClick={(e) => handleNavClick(item, e)}
                  className="iw-hig-nav-secondary"
                >
                  {item.label}
                </Link>
              )
            )}
          </div>
        </nav>

        <div aria-hidden="true" style={{ height: 12 }} />
      </div>
    </>
  );
}
