'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import IWalletLogo from './IWalletLogo';
import { TokenLogo, type SupportedTokenLogoId } from './TokenLogo';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl, getStoredGoogleSession } from '../lib/googleAuth';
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

type PaySettlementChain =
  | 'sui'
  | 'stellar'
  | 'solana'
  | 'polygon'
  | 'base'
  | 'bnb'
  | 'arbitrum'
  | 'cardano';

type PayAssetSymbol =
  | 'USDC'
  | 'SUI'
  | 'XLM'
  | 'USDT'
  | 'SOL'
  | 'POL'
  | 'ETH'
  | 'BNB'
  | 'ARB'
  | 'ADA';

type PayRailKind = PaySettlementChain | 'naira' | 'cross_chain';

interface PublicPayEvmRailInfo {
  available: boolean;
  address: string | null;
  chainId: number;
  network: 'mainnet';
  deploymentMode: 'zero_deploy_mainnet';
  supportedAssets: PayAssetSymbol[];
}

interface PublicPayProfile {
  username: string;
  handle: string;
  domain: string;
  onChainVerified: boolean;
  payUrlPath: string;
  rails: {
    sui: {
      available: boolean;
      address: string | null;
      network: string;
      supportedAssets: PayAssetSymbol[];
    };
    stellar: {
      available: boolean;
      ownerAddress: string | null;
      vaultAddress: string | null;
      network: string;
      supportedAssets: PayAssetSymbol[];
    };
    solana: {
      available: boolean;
      address: string | null;
      cluster: string;
      deploymentMode?: 'zero_deploy_mainnet';
      supportedAssets: PayAssetSymbol[];
    };
    polygon?: PublicPayEvmRailInfo;
    base?: PublicPayEvmRailInfo;
    bnb?: PublicPayEvmRailInfo;
    arbitrum?: PublicPayEvmRailInfo;
    cardano?: {
      available: boolean;
      address: string | null;
      network: 'mainnet';
      deploymentMode?: 'zero_deploy_mainnet';
      supportedAssets: PayAssetSymbol[];
    };
    naira: {
      available: boolean;
      configured: boolean;
      settleOptions: Array<'sui' | 'stellar' | 'xlm'>;
    };
    crossChain: {
      available: boolean;
      provider: 'near_intents';
    };
  };
}

interface InvoiceNairaOrder {
  orderId: string;
  customerRef: string;
  asset: 'sui' | 'stellar' | 'xlm';
  bankName: string;
  accountNumber: string;
  accountName: string;
  amountNgn: number;
  amountCrypto: number;
  rate: number;
  fee: number;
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
  expiresAt: string;
  rawStatus: string;
}

interface InvoiceCrossChainOrder {
  depositAddress: string;
  depositMemo: string | null;
  originAsset: string;
  originChain: string;
  originAmountFormatted: string;
  destinationAsset: string;
  destinationChain: string;
  destinationAmountFormatted: string;
  deadline: string | null;
  rawStatus: string;
}

interface PaymentInvoiceRecord {
  id: string;
  code: string;
  recipientUsername: string;
  recipientHandle: string;
  recipientDomain: string;
  title: string;
  memo: string | null;
  payerName: string | null;
  amount: number;
  asset: PayAssetSymbol;
  decimals: number;
  payerCurrency?: string | null;
  payerAmount?: number | null;
  settlementChain: PaySettlementChain;
  settlementNetwork: string;
  recipientAddress: string;
  recipientSuiAddress: string | null;
  recipientStellarAddress: string | null;
  recipientSolanaAddress?: string | null;
  recipientEvmAddress?: string | null;
  recipientCardanoAddress?: string | null;
  selectedRail: PayRailKind;
  status: 'open' | 'awaiting_payment' | 'confirming' | 'paid' | 'expired' | 'cancelled';
  autoCloseOnPayment: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  paidAt: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  paidAmount: number | null;
  paidAsset: string | null;
  paidRail: PayRailKind | null;
  nairaOrder: InvoiceNairaOrder | null;
  crossChainOrder: InvoiceCrossChainOrder | null;
}

interface SettlementOption {
  key: string;
  asset: PayAssetSymbol;
  chain: PaySettlementChain;
  label: string;
  chainLabel: string;
  logoId: SupportedTokenLogoId;
}

interface PublicPayRates {
  ngnPerUsd: number;
  ngnSource: 'linq' | 'market' | 'fallback';
  usdPrices: Record<string, number>;
  platformFeeSchedule?: ProgressiveFeeSchedule | null;
}

const DEFAULT_PAY_RATES: PublicPayRates = {
  ngnPerUsd: 1550,
  ngnSource: 'fallback',
  usdPrices: {
    USDC: 1,
    USDT: 1,
    USD: 1,
    SUI: 1.5,
    XLM: 0.2,
    SOL: 140,
    ETH: 2600,
    BNB: 620,
    POL: 0.35,
    ARB: 0.5,
    ADA: 0.35,
    BTC: 88000,
  },
};

const CRYPTO_ORIGINS: ReadonlyArray<{
  id: string;
  asset: string;
  chain: string;
  label: string;
  shortChain: string;
  logoId?: SupportedTokenLogoId;
}> = [
  { id: 'sui:USDC', asset: 'USDC', chain: 'sui', label: 'USDC (Sui)', shortChain: 'Sui', logoId: 'USDC_SUI' },
  { id: 'sui:SUI', asset: 'SUI', chain: 'sui', label: 'SUI (Sui)', shortChain: 'Sui', logoId: 'SUI' },
  { id: 'sui:USDT', asset: 'USDT', chain: 'sui', label: 'USDT (Sui)', shortChain: 'Sui', logoId: 'USDT' },
  { id: 'stellar:USDC', asset: 'USDC', chain: 'stellar', label: 'USDC (Stellar)', shortChain: 'Stellar', logoId: 'USDC_STELLAR' },
  { id: 'stellar:XLM', asset: 'XLM', chain: 'stellar', label: 'XLM (Stellar)', shortChain: 'Stellar', logoId: 'XLM' },
  { id: 'bsc:BNB', asset: 'BNB', chain: 'bsc', label: 'BNB (BNB Chain)', shortChain: 'BNB Chain', logoId: 'BNB' },
  { id: 'sol:SOL', asset: 'SOL', chain: 'sol', label: 'SOL (Solana)', shortChain: 'Solana', logoId: 'SOLANA' },
  { id: 'cardano:ADA', asset: 'ADA', chain: 'cardano', label: 'ADA (Cardano)', shortChain: 'Cardano', logoId: 'CARDANO' },
  { id: 'eth:ETH', asset: 'ETH', chain: 'eth', label: 'ETH (Ethereum)', shortChain: 'Ethereum' },
  { id: 'eth:USDC', asset: 'USDC', chain: 'eth', label: 'USDC (Ethereum)', shortChain: 'Ethereum' },
  { id: 'btc:BTC', asset: 'BTC', chain: 'btc', label: 'BTC (Bitcoin)', shortChain: 'Bitcoin' },
  { id: 'base:USDC', asset: 'USDC', chain: 'base', label: 'USDC (Base)', shortChain: 'Base', logoId: 'BASE' },
  { id: 'pol:USDC', asset: 'USDC', chain: 'pol', label: 'USDC (Polygon)', shortChain: 'Polygon', logoId: 'POLYGON' },
  { id: 'arb:USDC', asset: 'USDC', chain: 'arb', label: 'USDC (Arbitrum)', shortChain: 'Arbitrum', logoId: 'ARBITRUM' },
  { id: 'bsc:USDC', asset: 'USDC', chain: 'bsc', label: 'USDC (BNB Chain)', shortChain: 'BNB Chain', logoId: 'BNB' },
  { id: 'sol:USDC', asset: 'USDC', chain: 'sol', label: 'USDC (Solana)', shortChain: 'Solana', logoId: 'SOLANA' },
];

function getPresetsForCurrency(symbol: string): Array<{ value: string; label: string }> {
  const s = symbol.toUpperCase();
  if (s === 'NGN') {
    return [
      { value: '5000', label: '₦5,000' },
      { value: '10000', label: '₦10,000' },
      { value: '25000', label: '₦25,000' },
      { value: '50000', label: '₦50,000' },
      { value: '100000', label: '₦100,000' },
      { value: '250000', label: '₦250,000' },
    ];
  }
  if (s === 'BTC') {
    return [
      { value: '0.0005', label: '0.0005' },
      { value: '0.001', label: '0.001' },
      { value: '0.005', label: '0.005' },
      { value: '0.01', label: '0.01' },
    ];
  }
  if (s === 'ETH' || s === 'BNB' || s === 'SOL') {
    return [
      { value: '0.05', label: '0.05' },
      { value: '0.1', label: '0.1' },
      { value: '0.25', label: '0.25' },
      { value: '0.5', label: '0.5' },
      { value: '1', label: '1' },
    ];
  }
  if (s === 'SUI') {
    return [
      { value: '5', label: '5' },
      { value: '10', label: '10' },
      { value: '25', label: '25' },
      { value: '50', label: '50' },
      { value: '100', label: '100' },
    ];
  }
  return [
    { value: '10', label: '10' },
    { value: '25', label: '25' },
    { value: '50', label: '50' },
    { value: '100', label: '100' },
    { value: '250', label: '250' },
    { value: '500', label: '500' },
  ];
}

function formatChainName(chain: PaySettlementChain): string {
  switch (chain) {
    case 'sui':
      return 'Sui';
    case 'stellar':
      return 'Stellar';
    case 'solana':
      return 'Solana';
    case 'polygon':
      return 'Polygon';
    case 'base':
      return 'Base';
    case 'bnb':
      return 'BNB Chain';
    case 'arbitrum':
      return 'Arbitrum';
    case 'cardano':
      return 'Cardano';
  }
}

function toNearIntentsChainCodeClient(chain: PaySettlementChain): string {
  switch (chain) {
    case 'solana':
      return 'sol';
    case 'polygon':
      return 'pol';
    case 'bnb':
      return 'bsc';
    case 'arbitrum':
      return 'arb';
    default:
      return chain;
  }
}

export interface PublicPayViewProps {
  rawHandle: string;
  initialInvoiceId?: string;
  prefillAmount?: string;
  prefillAsset?: string;
  prefillChain?: string;
  prefillMemo?: string;
  prefillTitle?: string;
}

function cleanHandleClient(raw: string): string {
  let s = String(raw || '').trim();
  try {
    s = decodeURIComponent(s);
  } catch {
    // ignore
  }
  return s.replace(/^@+/, '').replace(/\.iwallet\.sui$/i, '').trim().toLowerCase();
}

function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.parse(expiresAtIso) - nowMs) / 1000));
  if (!Number.isFinite(diffSec) || diffSec <= 0) return 'Expired';
  const days = Math.floor(diffSec / 86_400);
  const hrs = Math.floor((diffSec % 86_400) / 3_600);
  const mins = Math.floor((diffSec % 3_600) / 60);
  const secs = diffSec % 60;
  if (days > 0) return `${days}d ${hrs}h remaining`;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m remaining`;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} remaining`;
}

function formatRailDisplay(rail: PaymentInvoiceRecord['paidRail']): string {
  if (rail === 'naira') return '₦ Naira Bank Transfer (Linq)';
  if (rail === 'sui') return 'Sui On-Chain';
  if (rail === 'stellar') return 'Stellar On-Chain';
  if (rail === 'solana') return 'Solana Mainnet';
  if (rail === 'polygon') return 'Polygon Mainnet';
  if (rail === 'base') return 'Base Mainnet';
  if (rail === 'bnb') return 'BNB Chain Mainnet';
  if (rail === 'arbitrum') return 'Arbitrum Mainnet';
  if (rail === 'cardano') return 'Cardano Mainnet';
  if (rail === 'cross_chain') return 'NEAR Intents Cross-Chain';
  return 'On-Chain';
}

function shortAddr(addr: string): string {
  if (!addr || addr.length <= 18) return addr;
  return `${addr.slice(0, 8)}…${addr.slice(-8)}`;
}

export default function PublicPayView({
  rawHandle,
  initialInvoiceId,
  prefillAmount,
  prefillAsset,
  prefillChain,
  prefillMemo,
  prefillTitle,
}: PublicPayViewProps) {
  const router = useRouter();
  const username = useMemo(() => cleanHandleClient(rawHandle), [rawHandle]);

  const [profile, setProfile] = useState<PublicPayProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileErrorKind, setProfileErrorKind] = useState<'not_found' | 'network' | null>(null);
  const [profileReloadNonce, setProfileReloadNonce] = useState(0);
  const [loadingProfile, setLoadingProfile] = useState(true);

  const [invoice, setInvoice] = useState<PaymentInvoiceRecord | null>(null);
  const [loadingInvoice, setLoadingInvoice] = useState(Boolean(initialInvoiceId));
  const [invoiceError, setInvoiceError] = useState<string | null>(null);

  // Create-invoice form state (2 clean tabs: Fiat | Crypto)
  const [rates, setRates] = useState<PublicPayRates>(DEFAULT_PAY_RATES);
  const [payMode, setPayMode] = useState<'fiat' | 'crypto'>(() =>
    prefillAsset || prefillChain ? 'crypto' : 'fiat'
  );
  const [amountInput, setAmountInput] = useState(() =>
    prefillAmount || (prefillAsset || prefillChain ? '25' : '25000')
  );
  const [selectedSettlementKey, setSelectedSettlementKey] = useState<string>('');
  const [titleInput, setTitleInput] = useState(prefillTitle || '');
  const [memoInput, setMemoInput] = useState(prefillMemo || '');
  const [payerNameInput, setPayerNameInput] = useState('');
  const [expiryMinutes, setExpiryMinutes] = useState<number>(60);
  const [showDetails, setShowDetails] = useState<boolean>(Boolean(prefillTitle || prefillMemo));
  const [creating, setCreating] = useState(false);
  const [showDirectAddresses, setShowDirectAddresses] = useState(false);

  // Checkout tab state when invoice is active (2 clean tabs: Fiat | Crypto)
  const [activeTab, setActiveTab] = useState<'fiat' | 'crypto'>('crypto');
  const [cryptoInvoiceMode, setCryptoInvoiceMode] = useState<'direct' | 'cross_chain'>('direct');
  const [nairaSettleAsset, setNairaSettleAsset] = useState<'sui' | 'stellar' | 'xlm'>('sui');
  const [nairaLoading, setNairaLoading] = useState(false);
  const [nairaError, setNairaError] = useState<string | null>(null);
  const [nairaKycRequired, setNairaKycRequired] = useState(false);
  const [kycFirstName, setKycFirstName] = useState('');
  const [kycLastName, setKycLastName] = useState('');
  const [kycEmail, setKycEmail] = useState('');
  const [kycPhone, setKycPhone] = useState('');
  const [kycNin, setKycNin] = useState('');
  const [savedLinqCustomerRef, setSavedLinqCustomerRef] = useState<string>('');
  const [switchingRail, setSwitchingRail] = useState(false);
  const [railSwitchError, setRailSwitchError] = useState<string | null>(null);
  const [crossOriginId, setCrossOriginId] = useState(() => {
    const preAsset = String(prefillAsset || '').trim().toUpperCase();
    const preChain = String(prefillChain || '').trim().toLowerCase();
    const matched = CRYPTO_ORIGINS.find(
      (c) => (!preAsset || c.asset === preAsset) && (!preChain || c.chain === preChain)
    );
    return matched?.id || 'sui:USDC';
  });
  const [crossRefundAddress, setCrossRefundAddress] = useState('');
  const [showCrossRefundInput, setShowCrossRefundInput] = useState(false);
  const [crossLoading, setCrossLoading] = useState(false);
  const [crossError, setCrossError] = useState<string | null>(null);
  const [checkingNow, setCheckingNow] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isOwnerSession, setIsOwnerSession] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [mobilePickerOpen, setMobilePickerOpen] = useState<'pay_mode' | 'invoice_tab' | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const mobilePickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!mobilePickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (mobilePickerRef.current && !mobilePickerRef.current.contains(e.target as Node)) {
        setMobilePickerOpen(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobilePickerOpen(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [mobilePickerOpen]);

  const copyText = useCallback((key: string, value: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
  }, []);

  // Tick countdown clock once per second while invoice is open
  useEffect(() => {
    if (!invoice || invoice.status === 'paid' || invoice.status === 'cancelled' || invoice.status === 'expired') {
      return;
    }
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [invoice]);

  // Check if current browser session belongs to the recipient handle (enables Cancel button)
  // and hydrate any previously verified non-sensitive Linq customerRef from this browser.
  useEffect(() => {
    const sess = getStoredGoogleSession();
    const sessHandle = cleanHandleClient(sess?.iwalletSuinsName || '');
    setIsOwnerSession(Boolean(sessHandle && username && sessHandle === username));
    if (sess?.gmail && !kycEmail) setKycEmail(sess.gmail);
    try {
      const storedRef = window.localStorage.getItem('iw_linq_customer_ref_v1') || '';
      if (storedRef.trim()) setSavedLinqCustomerRef(storedRef.trim());
    } catch {
      // ignore storage errors
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username]);

  // Load public recipient profile (with automatic transient retry on backend restart)
  useEffect(() => {
    if (!username) {
      setProfileError('Invalid payment handle.');
      setProfileErrorKind('not_found');
      setLoadingProfile(false);
      return;
    }
    let cancelled = false;
    setLoadingProfile(true);
    setProfileError(null);
    setProfileErrorKind(null);
    const base = getBackendBaseUrl();
    fetch(`${base}/api/pay/rates`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.ok && Number.isFinite(json.ngnPerUsd) && json.usdPrices) {
          setRates({
            ngnPerUsd: Number(json.ngnPerUsd),
            ngnSource: json.ngnSource || 'market',
            usdPrices: { ...DEFAULT_PAY_RATES.usdPrices, ...json.usdPrices },
            platformFeeSchedule: json.platformFeeSchedule || null,
          });
        }
      })
      .catch(() => {});

    const loadWithRetry = async () => {
      let lastErr: Error | null = null;
      let lastKind: 'not_found' | 'network' = 'network';
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (cancelled) return;
        try {
          const res = await fetch(`${base}/api/pay/profile/${encodeURIComponent(username)}`, {
            cache: 'no-store',
          });
          const json = await res.json().catch(() => ({}));
          if (res.ok && json?.ok && json?.profile) {
            if (!cancelled) {
              const loadedProfile = json.profile as PublicPayProfile;
              setProfile(loadedProfile);
              if (!loadedProfile.rails.naira.available && !prefillAsset && !prefillChain) {
                setPayMode('crypto');
                if (!prefillAmount) setAmountInput('25');
              }
            }
            return;
          }
          if (res.status === 404 || json?.code === 'recipient_not_found') {
            lastKind = 'not_found';
            lastErr = new Error(json?.error || `No verified iWallet user found for @${username}.`);
            break;
          }
          lastKind = 'network';
          lastErr = new Error(json?.error || `Server temporarily unavailable (HTTP ${res.status}).`);
        } catch (err) {
          lastKind = 'network';
          lastErr =
            err instanceof Error
              ? err
              : new Error('Unable to reach iWallet Pay server right now.');
        }
        if (attempt < 2) {
          await new Promise((r) => window.setTimeout(r, 700 * (attempt + 1)));
        }
      }
      if (!cancelled && lastErr) {
        setProfileErrorKind(lastKind);
        setProfileError(
          lastKind === 'network'
            ? 'Could not reach the iWallet server right now. Check that the backend is running and tap Try Again.'
            : lastErr.message
        );
      }
    };

    void loadWithRetry().finally(() => {
      if (!cancelled) setLoadingProfile(false);
    });
    return () => {
      cancelled = true;
    };
  }, [username, profileReloadNonce, prefillAsset, prefillChain, prefillAmount]);

  // Keep /pay/@username clean strictly around Sui & Stellar vaults (other chains settle via NEAR Intents)
  const settlementOptions = useMemo<SettlementOption[]>(() => {
    if (!profile) return [];
    const opts: SettlementOption[] = [];
    if (profile.rails.sui.available) {
      opts.push(
        { key: 'sui:USDC', asset: 'USDC', chain: 'sui', label: 'USDC', chainLabel: 'Sui', logoId: 'USDC_SUI' },
        { key: 'sui:SUI', asset: 'SUI', chain: 'sui', label: 'SUI', chainLabel: 'Sui', logoId: 'SUI' },
        { key: 'sui:USDT', asset: 'USDT', chain: 'sui', label: 'USDT', chainLabel: 'Sui', logoId: 'USDT' }
      );
    }
    if (profile.rails.stellar.available) {
      opts.push(
        { key: 'stellar:USDC', asset: 'USDC', chain: 'stellar', label: 'USDC', chainLabel: 'Stellar', logoId: 'USDC_STELLAR' },
        { key: 'stellar:XLM', asset: 'XLM', chain: 'stellar', label: 'XLM', chainLabel: 'Stellar', logoId: 'XLM' }
      );
    }
    return opts;
  }, [profile]);

  // Initialize selected settlement option (respecting URL query prefills)
  useEffect(() => {
    if (!settlementOptions.length || selectedSettlementKey) return;
    const preAsset = String(prefillAsset || '').trim().toUpperCase();
    const preChain = String(prefillChain || '').trim().toLowerCase();
    const match =
      settlementOptions.find(
        (o) => (!preAsset || o.asset === preAsset) && (!preChain || o.chain === preChain)
      ) ||
      settlementOptions.find((o) => preAsset && o.asset === preAsset) ||
      settlementOptions[0]!;
    setSelectedSettlementKey(match.key);
    if (!prefillAsset && !prefillChain) {
      setCrossOriginId(match.key);
    }
  }, [settlementOptions, selectedSettlementKey, prefillAsset, prefillChain]);

  // Load invoice if `initialInvoiceId` is in route
  useEffect(() => {
    if (!initialInvoiceId) {
      setLoadingInvoice(false);
      return;
    }
    let cancelled = false;
    setLoadingInvoice(true);
    setInvoiceError(null);
    const base = getBackendBaseUrl();
    fetch(`${base}/api/pay/invoices/${encodeURIComponent(initialInvoiceId)}?refresh=1`, {
      cache: 'no-store',
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json?.ok || !json?.invoice) {
          throw new Error(json?.error || 'Invoice not found.');
        }
        if (!cancelled) {
          const loaded = json.invoice as PaymentInvoiceRecord;
          setInvoice(loaded);
          const inferredNairaAsset: 'sui' | 'stellar' | 'xlm' =
            loaded.nairaOrder?.asset ||
            (loaded.settlementChain === 'stellar'
              ? loaded.asset === 'XLM'
                ? 'xlm'
                : 'stellar'
              : loaded.recipientSuiAddress
                ? 'sui'
                : 'stellar');
          setNairaSettleAsset(inferredNairaAsset);
          const urlParams =
            typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
          if (loaded.nairaOrder || loaded.selectedRail === 'naira') {
            setActiveTab('fiat');
            setCryptoInvoiceMode('direct');
            if (!loaded.nairaOrder && urlParams?.get('kyc') === '1') {
              setNairaKycRequired(true);
            }
          } else if (loaded.crossChainOrder || loaded.selectedRail === 'cross_chain') {
            setActiveTab('crypto');
            setCryptoInvoiceMode('cross_chain');
          } else {
            setActiveTab('crypto');
            setCryptoInvoiceMode('direct');
          }
          setLastCheckedAt(Date.now());
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setInvoiceError(err instanceof Error ? err.message : 'Unable to load invoice.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingInvoice(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialInvoiceId]);

  // Poll invoice status automatically every 4 seconds until paid/expired/cancelled
  const pollInvoiceNow = useCallback(async (invId: string) => {
    const base = getBackendBaseUrl();
    const res = await fetch(`${base}/api/pay/invoices/${encodeURIComponent(invId)}/status`, {
      cache: 'no-store',
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok && json?.invoice) {
      setInvoice(json.invoice as PaymentInvoiceRecord);
      setLastCheckedAt(Date.now());
    }
  }, []);

  useEffect(() => {
    if (
      !invoice ||
      invoice.status === 'paid' ||
      invoice.status === 'expired' ||
      invoice.status === 'cancelled'
    ) {
      return;
    }
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void pollInvoiceNow(invoice.id).catch(() => {});
    }, 4000);
    return () => window.clearInterval(id);
  }, [invoice, pollInvoiceNow]);

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    const num = Number(amountInput);
    if (!Number.isFinite(num) || num <= 0) {
      setInvoiceError('Enter a valid amount greater than 0.');
      return;
    }

    // Pick recipient settlement rail:
    // - In ₦ Naira mode, Linq settles to Sui USDC, Stellar USDC, or Stellar XLM
    const nairaCompatibleSettlement =
      settlementOptions.find(
        (o) =>
          o.key === selectedSettlementKey &&
          ((o.chain === 'sui' && o.asset === 'USDC') ||
            (o.chain === 'stellar' && (o.asset === 'USDC' || o.asset === 'XLM')))
      ) ||
      settlementOptions.find((o) => o.chain === 'sui' && o.asset === 'USDC') ||
      settlementOptions.find((o) => o.chain === 'stellar' && o.asset === 'USDC') ||
      settlementOptions.find((o) => o.chain === 'stellar' && o.asset === 'XLM') ||
      settlementOptions[0];

    const chosen =
      payMode === 'fiat'
        ? nairaCompatibleSettlement
        : settlementOptions.find((o) => o.key === selectedSettlementKey) || settlementOptions[0];
    if (!chosen) {
      setInvoiceError('No active receiving rail found for this user.');
      return;
    }

    const chosenCryptoOrigin =
      CRYPTO_ORIGINS.find((c) => c.id === crossOriginId) || CRYPTO_ORIGINS[0]!;
    const isDirectCryptoMatch =
      payMode === 'crypto' &&
      chosenCryptoOrigin.chain === toNearIntentsChainCodeClient(chosen.chain) &&
      chosenCryptoOrigin.asset === chosen.asset;
    const isCrossChainCrypto = payMode === 'crypto' && !isDirectCryptoMatch;

    const effectiveCrossRefund = crossRefundAddress.trim();
    if (isCrossChainCrypto && effectiveCrossRefund) {
      if (!isValidCrossChainRefundAddress(chosenCryptoOrigin.chain, effectiveCrossRefund)) {
        setInvoiceError(
          `Enter a valid ${getCrossChainRefundFormatHint(chosenCryptoOrigin.chain)} refund address, or leave it blank so NEAR Intents handles refunds automatically.`
        );
        return;
      }
      saveCrossChainRefundAddress(chosenCryptoOrigin.chain, effectiveCrossRefund);
    }

    const inputCurrency =
      payMode === 'fiat'
        ? 'NGN'
        : isCrossChainCrypto
          ? chosenCryptoOrigin.asset
          : chosen.asset;

    setCreating(true);
    setInvoiceError(null);
    setNairaError(null);
    setCrossError(null);
    try {
      const base = getBackendBaseUrl();
      const res = await fetch(`${base}/api/pay/invoices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientUsername: profile.username,
          amount: num,
          inputCurrency,
          asset: chosen.asset,
          settlementChain: chosen.chain,
          selectedRail:
            payMode === 'fiat'
              ? 'naira'
              : isCrossChainCrypto
                ? 'cross_chain'
                : chosen.chain,
          title: titleInput.trim() || undefined,
          memo: memoInput.trim() || undefined,
          payerName: payerNameInput.trim() || undefined,
          expiresInMinutes: expiryMinutes,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok || !json?.invoice) {
        throw new Error(json?.error || 'Could not create invoice.');
      }
      let created = json.invoice as PaymentInvoiceRecord;

      // Immediately attach the sender's selected funding rail so there's zero extra click!
      let needsKycQuery = false;
      if (payMode === 'fiat') {
        const preferredLinqAsset: 'sui' | 'stellar' | 'xlm' =
          created.settlementChain === 'stellar'
            ? created.asset === 'XLM'
              ? 'xlm'
              : 'stellar'
            : created.recipientSuiAddress
              ? 'sui'
              : 'stellar';
        setNairaSettleAsset(preferredLinqAsset);
        const nairaRes = await fetch(
          `${base}/api/pay/invoices/${encodeURIComponent(created.id)}/naira`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              asset: preferredLinqAsset,
              ...(savedLinqCustomerRef ? { customerRef: savedLinqCustomerRef } : {}),
            }),
          }
        ).catch(() => null);
        if (nairaRes) {
          const nJson = await nairaRes.json().catch(() => ({}));
          if (nairaRes.ok && nJson?.ok && nJson?.invoice) {
            created = nJson.invoice as PaymentInvoiceRecord;
          } else if (
            nJson?.code === 'kyc_required' ||
            nairaRes.status === 428 ||
            /unknown\s+customerref|b2b\/customers|nin|kyc/i.test(String(nJson?.error || ''))
          ) {
            needsKycQuery = true;
            setNairaKycRequired(true);
            setNairaError(null);
          } else if (nJson?.error) {
            setNairaError(String(nJson.error));
          }
        }
        setInvoice(created);
        setActiveTab('fiat');
      } else if (isCrossChainCrypto) {
        const xcRes = await fetch(
          `${base}/api/pay/invoices/${encodeURIComponent(created.id)}/cross-chain`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              originAsset: chosenCryptoOrigin.asset,
              originChain: chosenCryptoOrigin.chain,
              ...(effectiveCrossRefund ? { refundAddress: effectiveCrossRefund } : {}),
            }),
          }
        ).catch(() => null);
        if (xcRes) {
          const xJson = await xcRes.json().catch(() => ({}));
          if (xcRes.ok && xJson?.ok && xJson?.invoice) {
            created = xJson.invoice as PaymentInvoiceRecord;
          } else if (xJson?.error) {
            setCrossError(String(xJson.error));
          }
        }
        setInvoice(created);
        setActiveTab('crypto');
        setCryptoInvoiceMode('cross_chain');
      } else {
        setInvoice(created);
        setActiveTab('crypto');
        setCryptoInvoiceMode('direct');
      }

      setLastCheckedAt(Date.now());
      router.replace(
        `/pay/@${profile.username}/${created.id}${needsKycQuery ? '?kyc=1' : ''}`
      );
    } catch (err) {
      setInvoiceError(err instanceof Error ? err.message : 'Failed to create invoice.');
    } finally {
      setCreating(false);
    }
  };

  const handleSwitchDirectRail = async (
    nextChain: PaySettlementChain,
    nextAsset?: PayAssetSymbol
  ) => {
    if (!invoice || switchingRail) return;
    if (
      invoice.settlementChain === nextChain &&
      (!nextAsset || invoice.asset === nextAsset)
    ) {
      return;
    }
    setSwitchingRail(true);
    setRailSwitchError(null);
    setNairaError(null);
    try {
      const base = getBackendBaseUrl();
      const res = await fetch(
        `${base}/api/pay/invoices/${encodeURIComponent(invoice.id)}/rail`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            settlementChain: nextChain,
            ...(nextAsset ? { asset: nextAsset } : {}),
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok || !json?.invoice) {
        throw new Error(json?.error || `Could not switch to ${formatChainName(nextChain)}.`);
      }
      const updated = json.invoice as PaymentInvoiceRecord;
      setInvoice(updated);
      if (updated.settlementChain === 'stellar') {
        setNairaSettleAsset(updated.asset === 'XLM' ? 'xlm' : 'stellar');
      } else if (updated.settlementChain === 'sui') {
        setNairaSettleAsset('sui');
      }
    } catch (err) {
      setRailSwitchError(err instanceof Error ? err.message : 'Could not switch network.');
    } finally {
      setSwitchingRail(false);
    }
  };

  const handleGenerateNaira = async (assetOverride?: 'sui' | 'stellar' | 'xlm') => {
    if (!invoice) return;
    setNairaError(null);

    if (nairaKycRequired) {
      const cleanNin = kycNin.replace(/\D+/g, '');
      const cleanPhoneDigits = kycPhone.replace(/\D+/g, '');
      if (!kycFirstName.trim() || !kycLastName.trim()) {
        setNairaError('Enter your legal first and last name matching your NIN.');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(kycEmail.trim())) {
        setNairaError('Enter a real email address for Linq verification.');
        return;
      }
      if (cleanPhoneDigits.length < 10 || cleanPhoneDigits.length > 15) {
        setNairaError('Enter your phone number (e.g. 08012345678).');
        return;
      }
      if (!/^\d{11}$/.test(cleanNin)) {
        setNairaError('Enter your 11-digit Nigerian National Identification Number (NIN).');
        return;
      }
    }

    setNairaLoading(true);
    try {
      const base = getBackendBaseUrl();
      const targetLinqAsset: 'sui' | 'stellar' | 'xlm' =
        assetOverride ||
        nairaSettleAsset ||
        (invoice.settlementChain === 'stellar'
          ? invoice.asset === 'XLM'
            ? 'xlm'
            : 'stellar'
          : invoice.recipientSuiAddress
            ? 'sui'
            : 'stellar');
      const res = await fetch(`${base}/api/pay/invoices/${encodeURIComponent(invoice.id)}/naira`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: targetLinqAsset,
          ...(savedLinqCustomerRef && !nairaKycRequired
            ? { customerRef: savedLinqCustomerRef }
            : {}),
          ...(nairaKycRequired
            ? {
                firstName: kycFirstName.trim(),
                lastName: kycLastName.trim(),
                email: kycEmail.trim().toLowerCase(),
                phone: kycPhone.trim(),
                nin: kycNin.replace(/\D+/g, ''),
              }
            : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok || !json?.invoice) {
        if (
          json?.code === 'kyc_required' ||
          res.status === 428 ||
          /unknown\s+customerref|b2b\/customers|nin|kyc/i.test(String(json?.error || ''))
        ) {
          setNairaKycRequired(true);
          setNairaError(
            nairaKycRequired
              ? String(json?.error || 'Check your NIN details and try again.')
              : null
          );
          return;
        }
        throw new Error(json?.error || 'Could not generate Naira bank account right now.');
      }
      const nextInvoice = json.invoice as PaymentInvoiceRecord;
      setNairaKycRequired(false);
      setKycNin('');
      if (nextInvoice.nairaOrder?.customerRef) {
        setSavedLinqCustomerRef(nextInvoice.nairaOrder.customerRef);
        try {
          window.localStorage.setItem(
            'iw_linq_customer_ref_v1',
            nextInvoice.nairaOrder.customerRef
          );
        } catch {
          // ignore storage errors
        }
      }
      setNairaSettleAsset(targetLinqAsset);
      setInvoice(nextInvoice);
    } catch (err) {
      setNairaError(err instanceof Error ? err.message : 'Naira checkout unavailable.');
    } finally {
      setNairaLoading(false);
    }
  };

  const handleGenerateCrossChain = async () => {
    if (!invoice) return;
    const chosen = CRYPTO_ORIGINS.find((c) => c.id === crossOriginId) || CRYPTO_ORIGINS[0]!;
    const effectiveRefund = crossRefundAddress.trim();
    if (effectiveRefund) {
      if (!isValidCrossChainRefundAddress(chosen.chain, effectiveRefund)) {
        setCrossError(
          `Enter a valid ${getCrossChainRefundFormatHint(chosen.chain)} refund address, or leave it blank so NEAR Intents handles refunds automatically.`
        );
        return;
      }
      saveCrossChainRefundAddress(chosen.chain, effectiveRefund);
    }
    setCrossLoading(true);
    setCrossError(null);
    try {
      const base = getBackendBaseUrl();
      const res = await fetch(
        `${base}/api/pay/invoices/${encodeURIComponent(invoice.id)}/cross-chain`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            originAsset: chosen.asset,
            originChain: chosen.chain,
            ...(effectiveRefund ? { refundAddress: effectiveRefund } : {}),
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok || !json?.invoice) {
        throw new Error(json?.error || 'Could not quote cross-chain deposit address.');
      }
      setInvoice(json.invoice as PaymentInvoiceRecord);
    } catch (err) {
      setCrossError(err instanceof Error ? err.message : 'Cross-chain quote failed.');
    } finally {
      setCrossLoading(false);
    }
  };

  const handleManualCheck = async () => {
    if (!invoice || checkingNow) return;
    setCheckingNow(true);
    try {
      await pollInvoiceNow(invoice.id);
    } finally {
      setCheckingNow(false);
    }
  };

  const handleCancelInvoice = async () => {
    if (!invoice || cancelling) return;
    setCancelling(true);
    try {
      const base = getBackendBaseUrl();
      const res = await backendFetch(
        `${base}/api/pay/invoices/${encodeURIComponent(invoice.id)}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok && json?.invoice) {
        setInvoice(json.invoice as PaymentInvoiceRecord);
      }
    } finally {
      setCancelling(false);
    }
  };

  const shareUrl = useMemo(() => {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://iwallet.finance';
    if (invoice) return `${origin}/pay/@${invoice.recipientUsername}/${invoice.id}`;
    return `${origin}/pay/@${username}`;
  }, [invoice, username]);

  const directQrData = useMemo(() => {
    if (!invoice) return '';
    if (invoice.settlementChain === 'stellar') {
      const qs = new URLSearchParams({
        destination: invoice.recipientAddress,
        amount: String(invoice.amount),
        memo: invoice.code,
        memo_type: 'MEMO_TEXT',
      });
      return `web+stellar:pay?${qs.toString()}`;
    }
    if (invoice.settlementChain === 'solana' && invoice.asset === 'SOL') {
      return `solana:${invoice.recipientAddress}?amount=${invoice.amount}`;
    }
    if (invoice.settlementChain === 'cardano' && invoice.asset === 'ADA') {
      return `web+cardano:${invoice.recipientAddress}?amount=${invoice.amount}`;
    }
    return invoice.recipientAddress;
  }, [invoice]);

  const availableCrossChainOrigins = useMemo(() => {
    if (!invoice) return CRYPTO_ORIGINS;
    const destNiChain = toNearIntentsChainCodeClient(invoice.settlementChain);
    return CRYPTO_ORIGINS.filter(
      (c) => !(c.chain === destNiChain && c.asset === invoice.asset)
    );
  }, [invoice]);

  useEffect(() => {
    if (
      invoice &&
      cryptoInvoiceMode === 'cross_chain' &&
      !availableCrossChainOrigins.some((o) => o.id === crossOriginId) &&
      availableCrossChainOrigins[0]
    ) {
      setCrossOriginId(availableCrossChainOrigins[0].id);
    }
  }, [invoice, cryptoInvoiceMode, availableCrossChainOrigins, crossOriginId]);

  useEffect(() => {
    const chosen =
      CRYPTO_ORIGINS.find((c) => c.id === crossOriginId) || CRYPTO_ORIGINS[0]!;
    setCrossRefundAddress((prev) => {
      if (prev.trim() && isValidCrossChainRefundAddress(chosen.chain, prev)) {
        return prev;
      }
      const saved = readSavedCrossChainRefundAddress(chosen.chain);
      if (saved) return saved;
      if (isOwnerSession && profile) {
        const ownerCandidates: Partial<Record<string, string | null | undefined>> = {
          sui: profile.rails.sui?.address,
          stellar: profile.rails.stellar?.ownerAddress,
          sol: profile.rails.solana?.address,
          cardano: profile.rails.cardano?.address,
          bsc: profile.rails.bnb?.address,
          base: profile.rails.base?.address,
          pol: profile.rails.polygon?.address,
          arb: profile.rails.arbitrum?.address,
          eth:
            profile.rails.base?.address ||
            profile.rails.bnb?.address ||
            profile.rails.polygon?.address ||
            profile.rails.arbitrum?.address,
        };
        const cand = String(ownerCandidates[chosen.chain] || '').trim();
        if (cand && isValidCrossChainRefundAddress(chosen.chain, cand)) {
          return cand;
        }
      }
      if (chosen.chain === 'sui') {
        const sess = getStoredGoogleSession();
        const sessSui = String(sess?.iwalletIdentityId || sess?.passkeyAddress || '').trim();
        if (sessSui && isValidCrossChainRefundAddress('sui', sessSui)) return sessSui;
      }
      return '';
    });
  }, [crossOriginId, isOwnerSession, profile]);

  const activeSettlementOpt =
    settlementOptions.find((o) => o.key === selectedSettlementKey) || settlementOptions[0] || null;

  return (
    <div className="iwp-root">
      <style>{`
        .iwp-root,
        .iwp-root *,
        .iwp-root *::before,
        .iwp-root *::after {
          box-sizing: border-box;
        }
        .iwp-root {
          --iwp-bg: var(--hig-bg-grouped, #000000);
          --iwp-surface: var(--hig-surface, #1c1c1e);
          --iwp-surface-2: var(--hig-surface-secondary, #2c2c2e);
          --iwp-fill: var(--hig-fill-secondary, rgba(118, 118, 128, 0.24));
          --iwp-fill-soft: var(--hig-fill-tertiary, rgba(118, 118, 128, 0.16));
          --iwp-border: var(--hig-separator, rgba(84, 84, 88, 0.48));
          --iwp-border-hi: var(--hig-separator-opaque, #38383a);
          --iwp-text: var(--hig-label, #f5f5f7);
          --iwp-muted: var(--hig-label-secondary, #a1a1a6);
          --iwp-subtle: var(--hig-label-tertiary, #8e8e93);
          --iwp-accent: var(--hig-tint, #fb3401);
          --iwp-accent-soft: var(--hig-tint-soft, rgba(251, 52, 1, 0.16));
          --iwp-ngn: var(--hig-green, #30d158);
          --iwp-ngn-soft: var(--hig-green-soft, rgba(48, 209, 88, 0.15));
          --iwp-ngn-border: var(--hig-green-border, rgba(48, 209, 88, 0.36));
          --iwp-warn: var(--hig-orange, #ff9f0a);
          --iwp-red: var(--hig-red, #ff453a);

          min-height: 100dvh;
          display: flex;
          flex-direction: column;
          background: var(--iwp-bg);
          color: var(--iwp-text);
          font-family: var(--iw-font-sans);
          -webkit-font-smoothing: antialiased;
          font-variant-numeric: tabular-nums;
          padding-bottom: calc(clamp(4px, 0.8dvh, 12px) + env(safe-area-inset-bottom, 0px));
        }

        .iwp-header {
          width: 100%;
          max-width: 720px;
          margin: 0 auto;
          padding: calc(clamp(6px, 1.2dvh, 14px) + env(safe-area-inset-top, 0px)) 20px clamp(2px, 0.4dvh, 6px);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-shrink: 0;
        }
        .iwp-brand {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-height: 34px;
          text-decoration: none;
          color: var(--iwp-text);
          font-size: 15.5px;
          font-weight: 600;
          letter-spacing: -0.02em;
        }
        .iwp-share-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          min-height: 32px;
          padding: 0 13px;
          border-radius: var(--hig-radius-pill, 9999px);
          border: 1px solid var(--iwp-border);
          background: var(--iwp-surface);
          color: var(--iwp-text);
          font-family: var(--iw-font-sans);
          font-size: 12.5px;
          font-weight: 550;
          box-shadow: var(--hig-shadow-sm);
          cursor: pointer;
          transition: transform 0.14s var(--hig-ease), border-color 0.16s ease, color 0.16s ease;
        }
        .iwp-share-btn:hover {
          border-color: var(--iwp-accent);
          color: var(--iwp-accent);
        }
        .iwp-share-btn:active {
          transform: scale(0.97);
        }

        .iwp-shell {
          flex: 1;
          width: 100%;
          max-width: 720px;
          margin: 0 auto;
          padding: clamp(4px, 0.9dvh, 12px) 20px clamp(6px, 1dvh, 14px);
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: clamp(8px, 1.2dvh, 14px);
        }

        /* Apple HIG Centered Sheet Card (height-responsive, zero Y-overflow on desktop) */
        .iwp-card {
          background: var(--iwp-surface);
          border: 1px solid var(--iwp-border);
          border-radius: 22px;
          box-shadow: var(--hig-shadow-sheet);
          padding: clamp(13px, 2dvh, 20px) clamp(16px, 2.4vw, 24px);
        }
        .iwp-recipient-card {
          padding: clamp(9px, 1.4dvh, 14px) clamp(16px, 2.2vw, 20px);
        }

        .iwp-recipient-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px;
        }
        .iwp-avatar {
          width: clamp(34px, 4.6dvh, 42px);
          height: clamp(34px, 4.6dvh, 42px);
          border-radius: 9999px;
          background: var(--iwp-accent-soft);
          border: 1px solid var(--hig-tint-border);
          color: var(--iwp-accent);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
          font-size: 14px;
          flex-shrink: 0;
        }
        .iwp-handle {
          font-size: clamp(17px, 2.3dvh, 20px);
          font-weight: 650;
          letter-spacing: -0.025em;
          margin: 0;
          line-height: 1.15;
        }
        .iwp-domain {
          font-size: 12.5px;
          color: var(--iwp-muted);
          display: inline-flex;
          align-items: center;
          gap: 6px;
          margin-top: 2px;
        }
        .iwp-verified-dot {
          width: 7.5px;
          height: 7.5px;
          border-radius: 9999px;
          background: var(--iwp-ngn);
          display: inline-block;
        }

        .iwp-pill-row {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }
        .iwp-pill {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 10px;
          border-radius: 9999px;
          background: var(--iwp-fill-soft);
          font-size: 12px;
          font-weight: 550;
          color: var(--iwp-muted);
        }
        .iwp-pill[data-tone="ngn"] {
          background: var(--iwp-ngn-soft);
          color: var(--iwp-ngn);
        }

        .iwp-label {
          display: block;
          font-size: 12px;
          font-weight: 600;
          letter-spacing: -0.005em;
          color: var(--iwp-muted);
          margin-bottom: 6px;
        }
        .iwp-amount-wrap {
          display: flex;
          align-items: center;
          gap: 10px;
          border: 1px solid var(--iwp-border);
          border-radius: 14px;
          padding: clamp(5px, 1dvh, 8px) 16px;
          min-height: clamp(46px, 6.4dvh, 56px);
          background: var(--iwp-surface-2);
          transition: border-color 0.16s ease, box-shadow 0.16s ease;
        }
        .iwp-amount-wrap:focus-within {
          border-color: var(--iwp-accent);
          box-shadow: 0 0 0 3.5px rgba(251, 52, 1, 0.22);
        }
        .iwp-amount-input {
          flex: 1;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          color: var(--iwp-text);
          font-family: var(--iw-font-sans);
          font-variant-numeric: tabular-nums;
          font-size: clamp(22px, 3.2dvh, 28px);
          font-weight: 650;
          letter-spacing: -0.03em;
          -moz-appearance: textfield;
          appearance: textfield;
        }
        .iwp-amount-input::-webkit-outer-spin-button,
        .iwp-amount-input::-webkit-inner-spin-button {
          -webkit-appearance: none;
          margin: 0;
        }
        .iwp-amount-input:focus-visible {
          box-shadow: none;
        }
        .iwp-input {
          width: 100%;
          min-width: 0;
          min-height: 42px;
          border: 1px solid var(--iwp-border);
          border-radius: 12px;
          padding: 9px 13px;
          background: var(--iwp-surface-2);
          color: var(--iwp-text);
          font-family: inherit;
          font-size: 14px;
          outline: none;
          transition: border-color 0.16s ease, box-shadow 0.16s ease;
        }
        .iwp-input:focus {
          border-color: var(--iwp-accent);
        }

        .iwp-chip-grid {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
        }
        .iwp-asset-btn {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          min-height: 38px;
          padding: 5px 13px;
          border-radius: 9999px;
          border: 1px solid transparent;
          background: var(--iwp-fill-soft);
          color: var(--iwp-text);
          font-size: 13px;
          font-weight: 550;
          cursor: pointer;
          transition: transform 0.14s var(--hig-ease), border-color 0.16s ease, background 0.16s ease;
        }
        .iwp-asset-btn:hover {
          background: var(--iwp-fill);
        }
        .iwp-asset-btn:active {
          transform: scale(0.97);
        }
        .iwp-asset-btn[data-active="true"] {
          border-color: var(--hig-tint-border);
          background: var(--iwp-accent-soft);
          font-weight: 600;
        }

        .iwp-preset-btn {
          min-height: 30px;
          padding: 4px 11px;
          border-radius: 9999px;
          border: none;
          background: var(--iwp-fill-soft);
          color: var(--iwp-muted);
          font-size: 12.5px;
          font-weight: 550;
          cursor: pointer;
          transition: transform 0.12s var(--hig-ease), background 0.14s ease, color 0.14s ease;
        }
        .iwp-preset-btn:hover {
          background: var(--iwp-fill);
          color: var(--iwp-text);
        }
        .iwp-preset-btn:active {
          transform: scale(0.96);
        }

        .iwp-btn-primary {
          width: 100%;
          min-height: clamp(42px, 5.4dvh, 46px);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          padding: 0 22px;
          border-radius: var(--hig-radius-pill, 9999px);
          border: none;
          background: var(--iwp-accent);
          color: #ffffff;
          font-size: 14.5px;
          font-weight: 600;
          letter-spacing: -0.012em;
          box-shadow: 0 4px 16px rgba(251, 52, 1, 0.24);
          cursor: pointer;
          text-decoration: none;
          transition: transform 0.14s var(--hig-ease), filter 0.16s ease, opacity 0.16s ease;
        }
        .iwp-btn-primary:hover:not(:disabled) {
          filter: brightness(1.06);
        }
        .iwp-btn-primary:active:not(:disabled) {
          transform: scale(0.98);
        }
        .iwp-btn-primary:disabled {
          opacity: 0.52;
          cursor: not-allowed;
        }
        .iwp-btn-ghost {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          min-height: 36px;
          padding: 0 15px;
          border-radius: 9999px;
          border: 1px solid var(--iwp-border);
          background: var(--iwp-fill-soft);
          color: var(--iwp-text);
          font-size: 13px;
          font-weight: 550;
          cursor: pointer;
          text-decoration: none;
          transition: transform 0.14s var(--hig-ease), background 0.15s ease;
        }
        .iwp-btn-ghost:hover {
          background: var(--iwp-fill);
        }
        .iwp-btn-ghost:active {
          transform: scale(0.97);
        }

        /* Native Apple HIG Sliding Pill Switch (single-row on ALL screens, never wraps) */
        .iwp-tabs {
          position: relative;
          display: grid;
          grid-template-columns: repeat(var(--tab-count, 4), minmax(0, 1fr));
          gap: 0;
          padding: 3px;
          border-radius: 9999px;
          background: var(--iwp-fill);
          margin-bottom: clamp(8px, 1.4dvh, 14px);
          user-select: none;
          -webkit-tap-highlight-color: transparent;
        }
        .iwp-tabs-thumb {
          position: absolute;
          top: 3px;
          bottom: 3px;
          left: 3px;
          width: calc((100% - 6px) / var(--tab-count, 4));
          border-radius: 9999px;
          background: var(--iwp-surface);
          box-shadow: 0 1px 4px rgba(0, 0, 0, 0.14), 0 0.5px 1px rgba(0, 0, 0, 0.08);
          transform: translateX(calc(var(--tab-index, 0) * 100%));
          transition: transform 260ms cubic-bezier(0.32, 0.72, 0, 1);
          pointer-events: none;
          z-index: 0;
        }
        .iwp-tab {
          position: relative;
          z-index: 1;
          min-height: clamp(34px, 4.4dvh, 38px);
          padding: 0 6px;
          border-radius: 9999px;
          border: none;
          background: transparent;
          color: var(--iwp-muted);
          font-size: 12.5px;
          font-weight: 600;
          letter-spacing: -0.012em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          transition: color 180ms ease;
        }
        .iwp-tab:hover {
          color: var(--iwp-text);
        }
        .iwp-tab[data-active="true"] {
          color: var(--iwp-text);
        }
        .iwp-tab[data-tone="ngn"][data-active="true"] {
          color: var(--iwp-ngn);
        }
        /* Mobile-only iOS Pop-up Picker Row (replaces horizontal sliding switch on <= 600px) */
        .iwp-mobile-picker {
          display: none;
          position: relative;
          margin-bottom: 12px;
        }
        .iwp-picker-trigger {
          width: 100%;
          min-height: 46px;
          padding: 0 14px;
          border-radius: 13px;
          border: 1px solid var(--iwp-border);
          background: var(--iwp-surface-2);
          color: var(--iwp-text);
          font-family: inherit;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          cursor: pointer;
          -webkit-tap-highlight-color: transparent;
          transition: border-color 150ms ease, background 150ms ease, transform 120ms var(--hig-ease);
        }
        .iwp-picker-trigger[aria-expanded="true"] {
          border-color: var(--iwp-accent);
          background: var(--iwp-surface);
        }
        .iwp-picker-trigger:active {
          transform: scale(0.99);
        }
        .iwp-picker-key {
          font-size: 13px;
          font-weight: 520;
          color: var(--iwp-muted);
        }
        .iwp-picker-val {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 14px;
          font-weight: 640;
          color: var(--iwp-text);
          letter-spacing: -0.012em;
        }
        .iwp-picker-val[data-tone="ngn"] {
          color: var(--iwp-ngn);
        }
        .iwp-picker-menu {
          position: absolute;
          top: calc(100% + 6px);
          left: 0;
          right: 0;
          z-index: 40;
          border-radius: 16px;
          background: var(--iwp-surface);
          border: 1px solid var(--iwp-border);
          box-shadow: 0 18px 44px rgba(0, 0, 0, 0.24), 0 3px 10px rgba(0, 0, 0, 0.1);
          backdrop-filter: blur(26px) saturate(180%);
          -webkit-backdrop-filter: blur(26px) saturate(180%);
          overflow: hidden;
          transform-origin: top center;
          animation: iwpMenuPop 170ms cubic-bezier(0.32, 0.72, 0, 1);
        }
        @keyframes iwpMenuPop {
          from {
            opacity: 0;
            transform: translateY(-4px) scale(0.98);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        .iwp-picker-item {
          width: 100%;
          min-height: 50px;
          padding: 9px 14px;
          border: none;
          border-bottom: 1px solid var(--iwp-border);
          background: transparent;
          color: var(--iwp-text);
          font-family: inherit;
          text-align: left;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          cursor: pointer;
          transition: background 120ms ease;
        }
        .iwp-picker-item:last-child {
          border-bottom: none;
        }
        .iwp-picker-item:active,
        .iwp-picker-item[data-active="true"] {
          background: var(--iwp-fill-soft);
        }
        .iwp-picker-item-title {
          font-size: 14px;
          font-weight: 600;
          color: var(--iwp-text);
          line-height: 1.25;
        }
        .iwp-picker-item[data-tone="ngn"][data-active="true"] .iwp-picker-item-title {
          color: var(--iwp-ngn);
        }
        .iwp-picker-item-sub {
          font-size: 12px;
          color: var(--iwp-muted);
          margin-top: 1px;
          line-height: 1.25;
        }

        /* Apple Inset-Grouped List (fluid viewport-height responsive, zero Y-overflow) */
        .iwp-kv-list {
          display: flex;
          flex-direction: column;
          border-radius: 14px;
          background: var(--iwp-surface-2);
          border: 1px solid var(--iwp-border);
          overflow: hidden;
        }
        .iwp-kv {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          min-height: clamp(38px, 5.2dvh, 48px);
          padding: clamp(7px, 1.1dvh, 11px) 15px;
          border-bottom: 1px solid var(--iwp-border);
        }
        .iwp-kv:last-child {
          border-bottom: none;
        }
        .iwp-kv-pair {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          border-bottom: 1px solid var(--iwp-border);
        }
        .iwp-kv-pair:last-child {
          border-bottom: none;
        }
        .iwp-kv-cell {
          padding: clamp(7px, 1.1dvh, 11px) 15px;
          min-width: 0;
        }
        .iwp-kv-cell-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .iwp-kv-cell + .iwp-kv-cell {
          border-left: 1px solid var(--iwp-border);
        }
        .iwp-kv-label {
          font-size: 12px;
          font-weight: 520;
          color: var(--iwp-muted);
          line-height: 1.25;
        }
        .iwp-kv-val {
          font-family: var(--iw-font-mono);
          font-size: 13.5px;
          font-weight: 600;
          color: var(--iwp-text);
          word-break: break-word;
          margin-top: 3px;
          line-height: 1.3;
        }
        .iwp-copy-mini {
          min-height: 32px;
          padding: 0 13px;
          border-radius: 9999px;
          border: 1px solid var(--iwp-border);
          background: var(--iwp-surface);
          color: var(--iwp-text);
          font-size: 12px;
          font-weight: 600;
          box-shadow: var(--hig-shadow-sm);
          cursor: pointer;
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          transition: transform 0.12s var(--hig-ease), color 0.14s ease, border-color 0.14s ease;
        }
        .iwp-copy-mini:hover {
          border-color: var(--iwp-accent);
          color: var(--iwp-accent);
        }
        .iwp-copy-mini:active {
          transform: scale(0.95);
        }

        .iwp-pulse-dot {
          width: 7px;
          height: 7px;
          border-radius: 9999px;
          background: var(--iwp-ngn);
          display: inline-block;
          animation: iwpPulse 1.8s ease-in-out infinite;
        }
        @keyframes iwpPulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.35; transform: scale(0.85); }
        }

        .iwp-qr-box {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          padding: 12px;
          border-radius: 14px;
          border: 1px solid var(--iwp-border);
          background: var(--iwp-surface-2);
          margin-bottom: 10px;
        }
        .iwp-qr-img {
          border-radius: 12px;
          background: #ffffff;
          padding: 8px;
          box-shadow: var(--hig-shadow-sm);
          display: block;
        }

        .iwp-grid-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 8px;
        }
        /* Apple HIG Inset-Grouped KYC Form (persistent labels, >=44pt targets, zero scroll) */
        .iwp-kyc-head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 6px;
          margin-bottom: 6px;
        }
        .iwp-kyc-title {
          font-size: 13px;
          font-weight: 650;
          color: var(--iwp-text);
          letter-spacing: -0.01em;
        }
        .iwp-kyc-sub {
          font-size: 12px;
          color: var(--iwp-muted);
        }
        .iwp-kyc-group {
          border-radius: 14px;
          background: var(--iwp-surface-2);
          border: 1px solid var(--iwp-border);
          overflow: hidden;
        }
        .iwp-kyc-row-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          border-bottom: 1px solid var(--iwp-border);
        }
        .iwp-kyc-cell {
          display: flex;
          flex-direction: column;
          justify-content: center;
          min-width: 0;
          min-height: clamp(44px, 5.8dvh, 52px);
          padding: clamp(5px, 0.8dvh, 8px) 14px;
          background: transparent;
          transition: background 0.14s ease, box-shadow 0.14s ease;
        }
        .iwp-kyc-row-2 .iwp-kyc-cell + .iwp-kyc-cell {
          border-left: 1px solid var(--iwp-border);
        }
        .iwp-kyc-cell:focus-within {
          background: var(--iwp-surface);
          box-shadow: inset 0 0 0 1.5px var(--iwp-accent);
        }
        .iwp-kyc-label-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 2px;
        }
        .iwp-kyc-label {
          font-size: 12px;
          font-weight: 560;
          color: var(--iwp-muted);
          line-height: 1.2;
          cursor: text;
        }
        .iwp-kyc-input {
          width: 100%;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          color: var(--iwp-text);
          font-family: inherit;
          font-size: 14px;
          font-weight: 520;
          line-height: 1.3;
          padding: 1px 0;
        }
        .iwp-kyc-input::placeholder {
          color: var(--iwp-subtle);
          font-weight: 420;
        }
        .iwp-kyc-input:focus-visible {
          box-shadow: none;
        }
        .iwp-error {
          padding: 9px 12px;
          border-radius: 11px;
          border: 1px solid rgba(255, 69, 58, 0.36);
          background: rgba(255, 69, 58, 0.1);
          color: var(--iwp-red);
          font-size: 12.5px;
          line-height: 1.42;
        }

        .iwp-invoice-card {
          display: flex;
          flex-direction: column;
          gap: clamp(9px, 1.4dvh, 14px);
        }
        .iwp-create-card {
          display: flex;
          flex-direction: column;
          gap: clamp(10px, 1.5dvh, 15px);
        }
        .iwp-footnote {
          text-align: center;
          font-size: 12px;
          color: var(--iwp-subtle);
          margin-top: clamp(0px, 0.5dvh, 6px);
        }
        @media (min-width: 601px) and (max-height: 760px) {
          .iwp-root {
            padding-bottom: 4px;
          }
          .iwp-header {
            padding: 6px 20px 2px;
          }
          .iwp-shell {
            padding: 4px 20px 6px;
            gap: 8px;
          }
          .iwp-card {
            padding: 12px 20px;
            border-radius: 18px;
          }
          .iwp-recipient-card {
            padding: 8px 18px;
          }
          .iwp-kv-cell,
          .iwp-kv {
            padding: 7px 14px;
          }
          .iwp-kyc-cell {
            min-height: 44px;
            padding: 4px 12px 5px;
          }
          .iwp-qr-box {
            padding: 8px;
            gap: 5px;
          }
          .iwp-qr-img {
            width: 112px;
            height: 112px;
          }
        }

        @media (max-width: 600px) {
          .iwp-tabs {
            display: none;
          }
          .iwp-mobile-picker {
            display: block;
          }
          .iwp-input {
            min-height: 44px;
            font-size: 16px;
          }
          .iwp-btn-ghost {
            min-height: 44px;
          }
          .iwp-copy-mini {
            min-height: 36px;
          }
          .iwp-grid-2,
          .iwp-kv-pair,
          .iwp-kyc-row-2 {
            grid-template-columns: 1fr;
          }
          .iwp-kv-cell + .iwp-kv-cell,
          .iwp-kyc-row-2 .iwp-kyc-cell + .iwp-kyc-cell {
            border-left: none;
            border-top: 1px solid var(--iwp-border);
          }
          .iwp-kyc-cell {
            min-height: 56px;
          }
          .iwp-kyc-input {
            font-size: 16px;
          }
          .iwp-card {
            padding: 16px;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .iwp-pulse-dot,
          .iwp-picker-menu {
            animation: none;
          }
          .iwp-root button,
          .iwp-root a,
          .iwp-kyc-cell,
          .iwp-tabs-thumb {
            transition: none !important;
          }
        }
        @media print {
          .iwp-header,
          .iwp-no-print {
            display: none !important;
          }
          .iwp-root {
            background: #ffffff !important;
            color: #000000 !important;
          }
        }
      `}</style>

      <header className="iwp-header">
        <Link href="/" className="iwp-brand">
          <IWalletLogo variant="mark" size={18} title="iWallet" />
          <span>iWallet Pay</span>
        </Link>
        <button
          type="button"
          className="iwp-share-btn"
          onClick={() => copyText('share', shareUrl)}
        >
          {copiedKey === 'share'
            ? 'Copied Link ✓'
            : invoice
              ? 'Copy Invoice Link'
              : `Copy /pay/@${username}`}
        </button>
      </header>

      <main className="iwp-shell">
        {loadingProfile || loadingInvoice ? (
          <div className="iwp-card" style={{ textAlign: 'center', padding: '44px 22px' }}>
            <div
              style={{
                fontFamily: 'var(--iw-font-mono)',
                fontSize: 12.5,
                color: 'var(--iwp-muted)',
              }}
            >
              Verifying @{username || '…'} on-chain…
            </div>
          </div>
        ) : profileError || !profile ? (
          <div className="iwp-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 650 }}>
              {profileErrorKind === 'network'
                ? 'Unable to reach iWallet Pay'
                : 'Payment link not found'}
            </h1>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--iwp-muted)', lineHeight: 1.6 }}>
              {profileError || `We couldn't find a verified iWallet handle for @${username}.`}
            </p>
            {profileErrorKind === 'network' && (
              <div>
                <button
                  type="button"
                  className="iwp-btn-primary"
                  style={{ width: 'auto', padding: '0 20px' }}
                  onClick={() => setProfileReloadNonce((n) => n + 1)}
                >
                  Try Again
                </button>
              </div>
            )}
            <div>
              <Link href="/" className="iwp-btn-ghost">
                ← Back to iWallet
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Verified Recipient Header */}
            <section className="iwp-card iwp-recipient-card">
              <div className="iwp-recipient-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div className="iwp-avatar" aria-hidden="true">
                    {profile.username.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <h1 className="iwp-handle">{profile.handle}</h1>
                    <div className="iwp-domain">
                      <span className="iwp-verified-dot" />
                      <span>{profile.domain}</span>
                      <span>·</span>
                      <span>Verified On-Chain</span>
                    </div>
                  </div>
                </div>

                <div className="iwp-pill-row">
                  {profile.rails.naira.available && (
                    <span className="iwp-pill" data-tone="ngn">
                      Fiat
                    </span>
                  )}
                  {(profile.rails.sui.available ||
                    profile.rails.stellar.available ||
                    profile.rails.crossChain.available) && (
                    <span className="iwp-pill">Crypto</span>
                  )}
                </div>
              </div>
            </section>

            {/* STATE A: Sender-First Payment Form (2 clean tabs: Fiat | Crypto) */}
            {!invoice ? (() => {
              const selectedOrigin =
                CRYPTO_ORIGINS.find((c) => c.id === crossOriginId) || CRYPTO_ORIGINS[0]!;
              const nairaSettleOpts = settlementOptions.filter(
                (o) =>
                  (o.chain === 'sui' && o.asset === 'USDC') ||
                  (o.chain === 'stellar' && (o.asset === 'USDC' || o.asset === 'XLM'))
              );
              const effectiveSettleOpt =
                payMode === 'fiat'
                  ? nairaSettleOpts.find((o) => o.key === selectedSettlementKey) ||
                    nairaSettleOpts[0] ||
                    activeSettlementOpt
                  : activeSettlementOpt;

              const isDirectCryptoMatch =
                payMode === 'crypto' &&
                Boolean(effectiveSettleOpt) &&
                selectedOrigin.chain === toNearIntentsChainCodeClient(effectiveSettleOpt!.chain) &&
                selectedOrigin.asset === effectiveSettleOpt!.asset;

              const activeInputSymbol =
                payMode === 'fiat' ? 'NGN' : selectedOrigin.asset;

              const parsedAmt = Number(amountInput);
              const settleAsset = effectiveSettleOpt?.asset || 'USDC';
              const settleUsdPrice =
                settleAsset === 'USDC' || settleAsset === 'USDT'
                  ? 1
                  : Number(rates.usdPrices[settleAsset] || 1);

              let estimatedUsd: number | null = null;
              let estimatedSettleAmount: number | null = null;
              if (Number.isFinite(parsedAmt) && parsedAmt > 0) {
                if (payMode === 'fiat') {
                  estimatedUsd = parsedAmt / (rates.ngnPerUsd || 1550);
                  estimatedSettleAmount = estimatedUsd / settleUsdPrice;
                } else if (isDirectCryptoMatch) {
                  estimatedSettleAmount = parsedAmt;
                  estimatedUsd = parsedAmt * settleUsdPrice;
                } else {
                  const originPx = Number(rates.usdPrices[selectedOrigin.asset] || 1);
                  estimatedUsd = parsedAmt * originPx;
                  estimatedSettleAmount = estimatedUsd / settleUsdPrice;
                }
              }

              const activePresets = getPresetsForCurrency(activeInputSymbol);
              const previewPlatformFee =
                estimatedUsd !== null && estimatedUsd > 0
                  ? computeProgressivePlatformFee({
                      notionalUsd: estimatedUsd,
                      ngnPerUsd: rates.ngnPerUsd || 1550,
                      schedule: rates.platformFeeSchedule,
                    })
                  : null;

              const handleSelectPayMode = (nextMode: 'fiat' | 'crypto') => {
                setPayMode(nextMode);
                setInvoiceError(null);
                if (nextMode === 'fiat') {
                  setAmountInput('25000');
                } else {
                  const nextPresets = getPresetsForCurrency(selectedOrigin.asset);
                  setAmountInput(nextPresets[1]?.value || '25');
                }
              };

              return (
              <form
                className="iwp-card iwp-create-card"
                onSubmit={handleCreateInvoice}
              >
                {/* Desktop: Apple HIG Sliding Pill Switch · Mobile: iOS Pop-up Picker Row */}
                <div>
                  <span className="iwp-label">Pay with</span>
                  {(() => {
                    const modeOptions: Array<{
                      id: 'fiat' | 'crypto';
                      label: string;
                      sub: string;
                      tone?: 'ngn';
                    }> = [
                      ...(profile.rails.naira.available
                        ? [
                            {
                              id: 'fiat' as const,
                              label: 'Fiat',
                              sub: 'Pay in ₦ Naira from any Nigerian bank',
                              tone: 'ngn' as const,
                            },
                          ]
                        : []),
                      {
                        id: 'crypto',
                        label: 'Crypto',
                        sub: 'Sui, Stellar, ETH, BTC, BNB, SOL, ADA & USDC',
                      },
                    ];
                    const modeIdx = Math.max(
                      0,
                      modeOptions.findIndex((m) => m.id === payMode)
                    );
                    const activeModeOpt = modeOptions[modeIdx] || modeOptions[0]!;
                    const isModeMenuOpen = mobilePickerOpen === 'pay_mode';

                    return (
                      <>
                        {/* Desktop Sliding Pill Switch */}
                        <div
                          className="iwp-tabs"
                          role="tablist"
                          aria-label="Choose how you want to pay"
                          style={
                            {
                              marginBottom: 0,
                              '--tab-count': modeOptions.length,
                              '--tab-index': modeIdx,
                            } as React.CSSProperties
                          }
                        >
                          <span className="iwp-tabs-thumb" aria-hidden="true" />
                          {modeOptions.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              role="tab"
                              aria-selected={payMode === opt.id}
                              className="iwp-tab"
                              data-tone={opt.tone}
                              data-active={payMode === opt.id ? 'true' : 'false'}
                              onClick={() => handleSelectPayMode(opt.id)}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        {/* Mobile iOS Pop-up Menu Picker */}
                        <div
                          className="iwp-mobile-picker"
                          style={{ marginBottom: 0 }}
                          ref={isModeMenuOpen ? mobilePickerRef : undefined}
                        >
                          <button
                            type="button"
                            className="iwp-picker-trigger"
                            aria-haspopup="listbox"
                            aria-expanded={isModeMenuOpen}
                            onClick={() =>
                              setMobilePickerOpen((cur) => (cur === 'pay_mode' ? null : 'pay_mode'))
                            }
                          >
                            <span className="iwp-picker-key">Method</span>
                            <span className="iwp-picker-val" data-tone={activeModeOpt.tone}>
                              <span>{activeModeOpt.label}</span>
                              <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.3"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                                style={{ opacity: 0.72 }}
                              >
                                <path d="m7 15 5 5 5-5" />
                                <path d="m7 9 5-5 5 5" />
                              </svg>
                            </span>
                          </button>

                          {isModeMenuOpen && (
                            <div className="iwp-picker-menu" role="listbox" aria-label="Choose how you want to pay">
                              {modeOptions.map((opt) => {
                                const selected = payMode === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    className="iwp-picker-item"
                                    data-tone={opt.tone}
                                    data-active={selected ? 'true' : 'false'}
                                    onClick={() => {
                                      handleSelectPayMode(opt.id);
                                      setMobilePickerOpen(null);
                                    }}
                                  >
                                    <div>
                                      <div className="iwp-picker-item-title">{opt.label}</div>
                                      <div className="iwp-picker-item-sub">{opt.sub}</div>
                                    </div>
                                    {selected && (
                                      <svg
                                        width="16"
                                        height="16"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke={opt.tone === 'ngn' ? 'var(--iwp-ngn)' : 'var(--iwp-accent)'}
                                        strokeWidth="2.6"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                      >
                                        <polyline points="20 6 9 17 4 12" />
                                      </svg>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Sender Amount Input (in ₦ NGN for Fiat, or chosen Crypto token) */}
                <div>
                  <span className="iwp-label">
                    {payMode === 'fiat'
                      ? 'Amount in Naira (₦)'
                      : `Amount in ${selectedOrigin.asset} (${selectedOrigin.shortChain})`}
                  </span>
                  <div className="iwp-amount-wrap">
                    {payMode === 'fiat' && (
                      <span
                        style={{
                          fontSize: 26,
                          fontWeight: 650,
                          color: 'var(--iwp-ngn)',
                          letterSpacing: '-0.02em',
                        }}
                      >
                        ₦
                      </span>
                    )}
                    <input
                      type="number"
                      step="any"
                      min="0.00001"
                      required
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      className="iwp-amount-input"
                      placeholder={payMode === 'fiat' ? '25000' : '0.00'}
                      aria-label="Payment amount"
                    />
                    <span
                      style={{
                        fontFamily: 'var(--iw-font-mono)',
                        fontSize: 13,
                        fontWeight: 650,
                        color: 'var(--iwp-muted)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {payMode === 'fiat'
                        ? 'NGN'
                        : `${selectedOrigin.asset} · ${selectedOrigin.shortChain}`}
                    </span>
                  </div>

                  {/* Live conversion preview */}
                  {estimatedSettleAmount !== null && estimatedSettleAmount > 0 && (
                    <div
                      style={{
                        marginTop: 8,
                        fontSize: 12.5,
                        color: 'var(--iwp-muted)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 6,
                      }}
                    >
                      <span>
                        {profile.handle} receives {isDirectCryptoMatch ? '' : '≈ '}
                        <strong style={{ color: 'var(--iwp-text)' }}>
                          {estimatedSettleAmount < 1
                            ? estimatedSettleAmount.toFixed(4)
                            : estimatedSettleAmount.toLocaleString('en-US', {
                                maximumFractionDigits: 2,
                              })}{' '}
                          {settleAsset}
                        </strong>{' '}
                        ({effectiveSettleOpt?.chainLabel || 'Sui'})
                        {payMode === 'crypto' && (
                          <span style={{ color: 'var(--iwp-subtle)' }}>
                            {isDirectCryptoMatch ? ' · Direct' : ' · Auto-swap'}
                          </span>
                        )}
                      </span>
                      {payMode === 'fiat' && (
                        <span style={{ fontFamily: 'var(--iw-font-mono)', fontSize: 12 }}>
                          ₦{rates.ngnPerUsd.toLocaleString('en-NG')}/USD
                          {previewPlatformFee?.enabled && previewPlatformFee.feeNgn > 0
                            ? ` · Fee (${formatFeeRatePct(previewPlatformFee.ratePct)} ${previewPlatformFee.tierId}) ₦${previewPlatformFee.feeNgn.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : ''}
                        </span>
                      )}
                      {payMode === 'crypto' && estimatedUsd !== null && (
                        <span style={{ fontFamily: 'var(--iw-font-mono)', fontSize: 12 }}>
                          ≈ ${estimatedUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                          {previewPlatformFee?.enabled && previewPlatformFee.feeUsd > 0
                            ? ` · Fee ${formatFeeRatePct(previewPlatformFee.ratePct)} (${previewPlatformFee.tierId})`
                            : ''}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="iwp-chip-grid" style={{ marginTop: 10 }}>
                    {activePresets.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        className="iwp-preset-btn"
                        onClick={() => setAmountInput(preset.value)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Mode-Specific Currency & Destination Vault Picker */}
                {payMode === 'crypto' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div>
                      <span className="iwp-label">Currency You Send From</span>
                      <div className="iwp-chip-grid">
                        {CRYPTO_ORIGINS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className="iwp-asset-btn"
                            data-active={crossOriginId === opt.id ? 'true' : 'false'}
                            onClick={() => {
                              setCrossOriginId(opt.id);
                              const nextPresets = getPresetsForCurrency(opt.asset);
                              setAmountInput(nextPresets[1]?.value || '25');
                            }}
                          >
                            {opt.logoId && <TokenLogo token={opt.logoId} size={16} />}
                            <span>{opt.asset}</span>
                            <span style={{ fontSize: 10.5, color: 'var(--iwp-subtle)' }}>
                              {opt.shortChain}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {!isDirectCryptoMatch && (
                      <div>
                        <button
                          type="button"
                          className="iwp-preset-btn"
                          onClick={() => setShowCrossRefundInput((v) => !v)}
                          style={{ fontSize: 12 }}
                        >
                          {showCrossRefundInput
                            ? 'Hide optional refund address'
                            : `+ Custom ${getCrossChainDisplayLabel(selectedOrigin.chain)} refund address (optional)`}
                        </button>
                        {showCrossRefundInput && (
                          <div style={{ marginTop: 8 }}>
                            <label className="iwp-label" htmlFor="iwp-xc-refund-create">
                              {getCrossChainDisplayLabel(selectedOrigin.chain)} Refund Address{' '}
                              <span style={{ fontWeight: 450, color: 'var(--iwp-subtle)' }}>
                                (optional)
                              </span>
                            </label>
                            <input
                              id="iwp-xc-refund-create"
                              type="text"
                              className="iwp-input"
                              style={{ fontFamily: 'var(--iw-font-mono)', fontSize: 13 }}
                              value={crossRefundAddress}
                              onChange={(e) => {
                                setCrossRefundAddress(e.target.value);
                                setInvoiceError(null);
                              }}
                              placeholder={getCrossChainRefundPlaceholder(selectedOrigin.chain)}
                              spellCheck={false}
                              autoComplete="off"
                            />
                            <div style={{ fontSize: 11.5, color: 'var(--iwp-muted)', marginTop: 5 }}>
                              Leave blank to let NEAR Intents handle everything automatically with zero wallet extensions.
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {settlementOptions.length > 0 && (
                      <div>
                        <span className="iwp-label">Destination Vault ({profile.handle} receives)</span>
                        <div className="iwp-chip-grid">
                          {settlementOptions.map((opt) => (
                            <button
                              key={opt.key}
                              type="button"
                              className="iwp-asset-btn"
                              data-active={effectiveSettleOpt?.key === opt.key ? 'true' : 'false'}
                              onClick={() => setSelectedSettlementKey(opt.key)}
                            >
                              <TokenLogo token={opt.logoId} size={16} />
                              <span>{opt.label}</span>
                              <span style={{ fontSize: 10.5, color: 'var(--iwp-subtle)' }}>
                                {opt.chainLabel}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (() => {
                  const hasSuiNaira = profile.rails.sui.available && Boolean(profile.rails.sui.address);
                  const hasStellarNaira =
                    profile.rails.stellar.available && Boolean(profile.rails.stellar.ownerAddress);
                  const selectedNairaChain: 'sui' | 'stellar' =
                    effectiveSettleOpt?.chain === 'stellar' && hasStellarNaira
                      ? 'stellar'
                      : hasSuiNaira
                        ? 'sui'
                        : 'stellar';
                  const destAddr =
                    selectedNairaChain === 'stellar'
                      ? profile.rails.stellar.ownerAddress
                      : profile.rails.sui.address;
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            marginBottom: 6,
                          }}
                        >
                          <span className="iwp-label" style={{ marginBottom: 0 }}>
                            Destination Vault ({profile.handle})
                          </span>
                          {destAddr && (
                            <code
                              style={{
                                fontFamily: 'var(--iw-font-mono)',
                                fontSize: 12,
                                color: 'var(--iwp-muted)',
                              }}
                            >
                              {shortAddr(destAddr)}
                            </code>
                          )}
                        </div>
                        <div
                          role="radiogroup"
                          aria-label="Choose destination vault for Naira onramp"
                          style={{
                            display: 'grid',
                            gridTemplateColumns:
                              hasSuiNaira && hasStellarNaira
                                ? 'repeat(2, minmax(0, 1fr))'
                                : 'minmax(0, 1fr)',
                            gap: 8,
                          }}
                        >
                          {hasSuiNaira && (
                            <button
                              type="button"
                              role="radio"
                              aria-checked={selectedNairaChain === 'sui'}
                              className="iwp-asset-btn"
                              data-active={selectedNairaChain === 'sui' ? 'true' : 'false'}
                              style={{ justifyContent: 'center', width: '100%', minHeight: 40 }}
                              onClick={() => setSelectedSettlementKey('sui:USDC')}
                            >
                              <TokenLogo token="SUI" size={16} />
                              <span>Sui Vault</span>
                              <span style={{ fontSize: 12, color: 'var(--iwp-subtle)' }}>
                                USDC
                              </span>
                            </button>
                          )}
                          {hasStellarNaira && (
                            <button
                              type="button"
                              role="radio"
                              aria-checked={selectedNairaChain === 'stellar'}
                              className="iwp-asset-btn"
                              data-active={selectedNairaChain === 'stellar' ? 'true' : 'false'}
                              style={{ justifyContent: 'center', width: '100%', minHeight: 40 }}
                              onClick={() => {
                                if (effectiveSettleOpt?.chain !== 'stellar') {
                                  setSelectedSettlementKey('stellar:USDC');
                                }
                              }}
                            >
                              <TokenLogo token="XLM" size={16} />
                              <span>Stellar Vault</span>
                              <span style={{ fontSize: 12, color: 'var(--iwp-subtle)' }}>
                                USDC / XLM
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      {selectedNairaChain === 'stellar' && hasStellarNaira && (
                        <div className="iwp-chip-grid">
                          {nairaSettleOpts
                            .filter((o) => o.chain === 'stellar')
                            .map((opt) => (
                              <button
                                key={opt.key}
                                type="button"
                                className="iwp-asset-btn"
                                style={{ minHeight: 34, padding: '4px 12px' }}
                                data-active={effectiveSettleOpt?.key === opt.key ? 'true' : 'false'}
                                onClick={() => setSelectedSettlementKey(opt.key)}
                              >
                                <TokenLogo token={opt.logoId} size={15} />
                                <span>{opt.label}</span>
                                <span style={{ fontSize: 12, color: 'var(--iwp-subtle)' }}>
                                  Stellar
                                </span>
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Progressive Disclosure for Optional Invoice Metadata (Apple HIG) */}
                <div>
                  <button
                    type="button"
                    className="iwp-preset-btn"
                    onClick={() => setShowDetails((v) => !v)}
                  >
                    {showDetails ? 'Hide note & invoice details' : '+ Add note or invoice details'}
                  </button>
                  {showDetails && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
                      <div className="iwp-grid-2">
                        <div>
                          <label className="iwp-label" htmlFor="iwp-title">
                            Invoice Title (Optional)
                          </label>
                          <input
                            id="iwp-title"
                            type="text"
                            value={titleInput}
                            onChange={(e) => setTitleInput(e.target.value)}
                            className="iwp-input"
                            placeholder={`Payment to ${profile.handle}`}
                            maxLength={120}
                          />
                        </div>
                        <div>
                          <label className="iwp-label" htmlFor="iwp-payer">
                            Your Name / Client (Optional)
                          </label>
                          <input
                            id="iwp-payer"
                            type="text"
                            value={payerNameInput}
                            onChange={(e) => setPayerNameInput(e.target.value)}
                            className="iwp-input"
                            placeholder="e.g. Tunde / Acme Studio"
                            maxLength={80}
                          />
                        </div>
                      </div>
                      <div className="iwp-grid-2">
                        <div>
                          <label className="iwp-label" htmlFor="iwp-memo">
                            Note / Reference (Optional)
                          </label>
                          <input
                            id="iwp-memo"
                            type="text"
                            value={memoInput}
                            onChange={(e) => setMemoInput(e.target.value)}
                            className="iwp-input"
                            placeholder="Design milestone, rent, order #42"
                            maxLength={240}
                          />
                        </div>
                        <div>
                          <label className="iwp-label" htmlFor="iwp-expiry">
                            Auto-Close Window
                          </label>
                          <select
                            id="iwp-expiry"
                            value={expiryMinutes}
                            onChange={(e) => setExpiryMinutes(Number(e.target.value))}
                            className="iwp-input"
                          >
                            <option value={60}>1 hour (instant checkout)</option>
                            <option value={1440}>24 hours (client invoice)</option>
                            <option value={10080}>7 days (project invoice)</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {invoiceError && <div className="iwp-error">{invoiceError}</div>}

                <button
                  type="submit"
                  className="iwp-btn-primary"
                  style={payMode === 'fiat' ? { background: 'var(--iwp-ngn)', boxShadow: 'none' } : undefined}
                  disabled={creating}
                >
                  {creating
                    ? 'Preparing Checkout…'
                    : payMode === 'fiat'
                      ? `Pay ₦${Number(amountInput || 0).toLocaleString('en-NG')} via Bank Transfer →`
                      : `Pay ${amountInput || '0'} ${selectedOrigin.asset} (${selectedOrigin.shortChain}) →`}
                </button>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                    paddingTop: 6,
                    borderTop: '1px solid var(--iwp-border)',
                  }}
                >
                  <span style={{ fontSize: 12, color: 'var(--iwp-muted)' }}>
                    Pay in ₦ Naira, BNB, SOL, ETH, BTC, SUI, XLM, USDC, or USDT.
                  </span>
                  <button
                    type="button"
                    className="iwp-preset-btn"
                    onClick={() => setShowDirectAddresses((v) => !v)}
                  >
                    {showDirectAddresses ? 'Hide raw addresses' : 'Show raw addresses'}
                  </button>
                </div>

                {showDirectAddresses && (
                  <div className="iwp-kv-list">
                    {profile.rails.sui.address && (
                      <div className="iwp-kv">
                        <div>
                          <div className="iwp-kv-label">Sui Vault Address ({profile.rails.sui.network})</div>
                          <div className="iwp-kv-val">{shortAddr(profile.rails.sui.address)}</div>
                        </div>
                        <button
                          type="button"
                          className="iwp-copy-mini"
                          onClick={() => copyText('raw-sui', profile.rails.sui.address!)}
                        >
                          {copiedKey === 'raw-sui' ? 'Copied ✓' : 'Copy'}
                        </button>
                      </div>
                    )}
                    {profile.rails.stellar.ownerAddress && (
                      <div className="iwp-kv">
                        <div>
                          <div className="iwp-kv-label">
                            Stellar Vault Address ({profile.rails.stellar.network})
                          </div>
                          <div className="iwp-kv-val">
                            {shortAddr(profile.rails.stellar.ownerAddress)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="iwp-copy-mini"
                          onClick={() =>
                            copyText('raw-stellar', profile.rails.stellar.ownerAddress!)
                          }
                        >
                          {copiedKey === 'raw-stellar' ? 'Copied ✓' : 'Copy'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </form>
              );
            })() : invoice.status === 'paid' ? (() => {
              /* STATE C: Auto-Closed Official PAID Receipt */
              const paidAmt = invoice.paidAmount ?? invoice.amount;
              const paidAsset = invoice.paidAsset ?? invoice.asset;
              const nairaOrd = invoice.nairaOrder;
              const baseRate = nairaOrd?.platformFee?.baseRateNgn ?? nairaOrd?.rate ?? null;
              const fallbackProgFee = nairaOrd
                ? computeProgressivePlatformFee({
                    notionalUsd:
                      nairaOrd.asset === 'xlm'
                        ? (nairaOrd.amountCrypto * (baseRate || 0)) / (rates.ngnPerUsd || 1550)
                        : nairaOrd.amountCrypto,
                    ngnPerUsd:
                      nairaOrd.asset === 'xlm' ? rates.ngnPerUsd || 1550 : baseRate || 1550,
                    schedule: rates.platformFeeSchedule,
                  })
                : null;
              const iwalletFeeNgn = nairaOrd
                ? nairaOrd.platformFee?.feeNgn ?? fallbackProgFee?.feeNgn ?? 0
                : null;
              const iwalletFeeRatePct = nairaOrd
                ? nairaOrd.platformFee?.ratePct ?? fallbackProgFee?.ratePct ?? null
                : null;
              const iwalletFeeTier = nairaOrd
                ? nairaOrd.platformFee?.tierId ?? fallbackProgFee?.tierId ?? null
                : null;
              const bankRailFeeNgn =
                nairaOrd && baseRate
                  ? Math.max(
                      0,
                      Number(
                        (
                          nairaOrd.amountNgn -
                          nairaOrd.amountCrypto * baseRate -
                          (nairaOrd.platformFee?.appliedToRate ? iwalletFeeNgn || 0 : 0)
                        ).toFixed(2)
                      )
                    )
                  : null;
              const receiptPayload: ProfessionalReceiptData = {
                receiptNumber: invoice.code,
                invoiceCode: invoice.code,
                status: 'PAID',
                title: invoice.title || `Payment to ${invoice.recipientHandle}`,
                settledAtIso: invoice.paidAt || invoice.updatedAt || invoice.createdAt,
                createdAtIso: invoice.createdAt,
                recipientHandle: invoice.recipientHandle,
                recipientDomain: invoice.recipientDomain,
                recipientAddress: invoice.recipientAddress,
                payerName: invoice.payerName || nairaOrd?.bankName || null,
                payerBankName: nairaOrd?.bankName || null,
                virtualAccountNumber: nairaOrd?.accountNumber || null,
                virtualAccountName: nairaOrd?.accountName || null,
                settledAmount: paidAmt,
                settledAsset: paidAsset,
                settlementChain: invoice.settlementChain,
                settlementNetwork: invoice.settlementNetwork,
                paymentRailLabel: formatRailDisplay(invoice.paidRail),
                fiatCurrency: nairaOrd?.amountNgn ? 'NGN' : null,
                fiatTotalPaid: nairaOrd?.amountNgn ?? null,
                fxRateNgn: baseRate,
                bankRailFeeNgn,
                iwalletFeeNgn,
                iwalletFeeRatePct,
                iwalletFeeTier,
                memo: invoice.memo,
                txHash: invoice.txHash,
                explorerUrl: invoice.explorerUrl,
                receiptPageUrl: shareUrl,
              };

              return (
              <section
                className="iwp-card iwp-invoice-card"
                style={{
                  borderColor: 'var(--iwp-ngn-border)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '4px 11px',
                      borderRadius: 999,
                      background: 'var(--iwp-ngn-soft)',
                      border: '1px solid var(--iwp-ngn-border)',
                      color: 'var(--iwp-ngn)',
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 12,
                      fontWeight: 650,
                    }}
                  >
                    <span>✓ PAID &amp; VERIFIED</span>
                  </div>
                  <span style={{ fontFamily: 'var(--iw-font-mono)', fontSize: 12, color: 'var(--iwp-muted)' }}>
                    Receipt #{invoice.code}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 12.5, color: 'var(--iwp-muted)', marginBottom: 2 }}>
                      {invoice.title}
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--iw-font-mono)',
                        fontSize: 28,
                        fontWeight: 700,
                        letterSpacing: '-0.03em',
                      }}
                    >
                      {paidAmt} {paidAsset}
                    </div>
                  </div>
                  {nairaOrd?.amountNgn ? (
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 12, color: 'var(--iwp-muted)' }}>Total Paid</div>
                      <div style={{ fontFamily: 'var(--iw-font-mono)', fontSize: 16, fontWeight: 700, color: 'var(--iwp-ngn)' }}>
                        ₦{nairaOrd.amountNgn.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="iwp-kv-list">
                  <div className="iwp-kv-pair">
                    <div className="iwp-kv-cell">
                      <div className="iwp-kv-label">Recipient</div>
                      <div className="iwp-kv-val" style={{ fontSize: 12.5 }}>
                        {invoice.recipientHandle} · {invoice.recipientDomain}
                      </div>
                    </div>
                    <div className="iwp-kv-cell">
                      <div className="iwp-kv-label">Settlement Rail</div>
                      <div className="iwp-kv-val" style={{ fontSize: 12.5 }}>
                        {formatRailDisplay(invoice.paidRail)}
                      </div>
                    </div>
                  </div>
                  <div className="iwp-kv-pair">
                    <div className="iwp-kv-cell">
                      <div className="iwp-kv-label">Settled At</div>
                      <div className="iwp-kv-val" style={{ fontSize: 12.5 }}>
                        {invoice.paidAt ? new Date(invoice.paidAt).toLocaleString() : 'Confirmed'}
                      </div>
                    </div>
                    <div className="iwp-kv-cell">
                      <div className="iwp-kv-label">
                        {invoice.payerName ? 'Paid By' : nairaOrd?.bankName ? 'Bank Rail' : 'Destination'}
                      </div>
                      <div className="iwp-kv-val" style={{ fontSize: 12.5 }}>
                        {invoice.payerName || nairaOrd?.bankName || shortAddr(invoice.recipientAddress)}
                      </div>
                    </div>
                  </div>
                  {nairaOrd && baseRate ? (
                    <div className="iwp-kv" style={{ minHeight: 36, padding: '7px 14px', flexWrap: 'wrap', gap: 6 }}>
                      <span style={{ fontSize: 12, color: 'var(--iwp-muted)' }}>
                        Rate <strong style={{ color: 'var(--iwp-text)' }}>₦{baseRate.toLocaleString('en-NG')}</strong>
                        {bankRailFeeNgn && bankRailFeeNgn > 0
                          ? ` · Bank rail ₦${bankRailFeeNgn.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : ''}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--iwp-text)' }}>
                        {iwalletFeeNgn && iwalletFeeNgn > 0
                          ? `iWallet (${formatFeeRatePct(iwalletFeeRatePct || 0)} · ${iwalletFeeTier || 'retail'}) ₦${iwalletFeeNgn.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : 'iWallet fee ₦0'}
                      </span>
                    </div>
                  ) : null}
                  {invoice.memo && (
                    <div className="iwp-kv">
                      <span className="iwp-kv-label">Memo</span>
                      <span className="iwp-kv-val">{invoice.memo}</span>
                    </div>
                  )}
                  {invoice.txHash && (
                    <div className="iwp-kv">
                      <div>
                        <div className="iwp-kv-label">Transaction Hash</div>
                        <div className="iwp-kv-val">{shortAddr(invoice.txHash)}</div>
                      </div>
                      {invoice.explorerUrl ? (
                        <a
                          href={invoice.explorerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="iwp-copy-mini"
                          style={{ textDecoration: 'none' }}
                        >
                          Explorer ↗
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="iwp-copy-mini"
                          onClick={() => copyText('tx', invoice.txHash!)}
                        >
                          {copiedKey === 'tx' ? 'Copied ✓' : 'Copy'}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="iwp-no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="iwp-btn-primary"
                    style={{ flex: 1, minWidth: 170, background: 'var(--iwp-ngn)', boxShadow: 'none' }}
                    onClick={() => printProfessionalReceipt(receiptPayload)}
                  >
                    Print / Save PDF Receipt
                  </button>
                  <button
                    type="button"
                    className="iwp-btn-ghost"
                    onClick={() => downloadProfessionalReceipt(receiptPayload)}
                  >
                    Download Receipt
                  </button>
                  <Link
                    href={`/pay/@${profile.username}`}
                    className="iwp-btn-ghost"
                    onClick={() => setInvoice(null)}
                  >
                    New Payment
                  </Link>
                </div>
              </section>
              );
            })() : invoice.status === 'expired' || invoice.status === 'cancelled' ? (
              /* STATE D: Expired / Cancelled */
              <section className="iwp-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div
                  style={{
                    fontFamily: 'var(--iw-font-mono)',
                    fontSize: 11.5,
                    fontWeight: 650,
                    color: 'var(--iwp-warn)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.08em',
                  }}
                >
                  Invoice {invoice.code} · {invoice.status}
                </div>
                <h2 style={{ margin: 0, fontSize: 19, fontWeight: 650 }}>
                  This invoice is closed and no longer accepts payment.
                </h2>
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--iwp-muted)', lineHeight: 1.6 }}>
                  Create a fresh payment request to {profile.handle} to generate updated settlement
                  details.
                </p>
                <div>
                  <Link
                    href={`/pay/@${profile.username}`}
                    className="iwp-btn-primary"
                    onClick={() => setInvoice(null)}
                  >
                    Start New Payment to {profile.handle} →
                  </Link>
                </div>
              </section>
            ) : (
              /* STATE B: Active Auto-Closing Invoice Checkout (height-responsive single-screen fit) */
              <section className="iwp-card iwp-invoice-card">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 11,
                      color: invoice.status === 'confirming' ? 'var(--iwp-warn)' : 'var(--iwp-ngn)',
                      fontWeight: 600,
                    }}
                  >
                    <span className="iwp-pulse-dot" />
                    <span>
                      {invoice.status === 'confirming'
                        ? 'Payment detected · Confirming…'
                        : 'Live · Auto-closes on payment'}
                    </span>
                  </div>
                  <span
                    style={{
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 11,
                      color: 'var(--iwp-muted)',
                    }}
                  >
                    Invoice {formatCountdown(invoice.expiresAt, nowMs)}
                  </span>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    paddingBottom: 10,
                    borderBottom: '1px solid var(--iwp-border)',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontFamily: 'var(--iw-font-mono)',
                          fontSize: 26,
                          fontWeight: 700,
                          letterSpacing: '-0.03em',
                          lineHeight: 1.1,
                        }}
                      >
                        {invoice.amount} {invoice.asset}
                      </span>
                      {invoice.payerCurrency && invoice.payerAmount ? (
                        <span style={{ fontSize: 12, color: 'var(--iwp-muted)' }}>
                          ({invoice.payerCurrency === 'NGN'
                            ? `₦${invoice.payerAmount.toLocaleString('en-NG')}`
                            : `${invoice.payerAmount} ${invoice.payerCurrency}`})
                        </span>
                      ) : null}
                    </div>
                    {invoice.memo && (
                      <div style={{ fontSize: 11.5, color: 'var(--iwp-muted)', marginTop: 2 }}>
                        Memo: {invoice.memo}
                      </div>
                    )}
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div
                      style={{
                        fontFamily: 'var(--iw-font-mono)',
                        fontSize: 11,
                        color: 'var(--iwp-muted)',
                      }}
                    >
                      {invoice.code} · {invoice.settlementChain.toUpperCase()} ({invoice.settlementNetwork})
                    </div>
                  </div>
                </div>

                {/* Desktop: Apple HIG Sliding Pill Switch (2 clean tabs: Fiat | Crypto) · Mobile: iOS Pop-up Picker Row */}
                <div>
                  {(() => {
                    const tabOptions: Array<{
                      id: 'fiat' | 'crypto';
                      label: string;
                      sub: string;
                      tone?: 'ngn';
                    }> = [
                      ...(profile.rails.naira.available || Boolean(invoice.nairaOrder)
                        ? [
                            {
                              id: 'fiat' as const,
                              label: 'Fiat',
                              sub: 'Pay in ₦ Naira from any Nigerian bank via NUBAN',
                              tone: 'ngn' as const,
                            },
                          ]
                        : []),
                      {
                        id: 'crypto',
                        label: 'Crypto',
                        sub: 'Direct Sui / Stellar or any crypto (ETH, BTC, BNB, SOL, ADA)',
                      },
                    ];
                    const activeTabIdx = Math.max(
                      0,
                      tabOptions.findIndex((t) => t.id === activeTab)
                    );
                    const activeTabOpt = tabOptions[activeTabIdx] || tabOptions[0]!;
                    const isTabMenuOpen = mobilePickerOpen === 'invoice_tab';

                    return (
                      <>
                        {/* Desktop Sliding Pill Switch */}
                        <div
                          className="iwp-tabs"
                          role="tablist"
                          aria-label="Payment method"
                          style={
                            {
                              '--tab-count': tabOptions.length,
                              '--tab-index': activeTabIdx,
                            } as React.CSSProperties
                          }
                        >
                          <span className="iwp-tabs-thumb" aria-hidden="true" />
                          {tabOptions.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              role="tab"
                              className="iwp-tab"
                              data-tone={opt.tone}
                              aria-selected={activeTab === opt.id}
                              data-active={activeTab === opt.id ? 'true' : 'false'}
                              onClick={() => setActiveTab(opt.id)}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        {/* Mobile iOS Pop-up Menu Picker */}
                        <div
                          className="iwp-mobile-picker"
                          ref={isTabMenuOpen ? mobilePickerRef : undefined}
                        >
                          <button
                            type="button"
                            className="iwp-picker-trigger"
                            aria-haspopup="listbox"
                            aria-expanded={isTabMenuOpen}
                            onClick={() =>
                              setMobilePickerOpen((cur) =>
                                cur === 'invoice_tab' ? null : 'invoice_tab'
                              )
                            }
                          >
                            <span className="iwp-picker-key">Payment Method</span>
                            <span className="iwp-picker-val" data-tone={activeTabOpt.tone}>
                              <span>{activeTabOpt.label}</span>
                              <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.3"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                                style={{ opacity: 0.72 }}
                              >
                                <path d="m7 15 5 5 5-5" />
                                <path d="m7 9 5-5 5 5" />
                              </svg>
                            </span>
                          </button>

                          {isTabMenuOpen && (
                            <div className="iwp-picker-menu" role="listbox" aria-label="Payment method">
                              {tabOptions.map((opt) => {
                                const selected = activeTab === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    className="iwp-picker-item"
                                    data-tone={opt.tone}
                                    data-active={selected ? 'true' : 'false'}
                                    onClick={() => {
                                      setActiveTab(opt.id);
                                      setMobilePickerOpen(null);
                                    }}
                                  >
                                    <div>
                                      <div className="iwp-picker-item-title">{opt.label}</div>
                                      <div className="iwp-picker-item-sub">{opt.sub}</div>
                                    </div>
                                    {selected && (
                                      <svg
                                        width="16"
                                        height="16"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke={opt.tone === 'ngn' ? 'var(--iwp-ngn)' : 'var(--iwp-accent)'}
                                        strokeWidth="2.6"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                      >
                                        <polyline points="20 6 9 17 4 12" />
                                      </svg>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}

                  {/* TAB 1 (Crypto - Direct): Direct On-Chain (Sui / Stellar) */}
                  {activeTab === 'crypto' && cryptoInvoiceMode === 'direct' && (() => {
                    const directChains: Array<{
                      chain: PaySettlementChain;
                      label: string;
                      logoId: SupportedTokenLogoId;
                      assets: PayAssetSymbol[];
                    }> = [];
                    if (invoice.recipientSuiAddress || profile.rails.sui.available) {
                      directChains.push({
                        chain: 'sui',
                        label: 'Sui',
                        logoId: 'SUI',
                        assets: ['USDC', 'SUI', 'USDT'],
                      });
                    }
                    if (invoice.recipientStellarAddress || profile.rails.stellar.available) {
                      directChains.push({
                        chain: 'stellar',
                        label: 'Stellar',
                        logoId: 'XLM',
                        assets: ['USDC', 'XLM'],
                      });
                    }
                    const activeChainMeta = directChains.find(
                      (c) => c.chain === invoice.settlementChain
                    );

                    return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {directChains.length > 1 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <span className="iwp-label" style={{ marginBottom: 0 }}>
                            Select Network ({directChains.map((c) => c.label).slice(0, 2).join(' or ')})
                          </span>
                          <div className="iwp-chip-grid">
                            {directChains.map((opt) => (
                              <button
                                key={opt.chain}
                                type="button"
                                className="iwp-asset-btn"
                                disabled={switchingRail}
                                data-active={invoice.settlementChain === opt.chain ? 'true' : 'false'}
                                onClick={() => void handleSwitchDirectRail(opt.chain)}
                              >
                                <TokenLogo token={opt.logoId} size={16} />
                                <span>{opt.label}</span>
                              </button>
                            ))}
                          </div>
                          {activeChainMeta && activeChainMeta.assets.length > 1 && (
                            <div className="iwp-chip-grid">
                              {activeChainMeta.assets.map((sym) => (
                                <button
                                  key={sym}
                                  type="button"
                                  className="iwp-preset-btn"
                                  disabled={switchingRail}
                                  style={
                                    invoice.asset === sym
                                      ? {
                                          background: 'var(--iwp-accent-soft)',
                                          color: 'var(--iwp-accent)',
                                          fontWeight: 650,
                                        }
                                      : undefined
                                  }
                                  onClick={() =>
                                    void handleSwitchDirectRail(invoice.settlementChain, sym)
                                  }
                                >
                                  {sym} on {activeChainMeta.label}
                                </button>
                              ))}
                            </div>
                          )}
                          {railSwitchError && <div className="iwp-error">{railSwitchError}</div>}
                        </div>
                      )}

                      <div className="iwp-qr-box" style={{ marginBottom: 0 }}>
                        <img
                          src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&margin=6&data=${encodeURIComponent(directQrData)}`}
                          alt={`QR code to pay ${invoice.recipientHandle}`}
                          width={140}
                          height={140}
                          className="iwp-qr-img"
                        />
                        <span
                          style={{
                            fontFamily: 'var(--iw-font-mono)',
                            fontSize: 11,
                            color: 'var(--iwp-muted)',
                            textAlign: 'center',
                          }}
                        >
                          {switchingRail
                            ? 'Switching settlement network…'
                            : `Scan with any ${formatChainName(invoice.settlementChain)} wallet or copy details below`}
                        </span>
                      </div>

                      <div className="iwp-kv-list">
                        <div className="iwp-kv">
                          <div>
                            <div className="iwp-kv-label">Send Exact Amount</div>
                            <div className="iwp-kv-val">
                              {invoice.amount} {invoice.asset}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="iwp-copy-mini"
                            onClick={() => copyText('amt', String(invoice.amount))}
                          >
                            {copiedKey === 'amt' ? 'Copied ✓' : 'Copy'}
                          </button>
                        </div>

                        <div className="iwp-kv">
                          <div>
                            <div className="iwp-kv-label">
                              Recipient {invoice.settlementChain.toUpperCase()} Address
                            </div>
                            <div className="iwp-kv-val">{shortAddr(invoice.recipientAddress)}</div>
                          </div>
                          <button
                            type="button"
                            className="iwp-copy-mini"
                            onClick={() => copyText('addr', invoice.recipientAddress)}
                          >
                            {copiedKey === 'addr' ? 'Copied ✓' : 'Copy'}
                          </button>
                        </div>

                        {invoice.settlementChain === 'stellar' && (
                          <div
                            className="iwp-kv"
                            style={{ borderColor: 'var(--iwp-accent)' }}
                          >
                            <div>
                              <div className="iwp-kv-label">Memo (Recommended)</div>
                              <div className="iwp-kv-val">{invoice.code}</div>
                            </div>
                            <button
                              type="button"
                              className="iwp-copy-mini"
                              onClick={() => copyText('memo', invoice.code)}
                            >
                              {copiedKey === 'memo' ? 'Copied ✓' : 'Copy'}
                            </button>
                          </div>
                        )}
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          className="iwp-preset-btn"
                          onClick={() => setCryptoInvoiceMode('cross_chain')}
                        >
                          Pay from another chain (ETH, BTC, BNB, SOL, ADA…)
                        </button>
                        <Link
                          href={`/login?next=${encodeURIComponent(`/?pay=${invoice.recipientUsername}&amount=${invoice.amount}&asset=${invoice.asset}`)}`}
                          style={{ fontSize: 12, color: 'var(--iwp-accent)', fontWeight: 560, textDecoration: 'none' }}
                        >
                          Open in iWallet Studio →
                        </Link>
                      </div>
                    </div>
                    );
                  })()}

                  {/* TAB 2: Fiat (₦ Naira Bank Transfer via Linq) */}
                  {activeTab === 'fiat' && (() => {
                    const availableLinqOptions: Array<{
                      id: 'sui' | 'stellar' | 'xlm';
                      label: string;
                      chainLabel: string;
                      logoId: SupportedTokenLogoId;
                    }> = [];
                    if (invoice.recipientSuiAddress || profile.rails.sui.available) {
                      availableLinqOptions.push({
                        id: 'sui',
                        label: 'USDC',
                        chainLabel: 'Sui',
                        logoId: 'USDC_SUI',
                      });
                    }
                    if (invoice.recipientStellarAddress || profile.rails.stellar.available) {
                      availableLinqOptions.push(
                        {
                          id: 'stellar',
                          label: 'USDC',
                          chainLabel: 'Stellar',
                          logoId: 'USDC_STELLAR',
                        },
                        {
                          id: 'xlm',
                          label: 'XLM',
                          chainLabel: 'Stellar',
                          logoId: 'XLM',
                        }
                      );
                    }
                    const effectiveNairaOpt =
                      availableLinqOptions.find((o) => o.id === nairaSettleAsset) ||
                      availableLinqOptions[0];

                    return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {invoice.nairaOrder ? (() => {
                        const order = invoice.nairaOrder;
                        const acctExpiryIso = order.expiresAt || invoice.expiresAt;
                        const acctExpiryMs = Date.parse(acctExpiryIso);
                        const hasValidExpiry = Number.isFinite(acctExpiryMs) && acctExpiryMs > 0;
                        const acctRemainingMs = hasValidExpiry ? acctExpiryMs - nowMs : null;
                        const acctExpired = acctRemainingMs !== null && acctRemainingMs <= 0;
                        const acctExpiringSoon =
                          acctRemainingMs !== null &&
                          acctRemainingMs > 0 &&
                          acctRemainingMs <= 5 * 60_000;
                        const acctExpiryClock = hasValidExpiry
                          ? new Date(acctExpiryMs).toLocaleTimeString([], {
                              hour: 'numeric',
                              minute: '2-digit',
                            })
                          : null;
                        // Progressive volume-tiered iWallet service fee (0.10% -> 0.01%) + exact NGN bank rail fee
                        const baseRateNgn = order.platformFee?.baseRateNgn ?? order.rate;
                        const computedFallbackFee = computeProgressivePlatformFee({
                          notionalUsd:
                            order.asset === 'xlm'
                              ? (order.amountCrypto * baseRateNgn) / (rates.ngnPerUsd || 1550)
                              : order.amountCrypto,
                          ngnPerUsd:
                            order.asset === 'xlm' ? rates.ngnPerUsd || 1550 : baseRateNgn,
                          schedule: rates.platformFeeSchedule,
                        });
                        const iwalletFeeEnabled = order.platformFee
                          ? order.platformFee.enabled
                          : computedFallbackFee.enabled;
                        const iwalletFeePct = order.platformFee
                          ? order.platformFee.ratePct
                          : computedFallbackFee.ratePct;
                        const iwalletFeeTier = order.platformFee
                          ? order.platformFee.tierId
                          : computedFallbackFee.tierId;
                        const iwalletFeeNgn = order.platformFee
                          ? order.platformFee.feeNgn
                          : computedFallbackFee.feeNgn;
                        const spreadIncludedInTotal = Boolean(order.platformFee?.appliedToRate);
                        const baseNgn = order.amountCrypto * baseRateNgn;
                        const impliedProviderFee = Math.max(
                          0,
                          Number(
                            (
                              order.amountNgn -
                              baseNgn -
                              (spreadIncludedInTotal ? iwalletFeeNgn : 0)
                            ).toFixed(2)
                          )
                        );
                        const providerFeeNgn =
                          impliedProviderFee > 0
                            ? impliedProviderFee
                            : Number.isFinite(order.fee) && order.fee > 0
                              ? order.fee
                              : 0;

                        return (
                        <>
                          {acctExpired && (
                            <div
                              role="alert"
                              style={{
                                padding: '8px 12px',
                                borderRadius: 10,
                                border: '1px solid rgba(255, 69, 58, 0.36)',
                                background: 'rgba(255, 69, 58, 0.1)',
                                color: 'var(--iwp-red)',
                                fontSize: 12,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                flexWrap: 'wrap',
                              }}
                            >
                              <span>
                                Account expired{acctExpiryClock ? ` at ${acctExpiryClock}` : ''}. Do
                                not transfer—generate a fresh account.
                              </span>
                              <button
                                type="button"
                                className="iwp-copy-mini"
                                disabled={nairaLoading}
                                onClick={() => void handleGenerateNaira(order.asset)}
                              >
                                {nairaLoading ? 'Refreshing…' : 'New Account'}
                              </button>
                            </div>
                          )}

                          <div className="iwp-kv-list">
                            {/* Row 1 (2-col on desktop): Exact Naira Amount | Virtual Account Number */}
                            <div className="iwp-kv-pair">
                              <div className="iwp-kv-cell iwp-kv-cell-row">
                                <div style={{ minWidth: 0 }}>
                                  <div className="iwp-kv-label">Transfer Exact Naira</div>
                                  <div
                                    className="iwp-kv-val"
                                    style={{ fontSize: 18, color: 'var(--iwp-ngn)' }}
                                  >
                                    ₦{order.amountNgn.toLocaleString('en-NG', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className="iwp-copy-mini"
                                  onClick={() => copyText('ngn-amt', String(order.amountNgn))}
                                >
                                  {copiedKey === 'ngn-amt' ? 'Copied ✓' : 'Copy'}
                                </button>
                              </div>

                              <div className="iwp-kv-cell iwp-kv-cell-row">
                                <div style={{ minWidth: 0 }}>
                                  <div
                                    className="iwp-kv-label"
                                    title={order.bankName}
                                    style={{
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {order.bankName}
                                  </div>
                                  <div className="iwp-kv-val" style={{ fontSize: 17 }}>
                                    {order.accountNumber}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className="iwp-copy-mini"
                                  onClick={() => copyText('ngn-acct', order.accountNumber)}
                                >
                                  {copiedKey === 'ngn-acct' ? 'Copied ✓' : 'Copy'}
                                </button>
                              </div>
                            </div>

                            {/* Row 2 (2-col on desktop): Account Name | Settles On + Status */}
                            <div className="iwp-kv-pair">
                              <div className="iwp-kv-cell">
                                <div className="iwp-kv-label">Account Name</div>
                                <div className="iwp-kv-val" style={{ fontSize: 12.5 }}>
                                  {order.accountName}
                                </div>
                              </div>
                              <div className="iwp-kv-cell">
                                <div className="iwp-kv-label">Settles On · Status</div>
                                <div className="iwp-kv-val" style={{ fontSize: 12.5 }}>
                                  {order.asset === 'xlm'
                                    ? 'XLM (Stellar)'
                                    : order.asset === 'stellar'
                                      ? 'USDC (Stellar)'
                                      : 'USDC (Sui)'}{' '}
                                  · {order.rawStatus}
                                </div>
                              </div>
                            </div>

                            {/* Row 3: Slim 1-Line Expiry, Rate & Fees */}
                            <div
                              className="iwp-kv"
                              style={{ minHeight: 34, padding: '6px 14px', flexWrap: 'wrap', gap: 6 }}
                            >
                              <span style={{ fontSize: 12, color: 'var(--iwp-muted)' }}>
                                Rate{' '}
                                <strong style={{ color: 'var(--iwp-text)' }}>
                                  ₦{baseRateNgn.toLocaleString('en-NG')}
                                </strong>
                                {providerFeeNgn > 0
                                  ? ` · Bank rail ₦${providerFeeNgn.toLocaleString('en-NG', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}`
                                  : ''}
                                {' · '}
                                <strong style={{ color: 'var(--iwp-text)' }}>
                                  {iwalletFeeEnabled && iwalletFeeNgn > 0
                                    ? `iWallet (${formatFeeRatePct(iwalletFeePct)} · ${iwalletFeeTier}) ₦${iwalletFeeNgn.toLocaleString('en-NG', {
                                        minimumFractionDigits: 2,
                                        maximumFractionDigits: 2,
                                      })}`
                                    : 'iWallet fee ₦0'}
                                </strong>
                              </span>
                              {hasValidExpiry && (
                                <span
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 620,
                                    fontFamily: 'var(--iw-font-mono)',
                                    whiteSpace: 'nowrap',
                                    color: acctExpired
                                      ? 'var(--iwp-red)'
                                      : acctExpiringSoon
                                        ? 'var(--iwp-warn)'
                                        : 'var(--iwp-muted)',
                                  }}
                                >
                                  {acctExpired
                                    ? `Expired${acctExpiryClock ? ` · ${acctExpiryClock}` : ''}`
                                    : `Expires ${acctExpiryClock || ''} (${formatCountdown(acctExpiryIso, nowMs).replace(' remaining', '')})`}
                                </span>
                              )}
                            </div>
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: 6,
                              fontSize: 12,
                              color: 'var(--iwp-muted)',
                            }}
                          >
                            <span>
                              Transfer from any Nigerian bank
                              {hasValidExpiry && !acctExpired && acctExpiryClock
                                ? ` before ${acctExpiryClock}`
                                : ''}
                              —auto-closes on arrival.
                            </span>
                            {availableLinqOptions.length > 1 && (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <span>Switch:</span>
                                {availableLinqOptions
                                  .filter((opt) => opt.id !== order.asset)
                                  .map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      className="iwp-preset-btn"
                                      disabled={nairaLoading}
                                      onClick={() => void handleGenerateNaira(opt.id)}
                                    >
                                      {opt.label} · {opt.chainLabel}
                                    </button>
                                  ))}
                              </div>
                            )}
                          </div>
                        </>
                        );
                      })() : (
                        <>
                          {!nairaKycRequired && (
                            <p style={{ margin: 0, fontSize: 13, color: 'var(--iwp-muted)', lineHeight: 1.5 }}>
                              Pay from any Nigerian bank in <strong>₦ Naira</strong> via a one-time
                              NUBAN account—delivers{' '}
                              <strong>
                                {effectiveNairaOpt
                                  ? `${effectiveNairaOpt.label} on ${effectiveNairaOpt.chainLabel}`
                                  : `${invoice.amount} ${invoice.asset}`}
                              </strong>{' '}
                              to {invoice.recipientHandle} and auto-closes.
                            </p>
                          )}

                          {availableLinqOptions.length > 0 && (() => {
                            const hasSuiOpt = availableLinqOptions.some((o) => o.id === 'sui');
                            const hasStellarOpt = availableLinqOptions.some((o) => o.id !== 'sui');
                            const activeNairaChain: 'sui' | 'stellar' =
                              effectiveNairaOpt?.id === 'sui' ? 'sui' : 'stellar';
                            const destAddr =
                              activeNairaChain === 'stellar'
                                ? invoice.recipientStellarAddress || profile.rails.stellar.ownerAddress
                                : invoice.recipientSuiAddress || profile.rails.sui.address;
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                <div>
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      gap: 8,
                                      marginBottom: 6,
                                    }}
                                  >
                                    <span className="iwp-label" style={{ marginBottom: 0 }}>
                                      Destination Vault ({invoice.recipientHandle})
                                    </span>
                                    {destAddr && (
                                      <code
                                        style={{
                                          fontFamily: 'var(--iw-font-mono)',
                                          fontSize: 12,
                                          color: 'var(--iwp-muted)',
                                        }}
                                      >
                                        {shortAddr(destAddr)}
                                      </code>
                                    )}
                                  </div>
                                  <div
                                    role="radiogroup"
                                    aria-label="Destination vault for Naira settlement"
                                    style={{
                                      display: 'grid',
                                      gridTemplateColumns:
                                        hasSuiOpt && hasStellarOpt
                                          ? 'repeat(2, minmax(0, 1fr))'
                                          : 'minmax(0, 1fr)',
                                      gap: 8,
                                    }}
                                  >
                                    {hasSuiOpt && (
                                      <button
                                        type="button"
                                        role="radio"
                                        aria-checked={activeNairaChain === 'sui'}
                                        className="iwp-asset-btn"
                                        data-active={activeNairaChain === 'sui' ? 'true' : 'false'}
                                        style={{ justifyContent: 'center', width: '100%', minHeight: 40 }}
                                        onClick={() => {
                                          setNairaSettleAsset('sui');
                                          void handleSwitchDirectRail('sui', 'USDC');
                                        }}
                                      >
                                        <TokenLogo token="SUI" size={16} />
                                        <span>Sui Vault</span>
                                        <span style={{ fontSize: 12, color: 'var(--iwp-subtle)' }}>
                                          USDC
                                        </span>
                                      </button>
                                    )}
                                    {hasStellarOpt && (
                                      <button
                                        type="button"
                                        role="radio"
                                        aria-checked={activeNairaChain === 'stellar'}
                                        className="iwp-asset-btn"
                                        data-active={activeNairaChain === 'stellar' ? 'true' : 'false'}
                                        style={{ justifyContent: 'center', width: '100%', minHeight: 40 }}
                                        onClick={() => {
                                          const nextOpt =
                                            nairaSettleAsset === 'xlm' ? 'xlm' : 'stellar';
                                          setNairaSettleAsset(nextOpt);
                                          void handleSwitchDirectRail(
                                            'stellar',
                                            nextOpt === 'xlm' ? 'XLM' : 'USDC'
                                          );
                                        }}
                                      >
                                        <TokenLogo token="XLM" size={16} />
                                        <span>Stellar Vault</span>
                                        <span style={{ fontSize: 12, color: 'var(--iwp-subtle)' }}>
                                          USDC / XLM
                                        </span>
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {activeNairaChain === 'stellar' && hasStellarOpt && (
                                  <div className="iwp-chip-grid">
                                    {availableLinqOptions
                                      .filter((o) => o.id !== 'sui')
                                      .map((opt) => (
                                        <button
                                          key={opt.id}
                                          type="button"
                                          className="iwp-asset-btn"
                                          style={{ minHeight: 34, padding: '4px 12px' }}
                                          data-active={effectiveNairaOpt?.id === opt.id ? 'true' : 'false'}
                                          onClick={() => {
                                            setNairaSettleAsset(opt.id);
                                            void handleSwitchDirectRail(
                                              'stellar',
                                              opt.id === 'xlm' ? 'XLM' : 'USDC'
                                            );
                                          }}
                                        >
                                          <TokenLogo token={opt.logoId} size={15} />
                                          <span>{opt.label}</span>
                                          <span style={{ fontSize: 12, color: 'var(--iwp-subtle)' }}>
                                            Stellar
                                          </span>
                                        </button>
                                      ))}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {nairaKycRequired && (
                            <div>
                              <div className="iwp-kyc-head">
                                <span className="iwp-kyc-title">One-Time NIN Verification</span>
                                <span className="iwp-kyc-sub">
                                  Smile ID (no OTP) · Never stored by iWallet
                                </span>
                              </div>
                              <div className="iwp-kyc-group">
                                <div className="iwp-kyc-row-2">
                                  <div className="iwp-kyc-cell">
                                    <label htmlFor="iwp-kyc-first" className="iwp-kyc-label">
                                      First name
                                    </label>
                                    <input
                                      id="iwp-kyc-first"
                                      type="text"
                                      className="iwp-kyc-input"
                                      value={kycFirstName}
                                      onChange={(e) => setKycFirstName(e.target.value)}
                                      placeholder="Ada"
                                      autoComplete="given-name"
                                      spellCheck={false}
                                    />
                                  </div>
                                  <div className="iwp-kyc-cell">
                                    <label htmlFor="iwp-kyc-last" className="iwp-kyc-label">
                                      Last name
                                    </label>
                                    <input
                                      id="iwp-kyc-last"
                                      type="text"
                                      className="iwp-kyc-input"
                                      value={kycLastName}
                                      onChange={(e) => setKycLastName(e.target.value)}
                                      placeholder="Okafor"
                                      autoComplete="family-name"
                                      spellCheck={false}
                                    />
                                  </div>
                                </div>
                                <div className="iwp-kyc-row-2">
                                  <div className="iwp-kyc-cell">
                                    <label htmlFor="iwp-kyc-email" className="iwp-kyc-label">
                                      Email
                                    </label>
                                    <input
                                      id="iwp-kyc-email"
                                      type="email"
                                      className="iwp-kyc-input"
                                      value={kycEmail}
                                      onChange={(e) => setKycEmail(e.target.value)}
                                      placeholder="ada@gmail.com"
                                      autoComplete="email"
                                      spellCheck={false}
                                    />
                                  </div>
                                  <div className="iwp-kyc-cell">
                                    <label htmlFor="iwp-kyc-phone" className="iwp-kyc-label">
                                      Phone number
                                    </label>
                                    <input
                                      id="iwp-kyc-phone"
                                      type="tel"
                                      className="iwp-kyc-input"
                                      value={kycPhone}
                                      onChange={(e) => setKycPhone(e.target.value)}
                                      placeholder="08012345678"
                                      autoComplete="tel"
                                      spellCheck={false}
                                    />
                                  </div>
                                </div>
                                <div className="iwp-kyc-cell">
                                  <div className="iwp-kyc-label-row">
                                    <label htmlFor="iwp-kyc-nin" className="iwp-kyc-label">
                                      Nigerian NIN (11 digits)
                                    </label>
                                    <span
                                      style={{
                                        fontSize: 12,
                                        fontWeight: 600,
                                        fontVariantNumeric: 'tabular-nums',
                                        color:
                                          kycNin.length === 11
                                            ? 'var(--iwp-ngn)'
                                            : 'var(--iwp-subtle)',
                                      }}
                                    >
                                      {kycNin.length}/11{kycNin.length === 11 ? ' ✓' : ''}
                                    </span>
                                  </div>
                                  <input
                                    id="iwp-kyc-nin"
                                    type="text"
                                    inputMode="numeric"
                                    maxLength={11}
                                    className="iwp-kyc-input"
                                    style={{
                                      fontFamily: 'var(--iw-font-mono)',
                                      letterSpacing: '0.05em',
                                    }}
                                    value={kycNin}
                                    onChange={(e) =>
                                      setKycNin(e.target.value.replace(/\D+/g, '').slice(0, 11))
                                    }
                                    placeholder="12345678901"
                                    autoComplete="off"
                                    spellCheck={false}
                                  />
                                </div>
                              </div>
                            </div>
                          )}
                          {nairaError && <div className="iwp-error">{nairaError}</div>}
                          <button
                            type="button"
                            className="iwp-btn-primary"
                            style={{ background: 'var(--iwp-ngn)' }}
                            disabled={nairaLoading}
                            onClick={() => void handleGenerateNaira()}
                          >
                            {nairaLoading
                              ? nairaKycRequired
                                ? 'Verifying NIN & Generating Account…'
                                : 'Generating Virtual Bank Account…'
                              : nairaKycRequired
                                ? 'Verify NIN & Generate ₦ Account →'
                                : 'Generate ₦ Naira Bank Account →'}
                          </button>
                        </>
                      )}
                    </div>
                    );
                  })()}

                  {/* TAB 1 (Crypto - Cross-Chain via NEAR Intents) */}
                  {activeTab === 'crypto' && cryptoInvoiceMode === 'cross_chain' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {invoice.crossChainOrder ? (
                        <>
                          <div className="iwp-qr-box">
                            <img
                              src={`https://api.qrserver.com/v1/create-qr-code/?size=164x164&margin=6&data=${encodeURIComponent(invoice.crossChainOrder.depositAddress)}`}
                              alt="Cross-chain deposit QR"
                              width={164}
                              height={164}
                              className="iwp-qr-img"
                            />
                            <span
                              style={{
                                fontFamily: 'var(--iw-font-mono)',
                                fontSize: 11,
                                color: 'var(--iwp-muted)',
                              }}
                            >
                              Send {invoice.crossChainOrder.originAmountFormatted}{' '}
                              {invoice.crossChainOrder.originAsset} on{' '}
                              {invoice.crossChainOrder.originChain.toUpperCase()}
                            </span>
                          </div>
                          <div className="iwp-kv-list">
                            <div className="iwp-kv">
                              <div>
                                <div className="iwp-kv-label">Deposit Amount</div>
                                <div className="iwp-kv-val">
                                  {invoice.crossChainOrder.originAmountFormatted}{' '}
                                  {invoice.crossChainOrder.originAsset} (
                                  {invoice.crossChainOrder.originChain.toUpperCase()})
                                </div>
                              </div>
                              <button
                                type="button"
                                className="iwp-copy-mini"
                                onClick={() =>
                                  copyText('xc-amt', invoice.crossChainOrder!.originAmountFormatted)
                                }
                              >
                                {copiedKey === 'xc-amt' ? 'Copied ✓' : 'Copy'}
                              </button>
                            </div>
                            <div className="iwp-kv">
                              <div>
                                <div className="iwp-kv-label">1Click Deposit Address</div>
                                <div className="iwp-kv-val">
                                  {shortAddr(invoice.crossChainOrder.depositAddress)}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="iwp-copy-mini"
                                onClick={() =>
                                  copyText('xc-addr', invoice.crossChainOrder!.depositAddress)
                                }
                              >
                                {copiedKey === 'xc-addr' ? 'Copied ✓' : 'Copy'}
                              </button>
                            </div>
                            {invoice.crossChainOrder.depositMemo && (
                              <div
                                className="iwp-kv"
                                style={{ borderColor: 'var(--iwp-accent)' }}
                              >
                                <div>
                                  <div className="iwp-kv-label">Required Deposit Memo</div>
                                  <div className="iwp-kv-val">
                                    {invoice.crossChainOrder.depositMemo}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className="iwp-copy-mini"
                                  onClick={() =>
                                    copyText('xc-memo', invoice.crossChainOrder!.depositMemo!)
                                  }
                                >
                                  {copiedKey === 'xc-memo' ? 'Copied ✓' : 'Copy'}
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--iwp-muted)', lineHeight: 1.6 }}>
                            Hold SOL, ETH, BTC, BNB, ADA, or USDC on Base/Arbitrum/Polygon? Pick
                            your token below—NEAR Intents converts and delivers exact{' '}
                            <strong>
                              {invoice.amount} {invoice.asset}
                            </strong>{' '}
                            to {invoice.recipientHandle} automatically.
                          </p>
                          <div>
                            <label className="iwp-label" htmlFor="iwp-xc-select">
                              Pay From Token &amp; Chain
                            </label>
                            <select
                              id="iwp-xc-select"
                              className="iwp-input"
                              value={crossOriginId}
                              onChange={(e) => {
                                setCrossOriginId(e.target.value);
                                setCrossError(null);
                              }}
                            >
                              {availableCrossChainOrigins.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          {(() => {
                            const activeOrigin =
                              availableCrossChainOrigins.find((o) => o.id === crossOriginId) ||
                              availableCrossChainOrigins[0] ||
                              CRYPTO_ORIGINS[0]!;
                            return (
                              <div>
                                <button
                                  type="button"
                                  className="iwp-preset-btn"
                                  onClick={() => setShowCrossRefundInput((v) => !v)}
                                  style={{ fontSize: 12 }}
                                >
                                  {showCrossRefundInput
                                    ? 'Hide optional refund address'
                                    : `+ Custom ${getCrossChainDisplayLabel(activeOrigin.chain)} refund address (optional)`}
                                </button>
                                {showCrossRefundInput && (
                                  <div style={{ marginTop: 8 }}>
                                    <label className="iwp-label" htmlFor="iwp-xc-refund-invoice">
                                      {getCrossChainDisplayLabel(activeOrigin.chain)} Refund Address{' '}
                                      <span style={{ fontWeight: 450, color: 'var(--iwp-subtle)' }}>
                                        (optional)
                                      </span>
                                    </label>
                                    <input
                                      id="iwp-xc-refund-invoice"
                                      type="text"
                                      className="iwp-input"
                                      style={{ fontFamily: 'var(--iw-font-mono)', fontSize: 13 }}
                                      value={crossRefundAddress}
                                      onChange={(e) => {
                                        setCrossRefundAddress(e.target.value);
                                        setCrossError(null);
                                      }}
                                      placeholder={getCrossChainRefundPlaceholder(activeOrigin.chain)}
                                      spellCheck={false}
                                      autoComplete="off"
                                    />
                                    <div style={{ fontSize: 11.5, color: 'var(--iwp-muted)', marginTop: 5 }}>
                                      Leave blank to let NEAR Intents handle everything automatically with zero wallet extensions.
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                          {crossError && <div className="iwp-error">{crossError}</div>}
                          <button
                            type="button"
                            className="iwp-btn-primary"
                            disabled={crossLoading}
                            onClick={handleGenerateCrossChain}
                          >
                            {crossLoading
                              ? 'Quoting Cross-Chain Deposit…'
                              : 'Generate Cross-Chain Deposit Address →'}
                          </button>
                        </>
                      )}

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          className="iwp-preset-btn"
                          onClick={() => setCryptoInvoiceMode('direct')}
                        >
                          Pay directly on {formatChainName(invoice.settlementChain)} instead
                        </button>
                        <Link
                          href={`/login?next=${encodeURIComponent(`/?pay=${invoice.recipientUsername}&amount=${invoice.amount}&asset=${invoice.asset}`)}`}
                          style={{ fontSize: 12, color: 'var(--iwp-accent)', fontWeight: 560, textDecoration: 'none' }}
                        >
                          Open in iWallet Studio →
                        </Link>
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Footer Bar (compact) */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    paddingTop: 8,
                    borderTop: '1px solid var(--iwp-border)',
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 11,
                      color: 'var(--iwp-subtle)',
                    }}
                  >
                    {lastCheckedAt
                      ? `Last checked ${new Date(lastCheckedAt).toLocaleTimeString()}`
                      : 'Polling every 4s'}
                  </span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="iwp-btn-ghost"
                      disabled={checkingNow}
                      onClick={handleManualCheck}
                    >
                      {checkingNow ? 'Checking…' : 'Check Payment Now'}
                    </button>
                    {isOwnerSession && (
                      <button
                        type="button"
                        className="iwp-btn-ghost"
                        disabled={cancelling}
                        onClick={handleCancelInvoice}
                      >
                        {cancelling ? 'Closing…' : 'Cancel Invoice'}
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}

            <div className="iwp-no-print iwp-footnote">
              Non-custodial on-chain settlement ·{' '}
              <Link href="/terms#service-fees" style={{ color: 'var(--iwp-muted)' }}>
                Fee Schedule
              </Link>{' '}
              ·{' '}
              <Link href="/login" style={{ color: 'var(--iwp-muted)' }}>
                Get your own /pay/@username link
              </Link>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
