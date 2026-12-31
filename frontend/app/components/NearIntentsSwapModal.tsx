'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import AppleOptionPicker from './AppleOptionPicker';
import { CryptoAssetEmblem } from './CryptoAssetPickerSheet';
import {
  blockNonDecimalKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../lib/numericInput';
import { useStudioTheme } from '../providers';
import {
  buildNearIntentsBridgeProgressLine,
  executeNearIntentsFundingPlan,
  executePostBridgeSuiSend,
  executeSameChainStellarSdexSwap,
  executeStellarSdexXlmToUsdcSelfConvert,
  executeSuiDexSpotSwapOnDevice,
  fetchNearIntentsHistory,
  fetchNearIntentsStatus,
  fetchUnifiedSwapTokens,
  formatNearIntentsEtaLabel,
  pollNearIntentsSettlement,
  requestUnifiedSwapQuote,
  type NearIntentsHistoryItemClient,
  type NearIntentsQuoteClient,
  type NearIntentsStatusClient,
  type NearIntentsTokenClient,
  type UnifiedSwapQuoteClient,
} from '../lib/nearIntentsClient';
import type { DeviceStellarOwner } from '../lib/stellarZkClient';

export interface SwapVaultBalanceHint {
  chain: string;
  symbol: string;
  balanceNum: number;
  formattedBalance: string;
}

export interface NearIntentsSwapModalProps {
  open: boolean;
  passkeyPublicKey?: string | null;
  passkeyAddress?: string | null;
  stellarDeviceOwner?: DeviceStellarOwner | null;
  vaultBalances?: SwapVaultBalanceHint[];
  isMobile?: boolean;
  onBack?: () => void;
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
  { label: 'USDC (Sui) → XLM', originSymbol: 'USDC', originChain: 'sui', destSymbol: 'XLM', destChain: 'stellar', defaultAmount: '5' },
  { label: 'XLM → SUI', originSymbol: 'XLM', originChain: 'stellar', destSymbol: 'SUI', destChain: 'sui', defaultAmount: '50' },
  { label: 'DEEP → XLM', originSymbol: 'DEEP', originChain: 'sui', destSymbol: 'XLM', destChain: 'stellar', defaultAmount: '25' },
  { label: 'XLM → DEEP', originSymbol: 'XLM', originChain: 'stellar', destSymbol: 'DEEP', destChain: 'sui', defaultAmount: '30' },
  { label: 'SUI → USDC', originSymbol: 'SUI', originChain: 'sui', destSymbol: 'USDC', destChain: 'sui', defaultAmount: '5' },
  { label: 'USDC (Base) → SUI', originSymbol: 'USDC', originChain: 'base', destSymbol: 'SUI', destChain: 'sui', defaultAmount: '10' },
];

export default function NearIntentsSwapModal({
  open,
  passkeyPublicKey = null,
  passkeyAddress = null,
  stellarDeviceOwner = null,
  vaultBalances = [],
  isMobile = false,
  onBack,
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

  const [dryQuote, setDryQuote] = useState<UnifiedSwapQuoteClient | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [liveUnifiedSwap, setLiveUnifiedSwap] = useState<UnifiedSwapQuoteClient | null>(null);
  const [liveSwap, setLiveSwap] = useState<NearIntentsQuoteClient | null>(null);
  const [execBusy, setExecBusy] = useState(false);
  const [execStage, setExecStage] = useState<string | null>(null);
  const [execError, setExecError] = useState<string | null>(null);
  const [originTxUrl, setOriginTxUrl] = useState<string | null>(null);
  const [postTxUrl, setPostTxUrl] = useState<string | null>(null);
  const [sameChainDoneText, setSameChainDoneText] = useState<string | null>(null);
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
    void fetchUnifiedSwapTokens()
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
  const originVaultBalance = useMemo(() => {
    if (!originToken || vaultBalances.length === 0) return null;
    const ch = originToken.blockchain.toLowerCase();
    const sym = originToken.symbol.toUpperCase();
    return (
      vaultBalances.find(
        (b) => b.chain.toLowerCase() === ch && b.symbol.toUpperCase() === sym
      ) || null
    );
  }, [originToken, vaultBalances]);

  const originNeedsExternalRefund = Boolean(
    originToken && originToken.blockchain !== 'sui' && originToken.blockchain !== 'stellar'
  );
  const destNeedsExternalRecipient = Boolean(
    destToken &&
      destToken.blockchain !== 'sui' &&
      destToken.blockchain !== 'stellar'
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
      void requestUnifiedSwapQuote({
        originAsset: originAssetId,
        originChain: originToken?.blockchain,
        destinationAsset: destAssetId,
        destinationChain: destToken?.blockchain,
        amount: num,
        slippageBps,
        dry: true,
        ...(recipientInput.trim() ? { recipient: recipientInput.trim() } : {}),
        ...(refundInput.trim() ? { refundTo: refundInput.trim() } : {}),
        stellarOwnerAddress: stellarDeviceOwner?.ownerAddress || null,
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

  const cardBg = 'var(--hig-surface)';
  const cardBorder = 'var(--hig-separator)';
  const subtleBg = 'var(--hig-fill-secondary)';
  const rowBg = 'var(--hig-surface-secondary)';
  const rowBorder = 'var(--hig-separator)';
  const textPrimary = 'var(--hig-label)';
  const textSecondary = 'var(--hig-label-secondary)';
  const inputBg = 'var(--hig-surface-secondary)';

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
    setSameChainDoneText(null);
    setPostTxUrl(null);
    setExecStage('Locking optimal route…');
    try {
      const unified = await requestUnifiedSwapQuote({
        originAsset: originAssetId,
        originChain: originToken?.blockchain,
        destinationAsset: destAssetId,
        destinationChain: destToken?.blockchain,
        amount: num,
        slippageBps,
        dry: false,
        ...(recipientInput.trim() ? { recipient: recipientInput.trim() } : {}),
        ...(refundInput.trim() ? { refundTo: refundInput.trim() } : {}),
        stellarOwnerAddress: stellarDeviceOwner?.ownerAddress || null,
      });
      setLiveUnifiedSwap(unified);

      // Mode 1A: Same-chain Sui -> Sui (Sui DEX ONLY — zero NEAR Intents!)
      if (unified.routeKind === 'same_chain_sui_dex' && unified.suiDexPlan) {
        setExecStage(`Swapping ${unified.amountInFormatted} ${unified.originSymbol} → ${unified.destinationSymbol} on Sui DEX (0 Gas)…`);
        const suiRes = await executeSuiDexSpotSwapOnDevice({
          fromAsset: unified.suiDexPlan.fromAsset,
          toAsset: unified.suiDexPlan.toAsset,
          amount: unified.suiDexPlan.amount,
          slippageBps: unified.suiDexPlan.slippageBps,
          passkeyAddress,
          onStage: (s) => setExecStage(s),
        });
        if (suiRes.suiscanUrl) setOriginTxUrl(suiRes.suiscanUrl);
        setSameChainDoneText(
          `Swapped ${unified.amountInFormatted} ${unified.originSymbol} → ~${unified.amountOutFormatted} ${unified.destinationSymbol} via ${suiRes.executedProtocol} (0 Gas)`
        );
        onSwapSettled?.();
        setExecStage(null);
        return;
      }

      // Mode 1B: Same-chain Stellar XLM <-> USDC (Stellar SDEX ONLY — zero NEAR Intents!)
      if (unified.routeKind === 'same_chain_stellar_sdex' && unified.stellarSdexPlan) {
        if (!stellarDeviceOwner) {
          throw new Error('Your device Stellar signing key is required. Open Settings -> Stellar once.');
        }
        const sdexRes = await executeSameChainStellarSdexSwap({
          deviceOwner: stellarDeviceOwner,
          fromSymbol: unified.stellarSdexPlan.fromSymbol,
          toSymbol: unified.stellarSdexPlan.toSymbol,
          amountUi: unified.stellarSdexPlan.amountUi,
          slippageBps: unified.stellarSdexPlan.slippageBps,
          network: 'mainnet',
          onStage: (s) => setExecStage(s),
        });
        if (sdexRes.explorerUrl) setOriginTxUrl(sdexRes.explorerUrl);
        setSameChainDoneText(
          `Swapped ${unified.amountInFormatted} ${unified.originSymbol} → ~${sdexRes.estimatedOut || unified.amountOutFormatted} ${unified.destinationSymbol} on Stellar SDEX (0 Gas)`
        );
        onSwapSettled?.();
        setExecStage(null);
        return;
      }

      // Mode 2 & 3: Direct NEAR Intents OR Auto-Composed (Origin DEX -> NEAR Intents -> Destination DEX)
      const liveQuote = unified.nearIntentsQuote;
      if (!liveQuote) {
        throw new Error('Could not build cross-chain quote.');
      }
      setLiveSwap(liveQuote);

      if (unified.preBridgeSuiSwap) {
        setExecStage(
          `Step 1: Swapping ${unified.preBridgeSuiSwap.fromAmountUi} ${unified.preBridgeSuiSwap.fromSymbol} → ${unified.preBridgeSuiSwap.toBridgeSymbol} on Sui DEX (0 Gas)…`
        );
        const preRes = await executeSuiDexSpotSwapOnDevice({
          fromAsset: unified.preBridgeSuiSwap.fromAsset,
          toAsset: unified.preBridgeSuiSwap.toBridgeCoinType,
          amount: unified.preBridgeSuiSwap.fromAmountUi,
          slippageBps: Math.max(slippageBps, 120),
          passkeyAddress,
          onStage: (s) => setExecStage(s),
        });
        if (preRes.suiscanUrl) setOriginTxUrl(preRes.suiscanUrl);
        setExecStage('Confirming Sui DEX settlement before cross-chain leg…');
        await new Promise((r) => setTimeout(r, 2_500));
      }

      if (liveQuote.fundingPlan) {
        let execRes = await executeNearIntentsFundingPlan({
          fundingPlan: liveQuote.fundingPlan,
          passkeyPublicKey,
          passkeyAddress,
          forcePasskey: Boolean(recipientInput.trim() && !recipientInput.trim().startsWith('@')),
          stellarDeviceOwner,
          onStage: (s) => setExecStage(s),
        });
        if (execRes.requiresPasskeyApproval) {
          execRes = await executeNearIntentsFundingPlan({
            fundingPlan: liveQuote.fundingPlan,
            passkeyPublicKey,
            passkeyAddress,
            forcePasskey: true,
            stellarDeviceOwner,
            onStage: (s) => setExecStage(s),
          });
        }
        if (execRes.originExplorerUrl) setOriginTxUrl(execRes.originExplorerUrl);
        if (execRes.swapStatus) setLiveStatus(execRes.swapStatus);

        // If composed post-bridge DEX leg is attached, poll settlement & complete destination conversion automatically!
        if (
          !execRes.awaitingExternalDeposit &&
          liveQuote.depositAddress &&
          (unified.postBridgeSuiSend || unified.postBridgeStellarSdexConvert)
        ) {
          const baseStage = `Bridging via NEAR Intents`;
          setExecStage(
            buildNearIntentsBridgeProgressLine({
              baseLabel: baseStage,
              status: execRes.swapStatus || null,
              elapsedSec: 0,
              originChain: liveQuote.originToken.blockchain,
              destinationChain: liveQuote.destinationToken.blockchain,
              timeEstimateSec: liveQuote.timeEstimateSec,
            })
          );
          const st = await pollNearIntentsSettlement({
            depositAddress: liveQuote.depositAddress,
            depositMemo: liveQuote.depositMemo,
            initialStatus: execRes.swapStatus || null,
            maxWaitMs: 600_000,
            onStatus: (nextSt) => {
              setLiveStatus(nextSt);
            },
            onTick: (elapsedSec, nextSt) => {
              if (nextSt?.isTerminal) return;
              setExecStage(
                buildNearIntentsBridgeProgressLine({
                  baseLabel: baseStage,
                  status: nextSt,
                  elapsedSec,
                  originChain: liveQuote.originToken.blockchain,
                  destinationChain: liveQuote.destinationToken.blockchain,
                  timeEstimateSec: liveQuote.timeEstimateSec,
                })
              );
            },
          });
          if (st?.isSuccess && unified.postBridgeSuiSend) {
            const postRes = await executePostBridgeSuiSend({
              postBridge: unified.postBridgeSuiSend,
              passkeyAddress,
              onStage: (s) => setExecStage(s),
            });
            if (postRes.transferExplorerUrl || postRes.swapExplorerUrl) {
              setPostTxUrl(postRes.transferExplorerUrl || postRes.swapExplorerUrl || null);
            }
            onSwapSettled?.();
          } else if (st?.isSuccess && unified.postBridgeStellarSdexConvert && stellarDeviceOwner) {
            const sdexRes = await executeStellarSdexXlmToUsdcSelfConvert({
              deviceOwner: stellarDeviceOwner,
              plan: unified.postBridgeStellarSdexConvert,
              network: 'mainnet',
              onStage: (s) => setExecStage(s),
            });
            if (sdexRes.explorerUrl) setPostTxUrl(sdexRes.explorerUrl);
            onSwapSettled?.();
          }
        }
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
          background: isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(0, 0, 0, 0.24)',
          backdropFilter: 'blur(16px) saturate(150%)',
          WebkitBackdropFilter: 'blur(16px) saturate(150%)',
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
          borderRadius: 'var(--hig-radius-xl, 24px)',
          background: cardBg,
          border: `1px solid ${cardBorder}`,
          boxShadow: 'var(--hig-shadow-sheet)',
          overflow: 'hidden',
          color: textPrimary,
          fontFamily: 'var(--iw-font-sans)',
          fontVariantNumeric: 'tabular-nums',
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                title="Back to Portfolio"
                aria-label="Back to Portfolio"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  border: 'none',
                  background: 'var(--hig-fill-secondary)',
                  color: textPrimary,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="19" y1="12" x2="5" y2="12" />
                  <polyline points="12 19 5 12 12 5" />
                </svg>
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 650, letterSpacing: '-0.02em' }}>
                Any-Asset Swap
              </div>
              <div style={{ fontSize: 12, color: textSecondary }}>
                Gas-Optimized DEX · NEAR Intents Cross-Chain Routing
              </div>
            </div>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <div style={{ display: 'inline-flex', padding: 3, borderRadius: 10, background: subtleBg }}>
              {(['swap', 'history'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  style={{
                    minHeight: 30,
                    padding: '0 11px',
                    borderRadius: 8,
                    border: 'none',
                    background: tab === t ? 'var(--hig-surface)' : 'transparent',
                    color: tab === t ? textPrimary : textSecondary,
                    boxShadow: tab === t ? 'var(--hig-shadow-sm)' : 'none',
                    fontSize: 12,
                    fontWeight: tab === t ? 620 : 520,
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
                width: 32,
                height: 32,
                borderRadius: '50%',
                border: 'none',
                background: 'var(--hig-fill-secondary)',
                color: textSecondary,
                cursor: 'pointer',
                fontSize: 18,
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
                      style={{ color: 'var(--hig-tint)', textDecoration: 'underline' }}
                    >
                      Track ↗
                    </a>
                  </div>
                </div>
              ))
            )
          ) : sameChainDoneText ? (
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
                <div style={{ fontSize: 13, fontWeight: 700, color: '#10b981' }}>✓ Swap Confirmed</div>
                <div style={{ fontSize: 12.5 }}>{sameChainDoneText}</div>
                {originTxUrl && (
                  <a href={originTxUrl} target="_blank" rel="noreferrer" style={{ fontSize: 11.5, color: 'var(--hig-tint)', textDecoration: 'underline' }}>
                    View Transaction ↗
                  </a>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSameChainDoneText(null);
                  setLiveUnifiedSwap(null);
                  setOriginTxUrl(null);
                  setExecError(null);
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
                New Swap
              </button>
            </div>
          ) : liveSwap ? (
            /* Live Cross-Chain Swap Settlement View */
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
                    {(liveUnifiedSwap?.amountInFormatted || liveSwap.amountInFormatted)}{' '}
                    {(liveUnifiedSwap?.originSymbol || liveSwap.originToken.symbol)} (
                    {labelForChain(liveUnifiedSwap?.originChain || liveSwap.originToken.blockchain)}) → ~
                    {(liveUnifiedSwap?.amountOutFormatted || liveSwap.amountOutFormatted)}{' '}
                    {(liveUnifiedSwap?.destinationSymbol || liveSwap.destinationToken.symbol)} (
                    {labelForChain(liveUnifiedSwap?.destinationChain || liveSwap.destinationToken.blockchain)})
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
                  {formatNearIntentsEtaLabel(
                    liveSwap.originToken.blockchain,
                    liveSwap.destinationToken.blockchain,
                    liveSwap.timeEstimateSec
                  )}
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
                  <a href={originTxUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--hig-tint)', textDecoration: 'underline' }}>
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
                {postTxUrl && (
                  <a
                    href={postTxUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#10b981', fontWeight: 650, textDecoration: 'underline' }}
                  >
                    Final DEX / Delivery Tx ↗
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
                  setLiveUnifiedSwap(null);
                  setLiveStatus(null);
                  setExecError(null);
                  setOriginTxUrl(null);
                  setPostTxUrl(null);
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11.5, color: textSecondary }}>
                  <span>
                    From
                    {originVaultBalance ? (
                      <>
                        {' · '}
                        <strong style={{ color: textPrimary, fontWeight: 600 }}>
                          {originVaultBalance.formattedBalance}
                        </strong>
                      </>
                    ) : null}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {originVaultBalance && originVaultBalance.balanceNum > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setAmount(
                            String(Number(originVaultBalance.balanceNum.toFixed(6)))
                          )
                        }
                        style={{
                          padding: '1.5px 7px',
                          borderRadius: 9999,
                          border: `1px solid ${rowBorder}`,
                          background: subtleBg,
                          color: textPrimary,
                          fontSize: 10.5,
                          fontWeight: 650,
                          cursor: 'pointer',
                        }}
                      >
                        Max
                      </button>
                    )}
                    <span>
                      {originToken?.blockchain === 'sui'
                        ? '0-Gas · Sui Vault'
                        : originToken?.blockchain === 'stellar'
                          ? '0-Gas · Stellar'
                          : 'External Deposit'}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <AppleOptionPicker
                    title="Swap From"
                    ariaLabel="Select origin token"
                    searchable
                    searchPlaceholder="Search token or chain (SUI, SOL, TON, Base…)"
                    value={originAssetId}
                    onChange={(val) => setOriginAssetId(val)}
                    disabled={loadingTokens}
                    style={{ flex: '1 1 175px', minWidth: 0 }}
                    options={sortedTokens.map((t) => ({
                      value: t.assetId,
                      label: `${t.symbol} · ${labelForChain(t.blockchain)}`,
                      subtitle: t.viaDexFallback ? `${labelForChain(t.blockchain)} · DEX` : labelForChain(t.blockchain),
                      icon: <CryptoAssetEmblem symbol={t.symbol} chain={t.blockchain} iconUrl={(t as { iconUrl?: string | null }).iconUrl} size={22} />,
                    }))}
                  />
                  <input
                    {...DECIMAL_AMOUNT_INPUT_PROPS}
                    value={amount}
                    onKeyDown={blockNonDecimalKeyDown}
                    onChange={(e) => setAmount(sanitizeDecimalAmountInput(e.target.value))}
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
                  <AppleOptionPicker
                    title="Swap To"
                    ariaLabel="Select destination token"
                    searchable
                    searchPlaceholder="Search token or chain (USDC, SUI, XLM, SOL…)"
                    value={destAssetId}
                    onChange={(val) => setDestAssetId(val)}
                    disabled={loadingTokens}
                    style={{ flex: '1 1 175px', minWidth: 0 }}
                    options={sortedTokens.map((t) => ({
                      value: t.assetId,
                      label: `${t.symbol} · ${labelForChain(t.blockchain)}`,
                      subtitle: t.viaDexFallback ? `${labelForChain(t.blockchain)} · DEX` : labelForChain(t.blockchain),
                      icon: <CryptoAssetEmblem symbol={t.symbol} chain={t.blockchain} iconUrl={(t as { iconUrl?: string | null }).iconUrl} size={22} />,
                    }))}
                  />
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
                          border: `1px solid ${slippageBps === bps ? 'var(--hig-tint-border)' : rowBorder}`,
                          background: slippageBps === bps ? 'var(--hig-tint-soft)' : 'transparent',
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>Route</span>
                      <strong style={{ color: textPrimary, textAlign: 'right' }}>
                        {dryQuote.routeKind === 'same_chain_sui_dex'
                          ? `Sui DEX (${dryQuote.suiDexPlan?.dexProtocol || 'Best Route'})`
                          : dryQuote.routeKind === 'same_chain_stellar_sdex'
                            ? 'Stellar SDEX (Same-Chain)'
                            : dryQuote.routeKind === 'composed_dex_near_intents'
                              ? dryQuote.routeSummary
                              : 'NEAR Intents 1Click (Direct)'}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Minimum Received</span>
                      <strong style={{ color: textPrimary }}>
                        {dryQuote.minAmountOutFormatted} {dryQuote.destinationSymbol}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Estimated Settlement</span>
                      <strong style={{ color: textPrimary }}>
                        {formatNearIntentsEtaLabel(
                          dryQuote.originChain,
                          dryQuote.destinationChain,
                          dryQuote.timeEstimateSec
                        )}{' '}
                        · 0 Gas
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
                  background: !dryQuote || execBusy ? 'var(--hig-fill-secondary)' : 'var(--hig-tint)',
                  color: !dryQuote || execBusy ? 'var(--hig-label-tertiary)' : 'var(--hig-tint-fg, #ffffff)',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: execBusy ? 'wait' : !dryQuote ? 'not-allowed' : 'pointer',
                }}
              >
                {execBusy
                  ? execStage || 'Executing Swap…'
                  : dryQuote?.routeKind === 'same_chain_sui_dex'
                    ? 'Swap on Sui DEX (0 Gas)'
                    : dryQuote?.routeKind === 'same_chain_stellar_sdex'
                      ? 'Swap on Stellar SDEX (0 Gas)'
                      : originToken?.blockchain === 'sui'
                        ? dryQuote?.routeKind === 'composed_dex_near_intents'
                          ? 'Execute Sui DEX + NEAR Intents Swap (0 Gas)'
                          : 'Execute Cross-Chain Swap (0 Gas)'
                        : originToken?.blockchain === 'stellar'
                          ? dryQuote?.routeKind === 'composed_dex_near_intents'
                            ? 'Execute Stellar + Sui DEX Swap (0 Gas)'
                            : 'Sign & Swap via Stellar (0 Gas)'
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
