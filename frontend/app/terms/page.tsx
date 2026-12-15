'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import IWalletLogo from '../components/IWalletLogo';
import { IWALLET_PLATFORM_FEE_PCT } from '../utils/constants';

const EFFECTIVE_DATE = 'December 15, 2026';

type SectionIconId =
  | 'globe'
  | 'shield'
  | 'layers'
  | 'fee'
  | 'sparkles'
  | 'alert'
  | 'lock'
  | 'check'
  | 'scale'
  | 'mail';

interface TermsClause {
  id: string;
  number: string;
  title: string;
  icon: SectionIconId;
  paragraphs: React.ReactNode[];
  bullets?: React.ReactNode[];
  closingParagraph?: React.ReactNode;
}

function TocIcon({ id, active }: { id: SectionIconId; active: boolean }) {
  const stroke = active ? 'var(--terms-accent-text)' : 'currentColor';
  const props = {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke,
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    style: { flexShrink: 0, transition: 'stroke 180ms ease' },
  };

  switch (id) {
    case 'globe':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M2.5 12h19" />
          <path d="M12 2.5a14.5 14.5 0 0 1 0 19" />
          <path d="M12 2.5a14.5 14.5 0 0 0 0 19" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...props}>
          <path d="M12 2.5 4.5 5.8v5.7c0 5 3.2 9.4 7.5 10.7 4.3-1.3 7.5-5.7 7.5-10.7V5.8L12 2.5z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...props}>
          <polygon points="12 3 21 7.5 12 12 3 7.5 12 3" />
          <polyline points="3 12 12 16.5 21 12" />
          <polyline points="3 16.5 12 21 21 16.5" />
        </svg>
      );
    case 'fee':
      return (
        <svg {...props}>
          <line x1="19" y1="5" x2="5" y2="19" />
          <circle cx="6.5" cy="6.5" r="2.5" />
          <circle cx="17.5" cy="17.5" r="2.5" />
        </svg>
      );
    case 'sparkles':
      return (
        <svg {...props}>
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
          <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
        </svg>
      );
    case 'alert':
      return (
        <svg {...props}>
          <path d="M10.3 3.6 2.1 18a2 2 0 0 0 1.7 3h16.4a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...props}>
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case 'check':
      return (
        <svg {...props}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
          <path d="m8.5 12 2.3 2.3 4.7-4.8" />
        </svg>
      );
    case 'scale':
      return (
        <svg {...props}>
          <path d="M12 3v18" />
          <path d="M5 7h14" />
          <path d="M5 7 2.5 13h5L5 7z" />
          <path d="M19 7l-2.5 6h5L19 7z" />
          <path d="M8 21h8" />
        </svg>
      );
    case 'mail':
      return (
        <svg {...props}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </svg>
      );
  }
}

const CLAUSES: TermsClause[] = [
  {
    id: 'general-terms',
    number: '01',
    title: 'General Terms',
    icon: 'globe',
    paragraphs: [
      'These Terms & Conditions (“Terms”) outline the rules and regulations governing your access to and use of the iWallet web application, voice studio, AI execution agents, and related non-custodial interfaces (collectively, the “Platform”).',
      'By signing in with Google, registering a hardware Passkey, or executing transactions through iWallet, you confirm that you accept these Terms in full, are at least 18 years old (or the age of legal majority in your jurisdiction), and are legally permitted to interact with public blockchain networks.',
    ],
  },
  {
    id: 'non-custodial-custody',
    number: '02',
    title: 'Non-Custodial Vaults & Passkeys',
    icon: 'shield',
    paragraphs: [
      'iWallet is strictly non-custodial software. We never take possession of your digital assets, never store unencrypted seed phrases on our servers, and cannot unilaterally withdraw funds from your vaults.',
    ],
    bullets: [
      'High-privilege actions — including spending cap changes, allowlist edits, and direct owner transfers — require explicit authorization from your WebAuthn Passkey or wallet signature.',
      'Delegated AI agent execution operates strictly inside deterministic on-chain spending limits verified by zero-knowledge Groth16 proofs across supported networks — including Sui Move (IIdentityV2), Solana ZK Vaults / Pinocchio PTB Router policies, and additional chains as integrated.',
      'Confirmed blockchain transactions are permanent and irreversible; you remain solely responsible for maintaining access to your Passkey devices and local recovery credentials.',
    ],
  },
  {
    id: 'networks-protocols',
    number: '03',
    title: 'Multi-Chain Networks & Protocols',
    icon: 'layers',
    paragraphs: [
      'The Platform provides unified routing, balance inspection, and market intelligence across independent public blockchains and decentralized liquidity venues:',
    ],
    bullets: [
      'Sui Network: DeepBook V3 CLOB, Cetus, Aftermath, 7K, Bluefin, Walrus / Mysten Seal, SuiNS, and native Sui MultiSig treasuries.',
      'Solana Network: Jupiter V6 swaps, Drift & Jupiter Perps, Squads V4 Multisig treasuries, and Pinocchio atomic Programmable Transaction Blocks (PTBs).',
      'Prediction & Intelligence Feeds: Polymarket on-chain event markets, Hyperliquid perpetual pricing, and CoinGecko market & pool analytics.',
      'Expanding Multi-Chain Ecosystem: Additional Layer-1 and Layer-2 networks, bridges, and liquidity protocols integrated into iWallet over time are governed by these same Terms.',
    ],
    closingParagraph:
      'iWallet does not operate, control, or guarantee third-party smart contracts, liquidity pools, bridges, oracles, or RPC providers. Testnet and Devnet assets hold no monetary value; Mainnet transactions involve real economic risk.',
  },
  {
    id: 'service-fees',
    number: '04',
    title: 'Service & Trading Fee Schedule',
    icon: 'fee',
    paragraphs: [
      <>
        To support relayer infrastructure, gas sponsorship pipelines, and real-time market
        intelligence, an interim universal service fee of{' '}
        <strong style={{ color: 'var(--terms-text)', fontWeight: 600 }}>
          {IWALLET_PLATFORM_FEE_PCT}%
        </strong>{' '}
        (0.1 basis points, or 10 parts per million) applies to executed transactions routed through
        iWallet services across supported chains.
      </>,
    ],
    bullets: [
      'Collected atomically within the same on-chain transaction wherever supported (swaps, transfers, bulk payouts, perpetuals, prediction market orders, and Solana PTBs).',
      'Dust transfers whose computed fee rounds below 1 indivisible base unit incur zero platform fee.',
      'Third-party decentralized exchange fees, market spread, perpetual funding rates, and underlying network gas costs apply independently of iWallet’s service fee.',
    ],
  },
  {
    id: 'ai-analytics',
    number: '05',
    title: 'AI Agent & Informational Analytics',
    icon: 'sparkles',
    paragraphs: [
      'iWallet offers conversational AI, hands-free voice execution, token due-diligence memos, “Why did it move?” alerts, 6-factor quantitative prediction grades, Half-Kelly stake framing, and interactive ECharts visualizations.',
      'All AI analysis, risk scores, probabilities, and market briefs are automated software outputs provided solely for informational and decision-support purposes. Nothing generated by the Platform constitutes financial, investment, legal, or tax advice.',
    ],
  },
  {
    id: 'risk-disclosure',
    number: '06',
    title: 'Trading, Perps & Betting Risk',
    icon: 'alert',
    paragraphs: [
      'Digital assets, leveraged perpetual contracts, and on-chain prediction markets carry substantial risk of partial or total loss. You acknowledge and accept the following risks before transacting:',
    ],
    bullets: [
      'Rapid price volatility, orderbook slippage, thin pool liquidity, and automated liquidation of leveraged margin positions.',
      'Smart-contract defects, third-party protocol exploits, bridge delays, or oracle resolution disputes on external venues.',
      'Jurisdictional restrictions governing leveraged derivatives or event prediction markets — you are solely responsible for ensuring compliance with local laws.',
    ],
    closingParagraph:
      'Defensive guardrails such as RiskGuard leverage caps, CoinGecko pre-trade price-deviation checks, and New-Pool Rug Shield screening reduce avoidable execution hazards but never guarantee profit or eliminate market loss.',
  },
  {
    id: 'privacy-communications',
    number: '07',
    title: 'Your Privacy & Market Emails',
    icon: 'lock',
    paragraphs: [
      'We collect only the minimal account metadata needed to bind your Google identity, Passkey credentials, chain network selection, watchlists, and isolated workspace preferences. We never sell or broker user data to advertisers.',
      'If you opt in to Market Updates & Trade Alerts during onboarding, iWallet may email breaking headlines, significant price moves, new network availability, and product announcements to your registered email address. You may opt out at any time in Settings → Watchers & Alerts or via the unsubscribe link in any message.',
    ],
  },
  {
    id: 'acceptable-use',
    number: '08',
    title: 'Acceptable Use & Compliance',
    icon: 'check',
    paragraphs: [
      'You agree not to use iWallet to engage in unlawful conduct, sanctions evasion, wash trading, market manipulation, unauthorized scraping, denial-of-service attacks, or smart-contract exploitation.',
      'We reserve the right to limit or suspend Interface access where necessary to comply with applicable law or safeguard infrastructure integrity. Any interface restriction never affects your underlying non-custodial on-chain ownership.',
    ],
  },
  {
    id: 'disclaimer-liability',
    number: '09',
    title: 'Disclaimer & Liability',
    icon: 'scale',
    paragraphs: [
      'The Platform is provided “as is” and “as available,” without warranties of any kind, whether express, implied, or statutory, including warranties of merchantability, fitness for a particular purpose, uninterrupted availability, or non-infringement.',
      'To the maximum extent permitted by applicable law, iWallet and its contributors shall not be liable for any indirect, incidental, special, consequential, or punitive damages, or any loss of digital assets, profits, revenue, or data resulting from your use of the Platform or third-party blockchain protocols.',
    ],
  },
  {
    id: 'updates-contact',
    number: '10',
    title: 'Updates & Official Channel',
    icon: 'mail',
    paragraphs: [
      'We may revise these Terms periodically as new blockchains, fiat on-ramps, or protocol integrations go live. Material revisions will be reflected by an updated effective date at the top of this page.',
      <>
        For official updates, inquiries, or security disclosures, reach us on X at{' '}
        <a
          href="https://x.com/iwalletfi"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            color: 'var(--terms-accent-text)',
            fontWeight: 550,
            textDecoration: 'none',
          }}
        >
          @iwalletfi
        </a>
        .
      </>,
    ],
  },
];

export default function TermsPage() {
  const [activeId, setActiveId] = useState<string>(CLAUSES[0]!.id);
  const [scrolled, setScrolled] = useState(false);
  const [entered, setEntered] = useState(false);
  const [visibleMap, setVisibleMap] = useState<Record<string, boolean>>({});
  const [isCompact, setIsCompact] = useState(false);
  const progressBarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const syncViewport = () => setIsCompact(window.innerWidth < 860);
    syncViewport();
    window.addEventListener('resize', syncViewport);
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.cancelAnimationFrame(raf);
    };
  }, []);

  // Home-page GPU scroll progress hairline + floating glass topbar
  useEffect(() => {
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const y = window.scrollY || 0;
        setScrolled(y > 24);
        const docH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const pct = Math.max(0, Math.min(1, y / docH));
        if (progressBarRef.current) {
          progressBarRef.current.style.transform = `scaleX(${pct.toFixed(4)})`;
        }
      });
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Smooth scroll-spy + home-page reveal-up motion per clause
  useEffect(() => {
    const revealObs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.target.id) {
            setVisibleMap((prev) => (prev[e.target.id] ? prev : { ...prev, [e.target.id]: true }));
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.04 }
    );

    const spyObs = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target?.id) {
          setActiveId(visible[0].target.id);
        }
      },
      { rootMargin: '-96px 0px -65% 0px', threshold: 0.05 }
    );

    for (const c of CLAUSES) {
      const el = document.getElementById(c.id);
      if (el) {
        revealObs.observe(el);
        spyObs.observe(el);
      }
    }
    return () => {
      revealObs.disconnect();
      spyObs.disconnect();
    };
  }, []);

  const scrollToClause = (id: string) => {
    setActiveId(id);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="iw-terms-root">
      <style>{`
        .iw-terms-root,
        .iw-terms-root *,
        .iw-terms-root *::before,
        .iw-terms-root *::after {
          box-sizing: border-box;
        }
        /* Responsive theme tokens synced automatically with html[data-theme="light" | "dark"] */
        .iw-terms-root {
          --terms-bg: #ffffff;
          --terms-surface: #f7f6f2;
          --terms-surface-hover: rgba(17, 24, 39, 0.04);
          --terms-footer-bg: #f9fafb;
          --terms-topbar-glass: rgba(255, 255, 255, 0.84);
          --terms-border: #eceef2;
          --terms-border-subtle: #f1f2f5;
          --terms-text: #111827;
          --terms-text-body: #4b5563;
          --terms-text-muted: #6b7280;
          --terms-text-subtle: #9ca3af;
          --terms-accent: #fb3401;
          --terms-accent-text: #d42b00;
          --terms-accent-soft: rgba(251, 52, 1, 0.075);
          --terms-ambient: radial-gradient(ellipse at center, rgba(251, 52, 1, 0.07) 0%, rgba(251, 52, 1, 0) 68%);
          --terms-grain-dot: rgba(17, 24, 39, 0.32);
          --terms-grain-opacity: 0.024;
          --terms-progress-track: rgba(17, 24, 39, 0.05);

          min-height: 100dvh;
          background: var(--terms-bg);
          color: var(--terms-text);
          position: relative;
          overflow-x: clip;
          display: flex;
          flex-direction: column;
          transition: background-color 0.25s ease, color 0.25s ease;
        }
        html[data-theme="dark"] .iw-terms-root {
          --terms-bg: #0a0a0a;
          --terms-surface: rgba(255, 255, 255, 0.028);
          --terms-surface-hover: rgba(255, 255, 255, 0.04);
          --terms-footer-bg: #080808;
          --terms-topbar-glass: rgba(10, 10, 10, 0.82);
          --terms-border: rgba(255, 255, 255, 0.08);
          --terms-border-subtle: rgba(255, 255, 255, 0.06);
          --terms-text: #f5f5f5;
          --terms-text-body: #a3a3a3;
          --terms-text-muted: #7c7c7c;
          --terms-text-subtle: #5a5a5a;
          --terms-accent: #fb3401;
          --terms-accent-text: #ff5c2b;
          --terms-accent-soft: rgba(251, 52, 1, 0.09);
          --terms-ambient: radial-gradient(ellipse at center, rgba(251, 52, 1, 0.11) 0%, rgba(251, 52, 1, 0) 68%);
          --terms-grain-dot: rgba(255, 255, 255, 0.7);
          --terms-grain-opacity: 0.04;
          --terms-progress-track: rgba(255, 255, 255, 0.04);
        }
        .iw-terms-grain {
          position: fixed;
          inset: 0;
          pointer-events: none;
          opacity: var(--terms-grain-opacity);
          background-image: radial-gradient(var(--terms-grain-dot) 0.55px, transparent 0.55px);
          background-size: 3px 3px;
          z-index: 15;
        }
        .iw-terms-ambient {
          position: fixed;
          top: -220px;
          left: 50%;
          transform: translateX(-50%);
          width: min(960px, 110vw);
          height: 460px;
          background: var(--terms-ambient);
          pointer-events: none;
          z-index: 0;
        }
        .iw-terms-progress {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          height: 1.5px;
          z-index: 60;
          pointer-events: none;
          background: var(--terms-progress-track);
        }
        .iw-terms-progress-bar {
          width: 100%;
          height: 100%;
          background: var(--terms-accent);
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
        }
        .iw-terms-topbar-wrap {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 40;
          background: transparent;
          border-bottom: 1px solid transparent;
          transition: background 0.32s ease, border-color 0.32s ease, backdrop-filter 0.32s ease;
        }
        .iw-terms-topbar-wrap[data-scrolled="true"] {
          background: var(--terms-topbar-glass);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          border-bottom-color: var(--terms-border);
        }
        .iw-terms-topbar {
          width: 100%;
          max-width: 1060px;
          margin: 0 auto;
          padding: 14px 28px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
        }
        .iw-terms-nav-link {
          color: var(--terms-text-muted);
          font-size: 12.5px;
          font-weight: 450;
          text-decoration: none;
          transition: color 0.16s ease;
          white-space: nowrap;
        }
        .iw-terms-nav-link:hover {
          color: var(--terms-accent-text);
        }
        .iw-terms-reveal {
          opacity: 0;
          transform: translate3d(0, 18px, 0);
          transition: opacity 0.65s cubic-bezier(0.22, 1, 0.36, 1),
            transform 0.65s cubic-bezier(0.22, 1, 0.36, 1);
          will-change: opacity, transform;
        }
        .iw-terms-reveal[data-visible="true"] {
          opacity: 1;
          transform: translate3d(0, 0, 0);
        }
        .iw-terms-stat {
          padding: 12px 14px;
          border-radius: 4px;
          background: var(--terms-surface);
          border: 1px solid var(--terms-border);
          transition: border-color 0.18s ease, transform 0.18s ease;
        }
        .iw-terms-stat:hover {
          border-color: rgba(251, 52, 1, 0.34);
          transform: translateY(-1px);
        }
        .iw-terms-toc-btn {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 8px 10px;
          border-radius: 4px;
          border: none;
          border-left: 1.5px solid transparent;
          background: transparent;
          color: var(--terms-text-muted);
          font-size: 12.5px;
          font-weight: 450;
          text-align: left;
          cursor: pointer;
          transition: color 0.18s ease, background 0.18s ease, border-color 0.18s ease;
        }
        .iw-terms-toc-btn:hover {
          color: var(--terms-text);
          background: var(--terms-surface-hover);
        }
        .iw-terms-toc-btn[data-active="true"] {
          color: var(--terms-text);
          font-weight: 600;
          border-left-color: var(--terms-accent);
          background: var(--terms-accent-soft);
        }
        @media (prefers-reduced-motion: reduce) {
          .iw-terms-reveal {
            opacity: 1;
            transform: none;
            transition: none;
          }
        }
      `}</style>

      {/* Subtle Editorial Grain & Top Vermilion Ambiance */}
      <div className="iw-terms-grain" aria-hidden="true" />
      <div className="iw-terms-ambient" aria-hidden="true" />

      {/* Top Vermilion Scroll Progress Hairline */}
      <div className="iw-terms-progress" aria-hidden="true">
        <div ref={progressBarRef} className="iw-terms-progress-bar" />
      </div>

      {/* Fixed Minimalist Floating Glass Topbar (NO banner, clean brand-only header) */}
      <div className="iw-terms-topbar-wrap" data-scrolled={scrolled ? 'true' : 'false'}>
        <header className="iw-terms-topbar">
          <Link
            href="/"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              minHeight: 36,
              textDecoration: 'none',
              color: 'var(--terms-text)',
              fontSize: 13,
              fontWeight: 550,
              letterSpacing: '-0.01em',
            }}
          >
            <IWalletLogo variant="mark" size={18} title="iWallet" />
            <span>iWallet</span>
            <span style={{ color: 'var(--terms-text-subtle)' }}>/</span>
            <span style={{ color: 'var(--terms-text-muted)', fontWeight: 400 }}>
              Terms &amp; Conditions
            </span>
          </Link>
        </header>
      </div>

      {/* Main 2-Column Editorial Canvas (Zero Banner — Direct Clean Entry) */}
      <main
        style={{
          position: 'relative',
          zIndex: 2,
          flex: 1,
          maxWidth: 1060,
          width: '100%',
          margin: '0 auto',
          padding: isCompact ? '100px 20px 64px' : '124px 28px 96px',
          display: 'grid',
          gridTemplateColumns: isCompact ? '1fr' : '248px minmax(0, 1fr)',
          gap: isCompact ? 28 : 56,
          alignItems: 'start',
        }}
      >
        {/* Left Column: Sticky Table of Contents with Icons */}
        <aside
          aria-label="Table of contents"
          className="iw-terms-reveal"
          data-visible={entered ? 'true' : 'false'}
          style={{
            position: isCompact ? 'relative' : 'sticky',
            top: isCompact ? undefined : 84,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            ...(isCompact
              ? {
                  padding: '16px',
                  borderRadius: 6,
                  background: 'var(--terms-surface)',
                  border: '1px solid var(--terms-border)',
                }
              : {}),
          }}
        >
          <div
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: 'var(--terms-text-muted)',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              paddingLeft: isCompact ? 0 : 10,
            }}
          >
            Table of contents
          </div>

          <nav style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {CLAUSES.map((clause) => {
              const active = activeId === clause.id;
              return (
                <button
                  key={clause.id}
                  type="button"
                  className="iw-terms-toc-btn"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => scrollToClause(clause.id)}
                >
                  <TocIcon id={clause.icon} active={active} />
                  <span style={{ lineHeight: 1.32 }}>{clause.title}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Column: Editorial Legal Prose with Staggered Scroll Reveals */}
        <article
          style={{
            minWidth: 0,
            maxWidth: 700,
            display: 'flex',
            flexDirection: 'column',
            gap: 42,
          }}
        >
          {/* Editorial Title + Key Facts Strip (Clean, Zero Banner Box) */}
          <div
            className="iw-terms-reveal"
            data-visible={entered ? 'true' : 'false'}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              paddingBottom: 30,
              borderBottom: '1px solid var(--terms-border)',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 10.5,
                fontWeight: 600,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: 'var(--terms-accent-text)',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
            >
              <span
                aria-hidden="true"
                style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--terms-accent)' }}
              />
              EFFECTIVE {EFFECTIVE_DATE.toUpperCase()}
            </div>

            <h1
              style={{
                margin: 0,
                fontFamily: "'Newsreader', Georgia, serif",
                fontSize: 'clamp(34px, 4.6vw, 48px)',
                fontWeight: 400,
                letterSpacing: '-0.025em',
                lineHeight: 1.08,
                color: 'var(--terms-text)',
              }}
            >
              Terms &amp; Conditions
            </h1>

            <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.72, color: 'var(--terms-text-body)' }}>
              Plain-English rules governing your non-custodial Passkey &amp; zero-knowledge smart
              vaults, voice studio, multi-chain execution, and optional market update
              communications.
            </p>

            {/* Hairline 3-column summary row */}
            <div
              style={{
                marginTop: 8,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                gap: 10,
              }}
            >
              {[
                { k: 'CUSTODY', v: '100% Non-Custodial Passkey + ZK' },
                { k: 'INTERIM FEE', v: `${IWALLET_PLATFORM_FEE_PCT}% Universal (0.1 bps)` },
                { k: 'PRIVACY', v: 'Zero Data Sale · Opt-Out Anytime' },
              ].map((stat) => (
                <div key={stat.k} className="iw-terms-stat">
                  <div
                    style={{
                      fontSize: 9.5,
                      fontWeight: 600,
                      letterSpacing: '0.14em',
                      color: 'var(--terms-text-muted)',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    }}
                  >
                    {stat.k}
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 550,
                      color: 'var(--terms-text)',
                      marginTop: 4,
                    }}
                  >
                    {stat.v}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Scroll-Revealing Clauses */}
          {CLAUSES.map((clause, idx) => {
            const isVisible = idx < 2 ? entered : Boolean(visibleMap[clause.id]);
            return (
              <section
                key={clause.id}
                id={clause.id}
                className="iw-terms-reveal"
                data-visible={isVisible ? 'true' : 'false'}
                style={{
                  scrollMarginTop: 88,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  paddingBottom: 34,
                  borderBottom: '1px solid var(--terms-border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--terms-accent-text)',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      letterSpacing: '0.08em',
                    }}
                  >
                    {clause.number}
                  </span>
                  <h2
                    style={{
                      margin: 0,
                      fontSize: 20,
                      fontWeight: 600,
                      letterSpacing: '-0.02em',
                      color: 'var(--terms-text)',
                      lineHeight: 1.25,
                    }}
                  >
                    {clause.title}
                  </h2>
                </div>

                {clause.paragraphs.map((p, pIdx) => (
                  <p
                    key={pIdx}
                    style={{
                      margin: 0,
                      fontSize: 14,
                      lineHeight: 1.76,
                      color: 'var(--terms-text-body)',
                    }}
                  >
                    {p}
                  </p>
                ))}

                {clause.bullets && clause.bullets.length > 0 && (
                  <ul
                    style={{
                      margin: '2px 0',
                      paddingLeft: 18,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      fontSize: 13.8,
                      lineHeight: 1.7,
                      color: 'var(--terms-text-body)',
                    }}
                  >
                    {clause.bullets.map((b, bIdx) => (
                      <li key={bIdx} style={{ paddingLeft: 4 }}>
                        {b}
                      </li>
                    ))}
                  </ul>
                )}

                {clause.closingParagraph && (
                  <p
                    style={{
                      margin: 0,
                      fontSize: 14,
                      lineHeight: 1.76,
                      color: 'var(--terms-text-body)',
                    }}
                  >
                    {clause.closingParagraph}
                  </p>
                )}
              </section>
            );
          })}
        </article>
      </main>

      {/* Theme-Responsive Minimalist 4-Column Footer */}
      <footer
        style={{
          position: 'relative',
          zIndex: 2,
          background: 'var(--terms-footer-bg)',
          borderTop: '1px solid var(--terms-border)',
          padding: isCompact ? '36px 20px 28px' : '48px 28px 32px',
          transition: 'background-color 0.25s ease, border-color 0.25s ease',
        }}
      >
        <div
          style={{
            maxWidth: 1060,
            margin: '0 auto',
            display: 'grid',
            gridTemplateColumns: isCompact ? '1fr 1fr' : '1.5fr 1fr 1fr 1.1fr',
            gap: 28,
            paddingBottom: 30,
            borderBottom: '1px solid var(--terms-border-subtle)',
          }}
        >
          <div
            style={{
              gridColumn: isCompact ? '1 / -1' : undefined,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <IWalletLogo variant="mark" size={18} title="iWallet" />
              <span
                style={{
                  fontSize: 14.5,
                  fontWeight: 600,
                  letterSpacing: '-0.02em',
                  color: 'var(--terms-text)',
                }}
              >
                iWallet
              </span>
            </div>
            <p
              style={{
                margin: 0,
                fontSize: 12.5,
                lineHeight: 1.6,
                color: 'var(--terms-text-muted)',
                maxWidth: 270,
              }}
            >
              One intelligent, non-custodial multi-chain smart wallet for autonomous finance,
              real-time market intelligence, and voice execution.
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
            <div style={{ fontWeight: 600, color: 'var(--terms-text)', marginBottom: 2 }}>
              Platform
            </div>
            <Link href="/" className="iw-terms-nav-link">
              Studio
            </Link>
            <a
              href="#service-fees"
              onClick={(e) => {
                e.preventDefault();
                scrollToClause('service-fees');
              }}
              className="iw-terms-nav-link"
            >
              Fee Schedule
            </a>
            <a
              href="#privacy-communications"
              onClick={(e) => {
                e.preventDefault();
                scrollToClause('privacy-communications');
              }}
              className="iw-terms-nav-link"
            >
              Privacy
            </a>
            <Link
              href="/terms"
              style={{ color: 'var(--terms-accent-text)', fontWeight: 550, textDecoration: 'none' }}
            >
              Terms &amp; Conditions
            </Link>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
            <div style={{ fontWeight: 600, color: 'var(--terms-text)', marginBottom: 2 }}>
              Capabilities
            </div>
            <span style={{ color: 'var(--terms-text-muted)' }}>Multi-Chain ZK Vaults</span>
            <span style={{ color: 'var(--terms-text-muted)' }}>Graded Prediction Markets</span>
            <span style={{ color: 'var(--terms-text-muted)' }}>Multi-Chain Perpetuals</span>
            <span style={{ color: 'var(--terms-text-muted)' }}>Multi-Chain MultiSig Treasuries</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
            <div style={{ fontWeight: 600, color: 'var(--terms-text)', marginBottom: 2 }}>
              Connect
            </div>
            <a
              href="https://x.com/iwalletfi"
              target="_blank"
              rel="noopener noreferrer"
              className="iw-terms-nav-link"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: 'fit-content' }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
              <span>@iwalletfi</span>
            </a>
            <span style={{ color: 'var(--terms-text-subtle)' }}>
              Autonomous 24/7 Infrastructure
            </span>
          </div>
        </div>

        <div
          style={{
            maxWidth: 1060,
            margin: '18px auto 0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
            fontSize: 11.5,
            color: 'var(--terms-text-subtle)',
          }}
        >
          <span>© {new Date().getFullYear()} iWallet. All rights reserved.</span>
          <Link
            href="/"
            style={{ color: 'var(--terms-accent-text)', fontWeight: 550, textDecoration: 'none' }}
          >
            Return to Studio →
          </Link>
        </div>
      </footer>
    </div>
  );
}
