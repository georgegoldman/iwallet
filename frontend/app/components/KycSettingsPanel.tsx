'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';

export interface KycProfileSummary {
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  ninMasked: string | null;
  kycProvider: string;
  verifiedAt: string | null;
}

export interface KycSettingsPanelProps {
  userEmail?: string | null;
  userDisplayName?: string | null;
  isMobile?: boolean;
  onVerified?: () => void;
}

export default function KycSettingsPanel({
  userEmail,
  userDisplayName,
  isMobile = false,
  onVerified,
}: KycSettingsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [verified, setVerified] = useState(false);
  const [kycProfile, setKycProfile] = useState<KycProfileSummary | null>(null);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [nin, setNin] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Pre-fill name & email from authenticated account
  useEffect(() => {
    const parts = String(userDisplayName || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length > 0 && !firstName) setFirstName(parts[0]!);
    if (parts.length > 1 && !lastName) setLastName(parts.slice(1).join(' '));
    if (userEmail && !email) setEmail(userEmail.trim().toLowerCase());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userDisplayName, userEmail]);

  const loadKycStatus = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/naira/customer/status`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => null);
      if (json?.ok) {
        setConfigured(json.configured !== false);
        setVerified(Boolean(json.verified));
        if (json.kycProfile) {
          setKycProfile(json.kycProfile as KycProfileSummary);
        }
      }
    } catch {
      // keep existing state cleanly
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKycStatus();
  }, [loadKycStatus]);

  const handleSubmitKyc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanFirst = firstName.trim();
    const cleanLast = lastName.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    const cleanPhoneDigits = cleanPhone.replace(/\D/g, '');
    const cleanNin = nin.replace(/\D/g, '');

    if (!cleanFirst || !cleanLast) {
      setErrorMsg('Enter your legal first name and last name as registered on your NIN.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    if (cleanPhoneDigits.length < 10 || cleanPhoneDigits.length > 15) {
      setErrorMsg('Enter your Nigerian phone number (e.g. 08012345678).');
      return;
    }
    if (!/^\d{11}$/.test(cleanNin)) {
      setErrorMsg('Enter your 11-digit Nigerian NIN.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/naira/customer/kyc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: cleanFirst,
          lastName: cleanLast,
          email: cleanEmail,
          phone: cleanPhone,
          nin: cleanNin,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(
          String(json?.error || json?.message || 'Unable to verify your NIN right now. Please double-check your details.')
        );
      }
      setVerified(true);
      setNin('');
      if (json.kycProfile) {
        setKycProfile(json.kycProfile as KycProfileSummary);
      } else {
        setKycProfile({
          firstName: cleanFirst,
          lastName: cleanLast,
          fullName: `${cleanFirst} ${cleanLast}`,
          email: cleanEmail,
          phone: cleanPhone,
          ninMasked: `*******${cleanNin.slice(-4)}`,
          kycProvider: 'linq_smile_id',
          verifiedAt: new Date().toISOString(),
        });
      }
      setSuccessMsg('Identity verified! ₦ Naira onramping and bank cash-outs are now unlocked.');
      onVerified?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to complete identity verification.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const formattedVerifiedDate = kycProfile?.verifiedAt
    ? (() => {
        try {
          return new Date(kycProfile.verifiedAt).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          });
        } catch {
          return kycProfile.verifiedAt;
        }
      })()
    : null;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        width: '100%',
        fontFamily: 'var(--iw-font-sans)',
        color: 'var(--hig-label)',
      }}
    >
      <style>{`
        .iw-kyc-group {
          border-radius: 16px;
          background: var(--hig-surface-secondary);
          border: 1px solid var(--hig-separator);
          overflow: hidden;
        }
        .iw-kyc-row-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          border-bottom: 1px solid var(--hig-separator);
        }
        .iw-kyc-cell {
          display: flex;
          flex-direction: column;
          justify-content: center;
          min-width: 0;
          min-height: 54px;
          padding: 9px 14px;
          transition: background-color 0.14s ease, box-shadow 0.14s ease;
        }
        .iw-kyc-row-2 .iw-kyc-cell + .iw-kyc-cell {
          border-left: 1px solid var(--hig-separator);
        }
        .iw-kyc-cell:focus-within {
          background: var(--hig-surface);
          box-shadow: inset 0 0 0 1.5px var(--hig-tint);
        }
        .iw-kyc-label {
          font-size: 12px;
          font-weight: 560;
          color: var(--hig-label-secondary);
          line-height: 1.25;
        }
        .iw-kyc-input {
          width: 100%;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          color: var(--hig-label);
          font-family: inherit;
          font-size: 14.5px;
          font-weight: 540;
          line-height: 1.35;
          padding: 3px 0 0;
        }
        .iw-kyc-input::placeholder {
          color: var(--hig-label-tertiary);
          font-weight: 420;
        }
        @media (max-width: 600px) {
          .iw-kyc-row-2 {
            grid-template-columns: 1fr;
          }
          .iw-kyc-row-2 .iw-kyc-cell + .iw-kyc-cell {
            border-left: none;
            border-top: 1px solid var(--hig-separator);
          }
          .iw-kyc-input {
            font-size: 16px;
          }
        }
      `}</style>

      {/* Main Identity & KYC Card */}
      <div
        style={{
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 20,
          padding: isMobile ? 18 : 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 13,
                background: verified ? 'var(--hig-green-soft)' : 'var(--hig-fill-secondary)',
                border: verified ? '1px solid var(--hig-green-border)' : '1px solid var(--hig-separator)',
                color: verified ? 'var(--hig-green)' : 'var(--hig-label)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {verified ? (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                  <polyline points="22 4 12 14.01 9 11.01" />
                </svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="2.5" />
                  <circle cx="8.5" cy="11.5" r="2.2" />
                  <path d="M5.5 16c.8-1.4 2-2 3-2s2.2.6 3 2" />
                  <line x1="14.5" y1="10" x2="19" y2="10" />
                  <line x1="14.5" y1="14" x2="18" y2="14" />
                </svg>
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 17,
                  fontWeight: 680,
                  letterSpacing: '-0.02em',
                  color: 'var(--hig-label)',
                }}
              >
                {verified ? 'Identity Verified' : 'Identity & KYC Verification'}
              </div>
              <div style={{ fontSize: 13, color: 'var(--hig-label-secondary)', marginTop: 2 }}>
                {verified
                  ? 'Active for ₦ Naira onramping and bank cash-outs'
                  : 'Required once to unlock ₦ Naira bank deposits (onramp) & cash-outs (offramp)'}
              </div>
            </div>
          </div>

          <span
            style={{
              fontSize: 12,
              fontWeight: 650,
              padding: '4px 11px',
              borderRadius: 9999,
              background: loading
                ? 'var(--hig-fill-secondary)'
                : verified
                  ? 'var(--hig-green-soft)'
                  : 'var(--hig-fill-secondary)',
              border: verified ? '1px solid var(--hig-green-border)' : '1px solid var(--hig-separator)',
              color: verified ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
              flexShrink: 0,
            }}
          >
            {loading ? 'Checking…' : verified ? 'Verified ✓' : 'Action Required'}
          </span>
        </div>

        {successMsg && (
          <div
            role="status"
            style={{
              padding: '11px 14px',
              borderRadius: 12,
              background: 'var(--hig-green-soft)',
              border: '1px solid var(--hig-green-border)',
              color: 'var(--hig-green)',
              fontSize: 13,
              fontWeight: 550,
              lineHeight: 1.45,
            }}
          >
            {successMsg}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            style={{
              padding: '11px 14px',
              borderRadius: 12,
              background: 'rgba(255, 69, 58, 0.1)',
              border: '1px solid rgba(255, 69, 58, 0.34)',
              color: 'var(--hig-red)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            {errorMsg}
          </div>
        )}

        {loading ? (
          <div
            style={{
              padding: '26px 16px',
              borderRadius: 16,
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              textAlign: 'center',
              fontSize: 13,
              color: 'var(--hig-label-secondary)',
            }}
          >
            Checking your verification status…
          </div>
        ) : !configured && !verified ? (
          <div
            style={{
              padding: '18px 16px',
              borderRadius: 16,
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              fontSize: 13,
              color: 'var(--hig-label-secondary)',
              lineHeight: 1.5,
            }}
          >
            ₦ Naira bank onramping &amp; offramping via Linq will activate automatically once{' '}
            <code>LINQ_API_KEY</code> is configured on the server.
          </div>
        ) : verified ? (
          /* Verified Inset-Grouped Identity Summary */
          <div className="iw-kyc-group">
            {[
              {
                label: 'Legal Name',
                value: kycProfile?.fullName || userDisplayName || 'Verified Account Holder',
              },
              {
                label: 'Email',
                value: kycProfile?.email || userEmail || '—',
              },
              ...(kycProfile?.phone
                ? [{ label: 'Phone Number', value: kycProfile.phone }]
                : []),
              ...(kycProfile?.ninMasked
                ? [{ label: 'Nigerian NIN', value: kycProfile.ninMasked, mono: true }]
                : []),
              {
                label: 'Compliance Rail',
                value: 'Linq · Smile ID (AML Protected)',
              },
              ...(formattedVerifiedDate
                ? [{ label: 'Verified On', value: formattedVerifiedDate }]
                : []),
            ].map((row, idx) => (
              <div
                key={row.label}
                style={{
                  position: 'relative',
                  padding: '12px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                {idx > 0 && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 16,
                      right: 0,
                      height: 1,
                      background: 'var(--hig-separator)',
                    }}
                  />
                )}
                <span style={{ fontSize: 13, color: 'var(--hig-label-secondary)' }}>
                  {row.label}
                </span>
                <span
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: 'var(--hig-label)',
                    fontFamily: row.mono ? 'var(--iw-font-mono)' : undefined,
                    textAlign: 'right',
                  }}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        ) : (
          /* Apple HIG One-Time NIN Verification Form */
          <form
            onSubmit={handleSubmitKyc}
            style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <div className="iw-kyc-group">
              <div className="iw-kyc-row-2">
                <div className="iw-kyc-cell">
                  <label htmlFor="iw-settings-kyc-first" className="iw-kyc-label">
                    First name
                  </label>
                  <input
                    id="iw-settings-kyc-first"
                    type="text"
                    className="iw-kyc-input"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="Ada"
                    autoComplete="given-name"
                    spellCheck={false}
                    required
                  />
                </div>
                <div className="iw-kyc-cell">
                  <label htmlFor="iw-settings-kyc-last" className="iw-kyc-label">
                    Last name
                  </label>
                  <input
                    id="iw-settings-kyc-last"
                    type="text"
                    className="iw-kyc-input"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Okafor"
                    autoComplete="family-name"
                    spellCheck={false}
                    required
                  />
                </div>
              </div>

              <div className="iw-kyc-row-2">
                <div className="iw-kyc-cell">
                  <label htmlFor="iw-settings-kyc-email" className="iw-kyc-label">
                    Email
                  </label>
                  <input
                    id="iw-settings-kyc-email"
                    type="email"
                    className="iw-kyc-input"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ada@gmail.com"
                    autoComplete="email"
                    spellCheck={false}
                    required
                  />
                </div>
                <div className="iw-kyc-cell">
                  <label htmlFor="iw-settings-kyc-phone" className="iw-kyc-label">
                    Phone number
                  </label>
                  <input
                    id="iw-settings-kyc-phone"
                    type="tel"
                    className="iw-kyc-input"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="08012345678"
                    autoComplete="tel"
                    spellCheck={false}
                    required
                  />
                </div>
              </div>

              <div className="iw-kyc-cell">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <label htmlFor="iw-settings-kyc-nin" className="iw-kyc-label">
                    Nigerian NIN (11 digits)
                  </label>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                      color:
                        nin.length === 11
                          ? 'var(--hig-green)'
                          : 'var(--hig-label-tertiary)',
                    }}
                  >
                    {nin.length}/11{nin.length === 11 ? ' ✓' : ''}
                  </span>
                </div>
                <input
                  id="iw-settings-kyc-nin"
                  type="text"
                  inputMode="numeric"
                  maxLength={11}
                  className="iw-kyc-input"
                  style={{
                    fontFamily: 'var(--iw-font-mono)',
                    letterSpacing: '0.06em',
                  }}
                  value={nin}
                  onChange={(e) => setNin(e.target.value.replace(/\D/g, '').slice(0, 11))}
                  placeholder="12345678901"
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="iw-hig-btn-primary"
              style={{
                width: '100%',
                minHeight: 48,
                fontSize: 15,
                cursor: submitting ? 'wait' : 'pointer',
              }}
            >
              {submitting ? 'Verifying Identity…' : 'Verify Identity & Unlock ₦ Ramps'}
            </button>

            <p
              style={{
                margin: 0,
                fontSize: 12,
                color: 'var(--hig-label-secondary)',
                lineHeight: 1.5,
              }}
            >
              Instant verification via Linq &amp; Smile ID (no OTP required). Plaintext NIN is never stored — only masked &amp; hashed compliance records are kept for anti-money-laundering protection.
            </p>
          </form>
        )}
      </div>

      {/* What Identity Verification Covers (Apple Inset-Grouped Info Card) */}
      <div
        style={{
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 20,
          padding: isMobile ? 16 : 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontSize: 14.5, fontWeight: 650, color: 'var(--hig-label)' }}>
          Where KYC Is Used
        </div>
        <div className="iw-kyc-group">
          {[
            {
              title: '₦ Naira Bank Deposits (Onramping)',
              detail: 'Generate virtual Nigerian NUBAN accounts to fund Sui or Stellar USDC directly from any bank.',
              status: verified ? 'Unlocked' : 'Requires KYC',
              unlocked: verified,
            },
            {
              title: '₦ Naira Bank Cash-Outs (Offramping)',
              detail: 'Send USDC or XLM from your smart vaults directly to any Nigerian bank account.',
              status: verified ? 'Unlocked' : 'Requires KYC',
              unlocked: verified,
            },
            {
              title: 'Direct Crypto Transfers (Sui, Stellar & 39+ Chains)',
              detail: 'Pure on-chain crypto sends, receives, and NEAR Intents swaps never involve Linq or require KYC.',
              status: 'Always Open',
              unlocked: true,
            },
          ].map((item, idx) => (
            <div
              key={item.title}
              style={{
                position: 'relative',
                padding: '13px 16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              {idx > 0 && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 16,
                    right: 0,
                    height: 1,
                    background: 'var(--hig-separator)',
                  }}
                />
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13.5, fontWeight: 620, color: 'var(--hig-label)' }}>
                  {item.title}
                </div>
                <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 2, lineHeight: 1.45 }}>
                  {item.detail}
                </div>
              </div>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 650,
                  padding: '4px 10px',
                  borderRadius: 9999,
                  background: item.unlocked ? 'var(--hig-green-soft)' : 'var(--hig-fill-secondary)',
                  color: item.unlocked ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {item.status}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
