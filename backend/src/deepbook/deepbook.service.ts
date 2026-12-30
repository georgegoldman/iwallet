import { Transaction } from '@mysten/sui/transactions';
import {
  DeepBookClient,
  type DeepBookCompatibleClient,
  OrderType,
  SelfMatchingOptions,
  testnetCoins,
  testnetPackageIds,
  testnetPools,
} from '@mysten/deepbook-v3';
import {
  gasStationAddress,
  gasStationClient,
  sponsorAndSignTransaction,
} from '../gas-station/gas-station.service.js';
import { currentUser } from '../auth/user-context.js';
import { getProtocolObjectId, recordVaultTransaction, saveProtocolObjectId } from '../db.js';
import {
  IWALLET_PACKAGE_ID,
  appendReturnCoinToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  isIWalletV4PackageConfigured,
  prepareZkIntentForAction,
  resolveIWalletAgent,
  tryAppendVaultGasReimbursementToTx,
  tryProveIntentViaLocalMachineSigner,
  withVaultMutationLock,
} from '../iwallet_zk.js';
import type { ClientProofSubmission } from '../zk/zk-executor.js';
import {
  appendSuiPlatformFeeSplit,
  estimateAssetNotionalUsdSync,
  isUsdStableAssetSymbol,
  resolveAssetNotionalUsd,
} from '../fees/platform-fee.js';
import { SUI_EXPLORER_BASE_URL } from '../utils/constants.js';

export const DEEPBOOK_TESTNET_PACKAGE_ID = testnetPackageIds.DEEPBOOK_PACKAGE_ID;

export interface DeepBookCoinMeta {
  symbol: string;
  address: string;
  type: string;
  scalar: number;
  decimals: number;
}

export interface DeepBookPoolMeta {
  poolKey: string;
  address: string;
  baseCoin: string;
  quoteCoin: string;
}

export const DEEPBOOK_TESTNET_COINS: Record<string, DeepBookCoinMeta> = Object.fromEntries(
  Object.entries(testnetCoins).map(([symbol, coin]) => [
    symbol,
    {
      symbol,
      address: coin.address,
      type: coin.type,
      scalar: coin.scalar,
      decimals: Math.round(Math.log10(coin.scalar)),
    },
  ])
);

export const DEEPBOOK_TESTNET_POOLS: Record<string, DeepBookPoolMeta> = Object.fromEntries(
  Object.entries(testnetPools).map(([poolKey, pool]) => [
    poolKey,
    {
      poolKey,
      address: pool.address,
      baseCoin: pool.baseCoin,
      quoteCoin: pool.quoteCoin,
    },
  ])
);

export type DeepBookSwapDirection = 'BASE_TO_QUOTE' | 'QUOTE_TO_BASE';
export type DeepBookExecutionStrategy = 'DIRECT_SWAP' | 'BALANCE_MANAGER_MARKET';

export interface DeepBookNormalizedCoin {
  coinKey: string;
  originalInput: string;
  aliasedFromUSDC: boolean;
  aliasedFromUSDT: boolean;
  aliasedFromBTC: boolean;
}

export interface DeepBookSwapRoute {
  poolKey: string;
  pool: DeepBookPoolMeta;
  direction: DeepBookSwapDirection;
  isBid: boolean;
  fromCoin: string;
  toCoin: string;
  baseCoin: string;
  quoteCoin: string;
  fromMeta: DeepBookCoinMeta;
  toMeta: DeepBookCoinMeta;
  baseMeta: DeepBookCoinMeta;
  quoteMeta: DeepBookCoinMeta;
  aliasNotes: string[];
  usedUsdcAliasOnInput: boolean;
}

export interface DeepBookQuoteResult {
  poolKey: string;
  poolAddress: string;
  direction: DeepBookSwapDirection;
  fromAsset: string;
  toAsset: string;
  baseCoin: string;
  quoteCoin: string;
  inputAmount: number;
  estimatedOutput: number;
  minOutput: number;
  slippageBps: number;
  effectivePrice: number;
  midPrice: number;
  whitelisted: boolean;
  deepRequired: number;
  takerFeeRate: number;
  makerFeeRate: number;
  tickSize: number;
  lotSize: number;
  minSize: number;
  executionMode: DeepBookExecutionStrategy;
  feeAsset: string;
  notes: string[];
}

function getBalanceManagerDbKey(identityId: string): string {
  return `deepbook_bm:${identityId.trim().toLowerCase()}`;
}

export function createDeepBookClient(
  balanceManagers?: Record<string, { address: string; tradeCap?: string }>
): DeepBookClient {
  return new DeepBookClient({
    client: gasStationClient as unknown as DeepBookCompatibleClient,
    network: 'testnet',
    address: gasStationAddress,
    ...(balanceManagers ? { balanceManagers } : {}),
  });
}

function stripLeadingZerosType(typeStr: string): string {
  const clean = typeStr.trim();
  const parts = clean.split('::');
  if (parts.length !== 3) return clean.toLowerCase();
  const hex = parts[0].toLowerCase().replace(/^0x0*/, '');
  return `0x${hex || '0'}::${parts[1].toLowerCase()}::${parts[2].toLowerCase()}`;
}

export function normalizeDeepBookCoinSymbol(input: string): DeepBookNormalizedCoin {
  const originalInput = String(input || '').trim();
  if (!originalInput) {
    throw new Error('Asset symbol is required for DeepBook operation.');
  }

  if (originalInput.includes('::')) {
    const target = stripLeadingZerosType(originalInput);
    for (const [key, coin] of Object.entries(DEEPBOOK_TESTNET_COINS)) {
      if (stripLeadingZerosType(coin.type) === target) {
        return {
          coinKey: key,
          originalInput,
          aliasedFromUSDC: false,
          aliasedFromUSDT: false,
          aliasedFromBTC: false,
        };
      }
    }
    const suffix = originalInput.split('::').pop() || originalInput;
    return normalizeDeepBookCoinSymbol(suffix);
  }

  const upper = originalInput.replace(/^\$/, '').toUpperCase();
  if (upper === 'USDC' || upper === 'USDC.E') {
    return {
      coinKey: 'DBUSDC',
      originalInput,
      aliasedFromUSDC: true,
      aliasedFromUSDT: false,
      aliasedFromBTC: false,
    };
  }
  if (upper === 'USDT') {
    return {
      coinKey: 'DBUSDT',
      originalInput,
      aliasedFromUSDC: false,
      aliasedFromUSDT: true,
      aliasedFromBTC: false,
    };
  }
  if (upper === 'BTC' || upper === 'WBTC' || upper === 'XBTC') {
    return {
      coinKey: 'DBTC',
      originalInput,
      aliasedFromUSDC: false,
      aliasedFromUSDT: false,
      aliasedFromBTC: true,
    };
  }

  if (!DEEPBOOK_TESTNET_COINS[upper]) {
    const supported = Object.keys(DEEPBOOK_TESTNET_COINS).join(', ');
    throw new Error(
      `Unsupported DeepBook Testnet asset "${originalInput}". Supported DeepBook Testnet assets: ${supported} (aliases: USDC->DBUSDC, USDT->DBUSDT, BTC->DBTC).`
    );
  }

  return {
    coinKey: upper,
    originalInput,
    aliasedFromUSDC: false,
    aliasedFromUSDT: false,
    aliasedFromBTC: false,
  };
}

export function resolveDeepBookPoolKey(params: {
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
}): DeepBookPoolMeta {
  if (params.poolKey) {
    const raw = params.poolKey.trim().toUpperCase().replace(/[\s/-]+/g, '_');
    if (DEEPBOOK_TESTNET_POOLS[raw]) {
      return DEEPBOOK_TESTNET_POOLS[raw];
    }
    const parts = raw.split('_').filter(Boolean);
    if (parts.length === 2) {
      const base = normalizeDeepBookCoinSymbol(parts[0]).coinKey;
      const quote = normalizeDeepBookCoinSymbol(parts[1]).coinKey;
      const normalizedKey = `${base}_${quote}`;
      if (DEEPBOOK_TESTNET_POOLS[normalizedKey]) {
        return DEEPBOOK_TESTNET_POOLS[normalizedKey];
      }
      const reverseKey = `${quote}_${base}`;
      if (DEEPBOOK_TESTNET_POOLS[reverseKey]) {
        return DEEPBOOK_TESTNET_POOLS[reverseKey];
      }
    }
  }

  if (params.baseAsset && params.quoteAsset) {
    const base = normalizeDeepBookCoinSymbol(params.baseAsset).coinKey;
    const quote = normalizeDeepBookCoinSymbol(params.quoteAsset).coinKey;
    const direct = DEEPBOOK_TESTNET_POOLS[`${base}_${quote}`];
    if (direct) return direct;
    const reverse = DEEPBOOK_TESTNET_POOLS[`${quote}_${base}`];
    if (reverse) return reverse;
  }

  const availablePools = Object.keys(DEEPBOOK_TESTNET_POOLS).join(', ');
  throw new Error(
    `No matching DeepBook Testnet pool found (${params.poolKey || `${params.baseAsset || ''}/${params.quoteAsset || ''}`}). Available Testnet pools: ${availablePools}.`
  );
}

export function resolveDeepBookSwapRoute(params: {
  fromAsset: string;
  toAsset: string;
  poolKey?: string;
}): DeepBookSwapRoute {
  const fromNorm = normalizeDeepBookCoinSymbol(params.fromAsset);
  const toNorm = normalizeDeepBookCoinSymbol(params.toAsset);
  if (fromNorm.coinKey === toNorm.coinKey) {
    throw new Error(`Cannot swap ${fromNorm.coinKey} to itself on DeepBook.`);
  }

  let matchedPool: DeepBookPoolMeta | undefined;
  if (params.poolKey) {
    const candidate = resolveDeepBookPoolKey({ poolKey: params.poolKey });
    const matchesAssets =
      (candidate.baseCoin === fromNorm.coinKey && candidate.quoteCoin === toNorm.coinKey) ||
      (candidate.quoteCoin === fromNorm.coinKey && candidate.baseCoin === toNorm.coinKey);
    if (!matchesAssets) {
      throw new Error(
        `Pool ${candidate.poolKey} (${candidate.baseCoin}/${candidate.quoteCoin}) does not match swap pair ${fromNorm.coinKey} -> ${toNorm.coinKey}.`
      );
    }
    matchedPool = candidate;
  } else {
    matchedPool = Object.values(DEEPBOOK_TESTNET_POOLS).find(
      (p) =>
        (p.baseCoin === fromNorm.coinKey && p.quoteCoin === toNorm.coinKey) ||
        (p.quoteCoin === fromNorm.coinKey && p.baseCoin === toNorm.coinKey)
    );
  }

  if (!matchedPool) {
    const available = Object.keys(DEEPBOOK_TESTNET_POOLS).join(', ');
    throw new Error(
      `No direct DeepBook Testnet pool exists for ${fromNorm.coinKey} -> ${toNorm.coinKey}. Supported Testnet pools: ${available}.`
    );
  }

  const direction: DeepBookSwapDirection =
    matchedPool.baseCoin === fromNorm.coinKey ? 'BASE_TO_QUOTE' : 'QUOTE_TO_BASE';

  const aliasNotes: string[] = [];
  if (fromNorm.aliasedFromUSDC || toNorm.aliasedFromUSDC) {
    aliasNotes.push(
      'Mapped Testnet USDC to DeepBook Testnet DBUSDC (0xf715...::DBUSDC::DBUSDC).'
    );
  }
  if (fromNorm.aliasedFromUSDT || toNorm.aliasedFromUSDT) {
    aliasNotes.push(
      'Mapped Testnet USDT to DeepBook Testnet DBUSDT (0xf715...::DBUSDT::DBUSDT).'
    );
  }
  if (fromNorm.aliasedFromBTC || toNorm.aliasedFromBTC) {
    aliasNotes.push('Mapped BTC/WBTC to DeepBook Testnet DBTC (0x6502...::dbtc::DBTC).');
  }

  return {
    poolKey: matchedPool.poolKey,
    pool: matchedPool,
    direction,
    isBid: direction === 'QUOTE_TO_BASE',
    fromCoin: fromNorm.coinKey,
    toCoin: toNorm.coinKey,
    baseCoin: matchedPool.baseCoin,
    quoteCoin: matchedPool.quoteCoin,
    fromMeta: DEEPBOOK_TESTNET_COINS[fromNorm.coinKey],
    toMeta: DEEPBOOK_TESTNET_COINS[toNorm.coinKey],
    baseMeta: DEEPBOOK_TESTNET_COINS[matchedPool.baseCoin],
    quoteMeta: DEEPBOOK_TESTNET_COINS[matchedPool.quoteCoin],
    aliasNotes,
    usedUsdcAliasOnInput: fromNorm.aliasedFromUSDC,
  };
}

export function chooseSwapExecutionStrategy(params: {
  whitelisted: boolean;
  deepRequired: number;
  hasDeepFeeCoin?: boolean;
  payWithDeep?: boolean;
}): DeepBookExecutionStrategy {
  if (params.whitelisted || params.deepRequired <= 0) {
    return 'DIRECT_SWAP';
  }
  if (params.payWithDeep === true && params.hasDeepFeeCoin) {
    return 'DIRECT_SWAP';
  }
  return 'BALANCE_MANAGER_MARKET';
}

export function floorToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(step) || step <= 0) return value;
  const units = Math.floor((value + 1e-12) / step);
  return Number((units * step).toFixed(9));
}

export function roundToTick(value: number, tickSize: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(tickSize) || tickSize <= 0) return value;
  const ticks = Math.round(value / tickSize);
  return Number((ticks * tickSize).toFixed(9));
}

export function computeSafeBaseOrderQtyForSell(params: {
  inputBaseAmount: number;
  takerFeeRate: number;
  lotSize: number;
  minSize: number;
}): number {
  const safeFactor = 1 + Math.max(0, params.takerFeeRate) * 1.1;
  const rawMaxBase = params.inputBaseAmount / safeFactor;
  const aligned = floorToStep(rawMaxBase, params.lotSize);
  if (aligned < params.minSize) {
    return 0;
  }
  return aligned;
}

export function toBaseUnitsBigInt(humanAmount: number, decimals: number): bigint {
  if (!Number.isFinite(humanAmount) || humanAmount <= 0) {
    throw new Error(`Amount must be positive (got ${humanAmount}).`);
  }
  const fixed = humanAmount.toFixed(decimals);
  const [whole, frac = ''] = fixed.split('.');
  const padded = `${whole}${frac.padEnd(decimals, '0').slice(0, decimals)}`;
  return BigInt(padded);
}

export async function listDeepBookPools() {
  const db = createDeepBookClient();
  const poolEntries = Object.values(DEEPBOOK_TESTNET_POOLS);
  const enriched = await Promise.all(
    poolEntries.map(async (pool) => {
      const [midRes, wlRes, bookRes, tradeRes] = await Promise.allSettled([
        db.midPrice(pool.poolKey),
        db.whitelisted(pool.poolKey),
        db.poolBookParams(pool.poolKey),
        db.poolTradeParams(pool.poolKey),
      ]);
      return {
        poolKey: pool.poolKey,
        poolAddress: pool.address,
        baseCoin: pool.baseCoin,
        quoteCoin: pool.quoteCoin,
        baseCoinType: DEEPBOOK_TESTNET_COINS[pool.baseCoin]?.type,
        quoteCoinType: DEEPBOOK_TESTNET_COINS[pool.quoteCoin]?.type,
        midPrice: midRes.status === 'fulfilled' ? midRes.value : null,
        whitelisted: wlRes.status === 'fulfilled' ? wlRes.value : null,
        bookParams: bookRes.status === 'fulfilled' ? bookRes.value : null,
        tradeParams: tradeRes.status === 'fulfilled' ? tradeRes.value : null,
      };
    })
  );

  return {
    network: 'testnet',
    deepbookPackageId: DEEPBOOK_TESTNET_PACKAGE_ID,
    supportedAssets: Object.values(DEEPBOOK_TESTNET_COINS),
    pools: enriched,
  };
}

export async function getDeepBookQuote(params: {
  fromAsset: string;
  toAsset: string;
  amount: number | string;
  poolKey?: string;
  slippageBps?: number;
  payWithDeep?: boolean;
}): Promise<DeepBookQuoteResult> {
  const inputAmount = Number(params.amount);
  if (!Number.isFinite(inputAmount) || inputAmount <= 0) {
    throw new Error(`Invalid swap amount "${params.amount}". Provide a positive number.`);
  }

  const slippageBps = Math.max(10, Math.min(5000, Number(params.slippageBps ?? 100)));
  const route = resolveDeepBookSwapRoute({
    fromAsset: params.fromAsset,
    toAsset: params.toAsset,
    poolKey: params.poolKey,
  });

  const db = createDeepBookClient();
  const [midRes, wlRes, bookRes, tradeRes, deepQuoteRes, inputFeeQuoteRes] =
    await Promise.allSettled([
      db.midPrice(route.poolKey),
      db.whitelisted(route.poolKey),
      db.poolBookParams(route.poolKey),
      db.poolTradeParams(route.poolKey),
      route.direction === 'BASE_TO_QUOTE'
        ? db.getQuoteQuantityOut(route.poolKey, inputAmount)
        : db.getBaseQuantityOut(route.poolKey, inputAmount),
      route.direction === 'BASE_TO_QUOTE'
        ? db.getQuoteQuantityOutInputFee(route.poolKey, inputAmount)
        : db.getBaseQuantityOutInputFee(route.poolKey, inputAmount),
    ]);

  const midPrice = midRes.status === 'fulfilled' ? Number(midRes.value) : 0;
  const whitelisted = wlRes.status === 'fulfilled' ? Boolean(wlRes.value) : false;
  const bookParams =
    bookRes.status === 'fulfilled'
      ? bookRes.value
      : { tickSize: 0.0001, lotSize: 0.1, minSize: 0.1 };
  const tradeParams =
    tradeRes.status === 'fulfilled'
      ? tradeRes.value
      : { takerFee: 0.001, makerFee: 0.0005, stakeRequired: 100 };

  const deepOutObj = deepQuoteRes.status === 'fulfilled' ? deepQuoteRes.value : null;
  const inputOutObj = inputFeeQuoteRes.status === 'fulfilled' ? inputFeeQuoteRes.value : null;

  const deepRequired = Number(deepOutObj?.deepRequired ?? 0);
  const strategy = chooseSwapExecutionStrategy({
    whitelisted,
    deepRequired,
    payWithDeep: params.payWithDeep,
  });

  const rawEstimatedOut =
    strategy === 'DIRECT_SWAP'
      ? Number(
          route.direction === 'BASE_TO_QUOTE'
            ? deepOutObj?.quoteOut ?? inputOutObj?.quoteOut ?? 0
            : deepOutObj?.baseOut ?? inputOutObj?.baseOut ?? 0
        )
      : Number(
          route.direction === 'BASE_TO_QUOTE'
            ? inputOutObj?.quoteOut ?? deepOutObj?.quoteOut ?? 0
            : inputOutObj?.baseOut ?? deepOutObj?.baseOut ?? 0
        );

  const estimatedOutput = Number(rawEstimatedOut.toFixed(9));
  const minOutput = Number((estimatedOutput * (1 - slippageBps / 10_000)).toFixed(9));
  const effectivePrice =
    estimatedOutput > 0 ? Number((estimatedOutput / inputAmount).toFixed(9)) : 0;

  const notes = [...route.aliasNotes];
  if (strategy === 'BALANCE_MANAGER_MARKET' && !whitelisted) {
    notes.push(
      `Non-whitelisted pool ${route.poolKey}: routes automatically via your iWallet BalanceManager with payWithDeep=false (fee paid in ${route.fromCoin}, 0 DEEP required).`
    );
  }
  if (estimatedOutput <= 0) {
    notes.push(
      `Warning: DeepBook Testnet ${route.poolKey} orderbook currently has insufficient liquidity for ${inputAmount} ${route.fromCoin}.`
    );
  }

  return {
    poolKey: route.poolKey,
    poolAddress: route.pool.address,
    direction: route.direction,
    fromAsset: route.fromCoin,
    toAsset: route.toCoin,
    baseCoin: route.baseCoin,
    quoteCoin: route.quoteCoin,
    inputAmount,
    estimatedOutput,
    minOutput,
    slippageBps,
    effectivePrice,
    midPrice,
    whitelisted,
    deepRequired,
    takerFeeRate: tradeParams.takerFee,
    makerFeeRate: tradeParams.makerFee,
    tickSize: bookParams.tickSize,
    lotSize: bookParams.lotSize,
    minSize: bookParams.minSize,
    executionMode: strategy,
    feeAsset: whitelisted ? 'FREE' : strategy === 'DIRECT_SWAP' ? 'DEEP' : route.fromCoin,
    notes,
  };
}

export async function getDeepBookOrderBook(params: {
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
  ticks?: number;
}) {
  const pool = resolveDeepBookPoolKey({
    poolKey: params.poolKey,
    baseAsset: params.baseAsset,
    quoteAsset: params.quoteAsset,
  });
  const ticks = Math.max(1, Math.min(50, Math.round(Number(params.ticks ?? 10))));
  const db = createDeepBookClient();

  const [midRes, wlRes, bookRes, tradeRes, l2Res] = await Promise.allSettled([
    db.midPrice(pool.poolKey),
    db.whitelisted(pool.poolKey),
    db.poolBookParams(pool.poolKey),
    db.poolTradeParams(pool.poolKey),
    db.getLevel2TicksFromMid(pool.poolKey, ticks),
  ]);

  const l2 =
    l2Res.status === 'fulfilled'
      ? l2Res.value
      : { bid_prices: [], bid_quantities: [], ask_prices: [], ask_quantities: [] };

  const bids = l2.bid_prices.map((price, idx) => ({
    price,
    quantity: l2.bid_quantities[idx] ?? 0,
  }));
  const asks = l2.ask_prices.map((price, idx) => ({
    price,
    quantity: l2.ask_quantities[idx] ?? 0,
  }));

  const bestBid = bids.length > 0 ? Math.max(...bids.map((b) => b.price)) : null;
  const bestAsk = asks.length > 0 ? Math.min(...asks.map((a) => a.price)) : null;
  const spread =
    bestBid !== null && bestAsk !== null ? Number((bestAsk - bestBid).toFixed(9)) : null;
  const midPrice = midRes.status === 'fulfilled' ? midRes.value : null;
  const spreadBps =
    spread !== null && midPrice && midPrice > 0
      ? Number(((spread / midPrice) * 10_000).toFixed(2))
      : null;

  return {
    poolKey: pool.poolKey,
    poolAddress: pool.address,
    baseCoin: pool.baseCoin,
    quoteCoin: pool.quoteCoin,
    midPrice,
    bestBid,
    bestAsk,
    spread,
    spreadBps,
    whitelisted: wlRes.status === 'fulfilled' ? wlRes.value : null,
    bookParams: bookRes.status === 'fulfilled' ? bookRes.value : null,
    tradeParams: tradeRes.status === 'fulfilled' ? tradeRes.value : null,
    bids,
    asks,
  };
}

async function isValidOwnedBalanceManagerOnChain(objectId: string): Promise<boolean> {
  if (!objectId || !objectId.startsWith('0x')) return false;
  try {
    const obj = await gasStationClient.getObject({
      objectId,
      include: { json: true },
    });
    const json = (obj.object?.json as Record<string, any>) || null;
    if (!json) return false;
    const owner = String(json.owner || '').toLowerCase();
    return !owner || owner === gasStationAddress.toLowerCase();
  } catch {
    return false;
  }
}

export async function ensureVaultBalanceManager(identityId: string): Promise<{
  balanceManagerId: string;
  createdDigest?: string;
}> {
  const cleanId = identityId.trim();
  const dbKey = getBalanceManagerDbKey(cleanId);
  const existingId = await getProtocolObjectId(dbKey, '');
  if (existingId && (await isValidOwnedBalanceManagerOnChain(existingId))) {
    return { balanceManagerId: existingId };
  }

  return withVaultMutationLock(`bm_init:${cleanId.toLowerCase()}`, async () => {
    const recheckId = await getProtocolObjectId(dbKey, '');
    if (recheckId && (await isValidOwnedBalanceManagerOnChain(recheckId))) {
      return { balanceManagerId: recheckId };
    }

    const tx = new Transaction();
    const [manager] = tx.moveCall({
      target: `${DEEPBOOK_TESTNET_PACKAGE_ID}::balance_manager::new_with_custom_owner`,
      arguments: [tx.pure.address(gasStationAddress)],
    });
    tx.moveCall({
      target: '0x2::transfer::public_share_object',
      typeArguments: [`${DEEPBOOK_TESTNET_PACKAGE_ID}::balance_manager::BalanceManager`],
      arguments: [manager],
    });

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
    });
    if (result.$kind === 'FailedTransaction') {
      throw new Error(
        `Failed to create DeepBook BalanceManager: ${result.FailedTransaction.status.error?.message || 'Unknown error'}`
      );
    }
    await gasStationClient.waitForTransaction({ result });

    let createdManagerId = '';
    for (const change of result.Transaction.effects.changedObjects) {
      const objectType = result.Transaction.objectTypes[change.objectId] || '';
      if (
        change.idOperation === 'Created' &&
        objectType.includes('::balance_manager::BalanceManager')
      ) {
        createdManagerId = change.objectId;
        break;
      }
    }

    if (!createdManagerId) {
      throw new Error('BalanceManager creation succeeded on-chain but object ID was not found.');
    }

    await saveProtocolObjectId(
      dbKey,
      createdManagerId,
      `DeepBook V3 BalanceManager for iWallet ${cleanId}`
    );

    const caller = currentUser();
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId: cleanId,
      userAddress: caller?.address || null,
      userGmail: caller?.gmail || null,
      protocol: 'deepbook',
      action: 'create_manager',
      category: 'trade',
      direction: 'SELF',
      summary: `Created DeepBook V3 BalanceManager ${createdManagerId.slice(0, 10)}...`,
      metadata: { balanceManagerId: createdManagerId },
    });

    return {
      balanceManagerId: createdManagerId,
      createdDigest: result.Transaction.digest,
    };
  });
}

export async function getDeepBookOrdersAndBalances(params?: {
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
}) {
  const agent = await resolveIWalletAgent();
  const identityId = String(agent.identity_id || '');
  const balanceManagerId = identityId
    ? await getProtocolObjectId(getBalanceManagerDbKey(identityId), '')
    : '';

  if (!balanceManagerId || !(await isValidOwnedBalanceManagerOnChain(balanceManagerId))) {
    return {
      identityId,
      agentName: agent.name,
      hasBalanceManager: false,
      balanceManagerId: null,
      managerBalances: {} as Record<string, number>,
      openOrders: [] as Array<Record<string, any>>,
    };
  }

  const db = createDeepBookClient({
    VAULT: { address: balanceManagerId },
  });

  const targetPools =
    params?.poolKey || (params?.baseAsset && params?.quoteAsset)
      ? [
          resolveDeepBookPoolKey({
            poolKey: params.poolKey,
            baseAsset: params.baseAsset,
            quoteAsset: params.quoteAsset,
          }),
        ]
      : Object.values(DEEPBOOK_TESTNET_POOLS);

  const coinKeys = Object.keys(DEEPBOOK_TESTNET_COINS);
  const [balancesRes, ...orderResults] = await Promise.allSettled([
    db.checkManagerBalancesWithAddress([balanceManagerId], coinKeys),
    ...targetPools.map(async (pool) => {
      const orderIds = await db.accountOpenOrders(pool.poolKey, 'VAULT');
      if (!orderIds || orderIds.length === 0) return [];
      const details = await Promise.all(
        orderIds.map(async (orderId) => {
          const normalized = await db.getOrderNormalized(pool.poolKey, orderId).catch(() => null);
          return {
            poolKey: pool.poolKey,
            baseCoin: pool.baseCoin,
            quoteCoin: pool.quoteCoin,
            orderId,
            ...(normalized || {}),
          };
        })
      );
      return details;
    }),
  ]);

  const rawBalancesByType =
    balancesRes.status === 'fulfilled' ? balancesRes.value[balanceManagerId] || {} : {};
  const managerBalances: Record<string, number> = {};
  for (const key of coinKeys) {
    const coinType = DEEPBOOK_TESTNET_COINS[key].type;
    managerBalances[key] = Number(rawBalancesByType[coinType] ?? 0);
  }

  const openOrders = orderResults.flatMap((res) =>
    res.status === 'fulfilled' ? res.value : []
  );

  return {
    identityId,
    agentName: agent.name,
    hasBalanceManager: true,
    balanceManagerId,
    managerBalances,
    openOrders,
  };
}

async function assertInputAssetAvailableIfUsdcAliased(params: {
  agent: Awaited<ReturnType<typeof resolveIWalletAgent>>;
  route: DeepBookSwapRoute;
  requiredAmount: number;
}): Promise<void> {
  if (!params.route.usedUsdcAliasOnInput || params.route.fromCoin !== 'DBUSDC') {
    return;
  }
  const portfolio = await getIWalletVaultPortfolio(params.agent.name);
  const dbUsdcToken = portfolio.tokens.find(
    (t) =>
      stripLeadingZerosType(t.coinType) ===
      stripLeadingZerosType(DEEPBOOK_TESTNET_COINS.DBUSDC.type)
  );
  const dbUsdcHuman = Number(dbUsdcToken?.balanceRaw || '0') / 1e6;
  const circleUsdcHuman = Number(portfolio.usdc.balanceRaw || '0') / 1e6;
  if (dbUsdcHuman < params.requiredAmount && circleUsdcHuman >= params.requiredAmount) {
    throw new Error(
      `DeepBook Testnet swaps DBUSDC (${DEEPBOOK_TESTNET_COINS.DBUSDC.type}), whereas your iWallet holds ${circleUsdcHuman} Testnet Circle USDC and ${dbUsdcHuman} DBUSDC. Swap SUI/DEEP/WAL/DBTC or deposit DBUSDC into your iWallet.`
    );
  }
}

function appendDepositBackToVault(
  tx: Transaction,
  identityId: string,
  coinMeta: DeepBookCoinMeta,
  coinArg: ReturnType<Transaction['moveCall']>[number]
) {
  // Settle returned swap / BalanceManager proceeds directly onto the IIdentityV2 vault address
  // (`AddressOwner(identityId)`) instead of burying them in `staged_balances`, so every coin
  // and transaction Balance Change is natively traceable on Suiscan while staying 100% non-custodial.
  appendReturnCoinToVaultAddress(tx, identityId, coinMeta.type, coinArg, IWALLET_PACKAGE_ID);
}

function appendBalanceManagerWithdrawAndDepositToVault(
  tx: Transaction,
  identityId: string,
  balanceManagerId: string,
  coinMeta: DeepBookCoinMeta
) {
  const [withdrawnCoin] = tx.moveCall({
    target: `${DEEPBOOK_TESTNET_PACKAGE_ID}::balance_manager::withdraw_all`,
    typeArguments: [coinMeta.type],
    arguments: [tx.object(balanceManagerId)],
  });
  appendDepositBackToVault(tx, identityId, coinMeta, withdrawnCoin);
}

export interface DeepBookSwapFragmentParams {
  identityId: string;
  route: DeepBookSwapRoute;
  quote: DeepBookQuoteResult;
  withdrawnCoin: ReturnType<Transaction['moveCall']>[number];
  balanceManagerId?: string;
  safeBidBaseQty?: number;
  notionalUsd?: number | null;
  /**
   * When true (default), all swap output and remainder coins are returned directly to `identityId`.
   * When false (e.g. an atomic PTB feeding a downstream in-tx DeepBook limit order), the swap output
   * coin is returned to the caller while the unused side + DEEP dust are safely settled/destroyed.
   */
  returnProceedsToVault?: boolean;
}

export interface DeepBookSwapFragmentResult {
  outputCoin?: ReturnType<Transaction['moveCall']>[number];
  outputMeta?: DeepBookCoinMeta;
  executionMode: DeepBookQuoteResult['executionMode'];
  clientOrderId?: string;
}

/**
 * Composable PTB fragment for DeepBook V3 swaps (`DIRECT_SWAP` or `BALANCE_MANAGER_MARKET`).
 * Shared by `prepareOrExecuteDeepBookSwap` and the Phase 3 Atomic Cross-Agent PTB Assembler.
 */
export function appendDeepBookSwapFragment(
  tx: Transaction,
  params: DeepBookSwapFragmentParams
): DeepBookSwapFragmentResult {
  const { identityId, route, quote, withdrawnCoin } = params;
  const returnToVault = params.returnProceedsToVault !== false;

  if (quote.executionMode === 'DIRECT_SWAP') {
    const dbExec = createDeepBookClient();
    const inputMeta = route.direction === 'BASE_TO_QUOTE' ? route.baseMeta : route.quoteMeta;
    const outputMeta = route.direction === 'BASE_TO_QUOTE' ? route.quoteMeta : route.baseMeta;
    const grossRaw = BigInt(Math.max(0, Math.round(quote.inputAmount * inputMeta.scalar)));
    const resolvedNotionalUsd =
      params.notionalUsd ??
      (isUsdStableAssetSymbol(inputMeta.symbol)
        ? quote.inputAmount
        : isUsdStableAssetSymbol(outputMeta.symbol) && quote.estimatedOutput > 0
          ? quote.estimatedOutput
          : estimateAssetNotionalUsdSync(inputMeta.symbol, quote.inputAmount));
    const dbFeeSplit = appendSuiPlatformFeeSplit(tx, {
      coin: withdrawnCoin,
      grossRaw,
      notionalUsd: resolvedNotionalUsd,
      fallbackTreasuryAddress: gasStationAddress,
      assetSymbol: inputMeta.symbol,
      decimals: Math.round(Math.log10(inputMeta.scalar || 1e9)),
      service: 'spot_swap',
      reference: `deepbook:${route.poolKey}`,
    });
    const effectiveInputAmount =
      dbFeeSplit.collectedOnChain && grossRaw > 0n
        ? Number(dbFeeSplit.netRaw) / inputMeta.scalar
        : quote.inputAmount;
    const effectiveMinOut =
      dbFeeSplit.collectedOnChain
        ? Number((quote.minOutput * (1 - dbFeeSplit.receipt.ratePct / 100)).toFixed(9))
        : quote.minOutput;

    const [zeroDeep] = tx.moveCall({
      target: '0x2::coin::zero',
      typeArguments: [DEEPBOOK_TESTNET_COINS.DEEP.type],
    });

    const swapResult =
      route.direction === 'BASE_TO_QUOTE'
        ? dbExec.deepBook.swapExactBaseForQuote({
            poolKey: route.poolKey,
            amount: effectiveInputAmount,
            deepAmount: 0,
            minOut: effectiveMinOut,
            baseCoin: withdrawnCoin,
            deepCoin: zeroDeep,
          })(tx)
        : dbExec.deepBook.swapExactQuoteForBase({
            poolKey: route.poolKey,
            amount: effectiveInputAmount,
            deepAmount: 0,
            minOut: effectiveMinOut,
            quoteCoin: withdrawnCoin,
            deepCoin: zeroDeep,
          })(tx);

    const [baseOut, quoteOut, deepOut] = swapResult;
    if (isIWalletV4PackageConfigured()) {
      appendDepositBackToVault(tx, identityId, DEEPBOOK_TESTNET_COINS.DEEP, deepOut);
    } else {
      tx.moveCall({
        target: '0x2::coin::destroy_zero',
        typeArguments: [DEEPBOOK_TESTNET_COINS.DEEP.type],
        arguments: [deepOut],
      });
    }

    if (returnToVault) {
      appendDepositBackToVault(tx, identityId, route.baseMeta, baseOut);
      appendDepositBackToVault(tx, identityId, route.quoteMeta, quoteOut);
      return { executionMode: quote.executionMode };
    }

    // Hand the output side to the downstream in-tx consumer; return the unused input remainder to the vault.
    if (route.direction === 'BASE_TO_QUOTE') {
      appendDepositBackToVault(tx, identityId, route.baseMeta, baseOut);
      return {
        executionMode: quote.executionMode,
        outputCoin: quoteOut,
        outputMeta: route.quoteMeta,
      };
    }
    appendDepositBackToVault(tx, identityId, route.quoteMeta, quoteOut);
    return {
      executionMode: quote.executionMode,
      outputCoin: baseOut,
      outputMeta: route.baseMeta,
    };
  }

  const bmId = String(params.balanceManagerId || '').trim();
  if (!bmId) {
    throw new Error('balanceManagerId is required for BALANCE_MANAGER_MARKET swap fragment.');
  }
  const safeBidBaseQty = Number(params.safeBidBaseQty || 0);
  if (!Number.isFinite(safeBidBaseQty) || safeBidBaseQty <= 0) {
    throw new Error('safeBidBaseQty must be > 0 for BALANCE_MANAGER_MARKET swap fragment.');
  }

  const dbExec = createDeepBookClient({
    VAULT: { address: bmId },
  });

  tx.moveCall({
    target: `${DEEPBOOK_TESTNET_PACKAGE_ID}::balance_manager::deposit`,
    typeArguments: [route.fromMeta.type],
    arguments: [tx.object(bmId), withdrawnCoin],
  });

  const clientOrderId = String(Date.now());
  dbExec.deepBook.placeMarketOrder({
    poolKey: route.poolKey,
    balanceManagerKey: 'VAULT',
    clientOrderId,
    quantity: safeBidBaseQty,
    isBid: route.isBid,
    selfMatchingOption: SelfMatchingOptions.SELF_MATCHING_ALLOWED,
    payWithDeep: false,
  })(tx);

  dbExec.deepBook.withdrawSettledAmounts(route.poolKey, 'VAULT')(tx);

  if (returnToVault) {
    appendBalanceManagerWithdrawAndDepositToVault(tx, identityId, bmId, route.baseMeta);
    appendBalanceManagerWithdrawAndDepositToVault(tx, identityId, bmId, route.quoteMeta);
    return { executionMode: quote.executionMode, clientOrderId };
  }

  // Leave output collateral in the BalanceManager when feeding a downstream limit order,
  // returning only the input-side remainder back to the vault.
  if (route.direction === 'BASE_TO_QUOTE') {
    appendBalanceManagerWithdrawAndDepositToVault(tx, identityId, bmId, route.baseMeta);
  } else {
    appendBalanceManagerWithdrawAndDepositToVault(tx, identityId, bmId, route.quoteMeta);
  }
  return { executionMode: quote.executionMode, clientOrderId, outputMeta: route.toMeta };
}

/**
 * Resolves BalanceManager + safe base order quantity when a DeepBook swap uses `BALANCE_MANAGER_MARKET`.
 */
export async function resolveDeepBookSwapMarketParams(params: {
  identityId: string;
  route: DeepBookSwapRoute;
  quote: DeepBookQuoteResult;
}): Promise<{ balanceManagerId?: string; safeBidBaseQty: number }> {
  const { identityId, route, quote } = params;
  if (quote.executionMode !== 'BALANCE_MANAGER_MARKET') {
    return { balanceManagerId: undefined, safeBidBaseQty: 0 };
  }

  const dbRead = createDeepBookClient();
  const bm = await ensureVaultBalanceManager(identityId);
  let safeBidBaseQty = 0;

  if (route.direction === 'BASE_TO_QUOTE') {
    safeBidBaseQty = computeSafeBaseOrderQtyForSell({
      inputBaseAmount: quote.inputAmount,
      takerFeeRate: quote.takerFeeRate,
      lotSize: quote.lotSize,
      minSize: quote.minSize,
    });
  } else {
    let candidateBase = floorToStep(quote.estimatedOutput * 0.99, quote.lotSize);
    if (candidateBase < quote.minSize && quote.estimatedOutput >= quote.minSize) {
      candidateBase = floorToStep(quote.estimatedOutput, quote.lotSize);
    }
    for (let i = 0; i < 6 && candidateBase >= quote.minSize; i++) {
      const checkIn = await dbRead
        .getQuoteQuantityIn(route.poolKey, candidateBase, false)
        .catch(() => null);
      if (!checkIn || checkIn.quoteIn <= quote.inputAmount * 0.998) {
        break;
      }
      candidateBase = floorToStep(candidateBase - quote.lotSize, quote.lotSize);
    }
    safeBidBaseQty = candidateBase;
  }

  if (safeBidBaseQty < quote.minSize) {
    throw new Error(
      `Swap amount ${quote.inputAmount} ${route.fromCoin} is below DeepBook pool ${route.poolKey} minimum order size (${quote.minSize} ${route.baseCoin}).`
    );
  }

  return { balanceManagerId: bm.balanceManagerId, safeBidBaseQty };
}

export interface DeepBookLimitOrderFragmentParams {
  pool: DeepBookPoolMeta;
  alignedPrice: number;
  alignedQty: number;
  isBid: boolean;
  orderType?: string;
  expirationMs?: number;
  payWithDeep: boolean;
  balanceManagerId: string;
  collateralMeta: DeepBookCoinMeta;
  /** Optional withdrawn or prior-swap coin deposited into the BalanceManager before placing the order. */
  withdrawnCoin?: ReturnType<Transaction['moveCall']>[number];
  clientOrderId?: string;
}

/**
 * Composable PTB fragment for DeepBook V3 limit orders (optional collateral deposit + `placeLimitOrder`).
 * Shared by `prepareOrExecuteDeepBookLimitOrder` and the Phase 3 Atomic Cross-Agent PTB Assembler.
 */
export function appendDeepBookLimitOrderFragment(
  tx: Transaction,
  params: DeepBookLimitOrderFragmentParams
): { clientOrderId: string } {
  const bmClient = createDeepBookClient({ VAULT: { address: params.balanceManagerId } });

  if (params.withdrawnCoin) {
    tx.moveCall({
      target: `${DEEPBOOK_TESTNET_PACKAGE_ID}::balance_manager::deposit`,
      typeArguments: [params.collateralMeta.type],
      arguments: [tx.object(params.balanceManagerId), params.withdrawnCoin],
    });
  }

  const clientOrderId = params.clientOrderId || String(Date.now());
  bmClient.deepBook.placeLimitOrder({
    poolKey: params.pool.poolKey,
    balanceManagerKey: 'VAULT',
    clientOrderId,
    price: params.alignedPrice,
    quantity: params.alignedQty,
    isBid: params.isBid,
    orderType: parseOrderType(params.orderType),
    ...(params.expirationMs ? { expiration: params.expirationMs } : {}),
    payWithDeep: params.payWithDeep,
  })(tx);

  return { clientOrderId };
}

/**
 * Resolves DeepBook pool params, tick/lot alignment, BalanceManager, and required collateral shortfall
 * for a limit order without building or submitting a transaction yet.
 */
export async function resolveDeepBookLimitOrderPlan(params: {
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
  side: 'BUY' | 'SELL';
  price: number | string;
  quantity: number | string;
  orderType?: string;
  expirationMs?: number;
  payWithDeep?: boolean;
}) {
  const pool = resolveDeepBookPoolKey({
    poolKey: params.poolKey,
    baseAsset: params.baseAsset,
    quoteAsset: params.quoteAsset,
  });
  const baseMeta = DEEPBOOK_TESTNET_COINS[pool.baseCoin];
  const quoteMeta = DEEPBOOK_TESTNET_COINS[pool.quoteCoin];
  const isBid = String(params.side).toUpperCase() === 'BUY';
  const rawPrice = Number(params.price);
  const rawQty = Number(params.quantity);

  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    throw new Error(`Invalid limit order price "${params.price}".`);
  }
  if (!Number.isFinite(rawQty) || rawQty <= 0) {
    throw new Error(`Invalid limit order quantity "${params.quantity}".`);
  }

  const dbRead = createDeepBookClient();
  const [bookParams, tradeParams] = await Promise.all([
    dbRead.poolBookParams(pool.poolKey),
    dbRead.poolTradeParams(pool.poolKey),
  ]);

  const alignedPrice = roundToTick(rawPrice, bookParams.tickSize);
  const alignedQty = floorToStep(rawQty, bookParams.lotSize);
  if (alignedQty < bookParams.minSize) {
    throw new Error(
      `Order quantity ${rawQty} ${pool.baseCoin} aligns to ${alignedQty}, below ${pool.poolKey} minimum size (${bookParams.minSize} ${pool.baseCoin}).`
    );
  }
  if (alignedPrice <= 0) {
    throw new Error(`Limit price ${rawPrice} rounded to 0 against tickSize ${bookParams.tickSize}.`);
  }

  const payWithDeep = Boolean(params.payWithDeep);
  const feeMult = 1 + (payWithDeep ? 0 : tradeParams.takerFee * 1.05);
  const collateralMeta = isBid ? quoteMeta : baseMeta;
  const requiredCollateral = isBid ? alignedPrice * alignedQty * feeMult : alignedQty * feeMult;

  const agent = await resolveIWalletAgent();
  const identityId = String(agent.identity_id || '');
  const bm = await ensureVaultBalanceManager(identityId);

  const bmClient = createDeepBookClient({ VAULT: { address: bm.balanceManagerId } });
  const existingBal = await bmClient
    .checkManagerBalanceWithAddress(bm.balanceManagerId, collateralMeta.symbol)
    .catch(() => ({ balance: 0 }));
  const shortfall = Math.max(0, requiredCollateral - Number(existingBal.balance || 0));
  const amountBaseUnits =
    shortfall > 0 ? toBaseUnitsBigInt(shortfall * 1.001, collateralMeta.decimals) : 0n;

  return {
    pool,
    baseMeta,
    quoteMeta,
    isBid,
    alignedPrice,
    alignedQty,
    payWithDeep,
    collateralMeta,
    requiredCollateral,
    agent,
    identityId,
    balanceManagerId: bm.balanceManagerId,
    amountBaseUnits,
  };
}

export async function prepareOrExecuteDeepBookSwap(params: {
  fromAsset: string;
  toAsset: string;
  amount: number | string;
  poolKey?: string;
  slippageBps?: number;
  payWithDeep?: boolean;
  clientProof?: ClientProofSubmission;
}) {
  const route = resolveDeepBookSwapRoute({
    fromAsset: params.fromAsset,
    toAsset: params.toAsset,
    poolKey: params.poolKey,
  });
  const quote = await getDeepBookQuote({
    fromAsset: route.fromCoin,
    toAsset: route.toCoin,
    amount: params.amount,
    poolKey: route.poolKey,
    slippageBps: params.slippageBps,
    payWithDeep: params.payWithDeep,
  });

  if (quote.estimatedOutput <= 0) {
    throw new Error(
      `DeepBook Testnet pool ${route.poolKey} currently has no fillable liquidity for ${quote.inputAmount} ${route.fromCoin}.`
    );
  }

  const amountBaseUnits = toBaseUnitsBigInt(quote.inputAmount, route.fromMeta.decimals);
  const agent = await resolveIWalletAgent();
  await assertInputAssetAvailableIfUsdcAliased({
    agent,
    route,
    requiredAmount: quote.inputAmount,
  });

  let effectiveClientProof = params.clientProof;
  if (!effectiveClientProof && getAgentCustodyMode(agent) === 'user-machine') {
    const localMachineProof = await tryProveIntentViaLocalMachineSigner({
      agentName: agent.name,
      asset: route.fromMeta.type,
      amountInBaseUnits: amountBaseUnits,
    });
    if (localMachineProof) {
      effectiveClientProof = localMachineProof;
    } else {
      return prepareZkIntentForAction({
        action: 'deepbook_swap',
        agentName: agent.name,
        asset: route.fromMeta.type,
        amountInBaseUnits: amountBaseUnits,
        actionPayload: {
          poolKey: route.poolKey,
          fromAsset: route.fromCoin,
          toAsset: route.toCoin,
          amount: quote.inputAmount,
          slippageBps: quote.slippageBps,
          payWithDeep: params.payWithDeep,
        },
      });
    }
  }

  const lockTarget = agent.identity_id || '';
  return withVaultMutationLock(lockTarget, async () => {
    const { balanceManagerId, safeBidBaseQty } = await resolveDeepBookSwapMarketParams({
      identityId: String(agent.identity_id || ''),
      route,
      quote,
    });

    const isSuiInput = /^0x0*2::sui::SUI$/i.test(route.fromMeta.type);
    const tx = new Transaction();
    const zkRes = effectiveClientProof
      ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
          asset: route.fromMeta.type,
          amountInBaseUnits: amountBaseUnits,
          deferUnstage: isSuiInput,
          ...effectiveClientProof,
        })
      : await buildIWalletZkWithdrawalInTx(tx, {
          asset: route.fromMeta.type,
          amountInBaseUnits: amountBaseUnits,
          deferUnstage: isSuiInput,
        });

    const identityId = zkRes.identityId;
    const deepBookNotionalUsd = isUsdStableAssetSymbol(route.fromMeta.symbol)
      ? quote.inputAmount
      : isUsdStableAssetSymbol(route.toMeta.symbol) && quote.estimatedOutput > 0
        ? quote.estimatedOutput
        : await resolveAssetNotionalUsd({
            symbol: route.fromMeta.symbol,
            amount: quote.inputAmount,
          });

    appendDeepBookSwapFragment(tx, {
      identityId,
      route,
      quote,
      withdrawnCoin: zkRes.withdrawnCoin,
      balanceManagerId,
      safeBidBaseQty,
      notionalUsd: deepBookNotionalUsd,
      returnProceedsToVault: true,
    });

    attachIWalletTraceLink(tx, identityId, 'deepbook', 'swap', route.poolKey);

    const swapGasReimb = await tryAppendVaultGasReimbursementToTx(tx, {
      agentName: zkRes.agent.name,
      identityId,
      reservedSuiMist: isSuiInput ? amountBaseUnits : 0n,
      alreadyStagedSuiInTx: isSuiInput,
      stagedSuiBagKey: zkRes.resolvedBagKey,
      actionLabel: 'deepbook_swap',
    });

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, events: true, objectTypes: true },
      ...(swapGasReimb.recommendedBudgetMist
        ? { gasBudgetMist: swapGasReimb.recommendedBudgetMist }
        : {}),
    });
    if (result.$kind === 'FailedTransaction') {
      throw new Error(
        `DeepBook swap failed on-chain: ${result.FailedTransaction.status.error?.message || 'Unknown error'}`
      );
    }
    await gasStationClient.waitForTransaction({ result });

    const swapCaller = currentUser();
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId,
      userAddress: zkRes.agent.owner_address || swapCaller?.address || null,
      userGmail: zkRes.agent.authorized_gmail || swapCaller?.gmail || null,
      protocol: 'deepbook',
      action: 'swap',
      category: 'trade',
      direction: 'SWAP',
      assetSymbol: route.fromCoin,
      coinType: route.fromMeta.type,
      amountRaw: amountBaseUnits,
      amountFormatted: `${quote.inputAmount} ${route.fromCoin}`,
      secondaryAssetSymbol: route.toCoin,
      secondaryCoinType: route.toMeta.type,
      secondaryAmountFormatted: `${quote.estimatedOutput} ${route.toCoin}`,
      counterpartyAddress: route.pool.address,
      summary: `Swapped ${quote.inputAmount} ${route.fromCoin} -> ~${quote.estimatedOutput} ${route.toCoin} on DeepBook (${route.poolKey})`,
      metadata: {
        poolKey: route.poolKey,
        executionMode: quote.executionMode,
        effectivePrice: quote.effectivePrice,
        slippageBps: quote.slippageBps,
        balanceManagerId: balanceManagerId || null,
      },
    });

    return {
      digest: result.Transaction.digest,
      suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${result.Transaction.digest}`,
      poolKey: route.poolKey,
      poolAddress: route.pool.address,
      direction: route.direction,
      executionMode: quote.executionMode,
      fromAsset: route.fromCoin,
      toAsset: route.toCoin,
      inputAmount: quote.inputAmount,
      estimatedOutput: quote.estimatedOutput,
      minOutput: quote.minOutput,
      effectivePrice: quote.effectivePrice,
      midPrice: quote.midPrice,
      slippageBps: quote.slippageBps,
      balanceManagerId: balanceManagerId || null,
      identityId,
      agentName: zkRes.agent.name,
      notes: quote.notes,
    };
  });
}

function parseOrderType(orderType?: string | number): OrderType {
  if (typeof orderType === 'number') return orderType as OrderType;
  const upper = String(orderType || 'NO_RESTRICTION').toUpperCase();
  if (upper === 'IMMEDIATE_OR_CANCEL' || upper === 'IOC') return OrderType.IMMEDIATE_OR_CANCEL;
  if (upper === 'FILL_OR_KILL' || upper === 'FOK') return OrderType.FILL_OR_KILL;
  if (upper === 'POST_ONLY' || upper === 'ALO') return OrderType.POST_ONLY;
  return OrderType.NO_RESTRICTION;
}

export async function prepareOrExecuteDeepBookLimitOrder(params: {
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
  side: 'BUY' | 'SELL';
  price: number | string;
  quantity: number | string;
  orderType?: string;
  expirationMs?: number;
  payWithDeep?: boolean;
  clientProof?: ClientProofSubmission;
}) {
  const plan = await resolveDeepBookLimitOrderPlan(params);
  const {
    pool,
    isBid,
    alignedPrice,
    alignedQty,
    payWithDeep,
    collateralMeta,
    agent,
    identityId,
    balanceManagerId,
    amountBaseUnits,
  } = plan;

  let effectiveLimitClientProof = params.clientProof;
  if (
    amountBaseUnits > 0n &&
    !effectiveLimitClientProof &&
    getAgentCustodyMode(agent) === 'user-machine'
  ) {
    const localMachineProof = await tryProveIntentViaLocalMachineSigner({
      agentName: agent.name,
      asset: collateralMeta.type,
      amountInBaseUnits: amountBaseUnits,
    });
    if (localMachineProof) {
      effectiveLimitClientProof = localMachineProof;
    } else {
      return prepareZkIntentForAction({
        action: 'deepbook_limit_order',
        agentName: agent.name,
        asset: collateralMeta.type,
        amountInBaseUnits: amountBaseUnits,
        actionPayload: {
          poolKey: pool.poolKey,
          side: isBid ? 'BUY' : 'SELL',
          price: alignedPrice,
          quantity: alignedQty,
          orderType: params.orderType || 'NO_RESTRICTION',
          expirationMs: params.expirationMs,
          payWithDeep,
          collateralCoinType: collateralMeta.type,
          amountBaseUnits: amountBaseUnits.toString(),
        },
      });
    }
  }

  return withVaultMutationLock(identityId, async () => {
    const isSuiCollateral =
      amountBaseUnits > 0n && /^0x0*2::sui::SUI$/i.test(collateralMeta.type);
    const tx = new Transaction();
    let activeAgentName = agent.name;
    let withdrawnCoin: ReturnType<Transaction['moveCall']>[number] | undefined;
    let stagedSuiBagKey: string | undefined;

    if (amountBaseUnits > 0n) {
      const zkRes = effectiveLimitClientProof
        ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
            asset: collateralMeta.type,
            amountInBaseUnits: amountBaseUnits,
            deferUnstage: isSuiCollateral,
            ...effectiveLimitClientProof,
          })
        : await buildIWalletZkWithdrawalInTx(tx, {
            asset: collateralMeta.type,
            amountInBaseUnits: amountBaseUnits,
            deferUnstage: isSuiCollateral,
          });
      activeAgentName = zkRes.agent.name;
      withdrawnCoin = zkRes.withdrawnCoin;
      stagedSuiBagKey = zkRes.resolvedBagKey;
    }

    const { clientOrderId } = appendDeepBookLimitOrderFragment(tx, {
      pool,
      alignedPrice,
      alignedQty,
      isBid,
      orderType: params.orderType,
      expirationMs: params.expirationMs,
      payWithDeep,
      balanceManagerId,
      collateralMeta,
      withdrawnCoin,
    });

    attachIWalletTraceLink(tx, identityId, 'deepbook', 'limit_order', pool.poolKey);

    const limitGasReimb = await tryAppendVaultGasReimbursementToTx(tx, {
      agentName: activeAgentName,
      identityId,
      reservedSuiMist: isSuiCollateral ? amountBaseUnits : 0n,
      alreadyStagedSuiInTx: isSuiCollateral,
      stagedSuiBagKey,
      actionLabel: 'deepbook_limit_order',
    });

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, events: true, objectTypes: true },
      ...(limitGasReimb.recommendedBudgetMist
        ? { gasBudgetMist: limitGasReimb.recommendedBudgetMist }
        : {}),
    });
    if (result.$kind === 'FailedTransaction') {
      throw new Error(
        `DeepBook limit order failed: ${result.FailedTransaction.status.error?.message || 'Unknown error'}`
      );
    }
    await gasStationClient.waitForTransaction({ result });

    let placedOrderId: string | null = null;
    for (const ev of result.Transaction.events || []) {
      const json = (ev as any).json as Record<string, any> | undefined;
      if (json?.order_id) {
        placedOrderId = String(json.order_id);
        break;
      }
    }

    const limitCaller = currentUser();
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId,
      userAddress: agent.owner_address || limitCaller?.address || null,
      userGmail: agent.authorized_gmail || limitCaller?.gmail || null,
      protocol: 'deepbook',
      action: 'limit_order',
      category: 'trade',
      direction: 'SELF',
      assetSymbol: collateralMeta.symbol,
      coinType: collateralMeta.type,
      amountRaw: amountBaseUnits > 0n ? amountBaseUnits : null,
      amountFormatted: `${alignedQty} ${pool.baseCoin} @ ${alignedPrice} ${pool.quoteCoin}`,
      counterpartyAddress: pool.address,
      summary: `Placed DeepBook ${isBid ? 'BUY' : 'SELL'} limit order: ${alignedQty} ${pool.baseCoin} @ ${alignedPrice} ${pool.quoteCoin}`,
      metadata: {
        poolKey: pool.poolKey,
        side: isBid ? 'BUY' : 'SELL',
        price: alignedPrice,
        quantity: alignedQty,
        orderId: placedOrderId,
        clientOrderId,
        balanceManagerId,
      },
    });

    return {
      digest: result.Transaction.digest,
      suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${result.Transaction.digest}`,
      poolKey: pool.poolKey,
      poolAddress: pool.address,
      balanceManagerId,
      side: isBid ? 'BUY' : 'SELL',
      price: alignedPrice,
      quantity: alignedQty,
      orderType: params.orderType || 'NO_RESTRICTION',
      clientOrderId,
      orderId: placedOrderId,
      collateralAsset: collateralMeta.symbol,
      identityId,
      agentName: activeAgentName,
    };
  });
}

export async function cancelDeepBookOrders(params: {
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
  orderId?: string;
  orderIds?: string[];
  withdrawSettledToVault?: boolean;
}) {
  const pool = resolveDeepBookPoolKey({
    poolKey: params.poolKey,
    baseAsset: params.baseAsset,
    quoteAsset: params.quoteAsset,
  });
  const baseMeta = DEEPBOOK_TESTNET_COINS[pool.baseCoin];
  const quoteMeta = DEEPBOOK_TESTNET_COINS[pool.quoteCoin];

  const agent = await resolveIWalletAgent();
  const identityId = String(agent.identity_id || '');
  const balanceManagerId = await getProtocolObjectId(getBalanceManagerDbKey(identityId), '');
  if (!balanceManagerId || !(await isValidOwnedBalanceManagerOnChain(balanceManagerId))) {
    throw new Error(`No DeepBook BalanceManager found for iWallet ${agent.name} (${identityId}).`);
  }

  return withVaultMutationLock(identityId, async () => {
    const dbExec = createDeepBookClient({ VAULT: { address: balanceManagerId } });
    const tx = new Transaction();
    const ids = [
      ...(params.orderIds || []),
      ...(params.orderId ? [params.orderId] : []),
    ]
      .map((x) => String(x).trim())
      .filter(Boolean);

    if (ids.length > 0) {
      dbExec.deepBook.cancelLiveOrders(pool.poolKey, 'VAULT', ids)(tx);
    } else {
      dbExec.deepBook.cancelAllOrders(pool.poolKey, 'VAULT')(tx);
    }

    if (params.withdrawSettledToVault !== false) {
      dbExec.deepBook.withdrawSettledAmounts(pool.poolKey, 'VAULT')(tx);
      appendBalanceManagerWithdrawAndDepositToVault(tx, identityId, balanceManagerId, baseMeta);
      appendBalanceManagerWithdrawAndDepositToVault(tx, identityId, balanceManagerId, quoteMeta);
    }

    attachIWalletTraceLink(tx, identityId, 'deepbook', 'cancel_orders', pool.poolKey);

    const cancelGasReimb = await tryAppendVaultGasReimbursementToTx(tx, {
      agentName: agent.name,
      identityId,
      actionLabel: 'deepbook_cancel_orders',
    });

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, events: true, objectTypes: true },
      ...(cancelGasReimb.recommendedBudgetMist
        ? { gasBudgetMist: cancelGasReimb.recommendedBudgetMist }
        : {}),
    });
    if (result.$kind === 'FailedTransaction') {
      throw new Error(
        `Cancel DeepBook orders failed: ${result.FailedTransaction.status.error?.message || 'Unknown error'}`
      );
    }
    await gasStationClient.waitForTransaction({ result });

    const cancelCaller = currentUser();
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId,
      userAddress: agent.owner_address || cancelCaller?.address || null,
      userGmail: agent.authorized_gmail || cancelCaller?.gmail || null,
      protocol: 'deepbook',
      action: 'cancel_orders',
      category: 'trade',
      direction: 'SELF',
      counterpartyAddress: pool.address,
      summary: `Canceled DeepBook orders on ${pool.poolKey} (${ids.length > 0 ? ids.join(', ') : 'ALL'})`,
      metadata: {
        poolKey: pool.poolKey,
        balanceManagerId,
        canceledOrderIds: ids.length > 0 ? ids : 'ALL',
      },
    });

    return {
      digest: result.Transaction.digest,
      suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${result.Transaction.digest}`,
      poolKey: pool.poolKey,
      balanceManagerId,
      canceledOrderIds: ids.length > 0 ? ids : 'ALL',
      settledToVault: params.withdrawSettledToVault !== false,
      identityId,
      agentName: agent.name,
    };
  });
}

export async function withdrawDeepBookManagerFunds(params?: {
  poolKey?: string;
  assets?: string[];
}) {
  const agent = await resolveIWalletAgent();
  const identityId = String(agent.identity_id || '');
  const balanceManagerId = await getProtocolObjectId(getBalanceManagerDbKey(identityId), '');
  if (!balanceManagerId || !(await isValidOwnedBalanceManagerOnChain(balanceManagerId))) {
    throw new Error(`No DeepBook BalanceManager found for iWallet ${agent.name} (${identityId}).`);
  }

  return withVaultMutationLock(identityId, async () => {
    const dbExec = createDeepBookClient({ VAULT: { address: balanceManagerId } });
    const tx = new Transaction();

    const poolsToSettle = params?.poolKey
      ? [resolveDeepBookPoolKey({ poolKey: params.poolKey })]
      : Object.values(DEEPBOOK_TESTNET_POOLS);

    const accountChecks = await Promise.allSettled(
      poolsToSettle.map(async (p) => ({
        pool: p,
        exists: await dbExec.accountExists(p.poolKey, 'VAULT'),
      }))
    );
    for (const check of accountChecks) {
      if (check.status === 'fulfilled' && check.value.exists) {
        dbExec.deepBook.withdrawSettledAmounts(check.value.pool.poolKey, 'VAULT')(tx);
      }
    }

    const coinKeys =
      params?.assets && params.assets.length > 0
        ? Array.from(new Set(params.assets.map((a) => normalizeDeepBookCoinSymbol(a).coinKey)))
        : Object.keys(DEEPBOOK_TESTNET_COINS);

    for (const key of coinKeys) {
      appendBalanceManagerWithdrawAndDepositToVault(
        tx,
        identityId,
        balanceManagerId,
        DEEPBOOK_TESTNET_COINS[key]
      );
    }

    attachIWalletTraceLink(tx, identityId, 'deepbook', 'withdraw_manager', coinKeys.join(','));

    const wdGasReimb = await tryAppendVaultGasReimbursementToTx(tx, {
      agentName: agent.name,
      identityId,
      actionLabel: 'deepbook_withdraw_manager',
    });

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
      ...(wdGasReimb.recommendedBudgetMist
        ? { gasBudgetMist: wdGasReimb.recommendedBudgetMist }
        : {}),
    });
    if (result.$kind === 'FailedTransaction') {
      throw new Error(
        `Withdraw DeepBook BalanceManager funds failed: ${result.FailedTransaction.status.error?.message || 'Unknown error'}`
      );
    }
    await gasStationClient.waitForTransaction({ result });

    const wdCaller = currentUser();
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId,
      userAddress: agent.owner_address || wdCaller?.address || null,
      userGmail: agent.authorized_gmail || wdCaller?.gmail || null,
      protocol: 'deepbook',
      action: 'withdraw_manager',
      category: 'trade',
      direction: 'IN',
      assetSymbol: coinKeys[0] || null,
      counterpartyAddress: balanceManagerId,
      summary: `Withdrew DeepBook BalanceManager funds (${coinKeys.join(', ')}) to iWallet vault`,
      metadata: { balanceManagerId, withdrawnAssets: coinKeys },
    });

    return {
      digest: result.Transaction.digest,
      suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${result.Transaction.digest}`,
      balanceManagerId,
      withdrawnAssets: coinKeys,
      identityId,
      agentName: agent.name,
    };
  });
}
