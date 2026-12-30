'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { TokenLogo, type SupportedTokenLogoId } from './TokenLogo';
import {
  ZERO_DEPLOY_EVM_CHAINS,
  bindZeroDeployEvmAccount,
  bindZeroDeploySolanaAccount,
  fetchMyZeroDeployEvmAccount,
  fetchMyZeroDeploySolanaAccount,
  fetchZeroDeployEvmPortfolio,
  fetchZeroDeploySolanaStatus,
  isValidEvmAddress,
  prepareZeroDeployEvmTransfer,
  sendPreparedEvmTransferViaInjectedWallet,
  toChecksumEvmAddress,
  type ZeroDeployEvmChainId,
} from '../lib/evmZeroDeployClient';
import {
  CARDANO_EXPLORER_BASE_URL,
  bindZeroDeployCardanoAccount,
  connectCardanoCip30Wallet,
  detectInstalledCardanoWallets,
  fetchMyZeroDeployCardanoAccount,
  fetchZeroDeployCardanoPortfolio,
  normalizeCardanoMainnetAddress,
  prepareZeroDeployCardanoTransfer,
  signAndSendPreparedCardanoTransfer,
  type CardanoPortfolioClient,
  type InstalledCardanoWalletInfo,
} from '../lib/cardanoZeroDeployClient';

interface EvmTokenRow {
  symbol: string;
  name: string;
  decimals: number;
  isNative: boolean;
  contractAddress: string | null;
  rawBalance: string;
  balance: number;
}

interface EvmChainSnapshot {
  chain: ZeroDeployEvmChainId;
  chainId: number;
  name: string;
  nativeSymbol: string;
  explorerBaseUrl: string;
  address: string;
  rpcHealthy: boolean;
  balances: EvmTokenRow[];
  error?: string;
}

interface SolanaBalanceRow {
  symbol: string;
  decimals: number;
  isNative: boolean;
  mint: string | null;
  rawBalance: string;
  balance: number;
}

export interface ZeroDeployMultiChainCardProps {
  mode: 'evm' | 'solana_mainnet' | 'cardano_mainnet';
  payHandle?: string | null;
  existingSolanaAddress?: string | null;
  isMobile?: boolean;
  onEvmBoundChange?: (address: string | null) => void;
  onSolanaBoundChange?: (address: string | null) => void;
  onCardanoBoundChange?: (address: string | null) => void;
}

const EVM_CHAIN_ORDER: readonly {
  id: ZeroDeployEvmChainId;
  label: string;
  logo: SupportedTokenLogoId;
  assets: readonly string[];
}[] = [
  { id: 'bnb', label: 'BNB Chain', logo: 'BNB', assets: ['BNB', 'USDC', 'USDT'] },
  { id: 'base', label: 'Base', logo: 'BASE', assets: ['ETH', 'USDC'] },
  { id: 'polygon', label: 'Polygon', logo: 'POLYGON', assets: ['POL', 'USDC', 'USDT'] },
  { id: 'arbitrum', label: 'Arbitrum', logo: 'ARBITRUM', assets: ['ETH', 'USDC', 'USDT', 'ARB'] },
];

function shortAddr(addr: string): string {
  if (!addr || addr.length <= 16) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-6)}`;
}

function RefreshIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

function ExternalArrowIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </svg>
  );
}

/**
 * Apple HIG Inset-Grouped Multi-Chain Activation & Balance Panel.
 * Uses pure semantic `--hig-*` tokens for automatic Light & Dark Mode parity,
 * calm visual hierarchy, progressive disclosure, and >= 44px touch targets.
 */
export default function ZeroDeployMultiChainCard({
  mode,
  payHandle,
  existingSolanaAddress,
  isMobile = false,
  onEvmBoundChange,
  onSolanaBoundChange,
  onCardanoBoundChange,
}: ZeroDeployMultiChainCardProps) {
  const cleanHandle = String(payHandle || '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
  const payPath = cleanHandle ? `/pay/@${cleanHandle}` : null;

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showManualInput, setShowManualInput] = useState(false);

  // EVM state
  const [evmAddress, setEvmAddress] = useState<string | null>(null);
  const [evmManualInput, setEvmManualInput] = useState('');
  const [evmSnapshots, setEvmSnapshots] = useState<EvmChainSnapshot[]>([]);
  const [sendOpen, setSendOpen] = useState(false);
  const [sendChain, setSendChain] = useState<ZeroDeployEvmChainId>('bnb');
  const [sendAsset, setSendAsset] = useState('USDC');
  const [sendRecipient, setSendRecipient] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [sendTxResult, setSendTxResult] = useState<{
    txHash: string;
    explorerUrl: string;
    feeText: string;
  } | null>(null);

  // Solana Mainnet state
  const [solAddress, setSolAddress] = useState<string | null>(null);
  const [solManualInput, setSolManualInput] = useState(existingSolanaAddress || '');
  const [solBalances, setSolBalances] = useState<SolanaBalanceRow[]>([]);
  const [solSquadsId, setSolSquadsId] = useState<string | null>(null);

  // Cardano Mainnet state ($0 Deploy + CIP-30)
  const [adaAddress, setAdaAddress] = useState<string | null>(null);
  const [adaManualInput, setAdaManualInput] = useState('');
  const [adaPortfolio, setAdaPortfolio] = useState<CardanoPortfolioClient | null>(null);
  const [adaWallets, setAdaWallets] = useState<InstalledCardanoWalletInfo[]>([]);
  const [selectedAdaWalletKey, setSelectedAdaWalletKey] = useState<string>('');
  const [adaSendOpen, setAdaSendOpen] = useState(false);
  const [adaSendRecipient, setAdaSendRecipient] = useState('');
  const [adaSendAmount, setAdaSendAmount] = useState('');
  const [adaSendTxResult, setAdaSendTxResult] = useState<{
    txHash: string;
    explorerUrl: string;
    networkFeeAda: number;
  } | null>(null);

  const copyText = useCallback((key: string, val: string) => {
    if (!val) return;
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
  }, []);

  const loadEvmAccount = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchMyZeroDeployEvmAccount();
      const addr = res.bound && res.address ? res.address : null;
      setEvmAddress(addr);
      if (addr) {
        setEvmManualInput(addr);
        onEvmBoundChange?.(addr);
        if (Array.isArray(res.portfolio?.chains)) {
          setEvmSnapshots(res.portfolio.chains as EvmChainSnapshot[]);
        } else {
          const port = await fetchZeroDeployEvmPortfolio(addr).catch(() => null);
          if (Array.isArray(port?.chains)) {
            setEvmSnapshots(port.chains as EvmChainSnapshot[]);
          }
        }
      } else {
        setEvmSnapshots([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load EVM account.');
    } finally {
      setLoading(false);
    }
  }, [onEvmBoundChange]);

  const loadSolanaMainnet = useCallback(
    async (ownerOverride?: string | null) => {
      setLoading(true);
      setError(null);
      try {
        if (!ownerOverride) {
          const mine = await fetchMyZeroDeploySolanaAccount('mainnet-beta');
          if (mine.bound && mine.address) {
            setSolAddress(mine.address);
            setSolManualInput(mine.address);
            onSolanaBoundChange?.(mine.address);
            setSolSquadsId(mine.preDeployedInfrastructure?.squadsV4ProgramId || null);
            if (Array.isArray(mine.portfolio?.balances)) {
              setSolBalances(mine.portfolio.balances as SolanaBalanceRow[]);
            } else {
              setSolBalances([]);
            }
            return;
          }
          setSolAddress(null);
          setSolBalances([]);
          const status = await fetchZeroDeploySolanaStatus(undefined, 'mainnet-beta').catch(() => null);
          setSolSquadsId(status?.preDeployedInfrastructure?.squadsV4ProgramId || null);
          return;
        }
        const res = await fetchZeroDeploySolanaStatus(ownerOverride, 'mainnet-beta');
        setSolSquadsId(res?.preDeployedInfrastructure?.squadsV4ProgramId || null);
        if (Array.isArray(res?.portfolio?.balances)) {
          setSolBalances(res.portfolio.balances as SolanaBalanceRow[]);
        } else {
          setSolBalances([]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Solana Mainnet status.');
      } finally {
        setLoading(false);
      }
    },
    [onSolanaBoundChange]
  );

  const loadCardanoMainnet = useCallback(
    async (addrOverride?: string | null) => {
      setLoading(true);
      setError(null);
      try {
        setAdaWallets(detectInstalledCardanoWallets());
        if (!addrOverride) {
          const mine = await fetchMyZeroDeployCardanoAccount();
          if (mine.bound && mine.address) {
            setAdaAddress(mine.address);
            setAdaManualInput(mine.address);
            onCardanoBoundChange?.(mine.address);
            setAdaPortfolio(mine.portfolio ?? null);
            return;
          }
          setAdaAddress(null);
          setAdaPortfolio(null);
          return;
        }
        const port = await fetchZeroDeployCardanoPortfolio(addrOverride);
        setAdaPortfolio(port);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Cardano Mainnet account.');
      } finally {
        setLoading(false);
      }
    },
    [onCardanoBoundChange]
  );

  useEffect(() => {
    if (mode === 'evm') {
      void loadEvmAccount();
    } else if (mode === 'solana_mainnet') {
      void loadSolanaMainnet();
    } else {
      void loadCardanoMainnet();
    }
  }, [mode, loadEvmAccount, loadSolanaMainnet, loadCardanoMainnet]);

  const handleBindEvmAddress = async (rawAddr: string) => {
    setError(null);
    setSuccessMsg(null);
    const clean = rawAddr.trim();
    if (!isValidEvmAddress(clean)) {
      if (/^0x[0-9a-fA-F]{64}$/.test(clean)) {
        setError(
          'This is a 32-byte Sui address. Enter a 20-byte EVM address (0x followed by 40 hex characters).'
        );
      } else {
        setError('Enter a valid 20-byte EVM address (0x followed by 40 hex characters).');
      }
      return;
    }
    setBusy(true);
    try {
      const checksummed = toChecksumEvmAddress(clean);
      const res = await bindZeroDeployEvmAccount(checksummed);
      setEvmAddress(checksummed);
      setEvmManualInput(checksummed);
      setShowManualInput(false);
      onEvmBoundChange?.(checksummed);
      setSuccessMsg(
        `Activated on BNB Chain, Base, Polygon, and Arbitrum.${
          res?.handle ? ` Live on /pay/${res.handle}.` : ''
        }`
      );
      const port = await fetchZeroDeployEvmPortfolio(checksummed).catch(() => null);
      if (Array.isArray(port?.chains)) {
        setEvmSnapshots(port.chains as EvmChainSnapshot[]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to bind EVM address.');
    } finally {
      setBusy(false);
    }
  };

  const handleConnectInjectedEvmWallet = async () => {
    setError(null);
    setSuccessMsg(null);
    const eth =
      typeof window !== 'undefined' ? (window as unknown as { ethereum?: any }).ethereum : null;
    if (!eth || typeof eth.request !== 'function') {
      setShowManualInput(true);
      setError(
        'No browser EVM wallet detected. Paste any 0x… address from MetaMask, Trust Wallet, or Rabby below.'
      );
      return;
    }
    setBusy(true);
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      const first = accounts?.[0];
      if (!first) throw new Error('Wallet returned no accounts.');
      await handleBindEvmAddress(first);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet connection was cancelled.');
      setBusy(false);
    }
  };

  const handleQuickEvmSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evmAddress) return;
    setError(null);
    setSendTxResult(null);
    const amt = Number(sendAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('Enter an amount greater than 0.');
      return;
    }
    if (!sendRecipient.trim()) {
      setError('Enter a recipient @username or 0x… address.');
      return;
    }
    setBusy(true);
    try {
      const prepared = await prepareZeroDeployEvmTransfer({
        chain: sendChain,
        fromAddress: evmAddress,
        recipient: sendRecipient.trim(),
        asset: sendAsset,
        amount: amt,
      });
      const sent = await sendPreparedEvmTransferViaInjectedWallet(prepared);
      const feePct = prepared.platformFee?.ratePct ?? 0.1;
      const tier = prepared.platformFee?.tierId ?? 'retail';
      setSendTxResult({
        txHash: sent.txHash,
        explorerUrl: sent.explorerUrl,
        feeText: `${feePct}% · ${tier}`,
      });
      setSendAmount('');
      const port = await fetchZeroDeployEvmPortfolio(evmAddress).catch(() => null);
      if (Array.isArray(port?.chains)) {
        setEvmSnapshots(port.chains as EvmChainSnapshot[]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transfer could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBindSolanaAddress = async (rawAddr: string) => {
    setError(null);
    setSuccessMsg(null);
    const clean = rawAddr.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) {
      setError('Enter a valid base58 Solana Mainnet address.');
      return;
    }
    setBusy(true);
    try {
      const res = await bindZeroDeploySolanaAccount(clean, 'mainnet-beta');
      setSolAddress(clean);
      setSolManualInput(clean);
      setShowManualInput(false);
      onSolanaBoundChange?.(clean);
      setSuccessMsg(
        `Activated on Solana Mainnet.${res?.handle ? ` Live on /pay/@${res.handle}.` : ''}`
      );
      await loadSolanaMainnet(clean);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to bind Solana address.');
    } finally {
      setBusy(false);
    }
  };

  const handleConnectInjectedSolanaWallet = async () => {
    setError(null);
    setSuccessMsg(null);
    const solana =
      typeof window !== 'undefined'
        ? (window as unknown as { solana?: any; phantom?: { solana?: any } }).phantom?.solana ||
          (window as unknown as { solana?: any }).solana
        : null;
    if (!solana || typeof solana.connect !== 'function') {
      setShowManualInput(true);
      setError('No browser Solana wallet detected. Paste your base58 Solana address below.');
      return;
    }
    setBusy(true);
    try {
      const resp = await solana.connect();
      const pubkey = resp?.publicKey?.toBase58?.() || solana.publicKey?.toBase58?.();
      if (!pubkey) throw new Error('Wallet did not expose a public key.');
      await handleBindSolanaAddress(pubkey);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet connection was cancelled.');
      setBusy(false);
    }
  };

  const handleBindCardanoAddress = async (rawAddr: string) => {
    setError(null);
    setSuccessMsg(null);
    const normalized = normalizeCardanoMainnetAddress(rawAddr);
    if (!normalized) {
      if (rawAddr.trim().toLowerCase().startsWith('addr_test1')) {
        setError('That is a Cardano Testnet address. Paste a Cardano Mainnet address starting with addr1…');
      } else if (rawAddr.trim().toLowerCase().startsWith('stake1')) {
        setError('That is a stake address (stake1…). Paste a Cardano payment address starting with addr1…');
      } else {
        setError('Enter a valid Cardano Mainnet address starting with addr1…');
      }
      return;
    }
    setBusy(true);
    try {
      const res = await bindZeroDeployCardanoAccount(normalized);
      setAdaAddress(normalized);
      setAdaManualInput(normalized);
      setShowManualInput(false);
      onCardanoBoundChange?.(normalized);
      setSuccessMsg(
        `Activated on Cardano Mainnet.${res?.handle ? ` Live on /pay/${res.handle}.` : ''}`
      );
      await loadCardanoMainnet(normalized);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to bind Cardano address.');
    } finally {
      setBusy(false);
    }
  };

  const handleConnectCip30CardanoWallet = async (walletKeyOverride?: string) => {
    setError(null);
    setSuccessMsg(null);
    const installed = detectInstalledCardanoWallets();
    setAdaWallets(installed);
    if (installed.length === 0) {
      setShowManualInput(true);
      setError(
        'No Cardano CIP-30 wallet detected (Lace, Eternl, VESPR, Yoroi). Paste any addr1… address below.'
      );
      return;
    }
    setBusy(true);
    try {
      const chosenKey = walletKeyOverride || selectedAdaWalletKey || installed[0]!.key;
      const connected = await connectCardanoCip30Wallet(chosenKey);
      setSelectedAdaWalletKey(connected.walletKey);
      await handleBindCardanoAddress(connected.address);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cardano wallet connection was cancelled.');
      setBusy(false);
    }
  };

  const handleQuickCardanoSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adaAddress) return;
    setError(null);
    setAdaSendTxResult(null);
    const amt = Number(adaSendAmount);
    if (!Number.isFinite(amt) || amt < 1) {
      setError('Minimum Cardano transfer is 1.00 ADA (Cardano min-UTxO rule).');
      return;
    }
    if (!adaSendRecipient.trim()) {
      setError('Enter a recipient @username or Cardano addr1… address.');
      return;
    }
    setBusy(true);
    try {
      const prepared = await prepareZeroDeployCardanoTransfer({
        fromAddress: adaAddress,
        recipient: adaSendRecipient.trim(),
        amount: amt,
      });
      const sent = await signAndSendPreparedCardanoTransfer(
        prepared,
        selectedAdaWalletKey || undefined
      );
      setAdaSendTxResult({
        txHash: sent.txHash,
        explorerUrl: sent.explorerUrl,
        networkFeeAda: prepared.networkFeeAda,
      });
      setAdaSendAmount('');
      await loadCardanoMainnet(adaAddress);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cardano transfer could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  // Shared Apple HIG Surface Styles (100% adaptive Light & Dark via CSS variables)
  const groupCard: React.CSSProperties = {
    background: 'var(--hig-surface)',
    border: '1px solid var(--hig-separator)',
    borderRadius: 'var(--hig-radius-lg, 20px)',
    boxShadow: 'var(--hig-shadow-sm)',
    overflow: 'hidden',
    fontFamily: 'var(--iw-font-sans)',
    fontVariantNumeric: 'tabular-nums',
  };

  const sectionHeaderLabel: React.CSSProperties = {
    fontSize: 12,
    fontWeight: 600,
    letterSpacing: '0.02em',
    textTransform: 'uppercase',
    color: 'var(--hig-label-tertiary)',
    padding: '0 4px 6px',
  };

  const primaryBtn: React.CSSProperties = {
    minHeight: 44,
    padding: '0 18px',
    borderRadius: 'var(--hig-radius-pill, 9999px)',
    border: 'none',
    background: 'var(--hig-tint)',
    color: '#ffffff',
    fontSize: 14,
    fontWeight: 600,
    letterSpacing: '-0.01em',
    cursor: busy ? 'wait' : 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    transition: 'opacity 140ms var(--hig-ease)',
  };

  const secondaryBtn: React.CSSProperties = {
    minHeight: 44,
    padding: '0 16px',
    borderRadius: 'var(--hig-radius-pill, 9999px)',
    border: '1px solid var(--hig-separator)',
    background: 'var(--hig-fill-tertiary)',
    color: 'var(--hig-label)',
    fontSize: 13.5,
    fontWeight: 550,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    textDecoration: 'none',
  };

  const compactActionBtn: React.CSSProperties = {
    minHeight: 34,
    padding: '0 12px',
    borderRadius: 'var(--hig-radius-pill, 9999px)',
    border: '1px solid var(--hig-separator)',
    background: 'var(--hig-surface-secondary)',
    color: 'var(--hig-label)',
    fontSize: 12.5,
    fontWeight: 550,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    textDecoration: 'none',
  };

  const inputStyle: React.CSSProperties = {
    minHeight: 44,
    padding: '0 14px',
    borderRadius: 'var(--hig-radius-sm, 10px)',
    border: '1px solid var(--hig-separator)',
    background: 'var(--hig-surface-secondary)',
    color: 'var(--hig-label)',
    fontSize: 14,
    outline: 'none',
  };

  // ===========================================================================
  // MODE: Cardano Mainnet ($0 Deploy · Koios/Blockfrost · CIP-30)
  // ===========================================================================
  if (mode === 'cardano_mainnet') {
    const walletButtonLabel =
      adaWallets.length > 0
        ? adaAddress
          ? 'Switch Cardano Wallet'
          : `Connect ${adaWallets[0]!.name}${adaWallets.length > 1 ? ' / CIP-30' : ''}`
        : adaAddress
          ? 'Connect CIP-30 Wallet'
          : 'Connect Lace / Eternl / VESPR';

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div>
          <div style={sectionHeaderLabel}>Cardano Mainnet · Zero-Deploy</div>
          <div style={groupCard}>
            <div
              style={{
                padding: isMobile ? 16 : 20,
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <TokenLogo token="CARDANO" size={32} />
                  <div>
                    <div
                      style={{
                        fontSize: 16,
                        fontWeight: 650,
                        letterSpacing: '-0.015em',
                        color: 'var(--hig-label)',
                      }}
                    >
                      Cardano Mainnet
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                      Receive ADA &amp; Cardano native tokens on your @username at $0 deploy cost
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: adaAddress ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
                  }}
                >
                  {adaAddress ? 'Active' : 'Not set up'}
                </span>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConnectCip30CardanoWallet()}
                  style={primaryBtn}
                >
                  {busy ? 'Connecting…' : walletButtonLabel}
                </button>

                <button
                  type="button"
                  onClick={() => setShowManualInput((v) => !v)}
                  style={secondaryBtn}
                >
                  {showManualInput
                    ? 'Hide Address Field'
                    : adaAddress
                      ? 'Change addr1…'
                      : 'Paste addr1… Address'}
                </button>

                {adaAddress && (
                  <button
                    type="button"
                    onClick={() => setAdaSendOpen((v) => !v)}
                    style={secondaryBtn}
                  >
                    {adaSendOpen ? 'Close Send' : 'Send ADA'}
                  </button>
                )}
              </div>

              {adaWallets.length > 1 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                    Detected wallets:
                  </span>
                  {adaWallets.map((w) => (
                    <button
                      key={w.key}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleConnectCip30CardanoWallet(w.key)}
                      style={{
                        ...compactActionBtn,
                        borderColor:
                          selectedAdaWalletKey === w.key
                            ? 'var(--hig-tint-border)'
                            : 'var(--hig-separator)',
                        color:
                          selectedAdaWalletKey === w.key ? 'var(--hig-tint)' : 'var(--hig-label)',
                      }}
                    >
                      {w.name}
                    </button>
                  ))}
                </div>
              )}

              {showManualInput && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={adaManualInput}
                    onChange={(e) => setAdaManualInput(e.target.value)}
                    placeholder="addr1… (Lace, Eternl, VESPR, Yoroi)"
                    style={{
                      ...inputStyle,
                      flex: 1,
                      minWidth: 220,
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 13,
                    }}
                  />
                  <button
                    type="button"
                    disabled={busy || !adaManualInput.trim()}
                    onClick={() => void handleBindCardanoAddress(adaManualInput)}
                    style={secondaryBtn}
                  >
                    Save
                  </button>
                </div>
              )}

              {error && (
                <div style={{ fontSize: 13, color: 'var(--hig-red)', lineHeight: 1.45 }}>
                  {error}
                </div>
              )}
              {successMsg && (
                <div style={{ fontSize: 13, color: 'var(--hig-green)', lineHeight: 1.45 }}>
                  {successMsg}
                </div>
              )}
            </div>

            {adaAddress && (
              <div
                style={{
                  borderTop: '1px solid var(--hig-separator)',
                  padding: '13px 18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                    Receiving Address
                  </div>
                  <div
                    style={{
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 13,
                      color: 'var(--hig-label)',
                      marginTop: 2,
                      wordBreak: 'break-all',
                    }}
                  >
                    {shortAddr(adaAddress)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => copyText('ada-addr', adaAddress)}
                    style={compactActionBtn}
                  >
                    {copiedKey === 'ada-addr' ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadCardanoMainnet(adaAddress)}
                    aria-label="Refresh Cardano balances"
                    style={compactActionBtn}
                  >
                    <RefreshIcon />
                  </button>
                  <a
                    href={`${CARDANO_EXPLORER_BASE_URL}/address/${adaAddress}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={compactActionBtn}
                  >
                    <span>Explorer</span>
                    <ExternalArrowIcon />
                  </a>
                  {payPath && (
                    <a
                      href={payPath}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ ...compactActionBtn, color: 'var(--hig-tint)' }}
                    >
                      <span>Pay Link</span>
                      <ExternalArrowIcon />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Progressive Disclosure: Non-Custodial CIP-30 Send ADA */}
            {adaAddress && adaSendOpen && (
              <form
                onSubmit={handleQuickCardanoSend}
                style={{
                  borderTop: '1px solid var(--hig-separator)',
                  padding: isMobile ? 16 : 20,
                  background: 'var(--hig-surface-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--hig-label)' }}>
                  Send ADA on Cardano Mainnet (CIP-30)
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : '2fr 1fr',
                    gap: 8,
                  }}
                >
                  <input
                    type="text"
                    value={adaSendRecipient}
                    onChange={(e) => setAdaSendRecipient(e.target.value)}
                    placeholder="Recipient @username or addr1…"
                    style={inputStyle}
                  />
                  <input
                    type="number"
                    step="any"
                    min="1"
                    value={adaSendAmount}
                    onChange={(e) => setAdaSendAmount(e.target.value)}
                    placeholder="Amount (ADA, min 1)"
                    style={inputStyle}
                  />
                </div>
                <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                  Signed non-custodially inside your CIP-30 Cardano wallet (Lace, Eternl, VESPR, or Yoroi).
                </div>
                <div>
                  <button type="submit" disabled={busy} style={primaryBtn}>
                    {busy
                      ? 'Awaiting CIP-30 Signature…'
                      : `Send ${adaSendAmount || ''} ADA`}
                  </button>
                </div>
                {adaSendTxResult && (
                  <div style={{ fontSize: 13, color: 'var(--hig-green)' }}>
                    Sent (network fee ~{adaSendTxResult.networkFeeAda.toFixed(4)} ADA) ·{' '}
                    <a
                      href={adaSendTxResult.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: 'var(--hig-tint)', textDecoration: 'none', fontWeight: 550 }}
                    >
                      View on Cardanoscan ({shortAddr(adaSendTxResult.txHash)})
                    </a>
                  </div>
                )}
              </form>
            )}
          </div>
        </div>

        {/* Live ADA & Cardano Native Token Balances */}
        {adaAddress && (
          <div>
            <div style={sectionHeaderLabel}>Live Cardano Mainnet Balances</div>
            <div style={groupCard}>
              {loading && !adaPortfolio ? (
                <div style={{ padding: '16px 18px', fontSize: 13, color: 'var(--hig-label-tertiary)' }}>
                  Loading ADA &amp; native token balances…
                </div>
              ) : adaPortfolio && adaPortfolio.balances.length > 0 ? (
                adaPortfolio.balances.map((tok, idx) => (
                  <div
                    key={`${tok.policyId || 'lovelace'}-${tok.symbol}-${idx}`}
                    style={{
                      padding: '13px 18px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      borderBottom:
                        idx < adaPortfolio.balances.length - 1
                          ? '1px solid var(--hig-separator)'
                          : 'none',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {tok.isNative ? (
                        <TokenLogo token="CARDANO" size={22} />
                      ) : (
                        <span
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 999,
                            background: 'var(--hig-fill-secondary)',
                            color: 'var(--hig-label-secondary)',
                            fontSize: 10,
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {tok.symbol.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--hig-label)' }}>
                          {tok.symbol}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)' }}>
                          {tok.isNative
                            ? `Cardano Mainnet · ${adaPortfolio.utxoCount} UTxO${adaPortfolio.utxoCount === 1 ? '' : 's'}`
                            : tok.policyId
                              ? `Native Token · ${tok.policyId.slice(0, 8)}…`
                              : 'Native Token'}
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        fontFamily: 'var(--iw-font-mono)',
                        fontSize: 14,
                        fontWeight: 600,
                        color: tok.balance > 0 ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                      }}
                    >
                      {tok.balance}
                    </span>
                  </div>
                ))
              ) : (
                <div style={{ padding: '16px 18px', fontSize: 13, color: 'var(--hig-label-tertiary)' }}>
                  {adaPortfolio?.error || '0 ADA · Ready to receive'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ===========================================================================
  // MODE: Solana Mainnet ($0 Deploy)
  // ===========================================================================
  if (mode === 'solana_mainnet') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={sectionHeaderLabel}>Solana Mainnet · Zero-Deploy</div>
        <div style={groupCard}>
          <div
            style={{
              padding: isMobile ? 16 : 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <TokenLogo token="SOLANA" size={32} />
                <div>
                  <div
                    style={{
                      fontSize: 16,
                      fontWeight: 650,
                      letterSpacing: '-0.015em',
                      color: 'var(--hig-label)',
                    }}
                  >
                    Solana Mainnet
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                    Receive SOL, USDC, and USDT at $0 deployment cost
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: solAddress ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
                }}
              >
                {solAddress ? 'Active' : 'Not set up'}
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConnectInjectedSolanaWallet()}
                style={primaryBtn}
              >
                {busy
                  ? 'Connecting…'
                  : solAddress
                    ? 'Switch Solana Wallet'
                    : 'Connect Phantom / Solflare'}
              </button>
              {existingSolanaAddress && existingSolanaAddress !== solAddress && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleBindSolanaAddress(existingSolanaAddress)}
                  style={secondaryBtn}
                >
                  Use iWallet Key ({shortAddr(existingSolanaAddress)})
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowManualInput((v) => !v)}
                style={secondaryBtn}
              >
                {showManualInput ? 'Hide Address Field' : 'Paste Address'}
              </button>
            </div>

            {showManualInput && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={solManualInput}
                  onChange={(e) => setSolManualInput(e.target.value)}
                  placeholder="Paste Solana Mainnet base58 address"
                  style={{ ...inputStyle, flex: 1, minWidth: 220, fontFamily: 'var(--iw-font-mono)', fontSize: 13 }}
                />
                <button
                  type="button"
                  disabled={busy || !solManualInput.trim()}
                  onClick={() => void handleBindSolanaAddress(solManualInput)}
                  style={secondaryBtn}
                >
                  Save
                </button>
              </div>
            )}

            {error && (
              <div style={{ fontSize: 13, color: 'var(--hig-red)', lineHeight: 1.45 }}>
                {error}
              </div>
            )}
            {successMsg && (
              <div style={{ fontSize: 13, color: 'var(--hig-green)', lineHeight: 1.45 }}>
                {successMsg}
              </div>
            )}
          </div>

          {solAddress && (
            <div style={{ borderTop: '1px solid var(--hig-separator)' }}>
              <div
                style={{
                  padding: '13px 18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  borderBottom: '1px solid var(--hig-separator)',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>Address</div>
                  <div
                    style={{
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 13,
                      color: 'var(--hig-label)',
                      marginTop: 2,
                      wordBreak: 'break-all',
                    }}
                  >
                    {shortAddr(solAddress)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => copyText('sol-addr', solAddress)}
                    style={compactActionBtn}
                  >
                    {copiedKey === 'sol-addr' ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadSolanaMainnet(solAddress)}
                    aria-label="Refresh Solana balances"
                    style={compactActionBtn}
                  >
                    <RefreshIcon />
                  </button>
                </div>
              </div>

              {solBalances.map((b, idx) => (
                <div
                  key={b.symbol}
                  style={{
                    padding: '12px 18px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    borderBottom:
                      idx < solBalances.length - 1 || solSquadsId
                        ? '1px solid var(--hig-separator)'
                        : 'none',
                  }}
                >
                  <span style={{ fontSize: 14, fontWeight: 550, color: 'var(--hig-label)' }}>
                    {b.symbol}
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--iw-font-mono)',
                      fontSize: 14,
                      fontWeight: 600,
                      color: b.balance > 0 ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                    }}
                  >
                    {b.balance}
                  </span>
                </div>
              ))}

              {solSquadsId && (
                <div
                  style={{
                    padding: '11px 18px',
                    fontSize: 12,
                    color: 'var(--hig-label-tertiary)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <span>Squads v4 Mainnet · {shortAddr(solSquadsId)}</span>
                  {payPath && (
                    <a
                      href={payPath}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        color: 'var(--hig-tint)',
                        textDecoration: 'none',
                        fontWeight: 550,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <span>{payPath}</span>
                      <ExternalArrowIcon />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ===========================================================================
  // MODE: EVM Mainnets (BNB Chain · Base · Polygon · Arbitrum — $0 Deploy)
  // ===========================================================================
  const selectedChainMeta =
    EVM_CHAIN_ORDER.find((c) => c.id === sendChain) || EVM_CHAIN_ORDER[0]!;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Primary EVM Account Setup / Status Sheet */}
      <div>
        <div style={sectionHeaderLabel}>EVM Mainnets · Zero-Deploy</div>
        <div style={groupCard}>
          <div
            style={{
              padding: isMobile ? 16 : 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center' }}>
                  {(['BNB', 'BASE', 'POLYGON', 'ARBITRUM'] as const).map((tok, idx) => (
                    <span
                      key={tok}
                      style={{
                        marginLeft: idx === 0 ? 0 : -8,
                        borderRadius: '50%',
                        border: '2px solid var(--hig-surface)',
                        display: 'inline-flex',
                      }}
                    >
                      <TokenLogo token={tok} size={24} />
                    </span>
                  ))}
                </div>
                <div>
                  <div
                    style={{
                      fontSize: 16,
                      fontWeight: 650,
                      letterSpacing: '-0.015em',
                      color: 'var(--hig-label)',
                    }}
                  >
                    BNB, Base, Polygon &amp; Arbitrum
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                    One 0x address activates all four Mainnets with zero deployment fees
                  </div>
                </div>
              </div>

              <span
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: evmAddress ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
                }}
              >
                {evmAddress ? '4 Mainnets Active' : 'Not set up'}
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConnectInjectedEvmWallet()}
                style={primaryBtn}
              >
                {busy
                  ? 'Connecting…'
                  : evmAddress
                    ? 'Switch Wallet'
                    : 'Connect Wallet'}
              </button>

              <button
                type="button"
                onClick={() => setShowManualInput((v) => !v)}
                style={secondaryBtn}
              >
                {showManualInput ? 'Hide Address Field' : evmAddress ? 'Change 0x Address' : 'Paste 0x Address'}
              </button>

              {evmAddress && (
                <button
                  type="button"
                  onClick={() => setSendOpen((v) => !v)}
                  style={secondaryBtn}
                >
                  {sendOpen ? 'Close Send' : 'Send'}
                </button>
              )}
            </div>

            {showManualInput && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={evmManualInput}
                  onChange={(e) => setEvmManualInput(e.target.value)}
                  placeholder="0x… (MetaMask, Trust Wallet, Rabby, Safe)"
                  style={{ ...inputStyle, flex: 1, minWidth: 220, fontFamily: 'var(--iw-font-mono)', fontSize: 13 }}
                />
                <button
                  type="button"
                  disabled={busy || !evmManualInput.trim()}
                  onClick={() => void handleBindEvmAddress(evmManualInput)}
                  style={secondaryBtn}
                >
                  Save
                </button>
              </div>
            )}

            {error && (
              <div style={{ fontSize: 13, color: 'var(--hig-red)', lineHeight: 1.45 }}>
                {error}
              </div>
            )}
            {successMsg && (
              <div style={{ fontSize: 13, color: 'var(--hig-green)', lineHeight: 1.45 }}>
                {successMsg}
              </div>
            )}
          </div>

          {/* Bound Address Row (Inset-Grouped) */}
          {evmAddress && (
            <div
              style={{
                borderTop: '1px solid var(--hig-separator)',
                padding: '13px 18px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                  Receiving Address
                </div>
                <div
                  style={{
                    fontFamily: 'var(--iw-font-mono)',
                    fontSize: 13,
                    color: 'var(--hig-label)',
                    marginTop: 2,
                    wordBreak: 'break-all',
                  }}
                >
                  {evmAddress}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => copyText('evm-addr', evmAddress)}
                  style={compactActionBtn}
                >
                  {copiedKey === 'evm-addr' ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadEvmAccount()}
                  aria-label="Refresh EVM balances"
                  style={compactActionBtn}
                >
                  <RefreshIcon />
                </button>
                {payPath && (
                  <a
                    href={payPath}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ ...compactActionBtn, color: 'var(--hig-tint)' }}
                  >
                    <span>Pay Link</span>
                    <ExternalArrowIcon />
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Progressive Disclosure: Non-Custodial Mainnet Send */}
          {evmAddress && sendOpen && (
            <form
              onSubmit={handleQuickEvmSend}
              style={{
                borderTop: '1px solid var(--hig-separator)',
                padding: isMobile ? 16 : 20,
                background: 'var(--hig-surface-secondary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--hig-label)' }}>
                Send on Mainnet
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
                  gap: 8,
                }}
              >
                <select
                  value={sendChain}
                  onChange={(e) => {
                    const next = e.target.value as ZeroDeployEvmChainId;
                    setSendChain(next);
                    const meta = EVM_CHAIN_ORDER.find((c) => c.id === next);
                    if (meta && !meta.assets.includes(sendAsset)) {
                      setSendAsset(meta.assets[0]!);
                    }
                  }}
                  style={inputStyle}
                >
                  {EVM_CHAIN_ORDER.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <select
                  value={sendAsset}
                  onChange={(e) => setSendAsset(e.target.value)}
                  style={inputStyle}
                >
                  {selectedChainMeta.assets.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : '2fr 1fr',
                  gap: 8,
                }}
              >
                <input
                  type="text"
                  value={sendRecipient}
                  onChange={(e) => setSendRecipient(e.target.value)}
                  placeholder="Recipient @username or 0x…"
                  style={inputStyle}
                />
                <input
                  type="number"
                  step="any"
                  min="0.000001"
                  value={sendAmount}
                  onChange={(e) => setSendAmount(e.target.value)}
                  placeholder={`Amount (${sendAsset})`}
                  style={inputStyle}
                />
              </div>
              <div>
                <button type="submit" disabled={busy} style={primaryBtn}>
                  {busy
                    ? 'Awaiting Wallet Signature…'
                    : `Send ${sendAmount || ''} ${sendAsset} on ${selectedChainMeta.label}`}
                </button>
              </div>
              {sendTxResult && (
                <div style={{ fontSize: 13, color: 'var(--hig-green)' }}>
                  Sent ({sendTxResult.feeText}) ·{' '}
                  <a
                    href={sendTxResult.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: 'var(--hig-tint)', textDecoration: 'none', fontWeight: 550 }}
                  >
                    View transaction ({shortAddr(sendTxResult.txHash)})
                  </a>
                </div>
              )}
            </form>
          )}
        </div>
      </div>

      {/* Apple Inset-Grouped Network Balances List */}
      {evmAddress && (
        <div>
          <div style={sectionHeaderLabel}>Live Mainnet Balances</div>
          <div style={groupCard}>
            {EVM_CHAIN_ORDER.map((meta, idx) => {
              const snap = evmSnapshots.find((s) => s.chain === meta.id);
              const cfg = ZERO_DEPLOY_EVM_CHAINS[meta.id];
              return (
                <div
                  key={meta.id}
                  style={{
                    padding: isMobile ? '14px 16px' : '15px 18px',
                    borderBottom:
                      idx < EVM_CHAIN_ORDER.length - 1
                        ? '1px solid var(--hig-separator)'
                        : 'none',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <TokenLogo token={meta.logo} size={24} />
                      <div>
                        <div style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--hig-label)' }}>
                          {meta.label}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                          Mainnet · Chain {cfg.chainId}
                        </div>
                      </div>
                    </div>

                    <a
                      href={`${cfg.explorerBaseUrl}/address/${evmAddress}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 550,
                        color: 'var(--hig-tint)',
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <span>Explorer</span>
                      <ExternalArrowIcon />
                    </a>
                  </div>

                  {loading && !snap ? (
                    <div style={{ fontSize: 12.5, color: 'var(--hig-label-tertiary)' }}>
                      Loading balances…
                    </div>
                  ) : snap && snap.balances.length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
                      {snap.balances.map((tok) => (
                        <div key={tok.symbol} style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
                          <span
                            style={{
                              fontFamily: 'var(--iw-font-mono)',
                              fontSize: 14,
                              fontWeight: 600,
                              color:
                                tok.balance > 0
                                  ? 'var(--hig-label)'
                                  : 'var(--hig-label-secondary)',
                            }}
                          >
                            {tok.balance}
                          </span>
                          <span style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                            {tok.symbol}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12.5, color: 'var(--hig-label-tertiary)' }}>
                      {snap?.error || 'Ready to receive'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
