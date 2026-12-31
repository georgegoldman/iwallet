'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  computeProgressivePlatformFee,
  formatFeeRatePct,
  type ProgressiveFeeSchedule,
} from '../lib/platformFeeMath';
import {
  downloadProfessionalReceipt,
  printProfessionalReceipt,
  type ProfessionalReceiptData,
} from '../lib/professionalReceipt';
import {
  getCrossChainDisplayLabel,
  getCrossChainRefundFormatHint,
  getCrossChainRefundPlaceholder,
  isValidCrossChainRefundAddress,
  readSavedCrossChainRefundAddress,
  saveCrossChainRefundAddress,
} from '../lib/crossChainRefund';
import IWalletLogo from './IWalletLogo';
import NairaOfframpCard, { type QuickVaultSendPayload } from './NairaOfframpCard';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';
import { TokenLogo } from './TokenLogo';

export type OnboardingStep = 'terms' | 'deposit';

interface LinqCashRateQuote {
  asset: 'sui' | 'stellar' | 'xlm';
  assetLabel?: string;
  ngnPerUsd: number;
  xlmUsdPrice?: number;
  rateNgnPerAsset?: number;
  rate?: number;
  minStableCoin?: number;
  maxStableCoin?: number;
  maxAssetAmount?: number | null;
  platformFeeSchedule?: ProgressiveFeeSchedule | null;
}

interface LinqCashOrderState {
  orderId: string;
  customerRef: string;
  asset: 'sui' | 'stellar' | 'xlm';
  amountStableCoin: number;
  amountNgn: number;
  fee?: number;
  feeNgn?: number;
  rate: number;
  platformFee?: {
    enabled: boolean;
    tierId: string;
    ratePct: number;
    rateBps: number;
    notionalUsd: number;
    feeAsset: number;
    feeUsd: number;
    feeNgn: number;
    baseRateNgn: number;
    customerRateNgn: number;
    appliedToRate: boolean;
    treasuryAddress: string | null;
  };
  bankName: string;
  accountNumber: string;
  accountName: string;
  expiresAt: string;
  status: string;
  completed?: boolean;
  terminal?: boolean;
  txHash?: string | null;
}

export interface OnboardingFlowModalProps {
  open: boolean;
  initialStep?: OnboardingStep;
  userEmail?: string | null;
  userDisplayName?: string | null;
  balanceLabel?: string;
  suiDepositAddress?: string | null;
  suiNetworkLabel?: string;
  stellarDepositAddress?: string | null;
  stellarOwnerAddress?: string | null;
  stellarNetworkLabel?: string;
  stellarComingSoon?: boolean;
  solanaDepositAddress?: string | null;
  solanaClusterLabel?: string;
  solanaComingSoon?: boolean;
  payHandle?: string | null;
  evmDepositAddress?: string | null;
  cardanoDepositAddress?: string | null;
  onOpenMultiChainBind?: () => void;
  onOpenSolanaBind?: () => void;
  onOpenCardanoBind?: () => void;
  onQuickVaultSend?: (payload: QuickVaultSendPayload) => void;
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

/**
 * Unified Apple HIG Onboarding & Receive Sheet:
 * - Step 1 (`terms`): Terms & Conditions acceptance + Market Updates opt-in
 * - Step 2 (`deposit`): Single unified Receive Sheet (`Pay Link` | `Crypto` | `Cash`)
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
  stellarOwnerAddress,
  stellarNetworkLabel = 'Stellar Mainnet',
  stellarComingSoon = false,
  solanaDepositAddress,
  solanaClusterLabel = 'Solana Mainnet',
  solanaComingSoon = false,
  payHandle,
  evmDepositAddress,
  cardanoDepositAddress,
  onOpenMultiChainBind,
  onOpenSolanaBind,
  onOpenCardanoBind,
  onQuickVaultSend,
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

  const [depositTab, setDepositTab] = useState<'pay_link' | 'crypto' | 'cash'>('pay_link');
  const [cashMode, setCashMode] = useState<'onramp' | 'offramp'>('onramp');
  const [depositChain, setDepositChain] = useState<'sui' | 'stellar' | 'other_chains'>('sui');
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedPayLink, setCopiedPayLink] = useState(false);
  const [cashWaitlistJoined, setCashWaitlistJoined] = useState(initialCashWaitlist);

  // Inbound Other Chains -> Sui or Stellar Vault via NEAR Intents 1Click (zero Connect Wallet!)
  const [niOriginKey, setNiOriginKey] = useState<string>('sol:SOL');
  const [niDestVault, setNiDestVault] = useState<'sui' | 'stellar'>('sui');
  const [niAmount, setNiAmount] = useState<string>('0.5');
  const [niRefundAddr, setNiRefundAddr] = useState<string>('');
  const [niBusy, setNiBusy] = useState<boolean>(false);
  const [niError, setNiError] = useState<string | null>(null);
  const [niDeposit, setNiDeposit] = useState<{
    depositAddress: string;
    depositMemo?: string | null;
    amountInFormatted: string;
    originSymbol: string;
    originChain: string;
    amountOutFormatted: string;
    destSymbol: string;
    destChain: string;
    deadline?: string | null;
  } | null>(null);

  // Live ₦ Naira Bank Deposit (Linq B2B + One-Time NIN KYC) state
  const [cashAsset, setCashAsset] = useState<'sui' | 'stellar' | 'xlm'>('sui');
  const [cashAmount, setCashAmount] = useState<string>('10');
  const [cashCustomStellarAddr, setCashCustomStellarAddr] = useState<string>('');
  const [cashConfigured, setCashConfigured] = useState<boolean | null>(null);
  const [cashCustomerVerified, setCashCustomerVerified] = useState<boolean>(false);
  const [cashNeedsKyc, setCashNeedsKyc] = useState<boolean>(false);
  const [cashRateQuote, setCashRateQuote] = useState<LinqCashRateQuote | null>(null);
  const [cashLoadingMeta, setCashLoadingMeta] = useState<boolean>(false);
  const [cashFirstName, setCashFirstName] = useState<string>('');
  const [cashLastName, setCashLastName] = useState<string>('');
  const [cashEmail, setCashEmail] = useState<string>(userEmail || '');
  const [cashPhone, setCashPhone] = useState<string>('');
  const [cashNin, setCashNin] = useState<string>('');
  const [cashBusy, setCashBusy] = useState<boolean>(false);
  const [cashError, setCashError] = useState<string | null>(null);
  const [cashOrder, setCashOrder] = useState<LinqCashOrderState | null>(null);
  const [cashCheckingStatus, setCashCheckingStatus] = useState<boolean>(false);
  const [cashCopiedKey, setCashCopiedKey] = useState<string | null>(null);
  const [cashNowMs, setCashNowMs] = useState<number>(() => Date.now());
  const [cashOrdersHistory, setCashOrdersHistory] = useState<LinqCashOrderState[]>([]);
  const [showCashHistory, setShowCashHistory] = useState<boolean>(false);

  const cleanPayHandle = String(payHandle || '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
  const publicPayPath = cleanPayHandle ? `/pay/@${cleanPayHandle}` : null;
  const publicPayFullUrl =
    publicPayPath && typeof window !== 'undefined'
      ? `${window.location.origin}${publicPayPath}`
      : publicPayPath
        ? `https://iwallet.finance${publicPayPath}`
        : '';

  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setDepositTab(publicPayPath ? 'pay_link' : 'crypto');
    setDepositChain('sui');
    setCopiedAddr(false);
    setCopiedPayLink(false);
    setCashError(null);
    setCashOrder(null);
    const parts = String(userDisplayName || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length > 0 && !cashFirstName) setCashFirstName(parts[0]!);
    if (parts.length > 1 && !cashLastName) setCashLastName(parts.slice(1).join(' '));
    if (userEmail && !cashEmail) setCashEmail(userEmail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialStep, publicPayPath]);

  useEffect(() => {
    if (!open || step !== 'deposit' || depositTab !== 'cash') return;
    let cancelled = false;
    setCashLoadingMeta(true);
    setCashError(null);
    const baseUrl = getBackendBaseUrl();
    Promise.all([
      backendFetch(`${baseUrl}/api/naira/customer/status`, { cache: 'no-store' })
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
      backendFetch(`${baseUrl}/api/naira/rate?asset=${encodeURIComponent(cashAsset)}`, {
        cache: 'no-store',
      })
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
      backendFetch(`${baseUrl}/api/naira/orders`, { cache: 'no-store' })
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
    ])
      .then(([statusJson, rateJson, ordersJson]) => {
        if (cancelled) return;
        const isConfigured =
          statusJson?.configured === true || rateJson?.configured === true || Boolean(rateJson?.quote);
        setCashConfigured(isConfigured);
        const verified = Boolean(statusJson?.verified);
        setCashCustomerVerified(verified);
        if (isConfigured && !verified) {
          setCashNeedsKyc(true);
        } else if (verified) {
          setCashNeedsKyc(false);
        }
        if (rateJson?.quote) {
          setCashRateQuote(rateJson.quote as LinqCashRateQuote);
        }
        if (Array.isArray(ordersJson?.orders)) {
          setCashOrdersHistory(ordersJson.orders as LinqCashOrderState[]);
        }
      })
      .finally(() => {
        if (!cancelled) setCashLoadingMeta(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, depositTab, cashAsset]);

  useEffect(() => {
    if (!open || depositTab !== 'cash' || !cashOrder?.orderId || cashOrder.terminal) return;
    setCashNowMs(Date.now());
    const tick = window.setInterval(() => setCashNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [open, depositTab, cashOrder?.orderId, cashOrder?.terminal]);

  useEffect(() => {
    if (!open || depositTab !== 'cash' || !cashOrder?.orderId || cashOrder.terminal) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await backendFetch(
          `${getBackendBaseUrl()}/api/naira/onramp/status?orderId=${encodeURIComponent(cashOrder.orderId)}`,
          { cache: 'no-store' }
        );
        const json = await res.json().catch(() => null);
        if (cancelled || !res.ok || !json?.ok) return;
        setCashOrder((prev) =>
          prev
            ? {
                ...prev,
                status: String(json.status || prev.status),
                completed: Boolean(json.completed),
                terminal: Boolean(json.terminal),
                txHash: json.txHash || prev.txHash || null,
              }
            : prev
        );
      } catch {
        // non-fatal background poll
      }
    };
    const timer = window.setInterval(() => void poll(), 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, depositTab, cashOrder?.orderId, cashOrder?.terminal]);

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

  const OTHER_CHAIN_ORIGINS = [
    { key: 'sol:SOL', asset: 'SOL', chain: 'sol', label: 'SOL · Solana', defaultAmt: '0.5' },
    { key: 'bsc:BNB', asset: 'BNB', chain: 'bsc', label: 'BNB · BNB Chain', defaultAmt: '0.1' },
    { key: 'base:USDC', asset: 'USDC', chain: 'base', label: 'USDC · Base', defaultAmt: '25' },
    { key: 'pol:USDC', asset: 'USDC', chain: 'pol', label: 'USDC · Polygon', defaultAmt: '25' },
    { key: 'arb:USDC', asset: 'USDC', chain: 'arb', label: 'USDC · Arbitrum', defaultAmt: '25' },
    { key: 'eth:ETH', asset: 'ETH', chain: 'eth', label: 'ETH · Ethereum', defaultAmt: '0.05' },
    { key: 'btc:BTC', asset: 'BTC', chain: 'btc', label: 'BTC · Bitcoin', defaultAmt: '0.001' },
    { key: 'cardano:ADA', asset: 'ADA', chain: 'cardano', label: 'ADA · Cardano', defaultAmt: '50' },
  ] as const;

  const activeNiOrigin =
    OTHER_CHAIN_ORIGINS.find((o) => o.key === niOriginKey) || OTHER_CHAIN_ORIGINS[0]!;

  useEffect(() => {
    if (!open) return;
    setNiRefundAddr((prev) => {
      if (prev.trim() && isValidCrossChainRefundAddress(activeNiOrigin.chain, prev)) {
        return prev;
      }
      const saved = readSavedCrossChainRefundAddress(activeNiOrigin.chain);
      if (saved) return saved;
      if (
        (activeNiOrigin.chain === 'bsc' ||
          activeNiOrigin.chain === 'base' ||
          activeNiOrigin.chain === 'pol' ||
          activeNiOrigin.chain === 'arb' ||
          activeNiOrigin.chain === 'eth') &&
        evmDepositAddress &&
        isValidCrossChainRefundAddress(activeNiOrigin.chain, evmDepositAddress)
      ) {
        return evmDepositAddress;
      }
      if (
        activeNiOrigin.chain === 'sol' &&
        solanaDepositAddress &&
        isValidCrossChainRefundAddress('sol', solanaDepositAddress)
      ) {
        return solanaDepositAddress;
      }
      if (
        activeNiOrigin.chain === 'cardano' &&
        cardanoDepositAddress &&
        isValidCrossChainRefundAddress('cardano', cardanoDepositAddress)
      ) {
        return cardanoDepositAddress;
      }
      return '';
    });
  }, [open, activeNiOrigin.chain, evmDepositAddress, solanaDepositAddress, cardanoDepositAddress]);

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

  const activeDepositComingSoon = depositChain === 'stellar' && stellarComingSoon;
  const activeDepositAddr =
    depositChain === 'sui'
      ? suiDepositAddress || ''
      : depositChain === 'stellar'
        ? stellarDepositAddress || stellarOwnerAddress || ''
        : '';
  const activeNetworkName =
    depositChain === 'sui'
      ? suiNetworkLabel
      : depositChain === 'stellar'
        ? stellarNetworkLabel
        : 'Other Chains (NEAR Intents)';

  const handleGenerateNearIntentsDeposit = async () => {
    if (niBusy) return;
    setNiError(null);
    const chosen = activeNiOrigin;
    const amt = Number(niAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setNiError(`Enter a valid ${chosen.asset} amount to receive.`);
      return;
    }
    const cleanRefund = niRefundAddr.trim();
    if (cleanRefund && !isValidCrossChainRefundAddress(chosen.chain, cleanRefund)) {
      setNiError(
        `Enter a valid ${getCrossChainRefundFormatHint(chosen.chain)} refund address, or leave it blank so NEAR Intents handles refunds automatically.`
      );
      return;
    }
    const targetAddr =
      niDestVault === 'stellar'
        ? (stellarOwnerAddress || '').trim()
        : (suiDepositAddress || '').trim();
    if (!targetAddr || (niDestVault === 'stellar' && !/^G[A-Z2-7]{55}$/.test(targetAddr))) {
      setNiError(
        niDestVault === 'stellar'
          ? 'NEAR Intents delivers Stellar deposits to a Classic G… address. Choose Sui Vault or activate your Stellar account first.'
          : 'Your Sui Vault is still activating.'
      );
      return;
    }
    if (cleanRefund) {
      saveCrossChainRefundAddress(chosen.chain, cleanRefund);
    }
    setNiBusy(true);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          originAsset: chosen.asset,
          originChain: chosen.chain,
          destinationAsset: 'USDC',
          destinationChain: niDestVault,
          amount: amt,
          swapType: 'EXACT_INPUT',
          slippageBps: 100,
          dry: false,
          recipient: targetAddr,
          ...(cleanRefund ? { refundTo: cleanRefund } : {}),
          ...(stellarOwnerAddress ? { stellarOwnerAddress } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      const q = json?.quote || json;
      if (!res.ok || !q?.depositAddress) {
        throw new Error(
          json?.error ||
            json?.message ||
            `Provide a valid ${chosen.chain.toUpperCase()} refund address (your sending wallet) so NEAR Intents can generate a deposit address.`
        );
      }
      setNiDeposit({
        depositAddress: String(q.depositAddress),
        depositMemo: q.depositMemo || null,
        amountInFormatted: String(q.amountInFormatted || amt),
        originSymbol: chosen.asset,
        originChain: chosen.chain.toUpperCase(),
        amountOutFormatted: String(q.amountOutFormatted || ''),
        destSymbol: 'USDC',
        destChain: niDestVault === 'stellar' ? 'Stellar Vault' : 'Sui Vault',
        deadline: q.deadline || null,
      });
    } catch (err) {
      setNiError(err instanceof Error ? err.message : 'Unable to generate cross-chain deposit address.');
    } finally {
      setNiBusy(false);
    }
  };

  const cashTargetWalletAddress =
    cashAsset === 'sui'
      ? (suiDepositAddress || '').trim()
      : (stellarOwnerAddress || cashCustomStellarAddr || '').trim();

  const cashAmountNum = Number(cashAmount);
  const cashEffectiveRate =
    cashRateQuote && Number.isFinite(Number(cashRateQuote.rateNgnPerAsset ?? cashRateQuote.rate ?? cashRateQuote.ngnPerUsd))
      ? Number(cashRateQuote.rateNgnPerAsset ?? cashRateQuote.rate ?? cashRateQuote.ngnPerUsd)
      : null;
  const cashNotionalUsd =
    Number.isFinite(cashAmountNum) && cashAmountNum > 0
      ? cashAsset === 'xlm'
        ? cashAmountNum *
          (cashRateQuote?.xlmUsdPrice ??
            (cashEffectiveRate && cashRateQuote?.ngnPerUsd
              ? cashEffectiveRate / cashRateQuote.ngnPerUsd
              : 0))
        : cashAmountNum
      : 0;
  const cashProgressiveFee =
    cashNotionalUsd > 0 && cashEffectiveRate !== null
      ? computeProgressivePlatformFee({
          notionalUsd: cashNotionalUsd,
          ngnPerUsd: cashRateQuote?.ngnPerUsd || cashEffectiveRate,
          schedule: cashRateQuote?.platformFeeSchedule,
        })
      : null;
  const cashEstimatedNgn =
    cashEffectiveRate !== null && Number.isFinite(cashAmountNum) && cashAmountNum > 0
      ? Math.round(cashAmountNum * cashEffectiveRate + (cashProgressiveFee?.feeNgn || 0))
      : null;

  const handleGenerateNairaAccount = async () => {
    if (cashBusy) return;
    setCashError(null);
    const amt = Number(cashAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setCashError('Enter a valid amount to deposit.');
      return;
    }
    if (!cashTargetWalletAddress) {
      setCashError(
        cashAsset === 'sui'
          ? 'Your Sui wallet address is still activating. Please wait a moment.'
          : 'Enter a classic Stellar G… address to receive your Naira deposit.'
      );
      return;
    }
    const needKycPayload = cashNeedsKyc || !cashCustomerVerified;
    const cleanNin = cashNin.replace(/\D/g, '');
    const cleanPhoneDigits = cashPhone.replace(/\D/g, '');
    if (needKycPayload) {
      if (!cashFirstName.trim() || !cashLastName.trim()) {
        setCashError('Enter your legal first name and last name for one-time NIN verification.');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cashEmail.trim())) {
        setCashError('Enter a real email address for Linq verification.');
        return;
      }
      if (cleanPhoneDigits.length < 10 || cleanPhoneDigits.length > 15) {
        setCashError('Enter your Nigerian phone number (e.g. 08012345678).');
        return;
      }
      if (!/^\d{11}$/.test(cleanNin)) {
        setCashError('Enter your 11-digit Nigerian NIN to unlock Naira virtual accounts.');
        return;
      }
    }

    setCashBusy(true);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/naira/onramp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: cashAsset,
          amountStableCoin: amt,
          walletAddress: cashTargetWalletAddress,
          ...(needKycPayload
            ? {
                firstName: cashFirstName.trim(),
                lastName: cashLastName.trim(),
                email: cashEmail.trim().toLowerCase(),
                phone: cashPhone.trim(),
                nin: cleanNin,
              }
            : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 428 || json?.code === 'kyc_required') {
        setCashCustomerVerified(false);
        setCashNeedsKyc(true);
        setCashError(
          String(
            json?.error ||
              'One-time Nigerian NIN verification is required by Linq before generating a Naira bank account.'
          )
        );
        return;
      }
      if (!res.ok || !json?.ok || !json?.order) {
        throw new Error(json?.error || json?.message || 'Unable to generate Naira bank account.');
      }
      setCashCustomerVerified(true);
      setCashNeedsKyc(false);
      setCashNin('');
      setCashOrder(json.order as LinqCashOrderState);
    } catch (err) {
      setCashError(err instanceof Error ? err.message : 'Unable to generate Naira bank account.');
    } finally {
      setCashBusy(false);
    }
  };

  const handleCheckNairaOrderStatus = async () => {
    if (!cashOrder?.orderId || cashCheckingStatus) return;
    setCashCheckingStatus(true);
    setCashError(null);
    try {
      const res = await backendFetch(
        `${getBackendBaseUrl()}/api/naira/onramp/status?orderId=${encodeURIComponent(cashOrder.orderId)}`,
        { cache: 'no-store' }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not refresh payment status.');
      }
      setCashOrder((prev) =>
        prev
          ? {
              ...prev,
              status: String(json.status || prev.status),
              completed: Boolean(json.completed),
              terminal: Boolean(json.terminal),
              txHash: json.txHash || prev.txHash || null,
            }
          : prev
      );
    } catch (err) {
      setCashError(err instanceof Error ? err.message : 'Could not refresh payment status.');
    } finally {
      setCashCheckingStatus(false);
    }
  };

  const buildCashOrderReceipt = (ord: LinqCashOrderState): ProfessionalReceiptData => {
    const symbol = ord.asset === 'xlm' ? 'XLM' : 'USDC';
    const chain = ord.asset === 'sui' ? 'sui' : 'stellar';
    const baseRate = ord.platformFee?.baseRateNgn ?? ord.rate;
    const iwalletFeeNgn = ord.platformFee?.feeNgn ?? 0;
    const bankRailFeeNgn =
      baseRate > 0
        ? Math.max(
            0,
            Number(
              (
                ord.amountNgn -
                ord.amountStableCoin * baseRate -
                (ord.platformFee?.appliedToRate ? iwalletFeeNgn : 0)
              ).toFixed(2)
            )
          )
        : 0;
    return {
      receiptNumber: `LQ-${ord.orderId.slice(0, 8).toUpperCase()}`,
      invoiceCode: ord.orderId,
      status: ord.completed ? 'PAID' : String(ord.status || 'AWAITING PAYMENT').toUpperCase(),
      title: `₦ Naira Bank Deposit (${symbol})`,
      settledAtIso: new Date().toISOString(),
      recipientHandle: cleanPayHandle ? `@${cleanPayHandle}` : null,
      recipientDomain: cleanPayHandle ? `${cleanPayHandle}.iwallet.sui` : null,
      recipientAddress:
        ord.asset === 'sui' ? suiDepositAddress || null : stellarOwnerAddress || null,
      payerName: ord.bankName || 'Nigerian Bank Transfer',
      payerBankName: ord.bankName || null,
      virtualAccountNumber: ord.accountNumber || null,
      virtualAccountName: ord.accountName || null,
      settledAmount: ord.amountStableCoin,
      settledAsset: symbol,
      settlementChain: chain,
      settlementNetwork: 'mainnet',
      paymentRailLabel: '₦ Naira Bank Transfer (Linq)',
      fiatCurrency: 'NGN',
      fiatTotalPaid: ord.amountNgn,
      fxRateNgn: baseRate,
      bankRailFeeNgn,
      iwalletFeeNgn,
      iwalletFeeRatePct: ord.platformFee?.ratePct ?? null,
      iwalletFeeTier: ord.platformFee?.tierId ?? null,
      txHash: ord.txHash || null,
      explorerUrl: ord.txHash
        ? chain === 'sui'
          ? `https://suiscan.xyz/mainnet/tx/${ord.txHash}`
          : `https://stellar.expert/explorer/public/tx/${ord.txHash}`
        : null,
    };
  };

  const handleCopyCashValue = (key: string, value: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value).catch(() => {});
    setCashCopiedKey(key);
    window.setTimeout(() => setCashCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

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
      aria-label={step === 'terms' ? 'Welcome to iWallet onboarding' : 'Receive funds'}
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
        fontFamily: 'var(--iw-font-sans)',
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
          background: isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(0, 0, 0, 0.24)',
          backdropFilter: 'blur(16px) saturate(150%)',
          WebkitBackdropFilter: 'blur(16px) saturate(150%)',
        }}
      />
      <div
        className="iw-onb-sheet"
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: step === 'deposit' && depositTab === 'cash' && !isMobile ? 540 : 448,
          maxHeight: '92dvh',
          overflowY: 'auto',
          overflowX: 'hidden',
          borderRadius: 'var(--hig-radius-xl, 24px)',
          background: 'var(--hig-surface)',
          backdropFilter: 'blur(34px) saturate(190%)',
          WebkitBackdropFilter: 'blur(34px) saturate(190%)',
          border: `1px solid ${cardBorder}`,
          boxShadow: isDark
            ? '0 28px 80px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
            : '0 28px 80px rgba(15, 23, 42, 0.16), 0 4px 16px rgba(15, 23, 42, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.75)',
          padding: isMobile
            ? '18px 16px calc(16px + env(safe-area-inset-bottom, 0px))'
            : step === 'deposit' && depositTab === 'cash'
              ? '20px 24px 16px'
              : '24px 24px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: step === 'deposit' && depositTab === 'cash' ? 12 : 16,
          color: textPrimary,
        }}
      >
        <style>{`
          .iw-onb-sheet,
          .iw-onb-sheet *,
          .iw-onb-sheet *::before,
          .iw-onb-sheet *::after {
            box-sizing: border-box;
          }
          .iw-onb-kyc-group {
            border-radius: 12px;
            background: var(--hig-surface);
            border: 1px solid var(--hig-separator);
            overflow: hidden;
          }
          .iw-onb-kyc-row-2 {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            border-bottom: 1px solid var(--hig-separator);
          }
          .iw-onb-kyc-cell {
            display: flex;
            flex-direction: column;
            justify-content: center;
            min-width: 0;
            min-height: clamp(44px, 5.6dvh, 48px);
            padding: clamp(4px, 0.75dvh, 7px) 12px;
            background: transparent;
            transition: background 0.14s ease, box-shadow 0.14s ease;
          }
          @media (min-width: 561px) and (max-height: 780px) {
            .iw-onb-sheet {
              padding: 14px 20px 10px !important;
              gap: 9px !important;
            }
            .iw-onb-kyc-cell {
              min-height: 42px;
              padding: 4px 11px;
            }
          }
          .iw-onb-kyc-row-2 .iw-onb-kyc-cell + .iw-onb-kyc-cell {
            border-left: 1px solid var(--hig-separator);
          }
          .iw-onb-kyc-cell:focus-within {
            background: var(--hig-surface-secondary);
            box-shadow: inset 0 0 0 1.5px var(--hig-tint);
          }
          .iw-onb-kyc-label {
            font-size: 12px;
            font-weight: 560;
            color: var(--hig-label-secondary);
            line-height: 1.2;
            cursor: text;
          }
          .iw-onb-kyc-input {
            width: 100%;
            min-width: 0;
            border: none;
            outline: none;
            background: transparent;
            color: var(--hig-label);
            font-family: inherit;
            font-size: 13.5px;
            font-weight: 520;
            line-height: 1.3;
            padding: 2px 0 0;
          }
          .iw-onb-kyc-input::placeholder {
            color: var(--hig-label-tertiary);
            font-weight: 420;
          }
          .iw-onb-kyc-input:focus-visible {
            box-shadow: none;
          }
          @media (max-width: 560px) {
            .iw-onb-kyc-row-2 {
              grid-template-columns: 1fr;
            }
            .iw-onb-kyc-row-2 .iw-onb-kyc-cell + .iw-onb-kyc-cell {
              border-left: none;
              border-top: 1px solid var(--hig-separator);
            }
            .iw-onb-kyc-cell {
              min-height: 54px;
            }
            .iw-onb-kyc-input {
              font-size: 16px;
            }
          }
          .iw-onb-seg {
            position: relative;
            display: grid;
            grid-template-columns: repeat(var(--seg-count, 3), minmax(0, 1fr));
            gap: 0;
            padding: 3px;
            border-radius: 9999px;
            background: var(--hig-fill-secondary);
            user-select: none;
            -webkit-tap-highlight-color: transparent;
          }
          .iw-onb-seg-thumb {
            position: absolute;
            top: 3px;
            bottom: 3px;
            left: 3px;
            width: calc((100% - 6px) / var(--seg-count, 3));
            border-radius: 9999px;
            background: var(--hig-surface);
            box-shadow: 0 1px 4px rgba(0, 0, 0, 0.14), 0 0.5px 1px rgba(0, 0, 0, 0.08);
            transform: translateX(calc(var(--seg-index, 0) * 100%));
            transition: transform 260ms cubic-bezier(0.32, 0.72, 0, 1);
            pointer-events: none;
            z-index: 0;
          }
          .iw-onb-seg-btn {
            position: relative;
            z-index: 1;
            min-height: 38px;
            padding: 0 8px;
            border-radius: 9999px;
            border: none;
            background: transparent;
            cursor: pointer;
            font-size: 13px;
            letter-spacing: -0.01em;
            white-space: nowrap;
            transition: color 180ms ease;
          }
          @media (prefers-reduced-motion: reduce) {
            .iw-onb-sheet button,
            .iw-onb-kyc-cell,
            .iw-onb-seg-thumb {
              transition: none !important;
            }
          }
        `}</style>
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
                    <div>• <strong>Transparent Service Fee:</strong> Up to <strong>0.10%</strong> (automatically reduced on larger volumes, down to 0.01%) on executed transactions across supported chains.</div>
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
           * STEP 2: Unified Apple HIG Receive Sheet (Pay Link | Crypto | Cash)
           * ============================================================= */
          <>
            {/* Centered Header + Subtle Circular Dismiss */}
            <div style={{ position: 'relative', textAlign: 'center', paddingTop: 2 }}>
              <h2
                style={{
                  margin: 0,
                  fontSize: 19,
                  fontWeight: 650,
                  letterSpacing: '-0.022em',
                  color: 'var(--hig-label)',
                }}
              >
                Receive
              </h2>
              <div
                style={{
                  fontSize: 13,
                  color: 'var(--hig-label-secondary)',
                  marginTop: 3,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                Balance · {balanceLabel}
              </div>

              <button
                type="button"
                onClick={() => void handleFinishDeposit()}
                aria-label="Close receive sheet"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 0,
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  border: 'none',
                  background: 'var(--hig-fill-secondary)',
                  color: 'var(--hig-label-secondary)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            {/* Native Apple HIG Sliding Pill Switch: Pay Link | Crypto | Cash */}
            {(() => {
              const segItems = [
                ...(publicPayPath ? [{ id: 'pay_link' as const, label: 'Pay Link' }] : []),
                { id: 'crypto' as const, label: 'Crypto' },
                { id: 'cash' as const, label: 'Cash' },
              ] as const;
              const segIdx = Math.max(
                0,
                segItems.findIndex((s) => s.id === depositTab)
              );
              return (
                <div
                  className="iw-onb-seg"
                  role="tablist"
                  aria-label="Receive method"
                  style={
                    {
                      '--seg-count': segItems.length,
                      '--seg-index': segIdx,
                    } as React.CSSProperties
                  }
                >
                  <span className="iw-onb-seg-thumb" aria-hidden="true" />
                  {segItems.map((seg) => {
                    const active = depositTab === seg.id;
                    return (
                      <button
                        key={seg.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className="iw-onb-seg-btn"
                        onClick={() => setDepositTab(seg.id)}
                        style={{
                          color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                          fontWeight: active ? 620 : 520,
                        }}
                      >
                        {seg.label}
                      </button>
                    );
                  })}
                </div>
              );
            })()}

            {depositTab === 'pay_link' && publicPayPath ? (
              /* PAY LINK — One Universal Shareable Invoice & Payment Page */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div
                  style={{
                    borderRadius: 'var(--hig-radius-md, 14px)',
                    background: 'var(--hig-surface-secondary)',
                    border: '1px solid var(--hig-separator)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 10,
                      padding: '18px 16px 14px',
                      borderBottom: '1px solid var(--hig-separator)',
                    }}
                  >
                    <div
                      style={{
                        padding: 10,
                        borderRadius: 14,
                        background: '#ffffff',
                        boxShadow: 'var(--hig-shadow-sm)',
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`https://api.qrserver.com/v1/create-qr-code/?size=156x156&margin=6&data=${encodeURIComponent(
                          publicPayFullUrl
                        )}`}
                        alt={`QR code for ${publicPayPath}`}
                        width={156}
                        height={156}
                        style={{ display: 'block', borderRadius: 6 }}
                      />
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--iw-font-mono)',
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--hig-label)',
                      }}
                    >
                      iwallet.finance{publicPayPath}
                    </div>
                  </div>

                  <div
                    style={{
                      padding: '11px 14px',
                      fontSize: 12,
                      color: 'var(--hig-label-secondary)',
                      textAlign: 'center',
                      lineHeight: 1.45,
                    }}
                  >
                    Share one link to accept auto-closing invoices across ₦ Naira, Sui, Stellar, Solana, Cardano, BNB, Base, Polygon, Arbitrum, or any crypto.
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(publicPayFullUrl).catch(() => {});
                      setCopiedPayLink(true);
                      window.setTimeout(() => setCopiedPayLink(false), 1800);
                    }}
                    style={{
                      width: '100%',
                      minHeight: 46,
                      borderRadius: 'var(--hig-radius-pill, 9999px)',
                      border: 'none',
                      background: 'var(--hig-tint)',
                      color: '#ffffff',
                      fontSize: 15,
                      fontWeight: 600,
                      letterSpacing: '-0.01em',
                      cursor: 'pointer',
                    }}
                  >
                    {copiedPayLink ? 'Copied Pay Link' : 'Copy Pay Link'}
                  </button>

                  <a
                    href={publicPayPath}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      width: '100%',
                      minHeight: 44,
                      borderRadius: 'var(--hig-radius-pill, 9999px)',
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-fill-tertiary)',
                      color: 'var(--hig-label)',
                      fontSize: 14,
                      fontWeight: 560,
                      textDecoration: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                    }}
                  >
                    <span>Open Invoice Page</span>
                    <span aria-hidden="true">↗</span>
                  </a>
                </div>
              </div>
            ) : depositTab === 'cash' ? (
              /* CASH — Deposit ₦ (Linq Onramp) | Cash Out ₦ (Linq Offramp) */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  className="iw-onb-seg"
                  role="tablist"
                  aria-label="Naira cash direction"
                  style={
                    {
                      '--seg-count': 2,
                      '--seg-index': cashMode === 'offramp' ? 1 : 0,
                    } as React.CSSProperties
                  }
                >
                  <span className="iw-onb-seg-thumb" aria-hidden="true" />
                  {(
                    [
                      { id: 'onramp' as const, label: 'Deposit ₦' },
                      { id: 'offramp' as const, label: 'Cash Out ₦' },
                    ] as const
                  ).map((mode) => {
                    const active = cashMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className="iw-onb-seg-btn"
                        onClick={() => setCashMode(mode.id)}
                        style={{
                          color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                          fontWeight: active ? 620 : 520,
                        }}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>

                {cashMode === 'offramp' ? (
                  <NairaOfframpCard
                    compact
                    defaultChain="sui"
                    suiRefundAddress={suiDepositAddress}
                    stellarRefundAddress={stellarOwnerAddress}
                    userHandle={payHandle}
                    userEmail={userEmail}
                    userDisplayName={userDisplayName}
                    isMobile={isMobile}
                    onQuickVaultSend={onQuickVaultSend}
                  />
                ) : cashConfigured === false ? (
                  <div
                    style={{
                      padding: '22px 18px',
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      textAlign: 'center',
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: 16, fontWeight: 650, color: 'var(--hig-label)' }}>
                      Direct Bank Deposits
                    </div>
                    <p
                      style={{
                        margin: 0,
                        fontSize: 13,
                        color: 'var(--hig-label-secondary)',
                        lineHeight: 1.5,
                        maxWidth: 340,
                      }}
                    >
                      Direct ₦ Naira bank transfers will appear here as soon as Linq is enabled on this server.
                    </p>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
                      <button
                        type="button"
                        disabled={cashWaitlistJoined}
                        onClick={() => void handleJoinCashWaitlist()}
                        style={{
                          minHeight: 40,
                          padding: '0 16px',
                          borderRadius: 'var(--hig-radius-pill, 9999px)',
                          border: '1px solid var(--hig-separator)',
                          background: 'var(--hig-surface)',
                          color: cashWaitlistJoined ? 'var(--hig-green)' : 'var(--hig-label)',
                          fontSize: 13,
                          fontWeight: 560,
                          cursor: cashWaitlistJoined ? 'default' : 'pointer',
                        }}
                      >
                        {cashWaitlistJoined ? 'On the waitlist' : 'Notify me'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDepositTab('crypto')}
                        style={{
                          minHeight: 40,
                          padding: '0 16px',
                          borderRadius: 'var(--hig-radius-pill, 9999px)',
                          border: 'none',
                          background: 'var(--hig-tint)',
                          color: '#ffffff',
                          fontSize: 13,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Use Crypto
                      </button>
                    </div>
                  </div>
                ) : cashOrder ? (
                  /* Active One-Time NUBAN Bank Transfer Instructions */
                  <div
                    style={{
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        padding: '13px 15px',
                        borderBottom: '1px solid var(--hig-separator)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                          Transfer ₦{Number(cashOrder.amountNgn || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                          Delivers {cashOrder.amountStableCoin}{' '}
                          {cashOrder.asset === 'xlm'
                            ? 'XLM (Stellar)'
                            : cashOrder.asset === 'stellar'
                              ? 'USDC (Stellar)'
                              : 'USDC (Sui)'}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 650,
                          padding: '4px 10px',
                          borderRadius: 999,
                          background: cashOrder.completed
                            ? 'var(--hig-green-soft)'
                            : 'var(--hig-fill-secondary)',
                          color: cashOrder.completed ? 'var(--hig-green)' : 'var(--hig-label)',
                          textTransform: 'capitalize',
                        }}
                      >
                        {cashOrder.status}
                      </span>
                    </div>

                      <div style={{ padding: '12px 15px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {(() => {
                        const expMs = Date.parse(cashOrder.expiresAt || '');
                        const hasExp = Number.isFinite(expMs) && expMs > 0;
                        const diffSec = hasExp ? Math.max(0, Math.floor((expMs - cashNowMs) / 1000)) : 0;
                        const expired = hasExp && diffSec <= 0 && !cashOrder.completed;
                        const soon = hasExp && diffSec > 0 && diffSec <= 300;
                        const mins = Math.floor(diffSec / 60);
                        const secs = diffSec % 60;
                        const clockLabel = hasExp
                          ? new Date(expMs).toLocaleTimeString([], {
                              hour: 'numeric',
                              minute: '2-digit',
                            })
                          : null;
                        const baseRateNgn = cashOrder.platformFee?.baseRateNgn ?? cashOrder.rate;
                        const fallbackFee = computeProgressivePlatformFee({
                          notionalUsd:
                            cashOrder.asset === 'xlm'
                              ? (cashOrder.amountStableCoin * baseRateNgn) /
                                (cashRateQuote?.ngnPerUsd || 1550)
                              : cashOrder.amountStableCoin,
                          ngnPerUsd:
                            cashOrder.asset === 'xlm'
                              ? cashRateQuote?.ngnPerUsd || 1550
                              : baseRateNgn,
                          schedule: cashRateQuote?.platformFeeSchedule,
                        });
                        const iwalletFeeEnabled = cashOrder.platformFee
                          ? cashOrder.platformFee.enabled
                          : fallbackFee.enabled;
                        const iwalletFeePct = cashOrder.platformFee
                          ? cashOrder.platformFee.ratePct
                          : fallbackFee.ratePct;
                        const iwalletFeeTier = cashOrder.platformFee
                          ? cashOrder.platformFee.tierId
                          : fallbackFee.tierId;
                        const iwalletFeeNgn = cashOrder.platformFee
                          ? cashOrder.platformFee.feeNgn
                          : fallbackFee.feeNgn;
                        const spreadIncluded = Boolean(cashOrder.platformFee?.appliedToRate);
                        const rawFee = Number(cashOrder.fee ?? cashOrder.feeNgn ?? 0);
                        const impliedFee = Math.max(
                          0,
                          Number(
                            (
                              cashOrder.amountNgn -
                              cashOrder.amountStableCoin * baseRateNgn -
                              (spreadIncluded ? iwalletFeeNgn : 0)
                            ).toFixed(2)
                          )
                        );
                        const bankFee = impliedFee > 0 ? impliedFee : rawFee > 0 ? rawFee : 0;

                        return (
                          <>
                            {hasExp && (
                              <div
                                style={{
                                  padding: '8px 11px',
                                  borderRadius: 10,
                                  background: expired
                                    ? 'rgba(239, 68, 68, 0.1)'
                                    : soon
                                      ? 'rgba(245, 158, 11, 0.12)'
                                      : 'var(--hig-surface)',
                                  border: `1px solid ${
                                    expired
                                      ? 'rgba(239, 68, 68, 0.3)'
                                      : soon
                                        ? 'rgba(245, 158, 11, 0.32)'
                                        : 'var(--hig-separator)'
                                  }`,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  fontSize: 12,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                <span style={{ color: 'var(--hig-label-secondary)' }}>
                                  Account expires
                                </span>
                                <strong
                                  style={{
                                    color: expired
                                      ? 'var(--hig-red)'
                                      : soon
                                        ? 'var(--hig-orange)'
                                        : 'var(--hig-label)',
                                  }}
                                >
                                  {expired
                                    ? `Expired${clockLabel ? ` at ${clockLabel}` : ''}`
                                    : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} left${clockLabel ? ` · ${clockLabel}` : ''}`}
                                </strong>
                              </div>
                            )}

                            <div
                              style={{
                                fontSize: 12,
                                color: 'var(--hig-label-secondary)',
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: 6,
                                flexWrap: 'wrap',
                              }}
                            >
                              <span>
                                Rate ₦{Number(baseRateNgn || 0).toLocaleString('en-NG')}
                                {bankFee > 0
                                  ? ` · Bank rail ₦${bankFee.toLocaleString('en-NG', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}`
                                  : ''}
                              </span>
                              <span style={{ color: 'var(--hig-label)', fontWeight: 600 }}>
                                {iwalletFeeEnabled && iwalletFeeNgn > 0
                                  ? `iWallet (${formatFeeRatePct(iwalletFeePct)} · ${iwalletFeeTier}) ₦${iwalletFeeNgn.toLocaleString('en-NG', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}`
                                  : 'iWallet fee ₦0'}
                              </span>
                            </div>
                          </>
                        );
                      })()}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <div>
                          <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>Bank Name</div>
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--hig-label)' }}>
                            {cashOrder.bankName || 'Partner Bank'}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>Account Name</div>
                          <div style={{ fontSize: 12.5, fontWeight: 560, color: 'var(--hig-label)' }}>
                            {cashOrder.accountName || 'Linq Onramp'}
                          </div>
                        </div>
                      </div>

                      <div
                        style={{
                          padding: '10px 12px',
                          borderRadius: 11,
                          background: 'var(--hig-surface)',
                          border: '1px solid var(--hig-separator)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                            One-Time NUBAN Account Number
                          </div>
                          <div
                            style={{
                              fontFamily: 'var(--iw-font-mono)',
                              fontSize: 17,
                              fontWeight: 700,
                              letterSpacing: '0.04em',
                              color: 'var(--hig-label)',
                            }}
                          >
                            {cashOrder.accountNumber}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyCashValue('nuban', cashOrder.accountNumber)}
                          style={{
                            minHeight: 34,
                            padding: '0 13px',
                            borderRadius: 'var(--hig-radius-pill, 9999px)',
                            border: '1px solid var(--hig-separator)',
                            background: 'var(--hig-fill-secondary)',
                            color: 'var(--hig-label)',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {cashCopiedKey === 'nuban' ? 'Copied' : 'Copy'}
                        </button>
                      </div>

                      {cashError && (
                        <div style={{ fontSize: 12, color: 'var(--hig-red)', lineHeight: 1.45 }}>
                          {cashError}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {cashOrder.completed ? (
                          <>
                            <button
                              type="button"
                              onClick={() => printProfessionalReceipt(buildCashOrderReceipt(cashOrder))}
                              style={{
                                flex: 1,
                                minHeight: 42,
                                borderRadius: 'var(--hig-radius-pill, 9999px)',
                                border: 'none',
                                background: 'var(--hig-green)',
                                color: '#ffffff',
                                fontSize: 13.5,
                                fontWeight: 620,
                                cursor: 'pointer',
                              }}
                            >
                              Print / Save PDF Receipt
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadProfessionalReceipt(buildCashOrderReceipt(cashOrder))}
                              style={{
                                minHeight: 42,
                                padding: '0 14px',
                                borderRadius: 'var(--hig-radius-pill, 9999px)',
                                border: '1px solid var(--hig-separator)',
                                background: 'var(--hig-surface)',
                                color: 'var(--hig-label)',
                                fontSize: 13,
                                fontWeight: 560,
                                cursor: 'pointer',
                              }}
                            >
                              Download
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={cashCheckingStatus}
                            onClick={() => void handleCheckNairaOrderStatus()}
                            style={{
                              flex: 1,
                              minHeight: 42,
                              borderRadius: 'var(--hig-radius-pill, 9999px)',
                              border: 'none',
                              background: 'var(--hig-tint)',
                              color: '#ffffff',
                              fontSize: 13.5,
                              fontWeight: 620,
                              cursor: cashCheckingStatus ? 'wait' : 'pointer',
                            }}
                          >
                            {cashCheckingStatus ? 'Checking…' : 'Check Payment Status'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setCashOrder(null);
                            setCashError(null);
                          }}
                          style={{
                            minHeight: 42,
                            padding: '0 14px',
                            borderRadius: 'var(--hig-radius-pill, 9999px)',
                            border: '1px solid var(--hig-separator)',
                            background: 'var(--hig-surface)',
                            color: 'var(--hig-label)',
                            fontSize: 13,
                            fontWeight: 560,
                            cursor: 'pointer',
                          }}
                        >
                          New
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Configure ₦ Naira Bank Deposit + Inline One-Time NIN Verification */
                  <div
                    style={{
                      padding: '14px',
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 11,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div>
                        <div style={{ fontSize: 14.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                          ₦ Naira Bank Transfer
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                          Direct Mainnet NUBAN deposit via Linq
                        </div>
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {cashOrdersHistory.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowCashHistory((v) => !v)}
                            style={{
                              minHeight: 28,
                              padding: '0 10px',
                              borderRadius: 999,
                              border: '1px solid var(--hig-separator)',
                              background: showCashHistory ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                              color: showCashHistory ? 'var(--hig-tint)' : 'var(--hig-label-secondary)',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {showCashHistory ? 'New Deposit' : `History (${cashOrdersHistory.length})`}
                          </button>
                        )}
                        {cashCustomerVerified && (
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: 650,
                              padding: '3px 10px',
                              borderRadius: 999,
                              background: 'var(--hig-green-soft)',
                              color: 'var(--hig-green)',
                            }}
                          >
                            NIN Verified
                          </span>
                        )}
                      </div>
                    </div>

                    {showCashHistory && cashOrdersHistory.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
                        {cashOrdersHistory.slice(0, 15).map((ord) => {
                          const sym = ord.asset === 'xlm' ? 'XLM' : 'USDC';
                          const chainTxt = ord.asset === 'sui' ? 'Sui' : 'Stellar';
                          return (
                            <div
                              key={ord.orderId}
                              style={{
                                padding: '10px 12px',
                                borderRadius: 11,
                                background: 'var(--hig-surface)',
                                border: '1px solid var(--hig-separator)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--hig-label)' }}>
                                  ₦{Number(ord.amountNgn || 0).toLocaleString('en-NG')} → {ord.amountStableCoin} {sym}
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 2 }}>
                                  {chainTxt} · {ord.bankName || 'Linq'} ·{' '}
                                  <span
                                    style={{
                                      color: ord.completed ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
                                      fontWeight: 600,
                                    }}
                                  >
                                    {ord.status}
                                  </span>
                                </div>
                              </div>
                              <div style={{ display: 'inline-flex', gap: 6, flexShrink: 0 }}>
                                {!ord.terminal && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCashOrder(ord);
                                      setShowCashHistory(false);
                                    }}
                                    style={{
                                      minHeight: 30,
                                      padding: '0 10px',
                                      borderRadius: 999,
                                      border: '1px solid var(--hig-separator)',
                                      background: 'var(--hig-surface-secondary)',
                                      color: 'var(--hig-label)',
                                      fontSize: 12,
                                      fontWeight: 600,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    View
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => printProfessionalReceipt(buildCashOrderReceipt(ord))}
                                  style={{
                                    minHeight: 30,
                                    padding: '0 10px',
                                    borderRadius: 999,
                                    border: '1px solid var(--hig-separator)',
                                    background: 'var(--hig-surface-secondary)',
                                    color: 'var(--hig-label)',
                                    fontSize: 12,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Receipt
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                    <>

                    {/* Destination Vault Selector: Sui or Stellar (direct via Linq) */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: 'var(--hig-label-secondary)',
                          }}
                        >
                          Destination Vault
                        </span>
                        {cashTargetWalletAddress && (
                          <code
                            style={{
                              fontFamily: 'var(--iw-font-mono)',
                              fontSize: 12,
                              color: 'var(--hig-label-tertiary)',
                            }}
                          >
                            {cashTargetWalletAddress.length > 18
                              ? `${cashTargetWalletAddress.slice(0, 8)}…${cashTargetWalletAddress.slice(-6)}`
                              : cashTargetWalletAddress}
                          </code>
                        )}
                      </div>
                      <div
                        role="radiogroup"
                        aria-label="Choose destination vault"
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                          gap: 6,
                        }}
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={cashAsset === 'sui'}
                          onClick={() => {
                            setCashAsset('sui');
                            setCashAmount('10');
                            setCashError(null);
                          }}
                          style={{
                            minHeight: isMobile ? 44 : 38,
                            padding: '0 10px',
                            borderRadius: 10,
                            border: `1px solid ${cashAsset === 'sui' ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                            background: cashAsset === 'sui' ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                            color: 'var(--hig-label)',
                            fontSize: 13,
                            fontWeight: cashAsset === 'sui' ? 650 : 540,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            cursor: 'pointer',
                          }}
                        >
                          <SuiLogo size={14} variant="brand" />
                          <span>Sui Vault</span>
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={cashAsset !== 'sui'}
                          onClick={() => {
                            if (cashAsset === 'sui') {
                              setCashAsset('stellar');
                              setCashAmount('10');
                            }
                            setCashError(null);
                          }}
                          style={{
                            minHeight: isMobile ? 44 : 38,
                            padding: '0 10px',
                            borderRadius: 10,
                            border: `1px solid ${cashAsset !== 'sui' ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                            background: cashAsset !== 'sui' ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                            color: 'var(--hig-label)',
                            fontSize: 13,
                            fontWeight: cashAsset !== 'sui' ? 650 : 540,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            cursor: 'pointer',
                          }}
                        >
                          <StellarLogo size={14} variant="brand" />
                          <span>Stellar Vault</span>
                        </button>
                      </div>

                      {cashAsset !== 'sui' && (
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                            gap: 6,
                          }}
                        >
                          {(
                            [
                              { id: 'stellar' as const, label: 'Receive USDC', defaultAmt: '10' },
                              { id: 'xlm' as const, label: 'Receive XLM', defaultAmt: '25' },
                            ] as const
                          ).map((opt) => {
                            const active = cashAsset === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                  setCashAsset(opt.id);
                                  setCashAmount(opt.defaultAmt);
                                  setCashError(null);
                                }}
                                style={{
                                  minHeight: isMobile ? 38 : 32,
                                  padding: '0 8px',
                                  borderRadius: 9,
                                  border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                                  background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                                  color: 'var(--hig-label)',
                                  fontSize: 12,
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
                    </div>

                    {/* Amount Input + Live NGN Estimate */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <label
                          htmlFor="iw-cash-amount"
                          style={{ fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)' }}
                        >
                          Amount ({cashAsset === 'xlm' ? 'XLM' : 'USDC'})
                        </label>
                        <span
                          style={{
                            fontSize: 12,
                            color: 'var(--hig-label-tertiary)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {cashLoadingMeta
                            ? 'Loading rate…'
                            : cashEffectiveRate !== null
                              ? `1 ${cashAsset === 'xlm' ? 'XLM' : 'USDC'} ≈ ₦${cashEffectiveRate.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
                              : ''}
                        </span>
                      </div>
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <input
                          id="iw-cash-amount"
                          type="number"
                          min="1"
                          step="any"
                          value={cashAmount}
                          onChange={(e) => setCashAmount(e.target.value)}
                          placeholder={cashAsset === 'xlm' ? '25' : '10'}
                          style={{
                            width: '100%',
                            minHeight: isMobile ? 44 : 40,
                            padding: cashEstimatedNgn !== null ? '0 120px 0 12px' : '0 12px',
                            borderRadius: 11,
                            border: '1px solid var(--hig-separator)',
                            background: 'var(--hig-surface)',
                            color: 'var(--hig-label)',
                            fontSize: isMobile ? 16 : 15,
                            fontWeight: 600,
                            fontVariantNumeric: 'tabular-nums',
                            boxSizing: 'border-box',
                          }}
                        />
                        {cashEstimatedNgn !== null && (
                          <span
                            style={{
                              position: 'absolute',
                              right: 12,
                              fontSize: 12,
                              fontWeight: 620,
                              color: 'var(--hig-label-secondary)',
                              fontVariantNumeric: 'tabular-nums',
                              pointerEvents: 'none',
                            }}
                          >
                            ≈ ₦{cashEstimatedNgn.toLocaleString('en-NG')}
                          </span>
                        )}
                      </div>
                      {cashProgressiveFee?.enabled && cashProgressiveFee.feeNgn > 0 && (
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            fontSize: 12,
                            color: 'var(--hig-label-secondary)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span>
                            iWallet fee ({formatFeeRatePct(cashProgressiveFee.ratePct)} ·{' '}
                            {cashProgressiveFee.tierId})
                          </span>
                          <strong style={{ color: 'var(--hig-label)', fontWeight: 600 }}>
                            ₦
                            {cashProgressiveFee.feeNgn.toLocaleString('en-NG', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </strong>
                        </div>
                      )}
                    </div>

                    {cashAsset !== 'sui' && !stellarOwnerAddress && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <label
                          htmlFor="iw-cash-stellar-addr"
                          style={{ fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)' }}
                        >
                          Stellar Receiving Address (G…)
                        </label>
                        <input
                          id="iw-cash-stellar-addr"
                          type="text"
                          value={cashCustomStellarAddr}
                          onChange={(e) => setCashCustomStellarAddr(e.target.value)}
                          placeholder="G…"
                          spellCheck={false}
                          style={{
                            width: '100%',
                            minHeight: isMobile ? 44 : 40,
                            padding: '0 12px',
                            borderRadius: 10,
                            border: '1px solid var(--hig-separator)',
                            background: 'var(--hig-surface)',
                            color: 'var(--hig-label)',
                            fontSize: isMobile ? 16 : 13,
                            fontFamily: 'var(--iw-font-mono)',
                            boxSizing: 'border-box',
                          }}
                        />
                      </div>
                    )}

                    {/* One-Time Nigerian NIN Verification Form (Apple HIG Inset-Grouped Form) */}
                    {(cashNeedsKyc || !cashCustomerVerified) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'baseline',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 6,
                          }}
                        >
                          <span style={{ fontSize: 13, fontWeight: 650, color: 'var(--hig-label)' }}>
                            One-Time NIN Verification
                          </span>
                          <span style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
                            Smile ID (no OTP) · Never stored
                          </span>
                        </div>

                        <div className="iw-onb-kyc-group">
                          <div className="iw-onb-kyc-row-2">
                            <div className="iw-onb-kyc-cell">
                              <label htmlFor="iw-cash-kyc-first" className="iw-onb-kyc-label">
                                First name
                              </label>
                              <input
                                id="iw-cash-kyc-first"
                                type="text"
                                className="iw-onb-kyc-input"
                                value={cashFirstName}
                                onChange={(e) => setCashFirstName(e.target.value)}
                                placeholder="Ada"
                                autoComplete="given-name"
                                spellCheck={false}
                              />
                            </div>
                            <div className="iw-onb-kyc-cell">
                              <label htmlFor="iw-cash-kyc-last" className="iw-onb-kyc-label">
                                Last name
                              </label>
                              <input
                                id="iw-cash-kyc-last"
                                type="text"
                                className="iw-onb-kyc-input"
                                value={cashLastName}
                                onChange={(e) => setCashLastName(e.target.value)}
                                placeholder="Okafor"
                                autoComplete="family-name"
                                spellCheck={false}
                              />
                            </div>
                          </div>

                          <div className="iw-onb-kyc-row-2">
                            <div className="iw-onb-kyc-cell">
                              <label htmlFor="iw-cash-kyc-email" className="iw-onb-kyc-label">
                                Email
                              </label>
                              <input
                                id="iw-cash-kyc-email"
                                type="email"
                                className="iw-onb-kyc-input"
                                value={cashEmail}
                                onChange={(e) => setCashEmail(e.target.value)}
                                placeholder="ada@gmail.com"
                                autoComplete="email"
                                spellCheck={false}
                              />
                            </div>
                            <div className="iw-onb-kyc-cell">
                              <label htmlFor="iw-cash-kyc-phone" className="iw-onb-kyc-label">
                                Phone number
                              </label>
                              <input
                                id="iw-cash-kyc-phone"
                                type="tel"
                                className="iw-onb-kyc-input"
                                value={cashPhone}
                                onChange={(e) => setCashPhone(e.target.value)}
                                placeholder="08012345678"
                                autoComplete="tel"
                                spellCheck={false}
                              />
                            </div>
                          </div>

                          <div className="iw-onb-kyc-cell">
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                              }}
                            >
                              <label htmlFor="iw-cash-kyc-nin" className="iw-onb-kyc-label">
                                Nigerian NIN (11 digits)
                              </label>
                              <span
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  fontVariantNumeric: 'tabular-nums',
                                  color:
                                    cashNin.length === 11
                                      ? 'var(--hig-green)'
                                      : 'var(--hig-label-tertiary)',
                                }}
                              >
                                {cashNin.length}/11{cashNin.length === 11 ? ' ✓' : ''}
                              </span>
                            </div>
                            <input
                              id="iw-cash-kyc-nin"
                              type="text"
                              inputMode="numeric"
                              maxLength={11}
                              className="iw-onb-kyc-input"
                              style={{
                                fontFamily: 'var(--iw-font-mono)',
                                letterSpacing: '0.05em',
                              }}
                              value={cashNin}
                              onChange={(e) => setCashNin(e.target.value.replace(/\D/g, '').slice(0, 11))}
                              placeholder="12345678901"
                              autoComplete="off"
                              spellCheck={false}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {cashError && (
                      <div
                        role="alert"
                        style={{
                          padding: '9px 11px',
                          borderRadius: 10,
                          background: 'rgba(239, 68, 68, 0.1)',
                          border: '1px solid rgba(239, 68, 68, 0.3)',
                          fontSize: 12,
                          color: 'var(--hig-red)',
                          lineHeight: 1.45,
                        }}
                      >
                        {cashError}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={cashBusy}
                      onClick={() => void handleGenerateNairaAccount()}
                      style={{
                        width: '100%',
                        minHeight: 46,
                        borderRadius: 'var(--hig-radius-pill, 9999px)',
                        border: 'none',
                        background: 'var(--hig-green)',
                        color: '#ffffff',
                        fontSize: 14.5,
                        fontWeight: 620,
                        letterSpacing: '-0.01em',
                        cursor: cashBusy ? 'wait' : 'pointer',
                      }}
                    >
                      {cashBusy
                        ? cashNeedsKyc || !cashCustomerVerified
                          ? 'Verifying NIN & Generating Account…'
                          : 'Generating ₦ Naira Account…'
                        : cashNeedsKyc || !cashCustomerVerified
                          ? 'Verify NIN & Generate ₦ Account'
                          : 'Generate ₦ Naira Bank Account'}
                    </button>
                    </>
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* CRYPTO — Sui Vault | Stellar Vault | Other Chains (NEAR Intents, zero Connect Wallet!) */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 6,
                  }}
                >
                  {(['sui', 'stellar', 'other_chains'] as const).map((ch) => {
                    const active = depositChain === ch;
                    const isSoon = ch === 'stellar' && stellarComingSoon;
                    return (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => {
                          setDepositChain(ch);
                          setCopiedAddr(false);
                          setNiError(null);
                        }}
                        style={{
                          minHeight: 40,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          padding: '0 8px',
                          borderRadius: 11,
                          border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                          background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface-secondary)',
                          color: 'var(--hig-label)',
                          fontSize: 12,
                          fontWeight: active ? 620 : 520,
                          opacity: isSoon ? 0.65 : 1,
                          cursor: 'pointer',
                        }}
                      >
                        {ch === 'sui' ? (
                          <SuiLogo size={14} variant="brand" />
                        ) : ch === 'stellar' ? (
                          <StellarLogo size={14} variant="brand" />
                        ) : (
                          <TokenLogo token="BNB" size={14} />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ch === 'sui'
                            ? 'Sui Vault'
                            : ch === 'stellar'
                              ? isSoon
                                ? 'Stellar · Soon'
                                : 'Stellar Vault'
                              : 'Other Chains'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {depositChain === 'other_chains' ? (
                  <div
                    style={{
                      padding: '14px',
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    {niDeposit ? (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <div>
                            <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                              Send {niDeposit.amountInFormatted} {niDeposit.originSymbol} ({niDeposit.originChain})
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                              Lands as ≈ {niDeposit.amountOutFormatted} {niDeposit.destSymbol} in your {niDeposit.destChain}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setNiDeposit(null)}
                            style={{
                              minHeight: 30,
                              padding: '0 10px',
                              borderRadius: 999,
                              border: '1px solid var(--hig-separator)',
                              background: 'var(--hig-surface)',
                              color: 'var(--hig-label)',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            New
                          </button>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 0' }}>
                          <div style={{ padding: 8, borderRadius: 12, background: '#ffffff' }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`https://api.qrserver.com/v1/create-qr-code/?size=136x136&margin=6&data=${encodeURIComponent(
                                niDeposit.depositAddress
                              )}`}
                              alt="NEAR Intents cross-chain deposit QR"
                              width={136}
                              height={136}
                              style={{ display: 'block', borderRadius: 6 }}
                            />
                          </div>
                        </div>
                        <div
                          style={{
                            padding: '9px 11px',
                            borderRadius: 10,
                            background: 'var(--hig-surface)',
                            border: '1px solid var(--hig-separator)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <code
                            style={{
                              fontSize: 12,
                              fontFamily: 'var(--iw-font-mono)',
                              color: 'var(--hig-label)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {niDeposit.depositAddress}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyCashValue('ni-addr', niDeposit.depositAddress)}
                            style={{
                              minHeight: 30,
                              padding: '0 11px',
                              borderRadius: 999,
                              border: '1px solid var(--hig-separator)',
                              background: 'var(--hig-fill-secondary)',
                              color: 'var(--hig-label)',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            {cashCopiedKey === 'ni-addr' ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        {niDeposit.depositMemo && (
                          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
                            Memo: <code style={{ color: 'var(--hig-label)' }}>{niDeposit.depositMemo}</code>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', lineHeight: 1.45 }}>
                          Receive SOL, BNB, ETH, BTC, Base/Polygon/Arbitrum USDC, or ADA via NEAR Intents — settles directly into your Sui or Stellar Vault with zero wallet extensions.
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                          <div>
                            <label htmlFor="iw-ni-origin" style={{ display: 'block', fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                              Send from
                            </label>
                            <select
                              id="iw-ni-origin"
                              value={niOriginKey}
                              onChange={(e) => {
                                setNiOriginKey(e.target.value);
                                const found = OTHER_CHAIN_ORIGINS.find((o) => o.key === e.target.value);
                                if (found) setNiAmount(found.defaultAmt);
                              }}
                              style={{
                                width: '100%',
                                minHeight: isMobile ? 44 : 38,
                                padding: '0 10px',
                                borderRadius: 10,
                                border: '1px solid var(--hig-separator)',
                                background: 'var(--hig-surface)',
                                color: 'var(--hig-label)',
                                fontSize: isMobile ? 16 : 13,
                              }}
                            >
                              {OTHER_CHAIN_ORIGINS.map((o) => (
                                <option key={o.key} value={o.key}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="iw-ni-amt" style={{ display: 'block', fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                              Amount
                            </label>
                            <input
                              id="iw-ni-amt"
                              type="number"
                              step="any"
                              min="0.0001"
                              value={niAmount}
                              onChange={(e) => setNiAmount(e.target.value)}
                              style={{
                                width: '100%',
                                minHeight: isMobile ? 44 : 38,
                                padding: '0 10px',
                                borderRadius: 10,
                                border: '1px solid var(--hig-separator)',
                                background: 'var(--hig-surface)',
                                color: 'var(--hig-label)',
                                fontSize: isMobile ? 16 : 13.5,
                                fontWeight: 600,
                              }}
                            />
                          </div>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                          {(['sui', 'stellar'] as const).map((dest) => {
                            const active = niDestVault === dest;
                            return (
                              <button
                                key={dest}
                                type="button"
                                onClick={() => setNiDestVault(dest)}
                                style={{
                                  minHeight: 36,
                                  borderRadius: 10,
                                  border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                                  background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                                  color: 'var(--hig-label)',
                                  fontSize: 12.5,
                                  fontWeight: active ? 640 : 520,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 6,
                                  cursor: 'pointer',
                                }}
                              >
                                {dest === 'sui' ? <SuiLogo size={13} variant="brand" /> : <StellarLogo size={13} variant="brand" />}
                                <span>Land in {dest === 'sui' ? 'Sui' : 'Stellar'}</span>
                              </button>
                            );
                          })}
                        </div>
                        <div>
                          <label
                            htmlFor="iw-ni-refund"
                            style={{
                              display: 'block',
                              fontSize: 12,
                              fontWeight: 560,
                              color: 'var(--hig-label-secondary)',
                              marginBottom: 4,
                            }}
                          >
                            {getCrossChainDisplayLabel(activeNiOrigin.chain)} refund address (optional)
                          </label>
                          <input
                            id="iw-ni-refund"
                            type="text"
                            value={niRefundAddr}
                            onChange={(e) => {
                              setNiRefundAddr(e.target.value);
                              setNiError(null);
                            }}
                            placeholder={getCrossChainRefundPlaceholder(activeNiOrigin.chain)}
                            spellCheck={false}
                            style={{
                              width: '100%',
                              minHeight: isMobile ? 44 : 38,
                              padding: '0 10px',
                              borderRadius: 10,
                              border: '1px solid var(--hig-separator)',
                              background: 'var(--hig-surface)',
                              color: 'var(--hig-label)',
                              fontSize: isMobile ? 16 : 12.5,
                              fontFamily: 'var(--iw-font-mono)',
                            }}
                          />
                        </div>
                        {niError && (
                          <div style={{ fontSize: 12, color: 'var(--hig-red)', lineHeight: 1.45 }}>
                            {niError}
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={niBusy}
                          onClick={() => void handleGenerateNearIntentsDeposit()}
                          style={{
                            width: '100%',
                            minHeight: 44,
                            borderRadius: 'var(--hig-radius-pill, 9999px)',
                            border: 'none',
                            background: 'var(--hig-tint)',
                            color: '#ffffff',
                            fontSize: 14,
                            fontWeight: 620,
                            cursor: niBusy ? 'wait' : 'pointer',
                          }}
                        >
                          {niBusy ? 'Generating Deposit Address…' : 'Generate Deposit Address'}
                        </button>
                      </>
                    )}
                  </div>
                ) : activeDepositComingSoon ? (
                  <div
                    style={{
                      fontSize: 13,
                      color: 'var(--hig-label-secondary)',
                      textAlign: 'center',
                      padding: '20px 14px',
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      lineHeight: 1.5,
                    }}
                  >
                    <strong style={{ color: 'var(--hig-label)', display: 'block', marginBottom: 4 }}>
                      Stellar Mainnet
                    </strong>
                    Connect or bind an address in Settings → Vault to enable Mainnet deposits.
                  </div>
                ) : activeDepositAddr ? (
                  <div
                    style={{
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'center',
                        padding: '16px 14px 12px',
                        borderBottom: '1px solid var(--hig-separator)',
                      }}
                    >
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 14,
                          background: '#ffffff',
                          boxShadow: 'var(--hig-shadow-sm)',
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`https://api.qrserver.com/v1/create-qr-code/?size=152x152&margin=6&data=${encodeURIComponent(
                            activeDepositAddr
                          )}`}
                          alt={`${activeNetworkName} deposit QR code`}
                          width={152}
                          height={152}
                          style={{ display: 'block', borderRadius: 6 }}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '11px 14px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        borderBottom: '1px solid var(--hig-separator)',
                      }}
                    >
                      <code
                        style={{
                          fontSize: 12,
                          fontFamily: 'var(--iw-font-mono)',
                          color: 'var(--hig-label)',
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
                          minHeight: 32,
                          padding: '0 12px',
                          borderRadius: 'var(--hig-radius-pill, 9999px)',
                          border: '1px solid var(--hig-separator)',
                          background: 'var(--hig-surface)',
                          color: 'var(--hig-label)',
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {copiedAddr ? 'Copied' : 'Copy'}
                      </button>
                    </div>

                    <div
                      style={{
                        padding: '10px 14px',
                        fontSize: 12,
                        color: 'var(--hig-label-secondary)',
                        textAlign: 'center',
                      }}
                    >
                      {depositChain === 'sui' ? 'SUI, USDC, or USDT' : 'XLM or USDC'} on{' '}
                      <strong style={{ color: 'var(--hig-label)' }}>{activeNetworkName}</strong>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      fontSize: 13,
                      color: 'var(--hig-label-secondary)',
                      textAlign: 'center',
                      padding: '20px 12px',
                      borderRadius: 'var(--hig-radius-md, 14px)',
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                    }}
                  >
                    Your {activeNetworkName} address will appear here once activated.
                  </div>
                )}
              </div>
            )}

            {/* Quiet footer action */}
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
              <button
                type="button"
                onClick={() => void handleFinishDeposit()}
                style={{
                  minHeight: 36,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--hig-label-secondary)',
                  fontSize: 13,
                  fontWeight: 540,
                  cursor: 'pointer',
                  padding: '0 12px',
                }}
              >
                {initialStep === 'terms' ? 'Skip for now' : 'Done'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
