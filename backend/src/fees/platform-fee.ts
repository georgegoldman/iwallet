import fs from 'node:fs';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import type { Transaction, TransactionObjectArgument } from '@mysten/sui/transactions';
import { PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import {
  getEvmFeeTreasuryAddress,
  getPlatformFeeConfig,
  getSolanaCluster,
  getSolanaFeeTreasuryPublicKey,
  getStellarFeeTreasuryAddress,
  getSuiFeeTreasuryAddress,
  getSuiNetwork,
  type SolanaClusterId,
  type SuiNetworkId,
} from '../utils/constants.js';

export type PlatformFeeChain = 'sui' | 'solana' | 'stellar' | 'polygon' | 'hyperliquid';

export type PlatformFeeServiceKind =
  | 'spot_swap'
  | 'transfer'
  | 'bulk_payout'
  | 'perps'
  | 'prediction'
  | 'solana_ptb'
  | 'solana_vault'
  | 'stellar_vault'
  | 'nft_trade'
  | 'other';

export interface PlatformFeeCalculationBigInt {
  enabled: boolean;
  ratePct: number;
  rateBps: number;
  ratePpm: bigint;
  grossRaw: bigint;
  feeRaw: bigint;
  netRaw: bigint;
}

export interface PlatformFeeCalculationFloat {
  enabled: boolean;
  ratePct: number;
  rateBps: number;
  ratePpm: number;
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
}

export interface PlatformFeeReceipt {
  enabled: boolean;
  ratePct: number;
  rateBps: number;
  ratePpm: number;
  chain: PlatformFeeChain;
  environment?: string;
  service: PlatformFeeServiceKind;
  asset: string;
  decimals: number;
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
  grossRaw: string;
  feeRaw: string;
  netRaw: string;
  treasuryAddress: string | null;
  collectedOnChain: boolean;
  txDigest?: string | null;
  reference?: string | null;
  timestamp: string;
}

const FEE_LEDGER_FILE = '/tmp/iwallet-platform-fees.json';
const MAX_STORED_FEE_EVENTS = 500;
const PPM_DENOMINATOR = 1_000_000n;

interface StoredFeeLedger {
  events: PlatformFeeReceipt[];
}

function readLedger(): StoredFeeLedger {
  try {
    if (!fs.existsSync(FEE_LEDGER_FILE)) return { events: [] };
    const parsed = JSON.parse(fs.readFileSync(FEE_LEDGER_FILE, 'utf8'));
    return {
      events: Array.isArray(parsed?.events) ? (parsed.events as PlatformFeeReceipt[]) : [],
    };
  } catch {
    return { events: [] };
  }
}

function writeLedger(ledger: StoredFeeLedger): void {
  try {
    fs.writeFileSync(
      FEE_LEDGER_FILE,
      JSON.stringify({ events: ledger.events.slice(-MAX_STORED_FEE_EVENTS) }, null, 2),
      { mode: 0o600 }
    );
  } catch {
    // Non-fatal in read-only or ephemeral test environments
  }
}

/**
 * Exact integer BigInt platform fee calculation using parts-per-million (`10 / 1_000_000` for 0.001%).
 * Never overcharges on dust: if `grossRaw * ratePpm < 1_000_000n`, `feeRaw` rounds down to `0n`.
 */
export function computePlatformFeeBigInt(
  grossRaw: bigint,
  feePctOverride?: number
): PlatformFeeCalculationBigInt {
  const cfg = getPlatformFeeConfig();
  const ratePct =
    feePctOverride !== undefined && Number.isFinite(feePctOverride)
      ? Math.max(0, Math.min(5, feePctOverride))
      : cfg.ratePct;
  const ratePpm = BigInt(Math.round(ratePct * 10_000));
  const rateBps = Number((ratePct * 100).toFixed(4));
  const enabled = (feePctOverride !== undefined ? ratePpm > 0n : cfg.enabled) && ratePpm > 0n;

  if (!enabled || grossRaw <= 0n) {
    return {
      enabled,
      ratePct,
      rateBps,
      ratePpm,
      grossRaw: grossRaw > 0n ? grossRaw : 0n,
      feeRaw: 0n,
      netRaw: grossRaw > 0n ? grossRaw : 0n,
    };
  }

  let feeRaw = (grossRaw * ratePpm) / PPM_DENOMINATOR;
  if (feeRaw >= grossRaw) {
    feeRaw = grossRaw > 1n ? grossRaw - 1n : 0n;
  }
  return {
    enabled: true,
    ratePct,
    rateBps,
    ratePpm,
    grossRaw,
    feeRaw,
    netRaw: grossRaw - feeRaw,
  };
}

/**
 * Floating-point platform fee calculator for USD-denominated or UI/quote paths (perps, Polymarket, quotes).
 */
export function computePlatformFeeFloat(
  grossAmount: number,
  decimals = 6,
  feePctOverride?: number
): PlatformFeeCalculationFloat {
  const cfg = getPlatformFeeConfig();
  const ratePct =
    feePctOverride !== undefined && Number.isFinite(feePctOverride)
      ? Math.max(0, Math.min(5, feePctOverride))
      : cfg.ratePct;
  const ratePpm = Math.round(ratePct * 10_000);
  const rateBps = Number((ratePct * 100).toFixed(4));
  const enabled = (feePctOverride !== undefined ? ratePpm > 0 : cfg.enabled) && ratePpm > 0;
  const safeGross = Number.isFinite(grossAmount) && grossAmount > 0 ? grossAmount : 0;

  if (!enabled || safeGross <= 0) {
    return {
      enabled,
      ratePct,
      rateBps,
      ratePpm,
      grossAmount: safeGross,
      feeAmount: 0,
      netAmount: safeGross,
    };
  }

  const precision = Math.min(12, Math.max(2, decimals + 2));
  const rawFee = (safeGross * ratePct) / 100;
  const feeAmount = Number(rawFee.toFixed(precision));
  const netAmount = Number(Math.max(0, safeGross - feeAmount).toFixed(precision));
  return {
    enabled: true,
    ratePct,
    rateBps,
    ratePpm,
    grossAmount: safeGross,
    feeAmount,
    netAmount,
  };
}

function safeNormalizeSuiAddr(addr?: string | null): string | null {
  const clean = String(addr || '').trim();
  if (!/^0x[0-9a-fA-F]{16,}$/.test(clean)) return null;
  try {
    return normalizeSuiAddress(clean).toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Atomically splits `0.001%` (configured via `IWALLET_PLATFORM_FEE_PCT`) from a Sui `Coin<T>`
 * inside an active Programmable Transaction Block and transfers it to the configured Sui Fee Treasury.
 *
 * Safely no-ops (returns `collectedOnChain: false`) if:
 * - platform fee is disabled,
 * - `feeRaw === 0n` (dust amount below 100,000 base units),
 * - no valid Sui treasury address is available,
 * - the recipient equals the fee treasury (never self-charges), or
 * - `tx` is a minimal unit-test mock without `splitCoins`.
 */
export function appendSuiPlatformFeeSplit(
  tx: Transaction,
  params: {
    coin: TransactionObjectArgument;
    grossRaw: bigint;
    treasuryAddress?: string | null;
    fallbackTreasuryAddress?: string | null;
    skipIfRecipientMatches?: string | null;
    network?: SuiNetworkId;
    assetSymbol: string;
    decimals: number;
    service: PlatformFeeServiceKind;
    reference?: string | null;
  }
): {
  receipt: PlatformFeeReceipt;
  feeRaw: bigint;
  netRaw: bigint;
  collectedOnChain: boolean;
} {
  const network = params.network ?? getSuiNetwork();
  const calc = computePlatformFeeBigInt(params.grossRaw);
  const resolvedTreasury =
    safeNormalizeSuiAddr(params.treasuryAddress) ||
    safeNormalizeSuiAddr(getSuiFeeTreasuryAddress(network, params.fallbackTreasuryAddress));
  const recipientNorm = safeNormalizeSuiAddr(params.skipIfRecipientMatches);
  const isSelfTransfer = Boolean(resolvedTreasury && recipientNorm && resolvedTreasury === recipientNorm);

  const divisor = 10 ** Math.max(0, Math.min(18, params.decimals));
  let collectedOnChain = false;

  if (
    calc.enabled &&
    calc.feeRaw > 0n &&
    resolvedTreasury &&
    !isSelfTransfer &&
    typeof (tx as any)?.splitCoins === 'function' &&
    typeof (tx as any)?.transferObjects === 'function'
  ) {
    const [feeCoin] = tx.splitCoins(params.coin, [tx.pure.u64(calc.feeRaw)]);
    tx.transferObjects([feeCoin], tx.pure.address(resolvedTreasury));
    collectedOnChain = true;
  }

  const effectiveFeeRaw = collectedOnChain ? calc.feeRaw : 0n;
  const effectiveNetRaw = calc.grossRaw - effectiveFeeRaw;

  const receipt: PlatformFeeReceipt = {
    enabled: calc.enabled,
    ratePct: calc.ratePct,
    rateBps: calc.rateBps,
    ratePpm: Number(calc.ratePpm),
    chain: 'sui',
    environment: network,
    service: params.service,
    asset: params.assetSymbol.toUpperCase(),
    decimals: params.decimals,
    grossAmount: Number((Number(calc.grossRaw) / divisor).toFixed(Math.min(9, params.decimals + 2))),
    feeAmount: Number((Number(effectiveFeeRaw) / divisor).toFixed(Math.min(9, params.decimals + 2))),
    netAmount: Number((Number(effectiveNetRaw) / divisor).toFixed(Math.min(9, params.decimals + 2))),
    grossRaw: calc.grossRaw.toString(),
    feeRaw: effectiveFeeRaw.toString(),
    netRaw: effectiveNetRaw.toString(),
    treasuryAddress: resolvedTreasury,
    collectedOnChain,
    reference: params.reference ?? null,
    timestamp: new Date().toISOString(),
  };

  return {
    receipt,
    feeRaw: effectiveFeeRaw,
    netRaw: effectiveNetRaw,
    collectedOnChain,
  };
}

/**
 * Builds an atomic Solana `SystemProgram.transfer` instruction routing `0.001%` of `grossLamports`
 * to the configured Solana Fee Treasury (per-cluster `IWALLET_FEE_TREASURY_ADDRESS_SOLANA_<ENV>`).
 */
export function buildSolanaPlatformFeeTransferIx(params: {
  fromPubkey: PublicKey;
  grossLamports: bigint;
  treasuryPubkey?: PublicKey | string | null;
  fallbackTreasuryPubkey?: PublicKey | string | null;
  skipIfRecipientMatches?: PublicKey | string | null;
  cluster?: SolanaClusterId;
  service: PlatformFeeServiceKind;
  reference?: string | null;
}): {
  instruction: TransactionInstruction | null;
  receipt: PlatformFeeReceipt;
  feeLamports: bigint;
  netLamports: bigint;
} {
  const cluster = params.cluster ?? getSolanaCluster();
  const calc = computePlatformFeeBigInt(params.grossLamports);

  let treasury: PublicKey | null = null;
  if (params.treasuryPubkey instanceof PublicKey) {
    treasury = params.treasuryPubkey;
  } else if (typeof params.treasuryPubkey === 'string' && params.treasuryPubkey.trim()) {
    try {
      treasury = new PublicKey(params.treasuryPubkey.trim());
    } catch {
      treasury = null;
    }
  }
  if (!treasury) {
    treasury = getSolanaFeeTreasuryPublicKey(cluster, params.fallbackTreasuryPubkey);
  }

  let recipientPubkey: PublicKey | null = null;
  if (params.skipIfRecipientMatches instanceof PublicKey) {
    recipientPubkey = params.skipIfRecipientMatches;
  } else if (typeof params.skipIfRecipientMatches === 'string' && params.skipIfRecipientMatches.trim()) {
    try {
      recipientPubkey = new PublicKey(params.skipIfRecipientMatches.trim());
    } catch {
      recipientPubkey = null;
    }
  }

  const isSelf =
    Boolean(treasury && params.fromPubkey.equals(treasury)) ||
    Boolean(treasury && recipientPubkey && recipientPubkey.equals(treasury));

  let instruction: TransactionInstruction | null = null;
  if (calc.enabled && calc.feeRaw > 0n && treasury && !isSelf && calc.feeRaw <= BigInt(Number.MAX_SAFE_INTEGER)) {
    instruction = SystemProgram.transfer({
      fromPubkey: params.fromPubkey,
      toPubkey: treasury,
      lamports: Number(calc.feeRaw),
    });
  }

  const collectedOnChain = Boolean(instruction);
  const effectiveFee = collectedOnChain ? calc.feeRaw : 0n;
  const effectiveNet = calc.grossRaw - effectiveFee;

  const receipt: PlatformFeeReceipt = {
    enabled: calc.enabled,
    ratePct: calc.ratePct,
    rateBps: calc.rateBps,
    ratePpm: Number(calc.ratePpm),
    chain: 'solana',
    environment: cluster,
    service: params.service,
    asset: 'SOL',
    decimals: 9,
    grossAmount: Number((Number(calc.grossRaw) / 1e9).toFixed(9)),
    feeAmount: Number((Number(effectiveFee) / 1e9).toFixed(9)),
    netAmount: Number((Number(effectiveNet) / 1e9).toFixed(9)),
    grossRaw: calc.grossRaw.toString(),
    feeRaw: effectiveFee.toString(),
    netRaw: effectiveNet.toString(),
    treasuryAddress: treasury ? treasury.toBase58() : null,
    collectedOnChain,
    reference: params.reference ?? null,
    timestamp: new Date().toISOString(),
  };

  return {
    instruction,
    receipt,
    feeLamports: effectiveFee,
    netLamports: effectiveNet,
  };
}

/**
 * Builds a structured fee receipt for quoted/off-chain-settled or USD-notional operations
 * (Perps positions, Polymarket cross-chain orders, SPL token swaps, etc.).
 */
export function buildPlatformFeeReceipt(params: {
  chain: PlatformFeeChain;
  environment?: string;
  service: PlatformFeeServiceKind;
  asset: string;
  decimals?: number;
  grossAmount: number;
  treasuryAddress?: string | null;
  collectedOnChain?: boolean;
  txDigest?: string | null;
  reference?: string | null;
}): PlatformFeeReceipt {
  const decimals = params.decimals ?? 6;
  const calc = computePlatformFeeFloat(params.grossAmount, decimals);
  const scale = 10 ** Math.min(9, decimals);
  const resolvedTreasury =
    params.treasuryAddress ??
    (params.chain === 'sui'
      ? getSuiFeeTreasuryAddress()
      : params.chain === 'solana'
        ? getSolanaFeeTreasuryPublicKey()?.toBase58() ?? null
        : params.chain === 'stellar'
          ? getStellarFeeTreasuryAddress()
          : getEvmFeeTreasuryAddress());

  return {
    enabled: calc.enabled,
    ratePct: calc.ratePct,
    rateBps: calc.rateBps,
    ratePpm: calc.ratePpm,
    chain: params.chain,
    environment: params.environment,
    service: params.service,
    asset: params.asset.toUpperCase(),
    decimals,
    grossAmount: calc.grossAmount,
    feeAmount: calc.feeAmount,
    netAmount: calc.netAmount,
    grossRaw: String(Math.round(calc.grossAmount * scale)),
    feeRaw: String(Math.round(calc.feeAmount * scale)),
    netRaw: String(Math.round(calc.netAmount * scale)),
    treasuryAddress: resolvedTreasury,
    collectedOnChain: Boolean(params.collectedOnChain),
    txDigest: params.txDigest ?? null,
    reference: params.reference ?? null,
    timestamp: new Date().toISOString(),
  };
}

export function recordPlatformFeeEvent(
  receipt: PlatformFeeReceipt,
  overrides?: { txDigest?: string | null; collectedOnChain?: boolean }
): PlatformFeeReceipt {
  const finalized: PlatformFeeReceipt = {
    ...receipt,
    ...(overrides?.txDigest !== undefined ? { txDigest: overrides.txDigest } : {}),
    ...(overrides?.collectedOnChain !== undefined
      ? { collectedOnChain: overrides.collectedOnChain }
      : {}),
  };
  if (finalized.feeAmount <= 0 && BigInt(finalized.feeRaw || '0') <= 0n) {
    return finalized;
  }
  const ledger = readLedger();
  ledger.events.push(finalized);
  writeLedger(ledger);
  return finalized;
}

export function getPlatformFeeLedgerSummary(opts?: {
  suiFallbackTreasury?: string | null;
  solanaFallbackTreasury?: PublicKey | string | null;
}) {
  const cfg = getPlatformFeeConfig();
  const ledger = readLedger();

  const totalsByChainAsset: Record<string, { chain: string; asset: string; txCount: number; totalFeeAmount: number; totalGrossVolume: number }> = {};
  const totalsByService: Record<string, { service: string; txCount: number }> = {};

  for (const ev of ledger.events) {
    const key = `${ev.chain}:${ev.asset}`;
    if (!totalsByChainAsset[key]) {
      totalsByChainAsset[key] = {
        chain: ev.chain,
        asset: ev.asset,
        txCount: 0,
        totalFeeAmount: 0,
        totalGrossVolume: 0,
      };
    }
    totalsByChainAsset[key]!.txCount += 1;
    totalsByChainAsset[key]!.totalFeeAmount = Number(
      (totalsByChainAsset[key]!.totalFeeAmount + Number(ev.feeAmount || 0)).toFixed(9)
    );
    totalsByChainAsset[key]!.totalGrossVolume = Number(
      (totalsByChainAsset[key]!.totalGrossVolume + Number(ev.grossAmount || 0)).toFixed(6)
    );

    if (!totalsByService[ev.service]) {
      totalsByService[ev.service] = { service: ev.service, txCount: 0 };
    }
    totalsByService[ev.service]!.txCount += 1;
  }

  return {
    ok: true,
    schedule: {
      enabled: cfg.enabled,
      ratePct: cfg.ratePct,
      rateBps: cfg.rateBps,
      ratePpm: Number(cfg.ratePpm),
      label: `${cfg.ratePct}% interim universal service fee (all chains)`,
    },
    treasuries: {
      sui: {
        devnet: getSuiFeeTreasuryAddress('devnet', opts?.suiFallbackTreasury),
        testnet: getSuiFeeTreasuryAddress('testnet', opts?.suiFallbackTreasury),
        mainnet: getSuiFeeTreasuryAddress('mainnet', opts?.suiFallbackTreasury),
      },
      solana: {
        devnet: getSolanaFeeTreasuryPublicKey('devnet', opts?.solanaFallbackTreasury)?.toBase58() ?? null,
        testnet: getSolanaFeeTreasuryPublicKey('testnet', opts?.solanaFallbackTreasury)?.toBase58() ?? null,
        'mainnet-beta':
          getSolanaFeeTreasuryPublicKey('mainnet-beta', opts?.solanaFallbackTreasury)?.toBase58() ?? null,
      },
      evm: getEvmFeeTreasuryAddress(),
    },
    stats: {
      recordedTransactions: ledger.events.length,
      byChainAsset: Object.values(totalsByChainAsset),
      byService: Object.values(totalsByService),
    },
    recentEvents: ledger.events.slice(-25).reverse(),
  };
}
