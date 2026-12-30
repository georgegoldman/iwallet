'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { formatFeeRatePct } from '../lib/platformFeeMath';
import {
  downloadProfessionalReceipt,
  printProfessionalReceipt,
  type ProfessionalReceiptData,
} from '../lib/professionalReceipt';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

export interface NigerianBankOption {
  code: string;
  name: string;
  shortName: string;
}

export interface LinqOfframpPlatformFeeClient {
  enabled: boolean;
  tierId: string;
  ratePct: number;
  rateBps: number;
  notionalUsd: number;
  feeAsset: number;
  feeUsd: number;
  feeNgn: number;
  treasuryAddress: string | null;
}

export interface LinqOfframpQuoteClient {
  chain: 'sui' | 'stellar';
  coin: 'usdc' | 'xlm';
  receiveSymbol: 'USDC' | 'XLM';
  currency: 'NGN';
  amountNGN: number;
  estimatedCryptoAmount: number;
  rateNgnPerAsset: number;
  ngnPerUsd: number;
  xlmUsdPrice?: number;
  platformFee: LinqOfframpPlatformFeeClient;
  fetchedAt: string;
}

export interface LinqOfframpOrderClient {
  id: string;
  customerRef: string;
  chain: 'sui' | 'stellar';
  coin: 'usdc' | 'xlm';
  coinType: string;
  walletAddress: string;
  amountStableCoin: number;
  grossVaultAmount?: number;
  grossVaultAmountRaw?: string;
  amountNGN: number;
  rate: number;
  currency: 'NGN';
  bankAccount: string;
  bankCode: string;
  bankName: string;
  accountName: string;
  refundAddress: string;
  sep7Uri?: string | null;
  platformFee?: LinqOfframpPlatformFeeClient;
  status: string;
  terminal: boolean;
  completed: boolean;
  failed: boolean;
  depositTxHash?: string | null;
  payoutRef?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuickVaultSendPayload {
  chain: 'sui' | 'stellar';
  coin: 'usdc' | 'xlm';
  amount: number;
  destinationAddress: string;
  orderId: string;
  amountNGN: number;
  bankName: string;
  bankAccount: string;
}

export interface NairaOfframpCardProps {
  defaultChain?: 'sui' | 'stellar';
  suiRefundAddress?: string | null;
  stellarRefundAddress?: string | null;
  userHandle?: string | null;
  userEmail?: string | null;
  userDisplayName?: string | null;
  isMobile?: boolean;
  compact?: boolean;
  onQuickVaultSend?: (payload: QuickVaultSendPayload) => void;
  onOrderCompleted?: (order: LinqOfframpOrderClient) => void;
}

const FALLBACK_BANKS: NigerianBankOption[] = [
  { code: '058', name: 'Guaranty Trust Bank', shortName: 'GTBank' },
  { code: '033', name: 'United Bank for Africa', shortName: 'UBA' },
  { code: '044', name: 'Access Bank', shortName: 'Access' },
  { code: '057', name: 'Zenith Bank', shortName: 'Zenith' },
  { code: '011', name: 'First Bank of Nigeria', shortName: 'First Bank' },
  { code: '100004', name: 'OPay Digital Services', shortName: 'OPay' },
  { code: '100033', name: 'PalmPay', shortName: 'PalmPay' },
  { code: '090267', name: 'Kuda Microfinance Bank', shortName: 'Kuda' },
  { code: '090405', name: 'Moniepoint Microfinance Bank', shortName: 'Moniepoint' },
  { code: '070', name: 'Fidelity Bank', shortName: 'Fidelity' },
  { code: '214', name: 'First City Monument Bank', shortName: 'FCMB' },
  { code: '035', name: 'Wema Bank', shortName: 'Wema' },
];

const LAST_BANK_STORAGE_KEY = 'iwallet_last_offramp_bank_v1';
const NGN_PRESETS = [2000, 5000, 10000, 25000, 50000] as const;
const USD_PRESETS = [0.5, 1, 5, 10, 25] as const;

type AssetChoice = 'sui_usdc' | 'stellar_usdc' | 'stellar_xlm';

function choiceToPair(choice: AssetChoice): { chain: 'sui' | 'stellar'; coin: 'usdc' | 'xlm' } {
  if (choice === 'stellar_xlm') return { chain: 'stellar', coin: 'xlm' };
  if (choice === 'stellar_usdc') return { chain: 'stellar', coin: 'usdc' };
  return { chain: 'sui', coin: 'usdc' };
}

function loadSavedBankDetails(): { bankCode: string; bankAccount: string; accountName: string } {
  if (typeof window === 'undefined') {
    return { bankCode: '058', bankAccount: '', accountName: '' };
  }
  try {
    const raw = window.localStorage.getItem(LAST_BANK_STORAGE_KEY);
    if (!raw) return { bankCode: '058', bankAccount: '', accountName: '' };
    const parsed = JSON.parse(raw) as Partial<{
      bankCode: string;
      bankAccount: string;
      accountName: string;
    }>;
    return {
      bankCode: typeof parsed.bankCode === 'string' && parsed.bankCode ? parsed.bankCode : '058',
      bankAccount:
        typeof parsed.bankAccount === 'string'
          ? parsed.bankAccount.replace(/\D/g, '').slice(0, 10)
          : '',
      accountName: typeof parsed.accountName === 'string' ? parsed.accountName : '',
    };
  } catch {
    return { bankCode: '058', bankAccount: '', accountName: '' };
  }
}

export default function NairaOfframpCard({
  defaultChain = 'sui',
  suiRefundAddress,
  stellarRefundAddress,
  userHandle,
  userEmail,
  userDisplayName,
  isMobile = false,
  compact = false,
  onQuickVaultSend,
  onOrderCompleted,
}: NairaOfframpCardProps) {
  const [assetChoice, setAssetChoice] = useState<AssetChoice>(
    defaultChain === 'stellar' ? 'stellar_xlm' : 'sui_usdc'
  );
  const { chain, coin } = useMemo(() => choiceToPair(assetChoice), [assetChoice]);
  const coinSymbol = coin === 'xlm' ? 'XLM' : 'USDC';

  const [inputUnit, setInputUnit] = useState<'usd' | 'ngn'>('usd');
  const [amountInputStr, setAmountInputStr] = useState<string>('5');
  const [liveNgnPerUsd, setLiveNgnPerUsd] = useState<number>(1525);
  const [banks, setBanks] = useState<NigerianBankOption[]>(FALLBACK_BANKS);
  const [bankCode, setBankCode] = useState<string>('058');
  const [bankAccount, setBankAccount] = useState<string>('');
  const [accountName, setAccountName] = useState<string>('');
  const [showThirdPartyName, setShowThirdPartyName] = useState<boolean>(false);
  const [customRefundAddr, setCustomRefundAddr] = useState<string>('');

  const [quote, setQuote] = useState<LinqOfframpQuoteClient | null>(null);
  const [loadingQuote, setLoadingQuote] = useState<boolean>(false);
  const [configured, setConfigured] = useState<boolean | null>(null);

  const [needsKyc, setNeedsKyc] = useState<boolean>(false);
  const [kycFirstName, setKycFirstName] = useState<string>('');
  const [kycLastName, setKycLastName] = useState<string>('');
  const [kycEmail, setKycEmail] = useState<string>(userEmail || '');
  const [kycPhone, setKycPhone] = useState<string>('');
  const [kycNin, setKycNin] = useState<string>('');

  const [busy, setBusy] = useState<boolean>(false);
  const [checkingStatus, setCheckingStatus] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [activeOrder, setActiveOrder] = useState<LinqOfframpOrderClient | null>(null);
  const [historyOrders, setHistoryOrders] = useState<LinqOfframpOrderClient[]>([]);
  const [showHistory, setShowHistory] = useState<boolean>(false);

  const completedNotifiedRef = useRef<Set<string>>(new Set());

  // Sync saved bank details & default chain on mount
  useEffect(() => {
    const saved = loadSavedBankDetails();
    setBankCode(saved.bankCode);
    setBankAccount(saved.bankAccount);
    setAccountName(saved.accountName);
    const parts = String(userDisplayName || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length > 0 && !kycFirstName) setKycFirstName(parts[0]!);
    if (parts.length > 1 && !kycLastName) setKycLastName(parts.slice(1).join(' '));
    if (userEmail && !kycEmail) setKycEmail(userEmail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setAssetChoice(defaultChain === 'stellar' ? 'stellar_xlm' : 'sui_usdc');
  }, [defaultChain]);

  // Fetch Nigerian bank directory + user's recent offramp history
  useEffect(() => {
    let cancelled = false;
    const baseUrl = getBackendBaseUrl();
    Promise.all([
      fetch(`${baseUrl}/api/naira/banks`, { cache: 'no-store' })
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
      backendFetch(`${baseUrl}/api/naira/offramp/orders`, { cache: 'no-store' })
        .then((r) => r.json().catch(() => null))
        .catch(() => null),
    ]).then(([banksJson, ordersJson]) => {
      if (cancelled) return;
      if (Array.isArray(banksJson?.banks) && banksJson.banks.length > 0) {
        setBanks(banksJson.banks as NigerianBankOption[]);
      }
      if (typeof ordersJson?.configured === 'boolean') {
        setConfigured(ordersJson.configured);
      }
      if (Array.isArray(ordersJson?.orders)) {
        setHistoryOrders(ordersJson.orders as LinqOfframpOrderClient[]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const resolvedAmountNgn = useMemo(() => {
    const raw = Number(amountInputStr);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return inputUnit === 'usd' ? Number((raw * liveNgnPerUsd).toFixed(2)) : Number(raw.toFixed(2));
  }, [amountInputStr, inputUnit, liveNgnPerUsd]);

  // Live debounced quote for current pair + resolved NGN amount
  useEffect(() => {
    const amt = resolvedAmountNgn;
    if (!Number.isFinite(amt) || amt < 100) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoadingQuote(true);
      const qs = new URLSearchParams({
        chain,
        coin,
        amountNgn: String(amt),
      });
      backendFetch(`${getBackendBaseUrl()}/api/naira/offramp/quote?${qs.toString()}`, {
        cache: 'no-store',
      })
        .then((r) => r.json().catch(() => null))
        .then((json) => {
          if (cancelled) return;
          if (typeof json?.configured === 'boolean') setConfigured(json.configured);
          if (json?.ok && json?.quote) {
            const q = json.quote as LinqOfframpQuoteClient;
            setQuote(q);
            if (Number.isFinite(q.ngnPerUsd) && q.ngnPerUsd > 100) {
              setLiveNgnPerUsd(q.ngnPerUsd);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingQuote(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [chain, coin, resolvedAmountNgn]);

  // Auto-poll active non-terminal offramp order every 8s
  useEffect(() => {
    if (!activeOrder?.id || activeOrder.terminal) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await backendFetch(
          `${getBackendBaseUrl()}/api/naira/offramp/status?orderId=${encodeURIComponent(activeOrder.id)}`,
          { cache: 'no-store' }
        );
        const json = await res.json().catch(() => null);
        if (cancelled || !res.ok || !json?.ok) return;
        setActiveOrder((prev) => {
          if (!prev || prev.id !== activeOrder.id) return prev;
          const next: LinqOfframpOrderClient = {
            ...prev,
            status: String(json.status || prev.status),
            terminal: Boolean(json.terminal),
            completed: Boolean(json.completed),
            failed: Boolean(json.failed),
            depositTxHash: json.depositTxHash ?? prev.depositTxHash ?? null,
            payoutRef: json.payoutRef ?? prev.payoutRef ?? null,
          };
          if (next.completed && !completedNotifiedRef.current.has(next.id)) {
            completedNotifiedRef.current.add(next.id);
            onOrderCompleted?.(next);
          }
          return next;
        });
      } catch {
        // silent background poll
      }
    };
    const interval = window.setInterval(() => void poll(), 8000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeOrder?.id, activeOrder?.terminal, onOrderCompleted]);

  const effectiveRefundAddress =
    chain === 'sui'
      ? (suiRefundAddress || '').trim()
      : (stellarRefundAddress || customRefundAddr || '').trim();

  const selectedBank = useMemo(
    () => banks.find((b) => b.code === bankCode) || banks[0] || FALLBACK_BANKS[0]!,
    [banks, bankCode]
  );

  const handleCopy = (key: string, value: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

  const buildOfframpReceipt = (ord: LinqOfframpOrderClient): ProfessionalReceiptData => {
    const sym = ord.coin === 'xlm' ? 'XLM' : 'USDC';
    const cleanHandle = String(userHandle || '')
      .replace(/\.iwallet\.sui$/i, '')
      .replace(/^@+/, '')
      .trim();
    return {
      receiptNumber: `LQ-OUT-${ord.id.slice(0, 8).toUpperCase()}`,
      invoiceCode: ord.id,
      status: ord.completed
        ? 'PAID'
        : ord.failed
          ? 'FAILED'
          : String(ord.status || 'INITIATED').toUpperCase(),
      title: `₦ Naira Bank Payout (${sym} → NGN)`,
      settledAtIso: ord.updatedAt || ord.createdAt || new Date().toISOString(),
      createdAtIso: ord.createdAt || null,
      recipientHandle: cleanHandle ? `@${cleanHandle}` : null,
      recipientDomain: cleanHandle ? `${cleanHandle}.iwallet.sui` : null,
      recipientAddress: ord.walletAddress,
      payerName: ord.accountName,
      payerBankName: ord.bankName,
      virtualAccountNumber: ord.bankAccount,
      virtualAccountName: ord.accountName,
      settledAmount: ord.amountStableCoin,
      settledAsset: sym,
      settlementChain: ord.chain,
      settlementNetwork: 'mainnet',
      paymentRailLabel: `₦ Naira Offramp → ${ord.bankName} (Linq)`,
      fiatCurrency: 'NGN',
      fiatTotalPaid: ord.amountNGN,
      fxRateNgn: ord.rate,
      baseValueNgn: ord.amountNGN,
      bankRailFeeNgn: 0,
      iwalletFeeNgn: ord.platformFee?.feeNgn ?? 0,
      iwalletFeeRatePct: ord.platformFee?.ratePct ?? null,
      iwalletFeeTier: ord.platformFee?.tierId ?? null,
      txHash: ord.depositTxHash || ord.payoutRef || null,
      explorerUrl: ord.depositTxHash
        ? ord.chain === 'sui'
          ? `https://suiscan.xyz/mainnet/tx/${ord.depositTxHash}`
          : `https://stellar.expert/explorer/public/tx/${ord.depositTxHash}`
        : null,
    };
  };

  const handleCreateOfframp = async () => {
    setError(null);
    const amtNgn = resolvedAmountNgn;
    if (!Number.isFinite(amtNgn) || amtNgn < 500) {
      const minUsd = (500 / liveNgnPerUsd).toFixed(2);
      setError(`Enter a payout amount of at least ₦500 (≈ $${minUsd}).`);
      return;
    }
    const cleanAcct = bankAccount.replace(/\D/g, '');
    if (!/^\d{10}$/.test(cleanAcct)) {
      setError('Enter a valid 10-digit Nigerian NUBAN account number.');
      return;
    }
    if (!effectiveRefundAddress) {
      setError(
        chain === 'sui'
          ? 'Your Sui Vault is not activated yet.'
          : 'Enter your Stellar G... refund address (or activate your Stellar Vault).'
      );
      return;
    }

    const cleanNin = kycNin.replace(/\D/g, '');
    if (needsKyc) {
      if (!kycFirstName.trim() || !kycLastName.trim()) {
        setError('Enter your legal first and last name for one-time Linq NIN verification.');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(kycEmail.trim())) {
        setError('Enter a valid email address for Linq verification.');
        return;
      }
      if (!/^\d{11}$/.test(cleanNin)) {
        setError('Enter your 11-digit Nigerian NIN to unlock Naira cash-outs.');
        return;
      }
    }

    // Persist bank details for instant 1-tap reuse next time
    try {
      window.localStorage.setItem(
        LAST_BANK_STORAGE_KEY,
        JSON.stringify({
          bankCode: selectedBank.code,
          bankAccount: cleanAcct,
          accountName: accountName.trim(),
        })
      );
    } catch {
      // ignore storage quota
    }

    setBusy(true);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/naira/offramp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountNGN: amtNgn,
          chain,
          coin,
          bankAccount: cleanAcct,
          bankCode: selectedBank.code,
          bankName: selectedBank.name,
          ...(accountName.trim() ? { accountName: accountName.trim() } : {}),
          refundAddress: effectiveRefundAddress,
          currency: 'NGN',
          ...(needsKyc
            ? {
                firstName: kycFirstName.trim(),
                lastName: kycLastName.trim(),
                email: kycEmail.trim().toLowerCase(),
                phone: kycPhone.trim() || undefined,
                nin: cleanNin,
              }
            : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 428 || json?.code === 'kyc_required') {
        setNeedsKyc(true);
        setError(
          String(
            json?.error ||
              'One-time Nigerian NIN verification is required by Linq before cashing out to a bank account.'
          )
        );
        return;
      }
      if (!res.ok || !json?.ok || !json?.order) {
        throw new Error(json?.error || json?.message || 'Unable to create ₦ Naira cash-out order.');
      }
      const created = json.order as LinqOfframpOrderClient;
      setNeedsKyc(false);
      setKycNin('');
      setActiveOrder(created);
      setHistoryOrders((prev) => [created, ...prev.filter((o) => o.id !== created.id)].slice(0, 30));
      // Immediately fund from the user's vault (auto-aggregating Sui + Stellar if needed) — zero manual send!
      if (onQuickVaultSend && !created.terminal) {
        onQuickVaultSend({
          chain: created.chain,
          coin: created.coin,
          amount: created.grossVaultAmount ?? created.amountStableCoin,
          destinationAddress: created.walletAddress,
          orderId: created.id,
          amountNGN: created.amountNGN,
          bankName: created.bankName,
          bankAccount: created.bankAccount,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create ₦ Naira cash-out order.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckStatus = async () => {
    if (!activeOrder?.id || checkingStatus) return;
    setCheckingStatus(true);
    setError(null);
    try {
      const res = await backendFetch(
        `${getBackendBaseUrl()}/api/naira/offramp/status?orderId=${encodeURIComponent(activeOrder.id)}`,
        { cache: 'no-store' }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not refresh payout status.');
      }
      setActiveOrder((prev) => {
        if (!prev) return prev;
        const next: LinqOfframpOrderClient = {
          ...prev,
          status: String(json.status || prev.status),
          terminal: Boolean(json.terminal),
          completed: Boolean(json.completed),
          failed: Boolean(json.failed),
          depositTxHash: json.depositTxHash ?? prev.depositTxHash ?? null,
          payoutRef: json.payoutRef ?? prev.payoutRef ?? null,
        };
        if (next.completed && !completedNotifiedRef.current.has(next.id)) {
          completedNotifiedRef.current.add(next.id);
          onOrderCompleted?.(next);
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh payout status.');
    } finally {
      setCheckingStatus(false);
    }
  };

  const containerStyle: React.CSSProperties = compact
    ? {
        padding: '12px 14px',
        borderRadius: 'var(--hig-radius-md, 14px)',
        background: 'var(--hig-surface-secondary)',
        border: '1px solid var(--hig-separator)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }
    : {
        background: 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        borderRadius: 20,
        padding: isMobile ? 18 : 22,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      };

  if (configured === false) {
    return (
      <div style={containerStyle}>
        <div style={{ fontSize: 15, fontWeight: 650, color: 'var(--hig-label)' }}>
          Cash Out to ₦ Nigerian Bank
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--hig-label-secondary)', lineHeight: 1.5 }}>
          Direct crypto-to-Naira bank payouts via Linq will activate automatically once{' '}
          <code>LINQ_API_KEY</code> is configured on the server.
        </div>
      </div>
    );
  }

  return (
    <div className="iw-offramp-card" style={containerStyle}>
      <style>{`
        .iw-offramp-group {
          border-radius: 12px;
          background: var(--hig-surface);
          border: 1px solid var(--hig-separator);
          overflow: hidden;
        }
        .iw-offramp-row-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          border-bottom: 1px solid var(--hig-separator);
        }
        .iw-offramp-cell {
          display: flex;
          flex-direction: column;
          justify-content: center;
          min-width: 0;
          min-height: 46px;
          padding: 6px 12px;
          transition: background 0.14s ease, box-shadow 0.14s ease;
        }
        .iw-offramp-row-2 .iw-offramp-cell + .iw-offramp-cell {
          border-left: 1px solid var(--hig-separator);
        }
        .iw-offramp-cell:focus-within {
          background: var(--hig-surface-secondary);
          box-shadow: inset 0 0 0 1.5px var(--hig-tint);
        }
        .iw-offramp-lbl {
          font-size: 12px;
          font-weight: 560;
          color: var(--hig-label-secondary);
          line-height: 1.2;
        }
        .iw-offramp-inp {
          width: 100%;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          color: var(--hig-label);
          font-family: inherit;
          font-size: 13.5px;
          font-weight: 540;
          line-height: 1.3;
          padding: 2px 0 0;
        }
        .iw-offramp-inp::placeholder {
          color: var(--hig-label-tertiary);
          font-weight: 420;
        }
        @media (max-width: 560px) {
          .iw-offramp-row-2 {
            grid-template-columns: 1fr;
          }
          .iw-offramp-row-2 .iw-offramp-cell + .iw-offramp-cell {
            border-left: none;
            border-top: 1px solid var(--hig-separator);
          }
          .iw-offramp-cell {
            min-height: 52px;
          }
          .iw-offramp-inp {
            font-size: 16px;
          }
        }
      `}</style>

      {/* Header + History Toggle */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--hig-label)' }}>
            Cash Out to ₦ Nigerian Bank
          </div>
          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
            Send Sui USDC, Stellar USDC, or native XLM → instant Naira bank payout
          </div>
        </div>
        {historyOrders.length > 0 && !activeOrder && (
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            style={{
              minHeight: 32,
              padding: '0 11px',
              borderRadius: 'var(--hig-radius-pill, 9999px)',
              border: '1px solid var(--hig-separator)',
              background: showHistory ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
              color: showHistory ? 'var(--hig-tint)' : 'var(--hig-label)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {showHistory ? 'Back' : `History (${historyOrders.length})`}
          </button>
        )}
      </div>

      {activeOrder ? (
        /* Active Offramp Settlement Instructions */
        <div
          style={{
            borderRadius: 14,
            background: compact ? 'var(--hig-surface)' : 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '12px 14px',
              borderBottom: '1px solid var(--hig-separator)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  color: 'var(--hig-label)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {activeOrder.completed
                  ? `₦${Number(activeOrder.amountNGN || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })} Delivered`
                  : `Send ${activeOrder.amountStableCoin} ${activeOrder.coin === 'xlm' ? 'XLM' : 'USDC'}`}
              </div>
              <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                {activeOrder.completed
                  ? `Sent to ${activeOrder.bankName} · ${activeOrder.bankAccount}${activeOrder.accountName ? ` (${activeOrder.accountName})` : ''}`
                  : `Pays ₦${Number(activeOrder.amountNGN || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })} to ${activeOrder.bankName} · ${activeOrder.bankAccount}`}
              </div>
            </div>
            <span
              style={{
                fontSize: 12,
                fontWeight: 650,
                padding: '4px 10px',
                borderRadius: 999,
                background: activeOrder.completed
                  ? 'var(--hig-green-soft)'
                  : activeOrder.failed
                    ? 'rgba(239, 68, 68, 0.14)'
                    : 'var(--hig-fill-secondary)',
                color: activeOrder.completed
                  ? 'var(--hig-green)'
                  : activeOrder.failed
                    ? 'var(--hig-red)'
                    : 'var(--hig-label)',
                textTransform: 'capitalize',
                flexShrink: 0,
              }}
            >
              {activeOrder.completed ? 'Delivered ✓' : activeOrder.status}
            </span>
          </div>

          <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {activeOrder.completed && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 11,
                  background: 'var(--hig-green-soft)',
                  border: '1px solid var(--hig-green-border)',
                  fontSize: 12.5,
                  color: 'var(--hig-label)',
                  lineHeight: 1.48,
                }}
              >
                All set!{' '}
                <strong>
                  ₦{Number(activeOrder.amountNGN || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>{' '}
                has been delivered to <strong>{activeOrder.bankName}</strong> ({activeOrder.bankAccount}) from{' '}
                <strong>
                  {activeOrder.amountStableCoin} {activeOrder.coin === 'xlm' ? 'XLM' : 'USDC'}
                </strong>
                . Thank you for using iWallet — your official receipt is ready below.
              </div>
            )}
            {/* QR + Exact Deposit Address */}
            {!activeOrder.completed && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: isMobile ? 'column' : 'row',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <div
                  style={{
                    padding: 7,
                    borderRadius: 12,
                    background: '#ffffff',
                    boxShadow: 'var(--hig-shadow-sm)',
                    flexShrink: 0,
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=116x116&margin=4&data=${encodeURIComponent(
                      activeOrder.chain === 'stellar' && activeOrder.sep7Uri
                        ? activeOrder.sep7Uri
                        : activeOrder.walletAddress
                    )}`}
                    alt="Linq offramp deposit QR"
                    width={116}
                    height={116}
                    style={{ display: 'block', borderRadius: 5 }}
                  />
                </div>

                <div style={{ flex: 1, minWidth: 0, width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: compact ? 'var(--hig-surface-secondary)' : 'var(--hig-surface)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                        Exact {activeOrder.coin === 'xlm' ? 'Native XLM' : `${activeOrder.chain.toUpperCase()} USDC`} Amount
                      </div>
                      <div
                        style={{
                          fontFamily: 'var(--iw-font-mono)',
                          fontSize: 14.5,
                          fontWeight: 700,
                          color: 'var(--hig-label)',
                        }}
                      >
                        {activeOrder.amountStableCoin} {activeOrder.coin === 'xlm' ? 'XLM' : 'USDC'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('amt', String(activeOrder.amountStableCoin))}
                      style={{
                        minHeight: 32,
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
                      {copiedKey === 'amt' ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: compact ? 'var(--hig-surface-secondary)' : 'var(--hig-surface)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                        Linq {activeOrder.chain === 'sui' ? 'Sui' : 'Stellar'} Deposit Address
                      </div>
                      <code
                        style={{
                          display: 'block',
                          fontSize: 12,
                          fontFamily: 'var(--iw-font-mono)',
                          color: 'var(--hig-label)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {activeOrder.walletAddress}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('addr', activeOrder.walletAddress)}
                      style={{
                        minHeight: 32,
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
                      {copiedKey === 'addr' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Locked Rate, Bank Details & Progressive Fee */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                fontSize: 12,
                color: 'var(--hig-label-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span>
                Locked Rate ₦{Number(activeOrder.rate || 0).toLocaleString('en-NG')}/
                {activeOrder.coin === 'xlm' ? 'XLM' : 'USDC'} · {activeOrder.accountName}
              </span>
              {activeOrder.platformFee?.enabled && activeOrder.platformFee.feeNgn > 0 && (
                <strong style={{ color: 'var(--hig-label)', fontWeight: 600 }}>
                  iWallet ({formatFeeRatePct(activeOrder.platformFee.ratePct)} ·{' '}
                  {activeOrder.platformFee.tierId}) ₦
                  {activeOrder.platformFee.feeNgn.toLocaleString('en-NG', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </strong>
              )}
            </div>

            {error && (
              <div style={{ fontSize: 12, color: 'var(--hig-red)', lineHeight: 1.45 }}>
                {error}
              </div>
            )}

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {!activeOrder.terminal && onQuickVaultSend && (
                <button
                  type="button"
                  onClick={() =>
                    onQuickVaultSend({
                      chain: activeOrder.chain,
                      coin: activeOrder.coin,
                      amount: activeOrder.grossVaultAmount ?? activeOrder.amountStableCoin,
                      destinationAddress: activeOrder.walletAddress,
                      orderId: activeOrder.id,
                      amountNGN: activeOrder.amountNGN,
                      bankName: activeOrder.bankName,
                      bankAccount: activeOrder.bankAccount,
                    })
                  }
                  style={{
                    flex: '1 1 200px',
                    minHeight: 44,
                    padding: '0 16px',
                    borderRadius: 'var(--hig-radius-pill, 9999px)',
                    border: 'none',
                    background: 'var(--hig-green)',
                    color: '#ffffff',
                    fontSize: 13.5,
                    fontWeight: 640,
                    cursor: 'pointer',
                  }}
                >
                  Send {activeOrder.amountStableCoin} {activeOrder.coin === 'xlm' ? 'XLM' : 'USDC'} from My Vault →
                </button>
              )}

              {activeOrder.completed ? (
                <>
                  <button
                    type="button"
                    onClick={() => printProfessionalReceipt(buildOfframpReceipt(activeOrder))}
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
                    onClick={() => downloadProfessionalReceipt(buildOfframpReceipt(activeOrder))}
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
                  disabled={checkingStatus}
                  onClick={() => void handleCheckStatus()}
                  style={{
                    flex: onQuickVaultSend ? '0 1 auto' : 1,
                    minHeight: 42,
                    padding: '0 14px',
                    borderRadius: 'var(--hig-radius-pill, 9999px)',
                    border: onQuickVaultSend ? '1px solid var(--hig-separator)' : 'none',
                    background: onQuickVaultSend ? 'var(--hig-surface)' : 'var(--hig-tint)',
                    color: onQuickVaultSend ? 'var(--hig-label)' : '#ffffff',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: checkingStatus ? 'wait' : 'pointer',
                  }}
                >
                  {checkingStatus ? 'Checking…' : 'Check Status'}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setActiveOrder(null);
                  setError(null);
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
                New Cash Out
              </button>
            </div>
          </div>
        </div>
      ) : showHistory ? (
        /* Recent Cash-Out History */
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxHeight: 280,
            overflowY: 'auto',
          }}
        >
          {historyOrders.map((ord) => {
            const sym = ord.coin === 'xlm' ? 'XLM' : 'USDC';
            return (
              <div
                key={ord.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: 11,
                  background: compact ? 'var(--hig-surface)' : 'var(--hig-surface-secondary)',
                  border: '1px solid var(--hig-separator)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--hig-label)' }}>
                    ₦{Number(ord.amountNGN || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}{' '}
                    ← {ord.amountStableCoin} {sym}
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--hig-label-secondary)',
                      marginTop: 2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ord.bankName} · {ord.bankAccount} ·{' '}
                    <span
                      style={{
                        color: ord.completed
                          ? 'var(--hig-green)'
                          : ord.failed
                            ? 'var(--hig-red)'
                            : 'var(--hig-label-secondary)',
                        fontWeight: ord.completed ? 650 : 500,
                        textTransform: 'capitalize',
                      }}
                    >
                      {ord.completed ? 'Delivered ✓' : ord.status}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveOrder(ord);
                      setShowHistory(false);
                    }}
                    style={{
                      minHeight: 32,
                      padding: '0 10px',
                      borderRadius: 999,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-fill-secondary)',
                      color: 'var(--hig-label)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    View
                  </button>
                  <button
                    type="button"
                    onClick={() => printProfessionalReceipt(buildOfframpReceipt(ord))}
                    style={{
                      minHeight: 32,
                      padding: '0 10px',
                      borderRadius: 999,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-surface)',
                      color: 'var(--hig-tint)',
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
        /* Create Offramp Order Form */
        <>
          {/* Source Vault & Asset Selector */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 6,
            }}
          >
            {(
              [
                { id: 'sui_usdc' as const, label: 'USDC · Sui', icon: 'sui' as const },
                { id: 'stellar_usdc' as const, label: 'USDC · Stellar', icon: 'stellar' as const },
                { id: 'stellar_xlm' as const, label: 'XLM · Stellar', icon: 'stellar' as const },
              ] as const
            ).map((opt) => {
              const active = assetChoice === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setAssetChoice(opt.id);
                    setError(null);
                  }}
                  style={{
                    minHeight: 38,
                    padding: '0 8px',
                    borderRadius: 10,
                    border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                    background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                    color: 'var(--hig-label)',
                    fontSize: 12,
                    fontWeight: active ? 640 : 520,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    cursor: 'pointer',
                  }}
                >
                  {opt.icon === 'sui' ? (
                    <SuiLogo size={13} variant="brand" />
                  ) : (
                    <StellarLogo size={13} variant="brand" />
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {opt.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Payout Amount in USD or NGN + Quick Presets */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <label
                  htmlFor="iw-offramp-amount-ngn"
                  style={{ fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)' }}
                >
                  Cash Out Amount
                </label>
                <div
                  role="tablist"
                  aria-label="Amount currency"
                  style={{
                    display: 'inline-flex',
                    padding: 2,
                    borderRadius: 999,
                    background: 'var(--hig-fill-secondary)',
                    gap: 2,
                  }}
                >
                  {(['usd', 'ngn'] as const).map((unit) => {
                    const active = inputUnit === unit;
                    return (
                      <button
                        key={unit}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          if (unit === inputUnit) return;
                          const cur = Number(amountInputStr);
                          if (Number.isFinite(cur) && cur > 0) {
                            if (unit === 'ngn') {
                              setAmountInputStr(String(Math.round(cur * liveNgnPerUsd)));
                            } else {
                              setAmountInputStr(String(Number((cur / liveNgnPerUsd).toFixed(2))));
                            }
                          } else {
                            setAmountInputStr(unit === 'usd' ? '5' : '5000');
                          }
                          setInputUnit(unit);
                        }}
                        style={{
                          minHeight: 22,
                          padding: '0 8px',
                          borderRadius: 999,
                          border: 'none',
                          background: active ? 'var(--hig-surface)' : 'transparent',
                          color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                          fontSize: 11.5,
                          fontWeight: active ? 640 : 520,
                          cursor: 'pointer',
                        }}
                      >
                        {unit === 'usd' ? '$ USD' : '₦ NGN'}
                      </button>
                    );
                  })}
                </div>
              </div>
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--hig-label-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {loadingQuote
                  ? 'Fetching live rate…'
                  : quote
                    ? `1 ${coinSymbol} ≈ ₦${Number(quote.rateNgnPerAsset).toLocaleString('en-NG', {
                        maximumFractionDigits: 2,
                      })}`
                    : ''}
              </span>
            </div>

            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: 12,
                  fontSize: 15,
                  fontWeight: 700,
                  color: 'var(--hig-green)',
                  pointerEvents: 'none',
                }}
              >
                {inputUnit === 'usd' ? '$' : '₦'}
              </span>
              <input
                id="iw-offramp-amount-ngn"
                type="number"
                inputMode="decimal"
                min={inputUnit === 'usd' ? '0.35' : '500'}
                step={inputUnit === 'usd' ? '0.5' : '100'}
                value={amountInputStr}
                onChange={(e) => setAmountInputStr(e.target.value)}
                style={{
                  width: '100%',
                  minHeight: isMobile ? 44 : 40,
                  padding: quote || resolvedAmountNgn > 0 ? '0 148px 0 28px' : '0 12px 0 28px',
                  borderRadius: 11,
                  border: '1px solid var(--hig-separator)',
                  background: 'var(--hig-surface)',
                  color: 'var(--hig-label)',
                  fontSize: isMobile ? 16 : 15,
                  fontWeight: 640,
                  fontVariantNumeric: 'tabular-nums',
                  boxSizing: 'border-box',
                }}
              />
              {(quote || resolvedAmountNgn > 0) && (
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
                  {inputUnit === 'usd'
                    ? `≈ ₦${Math.round(resolvedAmountNgn).toLocaleString('en-NG')}`
                    : quote
                      ? `≈ ${quote.estimatedCryptoAmount} ${coinSymbol}`
                      : ''}
                </span>
              )}
            </div>

            {/* Quick Presets */}
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {(inputUnit === 'usd' ? USD_PRESETS : NGN_PRESETS).map((preset) => {
                const active = Number(amountInputStr) === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmountInputStr(String(preset))}
                    style={{
                      minHeight: 28,
                      padding: '0 10px',
                      borderRadius: 999,
                      border: `1px solid ${active ? 'var(--hig-tint-border)' : 'var(--hig-separator)'}`,
                      background: active ? 'var(--hig-tint-soft)' : 'var(--hig-surface)',
                      color: active ? 'var(--hig-tint)' : 'var(--hig-label-secondary)',
                      fontSize: 12,
                      fontWeight: active ? 640 : 540,
                      cursor: 'pointer',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {inputUnit === 'usd' ? `$${preset}` : `₦${preset.toLocaleString('en-NG')}`}
                  </button>
                );
              })}
            </div>

            {/* Progressive Fee + Native XLM Note */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 12,
                color: 'var(--hig-label-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span>
                {coin === 'xlm'
                  ? 'Native XLM · No Stellar trustline needed'
                  : chain === 'stellar'
                    ? 'Stellar USDC · Refund trustline verified'
                    : 'Sui USDC · Direct non-custodial rail'}
              </span>
              {quote?.platformFee?.enabled && quote.platformFee.feeNgn > 0 && (
                <strong style={{ color: 'var(--hig-label)', fontWeight: 600 }}>
                  iWallet fee ({formatFeeRatePct(quote.platformFee.ratePct)} ·{' '}
                  {quote.platformFee.tierId}): ₦
                  {quote.platformFee.feeNgn.toLocaleString('en-NG', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </strong>
              )}
            </div>
          </div>

          {/* Inset-Grouped Nigerian Bank Destination Form */}
          <div className="iw-offramp-group">
            <div className="iw-offramp-row-2">
              <div className="iw-offramp-cell">
                <label htmlFor="iw-offramp-bank" className="iw-offramp-lbl">
                  Nigerian Bank
                </label>
                <select
                  id="iw-offramp-bank"
                  className="iw-offramp-inp"
                  value={bankCode}
                  onChange={(e) => setBankCode(e.target.value)}
                >
                  {banks.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="iw-offramp-cell">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                  }}
                >
                  <label htmlFor="iw-offramp-nuban" className="iw-offramp-lbl">
                    NUBAN Account (10 digits)
                  </label>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                      color:
                        bankAccount.length === 10
                          ? 'var(--hig-green)'
                          : 'var(--hig-label-tertiary)',
                    }}
                  >
                    {bankAccount.length}/10{bankAccount.length === 10 ? ' ✓' : ''}
                  </span>
                </div>
                <input
                  id="iw-offramp-nuban"
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  className="iw-offramp-inp"
                  style={{ fontFamily: 'var(--iw-font-mono)', letterSpacing: '0.04em' }}
                  value={bankAccount}
                  onChange={(e) => setBankAccount(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  placeholder="0123456789"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>

            {showThirdPartyName ? (
              <div className="iw-offramp-cell">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                  }}
                >
                  <label htmlFor="iw-offramp-acct-name" className="iw-offramp-lbl">
                    Recipient Account Name (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setShowThirdPartyName(false);
                      setAccountName('');
                    }}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--hig-label-tertiary)',
                      fontSize: 12,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    Use my profile
                  </button>
                </div>
                <input
                  id="iw-offramp-acct-name"
                  type="text"
                  className="iw-offramp-inp"
                  value={accountName}
                  onChange={(e) => setAccountName(e.target.value)}
                  placeholder="Leave blank to use your verified name"
                  autoComplete="name"
                  spellCheck={false}
                />
              </div>
            ) : (
              <div
                className="iw-offramp-cell"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  minHeight: 38,
                  padding: '6px 12px',
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
                  Account name auto-filled from your profile
                </span>
                <button
                  type="button"
                  onClick={() => setShowThirdPartyName(true)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--hig-tint)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    padding: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Different name?
                </button>
              </div>
            )}

            {chain === 'stellar' && !stellarRefundAddress && (
              <div
                className="iw-offramp-cell"
                style={{ borderTop: '1px solid var(--hig-separator)' }}
              >
                <label htmlFor="iw-offramp-refund" className="iw-offramp-lbl">
                  Stellar Refund Address (G…)
                </label>
                <input
                  id="iw-offramp-refund"
                  type="text"
                  className="iw-offramp-inp"
                  style={{ fontFamily: 'var(--iw-font-mono)' }}
                  value={customRefundAddr}
                  onChange={(e) => setCustomRefundAddr(e.target.value)}
                  placeholder="GBUO4RL4..."
                  spellCheck={false}
                />
              </div>
            )}
          </div>

          {/* Inline 1-Time NIN Verification ONLY if Linq returns 428 / kyc_required */}
          {needsKyc && (
            <div className="iw-offramp-group">
              <div className="iw-offramp-row-2">
                <div className="iw-offramp-cell">
                  <label htmlFor="iw-offramp-kyc-fn" className="iw-offramp-lbl">
                    First name
                  </label>
                  <input
                    id="iw-offramp-kyc-fn"
                    type="text"
                    className="iw-offramp-inp"
                    value={kycFirstName}
                    onChange={(e) => setKycFirstName(e.target.value)}
                    placeholder="Ada"
                  />
                </div>
                <div className="iw-offramp-cell">
                  <label htmlFor="iw-offramp-kyc-ln" className="iw-offramp-lbl">
                    Last name
                  </label>
                  <input
                    id="iw-offramp-kyc-ln"
                    type="text"
                    className="iw-offramp-inp"
                    value={kycLastName}
                    onChange={(e) => setKycLastName(e.target.value)}
                    placeholder="Okafor"
                  />
                </div>
              </div>
              <div className="iw-offramp-row-2">
                <div className="iw-offramp-cell">
                  <label htmlFor="iw-offramp-kyc-em" className="iw-offramp-lbl">
                    Email
                  </label>
                  <input
                    id="iw-offramp-kyc-em"
                    type="email"
                    className="iw-offramp-inp"
                    value={kycEmail}
                    onChange={(e) => setKycEmail(e.target.value)}
                    placeholder="ada@gmail.com"
                  />
                </div>
                <div className="iw-offramp-cell">
                  <label htmlFor="iw-offramp-kyc-ph" className="iw-offramp-lbl">
                    Phone
                  </label>
                  <input
                    id="iw-offramp-kyc-ph"
                    type="tel"
                    className="iw-offramp-inp"
                    value={kycPhone}
                    onChange={(e) => setKycPhone(e.target.value)}
                    placeholder="08012345678"
                  />
                </div>
              </div>
              <div className="iw-offramp-cell">
                <label htmlFor="iw-offramp-kyc-nin" className="iw-offramp-lbl">
                  11-digit Nigerian NIN ({kycNin.length}/11)
                </label>
                <input
                  id="iw-offramp-kyc-nin"
                  type="text"
                  inputMode="numeric"
                  maxLength={11}
                  className="iw-offramp-inp"
                  style={{ fontFamily: 'var(--iw-font-mono)' }}
                  value={kycNin}
                  onChange={(e) => setKycNin(e.target.value.replace(/\D/g, '').slice(0, 11))}
                  placeholder="12345678901"
                />
              </div>
            </div>
          )}

          {error && (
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
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCreateOfframp()}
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
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            {busy
              ? 'Locking Live ₦ Payout Rate…'
              : inputUnit === 'usd'
                ? `Cash Out $${Number(amountInputStr || 0)} (≈ ₦${Math.round(resolvedAmountNgn).toLocaleString('en-NG')}) to ${selectedBank.shortName}`
                : `Cash Out ₦${Math.round(resolvedAmountNgn).toLocaleString('en-NG')} to ${selectedBank.shortName}`}
          </button>
        </>
      )}
    </div>
  );
}
