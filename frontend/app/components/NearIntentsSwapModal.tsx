'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import {
  executeNearIntentsFundingPlan,
  fetchNearIntentsHistory,
  fetchNearIntentsStatus,
  fetchNearIntentsTokens,
  requestNearIntentsQuote,
  type NearIntentsHistoryItemClient,
  type NearIntentsQuoteClient,
  type NearIntentsStatusClient,
  type NearIntentsTokenClient,
} from '../lib/nearIntentsClient';
import type { DeviceStellarOwner } from '../lib/stellarZkClient';

export interface NearIntentsSwapModalProps {
  open: boolean;
  passkeyPublicKey?: string | null;
  stellarDeviceOwner?: DeviceStellarOwner | null;
  solanaOwnerAddress?: string | null;
  isMobile?: boolean;
  onSwapSettled?: () => void;
  onClose: () => void;
}

const FEATURED_CHAINS = ['sui', 'stellar', 'sol', 'base', 'eth', 'arb', 'near', 'btc'] as const;

const CHAIN_LABELS: Record<string, string> = {
  sui: 'Sui',
  stellar: 'Stellar',
  sol: 'Solana',
  base: 'Base',
  eth: 'Ethereum',
  arb: 'Arbitrum',
  op: 'Optimism',
  bsc: 'BNB Chain',
  pol: 'Polygon',
  avax: 'Avalanche',
  near: 'NEAR',
  btc: 'Bitcoin',
  ton: 'TON',
  tron: 'Tron',
  aptos: 'Aptos',
  xrp: 'XRP',
  doge: 'Dogecoin',
  cardano: 'Cardano',
};

function labelForChain(chain: string): string {
  return CHAIN_LABELS[chain.toLowerCase()] || chain.toUpperCase();
}

const QUICK_PRESETS: ReadonlyArray<{
  label: string;
  originSymbol: string;
  originChain: string;
  destSymbol: string;
  destChain: string;
  defaultAmount: string;
}> = [
  { label: 'SUI → XLM', originSymbol: 'SUI', originChain: 'sui', destSymbol: 'XLM', destChain: 'stellar', defaultAmount: '10' },
  { label: 'XLM → SUI', originSymbol: 'XLM', originChain: 'stellar', destSymbol: 'SUI', destChain: 'sui', defaultAmount: '50' },
  { label: 'USDC (Sui) → XLM', originSymbol: 'USDC', originChain: 'sui', destSymbol: 'XLM', destChain: 'stellar', defaultAmount: '5' },
  { label: 'SUI → SOL', originSymbol: 'SUI', originChain: 'sui', destSymbol: 'SOL', destChain: 'sol', defaultAmount: '20' },
  { label: 'USDC (Base) → SUI', originSymbol: 'USDC', originChain: 'base', destSymbol: 'SUI', destChain: 'sui', defaultAmount: '10' },
];

export default function NearIntentsSwapModal({
  open,
  passkeyPublicKey = null,
  stellarDeviceOwner = null,
  solanaOwnerAddress = null,
  isMobile = false,
  onSwapSettled,
  onClose,
}: NearIntentsSwapModalProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;

  const [tab, setTab] = useState<'swap' | 'history'>('swap');
  const [tokens, setTokens] = useState<NearIntentsTokenClient[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);

  const [originAssetId, setOriginAssetId] = useState<string>('nep141:sui.omft.near');
  const [destAssetId, setDestAssetId] = useState<string>(
    'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz'
  );
  const [amount, setAmount] = useState<string>('10');
  const [slippageBps, setSlippageBps] = useState<number>(100);
  const [recipientInput, setRecipientInput] = useState<string>('');
  const [refundInput, setRefundInput] = useState<string>('');

  const [dryQuote, setDryQuote] = useState<NearIntentsQuoteClient | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [liveSwap, setLiveSwap] = useState<NearIntentsQuoteClient | null>(null);
  const [execBusy, setExecBusy] = useState(false);
  const [execStage, setExecStage] = useState<string | null>(null);
  const [execError, setExecError] = useState<string | null>(null);
  const [originTxUrl, setOriginTxUrl] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<NearIntentsStatusClient | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>('');

  const [history, setHistory] = useState<NearIntentsHistoryItemClient[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const settledNotifiedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    if (tokens.length > 0) return;
    let cancelled = false;
    setLoadingTokens(true);
    void fetchNearIntentsTokens()
      .then((list) => {
        if (!cancelled) setTokens(list);
      })
      .catch((err) => {
        if (!cancelled) setQuoteError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingTokens(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tokens.length]);

  useEffect(() => {
    if (!open || tab !== 'history') return;
    let cancelled = false;
    setLoadingHistory(true);
    void fetchNearIntentsHistory(15)
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab]);

  const sortedTokens = useMemo(() => {
    const rank = (chain: string) => {
      const idx = FEATURED_CHAINS.indexOf(chain as any);
      return idx === -1 ? 99 : idx;
    };
    return [...tokens].sort((a, b) => {
      const rDiff = rank(a.blockchain) - rank(b.blockchain);
      if (rDiff !== 0) return rDiff;
      if (a.blockchain !== b.blockchain) return a.blockchain.localeCompare(b.blockchain);
      return a.symbol.localeCompare(b.symbol);
    });
  }, [tokens]);

  const originToken = useMemo(
    () => tokens.find((t) => t.assetId === originAssetId) || null,
    [tokens, originAssetId]
  );
  const destToken = useMemo(
    () => tokens.find((t) => t.assetId === destAssetId) || null,
    [tokens, destAssetId]
  );

  const originNeedsExternalRefund = Boolean(
    originToken && originToken.blockchain !== 'sui' && originToken.blockchain !== 'stellar'
  );
  const destNeedsExternalRecipient = Boolean(
    destToken &&
      destToken.blockchain !== 'sui' &&
      destToken.blockchain !== 'stellar' &&
      !(destToken.blockchain === 'sol' && solanaOwnerAddress)
  );

  // Debounced live dry quote preview
  useEffect(() => {
    if (!open || tab !== 'swap' || liveSwap) return;
    const num = Number(amount);
    if (!originAssetId || !destAssetId || originAssetId === destAssetId || !Number.isFinite(num) || num <= 0) {
      setDryQuote(null);
      return;
    }
    if (originNeedsExternalRefund && !refundInput.trim()) {
      setDryQuote(null);
      setQuoteError(null);
      return;
    }
    if (destNeedsExternalRecipient && !recipientInput.trim()) {
      setDryQuote(null);
      setQuoteError(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setQuoting(true);
      setQuoteError(null);
      void requestNearIntentsQuote({
        originAsset: originAssetId,
        destinationAsset: destAssetId,
        amount: num,
        slippageBps,
        dry: true,
        ...(recipientInput.trim() ? { recipient: recipientInput.trim() } : {}),
        ...(refundInput.trim() ? { refundTo: refundInput.trim() } : {}),
        stellarOwnerAddress: stellarDeviceOwner?.ownerAddress || null,
        solanaOwnerAddress,
      })
        .then((q) => {
          if (!cancelled) setDryQuote(q);
        })
        .catch((err) => {
          if (!cancelled) {
            setDryQuote(null);
            setQuoteError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setQuoting(false);
        });
    }, 380);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    open,
    tab,
    liveSwap,
    originAssetId,
    destAssetId,
    amount,
    slippageBps,
    recipientInput,
    refundInput,
    originNeedsExternalRefund,
    destNeedsExternalRecipient,
    stellarDeviceOwner?.ownerAddress,
    solanaOwnerAddress,
  ]);

  // Real-time 1Click settlement poller while a live swap is active
  useEffect(() => {
    if (!open || !liveSwap?.depositAddress) return;
    if (liveStatus?.isTerminal) {
      if (liveStatus.isSuccess && settledNotifiedRef.current !== liveSwap.depositAddress) {
        settledNotifiedRef.current = liveSwap.depositAddress;
        onSwapSettled?.();
      }
      return;
    }
    let cancelled = false;
    const poll = () => {
      void fetchNearIntentsStatus(liveSwap.depositAddress!, liveSwap.depositMemo)
        .then((st) => {
          if (!cancelled) setLiveStatus(st);
        })
        .catch(() => {});
    };
    const interval = window.setInterval(poll, 4_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [open, liveSwap, liveStatus?.isTerminal, liveStatus?.isSuccess, onSwapSettled]);

  if (!open || typeof document === 'undefined') return null;

  const cardBg = isDark ? 'rgba(18, 19, 25, 0.78)' : 'rgba(255, 255, 255, 0.76)';
  const cardBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.74)';
  const subtleBg = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.5)';
  const rowBg = isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(255, 255, 255, 0.62)';
  const rowBorder = isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.09)';
  const textPrimary = isDark ? '#f4f4f5' : '#0f1117';
  const textSecondary = isDark ? '#a1a1aa' : '#52525b';
  const inputBg = isDark ? 'rgba(0, 0, 0, 0.34)' : 'rgba(255, 255, 255, 0.85)';

  const handleApplyPreset = (p: (typeof QUICK_PRESETS)[number]) => {
    const o = tokens.find(
      (t) => t.blockchain === p.originChain && t.symbol.toUpperCase() === p.originSymbol.toUpperCase()
    );
    const d = tokens.find(
      (t) => t.blockchain === p.destChain && t.symbol.toUpperCase() === p.destSymbol.toUpperCase()
    );
    if (o) setOriginAssetId(o.assetId);
    if (d) setDestAssetId(d.assetId);
    setAmount(p.defaultAmount);
    setLiveSwap(null);
    setLiveStatus(null);
    setExecError(null);
    setOriginTxUrl(null);
  };

  const handleFlip = () => {
    setOriginAssetId(destAssetId);
    setDestAssetId(originAssetId);
    setLiveSwap(null);
    setLiveStatus(null);
    setExecError(null);
  };

  const handleCopy = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(''), 1800);
    } catch {}
  };

  const handleExecuteSwap = async () => {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      setExecError('Enter a valid amount greater than 0.');
      return;
    }
    setExecBusy(true);
    setExecError(null);
    setExecStage('Locking live NEAR Intents 1Click route…');
    try {
      const liveQuote = await requestNearIntentsQuote({
        originAsset: originAssetId,
        destinationAsset: destAssetId,
        amount: num,
        slippageBps,
        dry: false,
        ...(recipientInput.trim() ? { recipient: recipientInput.trim() } : {}),
        ...(refundInput.trim() ? { refundTo: refundInput.trim() } : {}),
        stellarOwnerAddress: stellarDeviceOwner?.ownerAddress || null,
        solanaOwnerAddress,
      });
      setLiveSwap(liveQuote);

      if (liveQuote.fundingPlan) {
        const execRes = await executeNearIntentsFundingPlan({
          fundingPlan: liveQuote.fundingPlan,
          passkeyPublicKey,
          stellarDeviceOwner,
          onStage: (s) => setExecStage(s),
        });
        if (execRes.originExplorerUrl) setOriginTxUrl(execRes.originExplorerUrl);
        if (execRes.swapStatus) setLiveStatus(execRes.swapStatus);
      }
      setExecStage(null);
    } catch (err) {
      setExecError(err instanceof Error ? err.message : String(err));
      setExecStage(null);
    } finally {
      setExecBusy(false);
    }
  };

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Cross-chain swap powered by NEAR Intents"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99994,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 12 : 24,
      }}
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        style={{
          position: 'absolute',
          inset: 0,
          background: isDark ? 'rgba(6, 7, 10, 0.54)' : 'rgba(15, 23, 42, 0.24)',
          backdropFilter: 'blur(12px) saturate(140%)',
          WebkitBackdropFilter: 'blur(12px) saturate(140%)',
        }}
      />
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: 520,
          maxHeight: isMobile ? '88dvh' : '84dvh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 24,
          background: cardBg,
          backdropFilter: 'blur(34px) saturate(190%)',
          WebkitBackdropFilter: 'blur(34px) saturate(190%)',
          border: `1px solid ${cardBorder}`,
          boxShadow: isDark
            ? '0 28px 80px rgba(0, 0, 0, 0.72)'
            : '0 28px 80px rgba(15, 23, 42, 0.16)',
          overflow: 'hidden',
          color: textPrimary,
        }}
      >
        {/* Header */}
        <div
          style={{
            flexShrink: 0,
            padding: '15px 20px 12px',
            borderBottom: `1px solid ${rowBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontSize: 15, fontWeight: 750, letterSpacing: '-0.015em' }}>
              Cross-Chain Swap
            </div>
            <div style={{ fontSize: 11, color: textSecondary }}>
              Powered by NEAR Intents 1Click · 39+ Chains · Non-Custodial
            </div>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <div style={{ display: 'inline-flex', padding: 2, borderRadius: 9, background: subtleBg }}>
              {(['swap', 'history'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 7,
                    border: 'none',
                    background:
                      tab === t
                        ? isDark
                          ? 'rgba(255,255,255,0.14)'
                          : 'rgba(255,255,255,0.9)'
                        : 'transparent',
                    color: tab === t ? textPrimary : textSecondary,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t === 'swap' ? 'Swap' : 'History'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close cross-chain swap"
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: 'none',
                background: 'transparent',
                color: textSecondary,
                cursor: 'pointer',
                fontSize: 19,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          className="luma-center-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '14px 20px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
          }}
        >
          {tab === 'history' ? (
            loadingHistory ? (
              <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: textSecondary }}>
                Loading recent NEAR Intents swaps…
              </div>
            ) : history.length === 0 ? (
              <div
                style={{
                  padding: 24,
                  textAlign: 'center',
                  fontSize: 12.5,
                  color: textSecondary,
                  borderRadius: 14,
                  border: `1px dashed ${rowBorder}`,
                }}
              >
                No cross-chain swaps yet. Start a swap to see real-time NEAR Intents settlement history here.
              </div>
            ) : (
              history.map((s) => (
                <div
                  key={s.id}
                  style={{
                    padding: '11px 13px',
                    borderRadius: 13,
                    background: rowBg,
                    border: `1px solid ${rowBorder}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                      {s.amount_in_formatted} {s.origin_symbol} ({labelForChain(s.origin_chain)}) →{' '}
                      {s.amount_out_formatted} {s.destination_symbol} ({labelForChain(s.destination_chain)})
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: 999,
                        background:
                          s.status === 'SUCCESS'
                            ? 'rgba(16, 185, 129, 0.18)'
                            : s.status === 'FAILED' || s.status === 'REFUNDED'
                              ? 'rgba(239, 68, 68, 0.18)'
                              : 'rgba(56, 189, 248, 0.18)',
                        color:
                          s.status === 'SUCCESS'
                            ? '#10b981'
                            : s.status === 'FAILED' || s.status === 'REFUNDED'
                              ? '#ef4444'
                              : '#0284c7',
                      }}
                    >
                      {s.status}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: textSecondary }}>
                    <span>{s.recipient_handle || `${s.recipient_address.slice(0, 8)}…${s.recipient_address.slice(-6)}`}</span>
                    <a
                      href={`https://explorer.near-intents.org/transactions/${encodeURIComponent(s.deposit_address)}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#fb3401', textDecoration: 'underline' }}
                    >
                      Track ↗
                    </a>
                  </div>
                </div>
              ))
            )
          ) : liveSwap ? (
            /* Live Swap Settlement View */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div
                style={{
                  padding: '13px 14px',
                  borderRadius: 14,
                  background: rowBg,
                  border: `1px solid ${rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>
                    {liveSwap.amountInFormatted} {liveSwap.originToken.symbol} (
                    {labelForChain(liveSwap.originToken.blockchain)}) → ~{liveSwap.amountOutFormatted}{' '}
                    {liveSwap.destinationToken.symbol} ({labelForChain(liveSwap.destinationToken.blockchain)})
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background:
                        liveStatus?.isSuccess
                          ? 'rgba(16, 185, 129, 0.2)'
                          : 'rgba(56, 189, 248, 0.2)',
                      color: liveStatus?.isSuccess ? '#10b981' : '#0284c7',
                    }}
                  >
                    {liveStatus?.status || (execBusy ? 'FUNDING…' : 'PENDING_DEPOSIT')}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: textSecondary }}>
                  Delivering to: <strong style={{ color: textPrimary }}>{liveSwap.recipientDisplay}</strong> · Est.{' '}
                  ~{liveSwap.timeEstimateSec ?? 35}s
                </div>
              </div>

              {liveSwap.fundingPlan?.rail === 'external_deposit' && liveSwap.depositAddress && (
                <div
                  style={{
                    padding: '13px 14px',
                    borderRadius: 14,
                    background: rowBg,
                    border: `1px solid ${rowBorder}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 650 }}>
                    Send exactly {liveSwap.amountInFormatted} {liveSwap.originToken.symbol} on{' '}
                    {labelForChain(liveSwap.originToken.blockchain)} to:
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center' }}>
                    <div style={{ padding: 8, borderRadius: 12, background: '#ffffff' }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&margin=6&data=${encodeURIComponent(
                          liveSwap.depositAddress
                        )}`}
                        alt="NEAR Intents deposit QR"
                        width={140}
                        height={140}
                        style={{ display: 'block', borderRadius: 6 }}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <code
                      style={{
                        flex: 1,
                        fontSize: 11,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        padding: '6px 8px',
                        borderRadius: 8,
                        background: inputBg,
                      }}
                    >
                      {liveSwap.depositAddress}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopy('addr', liveSwap.depositAddress!)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: 'none',
                        background: textPrimary,
                        color: isDark ? '#0f1117' : '#ffffff',
                        fontSize: 11,
                        fontWeight: 650,
                        cursor: 'pointer',
                      }}
                    >
                      {copiedKey === 'addr' ? 'Copied ✓' : 'Copy'}
                    </button>
                  </div>
                  {liveSwap.depositMemo && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#f59e0b' }}>Required Memo:</span>
                      <code style={{ flex: 1, fontSize: 11.5, padding: '4px 8px', borderRadius: 7, background: inputBg }}>
                        {liveSwap.depositMemo}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopy('memo', liveSwap.depositMemo!)}
                        style={{
                          padding: '5px 9px',
                          borderRadius: 8,
                          border: `1px solid ${rowBorder}`,
                          background: 'transparent',
                          color: textPrimary,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedKey === 'memo' ? 'Copied ✓' : 'Copy Memo'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {execStage && (
                <div style={{ fontSize: 12, color: '#0284c7', fontWeight: 600 }}>{execStage}</div>
              )}
              {execError && (
                <div style={{ fontSize: 12, color: '#ef4444', lineHeight: 1.4 }}>{execError}</div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11.5 }}>
                {originTxUrl && (
                  <a href={originTxUrl} target="_blank" rel="noreferrer" style={{ color: '#fb3401', textDecoration: 'underline' }}>
                    Origin Tx ↗
                  </a>
                )}
                {liveStatus?.destinationExplorerUrls?.[0] && (
                  <a
                    href={liveStatus.destinationExplorerUrls[0]}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#10b981', fontWeight: 650, textDecoration: 'underline' }}
                  >
                    Destination Settlement Tx ↗
                  </a>
                )}
                {liveSwap.explorerIntentsUrl && (
                  <a
                    href={liveSwap.explorerIntentsUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: textSecondary, textDecoration: 'underline' }}
                  >
                    NEAR Intents Explorer ↗
                  </a>
                )}
              </div>

              <button
                type="button"
                disabled={execBusy}
                onClick={() => {
                  setLiveSwap(null);
                  setLiveStatus(null);
                  setExecError(null);
                  setOriginTxUrl(null);
                }}
                style={{
                  padding: '9px 14px',
                  borderRadius: 11,
                  border: `1px solid ${rowBorder}`,
                  background: subtleBg,
                  color: textPrimary,
                  fontSize: 12.5,
                  fontWeight: 650,
                  cursor: 'pointer',
                }}
              >
                New Cross-Chain Swap
              </button>
            </div>
          ) : (
            /* Swap Builder View */
            <>
              {/* Quick Presets */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {QUICK_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    disabled={loadingTokens}
                    onClick={() => handleApplyPreset(p)}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 999,
                      border: `1px solid ${rowBorder}`,
                      background: subtleBg,
                      color: textPrimary,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* From Box */}
              <div
                style={{
                  padding: '11px 13px',
                  borderRadius: 14,
                  background: rowBg,
                  border: `1px solid ${rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: textSecondary }}>
                  <span>From</span>
                  <span>
                    {originToken?.blockchain === 'sui'
                      ? '0-Gas Passkey from Sui Mainnet Vault'
                      : originToken?.blockchain === 'stellar'
                        ? '0-Gas Memo Deposit from Stellar Mainnet'
                        : 'External Wallet Deposit'}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <select
                    value={originAssetId}
                    onChange={(e) => setOriginAssetId(e.target.value)}
                    disabled={loadingTokens}
                    style={{
                      flex: '1 1 175px',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: `1px solid ${rowBorder}`,
                      background: inputBg,
                      color: textPrimary,
                      fontSize: 12.5,
                      fontWeight: 650,
                    }}
                  >
                    {sortedTokens.map((t) => (
                      <option key={t.assetId} value={t.assetId}>
                        {t.symbol} · {labelForChain(t.blockchain)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="Amount"
                    style={{
                      width: 116,
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: `1px solid ${rowBorder}`,
                      background: inputBg,
                      color: textPrimary,
                      fontSize: 13,
                      fontWeight: 700,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  />
                </div>
              </div>

              {/* Flip Button */}
              <div style={{ display: 'flex', justifyContent: 'center', margin: '-6px 0' }}>
                <button
                  type="button"
                  onClick={handleFlip}
                  title="Reverse direction"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: '50%',
                    border: `1px solid ${rowBorder}`,
                    background: cardBg,
                    color: textPrimary,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  ⇅
                </button>
              </div>

              {/* To Box */}
              <div
                style={{
                  padding: '11px 13px',
                  borderRadius: 14,
                  background: rowBg,
                  border: `1px solid ${rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: textSecondary }}>
                  <span>To (Estimated Output)</span>
                  <span>
                    {quoting
                      ? 'Quoting…'
                      : dryQuote?.amountOutUsd
                        ? `~$${Number(dryQuote.amountOutUsd).toFixed(2)}`
                        : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <select
                    value={destAssetId}
                    onChange={(e) => setDestAssetId(e.target.value)}
                    disabled={loadingTokens}
                    style={{
                      flex: '1 1 175px',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: `1px solid ${rowBorder}`,
                      background: inputBg,
                      color: textPrimary,
                      fontSize: 12.5,
                      fontWeight: 650,
                    }}
                  >
                    {sortedTokens.map((t) => (
                      <option key={t.assetId} value={t.assetId}>
                        {t.symbol} · {labelForChain(t.blockchain)}
                      </option>
                    ))}
                  </select>
                  <div
                    style={{
                      width: 116,
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: `1px solid ${rowBorder}`,
                      background: subtleBg,
                      color: textPrimary,
                      fontSize: 13,
                      fontWeight: 700,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {quoting ? '…' : dryQuote ? dryQuote.amountOutFormatted : '—'}
                  </div>
                </div>
              </div>

              {/* Recipient & Optional Refund */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <input
                  type="text"
                  value={recipientInput}
                  onChange={(e) => setRecipientInput(e.target.value)}
                  placeholder={
                    destNeedsExternalRecipient
                      ? `Required: ${labelForChain(destToken?.blockchain || '')} recipient address`
                      : `Recipient (leave blank for your own vault, or enter @username / address)`
                  }
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 11px',
                    borderRadius: 10,
                    border: `1px solid ${rowBorder}`,
                    background: inputBg,
                    color: textPrimary,
                    fontSize: 12,
                  }}
                />
                {originNeedsExternalRefund && (
                  <input
                    type="text"
                    value={refundInput}
                    onChange={(e) => setRefundInput(e.target.value)}
                    placeholder={`Required: your ${labelForChain(originToken?.blockchain || '')} sender/refund address`}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '8px 11px',
                      borderRadius: 10,
                      border: `1px solid ${rowBorder}`,
                      background: inputBg,
                      color: textPrimary,
                      fontSize: 12,
                    }}
                  />
                )}
              </div>

              {/* Slippage + Quote Summary */}
              <div
                style={{
                  padding: '9px 12px',
                  borderRadius: 12,
                  background: subtleBg,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  fontSize: 11.5,
                  color: textSecondary,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Max Slippage</span>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {[50, 100, 200].map((bps) => (
                      <button
                        key={bps}
                        type="button"
                        onClick={() => setSlippageBps(bps)}
                        style={{
                          padding: '2px 7px',
                          borderRadius: 6,
                          border: `1px solid ${slippageBps === bps ? '#fb3401' : rowBorder}`,
                          background: slippageBps === bps ? 'rgba(251, 52, 1, 0.14)' : 'transparent',
                          color: slippageBps === bps ? textPrimary : textSecondary,
                          fontSize: 10.5,
                          fontWeight: 650,
                          cursor: 'pointer',
                        }}
                      >
                        {(bps / 100).toFixed(1)}%
                      </button>
                    ))}
                  </div>
                </div>
                {dryQuote && (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Minimum Received</span>
                      <strong style={{ color: textPrimary }}>
                        {dryQuote.minAmountOutFormatted} {dryQuote.destinationToken.symbol}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Estimated Settlement</span>
                      <strong style={{ color: textPrimary }}>
                        ~{dryQuote.timeEstimateSec ?? 35}s · NEAR Intents 1Click
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Destination</span>
                      <span style={{ color: textPrimary }}>{dryQuote.recipientDisplay}</span>
                    </div>
                  </>
                )}
              </div>

              {dryQuote?.warnings?.length ? (
                <div
                  style={{
                    fontSize: 11.5,
                    color: '#d97706',
                    background: 'rgba(245, 158, 11, 0.12)',
                    padding: '8px 10px',
                    borderRadius: 10,
                    lineHeight: 1.4,
                  }}
                >
                  {dryQuote.warnings.join(' ')}
                </div>
              ) : null}

              {(quoteError || execError) && (
                <div style={{ fontSize: 12, color: '#ef4444', lineHeight: 1.4 }}>
                  {execError || quoteError}
                </div>
              )}

              <button
                type="button"
                disabled={execBusy || quoting || !dryQuote}
                onClick={() => void handleExecuteSwap()}
                style={{
                  padding: '11px 16px',
                  borderRadius: 12,
                  border: 'none',
                  background: !dryQuote || execBusy ? 'rgba(251, 52, 1, 0.45)' : '#fb3401',
                  color: '#ffffff',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: execBusy ? 'wait' : !dryQuote ? 'not-allowed' : 'pointer',
                }}
              >
                {execBusy
                  ? execStage || 'Executing Swap…'
                  : originToken?.blockchain === 'sui'
                    ? 'Authorize with Passkey & Swap (0 Gas)'
                    : originToken?.blockchain === 'stellar'
                      ? 'Sign & Swap via Stellar (0 Gas)'
                      : 'Lock Quote & Generate Deposit Address'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
