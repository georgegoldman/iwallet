'use client';

import React, { useEffect, useMemo, useState } from 'react';
import type { A2UIActionDescriptor, A2UIVaultFundingCardDataClient } from '../lib/a2ui';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  getCrossChainDisplayLabel,
  getCrossChainRefundFormatHint,
  getCrossChainRefundPlaceholder,
  isValidCrossChainRefundAddress,
  readSavedCrossChainRefundAddress,
  saveCrossChainRefundAddress,
} from '../lib/crossChainRefund';
import {
  blockNonDecimalKeyDown,
  ceilCleanDepositAmount,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../lib/numericInput';
import { fetchNearIntentsStatus, type NearIntentsStatusClient } from '../lib/nearIntentsClient';
import SuiLogo from './SuiLogo';
import StellarLogo from './StellarLogo';

export interface VaultFundingCardProps {
  funding: A2UIVaultFundingCardDataClient;
  isMobile?: boolean;
  busyAction?: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}

interface ExternalOriginPreset {
  id: string;
  chain: string;
  chainLabel: string;
  symbol: string;
  defaultAmount: string;
}

const EXTERNAL_ORIGIN_PRESETS: ExternalOriginPreset[] = [
  { id: 'base:USDC', chain: 'base', chainLabel: 'Base', symbol: 'USDC', defaultAmount: '2' },
  { id: 'eth:USDC', chain: 'eth', chainLabel: 'Ethereum', symbol: 'USDC', defaultAmount: '5' },
  { id: 'eth:ETH', chain: 'eth', chainLabel: 'Ethereum', symbol: 'ETH', defaultAmount: '0.005' },
  { id: 'sol:USDC', chain: 'sol', chainLabel: 'Solana', symbol: 'USDC', defaultAmount: '2' },
  { id: 'sol:SOL', chain: 'sol', chainLabel: 'Solana', symbol: 'SOL', defaultAmount: '0.05' },
  { id: 'pol:USDC', chain: 'pol', chainLabel: 'Polygon', symbol: 'USDC', defaultAmount: '2' },
  { id: 'arb:USDC', chain: 'arb', chainLabel: 'Arbitrum', symbol: 'USDC', defaultAmount: '2' },
  { id: 'bsc:USDC', chain: 'bsc', chainLabel: 'BNB Chain', symbol: 'USDC', defaultAmount: '2' },
  { id: 'bsc:BNB', chain: 'bsc', chainLabel: 'BNB Chain', symbol: 'BNB', defaultAmount: '0.01' },
  { id: 'btc:BTC', chain: 'btc', chainLabel: 'Bitcoin', symbol: 'BTC', defaultAmount: '0.0005' },
  { id: 'cardano:ADA', chain: 'cardano', chainLabel: 'Cardano', symbol: 'ADA', defaultAmount: '10' },
  { id: 'tron:USDT', chain: 'tron', chainLabel: 'TRON', symbol: 'USDT', defaultAmount: '5' },
];

interface LiveExternalDeposit {
  depositAddress: string;
  depositMemo: string | null;
  amountInFormatted: string;
  originSymbol: string;
  originChainLabel: string;
  amountOutFormatted: string;
  destSymbol: string;
  destVaultLabel: string;
  deadline: string | null;
  explorerIntentsUrl: string;
}

function buildQrUrl(data: string, size = 160): string {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=6&data=${encodeURIComponent(data)}`;
}

export default function VaultFundingCard({
  funding,
  isMobile = false,
  busyAction = null,
  onDispatchAction,
}: VaultFundingCardProps) {
  const hasSui = Boolean(funding.sui?.address);
  const hasStellarVault = Boolean(funding.stellar?.vaultAddress);
  const hasStellarClassic = Boolean(funding.stellar?.classicAddress);
  const hasStellar = hasStellarVault || hasStellarClassic;

  const initialVault: 'sui' | 'stellar' =
    funding.primaryChain === 'stellar' && hasStellar
      ? 'stellar'
      : hasSui
        ? 'sui'
        : hasStellar
          ? 'stellar'
          : 'sui';

  const [mode, setMode] = useState<'direct' | 'other_chain' | 'naira'>('direct');
  const [selectedVault, setSelectedVault] = useState<'sui' | 'stellar'>(initialVault);
  const [stellarAddressKind, setStellarAddressKind] = useState<'classic' | 'vault'>(
    hasStellarClassic ? 'classic' : 'vault'
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const initialBridgeVault: 'sui' | 'stellar' =
    initialVault === 'stellar' && hasStellarClassic ? 'stellar' : hasSui ? 'sui' : 'stellar';

  // External cross-chain (NEAR Intents 1Click) state
  const [originId, setOriginId] = useState<string>(EXTERNAL_ORIGIN_PRESETS[0]!.id);
  const [destVault, setDestVault] = useState<'sui' | 'stellar'>(initialBridgeVault);
  const [destAsset, setDestAsset] = useState<'USDC' | 'SUI' | 'XLM'>(() => {
    const req = String(funding.requestedAsset || '').toUpperCase();
    if (initialBridgeVault === 'stellar') return req === 'XLM' ? 'XLM' : 'USDC';
    return req === 'SUI' ? 'SUI' : 'USDC';
  });
  const [bridgeAmount, setBridgeAmount] = useState<string>(() => {
    const n = Number(funding.requestedAmount);
    if (Number.isFinite(n) && n > 0) {
      return ceilCleanDepositAmount(Math.max(n * 1.05, n + 0.05), 3);
    }
    return '2';
  });
  const [refundAddr, setRefundAddr] = useState<string>('');
  const [bridgeBusy, setBridgeBusy] = useState<boolean>(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [needsXlmSwitchHint, setNeedsXlmSwitchHint] = useState<boolean>(false);
  const [liveDeposit, setLiveDeposit] = useState<LiveExternalDeposit | null>(null);
  const [liveStatus, setLiveStatus] = useState<NearIntentsStatusClient | null>(null);

  // Naira bank transfer state
  const [nairaVault, setNairaVault] = useState<'sui' | 'stellar'>(initialBridgeVault);
  const [nairaAsset, setNairaAsset] = useState<'USDC' | 'XLM'>(
    initialBridgeVault === 'stellar' &&
      String(funding.requestedAsset || '').toUpperCase() === 'XLM'
      ? 'XLM'
      : 'USDC'
  );
  const [nairaAmount, setNairaAmount] = useState<string>(() => {
    const n = Number(funding.requestedAmount);
    if (Number.isFinite(n) && n > 0) return String(Math.max(1, Number(n.toFixed(2))));
    return '2';
  });

  const activeOrigin = useMemo(
    () =>
      EXTERNAL_ORIGIN_PRESETS.find((p) => p.id === originId) || EXTERNAL_ORIGIN_PRESETS[0]!,
    [originId]
  );

  useEffect(() => {
    const saved = readSavedCrossChainRefundAddress(activeOrigin.chain);
    if (saved) setRefundAddr(saved);
    else setRefundAddr('');
  }, [activeOrigin.chain]);

  // Poll live NEAR Intents settlement while an external deposit address is active
  useEffect(() => {
    if (!liveDeposit?.depositAddress) return;
    if (liveStatus?.isTerminal) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const st = await fetchNearIntentsStatus(
          liveDeposit.depositAddress,
          liveDeposit.depositMemo
        );
        if (!cancelled) setLiveStatus(st);
      } catch {
        // non-fatal background poll
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [liveDeposit?.depositAddress, liveDeposit?.depositMemo, liveStatus?.isTerminal]);

  const handleCopy = (key: string, value: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const activeDirectAddress = useMemo(() => {
    if (selectedVault === 'stellar') {
      if (stellarAddressKind === 'vault' && hasStellarVault) {
        return funding.stellar?.vaultAddress || '';
      }
      return funding.stellar?.classicAddress || funding.stellar?.vaultAddress || '';
    }
    return funding.sui?.address || '';
  }, [
    selectedVault,
    stellarAddressKind,
    hasStellarVault,
    funding.stellar?.classicAddress,
    funding.stellar?.vaultAddress,
    funding.sui?.address,
  ]);

  const activeDirectNetworkLabel =
    selectedVault === 'stellar'
      ? funding.stellar?.networkLabel || 'Stellar Mainnet'
      : funding.sui?.networkLabel || 'Sui Mainnet';

  const handleGenerateExternalQuote = async (overrideDestAsset?: 'USDC' | 'SUI' | 'XLM') => {
    if (bridgeBusy) return;
    setBridgeError(null);
    setNeedsXlmSwitchHint(false);

    const chosenDestAsset = overrideDestAsset || destAsset;
    const amt = Number(bridgeAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setBridgeError(`Enter a valid ${activeOrigin.symbol} amount to send.`);
      return;
    }

    const cleanRefund = refundAddr.trim();
    if (cleanRefund && !isValidCrossChainRefundAddress(activeOrigin.chain, cleanRefund)) {
      setBridgeError(
        `Enter a valid ${getCrossChainRefundFormatHint(activeOrigin.chain)} refund address, or leave it blank.`
      );
      return;
    }

    const recipientAddr =
      destVault === 'stellar'
        ? (funding.stellar?.classicAddress || '').trim()
        : (funding.sui?.address || '').trim();

    if (!recipientAddr || (destVault === 'stellar' && !/^G[A-Z2-7]{55}$/.test(recipientAddr))) {
      setBridgeError(
        destVault === 'stellar'
          ? 'Cross-chain deposits to Stellar require your Classic Stellar (G…) account. Switch destination to Sui Vault or send directly to your Stellar Vault QR.'
          : 'Your Sui vault address is not available yet.'
      );
      return;
    }

    if (cleanRefund) {
      saveCrossChainRefundAddress(activeOrigin.chain, cleanRefund);
    }

    setBridgeBusy(true);
    try {
      const cleanAmt = ceilCleanDepositAmount(amt, 4);
      const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          originAsset: activeOrigin.symbol,
          originChain: activeOrigin.chain,
          destinationAsset: chosenDestAsset,
          destinationChain: destVault,
          amount: cleanAmt !== '0' ? cleanAmt : amt,
          swapType: 'FLEX_INPUT',
          slippageBps: 100,
          dry: false,
          recipient: recipientAddr,
          ...(cleanRefund ? { refundTo: cleanRefund } : {}),
          ...(funding.stellar?.classicAddress
            ? { stellarOwnerAddress: funding.stellar.classicAddress }
            : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      const q = json?.quote || json;
      if (!res.ok || !q?.depositAddress) {
        const errMsg = String(
          json?.error ||
            json?.message ||
            `Could not generate a ${activeOrigin.chainLabel} deposit address right now.`
        );
        if (
          destVault === 'stellar' &&
          chosenDestAsset === 'USDC' &&
          /trustline|not activated/i.test(errMsg)
        ) {
          setNeedsXlmSwitchHint(true);
        }
        throw new Error(errMsg);
      }

      const amountInClean =
        ceilCleanDepositAmount(String(q.amountInFormatted || amt), 4) !== '0'
          ? ceilCleanDepositAmount(String(q.amountInFormatted || amt), 4)
          : String(q.amountInFormatted || amt);
      setLiveStatus(null);
      setLiveDeposit({
        depositAddress: String(q.depositAddress),
        depositMemo: q.depositMemo ? String(q.depositMemo) : null,
        amountInFormatted: amountInClean,
        originSymbol: activeOrigin.symbol,
        originChainLabel: activeOrigin.chainLabel,
        amountOutFormatted: String(q.amountOutFormatted || ''),
        destSymbol: chosenDestAsset,
        destVaultLabel: destVault === 'stellar' ? 'Stellar Vault' : 'Sui Vault',
        deadline: q.deadline ? String(q.deadline) : null,
        explorerIntentsUrl:
          q.explorerIntentsUrl ||
          `https://explorer.near-intents.org/transactions/${encodeURIComponent(String(q.depositAddress))}`,
      });
    } catch (err) {
      setBridgeError(
        err instanceof Error ? err.message : 'Unable to generate external deposit address.'
      );
    } finally {
      setBridgeBusy(false);
    }
  };

  const targetTitle =
    selectedVault === 'stellar' ? 'Fund Your Stellar Vault' : 'Fund Your Sui Vault';

  const pillBadgeText =
    funding.requestedAmount && funding.requestedAsset
      ? `${funding.reason === 'insufficient_balance' ? 'Need' : 'Target'} ${funding.requestedAmount} ${funding.requestedAsset}`
      : 'External Funding';

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: isMobile ? '13px 13px' : '15px 16px',
        borderRadius: 16,
        background: 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        boxShadow: 'var(--hig-shadow-sm)',
        color: 'var(--hig-label)',
        width: '100%',
        maxWidth: 560,
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <div
            style={{
              fontSize: 14.5,
              fontWeight: 660,
              letterSpacing: '-0.015em',
              color: 'var(--hig-label)',
            }}
          >
            {targetTitle}
          </div>
          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', lineHeight: 1.4 }}>
            Scan the QR code or copy your address to send from an external wallet.
          </div>
        </div>
        <span
          style={{
            fontSize: 11,
            fontWeight: 620,
            fontFamily: 'var(--iw-font-mono)',
            padding: '3px 9px',
            borderRadius: 999,
            background: 'var(--hig-tint-soft)',
            color: 'var(--hig-tint)',
            border: '1px solid var(--hig-tint-border)',
            whiteSpace: 'nowrap',
          }}
        >
          {pillBadgeText}
        </span>
      </div>

      {/* Mode segmented control */}
      <div
        role="tablist"
        aria-label="Funding method"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 4,
          padding: 3,
          borderRadius: 11,
          background: 'var(--hig-surface-secondary)',
          border: '1px solid var(--hig-separator)',
        }}
      >
        {(
          [
            { id: 'direct', label: 'QR & Address' },
            { id: 'other_chain', label: 'Another Chain' },
            { id: 'naira', label: '₦ Naira Bank' },
          ] as const
        ).map((tab) => {
          const active = mode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setMode(tab.id)}
              style={{
                minHeight: 33,
                padding: '0 8px',
                borderRadius: 8,
                border: active ? '1px solid var(--hig-separator)' : '1px solid transparent',
                background: active ? 'var(--hig-surface)' : 'transparent',
                color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                fontSize: 12,
                fontWeight: active ? 640 : 530,
                boxShadow: active ? '0 1px 2px rgba(0, 0, 0, 0.06)' : 'none',
                cursor: 'pointer',
                transition: 'all 0.14s ease',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Direct Deposit QR & Copyable Address */}
      {mode === 'direct' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {hasSui && hasStellar && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
              {(
                [
                  { id: 'stellar', label: 'Stellar Vault' },
                  { id: 'sui', label: 'Sui Vault' },
                ] as const
              ).map((v) => {
                const active = selectedVault === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setSelectedVault(v.id)}
                    style={{
                      minHeight: 36,
                      borderRadius: 10,
                      border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                      background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface-secondary)',
                      color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                      fontSize: 12.5,
                      fontWeight: active ? 640 : 520,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      cursor: 'pointer',
                    }}
                  >
                    {v.id === 'sui' ? (
                      <SuiLogo size={13} variant="brand" />
                    ) : (
                      <StellarLogo size={13} variant="brand" />
                    )}
                    <span>{v.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {selectedVault === 'stellar' && hasStellarVault && hasStellarClassic && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'classic', label: 'Classic Account (G…)' },
                  { id: 'vault', label: 'Soroban Vault (C…)' },
                ] as const
              ).map((opt) => {
                const active = stellarAddressKind === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStellarAddressKind(opt.id)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 999,
                      border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                      background: active ? 'var(--hig-tint-soft)' : 'transparent',
                      color: active ? 'var(--hig-tint)' : 'var(--hig-label-secondary)',
                      fontSize: 11.5,
                      fontWeight: active ? 620 : 520,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}

          {activeDirectAddress ? (
            <div
              style={{
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                alignItems: isMobile ? 'center' : 'flex-start',
                gap: 14,
                padding: '13px 13px',
                borderRadius: 13,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div
                style={{
                  padding: 8,
                  borderRadius: 12,
                  background: '#ffffff',
                  boxShadow: '0 2px 8px rgba(0, 0, 0, 0.08)',
                  flexShrink: 0,
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={buildQrUrl(activeDirectAddress, 160)}
                  alt={`${activeDirectNetworkLabel} deposit QR code`}
                  width={isMobile ? 148 : 124}
                  height={isMobile ? 148 : 124}
                  style={{ display: 'block', borderRadius: 5 }}
                />
              </div>

              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  width: isMobile ? '100%' : undefined,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 640, color: 'var(--hig-label)' }}>
                    {activeDirectNetworkLabel}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--hig-label-secondary)' }}>
                    ·{' '}
                    {selectedVault === 'stellar'
                      ? stellarAddressKind === 'classic'
                        ? 'Works with LOBSTR, exchanges & all Stellar wallets (XLM / USDC)'
                        : 'Soroban contract wallets only (e.g. Freighter · USDC / XLM)'
                      : 'SUI, USDC, or any Sui token'}
                  </span>
                </div>

                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--hig-surface)',
                    border: '1px solid var(--hig-separator)',
                    fontFamily: 'var(--iw-font-mono)',
                    fontSize: 11.5,
                    lineHeight: 1.45,
                    color: 'var(--hig-label)',
                    wordBreak: 'break-all',
                    userSelect: 'all',
                  }}
                >
                  {activeDirectAddress}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => handleCopy('direct-addr', activeDirectAddress)}
                    style={{
                      minHeight: 34,
                      padding: '0 14px',
                      borderRadius: 999,
                      border: 'none',
                      background: 'var(--hig-tint)',
                      color: 'var(--hig-tint-fg, #ffffff)',
                      fontSize: 12,
                      fontWeight: 620,
                      cursor: 'pointer',
                    }}
                  >
                    {copiedKey === 'direct-addr' ? 'Copied Address ✓' : 'Copy Address'}
                  </button>

                  {selectedVault === 'sui' && funding.sui?.suinsName && (
                    <button
                      type="button"
                      onClick={() => handleCopy('suins', funding.sui!.suinsName!)}
                      style={{
                        minHeight: 34,
                        padding: '0 12px',
                        borderRadius: 999,
                        border: '1px solid var(--hig-separator)',
                        background: 'var(--hig-surface)',
                        color: 'var(--hig-label)',
                        fontSize: 12,
                        fontWeight: 560,
                        cursor: 'pointer',
                      }}
                    >
                      {copiedKey === 'suins'
                        ? 'Copied Handle ✓'
                        : `Copy ${funding.sui.suinsName}`}
                    </button>
                  )}

                  {selectedVault === 'sui' && (
                    <button
                      type="button"
                      disabled={busyAction === 'wallet.stage_received_assets'}
                      onClick={() =>
                        onDispatchAction({
                          name: 'wallet.stage_received_assets',
                          payload: {},
                        })
                      }
                      style={{
                        minHeight: 34,
                        padding: '0 12px',
                        borderRadius: 999,
                        border: '1px solid var(--hig-separator)',
                        background: 'transparent',
                        color: 'var(--hig-label-secondary)',
                        fontSize: 12,
                        fontWeight: 560,
                        cursor:
                          busyAction === 'wallet.stage_received_assets' ? 'wait' : 'pointer',
                      }}
                    >
                      {busyAction === 'wallet.stage_received_assets'
                        ? 'Syncing…'
                        : "I've Sent · Sync"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div
              style={{
                padding: '14px 12px',
                borderRadius: 12,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                fontSize: 12.5,
                color: 'var(--hig-label-secondary)',
              }}
            >
              Deposit address is still activating. Try the &ldquo;Another Chain&rdquo; or &ldquo;₦ Naira Bank&rdquo; tab.
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Fund from Another Chain via NEAR Intents 1Click */}
      {mode === 'other_chain' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {liveDeposit ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: '13px 13px',
                borderRadius: 13,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: isMobile ? 'column' : 'row',
                  alignItems: isMobile ? 'center' : 'flex-start',
                  gap: 14,
                }}
              >
                <div
                  style={{
                    padding: 8,
                    borderRadius: 12,
                    background: '#ffffff',
                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.08)',
                    flexShrink: 0,
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={buildQrUrl(liveDeposit.depositAddress, 160)}
                    alt={`${liveDeposit.originChainLabel} cross-chain deposit QR`}
                    width={isMobile ? 148 : 124}
                    height={isMobile ? 148 : 124}
                    style={{ display: 'block', borderRadius: 5 }}
                  />
                </div>
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    width: isMobile ? '100%' : undefined,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                    Send {liveDeposit.amountInFormatted} {liveDeposit.originSymbol} on{' '}
                    {liveDeposit.originChainLabel}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--hig-label-secondary)' }}>
                    Delivers ~{liveDeposit.amountOutFormatted} {liveDeposit.destSymbol} into your{' '}
                    {liveDeposit.destVaultLabel} via NEAR Intents
                  </div>
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: 'var(--hig-surface)',
                      border: '1px solid var(--hig-separator)',
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 11.5,
                      lineHeight: 1.45,
                      wordBreak: 'break-all',
                      userSelect: 'all',
                    }}
                  >
                    {liveDeposit.depositAddress}
                  </div>
                  {liveDeposit.depositMemo && (
                    <div
                      style={{
                        fontSize: 11.5,
                        fontFamily: 'var(--iw-font-mono)',
                        color: 'var(--hig-orange)',
                      }}
                    >
                      Required Memo: {liveDeposit.depositMemo}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => handleCopy('ni-addr', liveDeposit.depositAddress)}
                      style={{
                        minHeight: 33,
                        padding: '0 13px',
                        borderRadius: 999,
                        border: 'none',
                        background: 'var(--hig-tint)',
                        color: 'var(--hig-tint-fg, #ffffff)',
                        fontSize: 12,
                        fontWeight: 620,
                        cursor: 'pointer',
                      }}
                    >
                      {copiedKey === 'ni-addr' ? 'Copied Address ✓' : 'Copy Deposit Address'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy('ni-amt', liveDeposit.amountInFormatted)}
                      style={{
                        minHeight: 33,
                        padding: '0 12px',
                        borderRadius: 999,
                        border: '1px solid var(--hig-separator)',
                        background: 'var(--hig-surface)',
                        color: 'var(--hig-label)',
                        fontSize: 12,
                        fontWeight: 560,
                        cursor: 'pointer',
                      }}
                    >
                      {copiedKey === 'ni-amt' ? 'Copied Amount ✓' : 'Copy Amount'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLiveDeposit(null);
                        setLiveStatus(null);
                      }}
                      style={{
                        minHeight: 33,
                        padding: '0 11px',
                        borderRadius: 999,
                        border: '1px solid var(--hig-separator)',
                        background: 'transparent',
                        color: 'var(--hig-label-secondary)',
                        fontSize: 12,
                        fontWeight: 540,
                        cursor: 'pointer',
                      }}
                    >
                      Change Chain
                    </button>
                  </div>
                </div>
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  paddingTop: 6,
                  borderTop: '1px solid var(--hig-separator)',
                  fontSize: 11.5,
                }}
              >
                <span
                  style={{
                    fontFamily: 'var(--iw-font-mono)',
                    color: liveStatus?.isSuccess
                      ? 'var(--hig-green)'
                      : 'var(--hig-label-secondary)',
                  }}
                >
                  {liveStatus
                    ? `Status: ${liveStatus.phaseLabel || liveStatus.status}`
                    : 'Waiting for your external transfer…'}
                </span>
                <a
                  href={liveDeposit.explorerIntentsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    color: 'var(--hig-tint)',
                    fontWeight: 560,
                    textDecoration: 'none',
                  }}
                >
                  Track Bridge ↗
                </a>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ fontSize: 11.5, color: 'var(--hig-label-secondary)' }}>
                Pick the external wallet chain &amp; token you want to send from:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {EXTERNAL_ORIGIN_PRESETS.map((preset) => {
                  const active = preset.id === originId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setOriginId(preset.id);
                        setBridgeError(null);
                        setNeedsXlmSwitchHint(false);
                        if (preset.symbol !== 'USDC' && preset.symbol !== 'USDT') {
                          setBridgeAmount(preset.defaultAmount);
                        }
                      }}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 999,
                        border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                        background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface-secondary)',
                        color: active ? 'var(--hig-tint)' : 'var(--hig-label)',
                        fontSize: 11.5,
                        fontWeight: active ? 640 : 520,
                        cursor: 'pointer',
                      }}
                    >
                      {preset.symbol} · {preset.chainLabel}
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label
                    style={{
                      fontSize: 11.5,
                      fontWeight: 560,
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    Amount ({activeOrigin.symbol} on {activeOrigin.chainLabel})
                  </label>
                  <input
                    {...DECIMAL_AMOUNT_INPUT_PROPS}
                    value={bridgeAmount}
                    onKeyDown={blockNonDecimalKeyDown}
                    onChange={(e) => {
                      setBridgeAmount(sanitizeDecimalAmountInput(e.target.value));
                      setBridgeError(null);
                    }}
                    placeholder="2"
                    style={{
                      minHeight: 38,
                      padding: '0 10px',
                      borderRadius: 10,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-surface-secondary)',
                      color: 'var(--hig-label)',
                      fontSize: 13.5,
                      fontFamily: 'var(--iw-font-mono)',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label
                    style={{
                      fontSize: 11.5,
                      fontWeight: 560,
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    Receive into
                  </label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(
                      [
                        ...(hasStellarClassic
                          ? [
                              { vault: 'stellar' as const, asset: 'USDC' as const, label: 'Stellar USDC' },
                              { vault: 'stellar' as const, asset: 'XLM' as const, label: 'Stellar XLM' },
                            ]
                          : []),
                        ...(hasSui
                          ? [
                              { vault: 'sui' as const, asset: 'USDC' as const, label: 'Sui USDC' },
                              { vault: 'sui' as const, asset: 'SUI' as const, label: 'Sui SUI' },
                            ]
                          : []),
                      ]
                    ).map((opt) => {
                      const active = destVault === opt.vault && destAsset === opt.asset;
                      return (
                        <button
                          key={`${opt.vault}-${opt.asset}`}
                          type="button"
                          onClick={() => {
                            setDestVault(opt.vault);
                            setDestAsset(opt.asset);
                            setBridgeError(null);
                            setNeedsXlmSwitchHint(false);
                          }}
                          style={{
                            flex: 1,
                            minHeight: 38,
                            padding: '0 8px',
                            borderRadius: 10,
                            border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                            background: active
                              ? 'var(--hig-tint-soft)'
                              : 'var(--hig-surface-secondary)',
                            color: active ? 'var(--hig-tint)' : 'var(--hig-label)',
                            fontSize: 11.5,
                            fontWeight: active ? 640 : 520,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label
                  style={{
                    fontSize: 11.5,
                    fontWeight: 560,
                    color: 'var(--hig-label-secondary)',
                  }}
                >
                  {getCrossChainDisplayLabel(activeOrigin.chain)} refund address (optional)
                </label>
                <input
                  type="text"
                  value={refundAddr}
                  onChange={(e) => {
                    setRefundAddr(e.target.value);
                    setBridgeError(null);
                  }}
                  placeholder={getCrossChainRefundPlaceholder(activeOrigin.chain)}
                  spellCheck={false}
                  style={{
                    minHeight: 36,
                    padding: '0 10px',
                    borderRadius: 10,
                    border: '1px solid var(--hig-separator)',
                    background: 'var(--hig-surface-secondary)',
                    color: 'var(--hig-label)',
                    fontSize: 12,
                    fontFamily: 'var(--iw-font-mono)',
                  }}
                />
              </div>

              {bridgeError && (
                <div style={{ fontSize: 12, color: 'var(--hig-red)', lineHeight: 1.4 }}>
                  {bridgeError}
                  {needsXlmSwitchHint && (
                    <div style={{ marginTop: 6 }}>
                      <button
                        type="button"
                        onClick={() => {
                          setDestAsset('XLM');
                          void handleGenerateExternalQuote('XLM');
                        }}
                        style={{
                          padding: '5px 11px',
                          borderRadius: 999,
                          border: '1px solid var(--hig-tint-border)',
                          background: 'var(--hig-tint-soft)',
                          color: 'var(--hig-tint)',
                          fontSize: 11.5,
                          fontWeight: 620,
                          cursor: 'pointer',
                        }}
                      >
                        Receive XLM on Stellar instead →
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={bridgeBusy}
                onClick={() => void handleGenerateExternalQuote()}
                style={{
                  width: '100%',
                  minHeight: 40,
                  borderRadius: 999,
                  border: 'none',
                  background: 'var(--hig-tint)',
                  color: 'var(--hig-tint-fg, #ffffff)',
                  fontSize: 13,
                  fontWeight: 620,
                  cursor: bridgeBusy ? 'wait' : 'pointer',
                }}
              >
                {bridgeBusy
                  ? 'Generating Deposit QR & Address…'
                  : `Get ${activeOrigin.chainLabel} Deposit QR & Address`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Fund with ₦ Naira Bank Transfer (Linq NUBAN) */}
      {mode === 'naira' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', lineHeight: 1.45 }}>
            Generate a one-time Nigerian NUBAN virtual bank account and transfer ₦ Naira directly into your vault.
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 11.5, fontWeight: 560, color: 'var(--hig-label-secondary)' }}>
                Amount ({nairaAsset})
              </label>
              <input
                {...DECIMAL_AMOUNT_INPUT_PROPS}
                value={nairaAmount}
                onKeyDown={blockNonDecimalKeyDown}
                onChange={(e) => setNairaAmount(sanitizeDecimalAmountInput(e.target.value))}
                placeholder="2"
                style={{
                  minHeight: 38,
                  padding: '0 10px',
                  borderRadius: 10,
                  border: '1px solid var(--hig-separator)',
                  background: 'var(--hig-surface-secondary)',
                  color: 'var(--hig-label)',
                  fontSize: 13.5,
                  fontFamily: 'var(--iw-font-mono)',
                }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 11.5, fontWeight: 560, color: 'var(--hig-label-secondary)' }}>
                Destination Vault
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                {(
                  [
                    ...(hasStellarClassic
                      ? [
                          { vault: 'stellar' as const, asset: 'USDC' as const, label: 'Stellar USDC' },
                          { vault: 'stellar' as const, asset: 'XLM' as const, label: 'Stellar XLM' },
                        ]
                      : []),
                    ...(hasSui
                      ? [{ vault: 'sui' as const, asset: 'USDC' as const, label: 'Sui USDC' }]
                      : []),
                  ]
                ).map((opt) => {
                  const active = nairaVault === opt.vault && nairaAsset === opt.asset;
                  return (
                    <button
                      key={`ngn-${opt.vault}-${opt.asset}`}
                      type="button"
                      onClick={() => {
                        setNairaVault(opt.vault);
                        setNairaAsset(opt.asset);
                      }}
                      style={{
                        flex: 1,
                        minHeight: 38,
                        padding: '0 8px',
                        borderRadius: 10,
                        border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                        background: active
                          ? 'var(--hig-tint-soft)'
                          : 'var(--hig-surface-secondary)',
                        color: active ? 'var(--hig-tint)' : 'var(--hig-label)',
                        fontSize: 11.5,
                        fontWeight: active ? 640 : 520,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={busyAction === 'wallet.fund_with_naira'}
            onClick={() => {
              const num = Number(nairaAmount);
              onDispatchAction({
                name: 'wallet.fund_with_naira',
                payload: {
                  destinationChain: nairaVault,
                  asset: nairaAsset,
                  amountCrypto: Number.isFinite(num) && num > 0 ? num : 2,
                },
              });
            }}
            style={{
              width: '100%',
              minHeight: 40,
              borderRadius: 999,
              border: 'none',
              background: 'var(--hig-tint)',
              color: 'var(--hig-tint-fg, #ffffff)',
              fontSize: 13,
              fontWeight: 620,
              cursor: busyAction === 'wallet.fund_with_naira' ? 'wait' : 'pointer',
            }}
          >
            {busyAction === 'wallet.fund_with_naira'
              ? 'Generating NUBAN Account…'
              : `Get ₦ Naira Bank Account for ${nairaAmount || '2'} ${nairaAsset}`}
          </button>
        </div>
      )}
    </div>
  );
}
