'use client';

import Link from 'next/link';
import React from 'react';
import IWalletLogo from './IWalletLogo';

export interface SiteFooterProps {
  activePath?: 'home' | 'terms';
  onScrollToClause?: (clauseId: string) => void;
}

/**
 * Shared theme-responsive minimalist 4-column footer used across `/`, `/doc`, and `/terms`.
 * Syncs automatically with `html[data-theme="light" | "dark"]`.
 */
export default function SiteFooter({
  activePath = 'home',
  onScrollToClause,
}: SiteFooterProps) {
  const studioHref = activePath === 'home' ? '/login' : '/';
  const studioCtaLabel = activePath === 'home' ? 'Open Studio →' : 'Return to Studio →';

  return (
    <footer className="iw-site-footer">
      <style>{`
        .iw-site-footer,
        .iw-site-footer *,
        .iw-site-footer *::before,
        .iw-site-footer *::after {
          box-sizing: border-box;
        }
        .iw-site-footer {
          --iwf-bg: var(--hig-bg-grouped, #f5f5f7);
          --iwf-border: var(--hig-separator, rgba(60, 60, 67, 0.12));
          --iwf-border-subtle: var(--hig-separator, rgba(60, 60, 67, 0.12));
          --iwf-text: var(--hig-label, #1d1d1f);
          --iwf-text-muted: var(--hig-label-secondary, #6e6e73);
          --iwf-text-subtle: var(--hig-label-tertiary, #86868b);
          --iwf-accent-text: var(--hig-tint, #d42b00);

          position: relative;
          z-index: 2;
          width: 100%;
          background: var(--iwf-bg);
          border-top: 1px solid var(--iwf-border);
          padding: 48px 28px calc(32px + env(safe-area-inset-bottom, 0px));
          transition: background-color 0.25s ease, border-color 0.25s ease;
          font-family: var(--iw-font-sans);
          -webkit-font-smoothing: antialiased;
        }
        html[data-theme="dark"] .iw-site-footer {
          --iwf-bg: var(--hig-bg, #000000);
        }
        .iw-site-footer-grid {
          max-width: 1060px;
          margin: 0 auto;
          display: grid;
          grid-template-columns: 1.5fr 1fr 1fr 1.1fr;
          gap: 28px;
          padding-bottom: 30px;
          border-bottom: 1px solid var(--iwf-border-subtle);
        }
        .iw-site-footer-brand {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .iw-site-footer-col {
          display: flex;
          flex-direction: column;
          gap: 8px;
          font-size: 12.5px;
        }
        .iw-site-footer-heading {
          font-weight: 600;
          color: var(--iwf-text);
          margin-bottom: 2px;
        }
        .iw-site-footer-link {
          color: var(--iwf-text-muted);
          font-size: 12.5px;
          font-weight: 450;
          text-decoration: none;
          transition: color 0.16s ease;
          white-space: nowrap;
          width: fit-content;
        }
        .iw-site-footer-link:hover {
          color: var(--iwf-accent-text);
        }
        .iw-site-footer-link-active {
          color: var(--iwf-accent-text);
          font-weight: 550;
          text-decoration: none;
          font-size: 12.5px;
          white-space: nowrap;
          width: fit-content;
        }
        .iw-site-footer-bottom {
          max-width: 1060px;
          margin: 18px auto 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 12px;
          font-size: 11.5px;
          color: var(--iwf-text-subtle);
        }
        @media (max-width: 859px) {
          .iw-site-footer {
            padding: 36px 20px calc(28px + env(safe-area-inset-bottom, 0px));
          }
          .iw-site-footer-grid {
            grid-template-columns: 1fr 1fr;
          }
          .iw-site-footer-brand {
            grid-column: 1 / -1;
          }
        }
      `}</style>

      <div className="iw-site-footer-grid">
        <div className="iw-site-footer-brand">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IWalletLogo variant="mark" size={18} title="iWallet" />
            <span
              style={{
                fontSize: 14.5,
                fontWeight: 600,
                letterSpacing: '-0.02em',
                color: 'var(--iwf-text)',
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
              color: 'var(--iwf-text-muted)',
              maxWidth: 270,
            }}
          >
            Built from the ground up for Nigeria (₦ NGN) and live Stellar &amp; Sui assets —
            quick low-fee DEX routing, no seed phrases.
          </p>
        </div>

        <div className="iw-site-footer-col">
          <div className="iw-site-footer-heading">Platform</div>
          <Link href={studioHref} className="iw-site-footer-link">
            Studio
          </Link>
          <Link href="/doc" className="iw-site-footer-link">
            Docs
          </Link>
          {onScrollToClause ? (
            <a
              href="#service-fees"
              onClick={(e) => {
                e.preventDefault();
                onScrollToClause('service-fees');
              }}
              className="iw-site-footer-link"
            >
              Fee Schedule
            </a>
          ) : (
            <Link href="/terms#service-fees" className="iw-site-footer-link">
              Fee Schedule
            </Link>
          )}
          {onScrollToClause ? (
            <a
              href="#privacy-communications"
              onClick={(e) => {
                e.preventDefault();
                onScrollToClause('privacy-communications');
              }}
              className="iw-site-footer-link"
            >
              Privacy
            </a>
          ) : (
            <Link href="/terms#privacy-communications" className="iw-site-footer-link">
              Privacy
            </Link>
          )}
          <Link
            href="/terms"
            className={activePath === 'terms' ? 'iw-site-footer-link-active' : 'iw-site-footer-link'}
          >
            Terms &amp; Conditions
          </Link>
        </div>

        <div className="iw-site-footer-col">
          <div className="iw-site-footer-heading">What it solves</div>
          <span style={{ color: 'var(--iwf-text-muted)' }}>Direct Naira (₦ NGN) Rails</span>
          <span style={{ color: 'var(--iwf-text-muted)' }}>Pay in Any Token</span>
          <span style={{ color: 'var(--iwf-text-muted)' }}>Gas-Optimized DEX Routing</span>
          <span style={{ color: 'var(--iwf-text-muted)' }}>24/7 Capped Trade Agent</span>
        </div>

        <div className="iw-site-footer-col">
          <div className="iw-site-footer-heading">Connect</div>
          <a
            href="https://x.com/iwalletfi"
            target="_blank"
            rel="noopener noreferrer"
            className="iw-site-footer-link"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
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
          <span style={{ color: 'var(--iwf-text-subtle)' }}>
            Nigeria (₦) · Sui · Stellar
          </span>
        </div>
      </div>

      <div className="iw-site-footer-bottom">
        <span>© {new Date().getFullYear()} iWallet. All rights reserved.</span>
        <Link
          href={studioHref}
          style={{ color: 'var(--iwf-accent-text)', fontWeight: 550, textDecoration: 'none' }}
        >
          {studioCtaLabel}
        </Link>
      </div>
    </footer>
  );
}
