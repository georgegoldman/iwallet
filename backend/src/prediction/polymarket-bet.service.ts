import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthUser } from '../auth/user-context.js';
import { getAuthPrincipalKey } from '../auth/user-context.js';
import {
  buildPlatformFeeReceipt,
  computeGrossRawForExactNet,
  recordPlatformFeeEvent,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import {
  getEvmFeeTreasuryAddress,
  getNearIntentsAppFees,
  getPolymarketExecutionAddress,
  getPolymarketPlatformFeeBps,
  getStellarEnvironmentConfig,
  getStellarFeeTreasuryAddress,
  getStellarNetwork,
  getSuiFeeTreasuryAddress,
  getSuiNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
  SUI_USDC_MAINNET_TYPE,
} from '../utils/constants.js';
import { isValidEvmAddress, toChecksumEvmAddress } from '../evm/evm-chains.js';
import { EvmRailService } from '../evm/evm-rail.service.js';
import { getIWalletVaultPortfolio } from '../iwallet_zk.js';
import {
  baseUnitsToFormatted,
  nearIntentsServiceSingleton,
  type NearIntentsQuoteResult,
} from '../near-intents/near-intents.service.js';
import {
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
  StellarVaultService,
} from '../stellar/stellar-vault.service.js';
import { CoinGeckoAnalystService } from '../coingecko/coingecko-analyst.service.js';
import {
  predictionIntelServiceSingleton,
  type GradedPredictionMarket,
  type RiskLevel,
  type TraderGrade,
} from './prediction-intel.service.js';

export interface PolymarketBetEconomics {
  grossStakeUsd: number;
  platformFeeBps: number;
  platformFeePct: number;
  platformFeeUsd: number;
  netStakeUsd: number;
  priceCents: number;
  impliedProbabilityPct: number;
  payoutMultiplier: number;
  estimatedShares: number;
  maxPayoutUsd: number;
  estimatedProfitUsd: number;
}

export interface PolymarketBetTicket {
  betId: string;
  venue: 'polymarket';
  marketId: string;
  slug: string;
  question: string;
  category: string;
  marketUrl: string;
  outcome: string;
  clobTokenId: string | null;
  priceCents: number;
  impliedProbabilityPct: number;
  payoutMultiplier: number;
  grossStakeUsd: number;
  platformFeeBps: number;
  platformFeePct: number;
  platformFeeUsd: number;
  netStakeUsd: number;
  estimatedShares: number;
  maxPayoutUsd: number;
  estimatedProfitUsd: number;
  feeCollectionMode:
    | 'sui_ptb_atomic_split'
    | 'near_intents_app_fee'
    | 'platform_treasury_ledger';
  feeTreasuryAddress: string | null;
  settlementChain: 'polygon';
  settlementAsset: 'USDC';
  polygonRecipientAddress: string;
  executionMode:
    | 'polymarket_relayer_escrow'
    | 'user_polygon_wallet'
    | 'platform_polymarket_escrow';
  fundingChain: 'sui' | 'stellar';
  fundingAsset: string;
  status: 'PENDING_PAYMENT' | 'FUNDED' | 'SETTLED';
  grading: {
    grade: TraderGrade;
    overallScore: number;
    riskLevel: RiskLevel;
    suggestedHalfKellyPct: number;
    riskFlags: string[];
  };
  principalKey: string;
  createdAt: string;
}

export interface PreparePolymarketBetParams {
  user: AuthUser;
  marketRef: string;
  outcome: string;
  amountUsd: number;
  fundingChain?: 'auto' | 'sui' | 'stellar';
  fundingAsset?: string;
  polygonAddress?: string;
  slippageBps?: number;
}

export interface PreparePolymarketBetResult {
  ok: true;
  status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP';
  executed: false;
  polymarketBet: PolymarketBetTicket;
  platformFeeReceipt: PlatformFeeReceipt;
  pendingNearIntentsSwap: Record<string, any>;
  guidedReply: string;
}

export interface PolymarketBetServiceDeps {
  listMarketsFn?: (opts: {
    search?: string;
    venue?: 'all' | 'polymarket' | 'sui' | 'stellar' | 'solana';
    limit?: number;
  }) => Promise<{ markets: GradedPredictionMarket[] }>;
  getBoundEvmAddressFn?: (user: AuthUser) => Promise<string | null>;
  getSuiPortfolioFn?: () => Promise<any>;
  getStellarVaultFn?: (owner: string) => Promise<any>;
  resolveStellarOwnerFn?: (user: AuthUser) => Promise<string | null> | string | null;
  resolveStellarDeviceOwnerFn?: (user: AuthUser) => Promise<string | null> | string | null;
  createNearIntentsQuoteFn?: (
    params: Parameters<typeof nearIntentsServiceSingleton.requestQuote>[0]
  ) => Promise<NearIntentsQuoteResult>;
  feeBpsOverride?: number;
  polymarketExecutionAddressOverride?: string | null;
}

const BET_LEDGER_FILE = path.resolve(process.cwd(), '.iwallet-polymarket-bets.json');
const MAX_STORED_BETS = 500;
const inMemoryBets: PolymarketBetTicket[] = [];

let cachedEvmRail: EvmRailService | null = null;
function getEvmRail(): EvmRailService {
  if (!cachedEvmRail) cachedEvmRail = new EvmRailService();
  return cachedEvmRail;
}

let cachedStellarSvc: StellarVaultService | null = null;
function getStellarSvc(): StellarVaultService {
  if (!cachedStellarSvc) {
    cachedStellarSvc = new StellarVaultService(new CoinGeckoAnalystService());
  }
  return cachedStellarSvc;
}

function readBetLedger(): PolymarketBetTicket[] {
  if (process.env.NODE_TEST_CONTEXT) return inMemoryBets;
  try {
    if (!fs.existsSync(BET_LEDGER_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(BET_LEDGER_FILE, 'utf8'));
    return Array.isArray(parsed?.bets) ? (parsed.bets as PolymarketBetTicket[]) : [];
  } catch {
    return [];
  }
}

function writeBetLedger(bets: PolymarketBetTicket[]): void {
  if (process.env.NODE_TEST_CONTEXT) {
    inMemoryBets.length = 0;
    inMemoryBets.push(...bets.slice(-MAX_STORED_BETS));
    return;
  }
  try {
    fs.writeFileSync(
      BET_LEDGER_FILE,
      JSON.stringify({ bets: bets.slice(-MAX_STORED_BETS) }, null, 2),
      { mode: 0o600 }
    );
  } catch {
    // Non-fatal in read-only environments
  }
}

export function recordPolymarketBetTicket(ticket: PolymarketBetTicket): void {
  const existing = readBetLedger().filter((b) => b.betId !== ticket.betId);
  existing.push(ticket);
  writeBetLedger(existing);
}

export function listPolymarketBetsForPrincipal(
  principalKey: string,
  limit = 20
): PolymarketBetTicket[] {
  return readBetLedger()
    .filter((b) => b.principalKey === principalKey)
    .slice(-Math.max(1, Math.min(50, limit)))
    .reverse();
}

/**
 * Pure deterministic economics calculator for Polymarket bet routing with iWallet's platform fee cut.
 */
export function calculatePolymarketBetEconomics(params: {
  stakeUsd: number;
  priceCents: number;
  feeBps?: number;
}): PolymarketBetEconomics {
  const grossStakeUsd = Number(
    Math.max(1, Math.min(100_000, Number(params.stakeUsd || 0))).toFixed(2)
  );
  const priceCents = Math.max(1, Math.min(99, Math.round(Number(params.priceCents || 50))));
  const feeBps = Math.max(
    0,
    Math.min(500, Math.trunc(params.feeBps ?? getPolymarketPlatformFeeBps()))
  );
  const platformFeePct = Number((feeBps / 100).toFixed(4));
  const platformFeeUsd = Number(((grossStakeUsd * feeBps) / 10_000).toFixed(4));
  const netStakeUsd = Number(Math.max(0.5, grossStakeUsd - platformFeeUsd).toFixed(4));
  const payoutMultiplier = Number((100 / priceCents).toFixed(2));
  const estimatedShares = Number((netStakeUsd / (priceCents / 100)).toFixed(4));
  const maxPayoutUsd = Number(estimatedShares.toFixed(2));
  const estimatedProfitUsd = Number((maxPayoutUsd - grossStakeUsd).toFixed(2));

  return {
    grossStakeUsd,
    platformFeeBps: feeBps,
    platformFeePct,
    platformFeeUsd,
    netStakeUsd,
    priceCents,
    impliedProbabilityPct: priceCents,
    payoutMultiplier,
    estimatedShares,
    maxPayoutUsd,
    estimatedProfitUsd,
  };
}

function resolveMarketOutcomeSelection(
  market: GradedPredictionMarket,
  rawOutcome: string
): {
  outcomeLabel: string;
  priceCents: number;
  clobTokenId: string | null;
} {
  const clean = String(rawOutcome || 'YES').trim();
  const upper = clean.toUpperCase();

  if (market.isMultiOutcome && Array.isArray(market.outcomes) && market.outcomes.length > 0) {
    const matched = market.outcomes.find(
      (o) =>
        o.label.toLowerCase() === clean.toLowerCase() ||
        o.label.toLowerCase().includes(clean.toLowerCase())
    );
    if (matched) {
      return {
        outcomeLabel: matched.label,
        priceCents: Math.max(1, Math.min(99, Math.round(matched.priceCents || matched.probabilityPct))),
        clobTokenId: matched.clobTokenId || null,
      };
    }
    if (upper !== 'YES' && upper !== 'NO') {
      const top = market.outcomes[0]!;
      return {
        outcomeLabel: top.label,
        priceCents: Math.max(1, Math.min(99, Math.round(top.priceCents || top.probabilityPct))),
        clobTokenId: top.clobTokenId || null,
      };
    }
  }

  if (upper === 'NO' || upper === 'SELL' || upper === 'SHORT') {
    return {
      outcomeLabel: 'NO',
      priceCents: Math.max(1, Math.min(99, Math.round(market.noPriceCents || market.noProbabilityPct))),
      clobTokenId: market.noClobTokenId || null,
    };
  }

  return {
    outcomeLabel: 'YES',
    priceCents: Math.max(1, Math.min(99, Math.round(market.yesPriceCents || market.yesProbabilityPct))),
    clobTokenId: market.clobTokenId || null,
  };
}

/**
 * Prepares a live Polymarket bet routed via NEAR Intents 1Click (Polygon USDC settlement)
 * paid directly from the user's iWallet Sui or Stellar vault, with iWallet's platform fee cut
 * computed transparently and split on-chain in the same 0-gas Sui PTB (or fee ledger).
 */
export async function preparePolymarketBet(
  params: PreparePolymarketBetParams,
  deps?: PolymarketBetServiceDeps
): Promise<PreparePolymarketBetResult> {
  const cleanRef = String(params.marketRef || '').trim();
  if (!cleanRef) {
    throw new Error('Specify which Polymarket bet you want to place.');
  }
  const amountUsd = Number(params.amountUsd);
  if (!Number.isFinite(amountUsd) || amountUsd < 1) {
    throw new Error('Minimum Polymarket bet stake is $1.00 USDC.');
  }
  if (amountUsd > 100_000) {
    throw new Error('Maximum single Polymarket bet stake is $100,000 USDC.');
  }

  // 1. Resolve live Polymarket market
  const listFn =
    deps?.listMarketsFn ??
    ((opts) => predictionIntelServiceSingleton.listGradedPredictionMarkets(opts));
  const found = await listFn({ search: cleanRef, venue: 'polymarket', limit: 12 });
  const markets = Array.isArray(found?.markets) ? found.markets : [];
  const market =
    markets.find(
      (m) =>
        m.id.toLowerCase() === cleanRef.toLowerCase() ||
        m.slug.toLowerCase() === cleanRef.toLowerCase() ||
        m.question.toLowerCase() === cleanRef.toLowerCase()
    ) || markets[0];

  if (!market) {
    throw new Error(
      `No active Polymarket market matched "${cleanRef}". Open the Bets tab to pick a live market.`
    );
  }

  // 2. Resolve outcome side + live price + transparent iWallet platform fee cut
  const side = resolveMarketOutcomeSelection(market, params.outcome);
  const econ = calculatePolymarketBetEconomics({
    stakeUsd: amountUsd,
    priceCents: side.priceCents,
    feeBps: deps?.feeBpsOverride,
  });

  // 3. Resolve Polygon USDC destination for Polymarket settlement
  let polygonRecipientAddress: string | null = null;
  let executionMode: PolymarketBetTicket['executionMode'] = 'user_polygon_wallet';

  const explicitPoly = String(params.polygonAddress || '').trim();
  if (explicitPoly && isValidEvmAddress(explicitPoly)) {
    polygonRecipientAddress = toChecksumEvmAddress(explicitPoly);
    executionMode = 'user_polygon_wallet';
  } else {
    const configuredExec =
      deps?.polymarketExecutionAddressOverride !== undefined
        ? deps.polymarketExecutionAddressOverride
        : getPolymarketExecutionAddress();
    if (configuredExec && isValidEvmAddress(configuredExec)) {
      polygonRecipientAddress = toChecksumEvmAddress(configuredExec);
      executionMode = 'polymarket_relayer_escrow';
    } else {
      const boundEvm = await (
        deps?.getBoundEvmAddressFn ?? ((u) => getEvmRail().getBoundEvmAddressForUser(u))
      )(params.user).catch(() => null);
      if (boundEvm && isValidEvmAddress(boundEvm)) {
        polygonRecipientAddress = toChecksumEvmAddress(boundEvm);
        executionMode = 'user_polygon_wallet';
      } else {
        const treasuryEvm = getEvmFeeTreasuryAddress();
        if (treasuryEvm && isValidEvmAddress(treasuryEvm)) {
          polygonRecipientAddress = toChecksumEvmAddress(treasuryEvm);
          executionMode = 'platform_polymarket_escrow';
        }
      }
    }
  }

  if (!polygonRecipientAddress) {
    throw new Error(
      'Link a Polygon (0x...) address in Settings or configure POLYMARKET_EXECUTION_ADDRESS to route Polymarket USDC bets.'
    );
  }

  // 4. Auto-select the best funded iWallet vault rail (Sui USDC -> Sui SUI -> Sui held tokens -> Stellar USDC/XLM)
  const principalKey = getAuthPrincipalKey(params.user);
  const preferredChain = params.fundingChain || 'auto';
  const preferredAsset = String(params.fundingAsset || '').trim().toUpperCase();

  const stellarUserKeys = [
    params.user.gmail,
    params.user.agentId,
    params.user.address,
    params.user.sub,
  ];
  const [suiPortfolio, stellarOwner, stellarDeviceG] = await Promise.all([
    Promise.resolve()
      .then(() => (deps?.getSuiPortfolioFn ?? (() => getIWalletVaultPortfolio()))())
      .catch(() => null),
    Promise.resolve()
      .then(() =>
        deps?.resolveStellarOwnerFn
          ? deps.resolveStellarOwnerFn(params.user)
          : resolveBoundStellarOwnerForUser(stellarUserKeys)
      )
      .catch(() => null),
    Promise.resolve()
      .then(() =>
        deps?.resolveStellarDeviceOwnerFn
          ? deps.resolveStellarDeviceOwnerFn(params.user)
          : resolveBoundStellarDeviceOwnerForUser(stellarUserKeys)
      )
      .catch(() => null),
  ]);

  const suiUsdcBal = Number(suiPortfolio?.usdc?.balanceHuman ?? 0);
  const suiNativeBal = Number(suiPortfolio?.sui?.totalAvailableSui ?? 0);
  const suiTokenTotalUsd = (Array.isArray(suiPortfolio?.tokens) ? suiPortfolio.tokens : []).reduce(
    (acc: number, t: any) => acc + (Number(t?.usdValue ?? 0) || 0),
    0
  );

  let stellarUsdcBal = 0;
  let stellarXlmBal = 0;
  let stellarSnap: any = null;
  if (
    stellarOwner &&
    (isValidStellarAccountId(stellarOwner) || isValidStellarContractId(stellarOwner))
  ) {
    stellarSnap = await (
      deps?.getStellarVaultFn ?? ((o) => getStellarSvc().getVaultByOwner(o, getStellarNetwork()))
    )(stellarOwner).catch(() => null);
    const stUsdcRow = stellarSnap?.tokens?.find(
      (t: any) => String(t?.symbol || '').toUpperCase() === 'USDC'
    );
    const stXlmRow = stellarSnap?.tokens?.find(
      (t: any) => String(t?.symbol || '').toUpperCase() === 'XLM'
    );
    stellarUsdcBal = Number(stUsdcRow?.vaultAmount ?? stUsdcRow?.amount ?? 0);
    stellarXlmBal = Number(stXlmRow?.vaultAmount ?? stXlmRow?.amount ?? 0);
  }

  let selectedOriginChain: 'sui' | 'stellar' = 'sui';
  let selectedOriginAsset: string = 'USDC';
  let preferredTopUpAsset: string | undefined;

  if (preferredChain === 'stellar') {
    selectedOriginChain = 'stellar';
    selectedOriginAsset =
      preferredAsset === 'XLM' || (stellarUsdcBal + 0.05 < econ.grossStakeUsd && stellarXlmBal > 0)
        ? 'XLM'
        : 'USDC';
  } else if (preferredChain === 'sui') {
    selectedOriginChain = 'sui';
    if (preferredAsset === 'SUI') {
      selectedOriginAsset = 'SUI';
    } else if (suiUsdcBal + 0.05 >= econ.grossStakeUsd) {
      selectedOriginAsset = 'USDC';
    } else if (suiNativeBal >= 0.25 && preferredAsset !== 'USDC') {
      selectedOriginAsset = 'SUI';
    } else {
      selectedOriginAsset = 'USDC';
      preferredTopUpAsset = preferredAsset || undefined;
    }
  } else {
    // Auto-select across both iWallet vaults so the user NEVER gets asked which vault to use!
    if (suiUsdcBal + 0.05 >= econ.grossStakeUsd) {
      selectedOriginChain = 'sui';
      selectedOriginAsset = 'USDC';
    } else if (stellarUsdcBal + 0.05 >= econ.grossStakeUsd && stellarDeviceG) {
      selectedOriginChain = 'stellar';
      selectedOriginAsset = 'USDC';
    } else if (suiUsdcBal + suiTokenTotalUsd >= econ.grossStakeUsd * 0.98) {
      selectedOriginChain = 'sui';
      selectedOriginAsset = 'USDC';
    } else if (suiNativeBal > 0.5) {
      selectedOriginChain = 'sui';
      selectedOriginAsset = 'SUI';
    } else if (stellarXlmBal > 5 && stellarDeviceG) {
      selectedOriginChain = 'stellar';
      selectedOriginAsset = 'XLM';
    } else {
      selectedOriginChain = 'sui';
      selectedOriginAsset = 'USDC';
    }
  }

  // 5. Quote live NEAR Intents 1Click bridge -> Polygon USDC for exact `netStakeUsd`
  const createQuoteFn =
    deps?.createNearIntentsQuoteFn ??
    ((q) => nearIntentsServiceSingleton.requestQuote(q));
  const slippageBps = Math.max(50, Math.min(300, Math.trunc(params.slippageBps ?? 100)));
  const quote = await createQuoteFn({
    originAsset: selectedOriginAsset,
    originChain: selectedOriginChain,
    destinationAsset: 'USDC',
    destinationChain: 'pol',
    amount: String(econ.netStakeUsd),
    swapType: 'EXACT_OUTPUT',
    slippageBps,
    dry: false,
    recipient: polygonRecipientAddress,
    principalKey,
    user: params.user,
    suiVaultId: params.user.agentId || null,
    stellarOwnerAddress: stellarDeviceG || stellarOwner || null,
    preferredFundingAsset: preferredTopUpAsset || null,
  });

  if (!quote.fundingPlan || !quote.depositAddress) {
    throw new Error('Could not generate a live Polymarket Polygon USDC funding route.');
  }

  // 6. Attach atomic on-chain iWallet platform fee split on Sui vault payments
  const betId = `pm-bet-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  let adjustedFundingPlan: Record<string, any> = { ...quote.fundingPlan };
  let feeCollectionMode: PolymarketBetTicket['feeCollectionMode'] = 'platform_treasury_ledger';
  let feeTreasuryAddress: string | null = null;
  let displayOriginAmountFormatted = quote.amountInFormatted;

  if (quote.fundingPlan.rail === 'sui_vault') {
    const bridgeRequiredRaw = BigInt(quote.fundingPlan.amountBaseUnits || '0');
    const grossCalc = computeGrossRawForExactNet(bridgeRequiredRaw, {
      notionalUsd: econ.grossStakeUsd,
      service: 'prediction',
      feePctOverride: econ.platformFeePct,
    });
    const decimals = Number(quote.fundingPlan.decimals ?? 6);
    const grossFormatted = baseUnitsToFormatted(grossCalc.grossRaw, decimals);
    adjustedFundingPlan = {
      ...quote.fundingPlan,
      amountBaseUnits: grossCalc.grossRaw.toString(),
      amountFormatted: grossFormatted,
      netDepositBaseUnits: bridgeRequiredRaw.toString(),
      platformFeeService: 'prediction',
      platformFeePct: econ.platformFeePct,
      platformFeeBaseUnits: grossCalc.feeRaw.toString(),
      ...(quote.fundingPlan.coinType ? {} : { coinType: SUI_USDC_MAINNET_TYPE }),
    };
    displayOriginAmountFormatted = grossFormatted;
    feeCollectionMode = 'sui_ptb_atomic_split';
    feeTreasuryAddress = getSuiFeeTreasuryAddress(getSuiNetwork());
  } else if (quote.fundingPlan.rail === 'stellar_memo_payment') {
    feeCollectionMode =
      getNearIntentsAppFees().length > 0 ? 'near_intents_app_fee' : 'platform_treasury_ledger';
    feeTreasuryAddress = getStellarFeeTreasuryAddress(
      getStellarNetwork(),
      getStellarEnvironmentConfig(getStellarNetwork()).factoryContractId
    );
  }

  const ticket: PolymarketBetTicket = {
    betId,
    venue: 'polymarket',
    marketId: market.id,
    slug: market.slug,
    question: market.question,
    category: market.category,
    marketUrl: market.url,
    outcome: side.outcomeLabel,
    clobTokenId: side.clobTokenId,
    priceCents: econ.priceCents,
    impliedProbabilityPct: econ.impliedProbabilityPct,
    payoutMultiplier: econ.payoutMultiplier,
    grossStakeUsd: econ.grossStakeUsd,
    platformFeeBps: econ.platformFeeBps,
    platformFeePct: econ.platformFeePct,
    platformFeeUsd: econ.platformFeeUsd,
    netStakeUsd: econ.netStakeUsd,
    estimatedShares: econ.estimatedShares,
    maxPayoutUsd: econ.maxPayoutUsd,
    estimatedProfitUsd: econ.estimatedProfitUsd,
    feeCollectionMode,
    feeTreasuryAddress,
    settlementChain: 'polygon',
    settlementAsset: 'USDC',
    polygonRecipientAddress,
    executionMode,
    fundingChain: selectedOriginChain,
    fundingAsset: selectedOriginAsset,
    status: 'PENDING_PAYMENT',
    grading: {
      grade: market.grading.grade,
      overallScore: market.grading.overallScore,
      riskLevel: market.grading.riskLevel,
      suggestedHalfKellyPct: market.grading.kelly.suggestedHalfKellyPct,
      riskFlags: market.grading.riskFlags,
    },
    principalKey,
    createdAt: new Date().toISOString(),
  };

  recordPolymarketBetTicket(ticket);

  const platformFeeReceipt = recordPlatformFeeEvent(
    buildPlatformFeeReceipt({
      chain: selectedOriginChain,
      environment: selectedOriginChain === 'sui' ? getSuiNetwork() : getStellarNetwork(),
      service: 'prediction',
      asset: 'USDC',
      decimals: 6,
      grossAmount: econ.grossStakeUsd,
      notionalUsd: econ.grossStakeUsd,
      feePctOverride: econ.platformFeePct,
      treasuryAddress: feeTreasuryAddress,
      collectedOnChain: feeCollectionMode === 'sui_ptb_atomic_split',
      reference: betId,
    })
  );

  const pendingNearIntentsSwap: Record<string, any> = {
    swapId: quote.swapId,
    originChain: quote.originToken.blockchain,
    originSymbol: quote.originToken.symbol,
    destinationChain: quote.destinationToken.blockchain,
    destinationSymbol: quote.destinationToken.symbol,
    amountInFormatted: displayOriginAmountFormatted,
    amountOutFormatted: quote.amountOutFormatted,
    minAmountOutFormatted: quote.minAmountOutFormatted,
    amountInUsd: String(econ.grossStakeUsd.toFixed(2)),
    amountOutUsd: String(econ.netStakeUsd.toFixed(2)),
    depositAddress: quote.depositAddress,
    depositMemo: quote.depositMemo,
    recipientAddress: polygonRecipientAddress,
    recipientDisplay: `Polymarket (${side.outcomeLabel} @ ${econ.priceCents}¢)`,
    timeEstimateSec: quote.timeEstimateSec,
    swapType: 'EXACT_OUTPUT',
    autoExecute: false,
    requiresPasskeyApproval: false,
    isExternalRecipient: false,
    fundingPlan: adjustedFundingPlan,
    polymarketBet: ticket,
    warnings: quote.warnings || [],
    createdAt: Date.now(),
  };

  const guidedReply = `Prepared your $${econ.grossStakeUsd.toFixed(2)} ${side.outcomeLabel} bet on "${market.question}" routed via Polymarket (${econ.priceCents}¢ · ${econ.payoutMultiplier}x). Stake breakdown: $${econ.netStakeUsd.toFixed(2)} USDC routed to Polymarket + $${econ.platformFeeUsd.toFixed(2)} (${econ.platformFeePct}%) iWallet fee -> ~${econ.estimatedShares.toFixed(1)} shares (max payout $${econ.maxPayoutUsd.toFixed(2)}). Tap Pay & Place Bet on screen to settle right away from your ${selectedOriginChain.toUpperCase()} vault.`;

  return {
    ok: true,
    status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
    executed: false,
    polymarketBet: ticket,
    platformFeeReceipt,
    pendingNearIntentsSwap,
    guidedReply,
  };
}
