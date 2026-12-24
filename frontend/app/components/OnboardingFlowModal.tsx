'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import IWalletLogo from './IWalletLogo';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

export type OnboardingStep = 'terms' | 'deposit';

export interface OnboardingFlowModalProps {
  open: boolean;
  initialStep?: OnboardingStep;
  userEmail?: string | null;
  userDisplayName?: string | null;
  balanceLabel?: string;
  suiDepositAddress?: string | null;
  suiNetworkLabel?: string;
  stellarDepositAddress?: string | null;
  stellarNetworkLabel?: string;
  stellarComingSoon?: boolean;
  solanaDepositAddress?: string | null;
  solanaClusterLabel?: string;
  solanaComingSoon?: boolean;
  initialMarketEmailsOptIn?: boolean;
  initialCashWaitlist?: boolean;
  isMobile?: boolean;
  onSavePreferences: (patch: {
    termsAcceptedAt?: string;
    termsVersion?: string;
    marketUpdateEmailsOptIn?: boolean;
    cashOnrampWaitlist?: boolean;
    onboardingCompleted?: boolean;
  }) => Promise<void> | void;
  onClose: () => void;
}

function QrMatrixIcon({ color }: { color: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1.2" />
      <rect x="14" y="3" width="7" height="7" rx="1.2" />
      <rect x="3" y="14" width="7" height="7" rx="1.2" />
      <path d="M14 14h3v3h-3z" />
      <path d="M20 14v3h-1" />
      <path d="M14 20h3" />
      <path d="M20 20h.01" />
    </svg>
  );
}

function CryptoBadgeCircle() {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 20,
        height: 20,
        borderRadius: '50%',
        background: '#0f172a',
        color: '#ffffff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 11.5,
        fontWeight: 800,
        flexShrink: 0,
      }}
    >
      ₿
    </span>
  );
}

function CashBadgeCircle({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 20,
        height: 20,
        borderRadius: '50%',
        background: active ? '#0f172a' : '#64748b',
        color: '#ffffff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 11.5,
        fontWeight: 800,
        flexShrink: 0,
      }}
    >
      $
    </span>
  );
}

/**
 * Full-screen blurred post-Google signup onboarding & Polymarket-style Deposit modal:
 * - Step 1 (`terms`): Terms & Conditions acceptance + Market Updates email opt-in
 * - Step 2 (`deposit`): Deposit Funds (`Use Crypto` [Transfer Crypto on Sui & Solana] | `Use Cash` [Bank Transfer — Coming Soon])
 */
export default function OnboardingFlowModal({
  open,
  initialStep = 'terms',
  userEmail,
  userDisplayName,
  balanceLabel = '$0.00',
  suiDepositAddress,
  suiNetworkLabel = 'Sui Mainnet',
  stellarDepositAddress,
  stellarNetworkLabel = 'Stellar Mainnet',
  stellarComingSoon = false,
  solanaDepositAddress,
  solanaClusterLabel = 'Solana Devnet',
  solanaComingSoon = false,
  initialMarketEmailsOptIn = true,
  initialCashWaitlist = false,
  isMobile = false,
  onSavePreferences,
  onClose,
}: OnboardingFlowModalProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;

  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [termsChecked, setTermsChecked] = useState(false);
  const [showTermsSummary, setShowTermsSummary] = useState(false);
  const [marketEmailsOptIn, setMarketEmailsOptIn] = useState<boolean>(initialMarketEmailsOptIn);
  const [savingTerms, setSavingTerms] = useState(false);

  const [depositTab, setDepositTab] = useState<'crypto' | 'cash'>('crypto');
  const [cryptoSubView, setCryptoSubView] = useState<'menu' | 'transfer'>('menu');
  const [depositChain, setDepositChain] = useState<'sui' | 'stellar' | 'solana'>('sui');
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [cashWaitlistJoined, setCashWaitlistJoined] = useState(initialCashWaitlist);

  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setDepositTab('crypto');
    setCryptoSubView('menu');
    setDepositChain('sui');
    setCopiedAddr(false);
  }, [open, initialStep]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && step === 'deposit') {
        void handleFinishDeposit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step]);

  if (!open || typeof document === 'undefined') return null;

  const cardBg = isDark ? 'rgba(18, 19, 25, 0.74)' : 'rgba(255, 255, 255, 0.72)';
  const cardBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.74)';
  const subtleBg = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.44)';
  const rowBg = isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(255, 255, 255, 0.52)';
  const rowBorder = isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)';
  const textPrimary = isDark ? '#f4f4f5' : '#0f1117';
  const textSecondary = isDark ? '#a1a1aa' : '#52525b';
  const brandAccent = '#fb3401';
  const brandAccentText = isDark ? '#ff8d69' : '#d42b00';
  const brandAccentSoft = isDark ? 'rgba(251, 52, 1, 0.14)' : '#ffefe9';
  const brandAccentBorder = isDark ? 'rgba(251, 52, 1, 0.45)' : 'rgba(251, 52, 1, 0.42)';

  const activeDepositComingSoon =
    (depositChain === 'stellar' && stellarComingSoon) ||
    (depositChain === 'solana' && solanaComingSoon);
  const activeDepositAddr =
    depositChain === 'sui'
      ? suiDepositAddress || ''
      : depositChain === 'stellar'
        ? stellarDepositAddress || ''
        : solanaDepositAddress || '';
  const activeNetworkName =
    depositChain === 'sui'
      ? suiNetworkLabel
      : depositChain === 'stellar'
        ? stellarNetworkLabel
        : solanaClusterLabel;

  const handleContinueFromTerms = async () => {
    if (!termsChecked || savingTerms) return;
    setSavingTerms(true);
    try {
      await onSavePreferences({
        termsAcceptedAt: new Date().toISOString(),
        termsVersion: '2026-12',
        marketUpdateEmailsOptIn: marketEmailsOptIn,
      });
      setStep('deposit');
    } finally {
      setSavingTerms(false);
    }
  };

  const handleFinishDeposit = async () => {
    await onSavePreferences({
      onboardingCompleted: true,
    });
    onClose();
  };

  const handleJoinCashWaitlist = async () => {
    setCashWaitlistJoined(true);
    await onSavePreferences({
      cashOnrampWaitlist: true,
      marketUpdateEmailsOptIn: marketEmailsOptIn,
    });
  };

  const handleCopyAddress = async () => {
    if (!activeDepositAddr) return;
    try {
      await navigator.clipboard.writeText(activeDepositAddr);
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const modalNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={step === 'terms' ? 'Welcome to iWallet onboarding' : 'Deposit funds'}
      onClick={(e) => {
        if (e.target === e.currentTarget && step === 'deposit') {
          void handleFinishDeposit();
        }
      }}
      style={{
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: '100vw',
        height: '100dvh',
        zIndex: 99995,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 16 : 24,
        boxSizing: 'border-box',
      }}
    >
      <div
        aria-hidden="true"
        onClick={() => {
          if (step === 'deposit') void handleFinishDeposit();
        }}
        style={{
          position: 'absolute',
          inset: 0,
          background: isDark ? 'rgba(6, 7, 10, 0.50)' : 'rgba(15, 23, 42, 0.22)',
          backdropFilter: 'blur(12px) saturate(140%)',
          WebkitBackdropFilter: 'blur(12px) saturate(140%)',
        }}
      />
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: 460,
          maxHeight: '90dvh',
          overflowY: 'auto',
          borderRadius: 24,
          background: cardBg,
          backdropFilter: 'blur(34px) saturate(190%)',
          WebkitBackdropFilter: 'blur(34px) saturate(190%)',
          border: `1px solid ${cardBorder}`,
          boxShadow: isDark
            ? '0 28px 80px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
            : '0 28px 80px rgba(15, 23, 42, 0.16), 0 4px 16px rgba(15, 23, 42, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.75)',
          padding: isMobile ? '20px 18px 18px' : '24px 24px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          color: textPrimary,
        }}
      >
        {step === 'terms' ? (
          /* =============================================================
           * STEP 1: Terms & Conditions + Market Updates Email Preferences
           * ============================================================= */
          <>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 8 }}>
              <div
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 13,
                  background: isDark ? 'rgba(255,255,255,0.06)' : '#f8fafc',
                  border: `1px solid ${rowBorder}`,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <IWalletLogo variant="mark" size={20} title="iWallet" />
              </div>
              <h2
                style={{
                  margin: 0,
                  fontSize: 20,
                  fontWeight: 750,
                  letterSpacing: '-0.025em',
                  color: textPrimary,
                }}
              >
                Welcome{userDisplayName ? `, ${userDisplayName}` : ' to iWallet'}
              </h2>
              <p style={{ margin: 0, fontSize: 13, color: textSecondary, lineHeight: 1.48 }}>
                Before funding your non-custodial vault, review our terms and choose whether you&apos;d like market intelligence updates by email.
              </p>
              {userEmail && (
                <span
                  style={{
                    fontSize: 11.5,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: subtleBg,
                    color: textSecondary,
                  }}
                >
                  {userEmail}
                </span>
              )}
            </div>

            {/* Step progress indicator */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <span style={{ width: 22, height: 4, borderRadius: 99, background: brandAccent }} />
              <span style={{ width: 22, height: 4, borderRadius: 99, background: rowBorder }} />
            </div>

            {/* Checkboxes */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Required Terms & Conditions */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 14,
                  background: rowBg,
                  border: `1px solid ${termsChecked ? brandAccentBorder : rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  transition: 'border-color 150ms ease',
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    cursor: 'pointer',
                    fontSize: 13,
                    lineHeight: 1.45,
                    color: textPrimary,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={termsChecked}
                    onChange={(e) => setTermsChecked(e.target.checked)}
                    style={{
                      marginTop: 3,
                      width: 16,
                      height: 16,
                      accentColor: brandAccent,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  />
                  <span>
                    I agree to the{' '}
                    <a
                      href="/terms"
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        color: brandAccentText,
                        textDecoration: 'underline',
                        fontSize: 13,
                        fontWeight: 650,
                      }}
                    >
                      Terms &amp; Conditions and Privacy Policy
                    </a>{' '}
                    <span style={{ color: brandAccent, fontWeight: 700 }}>*</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setShowTermsSummary((v) => !v);
                      }}
                      style={{
                        marginLeft: 6,
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        color: textSecondary,
                        fontSize: 11.5,
                        fontWeight: 550,
                        cursor: 'pointer',
                      }}
                    >
                      {showTermsSummary ? 'Hide summary ▴' : 'Quick summary ▾'}
                    </button>
                  </span>
                </label>

                {showTermsSummary && (
                  <div
                    style={{
                      padding: '10px 11px',
                      borderRadius: 10,
                      background: subtleBg,
                      border: `1px solid ${rowBorder}`,
                      fontSize: 11.5,
                      lineHeight: 1.5,
                      color: textSecondary,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    <div>• <strong>Non-Custodial Security:</strong> Your Passkey and on-device zero-knowledge secrets stay strictly under your control. iWallet never holds your private keys.</div>
                    <div>• <strong>Transparent Service Fee:</strong> An interim <strong>0.001%</strong> universal service fee applies to executed transactions across supported chains.</div>
                    <div>• <strong>Market Risk:</strong> Swaps, perpetuals, and prediction markets carry market risk. AI analysis is informational and never guaranteed profit.</div>
                  </div>
                )}
              </div>

              {/* Optional Market Updates Email Subscription */}
              <label
                style={{
                  padding: '12px 14px',
                  borderRadius: 14,
                  background: rowBg,
                  border: `1px solid ${marketEmailsOptIn ? brandAccentBorder : rowBorder}`,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  cursor: 'pointer',
                  fontSize: 13,
                  lineHeight: 1.45,
                  color: textPrimary,
                  transition: 'border-color 150ms ease',
                }}
              >
                <input
                  type="checkbox"
                  checked={marketEmailsOptIn}
                  onChange={(e) => setMarketEmailsOptIn(e.target.checked)}
                  style={{
                    marginTop: 3,
                    width: 16,
                    height: 16,
                    accentColor: brandAccent,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                />
                <span>
                  <span style={{ fontWeight: 600 }}>Market updates &amp; trade alerts via email</span>
                  <span style={{ display: 'block', fontSize: 11.5, color: textSecondary, marginTop: 2 }}>
                    Receive breaking crypto headlines, sharp price-move alerts, and top graded on-chain setups{userEmail ? ` at ${userEmail}` : ''}. Unsubscribe anytime.
                  </span>
                </span>
              </label>
            </div>

            <button
              type="button"
              disabled={!termsChecked || savingTerms}
              onClick={() => void handleContinueFromTerms()}
              style={{
                width: '100%',
                minHeight: 44,
                borderRadius: 13,
                border: 'none',
                background: termsChecked
                  ? isDark
                    ? '#f4f4f5'
                    : '#0f172a'
                  : isDark
                    ? 'rgba(255,255,255,0.12)'
                    : '#e2e8f0',
                color: termsChecked
                  ? isDark
                    ? '#0b0b0d'
                    : '#ffffff'
                  : textSecondary,
                fontSize: 14,
                fontWeight: 680,
                cursor: !termsChecked || savingTerms ? 'not-allowed' : 'pointer',
                transition: 'background 160ms ease',
              }}
            >
              {savingTerms ? 'Saving…' : 'Accept & Continue to Deposit'}
            </button>
          </>
        ) : (
          /* =============================================================
           * STEP 2: Polymarket-Style Deposit Funds Modal
           * ============================================================= */
          <>
            {/* Centered Header + Close X */}
            <div style={{ position: 'relative', textAlign: 'center', paddingTop: 2 }}>
              {cryptoSubView !== 'menu' && depositTab === 'crypto' && (
                <button
                  type="button"
                  onClick={() => setCryptoSubView('menu')}
                  aria-label="Back to deposit options"
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    height: 30,
                    padding: '0 8px',
                    borderRadius: 8,
                    border: 'none',
                    background: 'transparent',
                    color: textSecondary,
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  ← Back
                </button>
              )}

              <h2
                style={{
                  margin: 0,
                  fontSize: 19,
                  fontWeight: 750,
                  letterSpacing: '-0.02em',
                  color: textPrimary,
                }}
              >
                {cryptoSubView === 'transfer' && depositTab === 'crypto'
                  ? 'Transfer Crypto'
                  : 'Deposit'}
              </h2>
              <div style={{ fontSize: 13, color: textSecondary, marginTop: 3 }}>
                iWallet Balance: {balanceLabel}
              </div>

              <button
                type="button"
                onClick={() => void handleFinishDeposit()}
                aria-label="Close deposit modal"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 0,
                  width: 30,
                  height: 30,
                  borderRadius: 9,
                  border: 'none',
                  background: 'transparent',
                  color: textSecondary,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 19,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>

            {/* Polymarket-style Segmented Switch: Use Crypto | Use Cash */}
            <div
              role="tablist"
              aria-label="Deposit method"
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 4,
                borderRadius: 14,
                background: subtleBg,
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={depositTab === 'crypto'}
                onClick={() => setDepositTab('crypto')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 11,
                  border: 'none',
                  cursor: 'pointer',
                  background: depositTab === 'crypto' ? (isDark ? '#252630' : '#ffffff') : 'transparent',
                  color: depositTab === 'crypto' ? textPrimary : textSecondary,
                  fontSize: 13.5,
                  fontWeight: depositTab === 'crypto' ? 680 : 550,
                  boxShadow:
                    depositTab === 'crypto'
                      ? isDark
                        ? '0 2px 8px rgba(0,0,0,0.4)'
                        : '0 2px 8px rgba(15,23,42,0.08)'
                      : 'none',
                  transition: 'all 150ms ease',
                }}
              >
                <CryptoBadgeCircle />
                <span>Use Crypto</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={depositTab === 'cash'}
                onClick={() => setDepositTab('cash')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 7,
                  padding: '10px 12px',
                  borderRadius: 11,
                  border: 'none',
                  cursor: 'pointer',
                  background: depositTab === 'cash' ? (isDark ? '#252630' : '#ffffff') : 'transparent',
                  color: depositTab === 'cash' ? textPrimary : textSecondary,
                  fontSize: 13.5,
                  fontWeight: depositTab === 'cash' ? 680 : 550,
                  boxShadow:
                    depositTab === 'cash'
                      ? isDark
                        ? '0 2px 8px rgba(0,0,0,0.4)'
                        : '0 2px 8px rgba(15,23,42,0.08)'
                      : 'none',
                  transition: 'all 150ms ease',
                }}
              >
                <CashBadgeCircle active={depositTab === 'cash'} />
                <span>Use Cash</span>
              </button>
            </div>

            {depositTab === 'cash' ? (
              /* USE CASH — Coming Soon Panel */
              <div
                style={{
                  padding: '22px 18px',
                  borderRadius: 16,
                  background: rowBg,
                  border: `1px solid ${rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 10,
                }}
              >
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 750,
                    letterSpacing: '0.07em',
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: brandAccentSoft,
                    color: brandAccentText,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                >
                  COMING SOON
                </span>
                <div style={{ fontSize: 15.5, fontWeight: 700, color: textPrimary }}>
                  Receive Cash by Bank Transfer
                </div>
                <p style={{ margin: 0, fontSize: 12.5, color: textSecondary, lineHeight: 1.5, maxWidth: 340 }}>
                  Direct bank transfer deposits into your iWallet vault are launching soon. In the meantime, fund your vault in seconds with Crypto on Solana or Sui.
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
                  <button
                    type="button"
                    disabled={cashWaitlistJoined}
                    onClick={() => void handleJoinCashWaitlist()}
                    style={{
                      padding: '8px 14px',
                      borderRadius: 10,
                      border: `1px solid ${cashWaitlistJoined ? brandAccentBorder : rowBorder}`,
                      background: cashWaitlistJoined ? brandAccentSoft : 'transparent',
                      color: cashWaitlistJoined ? brandAccentText : textPrimary,
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: cashWaitlistJoined ? 'default' : 'pointer',
                    }}
                  >
                    {cashWaitlistJoined ? '✓ You’re on the transfer waitlist' : 'Notify me when Transfer launches'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDepositTab('crypto')}
                    style={{
                      padding: '8px 14px',
                      borderRadius: 10,
                      border: 'none',
                      background: isDark ? '#f4f4f5' : '#0f172a',
                      color: isDark ? '#0b0b0d' : '#ffffff',
                      fontSize: 12.5,
                      fontWeight: 650,
                      cursor: 'pointer',
                    }}
                  >
                    Use Crypto Instead
                  </button>
                </div>
              </div>
            ) : cryptoSubView === 'menu' ? (
              /* USE CRYPTO — Transfer Crypto on Sui & Solana */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setCryptoSubView('transfer')}
                  style={{
                    width: '100%',
                    padding: '14px 16px',
                    borderRadius: 16,
                    background: rowBg,
                    border: `1px solid ${rowBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    cursor: 'pointer',
                    textAlign: 'left',
                    transition: 'border-color 150ms ease, transform 150ms ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 13 }}>
                    <QrMatrixIcon color={textPrimary} />
                    <div>
                      <div style={{ fontSize: 14.5, fontWeight: 650, color: textPrimary }}>
                        Transfer Crypto
                      </div>
                      <div style={{ fontSize: 12.5, color: textSecondary, marginTop: 2 }}>
                        Solana &amp; Sui • No limit • Instant
                      </div>
                    </div>
                  </div>

                  {/* Supported networks icon stack: Solana first, then Sui */}
                  <div style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        background: '#0f172a',
                        border: `2px solid ${cardBg}`,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <SolanaLogo width={12} variant="gradient" />
                    </span>
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        background: '#0f172a',
                        border: `2px solid ${cardBg}`,
                        marginLeft: -6,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <SuiLogo size={13} variant="brand" />
                    </span>
                  </div>
                </button>
              </div>
            ) : (
              /* TRANSFER CRYPTO: Sui | Solana QR + Copy Address */
              <div
                style={{
                  padding: 15,
                  borderRadius: 16,
                  background: rowBg,
                  border: `1px solid ${rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                  {(['sui', 'stellar', 'solana'] as const).map((ch) => {
                    const active = depositChain === ch;
                    const isSoon =
                      (ch === 'stellar' && stellarComingSoon) ||
                      (ch === 'solana' && solanaComingSoon);
                    return (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => {
                          setDepositChain(ch);
                          setCopiedAddr(false);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 5,
                          padding: '8px 8px',
                          borderRadius: 10,
                          border: `1px solid ${active ? textPrimary : rowBorder}`,
                          background: active ? subtleBg : 'transparent',
                          color: textPrimary,
                          fontSize: 11.5,
                          fontWeight: active ? 680 : 500,
                          opacity: isSoon ? 0.8 : 1,
                          cursor: 'pointer',
                        }}
                      >
                        {ch === 'sui' ? (
                          <SuiLogo size={13} variant="brand" />
                        ) : ch === 'stellar' ? (
                          <StellarLogo size={13} variant="brand" />
                        ) : (
                          <SolanaLogo width={12} variant="gradient" />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ch === 'sui'
                            ? suiNetworkLabel.replace(/^Sui\s+/i, 'Sui ')
                            : ch === 'stellar'
                              ? isSoon
                                ? 'Stellar · Soon'
                                : stellarNetworkLabel
                              : isSoon
                                ? 'Solana · Soon'
                                : solanaClusterLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {activeDepositComingSoon ? (
                  <div
                    style={{
                      fontSize: 12.5,
                      color: textSecondary,
                      textAlign: 'center',
                      padding: '18px 12px',
                      borderRadius: 12,
                      background: subtleBg,
                      lineHeight: 1.5,
                    }}
                  >
                    <strong style={{ color: textPrimary, display: 'block', marginBottom: 4 }}>
                      {depositChain === 'solana' ? 'Solana' : 'Stellar'} Mainnet — Coming Soon
                    </strong>
                    Mainnet deposits for {depositChain === 'solana' ? 'Solana' : 'Stellar'} will unlock
                    automatically once Mainnet goes live. Switch to testing mode in Settings → Network to
                    deposit on {depositChain === 'solana' ? solanaClusterLabel : stellarNetworkLabel}.
                  </div>
                ) : activeDepositAddr ? (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0' }}>
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 14,
                          background: '#ffffff',
                          border: `1px solid ${rowBorder}`,
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`https://api.qrserver.com/v1/create-qr-code/?size=156x156&margin=6&data=${encodeURIComponent(
                            activeDepositAddr
                          )}`}
                          alt={`${activeNetworkName} deposit QR code`}
                          width={156}
                          height={156}
                          style={{ display: 'block', borderRadius: 6 }}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 11,
                        background: subtleBg,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <code
                        style={{
                          fontSize: 11.5,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          color: textPrimary,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {activeDepositAddr}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyAddress()}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 8,
                          border: 'none',
                          background: isDark ? '#f4f4f5' : '#0f172a',
                          color: isDark ? '#0b0b0d' : '#ffffff',
                          fontSize: 11.5,
                          fontWeight: 650,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {copiedAddr ? 'Copied ✓' : 'Copy'}
                      </button>
                    </div>
                    <div style={{ fontSize: 11.5, color: textSecondary, textAlign: 'center' }}>
                      Send{' '}
                      {depositChain === 'sui'
                        ? 'SUI or USDC'
                        : depositChain === 'stellar'
                          ? 'XLM or USDC (SAC — no trustline needed)'
                          : 'SOL or SPL USDC'}{' '}
                      on <strong>{activeNetworkName}</strong>. Funds credit directly to your non-custodial vault.
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: 12.5, color: textSecondary, textAlign: 'center', padding: '16px 8px' }}>
                    Your {activeNetworkName} vault address will appear here automatically once activated.
                  </div>
                )}
              </div>
            )}

            {/* Quiet footer skip/done */}
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
              <button
                type="button"
                onClick={() => void handleFinishDeposit()}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: textSecondary,
                  fontSize: 12.5,
                  fontWeight: 550,
                  cursor: 'pointer',
                  padding: '4px 10px',
                }}
              >
                {initialStep === 'terms' ? 'Skip for now — enter Studio' : 'Done'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
