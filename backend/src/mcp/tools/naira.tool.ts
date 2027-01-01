import { z } from 'zod';
import { currentExecutionContext, type AuthUser } from '../../auth/user-context.js';
import { getProtocolObjectId, saveProtocolObjectId } from '../../db.js';
import { findIWalletAgentStrict } from '../../index.js';
import { getIWalletVaultPortfolio } from '../../iwallet_zk.js';
import {
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../../cross-chain/cross-chain-directory.js';
import { CoinGeckoAnalystService } from '../../coingecko/coingecko-analyst.service.js';
import {
  StellarVaultService,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../../stellar/stellar-vault.service.js';
import {
  LinqValidationError,
  computeLinqPlatformFeeQuote,
  deriveLinqCustomerRef,
  linqOnrampServiceSingleton,
  type LinqOnrampAsset,
} from '../../naira/linq-onramp.service.js';
import {
  NIGERIAN_BANKS,
  linqOfframpServiceSingleton,
  normalizeOfframpPair,
  resolveOfframpAccountName,
  type LinqOfframpChain,
  type LinqOfframpCoin,
  type NigerianBankEntry,
} from '../../naira/linq-offramp.service.js';
import { getStellarNetwork, isValidStellarAccountId, readEnvBool } from '../../utils/constants.js';
import { fetchRealtimeSuiPrice } from '../../price/sui-price.js';
import { executePreparePasskeyDirectSend, executeTransferCoin } from './transfer-coin.tool.js';
import { executeStellarPrepareZkTransfer } from './stellar.tool.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

let cachedOfframpStellarSvc: StellarVaultService | null = null;
function getOfframpStellarSvc(): StellarVaultService {
  if (!cachedOfframpStellarSvc) {
    cachedOfframpStellarSvc = new StellarVaultService(new CoinGeckoAnalystService());
  }
  return cachedOfframpStellarSvc;
}

export interface MultiVaultOfframpBalances {
  hasSuiVault: boolean;
  suiVaultAddress: string | null;
  suiUsdc: number;
  suiNative: number;
  suiUsdPrice: number;
  hasStellarVault: boolean;
  stellarRefundAddress: string | null;
  stellarUsdc: number;
  stellarXlm: number;
  xlmUsdPrice: number;
}

export type SmartOfframpFundingDecision =
  | {
      ok: true;
      chain: LinqOfframpChain;
      coin: LinqOfframpCoin;
      mode:
        | 'direct_sui_usdc'
        | 'direct_stellar_usdc'
        | 'direct_stellar_xlm'
        | 'aggregate_stellar_to_sui_usdc'
        | 'aggregate_sui_to_stellar_xlm';
      explanation: string;
    }
  | {
      ok: false;
      insufficientBalance: true;
      totalSpendableUsd: number;
      neededUsd: number;
      message: string;
    };

/**
 * Smart multi-vault funding router for ₦ Naira Offramp:
 * - Picks whichever single vault (Sui USDC, Stellar USDC, or native Stellar XLM) can cover 100% directly (0 bridging).
 * - When neither single vault holds enough on its own, automatically aggregates Sui + Stellar via NEAR Intents
 *   (pulling only the exact shortfall from the second vault!).
 * - Rejects cleanly BEFORE creating an unfunded Linq order if combined Sui + Stellar balance is insufficient.
 */
export function selectSmartOfframpFundingRoute(params: {
  balances: MultiVaultOfframpBalances;
  amountNGN: number;
  ngnPerUsd: number;
  ngnPerXlm: number;
  preferredChain?: LinqOfframpChain | null;
  preferredCoin?: LinqOfframpCoin | null;
}): SmartOfframpFundingDecision {
  const { balances, amountNGN, ngnPerUsd, ngnPerXlm, preferredChain, preferredCoin } = params;
  // Include ~0.15% headroom for Sui on-chain progressive fee gross-up (max 0.10%)
  const neededUsdc = ngnPerUsd > 0 ? (amountNGN / ngnPerUsd) * 1.0015 : 0;
  const neededXlm = ngnPerXlm > 0 ? amountNGN / ngnPerXlm : 0;

  const suiUsdc = Math.max(0, balances.suiUsdc);
  const suiNativeUsd = Math.max(0, balances.suiNative) * Math.max(0, balances.suiUsdPrice);
  const stellarUsdc = Math.max(0, balances.stellarUsdc);
  const stellarXlm = Math.max(0, balances.stellarXlm);
  const stellarXlmUsd = stellarXlm * Math.max(0, balances.xlmUsdPrice);
  const stellarTotalUsd = stellarUsdc + stellarXlmUsd;
  const suiTotalUsd = suiUsdc + suiNativeUsd;
  const totalSpendableUsd = suiTotalUsd + stellarTotalUsd;

  // 1. Honor explicit user chain/coin choice FIRST when that vault covers the full amount
  if (preferredChain === 'sui' && balances.hasSuiVault && suiUsdc + 1e-6 >= neededUsdc) {
    return {
      ok: true,
      chain: 'sui',
      coin: 'usdc',
      mode: 'direct_sui_usdc',
      explanation: `Funding directly from your Sui USDC balance (${suiUsdc.toFixed(2)} USDC available).`,
    };
  }
  if (
    preferredChain === 'stellar' &&
    preferredCoin === 'usdc' &&
    balances.hasStellarVault &&
    stellarUsdc + 1e-6 >= neededUsdc
  ) {
    return {
      ok: true,
      chain: 'stellar',
      coin: 'usdc',
      mode: 'direct_stellar_usdc',
      explanation: `Funding directly from your Stellar USDC balance (${stellarUsdc.toFixed(2)} USDC available).`,
    };
  }
  if (
    preferredChain === 'stellar' &&
    preferredCoin === 'xlm' &&
    balances.hasStellarVault &&
    stellarXlm + 1e-6 >= neededXlm &&
    neededXlm > 0
  ) {
    return {
      ok: true,
      chain: 'stellar',
      coin: 'xlm',
      mode: 'direct_stellar_xlm',
      explanation: `Funding directly from your native Stellar XLM balance (${stellarXlm.toFixed(2)} XLM available).`,
    };
  }

  // 2. Zero-bridge automatic selection across Sui & Stellar vaults
  if (balances.hasSuiVault && suiUsdc + 1e-6 >= neededUsdc) {
    return {
      ok: true,
      chain: 'sui',
      coin: 'usdc',
      mode: 'direct_sui_usdc',
      explanation: `Auto-selected your Sui Vault (${suiUsdc.toFixed(2)} USDC available) — zero bridging needed.`,
    };
  }
  if (balances.hasStellarVault && stellarUsdc + 1e-6 >= neededUsdc) {
    return {
      ok: true,
      chain: 'stellar',
      coin: 'usdc',
      mode: 'direct_stellar_usdc',
      explanation: `Auto-selected your Stellar Vault (${stellarUsdc.toFixed(2)} USDC available) — zero bridging needed.`,
    };
  }
  if (balances.hasStellarVault && neededXlm > 0 && stellarXlm + 1e-6 >= neededXlm) {
    return {
      ok: true,
      chain: 'stellar',
      coin: 'xlm',
      mode: 'direct_stellar_xlm',
      explanation: `Auto-selected your native Stellar XLM balance (${stellarXlm.toFixed(2)} XLM available) — zero bridging needed.`,
    };
  }

  // 3. Smart Cross-Vault Aggregation via NEAR Intents when split across Sui + Stellar
  // 3a. Sui USDC + Stellar (USDC/XLM) combined covers it -> bridge ONLY the exact shortfall to Sui USDC
  if (
    balances.hasSuiVault &&
    balances.hasStellarVault &&
    stellarTotalUsd > 0.05 &&
    suiUsdc + stellarTotalUsd >= neededUsdc * 1.005
  ) {
    return {
      ok: true,
      chain: 'sui',
      coin: 'usdc',
      mode: 'aggregate_stellar_to_sui_usdc',
      explanation: `Aggregating your Sui USDC (${suiUsdc.toFixed(2)}) with the shortfall from Stellar (~$${stellarTotalUsd.toFixed(2)}) via NEAR Intents.`,
    };
  }

  // 3b. Sui (USDC/SUI) + Stellar combined covers it -> route via native Stellar XLM (no trustline needed!)
  if (
    balances.hasStellarVault &&
    neededXlm > 0 &&
    totalSpendableUsd >= neededUsdc * 1.005
  ) {
    return {
      ok: true,
      chain: 'stellar',
      coin: 'xlm',
      mode: 'aggregate_sui_to_stellar_xlm',
      explanation: `Aggregating your Sui (~$${suiTotalUsd.toFixed(2)}) and Stellar (~$${stellarTotalUsd.toFixed(2)}) balances into native XLM via NEAR Intents.`,
    };
  }

  // 4. Not enough combined balance across either vault
  const ngnFmt = `₦${amountNGN.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
  return {
    ok: false,
    insufficientBalance: true,
    totalSpendableUsd: Number(totalSpendableUsd.toFixed(2)),
    neededUsd: Number(neededUsdc.toFixed(2)),
    message: `Insufficient combined balance across your vaults for ${ngnFmt} (needs ≈ $${neededUsdc.toFixed(2)}). Available now: Sui Vault has ${suiUsdc.toFixed(2)} USDC and ${balances.suiNative.toFixed(3)} SUI (~$${suiTotalUsd.toFixed(2)}); Stellar Vault has ${stellarUsdc.toFixed(2)} USDC and ${stellarXlm.toFixed(2)} XLM (~$${stellarTotalUsd.toFixed(2)}); combined ≈ $${totalSpendableUsd.toFixed(2)}.`,
  };
}

async function inspectMultiVaultBalancesForOfframp(
  user: AuthUser,
  xlmUsdPriceFallback: number
): Promise<MultiVaultOfframpBalances> {
  const [suiPortfolio, stellarLookup, suiPriceQuote] = await Promise.all([
    getIWalletVaultPortfolio().catch(() => null),
    (async () => {
      const keys = [user.gmail, user.address, user.agentId, user.sub].filter(
        (k): k is string => Boolean(k && k.trim())
      );
      if (keys.length === 0) return { refundG: null, snap: null };
      const binding = await lookupCrossChainBindingForUser({
        chain: 'stellar',
        keys,
      }).catch(() => null);
      const deviceG = resolveBoundStellarDeviceOwnerForUser(keys);
      const vaultOwner = resolveBoundStellarOwnerForUser(keys);
      const refundG = [binding?.owner_address, deviceG, vaultOwner].find(
        (a): a is string => Boolean(a && /^G[A-Z2-7]{55}$/.test(a.trim()))
      );
      const queryOwner = vaultOwner || deviceG || binding?.owner_address || null;
      const snap = queryOwner
        ? await getOfframpStellarSvc()
            .getVaultByOwner(queryOwner, getStellarNetwork())
            .catch(() => null)
        : null;
      return { refundG: refundG?.trim() || null, snap };
    })(),
    fetchRealtimeSuiPrice({ currency: 'usd' }).catch(() => null),
  ]);

  const suiVaultAddress = String(
    suiPortfolio?.identityId || user.agentId || user.address || ''
  ).trim();
  const hasSuiVault = /^0x[0-9a-fA-F]{64}$/.test(suiVaultAddress);
  const suiUsdc = Number(suiPortfolio?.usdc?.balanceHuman ?? 0) || 0;
  const suiNative = Number(suiPortfolio?.sui?.totalAvailableSui ?? 0) || 0;
  const suiUsdPrice =
    Number(
      suiPriceQuote?.price ??
        (suiPortfolio as any)?.sui?.priceUsd ??
        (suiPortfolio as any)?.suiPriceUsd ??
        0
    ) || 0;

  const xlmRow = stellarLookup.snap?.tokens?.find((t) => t.symbol.toUpperCase() === 'XLM');
  const usdcRow = stellarLookup.snap?.tokens?.find((t) => t.symbol.toUpperCase() === 'USDC');
  const stellarUsdc = Number(usdcRow?.amount ?? usdcRow?.vaultAmount ?? 0) || 0;
  const rawXlmVault = Number(xlmRow?.vaultAmount ?? 0) || 0;
  const rawXlmTotal = Number(xlmRow?.amount ?? rawXlmVault) || 0;
  const ownerXlmOnly = Math.max(0, rawXlmTotal - rawXlmVault);
  // Keep 1.5 XLM network base reserve on classic G account while counting 100% of Soroban vault XLM
  const spendableStellarXlm = rawXlmVault + Math.max(0, ownerXlmOnly - 1.5);

  return {
    hasSuiVault,
    suiVaultAddress: hasSuiVault ? suiVaultAddress : null,
    suiUsdc,
    suiNative,
    suiUsdPrice,
    hasStellarVault: Boolean(stellarLookup.refundG),
    stellarRefundAddress: stellarLookup.refundG,
    stellarUsdc,
    stellarXlm: spendableStellarXlm,
    xlmUsdPrice: xlmUsdPriceFallback,
  };
}

function parseToolTextJson(res: { content?: Array<{ type: string; text?: string }> } | null | undefined): Record<string, any> | null {
  const txt = res?.content?.[0]?.text;
  if (!txt) return null;
  try {
    return JSON.parse(txt) as Record<string, any>;
  } catch {
    return null;
  }
}

function resolveNigerianBankFromArgs(args: {
  bankCode?: string;
  bankName?: string;
}): NigerianBankEntry | null {
  const code = String(args.bankCode || '').trim();
  if (code) {
    const byCode = NIGERIAN_BANKS.find((b) => b.code === code);
    if (byCode) return byCode;
  }
  const rawName = String(args.bankName || '').trim().toLowerCase();
  if (!rawName) return null;

  const aliases: Record<string, string> = {
    gtb: '058',
    'gt b': '058',
    gtbank: '058',
    'gt bank': '058',
    'g t bank': '058',
    guaranty: '058',
    uba: '033',
    'u b a': '033',
    access: '044',
    zenith: '057',
    firstbank: '011',
    'first bank': '011',
    fbn: '011',
    opay: '100004',
    'o pay': '100004',
    'o-pay': '100004',
    'oh pay': '100004',
    'o p o': '100004',
    'o pen': '100004',
    palmpay: '100033',
    'palm pay': '100033',
    kuda: '090267',
    moniepoint: '090405',
    'monie point': '090405',
    fidelity: '070',
    fcmb: '214',
    wema: '035',
    alat: '035',
    stanbic: '221',
    sterling: '232',
    union: '032',
    ecobank: '050',
    polaris: '076',
    keystone: '082',
    unity: '215',
    providus: '101',
    titan: '102',
    globus: '00103',
    jaiz: '301',
    vfd: '566',
    carbon: '565',
    fairmoney: '51318',
  };
  for (const [alias, aliasCode] of Object.entries(aliases)) {
    if (rawName === alias || rawName.includes(alias)) {
      const hit = NIGERIAN_BANKS.find((b) => b.code === aliasCode);
      if (hit) return hit;
    }
  }
    return (
    NIGERIAN_BANKS.find(
      (b) =>
        b.name.toLowerCase().includes(rawName) ||
        b.shortName.toLowerCase().includes(rawName) ||
        rawName.includes(b.shortName.toLowerCase())
    ) || null
  );
}

/**
 * Converts ANY user-spoken cash-out amount (USD dollars like "$0.5", crypto like "5 USDC" /
 * "10 XLM" / "2 SUI", NGN like "₦2,000", or "all" balance) into the exact NGN bank payout amount
 * required by Linq's `POST /b2b/offramp`.
 */
export function resolveOfframpTargetAmountNgn(params: {
  amountNgn?: number;
  amountUsd?: number;
  amountCrypto?: number;
  sourceAsset?: string;
  coin?: 'usdc' | 'xlm';
  amountAll?: boolean;
  ngnPerUsd: number;
  ngnPerXlm: number;
  suiUsdPrice: number;
  balances?: MultiVaultOfframpBalances | null;
}): { amountNGN: number; inputSummary: string | null } {
  if (params.amountNgn && Number.isFinite(params.amountNgn) && params.amountNgn > 0) {
    return {
      amountNGN: Number(params.amountNgn.toFixed(2)),
      inputSummary: `₦${params.amountNgn.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`,
    };
  }
  if (params.amountUsd && Number.isFinite(params.amountUsd) && params.amountUsd > 0) {
    const ngn = Number((params.amountUsd * params.ngnPerUsd).toFixed(2));
    return {
      amountNGN: ngn,
      inputSummary: `$${params.amountUsd} USD (≈ ₦${ngn.toLocaleString('en-NG', { maximumFractionDigits: 2 })})`,
    };
  }
  if (params.amountCrypto && Number.isFinite(params.amountCrypto) && params.amountCrypto > 0) {
    const assetUpper = String(params.sourceAsset || params.coin || 'USDC').trim().toUpperCase();
    if (assetUpper === 'XLM' || assetUpper === 'LUMENS') {
      const rateXlm = params.ngnPerXlm > 0 ? params.ngnPerXlm : 0;
      const ngn = Number((params.amountCrypto * rateXlm).toFixed(2));
      return { amountNGN: ngn, inputSummary: `${params.amountCrypto} XLM` };
    }
    if (assetUpper === 'SUI') {
      const usd = params.amountCrypto * Math.max(0, params.suiUsdPrice);
      const ngn = Number((usd * params.ngnPerUsd).toFixed(2));
      return { amountNGN: ngn, inputSummary: `${params.amountCrypto} SUI` };
    }
    const ngn = Number((params.amountCrypto * params.ngnPerUsd).toFixed(2));
    return { amountNGN: ngn, inputSummary: `${params.amountCrypto} ${assetUpper}` };
  }
  if (params.amountAll && params.balances) {
    const b = params.balances;
    const totalUsd =
      Math.max(0, b.suiUsdc) +
      Math.max(0, b.suiNative) * Math.max(0, b.suiUsdPrice) +
      Math.max(0, b.stellarUsdc) +
      Math.max(0, b.stellarXlm) * Math.max(0, b.xlmUsdPrice);
    // Leave a 1% cushion for Linq/bridge spread so "cash out all" never overshoots by a cent
    const safeUsd = Math.max(0, totalUsd * 0.99);
    const ngn = Number((safeUsd * params.ngnPerUsd).toFixed(2));
    return { amountNGN: ngn, inputSummary: `all available (~$${safeUsd.toFixed(2)})` };
  }
  return { amountNGN: 0, inputSummary: null };
}

interface PendingOfframpDraft {
  chain?: 'sui' | 'stellar';
  coin?: 'usdc' | 'xlm';
  amountNgn?: number;
  amountUsd?: number;
  amountCrypto?: number;
  sourceAsset?: string;
  amountAll?: boolean;
  bankCode?: string;
  bankName?: string;
  bankAccount?: string;
  accountName?: string;
  updatedAt: number;
}

const PENDING_OFFRAMP_DRAFTS = new Map<string, PendingOfframpDraft>();
const PENDING_OFFRAMP_TTL_MS = 10 * 60 * 1000;

async function readMergedOfframpDraft(
  customerRef: string,
  incoming: {
    chain?: 'sui' | 'stellar';
    coin?: 'usdc' | 'xlm';
    amountNgn?: number;
    amountUsd?: number;
    amountCrypto?: number;
    sourceAsset?: string;
    amountAll?: boolean;
    bankCode?: string;
    bankName?: string;
    bankAccount?: string;
    accountName?: string;
  }
): Promise<PendingOfframpDraft> {
  const now = Date.now();
  const dbKey = `linq_offramp_draft_v1:${customerRef}`;
  let prev = PENDING_OFFRAMP_DRAFTS.get(customerRef);
  if (!prev) {
    try {
      const raw = await getProtocolObjectId(dbKey, '');
      if (raw) {
        const parsed = JSON.parse(raw) as PendingOfframpDraft;
        if (parsed && typeof parsed.updatedAt === 'number') prev = parsed;
      }
    } catch {
      // non-fatal
    }
  }
  const base: PendingOfframpDraft =
    prev && now - prev.updatedAt <= PENDING_OFFRAMP_TTL_MS ? prev : { updatedAt: now };

  const hasNewAmount =
    (incoming.amountNgn && Number.isFinite(incoming.amountNgn) && incoming.amountNgn > 0) ||
    (incoming.amountUsd && Number.isFinite(incoming.amountUsd) && incoming.amountUsd > 0) ||
    (incoming.amountCrypto && Number.isFinite(incoming.amountCrypto) && incoming.amountCrypto > 0) ||
    Boolean(incoming.amountAll);

  const cleanAcct = String(incoming.bankAccount || '').replace(/\D+/g, '');
  const merged: PendingOfframpDraft = {
    chain: incoming.chain || base.chain,
    coin: incoming.coin || base.coin,
    amountNgn: hasNewAmount
      ? incoming.amountNgn && incoming.amountNgn > 0
        ? incoming.amountNgn
        : undefined
      : base.amountNgn,
    amountUsd: hasNewAmount
      ? incoming.amountUsd && incoming.amountUsd > 0
        ? incoming.amountUsd
        : undefined
      : base.amountUsd,
    amountCrypto: hasNewAmount
      ? incoming.amountCrypto && incoming.amountCrypto > 0
        ? incoming.amountCrypto
        : undefined
      : base.amountCrypto,
    sourceAsset: incoming.sourceAsset?.trim() || (hasNewAmount ? undefined : base.sourceAsset),
    amountAll: hasNewAmount ? Boolean(incoming.amountAll) : base.amountAll,
    bankCode: incoming.bankCode?.trim() || base.bankCode,
    bankName: incoming.bankName?.trim() || base.bankName,
    bankAccount: /^\d{10}$/.test(cleanAcct) ? cleanAcct : base.bankAccount,
    accountName: incoming.accountName?.trim() || base.accountName,
    updatedAt: now,
  };
  PENDING_OFFRAMP_DRAFTS.set(customerRef, merged);
  await saveProtocolObjectId(dbKey, JSON.stringify(merged), 'Temporary multi-turn offramp draft').catch(
    () => {}
  );
  return merged;
}

async function clearPendingOfframpDraft(customerRef: string): Promise<void> {
  PENDING_OFFRAMP_DRAFTS.delete(customerRef);
  await saveProtocolObjectId(`linq_offramp_draft_v1:${customerRef}`, '', 'Cleared offramp draft').catch(
    () => {}
  );
}

interface PendingOnrampDraft {
  destinationChain?: 'sui' | 'stellar';
  asset?: string;
  recipient?: string;
  amountNgn?: number;
  amountUsd?: number;
  amountCrypto?: number;
  updatedAt: number;
}

const PENDING_ONRAMP_DRAFTS = new Map<string, PendingOnrampDraft>();
const PENDING_ONRAMP_TTL_MS = 10 * 60 * 1000;

async function readMergedOnrampDraft(
  customerRef: string,
  incoming: {
    destinationChain?: 'sui' | 'stellar';
    asset?: string;
    recipient?: string;
    amountNgn?: number;
    amountUsd?: number;
    amountCrypto?: number;
  }
): Promise<PendingOnrampDraft> {
  const now = Date.now();
  const dbKey = `linq_onramp_draft_v1:${customerRef}`;
  let prev = PENDING_ONRAMP_DRAFTS.get(customerRef);
  if (!prev) {
    try {
      const raw = await getProtocolObjectId(dbKey, '');
      if (raw) {
        const parsed = JSON.parse(raw) as PendingOnrampDraft;
        if (parsed && typeof parsed.updatedAt === 'number') prev = parsed;
      }
    } catch {
      // non-fatal
    }
  }
  const base: PendingOnrampDraft =
    prev && now - prev.updatedAt <= PENDING_ONRAMP_TTL_MS ? prev : { updatedAt: now };

  const hasNewAmount =
    (incoming.amountNgn && Number.isFinite(incoming.amountNgn) && incoming.amountNgn > 0) ||
    (incoming.amountUsd && Number.isFinite(incoming.amountUsd) && incoming.amountUsd > 0) ||
    (incoming.amountCrypto && Number.isFinite(incoming.amountCrypto) && incoming.amountCrypto > 0);

  const rawIncomingRecipient = String(incoming.recipient || '').trim();
  const isExplicitSelf = /^(?:me|my|myself|self|my\s+vault|my\s+wallet)$/i.test(rawIncomingRecipient);

  const merged: PendingOnrampDraft = {
    destinationChain: incoming.destinationChain || base.destinationChain,
    asset: incoming.asset?.trim() || base.asset,
    recipient: isExplicitSelf ? undefined : rawIncomingRecipient || base.recipient,
    amountNgn: hasNewAmount
      ? incoming.amountNgn && incoming.amountNgn > 0
        ? incoming.amountNgn
        : undefined
      : base.amountNgn,
    amountUsd: hasNewAmount
      ? incoming.amountUsd && incoming.amountUsd > 0
        ? incoming.amountUsd
        : undefined
      : base.amountUsd,
    amountCrypto: hasNewAmount
      ? incoming.amountCrypto && incoming.amountCrypto > 0
        ? incoming.amountCrypto
        : undefined
      : base.amountCrypto,
    updatedAt: now,
  };
  PENDING_ONRAMP_DRAFTS.set(customerRef, merged);
  await saveProtocolObjectId(dbKey, JSON.stringify(merged), 'Temporary multi-turn onramp draft').catch(
    () => {}
  );
  return merged;
}

async function clearPendingOnrampDraft(customerRef: string): Promise<void> {
  PENDING_ONRAMP_DRAFTS.delete(customerRef);
  await saveProtocolObjectId(`linq_onramp_draft_v1:${customerRef}`, '', 'Cleared onramp draft').catch(
    () => {}
  );
}

function resolveLinqAssetFromArgs(args: {
  asset?: string;
  destinationChain?: string;
}): LinqOnrampAsset {
  const rawAsset = String(args.asset || '').trim().toLowerCase();
  const rawChain = String(args.destinationChain || '').trim().toLowerCase();
  if (rawAsset === 'xlm' || rawAsset === 'stellar_xlm' || rawAsset === 'lumens') return 'xlm';
  if (rawAsset === 'stellar' || rawAsset === 'stellar_usdc' || rawAsset === 'usdc_stellar') {
    return 'stellar';
  }
  if (rawChain === 'stellar' || rawChain === 'xlm') {
    return rawAsset === 'xlm' ? 'xlm' : 'stellar';
  }
  return 'sui';
}

async function resolveCallerOnrampIdentity(user: AuthUser): Promise<{
  ownerGmail: string | null;
  ownerAddress: string | null;
  ownerIdentityId: string | null;
  customerRef: string;
  suiAddress: string | null;
  stellarAddress: string | null;
}> {
  const principalEmailOrSub = user.gmail || user.sub || user.address || '';
  const customerRef = deriveLinqCustomerRef(principalEmailOrSub);

  const ownAgent = await findIWalletAgentStrict(
    user.agentId || user.address || user.gmail || '',
    undefined,
    { requireSpendCredentials: false }
  ).catch(() => null);
  const ownerIdentityId = (ownAgent?.identity_id || user.agentId || '').trim() || null;
  const suiCandidate = (ownerIdentityId || user.address || '').trim();
  const suiAddress = /^0x[0-9a-fA-F]{64}$/.test(suiCandidate) ? suiCandidate : null;

  const lookupKeys = [user.gmail, user.address, ownerIdentityId, user.sub].filter(
    (k): k is string => Boolean(k && k.trim())
  );
  const binding =
    lookupKeys.length > 0
      ? await lookupCrossChainBindingForUser({ chain: 'stellar', keys: lookupKeys }).catch(
          () => null
        )
      : null;
  const deviceOwner =
    lookupKeys.length > 0 ? resolveBoundStellarDeviceOwnerForUser(lookupKeys) : null;
  const vaultOwner = lookupKeys.length > 0 ? resolveBoundStellarOwnerForUser(lookupKeys) : null;
  const stellarAddress =
    [deviceOwner, binding?.owner_address, vaultOwner]
      .map((a) => String(a || '').trim())
      .find((a) => /^G[A-Z2-7]{55}$/.test(a)) || null;

  return {
    ownerGmail: user.gmail || null,
    ownerAddress: user.address || null,
    ownerIdentityId,
    customerRef,
    suiAddress,
    stellarAddress,
  };
}

export interface NairaOnrampCreateArgs {
  destinationChain?: 'sui' | 'stellar';
  asset?: string;
  recipient?: string;
  amountNgn?: number;
  amountUsd?: number;
  amountCrypto?: number;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  nin?: string;
}

const ONRAMP_SPOKEN_NUMS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  twentyfive: 25,
  thirty: 30,
  forty: 40,
  fifty: 50,
  hundred: 100,
};

/**
 * Pure deterministic parser for unambiguous ₦ Naira onramp deposit/funding requests
 * in ANY unit (USDC, XLM, USD, or NGN) — e.g.:
 * - "fund my stellar vault with 1 usdc from my naira account"
 * - "i want to fund my stellar vault with 1 usdc from my nair account"
 * - "fund my stellar vault with 10 xlm via bank transfer"
 * - "deposit 10,000 naira into my sui vault"
 * - "pay @david 5 usdc from my naira account"
 *
 * Returns `null` when missing an amount, submitting NIN/KYC fields, checking status/rates,
 * or expressing a compound multi-step command so the LLM specialist handles those cleanly.
 */
export function parseDirectNairaOnrampRequest(rawText: string): NairaOnrampCreateArgs | null {
  const cleanRaw = String(rawText || '').trim();
  if (!cleanRaw || cleanRaw.length > 240) return null;

  // Normalize common voice ASR garbles & typos locally so both typed and spoken paths parse identically
  const text = cleanRaw
    .replace(/\b(?:vo\s+tes?|vo\s+lt|va\s+ult)\b/gi, 'vault')
    .replace(/\b(?:ex\s+cellen\s*t|ex\s*cellent)\s+(?=account\b|wallet\b|vault\b|address\b)/gi, 'XLM ')
    .replace(/\b(?:nai\s*ra|ny\s*ra|nira)\b/gi, 'naira')
    .replace(/\bnair(?=\s+(?:bank\s+)?(?:account|transfer|deposit|on[- ]?ramp|cash)\b)/gi, 'naira')
    .replace(/\b(?:u\s+s\s+d\s+c|u\s*s\s*d\s+see|usd\s+c)\b/gi, 'USDC')
    .replace(/\b(?:x\s+l\s+m|ex\s+el\s+em|x\s+lm|xl\s+m)\b/gi, 'XLM')
    .replace(/\b(\d+(?:\.\d+)?)(usdc|xlm|usd|ngn)\b/gi, '$1 $2')
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|hundred)\s+thousand\s+(?=naira\b|ngn\b)/gi,
      (_m, w: string) => `${(ONRAMP_SPOKEN_NUMS[w.toLowerCase()] ?? 1) * 1000} `
    )
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|hundred)\s+(?=usdc\b|xlm\b|lumens?\b|dollars?\b|usd\b|naira\b|ngn\b)/gi,
      (_m, w: string) => `${ONRAMP_SPOKEN_NUMS[w.toLowerCase()] ?? w} `
    );

  // Exclude status checks, pure quote queries, KYC submissions, and compound/scheduled turns
  if (
    /\b(?:status|sta\s*tus|track|pending|history|orders?|did\s+(?:it|my)|what(?:'s|\s+is|\s+was)\s+the\s+update)\b/i.test(
      text
    )
  ) {
    return null;
  }
  if (
    /\b(?:rate|quote|exchange\s+rate|how\s+much\s+(?:is|would|does)|price)\b/i.test(text) &&
    !/\b(?:deposit|fund|top\s*up|add|load|buy|purchase|create|generate|open|start|on[- ]?ramp|pay|send)\b/i.test(
      text
    )
  ) {
    return null;
  }
  if (/\b\d{11}\b|\b(?:nin|first\s*name|last\s*name|surname|verify\s+my\s+kyc)\b/i.test(text)) {
    return null;
  }
  if (
    /\b(?:and\s+then|then\s+(?:send|swap|buy)|after\s+that|tomorrow|every\s+(?:day|week|month)|schedule)\b/i.test(
      text
    )
  ) {
    return null;
  }

  // Extract optional external/@username recipient (vs self vault funding)
  const recipientMatch = text.match(/(?:^|\s)(@[a-z0-9_-]{2,40}|[a-z0-9-]{2,40}\.iwallet\.sui)(?=$|[\s.,!?])/i);
  const recipient = recipientMatch?.[1]?.trim();
  const isSelfVaultPhrase =
    !recipient &&
    /\b(?:my\s+(?:stellar|xlm|sui)?\s*(?:vault|wallet|account)|into\s+my\s+(?:stellar|xlm|sui))\b/i.test(
      text
    );

  // Extract amount in ANY unit: Crypto (USDC/XLM), USD ($/dollars), or NGN (₦/naira/k naira)
  let amountCrypto: number | undefined;
  let amountUsd: number | undefined;
  let amountNgn: number | undefined;
  let asset: string | undefined;

  const cryptoMatch = text.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(usdc|xlm|lumens?)\b/i);
  if (cryptoMatch) {
    const num = Number(cryptoMatch[1]!.replace(/,/g, ''));
    const symRaw = cryptoMatch[2]!.toUpperCase();
    if (Number.isFinite(num) && num > 0) {
      amountCrypto = num;
      asset = symRaw.startsWith('LUMEN') || symRaw === 'XLM' ? 'XLM' : 'USDC';
    }
  }

  if (amountCrypto === undefined) {
    const usdMatch =
      text.match(/\$\s*(\d[\d,]*(?:\.\d+)?)\b/) ||
      text.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars?)\b/i);
    if (usdMatch) {
      const num = Number(usdMatch[1]!.replace(/,/g, ''));
      if (Number.isFinite(num) && num > 0) {
        amountUsd = num;
      }
    }
  }

  if (amountCrypto === undefined && amountUsd === undefined) {
    const ngnMatch =
      text.match(/₦\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i) ||
      text.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:ngn|naira)\b/i);
    if (ngnMatch) {
      const base = Number(ngnMatch[1]!.replace(/,/g, ''));
      const mult = ngnMatch[2] ? 1000 : 1;
      const num = base * mult;
      if (Number.isFinite(num) && num > 0) {
        amountNgn = num;
      }
    }
  }

  if (amountCrypto === undefined && amountUsd === undefined && amountNgn === undefined) {
    return null;
  }

  // Extract explicit destination chain (strip any `.iwallet.sui` handle so recipient handle doesn't falsely force Sui)
  const textWithoutSuins = text.replace(/\b[a-z0-9-]+\.iwallet\.sui\b/gi, '');
  let destinationChain: 'sui' | 'stellar' | undefined;
  const mentionsStellar = /\b(?:stellar|xlm|lumens?)\b/i.test(textWithoutSuins);
  const mentionsSui = /\bsui\b/i.test(textWithoutSuins);
  if (mentionsStellar && !mentionsSui) {
    destinationChain = 'stellar';
  } else if (mentionsSui && !mentionsStellar) {
    destinationChain = 'sui';
  } else if (asset === 'XLM') {
    destinationChain = 'stellar';
  }

  // When user requested "fund my stellar vault with 10000 naira" without naming XLM vs USDC, default to USDC on Stellar (or XLM if XLM was the requested asset)
  if (!asset && destinationChain === 'stellar' && /\b(?:in|as|for)\s+(?:xlm|lumens?)\b/i.test(textWithoutSuins)) {
    asset = 'XLM';
  }

  return {
    ...(destinationChain ? { destinationChain } : {}),
    ...(asset ? { asset } : {}),
    ...(recipient ? { recipient } : isSelfVaultPhrase ? { recipient: 'self' } : {}),
    ...(amountCrypto !== undefined ? { amountCrypto } : {}),
    ...(amountUsd !== undefined ? { amountUsd } : {}),
    ...(amountNgn !== undefined ? { amountNgn } : {}),
  };
}

export async function executeNairaOnrampCreate(
  args: NairaOnrampCreateArgs,
  user?: AuthUser | null
) {
  try {
    const ctxUser = currentExecutionContext()?.user || user;
    if (!ctxUser) {
      return asText({
        ok: false,
        errorCode: 'VALIDATION_ERROR',
        error: 'Sign in with Google first to use ₦ Naira bank onramping.',
      });
    }

    const callerIdent = await resolveCallerOnrampIdentity(ctxUser);
    const draft = await readMergedOnrampDraft(callerIdent.customerRef, {
      destinationChain: args.destinationChain,
      asset: args.asset,
      recipient: args.recipient,
      amountNgn: args.amountNgn && args.amountNgn > 0 ? Number(args.amountNgn) : undefined,
      amountUsd: args.amountUsd && args.amountUsd > 0 ? Number(args.amountUsd) : undefined,
      amountCrypto:
        args.amountCrypto && args.amountCrypto > 0 ? Number(args.amountCrypto) : undefined,
    });

    const rawRecipient = String(draft.recipient || '').trim();
    const isSelfRecipient =
      !rawRecipient || /^(?:me|my|myself|self|my\s+vault|my\s+wallet)$/i.test(rawRecipient);

    const rawAssetLower = String(draft.asset || '').trim().toLowerCase();
    const explicitChainChoice =
      draft.destinationChain ||
      (rawAssetLower === 'xlm' ||
      rawAssetLower === 'lumens' ||
      rawAssetLower === 'stellar' ||
      rawAssetLower === 'stellar_xlm' ||
      rawAssetLower === 'stellar_usdc' ||
      rawAssetLower === 'usdc_stellar'
        ? 'stellar'
        : rawAssetLower === 'sui' || rawAssetLower === 'sui_usdc' || rawAssetLower === 'usdc_sui'
          ? 'sui'
          : undefined);

    const hasAnyAmount = Boolean(
      (draft.amountCrypto && draft.amountCrypto > 0) ||
        (draft.amountUsd && draft.amountUsd > 0) ||
        (draft.amountNgn && draft.amountNgn > 0)
    );
    const needsVaultChoice =
      isSelfRecipient &&
      !explicitChainChoice &&
      Boolean(callerIdent.suiAddress) &&
      Boolean(callerIdent.stellarAddress);

    if (!hasAnyAmount || needsVaultChoice) {
      const missing: string[] = [];
      if (!hasAnyAmount) {
        missing.push('how much ₦ Naira (or USDC/XLM) you want to deposit');
      }
      if (needsVaultChoice) {
        missing.push('whether you want it in your Sui Vault (USDC) or Stellar Vault (USDC/XLM)');
      }
      const msg =
        missing.length === 2
          ? 'How much ₦ Naira (or USDC/XLM) would you like to deposit, and should it go into your Sui Vault or Stellar Vault?'
          : !hasAnyAmount
            ? `How much ₦ Naira (or ${explicitChainChoice === 'stellar' ? 'USDC/XLM' : 'USDC'}) would you like to deposit${rawRecipient && !isSelfRecipient ? ` for ${rawRecipient}` : ''}?`
            : 'Would you like that ₦ Naira deposit sent to your Sui Vault (USDC) or your Stellar Vault (USDC or XLM)?';
      return asText({
        ok: false,
        needsOnrampDetails: true,
        missingFields: missing,
        capturedSoFar: {
          ...(draft.amountNgn ? { amountNgn: draft.amountNgn } : {}),
          ...(draft.amountUsd ? { amountUsd: draft.amountUsd } : {}),
          ...(draft.amountCrypto ? { amountCrypto: draft.amountCrypto } : {}),
          ...(explicitChainChoice ? { destinationChain: explicitChainChoice } : {}),
          ...(draft.asset ? { asset: draft.asset } : {}),
          ...(rawRecipient && !isSelfRecipient ? { recipient: rawRecipient } : {}),
        },
        message: msg,
      });
    }

    const effectiveChain: 'sui' | 'stellar' =
      explicitChainChoice || (!callerIdent.suiAddress && callerIdent.stellarAddress ? 'stellar' : 'sui');
    const asset = resolveLinqAssetFromArgs({
      destinationChain: effectiveChain,
      asset: draft.asset,
    });

    let targetWalletAddress = '';
    let recipientHandle: string | null = null;
    let recipientDomain: string | null = null;

    if (isSelfRecipient) {
      if (asset === 'sui') {
        if (!callerIdent.suiAddress) {
          return asText({
            ok: false,
            errorCode: 'VALIDATION_ERROR',
            error:
              'Your Sui Vault is not activated yet. Complete Passkey onboarding first before onramping to Sui.',
          });
        }
        targetWalletAddress = callerIdent.suiAddress;
      } else {
        if (!callerIdent.stellarAddress) {
          return asText({
            ok: false,
            errorCode: 'VALIDATION_ERROR',
            error:
              'Your Stellar Vault is not linked yet. Activate Stellar in Settings or choose your Sui Vault for this Naira deposit.',
          });
        }
        targetWalletAddress = callerIdent.stellarAddress;
      }
    } else {
      // Support paying ANOTHER @username on the platform directly using ₦ Naira cash from voice/chat!
      const targetChain = asset === 'sui' ? 'sui' : 'stellar';
      const resolved = await resolveCrossChainRecipient({
        rawRecipient,
        chain: targetChain,
        network: 'mainnet',
        user: ctxUser,
      });
      if (resolved.status === 'resolved') {
        if (targetChain === 'stellar') {
          if (!resolved.ownerAddress || !isValidStellarAccountId(resolved.ownerAddress)) {
            return asText({
              ok: false,
              errorCode: 'VALIDATION_ERROR',
              error: `${resolved.handle} does not have an active Classic Stellar (G…) address for Naira settlement yet. Try settling to their Sui USDC vault instead.`,
            });
          }
          targetWalletAddress = resolved.ownerAddress;
        } else {
          targetWalletAddress = resolved.targetAddress;
        }
        recipientHandle = resolved.handle;
        recipientDomain = resolved.domain;
      } else if (resolved.status === 'raw_address') {
        targetWalletAddress = resolved.targetAddress;
        recipientHandle = resolved.displayLabel;
      } else {
        return asText({
          ok: false,
          errorCode: 'VALIDATION_ERROR',
          error: resolved.message || `Could not find iWallet recipient "${rawRecipient}".`,
        });
      }
    }

    const quote = await linqOnrampServiceSingleton.getOnrampRate(asset);

    const requestedInCryptoOrUsd = Boolean(
      (draft.amountCrypto && draft.amountCrypto > 0) || (draft.amountUsd && draft.amountUsd > 0)
    );
    let amountStableCoin = Number(draft.amountCrypto || 0);
    if ((!Number.isFinite(amountStableCoin) || amountStableCoin <= 0) && draft.amountUsd) {
      amountStableCoin =
        asset === 'xlm' && quote.xlmUsdPrice && quote.xlmUsdPrice > 0
          ? Number((Number(draft.amountUsd) / quote.xlmUsdPrice).toFixed(4))
          : Number(Number(draft.amountUsd).toFixed(6));
    }
    if ((!Number.isFinite(amountStableCoin) || amountStableCoin <= 0) && draft.amountNgn) {
      amountStableCoin = Number(
        (Number(draft.amountNgn) / quote.rateNgnPerAsset).toFixed(asset === 'xlm' ? 4 : 6)
      );
    }
    if (!Number.isFinite(amountStableCoin) || amountStableCoin <= 0) {
      return asText({
        ok: false,
        needsOnrampDetails: true,
        message: 'Please specify how much ₦ Naira (or USDC/XLM) you want to deposit or send.',
      });
    }

    if (typeof args.nin === 'string' && args.nin.trim()) {
      await linqOnrampServiceSingleton.ensureCustomerWithNin({
        customerRef: callerIdent.customerRef,
        firstName: String(args.firstName || '').trim(),
        lastName: String(args.lastName || '').trim(),
        email: String(args.email || callerIdent.ownerGmail || '').trim().toLowerCase(),
        phone: typeof args.phone === 'string' ? args.phone.trim() : undefined,
        nin: args.nin.trim(),
        ownerGmail: callerIdent.ownerGmail,
        ownerAddress: callerIdent.ownerAddress,
        ownerIdentityId: callerIdent.ownerIdentityId,
        sourceFlow: 'ai_tool',
      });
    }

    const order = await linqOnrampServiceSingleton.createB2BOnrampOrder({
      customerRef: callerIdent.customerRef,
      asset,
      amountStableCoin,
      walletAddress: targetWalletAddress,
      currency: 'NGN',
      ownerGmail: callerIdent.ownerGmail,
      ownerAddress: callerIdent.ownerAddress,
      ownerIdentityId: callerIdent.ownerIdentityId,
      recipientHandle,
      sourceFlow: 'ai_tool',
    });

    await clearPendingOnrampDraft(callerIdent.customerRef);

    const baseRate = order.platformFee?.baseRateNgn ?? order.rate;
    const iwalletFeeNgn = order.platformFee?.feeNgn ?? 0;
    const bankRailFeeNgn = Math.max(
      0,
      Number(
        (
          order.amountNgn -
          order.amountStableCoin * baseRate -
          (order.platformFee?.appliedToRate ? iwalletFeeNgn : 0)
        ).toFixed(2)
      )
    );
    const chainLabel = asset === 'sui' ? 'Sui' : 'Stellar';
    const destTargetDesc = recipientHandle
      ? `${recipientHandle}'s ${chainLabel} vault`
      : `your ${chainLabel} vault`;
    const ngnFmt = `₦${order.amountNgn.toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
    const rateFmt = `₦${Number(baseRate).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
    const receiveSym = asset === 'xlm' ? 'XLM' : 'USDC';
    const costLead = requestedInCryptoOrUsd
      ? `${order.amountStableCoin} ${receiveSym} on ${chainLabel} costs ${ngnFmt} (at ${rateFmt}/${receiveSym}). `
      : '';
    const instructions = `${costLead}Transfer exactly ${ngnFmt} to ${order.bankName} account ${order.accountNumber} (${order.accountName}). ${order.amountStableCoin} ${receiveSym} will settle automatically into ${destTargetDesc} — your copyable bank transfer details are on screen now.`;

    return asText({
      ok: true,
      action: 'naira_onramp_created',
      orderId: order.orderId,
      bankName: order.bankName,
      accountNumber: order.accountNumber,
      accountName: order.accountName,
      amountNgn: order.amountNgn,
      amountCrypto: order.amountStableCoin,
      receiveSymbol: receiveSym,
      destinationChain: asset === 'sui' ? 'sui' : 'stellar',
      walletAddress: order.walletAddress,
      ...(recipientHandle ? { recipientHandle } : {}),
      ...(recipientDomain ? { recipientDomain } : {}),
      rateNgn: baseRate,
      bankRailFeeNgn,
      platformFee: order.platformFee ?? null,
      expiresAt: order.expiresAt,
      status: order.status,
      guidedReply: instructions,
      instructions,
    });
  } catch (err) {
    if (err instanceof LinqValidationError && err.code === 'kyc_required') {
      return asText({
        ok: false,
        kycRequired: true,
        code: 'kyc_required',
        openReceiveCash: true,
        message:
          'One-time Identity & KYC verification (via Linq / Smile ID, no OTP) is required before using ₦ Naira onramping. Go to Settings → Identity & KYC (/settings?tab=kyc) to complete your one-time Nigerian NIN verification.',
      });
    }
    if (err instanceof LinqValidationError && err.code === 'stellar_usdc_trustline_missing') {
      return asText({
        ok: false,
        errorCode: 'VALIDATION_ERROR',
        code: err.code,
        guidedReply: err.message,
        error: err.message,
      });
    }
    if (err instanceof LinqValidationError) {
      return asText({
        ok: false,
        errorCode: err.code === 'linq_not_configured' ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR',
        code: err.code,
        error: err.message,
      });
    }
    return asError('naira_onramp_create failed', err);
  }
}

/**
 * Linq B2B ₦ Naira Onramp MCP Tools (`agent: 'wallet'`, `mcpServer: 'wallet-kiosk-launch'`).
 * Enables voice & chat users to quote live NGN rates, generate one-time NUBAN virtual accounts
 * directly into their Sui Vault or Stellar Vault, and track settlement status hands-free.
 */
export const NAIRA_ONRAMP_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'naira_onramp_quote',
    title: 'Quote Live ₦ Naira Onramp Rate & Progressive Fee',
    agent: 'onramp',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches the live Linq ₦ Naira onramp rate and calculates iWallet progressive volume-tiered fee (0.10% -> 0.01%) for depositing Naira into the user Sui Vault (USDC) or Stellar Vault (USDC or XLM).',
    schema: {
      destinationChain: z
        .enum(['sui', 'stellar'])
        .optional()
        .describe('Destination vault: "sui" (default) or "stellar"'),
      asset: z
        .string()
        .optional()
        .describe('Asset to receive: "USDC" (default for Sui/Stellar) or "XLM" (Stellar only)'),
      amountNgn: z
        .number()
        .positive()
        .optional()
        .describe('Optional Naira amount to estimate (e.g. 25000)'),
      amountUsd: z
        .number()
        .positive()
        .optional()
        .describe('Optional USD amount to estimate (e.g. 10)'),
      amountCrypto: z
        .number()
        .positive()
        .optional()
        .describe('Optional USDC or XLM amount to estimate (e.g. 10)'),
    },
    handler: async (args) => {
      try {
        const asset = resolveLinqAssetFromArgs(args);
        const quote = await linqOnrampServiceSingleton.getOnrampRate(asset);
        const cryptoAmt =
          args.amountCrypto && args.amountCrypto > 0
            ? Number(args.amountCrypto)
            : args.amountUsd && args.amountUsd > 0
              ? asset === 'xlm' && quote.xlmUsdPrice && quote.xlmUsdPrice > 0
                ? Number((args.amountUsd / quote.xlmUsdPrice).toFixed(4))
                : Number(args.amountUsd)
              : args.amountNgn && args.amountNgn > 0
                ? Number((args.amountNgn / quote.rateNgnPerAsset).toFixed(asset === 'xlm' ? 4 : 6))
                : 10;
        const platformFee = computeLinqPlatformFeeQuote({
          asset,
          amountStableCoin: cryptoAmt,
          baseRateNgn: quote.rateNgnPerAsset,
          ngnPerUsd: quote.ngnPerUsd,
          xlmUsdPrice: quote.xlmUsdPrice,
          applySpreadToRate: readEnvBool('LINQ_APPLY_PLATFORM_FEE_SPREAD', true),
        });
        const estimatedNgn = Number((cryptoAmt * quote.rateNgnPerAsset + platformFee.feeNgn).toFixed(2));
        const chainLabel = quote.receiveChain === 'sui' ? 'Sui' : 'Stellar';
        const guidedReply = `Live Naira onramp rate is ₦${quote.rateNgnPerAsset.toLocaleString('en-NG')} per ${quote.receiveSymbol} (${chainLabel}). ${cryptoAmt} ${quote.receiveSymbol} is about ₦${estimatedNgn.toLocaleString('en-NG', { maximumFractionDigits: 2 })} before bank rail fees (iWallet fee ${platformFee.ratePct}%). Say the amount and vault whenever you want me to generate your one-time bank account.`;
        return asText({
          ok: true,
          provider: 'Linq B2B (Nigeria NUBAN)',
          destinationChain: quote.receiveChain,
          receiveSymbol: quote.receiveSymbol,
          ngnPerUsd: quote.ngnPerUsd,
          rateNgnPerAsset: quote.rateNgnPerAsset,
          estimatedCryptoAmount: cryptoAmt,
          estimatedNgnBeforeBankFee: estimatedNgn,
          platformFee,
          maxUsdcOrderUsd: quote.maxAssetAmount,
          guidedReply,
        });
      } catch (err) {
        return asError('naira_onramp_quote failed', err);
      }
    },
  }),

  defineTool({
    name: 'naira_onramp_create',
    title: 'Generate ₦ Naira Virtual Bank Account (Deposit or Pay @username)',
    agent: 'onramp',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: false,
    description:
      'Creates a live one-time Nigerian NUBAN virtual bank account via Linq so the user can deposit ₦ Naira from any Nigerian bank directly into their own Sui Vault (USDC) or Stellar Vault (USDC/XLM) OR pay another iWallet @username directly in ₦ Naira cash (pass recipient="@username"). ALWAYS call immediately with whatever unit the user gave — amountCrypto+asset (e.g. 1 USDC, 10 XLM), amountUsd (e.g. $5), or amountNgn (e.g. 10000) — so Linq calculates the exact ₦ Naira cost and returns the bank name + 10-digit NUBAN account right away. NEVER ask the user how much Naira to deposit when they already gave a USDC, XLM, or USD amount. Merges multi-turn details automatically. If one-time NIN verification is required, returns kycRequired=true cleanly.',
    schema: {
      destinationChain: z
        .enum(['sui', 'stellar'])
        .optional()
        .describe('Destination vault: "sui" or "stellar"'),
      asset: z
        .string()
        .optional()
        .describe('Asset to receive: "USDC" (Sui or Stellar) or "XLM" (Stellar only)'),
      recipient: z
        .string()
        .optional()
        .describe('Optional on-platform @username (e.g. "@test") or wallet address to pay directly with ₦ Naira cash; omit to deposit into your own vault'),
      amountNgn: z
        .number()
        .positive()
        .optional()
        .describe('Amount in Nigerian Naira to deposit or pay (e.g. 10000 or 25000)'),
      amountUsd: z
        .number()
        .positive()
        .optional()
        .describe('Optional US Dollar amount to deposit or pay via Naira (e.g. 5 or 10)'),
      amountCrypto: z
        .number()
        .positive()
        .optional()
        .describe('Exact crypto amount to deliver (e.g. 1 USDC or 50 XLM)'),
      firstName: z.string().optional().describe('Optional legal first name if completing 1-time NIN KYC'),
      lastName: z.string().optional().describe('Optional legal last name if completing 1-time NIN KYC'),
      email: z.string().optional().describe('Optional real email if completing 1-time NIN KYC'),
      phone: z.string().optional().describe('Optional Nigerian phone number (080...) for 1-time NIN KYC'),
      nin: z.string().optional().describe('Optional 11-digit Nigerian NIN if completing 1-time NIN KYC'),
    },
    handler: async (args, user) => executeNairaOnrampCreate(args, user),
  }),

  defineTool({
    name: 'naira_onramp_status',
    title: 'Check ₦ Naira Deposit Status & Recent Onramp History',
    agent: 'onramp',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Checks live settlement status for a Linq ₦ Naira bank transfer order (or lists the user recent Naira onramp deposits and their statuses).',
    schema: {
      orderId: z
        .string()
        .optional()
        .describe('Optional specific Linq orderId to poll live status for'),
    },
    handler: async (args) => {
      try {
        const ctx = currentExecutionContext();
        const user = ctx?.user;
        if (!user) {
          return asText({ ok: false, error: 'Sign in first to view your Naira deposit status.' });
        }
        const customerRef = deriveLinqCustomerRef(user.gmail || user.sub || user.address || '');
        const orders = await linqOnrampServiceSingleton.listOrdersForCustomer(customerRef);
        const rawQuery = String(args.orderId || '').trim();

        const formatSingleOrderSummary = (
          live: {
            orderId: string;
            status: string;
            completed: boolean;
            failed: boolean;
            amount: number;
            amountNgn: number;
            bankName?: string;
            accountNumber?: string;
          },
          fallbackOrder?: {
            bankName?: string;
            accountNumber?: string;
            asset?: string;
            amountStableCoin?: number;
          } | null
        ): string => {
          const ngn = `₦${live.amountNgn.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
          const bank = live.bankName || fallbackOrder?.bankName || 'bank';
          const nuban = live.accountNumber || fallbackOrder?.accountNumber || '';
          const acctDesc = nuban ? `${bank} (${nuban})` : bank;
          const shortRef =
            live.orderId.length > 16
              ? `${live.orderId.slice(0, 10)}…${live.orderId.slice(-6)}`
              : live.orderId;
          const stLower = String(live.status || '').toLowerCase();

          if (live.completed) {
            const sym = fallbackOrder?.asset === 'xlm' ? 'XLM' : 'USDC';
            return `Completed! Your ${ngn} transfer to ${acctDesc} settled ${live.amount || fallbackOrder?.amountStableCoin || ''} ${sym} into your vault (Ref ${shortRef}).`;
          }
          if (stLower === 'fiat refunded') {
            return `Your ${ngn} deposit to ${acctDesc} (Ref ${shortRef}) has been refunded back to your bank account ("fiat refunded").`;
          }
          if (stLower.includes('refund')) {
            return `Your ${ngn} deposit to ${acctDesc} (Ref ${shortRef}) is currently "${live.status}" — your bank refund is being processed.`;
          }
          if (live.failed) {
            return `Your ${ngn} deposit to ${acctDesc} (Ref ${shortRef}) has status "${live.status}". If you already sent the funds from your bank, failed transfers are queued for an automatic Naira refund back to your sending bank (check again shortly or share Ref ${live.orderId} with support).`;
          }
          return `Your ${ngn} deposit to ${acctDesc} (Ref ${shortRef}) is currently "${live.status}".`;
        };

        if (rawQuery) {
          // Allow matching by full orderId, partial ref prefix/suffix, or 10-digit NUBAN account number
          const matchedOrder =
            orders.find(
              (o) =>
                o.orderId === rawQuery ||
                o.accountNumber === rawQuery ||
                o.orderId.toLowerCase().startsWith(rawQuery.toLowerCase()) ||
                o.orderId.toLowerCase().endsWith(rawQuery.toLowerCase())
            ) || null;
          const targetId = matchedOrder?.orderId || rawQuery;
          const live = await linqOnrampServiceSingleton.getB2BOnrampStatus({
            customerRef,
            orderId: targetId,
          });
          const summary = formatSingleOrderSummary(live, matchedOrder);
          return asText({ ok: true, mode: 'single', summary, guidedReply: summary, ...live });
        }

        // CRITICAL: Always inspect & live-poll the MOST RECENT order (`orders[0]`) first —
        // NEVER silently skip a failed/expired latest order to report an older unpaid NUBAN!
        const latestOrder = orders[0] || null;
        let latestLive = null;
        if (latestOrder) {
          latestLive = await linqOnrampServiceSingleton
            .getB2BOnrampStatus({ customerRef, orderId: latestOrder.orderId })
            .catch(() => null);
        }

        const summary = latestLive
          ? formatSingleOrderSummary(latestLive, latestOrder)
          : latestOrder
            ? formatSingleOrderSummary(
                {
                  orderId: latestOrder.orderId,
                  status: latestOrder.status,
                  completed: latestOrder.completed,
                  failed: ['failed', 'expired', 'fiat refunded'].includes(
                    String(latestOrder.status || '').toLowerCase()
                  ),
                  amount: latestOrder.amountStableCoin,
                  amountNgn: latestOrder.amountNgn,
                  bankName: latestOrder.bankName,
                  accountNumber: latestOrder.accountNumber,
                },
                latestOrder
              )
            : 'No ₦ Naira deposit orders found yet. Tell me how much Naira (or USDC/XLM) you want to deposit and whether to send it to your Sui or Stellar vault.';
        return asText({
          ok: true,
          mode: 'list',
          totalOrders: orders.length,
          latestLiveStatus: latestLive,
          summary,
          guidedReply: summary,
          recentOrders: orders.slice(0, 10).map((o) => ({
            orderId: o.orderId,
            asset: o.asset,
            receiveSymbol: o.asset === 'xlm' ? 'XLM' : 'USDC',
            destinationChain: o.asset === 'sui' ? 'sui' : 'stellar',
            amountNgn: o.amountNgn,
            amountCrypto: o.amountStableCoin,
            bankName: o.bankName,
            accountNumber: o.accountNumber,
            status: o.status,
            completed: o.completed,
            expiresAt: o.expiresAt,
            createdAt: o.createdAt,
          })),
        });
      } catch (err) {
        return asError('naira_onramp_status failed', err);
      }
    },
  }),

  defineTool({
    name: 'naira_offramp_quote',
    title: 'Quote ₦ Naira Offramp Cash-Out Rate & Progressive Fee',
    agent: 'offramp',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches the live Linq ₦ Naira offramp estimate and progressive iWallet fee (0.10% -> 0.01%) for cashing out any USD, crypto (USDC/XLM/SUI), or NGN amount to a Nigerian bank account.',
    schema: {
      chain: z
        .enum(['sui', 'stellar'])
        .optional()
        .describe('Source vault chain: "sui" (default) or "stellar"'),
      coin: z
        .enum(['usdc', 'xlm'])
        .optional()
        .describe('Crypto asset to send: "usdc" (Sui or Stellar) or "xlm" (native Stellar XLM)'),
      amountNgn: z
        .number()
        .nonnegative()
        .optional()
        .describe('Desired Nigerian Naira bank payout amount (e.g. 2000, 10000, 50000)'),
      amountUsd: z
        .number()
        .nonnegative()
        .optional()
        .describe('Optional USD dollar amount (e.g. 0.5, 5, 20) — automatically converted to NGN'),
      amountCrypto: z
        .number()
        .nonnegative()
        .optional()
        .describe('Optional crypto amount (e.g. 5 USDC, 10 XLM, 2 SUI) — automatically converted to NGN'),
      sourceAsset: z
        .string()
        .optional()
        .describe('Asset symbol for amountCrypto (e.g. "USDC", "XLM", "SUI")'),
    },
    handler: async (args) => {
      try {
        const pair = normalizeOfframpPair(
          args.chain || (args.coin === 'xlm' ? 'stellar' : 'sui'),
          args.coin || 'usdc'
        );
        const [usdcRateQuote, xlmRateQuote, suiPriceQuote] = await Promise.all([
          linqOnrampServiceSingleton.getOnrampRate('sui'),
          linqOnrampServiceSingleton.getOnrampRate('xlm').catch(() => null),
          args.sourceAsset?.toUpperCase() === 'SUI'
            ? fetchRealtimeSuiPrice({ currency: 'usd' }).catch(() => null)
            : Promise.resolve(null),
        ]);
        const resolvedAmt = resolveOfframpTargetAmountNgn({
          amountNgn: args.amountNgn,
          amountUsd: args.amountUsd,
          amountCrypto: args.amountCrypto,
          sourceAsset: args.sourceAsset,
          coin: pair.coin,
          ngnPerUsd: usdcRateQuote.ngnPerUsd,
          ngnPerXlm: xlmRateQuote?.rateNgnPerAsset ?? 0,
          suiUsdPrice: suiPriceQuote?.price ?? 0,
        });
        const finalNgn = resolvedAmt.amountNGN > 0 ? resolvedAmt.amountNGN : 5000;
        const quote = await linqOfframpServiceSingleton.getOfframpQuote({
          chain: pair.chain,
          coin: pair.coin,
          amountNGN: finalNgn,
        });
        return asText({
          ok: true,
          provider: 'Linq B2B Offramp (Nigeria Bank Payout)',
          ...(resolvedAmt.inputSummary ? { convertedFrom: resolvedAmt.inputSummary } : {}),
          ...quote,
          trustlineNote:
            pair.coin === 'xlm'
              ? 'Native XLM requires no Stellar trustline check.'
              : pair.chain === 'stellar'
                ? 'Stellar USDC refund address requires a USDC trustline.'
                : 'Direct Sui USDC offramp rail.',
        });
      } catch (err) {
        return asError('naira_offramp_quote failed', err);
      }
    },
  }),

  defineTool({
    name: 'naira_offramp_create',
    title: 'Cash Out Crypto (Any USD, Crypto, or NGN Amount — Auto Sui + Stellar Funding) to ₦ Nigerian Bank',
    agent: 'offramp',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'F',
    readOnly: false,
    description:
      'Autonomously cashes out ANY USD amount (e.g. "$0.5", "$10"), crypto amount (e.g. "5 USDC", "10 XLM", "2 SUI"), "all" balance, or Naira amount directly from the user Sui Vault and/or Stellar Vault into a Nigerian bank via Linq (`POST /b2b/offramp`). Automatically converts USD/crypto to live NGN, inspects BOTH vaults, picks whichever vault has enough USDC/XLM (or aggregates across Sui + Stellar via NEAR Intents if split), auto-resolves the bank account holder name from the user verified profile (NEVER ask for their name!), locks the Linq order, and immediately pulls and sends the exact crypto from the user vault without asking them to make a manual transfer. NEVER ask about KYC/NIN unless this tool returns kycRequired=true.',
    schema: {
      chain: z
        .enum(['sui', 'stellar'])
        .optional()
        .describe('Optional preferred source vault: omit to auto-pick or aggregate across Sui + Stellar'),
      coin: z
        .enum(['usdc', 'xlm'])
        .optional()
        .describe('Optional preferred asset ("usdc" or "xlm"): omit to auto-pick from funded vault'),
      amountUsd: z
        .number()
        .nonnegative()
        .optional()
        .describe('Amount in US Dollars to cash out (e.g. 0.5 for "$0.5", 5 for "$5") — automatically converted to live NGN'),
      amountNgn: z
        .number()
        .nonnegative()
        .optional()
        .describe('Amount in Nigerian Naira to receive in the bank account (min ₦500)'),
      amountCrypto: z
        .number()
        .nonnegative()
        .optional()
        .describe('Optional crypto amount to cash out (e.g. 5 USDC, 10 XLM, 2 SUI) — automatically converted to live NGN'),
      sourceAsset: z
        .string()
        .optional()
        .describe('Token symbol for amountCrypto when not USD/NGN (e.g. "USDC", "XLM", "SUI")'),
      amountAll: z
        .boolean()
        .optional()
        .describe('Set true when the user asks to cash out ALL / MAX of their available balance'),
      bankName: z
        .string()
        .optional()
        .describe('Nigerian bank name or short name (e.g. OPay, GTBank, UBA, Access, Zenith, Kuda, First Bank)'),
      bankCode: z.string().optional().describe('Optional CBN bank code (e.g. 999992, 058, 033, 044, 057)'),
      bankAccount: z.string().optional().describe('10-digit Nigerian NUBAN bank account number'),
      accountName: z
        .string()
        .optional()
        .describe('OPTIONAL — NEVER ask the user for their name; auto-resolved from verified profile unless paying a third party'),
      nin: z.string().optional().describe('ONLY pass if tool previously returned kycRequired=true'),
    },
    handler: async (args) => {
      try {
        const ctxUser = currentExecutionContext()?.user;
        if (!ctxUser) {
          return asText({ ok: false, error: 'Sign in first to cash out to a Nigerian bank account.' });
        }

        const customerRef = deriveLinqCustomerRef(
          ctxUser.gmail || ctxUser.sub || ctxUser.address || ''
        );
        const draft = await readMergedOfframpDraft(customerRef, {
          chain: args.chain,
          coin: args.coin,
          amountNgn: args.amountNgn && args.amountNgn > 0 ? args.amountNgn : undefined,
          amountUsd: args.amountUsd && args.amountUsd > 0 ? args.amountUsd : undefined,
          amountCrypto: args.amountCrypto && args.amountCrypto > 0 ? args.amountCrypto : undefined,
          sourceAsset: args.sourceAsset,
          amountAll: args.amountAll,
          bankCode: args.bankCode,
          bankName: args.bankName,
          bankAccount: args.bankAccount,
          accountName: args.accountName,
        });

        // Fall back to user's most recent saved offramp bank details if they only named the bank or amount
        const priorOrders = await linqOfframpServiceSingleton
          .listOrdersForCustomer(customerRef)
          .catch(() => []);
        const latestPrior = priorOrders[0] || null;

        const resolvedBank =
          resolveNigerianBankFromArgs({
            bankCode: draft.bankCode,
            bankName: draft.bankName,
          }) ||
          (latestPrior && !draft.bankName && !draft.bankCode
            ? resolveNigerianBankFromArgs({
                bankCode: latestPrior.bankCode,
                bankName: latestPrior.bankName,
              })
            : null);

        const cleanAcct =
          String(draft.bankAccount || '').replace(/\D+/g, '') ||
          (latestPrior && resolvedBank?.code === latestPrior.bankCode
            ? latestPrior.bankAccount
            : '');

        // Auto-resolve account holder name — NEVER ask the user for their name!
        const resolvedAccountName = await resolveOfframpAccountName({
          explicitAccountName: draft.accountName,
          customerRef,
          bankCode: resolvedBank?.code,
          bankAccount: cleanAcct,
          ownerGmail: ctxUser.gmail || null,
          ownerName: ctxUser.name || null,
          ownerHandle: ctxUser.agentName || null,
          priorOrders,
        });

        // Fetch live NGN/USD + XLM rates AND live Sui + Stellar vault balances in parallel!
        const [usdcRateQuote, xlmRateQuote] = await Promise.all([
          linqOnrampServiceSingleton.getOnrampRate('sui'),
          linqOnrampServiceSingleton.getOnrampRate('xlm').catch(() => null),
        ]);
        const balances = await inspectMultiVaultBalancesForOfframp(
          ctxUser,
          xlmRateQuote?.xlmUsdPrice ?? 0.2
        );

        const { amountNGN, inputSummary } = resolveOfframpTargetAmountNgn({
          amountNgn: draft.amountNgn,
          amountUsd: draft.amountUsd,
          amountCrypto: draft.amountCrypto,
          sourceAsset: draft.sourceAsset,
          coin: draft.coin,
          amountAll: draft.amountAll,
          ngnPerUsd: usdcRateQuote.ngnPerUsd,
          ngnPerXlm: xlmRateQuote?.rateNgnPerAsset ?? 0,
          suiUsdPrice: balances.suiUsdPrice,
          balances,
        });

        // Only require: amount (>= ₦500 / ~$0.35), Nigerian bank, and 10-digit NUBAN (NEVER account holder name!)
        const minUsdApprox = Number((500 / usdcRateQuote.ngnPerUsd).toFixed(2));
        const missing: string[] = [];
        if (!Number.isFinite(amountNGN) || amountNGN < 500) {
          missing.push(
            amountNGN > 0 && amountNGN < 500
              ? `a cash-out amount of at least ₦500 (≈ $${minUsdApprox}; ${inputSummary || `₦${amountNGN}`} is below Linq's ₦500 minimum)`
              : `payout amount (e.g. $1, $5, 5 USDC, or ₦2,000 — minimum ₦500 / ≈ $${minUsdApprox})`
          );
        }
        if (!resolvedBank) {
          missing.push('Nigerian bank name (e.g. OPay, GTBank, UBA, Access, Zenith, Kuda)');
        }
        if (!/^\d{10}$/.test(cleanAcct)) {
          missing.push('10-digit NUBAN account number');
        }

        if (missing.length > 0) {
          return asText({
            ok: false,
            needsBankDetails: true,
            capturedSoFar: {
              ...(amountNGN >= 500 ? { amountNGN, convertedFrom: inputSummary } : {}),
              ...(resolvedBank ? { bankName: resolvedBank.name, bankCode: resolvedBank.code } : {}),
              ...(/^\d{10}$/.test(cleanAcct) ? { bankAccount: cleanAcct } : {}),
              accountName: resolvedAccountName,
            },
            missingFields: missing,
            message: `I just need ${missing.join(' and ')} to send the payout (no name or manual transfer needed).`,
          });
        }

        const routeDecision = selectSmartOfframpFundingRoute({
          balances,
          amountNGN,
          ngnPerUsd: usdcRateQuote.ngnPerUsd,
          ngnPerXlm: xlmRateQuote?.rateNgnPerAsset ?? 0,
          preferredChain: args.chain ?? null,
          preferredCoin: args.coin ?? null,
        });

        if (!routeDecision.ok) {
          return asText({
            ok: false,
            insufficientBalance: true,
            totalSpendableUsd: routeDecision.totalSpendableUsd,
            neededUsd: routeDecision.neededUsd,
            balances: {
              suiUsdc: balances.suiUsdc,
              suiNative: balances.suiNative,
              stellarUsdc: balances.stellarUsdc,
              stellarXlm: balances.stellarXlm,
            },
            error: routeDecision.message,
          });
        }

        const chosenChain = routeDecision.chain;
        const chosenCoin = routeDecision.coin;
        const refundAddress =
          chosenChain === 'sui'
            ? balances.suiVaultAddress || ''
            : balances.stellarRefundAddress || '';

        if (typeof args.nin === 'string' && args.nin.trim()) {
          const nameParts = resolvedAccountName.split(/\s+/).filter(Boolean);
          await linqOnrampServiceSingleton.ensureCustomerWithNin({
            customerRef,
            firstName: nameParts[0] || resolvedAccountName,
            lastName: nameParts.slice(1).join(' ') || nameParts[0] || resolvedAccountName,
            email: String(ctxUser.gmail || '').trim().toLowerCase(),
            nin: args.nin.trim(),
            ownerGmail: ctxUser.gmail || null,
            ownerAddress: ctxUser.address || null,
            ownerIdentityId: ctxUser.agentId || null,
            sourceFlow: 'ai_tool',
          });
        }

        // Guard against accidental duplicate cash-out when an identical payout is already in flight
        const existingActive = await linqOfframpServiceSingleton
          .findRecentActiveMatchingOrder({
            customerRef,
            bankCode: resolvedBank!.code,
            bankAccount: cleanAcct,
            amountNGN,
            maxAgeMs: 10 * 60_000,
          })
          .catch(() => null);
        if (
          existingActive &&
          (existingActive.depositTxHash || existingActive.status !== 'initiated')
        ) {
          const liveStatus = await linqOfframpServiceSingleton
            .getB2BOfframpStatus(existingActive.id)
            .catch(() => null);
          const effectiveStatus = liveStatus?.status || existingActive.status;
          const isStillActive = liveStatus ? !liveStatus.terminal : !existingActive.terminal;
          if (isStillActive) {
            await clearPendingOfframpDraft(customerRef);
            return asText({
              ok: true,
              duplicatePrevented: true,
              orderId: existingActive.id,
              status: effectiveStatus,
              amountNGN: existingActive.amountNGN,
              amountStableCoin: existingActive.amountStableCoin,
              bankName: existingActive.bankName,
              bankAccount: existingActive.bankAccount,
              accountName: existingActive.accountName,
              depositTxHash: liveStatus?.depositTxHash || existingActive.depositTxHash || null,
              message: `Your ₦${existingActive.amountNGN.toLocaleString('en-NG')} cash-out to ${existingActive.bankName} (${existingActive.bankAccount}) is already in progress (Linq status: "${effectiveStatus}"). I did not start a duplicate transfer — you'll get a live notification as soon as Linq finishes or refunds the bank payout.`,
            });
          }
        }

        const order = await linqOfframpServiceSingleton.createB2BOfframpOrder({
          customerRef,
          amountNGN,
          chain: chosenChain,
          coin: chosenCoin,
          bankAccount: cleanAcct,
          bankCode: resolvedBank!.code,
          bankName: resolvedBank!.name,
          accountName: resolvedAccountName,
          refundAddress,
          currency: 'NGN',
          ownerGmail: ctxUser.gmail || null,
          ownerName: ctxUser.name || null,
          ownerAddress: ctxUser.address || null,
          ownerIdentityId: balances.suiVaultAddress || ctxUser.agentId || null,
          sourceFlow: 'ai_tool',
        });

        // Clear multi-turn draft once live Linq order is created
        await clearPendingOfframpDraft(customerRef);

        const sym = order.coin === 'xlm' ? 'XLM' : 'USDC';
        const ngnFmt = `₦${order.amountNGN.toLocaleString('en-NG', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;

        // Security rule: Because offramp funds are LEAVING the platform to an external bank rail,
        // ALWAYS require explicit Passkey / user authorization (never silently auto-execute off-platform!):
        // - Direct Sui USDC: Gas-Station-sponsored Passkey Owner Direct Send (`owner_withdraw_v2`) with exact fee gross-up!
        // - Cross-vault aggregation (Sui + Stellar): NEAR Intents plan with `autoExecute: false` (requires user tap).
        // - Direct Stellar USDC/XLM: Soroban intent with `autoExecute: false` (requires explicit user tap).
        let fundingParsed: Record<string, any> | null = null;
        let fundingError: string | null = null;

        if (order.chain === 'sui') {
          if (routeDecision.mode === 'direct_sui_usdc') {
            const pkRes = await executePreparePasskeyDirectSend(
              {
                recipientAddress: order.walletAddress,
                asset: 'USDC',
                amount: order.grossVaultAmount ?? order.amountStableCoin,
                ...(order.grossVaultAmountRaw ? { amountRaw: order.grossVaultAmountRaw } : {}),
              },
              ctxUser
            );
            fundingParsed = parseToolTextJson(pkRes);
            if (pkRes?.isError || fundingParsed?.ok === false) {
              fundingError = String(
                fundingParsed?.error || fundingParsed?.message || pkRes?.content?.[0]?.text || ''
              );
            }
          } else {
            // Split balance across Sui + Stellar -> assemble NEAR Intents cross-vault shortfall bridge
            const suiRes = await executeTransferCoin(
              {
                recipientAddress: order.walletAddress,
                asset: 'USDC',
                amount: order.grossVaultAmount ?? order.amountStableCoin,
                ...(order.grossVaultAmountRaw ? { amountRaw: order.grossVaultAmountRaw } : {}),
                confirmed: true,
                enforcePolicy: true,
              },
              ctxUser,
              { serverAuthorizedExternal: true }
            );
            fundingParsed = parseToolTextJson(suiRes);
            if (suiRes?.isError || fundingParsed?.ok === false) {
              fundingError = String(
                fundingParsed?.error || fundingParsed?.message || suiRes?.content?.[0]?.text || ''
              );
            }
          }
        } else {
          const stellarRes = await executeStellarPrepareZkTransfer({
            recipientAddress: order.walletAddress,
            amount: order.amountStableCoin,
            asset: sym,
          });
          fundingParsed = parseToolTextJson(stellarRes);
          if (stellarRes?.isError || fundingParsed?.ok === false) {
            fundingError = String(
              fundingParsed?.error ||
                fundingParsed?.message ||
                stellarRes?.content?.[0]?.text ||
                ''
            );
          }
        }

        // Enrich the Passkey / external authorization card with human-readable bank payout details,
        // and enforce `autoExecute: false` because funds are leaving the platform!
        if (fundingParsed?.pendingOwnerSend) {
          fundingParsed.pendingOwnerSend = {
            ...fundingParsed.pendingOwnerSend,
            recipientDisplay: `${order.bankName} · ${order.bankAccount} (${ngnFmt})`,
            offrampOrderId: order.id,
          };
        }
        if (fundingParsed?.pendingStellarZkIntent) {
          fundingParsed.pendingStellarZkIntent = {
            ...fundingParsed.pendingStellarZkIntent,
            autoExecute: false,
            isExternalRecipient: true,
            shortRecipient: `${order.bankName} · ${order.bankAccount} (${ngnFmt})`,
            offrampOrderId: order.id,
          };
        }
        if (fundingParsed?.pendingNearIntentsSwap) {
          fundingParsed.pendingNearIntentsSwap = {
            ...fundingParsed.pendingNearIntentsSwap,
            autoExecute: false,
            isExternalRecipient: true,
            offrampOrderId: order.id,
          };
        }
        if (fundingParsed?.pendingZkIntent) {
          fundingParsed.pendingZkIntent = {
            ...fundingParsed.pendingZkIntent,
            offrampOrderId: order.id,
          };
        }

        const directTxDigest =
          typeof fundingParsed?.digest === 'string'
            ? fundingParsed.digest
            : typeof fundingParsed?.txDigest === 'string'
              ? fundingParsed.txDigest
              : null;
        if (directTxDigest) {
          await linqOfframpServiceSingleton
            .recordOfframpDepositTx(order.id, directTxDigest)
            .catch(() => {});
        }

        const autoFundingStatus = fundingParsed?.status || (directTxDigest ? 'SENT_ON_CHAIN' : null);
        const autoFundingMode =
          fundingParsed?.status === 'REQUIRES_PASSKEY_DIRECT_SEND'
            ? 'passkey_direct_send'
            : fundingParsed?.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP'
              ? 'near_intents_aggregate'
              : fundingParsed?.status === 'REQUIRES_CLIENT_STELLAR_ZK_PROOF'
                ? 'stellar_zk_proof'
                : fundingParsed?.status === 'REQUIRES_CLIENT_ZK_PROOF'
                  ? 'sui_zk_proof'
                  : directTxDigest
                    ? 'sent_on_chain'
                    : 'manual_fallback';

        const instructions =
          autoFundingMode === 'passkey_direct_send'
            ? `I locked your ${ngnFmt} cash-out to ${order.bankName} (${order.bankAccount}) for ${order.grossVaultAmount ?? order.amountStableCoin} ${sym} (0 gas, exact ${order.amountStableCoin} ${sym} net to Linq). Because funds are leaving iWallet, tap "Authorize with Passkey" on screen to release the payout.`
            : autoFundingMode === 'near_intents_aggregate'
              ? `I locked your ${ngnFmt} cash-out to ${order.bankName} (${order.bankAccount}) and prepared cross-vault aggregation across your Sui & Stellar balances via NEAR Intents (${order.amountStableCoin} ${sym}). Tap Authorize on screen to release the off-platform payout.`
              : autoFundingMode === 'stellar_zk_proof'
                ? `I locked your ${ngnFmt} cash-out to ${order.bankName} (${order.bankAccount}) for ${order.amountStableCoin} ${sym} from your Stellar vault (0 gas). Tap "Prove & Send (0 Gas)" on screen to authorize releasing funds off-platform.`
                : autoFundingMode === 'sui_zk_proof'
                  ? `I locked your ${ngnFmt} cash-out to ${order.bankName} (${order.bankAccount}) for ${order.amountStableCoin} ${sym} from your Sui vault.`
                  : autoFundingMode === 'sent_on_chain'
                    ? `Done! Released ${order.amountStableCoin} ${sym} to Linq (tx ${directTxDigest}). ${ngnFmt} is on its way to ${order.bankName} (${order.bankAccount}).`
                    : `I locked your ${ngnFmt} cash-out to ${order.bankName} (${order.bankAccount}), but preparing Passkey vault authorization hit an issue (${fundingError || 'retry in a moment'}).`;

        return asText({
          ok: true,
          action: 'naira_offramp_created',
          orderId: order.id,
          chain: order.chain,
          coin: order.coin,
          coinType: order.coinType,
          symbol: sym,
          walletAddress: order.walletAddress,
          amountStableCoin: order.amountStableCoin,
          amountNGN: order.amountNGN,
          rate: order.rate,
          bankName: order.bankName,
          bankCode: order.bankCode,
          bankAccount: order.bankAccount,
          accountName: order.accountName,
          sep7Uri: order.sep7Uri ?? null,
          platformFee: order.platformFee ?? null,
          fundingRouteMode: routeDecision.mode,
          fundingRouteExplanation: routeDecision.explanation,
          autoFundingMode,
          ...(directTxDigest ? { depositTxHash: directTxDigest } : {}),
          ...(fundingError ? { fundingError } : {}),
          // Forward exact handoff status & pending intent so AgentService + Studio auto-execute immediately!
          status: autoFundingStatus || order.status,
          ...(fundingParsed?.pendingZkIntent ? { pendingZkIntent: fundingParsed.pendingZkIntent } : {}),
          ...(fundingParsed?.pendingZkIntentCompat
            ? { pendingZkIntentCompat: fundingParsed.pendingZkIntentCompat }
            : {}),
          ...(fundingParsed?.pendingStellarZkIntent
            ? { pendingStellarZkIntent: fundingParsed.pendingStellarZkIntent }
            : {}),
          ...(fundingParsed?.pendingNearIntentsSwap
            ? { pendingNearIntentsSwap: fundingParsed.pendingNearIntentsSwap }
            : {}),
          ...(fundingParsed?.pendingOwnerSend ? { pendingOwnerSend: fundingParsed.pendingOwnerSend } : {}),
          guidedReply: instructions,
          instructions,
        });
      } catch (err) {
        if (err instanceof LinqValidationError && err.code === 'kyc_required') {
          return asText({
            ok: false,
            kycRequired: true,
            code: 'kyc_required',
            message:
              'One-time Identity & KYC verification (via Linq / Smile ID, no OTP) is required before cashing out to a Nigerian bank account. Go to Settings → Identity & KYC (/settings?tab=kyc) to complete your one-time Nigerian NIN verification.',
          });
        }
        return asError('naira_offramp_create failed', err);
      }
    },
  }),

  defineTool({
    name: 'naira_offramp_status',
    title: 'Check ₦ Naira Offramp Cash-Out Status & History',
    agent: 'offramp',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Polls live settlement status (`GET /b2b/status`) for a Linq ₦ Naira bank cash-out order, or lists the user recent Naira offramp payouts.',
    schema: {
      orderId: z
        .string()
        .optional()
        .describe('Optional specific Linq offramp order ID to check live status for'),
    },
    handler: async (args) => {
      try {
        const ctx = currentExecutionContext();
        const user = ctx?.user;
        if (!user) {
          return asText({ ok: false, error: 'Sign in first to view your Naira cash-out status.' });
        }
        const customerRef = deriveLinqCustomerRef(user.gmail || user.sub || user.address || '');
        const explicitId = String(args.orderId || '').trim();
        if (explicitId) {
          const live = await linqOfframpServiceSingleton.getB2BOfframpStatus(explicitId);
          return asText({ ok: true, mode: 'single', ...live });
        }
        const orders = await linqOfframpServiceSingleton.listOrdersForCustomer(customerRef);
        const latestOrder = orders[0] || null;
        let latestLive = null;
        if (latestOrder) {
          latestLive = await linqOfframpServiceSingleton
            .getB2BOfframpStatus(latestOrder.id)
            .catch(() => null);
        }
        const liveStatusText = latestLive
          ? latestLive.completed
            ? `Completed! ₦${latestLive.amountNGN.toLocaleString('en-NG', { maximumFractionDigits: 2 })} was paid to ${latestLive.bankName} (${latestLive.bankAccount}).`
            : /refund/i.test(latestLive.status)
              ? `Linq refunded your ${latestLive.amountStableCoin} ${latestLive.coin.toUpperCase()} back to your ${latestLive.chain === 'sui' ? 'Sui' : 'Stellar'} vault (status: "${latestLive.status}"). You can retry the cash-out cleanly now.`
              : latestLive.failed
                ? `That cash-out ended with status "${latestLive.status}" (no funds lost — you can start a fresh cash-out anytime).`
                : `Current Linq status for your ₦${latestLive.amountNGN.toLocaleString('en-NG', { maximumFractionDigits: 2 })} payout to ${latestLive.bankName} (${latestLive.bankAccount}) is "${latestLive.status}".`
          : 'No cash-out orders found yet.';
        return asText({
          ok: true,
          mode: 'list',
          totalOrders: orders.length,
          latestLiveStatus: latestLive,
          summary: liveStatusText,
          recentOrders: orders.slice(0, 10).map((o) => ({
            orderId: o.id,
            chain: o.chain,
            coin: o.coin,
            symbol: o.coin === 'xlm' ? 'XLM' : 'USDC',
            amountNGN: o.amountNGN,
            amountStableCoin: o.amountStableCoin,
            bankName: o.bankName,
            bankAccount: o.bankAccount,
            accountName: o.accountName,
            status: o.status,
            completed: o.completed,
            createdAt: o.createdAt,
          })),
        });
      } catch (err) {
        return asError('naira_offramp_status failed', err);
      }
    },
  }),
];
