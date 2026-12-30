'use client';

import React, { useEffect, useRef, useState } from 'react';
import { SUPPORTED_CHAIN_LOGOS, TokenLogo } from './TokenLogo';

/**
 * Computes smooth [0..1] scroll progress for a section as it travels across the viewport.
 */
function useSectionScrollProgress(ref: React.RefObject<HTMLDivElement | null>): number {
  const [progress, setProgress] = useState(0.18);

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setProgress(1);
      return;
    }

    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      const start = vh * 0.92;
      const end = vh * 0.22;
      const raw = (start - rect.top) / Math.max(1, start - end);
      const clamped = Math.min(1, Math.max(0, raw));
      setProgress((prev) => (Math.abs(prev - clamped) > 0.004 ? clamped : prev));
    };

    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [ref]);

  return progress;
}

/**
 * Scroll-scrubbed precision track with all 4 NEAR Intents Stellar & Sui token logos traveling cleanly.
 */
function TravelingNearIntentsRail({ progress }: { progress: number }) {
  const leadPct = 10 + progress * 80;
  return (
    <div className="iws-rail-track" aria-label="Supported cross-chain logos">
      <div
        className="iws-rail-fill"
        style={{
          transform: `scaleX(${Math.max(0.04, leadPct / 100).toFixed(4)})`,
        }}
      />
      <div
        className="iws-rail-convoy"
        style={{
          left: `${leadPct.toFixed(2)}%`,
        }}
      >
        {SUPPORTED_CHAIN_LOGOS.map((chain, idx) => (
          <span
            key={chain.id}
            title={chain.label}
            className="iws-rail-token"
            style={{ zIndex: SUPPORTED_CHAIN_LOGOS.length - idx }}
          >
            <TokenLogo token={chain.id} size={20} />
          </span>
        ))}
      </div>
    </div>
  );
}

/** Chapter 01 — Scroll-scrubbed Hands-Full Timeline (Driving, Riding, Cooking, Bathing) */
export function ScrollHandsBusyVisual({
  fromLabel,
  toLabel,
}: {
  fromLabel: string;
  toLabel: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const p = useSectionScrollProgress(ref);

  const minutes = Math.round(p * 38);
  const seconds = Math.round((p * 38 - Math.floor(p * 38)) * 59);
  const clockStr = `${String(minutes).padStart(2, '0')}:${String(Math.abs(seconds)).padStart(2, '0')}`;

  const moments = [
    { at: 0.14, code: '01', label: 'Driving in Traffic' },
    { at: 0.38, code: '02', label: 'Riding a Bike' },
    { at: 0.64, code: '03', label: 'Cooking Dinner' },
    { at: 0.86, code: '04', label: 'In the Shower' },
  ];

  return (
    <div ref={ref} className="iws-graph-strip" aria-label="Scroll-driven hands-busy transfer timeline">
      <div className="iws-graph-top">
        <div className="iws-graph-endpoint">
          <TokenLogo token="NGN" size={18} />
          <span className="iws-graph-kicker">FROM</span>
          <strong>{fromLabel}</strong>
        </div>

        <div className="iws-graph-metrics">
          <span>FREE HANDS <strong style={{ color: 'var(--iws-accent)' }}>0</strong></span>
          <span className="iws-graph-sep">·</span>
          <span>DELAYED <strong>{clockStr}</strong></span>
        </div>

        <div className="iws-graph-endpoint">
          <span className="iws-graph-kicker">TARGET</span>
          <strong>{toLabel}</strong>
        </div>
      </div>

      <TravelingNearIntentsRail progress={p} />

      <div className="iws-step-row">
        {moments.map((st) => {
          const active = p >= st.at;
          return (
            <div key={st.code} className="iws-step-node" data-active={active ? 'true' : 'false'}>
              <span className="iws-step-code">{st.code}</span>
              <span>{st.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Chapter 02 — Scroll-scrubbed Student To-Get List, Debt & Payroll Memory Tracker */
export function ScrollScheduleMemoryVisual() {
  const ref = useRef<HTMLDivElement | null>(null);
  const p = useSectionScrollProgress(ref);

  const items = [
    { at: 0.16, code: 'DEBT', label: 'Repay Tunde · ₦15,000', tag: 'Forgotten' },
    { at: 0.4, code: 'SCHOOL', label: 'Handouts & Lab · ₦12,500', tag: 'Unpaid' },
    { at: 0.65, code: 'LIST', label: 'Hostel Food & Data · ₦18,000', tag: 'Spent elsewhere' },
    { at: 0.86, code: 'PAYROLL', label: 'Friday Payout · 4 people', tag: 'Manual repeat' },
  ];

  const slippedCount = items.filter((i) => p >= i.at).length;

  return (
    <div ref={ref} className="iws-graph-strip" aria-label="Scroll-driven debt reminder and schedule tracker">
      <div className="iws-graph-top">
        <div className="iws-graph-endpoint">
          <TokenLogo token="NGN" size={18} />
          <span className="iws-graph-kicker">CREDIT ALERT</span>
          <strong>₦85,000 Received</strong>
        </div>

        <div className="iws-graph-metrics">
          <span>UNTRACKED PROMISES <strong style={{ color: 'var(--iws-accent)' }}>{slippedCount} / 4</strong></span>
          <span className="iws-graph-sep">·</span>
          <span>AUTO-REMINDER <strong>OFF</strong></span>
        </div>
      </div>

      <TravelingNearIntentsRail progress={p} />

      <div className="iws-step-row">
        {items.map((item) => {
          const hit = p >= item.at;
          return (
            <div
              key={item.code}
              className="iws-step-node"
              data-active={hit ? 'true' : 'false'}
              style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 6 }}>
                <span className="iws-step-code">{item.code}</span>
                <span style={{ fontSize: 10, opacity: hit ? 0.95 : 0.45 }}>{item.tag}</span>
              </div>
              <span>{item.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Chapter 03 — Scroll-scrubbed 03:14 AM WAT Breakout Curve + Research & 4-Hop Gas Bleed Bars */
export function ScrollMarketSpeedVisual() {
  const ref = useRef<HTMLDivElement | null>(null);
  const p = useSectionScrollProgress(ref);

  const curveLen = 420;
  const dashOffset = Math.max(0, curveLen * (1 - p));
  const scanX = 24 + p * 352;
  const skippedChecks = Math.min(4, Math.floor(p * 4.5));

  return (
    <div ref={ref} className="iws-graph-split" aria-label="Scroll-driven breakout curve and routing bars">
      <div className="iws-graph-strip" style={{ marginBottom: 0 }}>
        <div className="iws-graph-top" style={{ marginBottom: 10 }}>
          <span className="iws-graph-kicker">RUSH-HOUR ENTRY · 03:14 AM WAT</span>
          <span className="iws-graph-metrics">
            CHECKS SKIPPED <strong style={{ color: 'var(--iws-accent)' }}>{skippedChecks} / 4</strong>
          </span>
        </div>

        <svg viewBox="0 0 400 108" width="100%" height="108" aria-hidden="true" style={{ display: 'block' }}>
          <line x1="24" y1="86" x2="376" y2="86" stroke="var(--iws-border)" strokeWidth="1" />
          <line x1="24" y1="48" x2="376" y2="48" stroke="var(--iws-border)" strokeWidth="1" strokeDasharray="2 5" />

          <path
            d="M 24 82 L 96 78 L 152 84 L 210 22 L 266 58 L 322 68 L 376 62"
            fill="none"
            stroke="var(--iws-border-hi)"
            strokeWidth="1.2"
          />

          <path
            d="M 24 82 L 96 78 L 152 84 L 210 22 L 266 58 L 322 68 L 376 62"
            fill="none"
            stroke="var(--iws-accent)"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={curveLen}
            strokeDashoffset={dashOffset.toFixed(1)}
          />

          <line
            x1={scanX}
            y1="10"
            x2={scanX}
            y2="96"
            stroke="var(--iws-accent)"
            strokeWidth="1"
            opacity="0.48"
          />

          {p > 0.5 && (
            <g>
              <circle cx="210" cy="22" r="4" fill="var(--iws-accent)" />
              <text x="210" y="13" textAnchor="middle" fill="var(--iws-accent)" fontSize="9.5" fontFamily="var(--iw-font-mono)" fontWeight="700">
                PEAK +14.8%
              </text>
            </g>
          )}
          {p > 0.8 && (
            <g>
              <circle cx="322" cy="68" r="3.5" fill="var(--iws-muted)" />
              <text x="322" y="84" textAnchor="middle" fill="var(--iws-muted)" fontSize="9" fontFamily="var(--iw-font-mono)">
                BLIND CLICK
              </text>
            </g>
          )}
        </svg>
      </div>

      <div className="iws-graph-strip" style={{ marginBottom: 0, justifyContent: 'space-between' }}>
        <div className="iws-graph-top" style={{ marginBottom: 14 }}>
          <span className="iws-graph-kicker">NO RESEARCH · HEAVY ROUTING</span>
          <span className="iws-graph-metrics">
            GAS LOSS <strong style={{ color: 'var(--iws-accent)' }}>3.1x</strong>
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div className="iws-bar-meta">
              <span>Token Depth, Funding &amp; News Checked</span>
              <span style={{ color: 'var(--iws-accent)' }}>0% before betting</span>
            </div>
            <div className="iws-bar-track">
              <div
                className="iws-bar-fill"
                data-tone="muted"
                style={{ transform: `scaleX(${Math.max(0.04, p * 0.1).toFixed(4)})` }}
              />
            </div>
          </div>

          <div>
            <div className="iws-bar-meta">
              <span>Default 4-Hop DEX Gas &amp; Fee Bleed</span>
              <span style={{ color: 'var(--iws-accent)' }}>35 bps · 4 hops</span>
            </div>
            <div className="iws-bar-track">
              <div
                className="iws-bar-fill"
                data-tone="accent"
                style={{ transform: `scaleX(${Math.max(0.05, p * 0.92).toFixed(4)})` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Chapter 04 — Scroll-scrubbed Bot Key Exposure Meter + 12-Word Seed Degradation Grid */
export function ScrollCustodyVisual() {
  const ref = useRef<HTMLDivElement | null>(null);
  const p = useSectionScrollProgress(ref);

  const exposedPct = Math.round(12 + p * 88);
  const lostWords = Math.min(12, Math.floor(p * 7));

  return (
    <div ref={ref} className="iws-graph-split" aria-label="Scroll-driven custody risk meters">
      <div className="iws-graph-strip" style={{ marginBottom: 0 }}>
        <div className="iws-graph-top" style={{ marginBottom: 14 }}>
          <span className="iws-graph-kicker">UNRESTRICTED BOT KEY</span>
          <span className="iws-graph-metrics">
            AT RISK <strong style={{ color: 'var(--iws-accent)' }}>{exposedPct}%</strong>
          </span>
        </div>

        <div className="iws-bar-track" style={{ height: 7, marginBottom: 12 }}>
          <div
            className="iws-bar-fill"
            data-tone="accent"
            style={{ transform: `scaleX(${Math.max(0.12, exposedPct / 100).toFixed(4)})` }}
          />
        </div>
        <div className="iws-bar-meta" style={{ marginBottom: 0 }}>
          <span>No on-chain spend cap</span>
          <span style={{ color: 'var(--iws-subtle)' }}>1 bug = full wallet drain</span>
        </div>
      </div>

      <div className="iws-graph-strip" style={{ marginBottom: 0 }}>
        <div className="iws-graph-top" style={{ marginBottom: 12 }}>
          <span className="iws-graph-kicker">12-WORD PAPER SEED</span>
          <span className="iws-graph-metrics">
            MISSING <strong style={{ color: lostWords > 0 ? 'var(--iws-accent)' : 'var(--iws-text)' }}>{lostWords} / 12</strong>
          </span>
        </div>

        <div className="iws-seed-grid" aria-hidden="true">
          {Array.from({ length: 12 }, (_, idx) => {
            const missing = idx >= 12 - lostWords;
            return (
              <span key={idx} className="iws-seed-slot" data-missing={missing ? 'true' : 'false'}>
                {missing ? '—' : String(idx + 1).padStart(2, '0')}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
