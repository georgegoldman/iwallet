'use client';

import { backendFetch } from './backendFetch';
import {
  executeOwnerDirectSend,
  executePendingZkBundle,
  executePendingZkIntent,
  getBackendBaseUrl,
  prepareOwnerDirectSend,
  signSponsoredPasskeyTransaction,
} from './googleAuth';
import { provePendingZkBundleOnDevice, provePendingZkIntentOnDevice } from './zkClient';
import {
  findDeviceStellarOwnerByAddress,
  getOrCreateLocalStellarZkIdentity,
  proveStellarWithdrawOnDevice,
  signStellarTxOnDevice,
  type DeviceStellarOwner,
} from './stellarZkClient';
import {
  executeStellarPasskeyGuardedActionApi,
  getStellarPasskeyAccountApi,
} from './stellarPasskeyClient';

export interface StellarSdexXlmToUsdcPlanClient {
  destSymbol: 'USDC';
  destAmountUi: number;
  needsTrustline: boolean;
  estimatedSendXlm: number;
  maxSendXlm: number;
}

export interface NearIntentsPostBridgeStellarSendClient {
  network: 'mainnet';
  vaultOwnerAddress: string;
  bridgeLandingAddressG: string;
  vaultContractId: string;
  vaultVersion?: 'v2';
  needsAccountActivation: boolean;
  activationReserveXlm: number;
  needsVaultInit: boolean;
  needsTokenPolicyInit?: boolean;
  initMaxTxXlm: number;
  initDailyCapXlm: number;
  tokenContractId: string;
  symbol: 'XLM' | 'USDC';
  decimals: number;
  depositToVaultAmountUi: number;
  depositToVaultAmountBaseUnits: string;
  transferAmountUi: number;
  transferAmountBaseUnits: string;
  finalRecipientAddress: string;
  finalRecipientHandle?: string | null;
  finalRecipientDomain?: string | null;
  finalRecipientDisplay: string;
  explorerVaultUrl?: string | null;
  convertFromXlmOnSdex?: StellarSdexXlmToUsdcPlanClient | null;
}

export interface NearIntentsPreBridgeSuiSwapClient {
  network: 'mainnet';
  fromAsset: string;
  fromSymbol: string;
  fromAmountUi: number;
  toBridgeSymbol: 'USDC' | 'SUI';
  toBridgeCoinType: string;
  estimatedBridgeInUi: number;
  minBridgeInUi: number;
  dexProtocol: string;
}

export interface NearIntentsPostBridgeSuiSendClient {
  network: 'mainnet';
  suiVaultId: string;
  bridgedSymbol: 'USDC' | 'SUI';
  bridgedCoinType: string;
  bridgedAmountUi: number;
  desiredAsset: string;
  desiredSymbol: string;
  needsSuiDexSwap: boolean;
  skipFinalTransfer?: boolean;
  estimatedFinalOutputUi?: number | null;
  transferAmountUi: number;
  transferAmountRaw?: string | null;
  finalRecipientAddress: string;
  finalRecipientHandle?: string | null;
  finalRecipientDomain?: string | null;
  finalRecipientDisplay: string;
}

export interface StellarSdexSwapPlanClient {
  ownerAddress: string;
  fromSymbol: 'XLM' | 'USDC';
  toSymbol: 'XLM' | 'USDC';
  amountUi: number;
  estimatedOutUi: number;
  minOutUi: number;
  slippageBps: number;
}

export type UnifiedSwapRouteKindClient =
  | 'same_chain_sui_dex'
  | 'same_chain_stellar_sdex'
  | 'near_intents_direct'
  | 'composed_dex_near_intents';

export interface UnifiedSwapQuoteClient {
  ok: true;
  routeKind: UnifiedSwapRouteKindClient;
  routeSummary: string;
  dry: boolean;
  swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  originChain: string;
  originSymbol: string;
  originAsset: string;
  destinationChain: string;
  destinationSymbol: string;
  destinationAsset: string;
  amountInFormatted: string;
  amountOutFormatted: string;
  minAmountOutFormatted: string;
  amountInUsd: string | null;
  amountOutUsd: string | null;
  slippageBps: number;
  timeEstimateSec: number | null;
  recipientDisplay: string;
  warnings: string[];
  suiDexPlan?: {
    fromAsset: string;
    toAsset: string;
    fromSymbol: string;
    toSymbol: string;
    fromCoinType: string;
    toCoinType: string;
    amount: number;
    slippageBps: number;
    dexProtocol: string;
    priceImpactBps?: number;
  } | null;
  stellarSdexPlan?: StellarSdexSwapPlanClient | null;
  nearIntentsQuote?: NearIntentsQuoteClient | null;
  preBridgeSuiSwap?: NearIntentsPreBridgeSuiSwapClient | null;
  postBridgeSuiSend?: NearIntentsPostBridgeSuiSendClient | null;
  postBridgeStellarSdexConvert?: StellarSdexXlmToUsdcPlanClient | null;
}

export interface StellarAutoSetupPlanClient {
  sourceAccountG: string;
  vaultOwnerAddress: string;
  needsVaultInit: boolean;
  needsTokenPolicyInit?: boolean;
  depositAmountUi: number;
  depositAmountBaseUnits: string;
  initMaxTxXlm: number;
  initDailyCapXlm: number;
  convertFromXlmOnSdex?: StellarSdexXlmToUsdcPlanClient | null;
}

export interface NearIntentsTokenClient {
  assetId: string;
  decimals: number;
  blockchain: string;
  symbol: string;
  price: number | null;
  priceUpdatedAt?: string | null;
  contractAddress?: string | null;
  coingeckoId?: string | null;
  viaDexFallback?: boolean;
}

export interface NearIntentsSuiAtomicTopUpClient {
  mode: 'full_swap' | 'shortfall_merge';
  fundingSymbol: string;
  fundingCoinType: string;
  fundingDecimals: number;
  fundingAmountUi: number;
  fundingAmountBaseUnits: string;
  targetSymbol: string;
  targetCoinType: string;
  targetDecimals: number;
  requiredTargetUi: number;
  requiredTargetBaseUnits: string;
  existingTargetUsedUi: number;
  existingTargetUsedBaseUnits: string;
  swapTargetNeededUi: number;
  estimatedSwapOutputUi: number;
  minSwapOutputUi: number;
  dexProtocol: string;
  slippageBps: number;
  summary: string;
}

export interface PolymarketBetTicketClient {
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
  feeCollectionMode: string;
  settlementChain: 'polygon';
  settlementAsset: 'USDC';
  polygonRecipientAddress: string;
  fundingChain: 'sui' | 'stellar';
  fundingAsset: string;
  grading?: {
    grade: string;
    overallScore: number;
    riskLevel: string;
    suggestedHalfKellyPct: number;
  };
}

export type NearIntentsFundingPlanClient =
  | {
      rail: 'sui_vault';
      network: 'mainnet';
      coinType: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      amountBaseUnits: string;
      amountFormatted: string;
      netDepositBaseUnits?: string;
      platformFeeService?: string;
      platformFeePct?: number;
      platformFeeBaseUnits?: string;
      atomicTopUp?: NearIntentsSuiAtomicTopUpClient | null;
    }
  | {
      rail: 'stellar_memo_payment';
      network: 'mainnet';
      ownerAddress: string;
      vaultOwnerAddress?: string | null;
      vaultContractId: string | null;
      tokenContractId: string;
      nativeTokenContractId?: string | null;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string;
      memoType: 'id' | 'text';
      amountBaseUnits: string;
      amountFormatted: string;
      ownerSpendableBalance: number;
      needsVaultWithdrawFirst: boolean;
      vaultWithdrawAmountBaseUnits?: string;
      needsUsdcTrustlineFirst?: boolean;
      usdcTrustlineXlmTopUpBaseUnits?: string;
      needsTokenPolicyInit?: boolean;
      needsVaultInit?: boolean;
      needsBridgeHopperActivation?: boolean;
      initMaxTxXlm?: number;
      initDailyCapXlm?: number;
    }
  | {
      rail: 'external_deposit';
      blockchain: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string | null;
      amountBaseUnits: string;
      amountFormatted: string;
    };

export interface NearIntentsQuoteClient {
  ok: true;
  dry: boolean;
  swapId: string | null;
  correlationId: string | null;
  originToken: NearIntentsTokenClient;
  destinationToken: NearIntentsTokenClient;
  amountIn: string;
  amountInFormatted: string;
  amountInUsd: string | null;
  amountOut: string;
  amountOutFormatted: string;
  amountOutUsd: string | null;
  minAmountOut: string;
  minAmountOutFormatted: string;
  slippageBps: number;
  timeEstimateSec: number | null;
  depositMode: 'SIMPLE' | 'MEMO';
  depositAddress: string | null;
  depositMemo: string | null;
  deadline: string | null;
  recipientAddress: string;
  recipientHandle: string | null;
  recipientDisplay: string;
  refundTo: string;
  warnings: string[];
  fundingPlan: NearIntentsFundingPlanClient | null;
  explorerIntentsUrl: string | null;
  authenticatedApi: boolean;
}

export type NearIntentsBridgePhaseClient =
  | 'awaiting_deposit'
  | 'confirming_deposit'
  | 'swapping_on_near'
  | 'relaying_to_destination'
  | 'settled'
  | 'failed';

export interface NearIntentsStatusClient {
  ok: true;
  depositAddress: string;
  depositMemo: string | null;
  status: string;
  isTerminal: boolean;
  isSuccess: boolean;
  originChain: string | null;
  destinationChain: string | null;
  originSymbol: string | null;
  destinationSymbol: string | null;
  amountInFormatted: string | null;
  amountOutFormatted: string | null;
  originTxHashes: string[];
  destinationTxHashes: string[];
  nearTxHashes?: string[];
  intentHashes?: string[];
  bridgePhase?: NearIntentsBridgePhaseClient;
  phaseLabel?: string;
  settledViaDestinationChain?: boolean;
  originExplorerUrls: string[];
  destinationExplorerUrls: string[];
  intentsExplorerUrl: string;
  updatedAt: string;
}

export interface NearIntentsHistoryItemClient {
  id: string;
  status: string;
  origin_chain: string;
  origin_symbol: string;
  amount_in_formatted: string;
  destination_chain: string;
  destination_symbol: string;
  amount_out_formatted: string;
  deposit_address: string;
  deposit_memo: string | null;
  recipient_address: string;
  recipient_handle: string | null;
  origin_tx_hash: string | null;
  destination_tx_hashes: string[];
  created_at: string;
  updated_at: string;
}

export async function fetchNearIntentsTokens(opts?: {
  chain?: string;
  q?: string;
}): Promise<NearIntentsTokenClient[]> {
  const qs = new URLSearchParams();
  if (opts?.chain) qs.set('chain', opts.chain);
  if (opts?.q) qs.set('q', opts.q);
  const res = await fetch(
    `${getBackendBaseUrl()}/api/near-intents/tokens${qs.toString() ? `?${qs.toString()}` : ''}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.tokens)) {
    throw new Error(json?.message || json?.error || 'Failed to load NEAR Intents tokens.');
  }
  return json.tokens;
}

export async function fetchUnifiedSwapTokens(opts?: {
  chain?: string;
  q?: string;
}): Promise<NearIntentsTokenClient[]> {
  const qs = new URLSearchParams();
  if (opts?.chain) qs.set('chain', opts.chain);
  if (opts?.q) qs.set('q', opts.q);
  const res = await fetch(
    `${getBackendBaseUrl()}/api/near-intents/unified-tokens${qs.toString() ? `?${qs.toString()}` : ''}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.tokens)) {
    return fetchNearIntentsTokens(opts);
  }
  return json.tokens;
}

export async function requestUnifiedSwapQuote(params: {
  originAsset: string;
  originChain?: string;
  destinationAsset: string;
  destinationChain?: string;
  amount: string | number;
  swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  slippageBps?: number;
  dry: boolean;
  recipient?: string;
  refundTo?: string;
  stellarOwnerAddress?: string | null;
}): Promise<UnifiedSwapQuoteClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/unified-quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.message || json?.error || 'Could not fetch unified swap quote.');
  }
  return json as UnifiedSwapQuoteClient;
}

/**
 * Executes an autonomous 0-gas Sui DEX Spot Aggregator swap (`POST /api/account/zk-spot-swap` +
 * on-device BN254 Groth16 proving). Used for same-chain Sui swaps, pre-bridge Sui conversions
 * (e.g. DEEP -> USDC before NEAR Intents), and post-bridge Sui conversions (e.g. USDC -> DEEP).
 */
export async function executeSuiDexSpotSwapOnDevice(params: {
  fromAsset: string;
  toAsset: string;
  amount: number;
  slippageBps?: number;
  passkeyAddress?: string | null;
  retryOnIndexingLag?: boolean;
  onStage?: (stage: string) => void;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  executedProtocol: string;
  estimatedOutput?: number;
}> {
  const baseUrl = getBackendBaseUrl();
  const maxAttempts = params.retryOnIndexingLag ? 5 : 1;
  const isLagErr = (msg: string) =>
    /INSUFFICIENT_IWALLET_BALANCE|insufficient\s+.*balance|does\s+not\s+hold\s+enough|no\s+.*balance|object\s+not\s+found/i.test(
      msg
    );

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const swapRes = await backendFetch(`${baseUrl}/api/account/zk-spot-swap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromAsset: params.fromAsset,
          toAsset: params.toAsset,
          amount: params.amount,
          slippageBps: params.slippageBps ?? 150,
        }),
      });
      const swapJson = await swapRes.json().catch(() => ({}));
      if (!swapRes.ok) {
        throw new Error(swapJson?.message || swapJson?.error || 'Sui DEX swap failed.');
      }

      if (swapJson?.status === 'REQUIRES_CLIENT_ZK_PROOF' && swapJson?.pendingZkIntent) {
        const proved = await provePendingZkIntentOnDevice({
          intent: swapJson.pendingZkIntent,
          passkeyAddress: params.passkeyAddress || null,
        });
        const execRes = await executePendingZkIntent(proved);
        const digest = String(
          execRes?.result?.digest || execRes?.receipt?.transactions?.[0]?.digest || ''
        ).trim();
        const suiscanUrl = String(
          execRes?.result?.suiscanUrl ||
            execRes?.receipt?.transactions?.[0]?.suiscanUrl ||
            (digest ? `https://suiscan.xyz/mainnet/tx/${digest}` : '')
        ).trim();
        return {
          digest,
          suiscanUrl,
          executedProtocol: String(
            execRes?.result?.executedProtocol || swapJson?.executedProtocol || 'Sui DEX'
          ),
          estimatedOutput: Number(execRes?.result?.estimatedOutput ?? swapJson?.estimatedOutput ?? 0) || undefined,
        };
      }

      const digest = String(swapJson?.digest || swapJson?.result?.digest || '').trim();
      const suiscanUrl = String(
        swapJson?.suiscanUrl || (digest ? `https://suiscan.xyz/mainnet/tx/${digest}` : '')
      ).trim();
      return {
        digest,
        suiscanUrl,
        executedProtocol: String(swapJson?.executedProtocol || 'Sui DEX'),
        estimatedOutput: Number(swapJson?.estimatedOutput ?? 0) || undefined,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErr = err instanceof Error ? err : new Error(msg);
      if (attempt < maxAttempts - 1 && isLagErr(msg)) {
        params.onStage?.('Waiting for bridged funds to finalize on Sui…');
        await new Promise((r) => setTimeout(r, 3_500));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error('Sui DEX swap failed.');
}

/**
 * Executes a same-chain bidirectional 0-gas Stellar Layer-1 SDEX self-swap (`XLM <-> USDC`).
 */
export async function executeSameChainStellarSdexSwap(params: {
  deviceOwner: DeviceStellarOwner;
  fromSymbol: 'XLM' | 'USDC';
  toSymbol: 'XLM' | 'USDC';
  amountUi: number;
  slippageBps?: number;
  network?: 'mainnet' | 'testnet';
  onStage?: (stage: string) => void;
}): Promise<{
  txHash: string;
  explorerUrl: string;
  estimatedOut: string;
  addedTrustline: boolean;
}> {
  const baseUrl = getBackendBaseUrl();
  const network = params.network || 'mainnet';
  params.onStage?.(`Building 0-gas Stellar SDEX ${params.fromSymbol} → ${params.toSymbol} swap…`);
  const buildRes = await backendFetch(`${baseUrl}/api/stellar/vault/build-sdex-swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ownerAddress: params.deviceOwner.ownerAddress,
      fromSymbol: params.fromSymbol,
      toSymbol: params.toSymbol,
      amountUi: params.amountUi,
      slippageBps: params.slippageBps ?? 100,
      network,
    }),
  });
  const built = await buildRes.json().catch(() => ({}));
  if (!buildRes.ok || !built?.transactionXdr) {
    throw new Error(built?.message || built?.error || 'Could not build Stellar SDEX swap.');
  }
  params.onStage?.('Signing Stellar SDEX swap locally & relaying with 0 gas…');
  const signedXdr = signStellarTxOnDevice(
    params.deviceOwner.keypair,
    built.transactionXdr,
    built.networkPassphrase
  );
  const relayRes = await backendFetch(`${baseUrl}/api/stellar/vault/relay-sdex-swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signedTransactionXdr: signedXdr, network }),
  });
  const relayed = await relayRes.json().catch(() => ({}));
  if (!relayRes.ok || !relayed?.ok) {
    throw new Error(relayed?.message || relayed?.error || 'Stellar SDEX swap relay failed.');
  }
  return {
    txHash: String(relayed.txHash || ''),
    explorerUrl: String(relayed.explorerUrl || ''),
    estimatedOut: String(built.estimatedOut || ''),
    addedTrustline: Boolean(relayed.addedTrustline),
  };
}

/**
 * Post-bridge 0-gas Stellar SDEX XLM -> USDC self-conversion (used when swapping from any chain
 * into the user's own Stellar USDC account before a USDC trustline exists).
 */
export async function executeStellarSdexXlmToUsdcSelfConvert(params: {
  deviceOwner: DeviceStellarOwner;
  plan: StellarSdexXlmToUsdcPlanClient;
  network?: 'mainnet' | 'testnet';
  onStage?: (stage: string) => void;
  onStepDone?: (completedLine: string) => void;
}): Promise<{ txHash: string; explorerUrl: string; addedTrustline: boolean }> {
  const baseUrl = getBackendBaseUrl();
  const network = params.network || 'mainnet';
  params.onStage?.('Confirming bridged XLM arrival on Stellar Mainnet…');
  for (let i = 0; i < 18; i++) {
    const stRes = await backendFetch(
      `${baseUrl}/api/stellar/account-status/${encodeURIComponent(params.deviceOwner.ownerAddress)}?network=${encodeURIComponent(network)}`,
      { cache: 'no-store' }
    ).catch(() => null);
    if (stRes?.ok) {
      const st = await stRes.json().catch(() => null);
      if (st?.exists) {
        const subAfter = Number(st.subentryCount ?? 0) + (st.hasUsdcTrustline ? 0 : 1);
        const avail = Math.max(0, Number(st.nativeBalanceXlm ?? 0) - (1 + subAfter * 0.5 + 0.05));
        if (avail + 1e-6 >= params.plan.estimatedSendXlm) break;
      }
    }
    await new Promise((r) => setTimeout(r, 2_500));
  }

  params.onStage?.(
    `Adding USDC trustline & converting bridged XLM → ${params.plan.destAmountUi} USDC on Stellar SDEX (0 Gas)…`
  );
  const buildRes = await backendFetch(`${baseUrl}/api/stellar/vault/build-convert-xlm-to-usdc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ownerAddress: params.deviceOwner.ownerAddress,
      destinationAmountUsdc: params.plan.destAmountUi,
      maxSendXlm: params.plan.maxSendXlm,
      network,
    }),
  });
  const built = await buildRes.json().catch(() => ({}));
  if (!buildRes.ok || !built?.transactionXdr) {
    throw new Error(built?.message || built?.error || 'Could not build Stellar SDEX XLM->USDC convert.');
  }
  const signedXdr = signStellarTxOnDevice(
    params.deviceOwner.keypair,
    built.transactionXdr,
    built.networkPassphrase
  );
  const relayRes = await backendFetch(`${baseUrl}/api/stellar/vault/relay-convert-xlm-to-usdc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signedTransactionXdr: signedXdr, network }),
  });
  const relayed = await relayRes.json().catch(() => ({}));
  if (!relayRes.ok || !relayed?.ok) {
    throw new Error(relayed?.message || relayed?.error || 'Stellar SDEX conversion failed.');
  }
  params.onStepDone?.(
    `Converted bridged XLM → ${params.plan.destAmountUi} USDC on Stellar SDEX (0 Gas)`
  );
  return {
    txHash: String(relayed.txHash || ''),
    explorerUrl: String(relayed.explorerUrl || ''),
    addedTrustline: Boolean(relayed.addedTrustline),
  };
}

export async function requestNearIntentsQuote(params: {
  originAsset: string;
  originChain?: string;
  destinationAsset: string;
  destinationChain?: string;
  amount: string | number;
  slippageBps?: number;
  dry: boolean;
  recipient?: string;
  refundTo?: string;
  stellarOwnerAddress?: string | null;
}): Promise<NearIntentsQuoteClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.message || json?.error || 'Could not fetch NEAR Intents quote.');
  }
  return json as NearIntentsQuoteClient;
}

export function formatNearIntentsEtaLabel(
  originChain?: string | null,
  destinationChain?: string | null,
  timeEstimateSec?: number | null
): string {
  const origin = String(originChain || '').toLowerCase();
  const dest = String(destinationChain || '').toLowerCase();
  // HOT Omni Bridge Stellar legs routinely settle in 1.5–4+ min (1Click's ~42s quote estimate only covers the NEAR solver leg)
  if (origin === 'stellar' || dest === 'stellar') {
    return '~1–4 min';
  }
  const sec =
    typeof timeEstimateSec === 'number' && Number.isFinite(timeEstimateSec) && timeEstimateSec > 0
      ? Math.max(15, Math.round(timeEstimateSec))
      : 35;
  return `~${sec}s`;
}

export function formatBridgeElapsed(elapsedSec: number): string {
  const safe = Math.max(0, Math.floor(elapsedSec));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function buildNearIntentsBridgeProgressLine(params: {
  baseLabel: string;
  status?: NearIntentsStatusClient | null;
  elapsedSec: number;
  originChain?: string | null;
  destinationChain?: string | null;
  timeEstimateSec?: number | null;
  explorerIntentsUrl?: string | null;
}): string {
  const {
    baseLabel,
    status,
    elapsedSec,
    originChain,
    destinationChain,
    timeEstimateSec,
    explorerIntentsUrl,
  } = params;
  const eta = formatNearIntentsEtaLabel(originChain, destinationChain, timeEstimateSec);
  const elapsedLabel = elapsedSec >= 3 ? `${formatBridgeElapsed(elapsedSec)} elapsed` : '';
  const isStellarLeg =
    String(originChain || '').toLowerCase() === 'stellar' ||
    String(destinationChain || '').toLowerCase() === 'stellar';

  let text: string;
  if (status && !status.isTerminal && status.phaseLabel) {
    const timingParts: string[] = [];
    if (elapsedLabel) timingParts.push(elapsedLabel);
    if (isStellarLeg && status.bridgePhase === 'relaying_to_destination') {
      timingParts.push('typically 1–4 min');
    } else if (!elapsedLabel) {
      timingParts.push(eta);
    }
    text = `${status.phaseLabel}${timingParts.length > 0 ? ` (${timingParts.join(' · ')})` : ''}…`;
  } else {
    const timing = elapsedLabel ? `${elapsedLabel} · ${eta}` : eta;
    text = `${baseLabel} (${timing})…`;
  }

  const link = explorerIntentsUrl ? ` [Track live](${explorerIntentsUrl})` : '';
  return `${text}${link}`;
}

/**
 * Adaptive settlement poller for NEAR Intents 1Click swaps.
 * Polls every 3s for the first 2 min, every 5s from 2–5 min, and every 8s thereafter up to `maxWaitMs`
 * (default 10 min for Stellar / recipient deliveries so HOT Omni Bridge relayer spikes never prematurely time out).
 */
export async function pollNearIntentsSettlement(params: {
  depositAddress: string;
  depositMemo?: string | null;
  initialStatus?: NearIntentsStatusClient | null;
  maxWaitMs?: number;
  startedAtMs?: number;
  pollImmediately?: boolean;
  onStatus?: (status: NearIntentsStatusClient, elapsedSec: number) => void;
  onTick?: (elapsedSec: number, status: NearIntentsStatusClient | null) => void;
  fetchStatusFn?: (
    depositAddress: string,
    depositMemo?: string | null
  ) => Promise<NearIntentsStatusClient>;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}): Promise<NearIntentsStatusClient | null> {
  const {
    depositAddress,
    depositMemo,
    initialStatus = null,
    maxWaitMs = 600_000,
    pollImmediately = false,
    onStatus,
    onTick,
    fetchStatusFn = fetchNearIntentsStatus,
    sleepFn = (ms: number) => new Promise((r) => setTimeout(r, ms)),
    nowFn = () => Date.now(),
  } = params;

  if (initialStatus?.isTerminal) return initialStatus;

  const loopStartMs = nowFn();
  const displayStartMs =
    typeof params.startedAtMs === 'number' && Number.isFinite(params.startedAtMs)
      ? Math.min(params.startedAtMs, loopStartMs)
      : loopStartMs;

  let finalStatus: NearIntentsStatusClient | null = initialStatus;
  let firstIteration = true;

  while (true) {
    const loopElapsedMs = Math.max(0, nowFn() - loopStartMs);

    if (!firstIteration || !pollImmediately) {
      if (loopElapsedMs >= maxWaitMs) break;
      const delayMs =
        loopElapsedMs < 120_000 ? 3_000 : loopElapsedMs < 300_000 ? 5_000 : 8_000;
      const remainingMs = maxWaitMs - loopElapsedMs;
      await sleepFn(Math.min(delayMs, Math.max(500, remainingMs)));
    }
    firstIteration = false;

    const afterSleepElapsedSec = Math.max(0, Math.floor((nowFn() - displayStartMs) / 1000));
    const st = await fetchStatusFn(depositAddress, depositMemo).catch(() => null);
    if (st) {
      finalStatus = st;
      onStatus?.(st, afterSleepElapsedSec);
      onTick?.(afterSleepElapsedSec, st);
      if (st.isTerminal) break;
    } else {
      onTick?.(afterSleepElapsedSec, finalStatus);
    }

    if (nowFn() - loopStartMs >= maxWaitMs) break;
  }

  return finalStatus;
}

export async function fetchNearIntentsStatus(
  depositAddress: string,
  depositMemo?: string | null
): Promise<NearIntentsStatusClient> {
  const qs = new URLSearchParams({ depositAddress });
  if (depositMemo) qs.set('depositMemo', depositMemo);
  const res = await backendFetch(
    `${getBackendBaseUrl()}/api/near-intents/status?${qs.toString()}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.message || json?.error || 'Failed to check swap status.');
  }
  return json as NearIntentsStatusClient;
}

export async function fetchNearIntentsHistory(
  limit = 15
): Promise<NearIntentsHistoryItemClient[]> {
  const res = await backendFetch(
    `${getBackendBaseUrl()}/api/near-intents/history?limit=${encodeURIComponent(String(limit))}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.swaps)) return [];
  return json.swaps;
}

export async function submitNearIntentsDepositHash(params: {
  depositAddress: string;
  txHash: string;
  memo?: string | null;
}): Promise<NearIntentsStatusClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/deposit/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.status) {
    throw new Error(json?.message || json?.error || 'Failed to submit deposit hash.');
  }
  return json.status as NearIntentsStatusClient;
}

export function needsPasskeyGestureForStellarVaultInit(
  fundingPlan: NearIntentsFundingPlanClient,
  activeDeviceOwnerAddress: string | null | undefined,
  forcePasskey: boolean
): boolean {
  if (fundingPlan.rail !== 'stellar_memo_payment') return false;
  if (!fundingPlan.needsVaultWithdrawFirst || !fundingPlan.needsVaultInit) return false;
  const withdrawOwner = String(fundingPlan.vaultOwnerAddress || '').trim();
  if (!/^C[A-Z2-7]{55}$/.test(withdrawOwner)) return false;
  if (activeDeviceOwnerAddress && withdrawOwner === activeDeviceOwnerAddress) return false;
  return !forcePasskey;
}

/**
 * Executes the non-custodial origin-chain deposit for a live NEAR Intents swap:
 * - `sui_vault`: Autonomous BN254 Groth16 ZK Proof withdrawal within the user's Sui spending cap
 *   (0 Passkey popups, works on any domain). Falls back to Passkey ONLY when above the Sui agent
 *   spending cap, when no local ZK key is loaded, or when `forcePasskey: true` (external sends).
 * - `stellar_memo_payment`: optional 0-gas ZK Vault -> G... withdrawal + 0-gas Fee-Bump Classic Payment(+Memo)
 * - `external_deposit`: returns `awaitingExternalDeposit: true` so the user sends from an external wallet
 */
export async function executeNearIntentsFundingPlan(params: {
  fundingPlan: NearIntentsFundingPlanClient;
  passkeyPublicKey?: string | null;
  passkeyAddress?: string | null;
  forcePasskey?: boolean;
  stellarDeviceOwner?: DeviceStellarOwner | null;
  userKey?: string | null;
  onStage?: (stage: string) => void;
}): Promise<{
  awaitingExternalDeposit?: boolean;
  requiresPasskeyApproval?: boolean;
  passkeyReason?: string;
  fundedVia?: 'zk_proof' | 'passkey';
  originTxHash?: string;
  originExplorerUrl?: string;
  swapStatus?: NearIntentsStatusClient;
}> {
  const {
    fundingPlan,
    passkeyPublicKey,
    passkeyAddress,
    forcePasskey = false,
    stellarDeviceOwner,
    userKey,
    onStage,
  } = params;

  if (fundingPlan.rail === 'external_deposit') {
    return { awaitingExternalDeposit: true };
  }

  if (fundingPlan.rail === 'sui_vault') {
    const atomicTopUp = fundingPlan.atomicTopUp || null;
    if (!forcePasskey) {
      if (atomicTopUp) {
        onStage?.(
          `Swapping ~${atomicTopUp.fundingAmountUi} ${atomicTopUp.fundingSymbol} → ${fundingPlan.symbol} & funding ${fundingPlan.amountFormatted} ${fundingPlan.symbol} in 1 atomic Sui PTB…`
        );
        const topUpRes = await backendFetch(`${getBackendBaseUrl()}/api/account/zk-atomic-topup-send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipientAddress: fundingPlan.depositAddress,
            targetAsset: fundingPlan.coinType,
            targetAmountRaw: fundingPlan.amountBaseUnits,
            fundingAsset: atomicTopUp.fundingCoinType,
            slippageBps: atomicTopUp.slippageBps,
            prePlannedTopUp: atomicTopUp,
          }),
        });
        const topUpJson = await topUpRes.json().catch(() => ({}));
        const rawTopUpErr = String(topUpJson?.message || topUpJson?.error || '');

        if (!topUpRes.ok) {
          if (
            /EXCEEDS_POLICY_BUDGET|budget\s+cap|spending\s+(?:budget|cap|limit)|policy\s+expired|not\s+allowlisted/i.test(
              rawTopUpErr
            )
          ) {
            return {
              requiresPasskeyApproval: true,
              passkeyReason: rawTopUpErr,
            };
          }
          throw new Error(rawTopUpErr || 'Failed to prepare atomic Sui PTB swap & deposit.');
        }

        let digest = '';
        let suiscanUrl = '';
        if (topUpJson?.status === 'REQUIRES_CLIENT_ZK_BUNDLE' && topUpJson?.pendingZkBundle) {
          let provedBundle;
          try {
            provedBundle = await provePendingZkBundleOnDevice({
              bundle: topUpJson.pendingZkBundle,
              passkeyAddress: passkeyAddress || null,
            });
          } catch (proveErr) {
            const proveMsg = proveErr instanceof Error ? proveErr.message : String(proveErr);
            if (/NO_LOCAL_ZK_KEY/i.test(proveMsg)) {
              return {
                requiresPasskeyApproval: true,
                passkeyReason:
                  'No local Sui ZK key is loaded on this device. Approve with Passkey below to execute the atomic PTB swap & deposit.',
              };
            }
            throw proveErr;
          }
          onStage?.(
            `Broadcasting atomic Sui PTB (${atomicTopUp.fundingSymbol} → ${fundingPlan.symbol} + deposit, 0 Gas)…`
          );
          try {
            const execRes = await executePendingZkBundle(provedBundle);
            digest = String(
              execRes?.result?.digest ||
                execRes?.receipt?.transactions?.[0]?.digest ||
                ''
            ).trim();
            suiscanUrl = String(
              execRes?.result?.suiscanUrl ||
                execRes?.receipt?.transactions?.[0]?.suiscanUrl ||
                (digest ? `https://suiscan.xyz/mainnet/tx/${digest}` : '')
            ).trim();
          } catch (execErr) {
            const execMsg = execErr instanceof Error ? execErr.message : String(execErr);
            if (
              /EXCEEDS_POLICY_BUDGET|budget\s+cap|spending\s+(?:budget|cap|limit)/i.test(execMsg)
            ) {
              return {
                requiresPasskeyApproval: true,
                passkeyReason: execMsg,
              };
            }
            throw execErr;
          }
        } else {
          digest = String(
            topUpJson?.digest || topUpJson?.result?.digest || ''
          ).trim();
          suiscanUrl = String(
            topUpJson?.suiscanUrl ||
              topUpJson?.result?.suiscanUrl ||
              (digest ? `https://suiscan.xyz/mainnet/tx/${digest}` : '')
          ).trim();
        }

        if (!digest) {
          throw new Error('Could not confirm atomic Sui PTB deposit transaction digest.');
        }

        onStage?.('Notifying NEAR Intents solvers…');
        const swapStatus = await submitNearIntentsDepositHash({
          depositAddress: fundingPlan.depositAddress,
          txHash: digest,
        }).catch(() => undefined);

        return {
          originTxHash: digest,
          originExplorerUrl: suiscanUrl,
          swapStatus,
          fundedVia: 'zk_proof',
        };
      }

      onStage?.(
        `Authorizing ${fundingPlan.amountFormatted} ${fundingPlan.symbol} from your Sui vault via ZK proof…`
      );
      const zkRes = await backendFetch(`${getBackendBaseUrl()}/api/account/zk-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientAddress: fundingPlan.depositAddress,
          asset: fundingPlan.coinType,
          amountRaw: fundingPlan.amountBaseUnits,
          ...(fundingPlan.platformFeeService
            ? { platformFeeService: fundingPlan.platformFeeService }
            : {}),
        }),
      });
      const zkJson = await zkRes.json().catch(() => ({}));
      const rawErr = String(zkJson?.message || zkJson?.error || '');

      if (!zkRes.ok) {
        if (
          /EXCEEDS_POLICY_BUDGET|budget\s+cap|spending\s+(?:budget|cap|limit)|policy\s+expired|not\s+allowlisted/i.test(
            rawErr
          )
        ) {
          return {
            requiresPasskeyApproval: true,
            passkeyReason: rawErr,
          };
        }
        throw new Error(rawErr || 'Failed to prepare autonomous Sui ZK deposit.');
      }

      let digest = '';
      let suiscanUrl = '';

      if (zkJson?.status === 'REQUIRES_CLIENT_ZK_PROOF' && zkJson?.pendingZkIntent) {
        let proved: {
          intentToken: string;
          nonceHex: string;
          proofBytesHex: string;
          publicInputsBytesHex: string;
        };
        try {
          proved = await provePendingZkIntentOnDevice({
            intent: zkJson.pendingZkIntent,
            passkeyAddress: passkeyAddress || null,
          });
        } catch (proveErr) {
          const proveMsg = proveErr instanceof Error ? proveErr.message : String(proveErr);
          if (/NO_LOCAL_ZK_KEY/i.test(proveMsg)) {
            return {
              requiresPasskeyApproval: true,
              passkeyReason:
                'No local Sui ZK key is loaded on this device. Approve with Passkey below or import your .iwallet-key.json in Settings -> Security.',
            };
          }
          throw proveErr;
        }
        onStage?.(
          `Broadcasting ${fundingPlan.amountFormatted} ${fundingPlan.symbol} deposit on Sui (0 Gas)…`
        );
        try {
          const execRes = await executePendingZkIntent(proved);
          digest = String(
            execRes?.result?.digest || execRes?.receipt?.transactions?.[0]?.digest || ''
          ).trim();
          suiscanUrl = String(
            execRes?.result?.suiscanUrl ||
              execRes?.receipt?.transactions?.[0]?.suiscanUrl ||
              (digest ? `https://suiscan.xyz/mainnet/tx/${digest}` : '')
          ).trim();
        } catch (execErr) {
          const execMsg = execErr instanceof Error ? execErr.message : String(execErr);
          if (
            /EXCEEDS_POLICY_BUDGET|budget\s+cap|spending\s+(?:budget|cap|limit)/i.test(execMsg)
          ) {
            return {
              requiresPasskeyApproval: true,
              passkeyReason: execMsg,
            };
          }
          throw execErr;
        }
      } else {
        digest = String(
          zkJson?.result?.digest || zkJson?.receipt?.transactions?.[0]?.digest || ''
        ).trim();
        suiscanUrl = String(
          zkJson?.result?.suiscanUrl ||
            zkJson?.receipt?.transactions?.[0]?.suiscanUrl ||
            (digest ? `https://suiscan.xyz/mainnet/tx/${digest}` : '')
        ).trim();
      }

      if (!digest) {
        throw new Error('Could not confirm Sui ZK deposit transaction digest.');
      }

      onStage?.('Notifying NEAR Intents solvers…');
      const swapStatus = await submitNearIntentsDepositHash({
        depositAddress: fundingPlan.depositAddress,
        txHash: digest,
      }).catch(() => undefined);

      return {
        originTxHash: digest,
        originExplorerUrl: suiscanUrl,
        swapStatus,
        fundedVia: 'zk_proof',
      };
    }

    if (!passkeyPublicKey) {
      throw new Error(
        'Passkey authentication is required to sign your 0-gas Sui Mainnet swap deposit.'
      );
    }
    onStage?.(
      atomicTopUp
        ? `Preparing 1-PTB sponsored swap (${atomicTopUp.fundingSymbol} → ${fundingPlan.symbol}) & deposit…`
        : 'Preparing 0-gas Sui Mainnet deposit…'
    );
    const prepared = await prepareOwnerDirectSend({
      recipientAddress: fundingPlan.depositAddress,
      asset: fundingPlan.coinType,
      amountRaw: fundingPlan.amountBaseUnits,
      ...(atomicTopUp ? { autoTopUpFromAsset: atomicTopUp.fundingCoinType } : {}),
      ...(fundingPlan.platformFeeService
        ? { platformFeeService: fundingPlan.platformFeeService }
        : {}),
    });
    onStage?.('Confirm with your Passkey on device…');
    const passkeySignature = await signSponsoredPasskeyTransaction(
      prepared.txBytesBase64,
      passkeyPublicKey
    );
    onStage?.('Broadcasting sponsored Sui transaction…');
    const executed = await executeOwnerDirectSend({
      sendTicket: prepared.sendTicket,
      txBytesBase64: prepared.txBytesBase64,
      passkeySignature,
    });
    onStage?.('Notifying NEAR Intents solvers…');
    const swapStatus = await submitNearIntentsDepositHash({
      depositAddress: fundingPlan.depositAddress,
      txHash: executed.digest,
    }).catch(() => undefined);

    return {
      originTxHash: executed.digest,
      originExplorerUrl: executed.suiscanUrl,
      swapStatus,
      fundedVia: 'passkey',
    };
  }

  if (fundingPlan.rail === 'stellar_memo_payment') {
    let activeStellarDeviceOwner = stellarDeviceOwner || null;
    if (
      !activeStellarDeviceOwner ||
      activeStellarDeviceOwner.ownerAddress !== fundingPlan.ownerAddress
    ) {
      const recovered = await findDeviceStellarOwnerByAddress(
        fundingPlan.ownerAddress,
        userKey || undefined
      ).catch(() => null);
      if (recovered && recovered.ownerAddress === fundingPlan.ownerAddress) {
        activeStellarDeviceOwner = recovered;
      }
    }
    if (
      !activeStellarDeviceOwner ||
      activeStellarDeviceOwner.ownerAddress !== fundingPlan.ownerAddress
    ) {
      const shortExpected = `${fundingPlan.ownerAddress.slice(0, 6)}…${fundingPlan.ownerAddress.slice(-6)}`;
      const shortLocal = activeStellarDeviceOwner?.ownerAddress
        ? `${activeStellarDeviceOwner.ownerAddress.slice(0, 6)}…${activeStellarDeviceOwner.ownerAddress.slice(-6)}`
        : null;
      throw new Error(
        shortLocal
          ? `Your funded Stellar wallet (${shortExpected}) was created on another browser or domain (this browser currently holds ${shortLocal}). Export your encrypted Stellar backup in Settings -> Balances & Limits -> Stellar on that browser/domain and import it here — or switch to that origin to bridge automatically.`
          : `Your funded Stellar signing key (${shortExpected}) is not loaded in this browser yet. Import your encrypted Stellar backup in Settings -> Balances & Limits -> Stellar (or switch to the browser/domain where it was created).`
      );
    }

    if (fundingPlan.needsVaultWithdrawFirst) {
      if (!fundingPlan.vaultContractId) {
        throw new Error(
          `Insufficient ${fundingPlan.symbol} on your Stellar G... account and no Soroban ZK Vault contract is active.`
        );
      }
      const withdrawOwner = fundingPlan.vaultOwnerAddress || activeStellarDeviceOwner.ownerAddress;

      // Auto-deploy pre-funded counterfactual Stellar ZK Vault before withdrawing if not yet initialized
      let handledHopperViaClassicInit = false;
      if (fundingPlan.needsVaultInit) {
        const checkRes = await backendFetch(
          `${getBackendBaseUrl()}/api/stellar/vault/${encodeURIComponent(withdrawOwner)}?network=mainnet`,
          { cache: 'no-store' }
        ).catch(() => null);
        const liveSnap = checkRes?.ok ? await checkRes.json().catch(() => null) : null;
        if (!liveSnap?.exists) {
          if (withdrawOwner !== activeStellarDeviceOwner.ownerAddress) {
            if (!/^C[A-Z2-7]{55}$/.test(withdrawOwner)) {
              throw new Error(
                'Your Stellar Passkey Smart-Account vault needs one-time activation in Settings -> Balances & Limits -> Stellar before bridging.'
              );
            }
            const pkStatus = await getStellarPasskeyAccountApi(withdrawOwner, 'mainnet').catch(
              () => null
            );
            if (!pkStatus?.exists) {
              throw new Error(
                'Your Stellar Passkey Smart-Account vault holds pre-funded XLM on Mainnet and needs one-time activation in Settings -> Balances & Limits -> Stellar (0 gas) before bridging.'
              );
            }
            // On-chain IWalletPasskeyAccount::__check_auth strictly scopes RecoveryEd25519 to
            // add_passkey / set_paused / owner_withdraw / accept_owner — `create_vault` MUST be
            // authorized via hardware WebAuthn P-256 Passkey, which browsers require inside a
            // direct user gesture click (never silently inside a background useEffect).
            if (
              needsPasskeyGestureForStellarVaultInit(
                fundingPlan,
                activeStellarDeviceOwner.ownerAddress,
                forcePasskey
              )
            ) {
              return {
                requiresPasskeyApproval: true,
                passkeyReason:
                  'One-time Passkey approval is required to activate your pre-funded Stellar Passkey ZK Vault (0 gas) before bridging. Future transfers from this vault will run silently with 0 Passkey taps.',
              };
            }
            onStage?.(
              'Confirm with your Passkey to activate your pre-funded Stellar ZK Vault (0 Gas)…'
            );
            const localId = await getOrCreateLocalStellarZkIdentity(withdrawOwner);
            const primaryCredId =
              Array.isArray(pkStatus.credentialIdsHex) && pkStatus.credentialIdsHex.length > 0
                ? String(pkStatus.credentialIdsHex[0] || '').trim() || null
                : null;
            await executeStellarPasskeyGuardedActionApi({
              passkeyAccountId: withdrawOwner,
              ...(primaryCredId ? { credentialIdHex: primaryCredId } : {}),
              action: 'create_vault',
              payload: {
                identityHashHex: localId.identityHashHex,
                maxTxXlm: fundingPlan.initMaxTxXlm ?? 10,
                dailyCapXlm: fundingPlan.initDailyCapXlm ?? 50,
              },
              network: 'mainnet',
            });
            void backendFetch(`${getBackendBaseUrl()}/api/stellar/vault/bind-session`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ownerAddress: withdrawOwner,
                deviceOwnerAddress: activeStellarDeviceOwner.ownerAddress,
                network: 'mainnet',
              }),
            }).catch(() => {});
            await new Promise((r) => setTimeout(r, 1_500));
          } else {
            handledHopperViaClassicInit = true;
            onStage?.('Activating your pre-funded Stellar ZK Vault (0 Gas)…');
            const localId = await getOrCreateLocalStellarZkIdentity(activeStellarDeviceOwner.ownerAddress);
            const buildInitRes = await backendFetch(
              `${getBackendBaseUrl()}/api/stellar/vault/build-init`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ownerAddress: activeStellarDeviceOwner.ownerAddress,
                  identityHashHex: localId.identityHashHex,
                  maxTxXlm: fundingPlan.initMaxTxXlm ?? 10,
                  dailyCapXlm: fundingPlan.initDailyCapXlm ?? 50,
                  network: 'mainnet',
                }),
              }
            );
            const builtInit = await buildInitRes.json().catch(() => ({}));
            if (!buildInitRes.ok || !builtInit?.transactionXdr) {
              throw new Error(
                builtInit?.message ||
                  builtInit?.error ||
                  'Could not prepare Stellar ZK Vault activation for cross-chain bridge.'
              );
            }
            const signedInitXdr = signStellarTxOnDevice(
              activeStellarDeviceOwner.keypair,
              builtInit.transactionXdr,
              builtInit.networkPassphrase
            );
            const relayInitRes = await backendFetch(
              `${getBackendBaseUrl()}/api/stellar/vault/relay-fee-bump`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  signedTransactionXdr: signedInitXdr,
                  fundStarterDeposit: false,
                  network: 'mainnet',
                }),
              }
            );
            const relayInitJson = await relayInitRes.json().catch(() => ({}));
            if (!relayInitRes.ok || !relayInitJson?.ok) {
              throw new Error(
                relayInitJson?.message ||
                  relayInitJson?.error ||
                  'Stellar ZK Vault activation failed via 0-gas fee-bump.'
              );
            }
            void backendFetch(`${getBackendBaseUrl()}/api/stellar/vault/bind-session`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ownerAddress: withdrawOwner,
                deviceOwnerAddress: activeStellarDeviceOwner.ownerAddress,
                network: 'mainnet',
              }),
            }).catch(() => {});

            await new Promise((r) => setTimeout(r, 1_500));

            // Self-reimburse one-time 1.05 XLM Stellar Mainnet account activation reserve from pre-funded vault
            const adv = builtInit?.activationAdvance;
            if (adv?.relayerAddress && adv?.amountBaseUnits) {
              const xlmSacForAdv = fundingPlan.nativeTokenContractId || fundingPlan.tokenContractId;
              onStage?.(`Settling ${adv.amountXlm ?? 1.05} XLM Stellar base reserve from your vault (0 Gas)…`);
              const advProof = await proveStellarWithdrawOnDevice({
                ownerAddress: withdrawOwner,
                vaultContractId: fundingPlan.vaultContractId,
                tokenContractId: xlmSacForAdv,
                recipientAddress: String(adv.relayerAddress),
                amountBaseUnits: BigInt(String(adv.amountBaseUnits)),
                vaultVersion: 'v2',
              });
              const advRes = await backendFetch(
                `${getBackendBaseUrl()}/api/stellar/vault/execute-zk-withdraw`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    ownerAddress: withdrawOwner,
                    tokenContractId: xlmSacForAdv,
                    recipientAddress: String(adv.relayerAddress),
                    amountBaseUnits: String(adv.amountBaseUnits),
                    decimals: 7,
                    symbol: 'XLM',
                    nonceHex: advProof.nonceHex,
                    ...(advProof.validUntil !== null ? { validUntil: advProof.validUntil } : {}),
                    proofAHex: advProof.proofAHex,
                    proofBHex: advProof.proofBHex,
                    proofCHex: advProof.proofCHex,
                    network: 'mainnet',
                  }),
                }
              );
              const advJson = await advRes.json().catch(() => ({}));
              if (!advRes.ok || !advJson?.ok) {
                throw new Error(
                  advJson?.message ||
                    advJson?.error ||
                    'Could not settle Stellar account activation reserve from vault.'
                );
              }
              await new Promise((r) => setTimeout(r, 1_000));
            }
          }
        }
      }
      if (fundingPlan.needsBridgeHopperActivation && !handledHopperViaClassicInit) {
        // Live Passkey-owned (C...) or G... Stellar ZK Vault bridging out while Classic G... memo-hopper is unactivated:
        // Bootstrap G... on-ledger and immediately settle the 1.05 XLM Stellar base reserve from C_vault (0 net relayer cost).
        onStage?.('Preparing 0-gas Stellar NEAR Intents bridge hopper…');
        const hopRes = await backendFetch(
          `${getBackendBaseUrl()}/api/stellar/vault/ensure-bridge-hopper`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              deviceOwnerG: activeStellarDeviceOwner.ownerAddress,
              vaultOwnerAddress: withdrawOwner,
              network: 'mainnet',
            }),
          }
        );
        const hopJson = await hopRes.json().catch(() => ({}));
        if (!hopRes.ok || !hopJson?.ok) {
          throw new Error(
            hopJson?.message ||
              hopJson?.error ||
              'Could not prepare Stellar Mainnet bridge hopper account.'
          );
        }
        const adv = hopJson?.activationAdvance;
        if (adv?.relayerAddress && adv?.amountBaseUnits) {
          const xlmSacForAdv = fundingPlan.nativeTokenContractId || fundingPlan.tokenContractId;
          onStage?.(`Settling ${adv.amountXlm ?? 1.05} XLM Stellar base reserve from your vault (0 Gas)…`);
          const advProof = await proveStellarWithdrawOnDevice({
            ownerAddress: withdrawOwner,
            vaultContractId: fundingPlan.vaultContractId,
            tokenContractId: xlmSacForAdv,
            recipientAddress: String(adv.relayerAddress),
            amountBaseUnits: BigInt(String(adv.amountBaseUnits)),
            vaultVersion: 'v2',
          });
          const advRes = await backendFetch(
            `${getBackendBaseUrl()}/api/stellar/vault/execute-zk-withdraw`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ownerAddress: withdrawOwner,
                tokenContractId: xlmSacForAdv,
                recipientAddress: String(adv.relayerAddress),
                amountBaseUnits: String(adv.amountBaseUnits),
                decimals: 7,
                symbol: 'XLM',
                nonceHex: advProof.nonceHex,
                ...(advProof.validUntil !== null ? { validUntil: advProof.validUntil } : {}),
                proofAHex: advProof.proofAHex,
                proofBHex: advProof.proofBHex,
                proofCHex: advProof.proofCHex,
                network: 'mainnet',
              }),
            }
          );
          const advJson = await advRes.json().catch(() => ({}));
          if (!advRes.ok || !advJson?.ok) {
            throw new Error(
              advJson?.message ||
                advJson?.error ||
                'Could not settle Stellar bridge-hopper base reserve from vault.'
            );
          }
          await new Promise((r) => setTimeout(r, 1_000));
        }
      }

      // Optional tiny XLM reserve top-up from C_vault -> G_owner so Classic G_owner can add the USDC trustline
      if (
        fundingPlan.usdcTrustlineXlmTopUpBaseUnits &&
        BigInt(fundingPlan.usdcTrustlineXlmTopUpBaseUnits) > 0n &&
        fundingPlan.nativeTokenContractId
      ) {
        onStage?.('Topping up Stellar USDC trustline reserve from your vault (0 Gas)…');
        const topUpProof = await proveStellarWithdrawOnDevice({
          ownerAddress: withdrawOwner,
          vaultContractId: fundingPlan.vaultContractId,
          tokenContractId: fundingPlan.nativeTokenContractId,
          recipientAddress: activeStellarDeviceOwner.ownerAddress,
          amountBaseUnits: BigInt(fundingPlan.usdcTrustlineXlmTopUpBaseUnits),
          vaultVersion: 'v2',
        });
        const topUpRes = await backendFetch(
          `${getBackendBaseUrl()}/api/stellar/vault/execute-zk-withdraw`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ownerAddress: withdrawOwner,
              tokenContractId: fundingPlan.nativeTokenContractId,
              recipientAddress: activeStellarDeviceOwner.ownerAddress,
              amountBaseUnits: fundingPlan.usdcTrustlineXlmTopUpBaseUnits,
              decimals: 7,
              symbol: 'XLM',
              nonceHex: topUpProof.nonceHex,
              ...(topUpProof.validUntil !== null ? { validUntil: topUpProof.validUntil } : {}),
              proofAHex: topUpProof.proofAHex,
              proofBHex: topUpProof.proofBHex,
              proofCHex: topUpProof.proofCHex,
              network: 'mainnet',
            }),
          }
        );
        const topUpJson = await topUpRes.json().catch(() => ({}));
        if (!topUpRes.ok || !topUpJson?.ok) {
          throw new Error(
            topUpJson?.message ||
              topUpJson?.error ||
              'Could not top up XLM reserve for Stellar USDC trustline.'
          );
        }
        await new Promise((r) => setTimeout(r, 1_500));
      }

      // Establish Classic Stellar USDC trustline on G_owner (0 Gas Fee-Bump) before withdrawing USDC SAC
      if (fundingPlan.needsUsdcTrustlineFirst) {
        onStage?.('Enabling official Stellar USDC trustline on your account (0 Gas)…');
        const buildTrustRes = await backendFetch(
          `${getBackendBaseUrl()}/api/stellar/vault/build-usdc-trustline`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ownerAddress: activeStellarDeviceOwner.ownerAddress,
              network: 'mainnet',
            }),
          }
        );
        const builtTrust = await buildTrustRes.json().catch(() => ({}));
        if (!buildTrustRes.ok || !builtTrust?.ok) {
          throw new Error(
            builtTrust?.message ||
              builtTrust?.error ||
              'Could not prepare Stellar USDC trustline setup.'
          );
        }
        if (!builtTrust.alreadyHasTrustline && builtTrust.transactionXdr) {
          const signedTrustXdr = signStellarTxOnDevice(
            activeStellarDeviceOwner.keypair,
            builtTrust.transactionXdr,
            builtTrust.networkPassphrase
          );
          const relayTrustRes = await backendFetch(
            `${getBackendBaseUrl()}/api/stellar/vault/relay-usdc-trustline`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                signedTransactionXdr: signedTrustXdr,
                network: 'mainnet',
              }),
            }
          );
          const relayedTrust = await relayTrustRes.json().catch(() => ({}));
          if (!relayTrustRes.ok || !relayedTrust?.ok) {
            throw new Error(
              relayedTrust?.message ||
                relayedTrust?.error ||
                'Stellar USDC trustline setup failed via 0-gas fee-bump.'
            );
          }
          await new Promise((r) => setTimeout(r, 1_500));
        }
      }

      // Initialize non-native token policy (e.g. USDC) on device-owned Stellar ZK Vault if missing
      if (
        fundingPlan.needsTokenPolicyInit &&
        fundingPlan.symbol.toUpperCase() !== 'XLM' &&
        withdrawOwner === activeStellarDeviceOwner.ownerAddress
      ) {
        const neededUi = Math.max(1, Number(fundingPlan.amountFormatted || 0));
        onStage?.(`Enabling ${fundingPlan.symbol} policy on your Stellar ZK Vault (0 Gas)…`);
        const buildPolRes = await backendFetch(
          `${getBackendBaseUrl()}/api/stellar/vault/build-token-policy`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ownerAddress: activeStellarDeviceOwner.ownerAddress,
              tokenContractId: fundingPlan.tokenContractId,
              decimals: fundingPlan.decimals,
              maxTxUi: Math.max(25, Math.ceil(neededUi * 4)),
              dailyCapUi: Math.max(100, Math.ceil(neededUi * 10)),
              paused: false,
              network: 'mainnet',
            }),
          }
        );
        const builtPol = await buildPolRes.json().catch(() => ({}));
        if (buildPolRes.ok && builtPol?.transactionXdr) {
          const signedPolXdr = signStellarTxOnDevice(
            activeStellarDeviceOwner.keypair,
            builtPol.transactionXdr,
            builtPol.networkPassphrase
          );
          const relayPolRes = await backendFetch(
            `${getBackendBaseUrl()}/api/stellar/vault/relay-fee-bump`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                signedTransactionXdr: signedPolXdr,
                network: 'mainnet',
              }),
            }
          );
          const relayPolJson = await relayPolRes.json().catch(() => ({}));
          if (!relayPolRes.ok || !relayPolJson?.ok) {
            throw new Error(
              relayPolJson?.message ||
                relayPolJson?.error ||
                `Could not enable ${fundingPlan.symbol} policy on Stellar ZK Vault.`
            );
          }
          await new Promise((r) => setTimeout(r, 1_500));
        }
      }

      const withdrawAmountBaseUnits =
        fundingPlan.vaultWithdrawAmountBaseUnits || fundingPlan.amountBaseUnits;
      const withdrawAmountFormatted =
        withdrawAmountBaseUnits !== fundingPlan.amountBaseUnits
          ? (Number(withdrawAmountBaseUnits) / 10 ** fundingPlan.decimals)
              .toFixed(6)
              .replace(/\.?0+$/, '')
          : fundingPlan.amountFormatted;

      onStage?.(`Withdrawing ${withdrawAmountFormatted} ${fundingPlan.symbol} from Stellar ZK Vault (0 Gas)…`);
      const proof = await proveStellarWithdrawOnDevice({
        ownerAddress: withdrawOwner,
        vaultContractId: fundingPlan.vaultContractId,
        tokenContractId: fundingPlan.tokenContractId,
        recipientAddress: activeStellarDeviceOwner.ownerAddress,
        amountBaseUnits: BigInt(withdrawAmountBaseUnits),
        vaultVersion: 'v2',
      });
      const wdRes = await backendFetch(`${getBackendBaseUrl()}/api/stellar/vault/execute-zk-withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: withdrawOwner,
          tokenContractId: fundingPlan.tokenContractId,
          recipientAddress: activeStellarDeviceOwner.ownerAddress,
          amountBaseUnits: withdrawAmountBaseUnits,
          decimals: fundingPlan.decimals,
          symbol: fundingPlan.symbol,
          nonceHex: proof.nonceHex,
          ...(proof.validUntil !== null ? { validUntil: proof.validUntil } : {}),
          proofAHex: proof.proofAHex,
          proofBHex: proof.proofBHex,
          proofCHex: proof.proofCHex,
          network: 'mainnet',
        }),
      });
      const wdJson = await wdRes.json().catch(() => ({}));
      if (!wdRes.ok || !wdJson?.ok) {
        throw new Error(
          wdJson?.message || wdJson?.error || 'Could not withdraw swap funds from Stellar ZK Vault.'
        );
      }
      // Brief settle window so Stellar Horizon reflects newly withdrawn XLM/USDC before build-deposit
      await new Promise((r) => setTimeout(r, 1_500));
    }

    onStage?.(`Building Stellar memo deposit (Memo: ${fundingPlan.depositMemo})…`);
    const buildRes = await backendFetch(
      `${getBackendBaseUrl()}/api/near-intents/stellar/build-deposit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          depositAddress: fundingPlan.depositAddress,
          ownerAddress: activeStellarDeviceOwner.ownerAddress,
        }),
      }
    );
    const built = await buildRes.json().catch(() => ({}));
    if (!buildRes.ok || !built?.transactionXdr) {
      throw new Error(built?.message || built?.error || 'Failed to build Stellar deposit tx.');
    }

    onStage?.('Signing Stellar deposit locally & relaying with 0 gas…');
    const signedXdr = signStellarTxOnDevice(
      activeStellarDeviceOwner.keypair,
      built.transactionXdr,
      built.networkPassphrase
    );
    const relayRes = await backendFetch(
      `${getBackendBaseUrl()}/api/near-intents/stellar/relay-deposit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          depositAddress: fundingPlan.depositAddress,
          signedTransactionXdr: signedXdr,
        }),
      }
    );
    const relayed = await relayRes.json().catch(() => ({}));
    if (!relayRes.ok || !relayed?.ok) {
      throw new Error(relayed?.message || relayed?.error || 'Failed to relay Stellar deposit tx.');
    }

    return {
      originTxHash: relayed.txHash,
      originExplorerUrl: relayed.explorerUrl,
      swapStatus: relayed.swapStatus,
    };
  }

  return { awaitingExternalDeposit: true };
}

/**
 * Automates the post-bridge (or already-funded G... owner) Stellar ZK Vault lifecycle with 0 gas:
 * 1. (Optional) Polls Stellar Horizon until NEAR Intents bridge funds arrive on the user's Classic G... account.
 * 2. Deploys the user's isolated Soroban BN254 Groth16 ZK Vault (`create_vault`, 0-gas Fee-Bump) if not active yet.
 * 3. Deposits the exact required XLM/USDC SAC from Classic `G...` -> `C_sender_vault` (0-gas Fee-Bump).
 * 4. Initializes non-native token policy (for USDC SAC) if missing (0-gas Fee-Bump).
 * 5. Generates a local BN254 Groth16 ZK proof and sends from `C_sender_vault` -> destination vault address (0 gas).
 */
export async function executeStellarVaultAutoSetupAndZkSend(params: {
  deviceOwner: DeviceStellarOwner;
  vaultOwnerAddress: string;
  vaultContractId: string;
  vaultVersion?: 'v1' | 'v2';
  network: 'testnet' | 'mainnet';
  tokenContractId: string;
  symbol: string;
  decimals: number;
  depositToVaultAmountUi: number;
  depositToVaultAmountBaseUnits: string;
  transferAmountUi: number;
  transferAmountBaseUnits: string;
  finalRecipientAddress: string;
  finalRecipientDisplay: string;
  needsVaultInit: boolean;
  needsTokenPolicyInit?: boolean;
  initMaxTxXlm?: number;
  initDailyCapXlm?: number;
  convertFromXlmOnSdex?: StellarSdexXlmToUsdcPlanClient | null;
  waitForBridgeArrival?: boolean;
  onStage?: (stage: string) => void;
  onStepDone?: (completedLine: string) => void;
}): Promise<{
  vaultInitTxHash?: string;
  vaultInitExplorerUrl?: string;
  convertTxHash?: string;
  convertExplorerUrl?: string;
  vaultDepositTxHash?: string;
  vaultDepositExplorerUrl?: string;
  tokenPolicyTxHash?: string;
  zkTransferTxHash: string;
  zkTransferExplorerUrl: string;
}> {
  const {
    deviceOwner,
    vaultOwnerAddress,
    vaultContractId,
    network,
    tokenContractId,
    symbol,
    decimals,
    depositToVaultAmountUi,
    depositToVaultAmountBaseUnits,
    transferAmountUi,
    transferAmountBaseUnits,
    finalRecipientAddress,
    finalRecipientDisplay,
    needsVaultInit,
    needsTokenPolicyInit,
    initMaxTxXlm,
    initDailyCapXlm,
    convertFromXlmOnSdex,
    waitForBridgeArrival,
    onStage,
    onStepDone,
  } = params;

  const baseUrl = getBackendBaseUrl();
  const upperSym = symbol.toUpperCase();
  const bridgeArrivalSym = convertFromXlmOnSdex ? 'XLM' : upperSym;
  let vaultInitTxHash: string | undefined;
  let vaultInitExplorerUrl: string | undefined;
  let convertTxHash: string | undefined;
  let convertExplorerUrl: string | undefined;
  let vaultDepositTxHash: string | undefined;
  let vaultDepositExplorerUrl: string | undefined;
  let tokenPolicyTxHash: string | undefined;

  // 1. Wait for Horizon to reflect newly bridged funds on G_sender after NEAR Intents SUCCESS
  if (waitForBridgeArrival) {
    onStage?.(`Confirming bridged ${bridgeArrivalSym} arrival on Stellar ${network}…`);
    let arrived = false;
    for (let attempt = 0; attempt < 18; attempt++) {
      const stRes = await backendFetch(
        `${baseUrl}/api/stellar/account-status/${encodeURIComponent(deviceOwner.ownerAddress)}?network=${encodeURIComponent(network)}`,
        { cache: 'no-store' }
      ).catch(() => null);
      if (stRes?.ok) {
        const st = await stRes.json().catch(() => null);
        if (st?.exists) {
          if (convertFromXlmOnSdex) {
            const existingUsdc = Number(st.usdcBalance ?? 0);
            if (existingUsdc + 1e-6 >= convertFromXlmOnSdex.destAmountUi) {
              arrived = true;
              break;
            }
            const subAfter = Number(st.subentryCount ?? 0) + (st.hasUsdcTrustline ? 0 : 1);
            const reserveAfter = 1 + subAfter * 0.5 + 0.05;
            const availForSdex = Math.max(0, Number(st.nativeBalanceXlm ?? 0) - reserveAfter);
            if (availForSdex + 1e-6 >= convertFromXlmOnSdex.estimatedSendXlm) {
              arrived = true;
              break;
            }
          } else {
            if (depositToVaultAmountUi <= 0) {
              arrived = true;
              break;
            }
            const spendable =
              upperSym === 'XLM' ? Number(st.spendableXlm ?? 0) : Number(st.usdcBalance ?? 0);
            if (spendable + 1e-6 >= depositToVaultAmountUi) {
              arrived = true;
              break;
            }
          }
        }
      }
      await new Promise((r) => setTimeout(r, 2_500));
    }
    if (!arrived) {
      throw new Error(
        `Bridged ${bridgeArrivalSym} is still propagating on Stellar Horizon. Your funds are safe on your Stellar account — repeat "send ${transferAmountUi} ${upperSym}" in a few seconds and I will finish the vault transfer automatically without bridging again.`
      );
    }
  }

  // 2. Deploy isolated Stellar Soroban ZK Vault if not yet deployed
  if (needsVaultInit) {
    const checkRes = await backendFetch(
      `${baseUrl}/api/stellar/vault/${encodeURIComponent(vaultOwnerAddress)}?network=${encodeURIComponent(network)}`,
      { cache: 'no-store' }
    ).catch(() => null);
    const liveSnap = checkRes?.ok ? await checkRes.json().catch(() => null) : null;

    if (!liveSnap?.exists) {
      if (vaultOwnerAddress !== deviceOwner.ownerAddress) {
        throw new Error(
          'Your Stellar Passkey Smart-Account vault needs one-time initialization in Settings -> Balances & Limits -> Stellar.'
        );
      }
      onStage?.('Activating your non-custodial Stellar ZK Vault (0 Gas)…');
      const localId = await getOrCreateLocalStellarZkIdentity(deviceOwner.ownerAddress);
      const buildInitRes = await backendFetch(`${baseUrl}/api/stellar/vault/build-init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: deviceOwner.ownerAddress,
          identityHashHex: localId.identityHashHex,
          maxTxXlm: initMaxTxXlm ?? Math.max(5, Math.ceil(transferAmountUi * 2)),
          dailyCapXlm: initDailyCapXlm ?? Math.max(20, Math.ceil(transferAmountUi * 4)),
          network,
        }),
      });
      const builtInit = await buildInitRes.json().catch(() => ({}));
      if (!buildInitRes.ok || !builtInit?.transactionXdr) {
        throw new Error(
          builtInit?.message || builtInit?.error || 'Could not prepare Stellar ZK Vault activation.'
        );
      }
      const signedInitXdr = signStellarTxOnDevice(
        deviceOwner.keypair,
        builtInit.transactionXdr,
        builtInit.networkPassphrase
      );
      const relayInitRes = await backendFetch(`${baseUrl}/api/stellar/vault/relay-fee-bump`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransactionXdr: signedInitXdr,
          fundStarterDeposit: false,
          network,
        }),
      });
      const relayInitJson = await relayInitRes.json().catch(() => ({}));
      if (!relayInitRes.ok || !relayInitJson?.ok) {
        throw new Error(
          relayInitJson?.message ||
            relayInitJson?.error ||
            'Stellar ZK Vault activation failed via 0-gas fee-bump.'
        );
      }
      vaultInitTxHash = String(relayInitJson.txHash || '');
      vaultInitExplorerUrl = String(relayInitJson.explorerUrl || '');
      onStepDone?.('Activated your Stellar ZK Vault (0 Gas)');

      // Sync D1 binding so this user's @username resolves to their live Stellar ZK Vault
      void backendFetch(`${baseUrl}/api/stellar/vault/bind-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: vaultOwnerAddress,
          deviceOwnerAddress: deviceOwner.ownerAddress,
          network,
        }),
      }).catch(() => {});
    }
  }

  // 2.5 Optional 0-gas Stellar SDEX conversion: bridged XLM -> exact desired USDC (adds trustline atomically if needed)
  if (convertFromXlmOnSdex && convertFromXlmOnSdex.destAmountUi > 0) {
    let alreadyHasUsdc = false;
    const preStRes = await backendFetch(
      `${baseUrl}/api/stellar/account-status/${encodeURIComponent(deviceOwner.ownerAddress)}?network=${encodeURIComponent(network)}`,
      { cache: 'no-store' }
    ).catch(() => null);
    if (preStRes?.ok) {
      const preSt = await preStRes.json().catch(() => null);
      if (preSt?.hasUsdcTrustline && Number(preSt.usdcBalance ?? 0) + 1e-6 >= convertFromXlmOnSdex.destAmountUi) {
        alreadyHasUsdc = true;
      }
    }

    if (!alreadyHasUsdc) {
      onStage?.(
        `Converting bridged XLM → ${convertFromXlmOnSdex.destAmountUi} USDC on Stellar SDEX (0 Gas)…`
      );
      const buildConvRes = await backendFetch(
        `${baseUrl}/api/stellar/vault/build-convert-xlm-to-usdc`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            destinationAmountUsdc: convertFromXlmOnSdex.destAmountUi,
            maxSendXlm: convertFromXlmOnSdex.maxSendXlm,
            network,
          }),
        }
      );
      const builtConv = await buildConvRes.json().catch(() => ({}));
      if (!buildConvRes.ok || !builtConv?.transactionXdr) {
        throw new Error(
          builtConv?.message ||
            builtConv?.error ||
            `Could not prepare Stellar SDEX conversion from XLM to ${convertFromXlmOnSdex.destAmountUi} USDC.`
        );
      }
      const signedConvXdr = signStellarTxOnDevice(
        deviceOwner.keypair,
        builtConv.transactionXdr,
        builtConv.networkPassphrase
      );
      const relayConvRes = await backendFetch(
        `${baseUrl}/api/stellar/vault/relay-convert-xlm-to-usdc`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signedTransactionXdr: signedConvXdr,
            network,
          }),
        }
      );
      const relayConvJson = await relayConvRes.json().catch(() => ({}));
      if (!relayConvRes.ok || !relayConvJson?.ok) {
        throw new Error(
          relayConvJson?.message ||
            relayConvJson?.error ||
            'Stellar SDEX XLM → USDC conversion failed via 0-gas fee-bump.'
        );
      }
      convertTxHash = String(relayConvJson.txHash || '');
      convertExplorerUrl = String(relayConvJson.explorerUrl || '');
      onStepDone?.(
        `Converted bridged XLM → ${convertFromXlmOnSdex.destAmountUi} USDC on Stellar SDEX (0 Gas)`
      );
    }
  }

  // 3. Deposit bridged tokens from Classic G... account into isolated Soroban ZK Vault (0 Gas Fee-Bump)
  let depositBaseBig = 0n;
  try {
    depositBaseBig = BigInt(depositToVaultAmountBaseUnits || '0');
  } catch {
    depositBaseBig = 0n;
  }

  if (depositBaseBig > 0n) {
    onStage?.(`Funding your Stellar ZK Vault with ${depositToVaultAmountUi} ${upperSym} (0 Gas)…`);
    const buildDepRes = await backendFetch(`${baseUrl}/api/stellar/vault/build-deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerAddress: deviceOwner.ownerAddress,
        vaultOwnerAddress,
        tokenContractId,
        amountBaseUnits: depositBaseBig.toString(),
        network,
      }),
    });
    const builtDep = await buildDepRes.json().catch(() => ({}));
    if (!buildDepRes.ok || !builtDep?.transactionXdr) {
      throw new Error(
        builtDep?.message || builtDep?.error || `Could not build ${upperSym} Stellar vault deposit.`
      );
    }
    const signedDepXdr = signStellarTxOnDevice(
      deviceOwner.keypair,
      builtDep.transactionXdr,
      builtDep.networkPassphrase
    );
    const relayDepRes = await backendFetch(`${baseUrl}/api/stellar/vault/relay-fee-bump`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        signedTransactionXdr: signedDepXdr,
        vaultOwnerAddress,
        network,
      }),
    });
    const relayDepJson = await relayDepRes.json().catch(() => ({}));
    if (!relayDepRes.ok || !relayDepJson?.ok) {
      throw new Error(
        relayDepJson?.message ||
          relayDepJson?.error ||
          `Could not deposit ${upperSym} into your Stellar ZK Vault.`
      );
    }
    vaultDepositTxHash = String(relayDepJson.txHash || '');
    vaultDepositExplorerUrl = String(relayDepJson.explorerUrl || '');
    onStepDone?.(`Funded your Stellar ZK Vault with ${depositToVaultAmountUi} ${upperSym} (0 Gas)`);
  }

  // 4. Initialize token policy if transferring a non-native SAC (e.g. USDC) for the first time
  if (needsTokenPolicyInit && upperSym !== 'XLM' && vaultOwnerAddress === deviceOwner.ownerAddress) {
    onStage?.(`Setting ${upperSym} policy on your Stellar ZK Vault (0 Gas)…`);
    const buildPolRes = await backendFetch(`${baseUrl}/api/stellar/vault/build-token-policy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerAddress: deviceOwner.ownerAddress,
        tokenContractId,
        decimals,
        maxTxUi: Math.max(5, Math.ceil(transferAmountUi * 2)),
        dailyCapUi: Math.max(25, Math.ceil(transferAmountUi * 4)),
        paused: false,
        network,
      }),
    });
    const builtPol = await buildPolRes.json().catch(() => ({}));
    if (buildPolRes.ok && builtPol?.transactionXdr) {
      const signedPolXdr = signStellarTxOnDevice(
        deviceOwner.keypair,
        builtPol.transactionXdr,
        builtPol.networkPassphrase
      );
      const relayPolRes = await backendFetch(`${baseUrl}/api/stellar/vault/relay-fee-bump`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransactionXdr: signedPolXdr,
          network,
        }),
      });
      const relayPolJson = await relayPolRes.json().catch(() => ({}));
      if (relayPolRes.ok && relayPolJson?.txHash) {
        tokenPolicyTxHash = String(relayPolJson.txHash);
      }
    }
  }

  // 5. Generate BN254 Groth16 ZK proof locally and send from C_sender_vault -> destination vault (0 Gas)
  onStage?.(
    `Generating BN254 Groth16 ZK proof & sending ${transferAmountUi} ${upperSym} to ${finalRecipientDisplay} (0 Gas)…`
  );
  const resolvedVaultVersion: 'v1' | 'v2' =
    params.vaultVersion || (network === 'mainnet' ? 'v2' : 'v1');
  const proof = await proveStellarWithdrawOnDevice({
    ownerAddress: vaultOwnerAddress,
    vaultContractId,
    tokenContractId,
    recipientAddress: finalRecipientAddress,
    amountBaseUnits: BigInt(transferAmountBaseUnits),
    vaultVersion: resolvedVaultVersion,
  });

  const zkRes = await backendFetch(`${baseUrl}/api/stellar/vault/execute-zk-withdraw`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ownerAddress: vaultOwnerAddress,
      tokenContractId,
      recipientAddress: finalRecipientAddress,
      amountBaseUnits: transferAmountBaseUnits,
      decimals,
      symbol: upperSym,
      nonceHex: proof.nonceHex,
      ...(proof.validUntil !== null ? { validUntil: proof.validUntil } : {}),
      proofAHex: proof.proofAHex,
      proofBHex: proof.proofBHex,
      proofCHex: proof.proofCHex,
      network,
    }),
  });
  const zkJson = await zkRes.json().catch(() => ({}));
  if (!zkRes.ok || !zkJson?.ok) {
    throw new Error(
      zkJson?.message || zkJson?.error || `Stellar BN254 Groth16 transfer of ${upperSym} rejected.`
    );
  }

  onStepDone?.(`Sent ${transferAmountUi} ${upperSym} to ${finalRecipientDisplay} (0 Gas)`);

  return {
    ...(vaultInitTxHash ? { vaultInitTxHash, vaultInitExplorerUrl } : {}),
    ...(convertTxHash ? { convertTxHash, convertExplorerUrl } : {}),
    ...(vaultDepositTxHash ? { vaultDepositTxHash, vaultDepositExplorerUrl } : {}),
    ...(tokenPolicyTxHash ? { tokenPolicyTxHash } : {}),
    zkTransferTxHash: String(zkJson.txHash || ''),
    zkTransferExplorerUrl: String(zkJson.explorerUrl || ''),
  };
}

/**
 * Automates the post-bridge Sui conversion (if desired asset differs from bridged USDC/SUI)
 * and final 0-gas BN254 Groth16 ZK delivery on Sui Mainnet after NEAR Intents settlement:
 * 1. Waits briefly for Sui RPC finality of the bridged asset on the user's `IIdentityV2` vault.
 * 2. If `needsSuiDexSwap`, swaps bridged USDC -> desired Sui asset (DEEP, WAL, CETUS, etc.) via
 *    Sui DEX aggregators using a local BN254 Groth16 proof (0 Passkey, 0 Gas).
 * 3. Sends the exact desired asset & amount from the user's Sui vault to `finalRecipientAddress`
 *    via local BN254 Groth16 proof (0 Passkey, 0 Gas).
 */
export async function executePostBridgeSuiSend(params: {
  postBridge: NearIntentsPostBridgeSuiSendClient;
  passkeyAddress?: string | null;
  onStage?: (stage: string) => void;
  onStepDone?: (completedLine: string) => void;
}): Promise<{
  swapTxDigest?: string;
  swapExplorerUrl?: string;
  swapProtocol?: string;
  transferTxDigest: string;
  transferExplorerUrl: string;
}> {
  const { postBridge, passkeyAddress, onStage, onStepDone } = params;
  const baseUrl = getBackendBaseUrl();

  const waitMs = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const isIndexingLagError = (msg: string) =>
    /INSUFFICIENT_IWALLET_BALANCE|insufficient\s+.*balance|does\s+not\s+hold\s+enough|no\s+.*balance|object\s+not\s+found/i.test(
      msg
    );

  // Brief settle window so Sui fullnode indexes the NEAR Intents solver's incoming coin object
  onStage?.(`Confirming bridged ${postBridge.bridgedSymbol} arrival on Sui…`);
  await waitMs(3_000);

  let swapTxDigest: string | undefined;
  let swapExplorerUrl: string | undefined;
  let swapProtocol: string | undefined;

  // Step 1 (Optional): Convert bridged Sui token (USDC) -> desired Sui DEX token (e.g. DEEP, WAL)
  if (postBridge.needsSuiDexSwap) {
    onStage?.(
      `Converting bridged ${postBridge.bridgedAmountUi} ${postBridge.bridgedSymbol} → ${postBridge.desiredSymbol} on Sui DEX (0 Gas)…`
    );

    let lastSwapErr: Error | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const swapRes = await backendFetch(`${baseUrl}/api/account/zk-spot-swap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fromAsset: postBridge.bridgedCoinType,
            toAsset: postBridge.desiredAsset,
            amount: postBridge.bridgedAmountUi,
            slippageBps: 150,
          }),
        });
        const swapJson = await swapRes.json().catch(() => ({}));
        if (!swapRes.ok) {
          throw new Error(
            swapJson?.message || swapJson?.error || `Failed to swap into ${postBridge.desiredSymbol} on Sui DEX.`
          );
        }

        if (swapJson?.status === 'REQUIRES_CLIENT_ZK_PROOF' && swapJson?.pendingZkIntent) {
          const proved = await provePendingZkIntentOnDevice({
            intent: swapJson.pendingZkIntent,
            passkeyAddress: passkeyAddress || null,
          });
          const execRes = await executePendingZkIntent(proved);
          swapTxDigest = String(
            execRes?.result?.digest || execRes?.receipt?.transactions?.[0]?.digest || ''
          ).trim();
          swapExplorerUrl = String(
            execRes?.result?.suiscanUrl ||
              execRes?.receipt?.transactions?.[0]?.suiscanUrl ||
              (swapTxDigest ? `https://suiscan.xyz/mainnet/tx/${swapTxDigest}` : '')
          ).trim();
          swapProtocol = String(
            execRes?.result?.executedProtocol || swapJson?.executedProtocol || 'Sui DEX'
          );
        } else {
          swapTxDigest = String(swapJson?.digest || swapJson?.result?.digest || '').trim();
          swapExplorerUrl = String(
            swapJson?.suiscanUrl ||
              (swapTxDigest ? `https://suiscan.xyz/mainnet/tx/${swapTxDigest}` : '')
          ).trim();
          swapProtocol = String(swapJson?.executedProtocol || 'Sui DEX');
        }
        lastSwapErr = null;
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastSwapErr = err instanceof Error ? err : new Error(msg);
        if (attempt < 4 && isIndexingLagError(msg)) {
          onStage?.(`Waiting for bridged ${postBridge.bridgedSymbol} finality on Sui…`);
          await waitMs(3_500);
          continue;
        }
        throw lastSwapErr;
      }
    }
    if (lastSwapErr) throw lastSwapErr;

    onStepDone?.(
      `Converted bridged ${postBridge.bridgedSymbol} → ${postBridge.desiredSymbol} on Sui DEX (0 Gas)`
    );
    if (postBridge.skipFinalTransfer) {
      return {
        ...(swapTxDigest ? { swapTxDigest, swapExplorerUrl, swapProtocol } : {}),
        transferTxDigest: swapTxDigest || '',
        transferExplorerUrl: swapExplorerUrl || '',
      };
    }
    await waitMs(2_000);
  }

  if (postBridge.skipFinalTransfer) {
    return {
      transferTxDigest: '',
      transferExplorerUrl: '',
    };
  }

  // Step 2: Deliver exact desired asset & amount to destination address via BN254 Groth16 ZK proof (0 Gas)
  onStage?.(
    `Sending ${postBridge.transferAmountUi} ${postBridge.desiredSymbol} to ${postBridge.finalRecipientDisplay} on Sui (0 Gas)…`
  );

  let transferTxDigest = '';
  let transferExplorerUrl = '';
  let lastSendErr: Error | null = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const sendRes = await backendFetch(`${baseUrl}/api/account/zk-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientAddress: postBridge.finalRecipientAddress,
          asset: postBridge.desiredAsset,
          amount: postBridge.transferAmountUi,
          ...(postBridge.transferAmountRaw ? { amountRaw: postBridge.transferAmountRaw } : {}),
        }),
      });
      const sendJson = await sendRes.json().catch(() => ({}));
      if (!sendRes.ok) {
        throw new Error(
          sendJson?.message || sendJson?.error || `Failed to send ${postBridge.desiredSymbol} on Sui.`
        );
      }

      if (sendJson?.status === 'REQUIRES_CLIENT_ZK_PROOF' && sendJson?.pendingZkIntent) {
        const proved = await provePendingZkIntentOnDevice({
          intent: sendJson.pendingZkIntent,
          passkeyAddress: passkeyAddress || null,
        });
        const execRes = await executePendingZkIntent(proved);
        transferTxDigest = String(
          execRes?.result?.digest || execRes?.receipt?.transactions?.[0]?.digest || ''
        ).trim();
        transferExplorerUrl = String(
          execRes?.result?.suiscanUrl ||
            execRes?.receipt?.transactions?.[0]?.suiscanUrl ||
            (transferTxDigest ? `https://suiscan.xyz/mainnet/tx/${transferTxDigest}` : '')
        ).trim();
      } else {
        transferTxDigest = String(
          sendJson?.result?.digest || sendJson?.receipt?.transactions?.[0]?.digest || ''
        ).trim();
        transferExplorerUrl = String(
          sendJson?.result?.suiscanUrl ||
            sendJson?.receipt?.transactions?.[0]?.suiscanUrl ||
            (transferTxDigest ? `https://suiscan.xyz/mainnet/tx/${transferTxDigest}` : '')
        ).trim();
      }
      lastSendErr = null;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastSendErr = err instanceof Error ? err : new Error(msg);
      if (attempt < 4 && isIndexingLagError(msg)) {
        onStage?.(`Waiting for ${postBridge.desiredSymbol} finality on Sui…`);
        await waitMs(3_500);
        continue;
      }
      throw lastSendErr;
    }
  }
  if (lastSendErr) throw lastSendErr;

  onStepDone?.(
    `Sent ${postBridge.transferAmountUi} ${postBridge.desiredSymbol} to ${postBridge.finalRecipientDisplay} on Sui (0 Gas)`
  );

  return {
    ...(swapTxDigest ? { swapTxDigest, swapExplorerUrl, swapProtocol } : {}),
    transferTxDigest,
    transferExplorerUrl,
  };
}

const PERSISTED_POST_BRIDGE_PREFIX = 'iwallet:pending_post_bridge:v1:';
const PERSISTED_POST_BRIDGE_TTL_MS = 24 * 60 * 60 * 1000;

export interface PersistedPostBridgeDelivery {
  swap: Record<string, any>;
  originTxHash: string;
  originExplorerUrl?: string;
  fundedVia?: 'zk_proof' | 'passkey';
  conversationId?: string;
  chatMessageId?: string | null;
  savedAtMs: number;
}

export function savePersistedPostBridgeDelivery(
  userKey: string,
  payload: Omit<PersistedPostBridgeDelivery, 'savedAtMs'>
): void {
  if (typeof window === 'undefined' || !userKey.trim() || !payload.originTxHash) return;
  try {
    const key = `${PERSISTED_POST_BRIDGE_PREFIX}${userKey.trim().toLowerCase()}`;
    window.localStorage.setItem(
      key,
      JSON.stringify({ ...payload, savedAtMs: Date.now() } satisfies PersistedPostBridgeDelivery)
    );
  } catch {
    // non-fatal storage quota/privacy error
  }
}

export function loadPersistedPostBridgeDelivery(
  userKey: string
): PersistedPostBridgeDelivery | null {
  if (typeof window === 'undefined' || !userKey.trim()) return null;
  const key = `${PERSISTED_POST_BRIDGE_PREFIX}${userKey.trim().toLowerCase()}`;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedPostBridgeDelivery;
    if (
      !parsed?.originTxHash ||
      !parsed?.swap ||
      !parsed?.savedAtMs ||
      Date.now() - parsed.savedAtMs > PERSISTED_POST_BRIDGE_TTL_MS
    ) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPersistedPostBridgeDelivery(userKey: string): void {
  if (typeof window === 'undefined' || !userKey.trim()) return;
  try {
    window.localStorage.removeItem(`${PERSISTED_POST_BRIDGE_PREFIX}${userKey.trim().toLowerCase()}`);
  } catch {
    // ignore
  }
}
