import {
  Transaction,
  type TransactionObjectArgument,
} from '@mysten/sui/transactions';
import {
  AggregatorClient,
  BLUEFIN,
  Env,
  FLOWXV2,
  FLOWXV3,
  type RouterDataV3,
} from '@cetusprotocol/aggregator-sdk';
import {
  Aftermath,
  type RouterCompleteTradeRoute,
  type RouterProtocolName,
} from 'aftermath-ts-sdk';
import {
  Config as Bluefin7kConfig,
  DEFAULT_SOURCES,
  buildTx as buildSevenKTx,
  getQuote as getSevenKQuote,
  isBluefinXRouting,
  isSuiTransaction,
  type QuoteResponse as SevenKQuoteResponse,
  type SourceDex,
} from '@bluefin-exchange/bluefin7k-aggregator-sdk';
import { gasStationAddress } from '../gas-station/gas-station.service.js';
import {
  getSuiGrpcClientForNetwork,
  normalizeMoveCoinType,
  type SuiNetworkName,
} from '../wallet/token-registry.service.js';

export type AggregatorVenueId =
  | 'cetus_aggregator'
  | 'aftermath_router'
  | 'sevenk_aggregator'
  | 'bluefin_spot'
  | 'flowx';

export type VenueBackingAdapter =
  | 'cetus_sdk_v3'
  | 'aftermath_sdk'
  | 'bluefin7k_sdk'
  | 'bluefin_clmm_via_aftermath'
  | 'bluefin_clmm_via_cetus'
  | 'flowx_via_cetus'
  | 'flowx_via_aftermath';

export type VenueSdkPayload =
  | {
      kind: 'cetus';
      network: SuiNetworkName;
      routerData: RouterDataV3;
    }
  | {
      kind: 'aftermath';
      network: SuiNetworkName;
      completeRoute: RouterCompleteTradeRoute;
    }
  | {
      kind: 'sevenk';
      network: 'mainnet';
      quoteResponse: SevenKQuoteResponse;
    };

export interface AggregatorVenueQuoteResult {
  protocol: AggregatorVenueId;
  backingAdapter: VenueBackingAdapter;
  network: SuiNetworkName;
  estimatedOutputBase: bigint;
  priceImpactBps: number;
  feeBps: number;
  routePath: string[];
  subProtocols: string[];
  quoteId?: string;
  sdkPayload: VenueSdkPayload;
}

export interface AggregatorQuoteRequest {
  fromCoinType: string;
  toCoinType: string;
  amountBase: bigint;
  slippageBps: number;
  network: SuiNetworkName;
  timeoutMs?: number;
}

export interface AppendVenueSwapParams {
  tx: Transaction;
  inputCoin: TransactionObjectArgument;
  sdkPayload: VenueSdkPayload;
  slippageBps: number;
  walletAddress: string;
}

export interface AppendVenueSwapResult {
  tx: Transaction;
  outputCoin: TransactionObjectArgument;
}

/**
 * Normalizes a Move coinType for Sui DEX aggregators:
 * - Native SUI uses short canonical `0x2::sui::SUI` (universally expected by Cetus, Aftermath, 7K, Bluefin)
 * - Other Move coinTypes use 64-char padded 0x package address (`0x<64hex>::mod::STRUCT`)
 */
export function toAggregatorCoinType(coinType: string): string {
  const trimmed = String(coinType || '').trim();
  if (/^0x0*2::sui::SUI$/i.test(trimmed)) {
    return '0x2::sui::SUI';
  }
  return normalizeMoveCoinType(trimmed);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function extractSymbolFromCoinType(coinType: string): string {
  const parts = String(coinType || '').split('::');
  return parts[2] || coinType;
}

// ---------------------------------------------------------------------------
// Lazy, Cached SDK Clients
// ---------------------------------------------------------------------------

const cetusClients = new Map<SuiNetworkName, AggregatorClient>();
const aftermathClients = new Map<SuiNetworkName, Promise<Aftermath>>();
let bluefin7kConfigured = false;

export function getCetusAggregatorClient(network: SuiNetworkName): AggregatorClient {
  const existing = cetusClients.get(network);
  if (existing) return existing;
  const client = new AggregatorClient({
    env: network === 'mainnet' ? Env.Mainnet : Env.Testnet,
    // `@cetusprotocol/aggregator-sdk` bundles `@mysten/sui@2.31.2` types while backend uses `2.36.0`;
    // runtime `SuiGrpcClient` interface is identical.
    client: getSuiGrpcClientForNetwork(network) as any,
    signer: gasStationAddress,
    ...(process.env.CETUS_AGGREGATOR_API_KEY
      ? { apiKey: process.env.CETUS_AGGREGATOR_API_KEY.trim() }
      : {}),
    ...(process.env.CETUS_PARTNER_ID ? { partner: process.env.CETUS_PARTNER_ID.trim() } : {}),
  });
  cetusClients.set(network, client);
  return client;
}

export async function getAftermathClient(network: SuiNetworkName): Promise<Aftermath> {
  const existing = aftermathClients.get(network);
  if (existing) return existing;
  const promise = Aftermath.create({
    network: network === 'mainnet' ? 'MAINNET' : 'TESTNET',
  }).catch((err) => {
    aftermathClients.delete(network);
    throw err;
  });
  aftermathClients.set(network, promise);
  return promise;
}

export function ensureBluefin7kConfigured(): void {
  if (bluefin7kConfigured) return;
  try {
    Bluefin7kConfig.setSuiClient(getSuiGrpcClientForNetwork('mainnet'));
    if (process.env.SEVENK_API_KEY?.trim()) {
      Bluefin7kConfig.setApiKey(process.env.SEVENK_API_KEY.trim());
    }
    if (process.env.BLUEFIN_AGGREGATOR_API_KEY?.trim()) {
      Bluefin7kConfig.setBluefinAggregatorApiKey(process.env.BLUEFIN_AGGREGATOR_API_KEY.trim());
    }
    if (process.env.BLUEFINX_API_KEY?.trim()) {
      Bluefin7kConfig.setBluefinXApiKey(process.env.BLUEFINX_API_KEY.trim());
    }
    if (process.env.BLUEFIN_AGGREGATOR_BASE_URL?.trim()) {
      Bluefin7kConfig.setBaseUrl(process.env.BLUEFIN_AGGREGATOR_BASE_URL.trim());
    }
  } finally {
    bluefin7kConfigured = true;
  }
}

// ---------------------------------------------------------------------------
// 1. Cetus Aggregator V3 (Mainnet + Testnet)
// ---------------------------------------------------------------------------

export async function quoteCetusAggregator(
  req: AggregatorQuoteRequest & {
    providers?: string[];
    asProtocol?: AggregatorVenueId;
    backingAdapter?: VenueBackingAdapter;
  }
): Promise<AggregatorVenueQuoteResult | null> {
  const timeoutMs = req.timeoutMs ?? 4500;
  const from = toAggregatorCoinType(req.fromCoinType);
  const target = toAggregatorCoinType(req.toCoinType);
  const client = getCetusAggregatorClient(req.network);

  const routerData = await withTimeout(
    client.findRouters({
      from,
      target,
      amount: req.amountBase.toString(),
      byAmountIn: true,
      slippage: Math.max(0.0005, Math.min(0.5, req.slippageBps / 10_000)),
      ...(req.providers && req.providers.length > 0 ? { providers: req.providers } : {}),
    }),
    timeoutMs,
    'Cetus Aggregator quote'
  );

  if (!routerData || routerData.insufficientLiquidity || routerData.error) {
    return null;
  }

  const outBase = BigInt(routerData.amountOut?.toString() || '0');
  if (outBase <= 0n) return null;

  const paths = Array.isArray(routerData.paths) ? routerData.paths : [];
  const subProtocols = Array.from(
    new Set(paths.map((p) => String(p.provider || '').trim()).filter(Boolean))
  );
  const routePath =
    paths.length > 0
      ? paths.map(
          (p) =>
            `${p.provider}:${extractSymbolFromCoinType(p.from)}->${extractSymbolFromCoinType(p.target)}`
        )
      : [`cetus:${extractSymbolFromCoinType(from)}->${extractSymbolFromCoinType(target)}`];

  const avgFeeRate =
    paths.length > 0
      ? paths.reduce((sum, p) => sum + (Number.isFinite(Number(p.feeRate)) ? Number(p.feeRate) : 0), 0) /
        paths.length
      : 0.0025;
  const feeBps = Math.max(0, Math.round(avgFeeRate * 10_000));
  const deviation = Number(routerData.deviationRatio ?? 0);
  const priceImpactBps =
    Number.isFinite(deviation) && deviation > 0 ? Math.min(5000, Math.round(deviation * 10_000)) : 0;

  return {
    protocol: req.asProtocol || 'cetus_aggregator',
    backingAdapter: req.backingAdapter || 'cetus_sdk_v3',
    network: req.network,
    estimatedOutputBase: outBase,
    priceImpactBps,
    feeBps,
    routePath,
    subProtocols,
    quoteId: routerData.quoteID,
    sdkPayload: {
      kind: 'cetus',
      network: req.network,
      routerData,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Aftermath Router (Mainnet + Testnet)
// ---------------------------------------------------------------------------

export async function quoteAftermathRouter(
  req: AggregatorQuoteRequest & {
    protocolWhitelist?: RouterProtocolName[];
    asProtocol?: AggregatorVenueId;
    backingAdapter?: VenueBackingAdapter;
  }
): Promise<AggregatorVenueQuoteResult | null> {
  const timeoutMs = req.timeoutMs ?? 5000;
  const coinInType = toAggregatorCoinType(req.fromCoinType);
  const coinOutType = toAggregatorCoinType(req.toCoinType);

  const af = await withTimeout(getAftermathClient(req.network), timeoutMs, 'Aftermath bootstrap');
  const router = af.Router();
  const completeRoute = await withTimeout(
    router.getCompleteTradeRouteGivenAmountIn({
      coinInType,
      coinOutType,
      coinInAmount: req.amountBase,
      ...(req.protocolWhitelist && req.protocolWhitelist.length > 0
        ? { protocolWhitelist: req.protocolWhitelist }
        : {}),
    }),
    timeoutMs,
    'Aftermath Router quote'
  );

  const outBase = BigInt(completeRoute?.coinOut?.amount?.toString() || '0');
  if (outBase <= 0n) return null;

  const subProtocols = Array.from(
    new Set(
      (completeRoute.routes || [])
        .flatMap((r) => (r.paths || []).map((p) => String(p.protocolName || '').trim()))
        .filter(Boolean)
    )
  );
  const routePath = (completeRoute.routes || []).flatMap((r) =>
    (r.paths || []).map(
      (p) =>
        `${p.protocolName}:${extractSymbolFromCoinType(p.coinIn.type)}->${extractSymbolFromCoinType(p.coinOut.type)}`
    )
  );
  const feePct = Number(completeRoute.netTradeFeePercentage ?? 0);
  const feeBps = Number.isFinite(feePct) && feePct >= 0 ? Math.round(feePct * 10_000) : 25;

  return {
    protocol: req.asProtocol || 'aftermath_router',
    backingAdapter: req.backingAdapter || 'aftermath_sdk',
    network: req.network,
    estimatedOutputBase: outBase,
    priceImpactBps: 0,
    feeBps,
    routePath:
      routePath.length > 0
        ? routePath
        : [`Aftermath:${extractSymbolFromCoinType(coinInType)}->${extractSymbolFromCoinType(coinOutType)}`],
    subProtocols,
    sdkPayload: {
      kind: 'aftermath',
      network: req.network,
      completeRoute,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. 7K Meta-Aggregator (`@bluefin-exchange/bluefin7k-aggregator-sdk`)
// ---------------------------------------------------------------------------

/** Composable PTB sources for 7K (excludes bluefinx V1 last-look sponsorship which cannot nest inside IIdentityV2 ZK PTB). */
const SEVENK_COMPOSABLE_SOURCES: SourceDex[] = DEFAULT_SOURCES.filter((s) => s !== 'bluefinx');

export async function quoteSevenKAggregator(
  req: AggregatorQuoteRequest & {
    sources?: SourceDex[];
    asProtocol?: AggregatorVenueId;
  }
): Promise<AggregatorVenueQuoteResult | null> {
  if (req.network !== 'mainnet') {
    return null;
  }
  ensureBluefin7kConfigured();
  const timeoutMs = req.timeoutMs ?? 4500;
  const tokenIn = toAggregatorCoinType(req.fromCoinType);
  const tokenOut = toAggregatorCoinType(req.toCoinType);
  const sources =
    req.sources && req.sources.length > 0
      ? req.sources.filter((s) => s !== 'bluefinx')
      : SEVENK_COMPOSABLE_SOURCES;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let quoteResponse: SevenKQuoteResponse;
  try {
    quoteResponse = await getSevenKQuote(
      {
        tokenIn,
        tokenOut,
        amountIn: req.amountBase.toString(),
        sources,
        isSponsored: true,
      },
      { signal: controller.signal }
    );
  } finally {
    clearTimeout(timer);
  }

  if (!quoteResponse || isBluefinXRouting(quoteResponse)) {
    return null;
  }

  const outBase = BigInt(String(quoteResponse.returnAmountWithDecimal || '0'));
  if (outBase <= 0n) return null;

  const swaps = Array.isArray(quoteResponse.swaps) ? quoteResponse.swaps : [];
  const routes = Array.isArray(quoteResponse.routes) ? quoteResponse.routes : [];
  const subProtocols = Array.from(
    new Set(
      routes
        .flatMap((r) => (r.hops || []).map((h) => String(h.pool?.type || '').trim()))
        .filter(Boolean)
    )
  );
  const routePath =
    routes.length > 0
      ? routes.flatMap((r) =>
          (r.hops || []).map(
            (h) =>
              `${h.pool?.type || '7k'}:${extractSymbolFromCoinType(h.tokenIn)}->${extractSymbolFromCoinType(h.tokenOut)}`
          )
        )
      : swaps.map(
          (s) =>
            `7k:${extractSymbolFromCoinType(s.assetIn)}->${extractSymbolFromCoinType(s.assetOut)}`
        );

  const rawImpact = Number(quoteResponse.priceImpact ?? 0);
  const priceImpactBps = Number.isFinite(rawImpact)
    ? Math.min(5000, Math.round(Math.abs(rawImpact) * (Math.abs(rawImpact) <= 1 ? 10_000 : 100)))
    : 0;

  return {
    protocol: req.asProtocol || 'sevenk_aggregator',
    backingAdapter: 'bluefin7k_sdk',
    network: 'mainnet',
    estimatedOutputBase: outBase,
    priceImpactBps,
    feeBps: 0,
    routePath:
      routePath.length > 0
        ? routePath
        : [`7k:${extractSymbolFromCoinType(tokenIn)}->${extractSymbolFromCoinType(tokenOut)}`],
    subProtocols,
    sdkPayload: {
      kind: 'sevenk',
      network: 'mainnet',
      quoteResponse,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Bluefin Spot CLMM (Primary: Bluefin7K SDK `sources: ['bluefin']`,
//    Resilient On-Chain Bluefin CLMM Fallback via Aftermath/Cetus Bluefin-only routing)
// ---------------------------------------------------------------------------

export async function quoteBluefinSpot(
  req: AggregatorQuoteRequest
): Promise<AggregatorVenueQuoteResult | null> {
  if (req.network !== 'mainnet') {
    return null;
  }

  // Primary: direct Bluefin7K SDK targeting Bluefin Spot CLMM
  try {
    const direct = await quoteSevenKAggregator({
      ...req,
      sources: ['bluefin'],
      asProtocol: 'bluefin_spot',
      timeoutMs: Math.min(req.timeoutMs ?? 4000, 3500),
    });
    if (direct && direct.estimatedOutputBase > 0n) {
      return direct;
    }
  } catch {
    // Fall back to direct on-chain Bluefin Spot CLMM pool routing via Aftermath/Cetus SDKs
  }

  // Fallback: direct on-chain Bluefin Spot CLMM pools (whitelisted strictly to Bluefin pools)
  const [afRes, cetusRes] = await Promise.allSettled([
    quoteAftermathRouter({
      ...req,
      protocolWhitelist: ['Bluefin'],
      asProtocol: 'bluefin_spot',
      backingAdapter: 'bluefin_clmm_via_aftermath',
      timeoutMs: req.timeoutMs ?? 4500,
    }),
    quoteCetusAggregator({
      ...req,
      providers: [BLUEFIN],
      asProtocol: 'bluefin_spot',
      backingAdapter: 'bluefin_clmm_via_cetus',
      timeoutMs: req.timeoutMs ?? 4500,
    }),
  ]);

  const candidates: AggregatorVenueQuoteResult[] = [];
  if (afRes.status === 'fulfilled' && afRes.value) candidates.push(afRes.value);
  if (cetusRes.status === 'fulfilled' && cetusRes.value) candidates.push(cetusRes.value);
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => (b.estimatedOutputBase > a.estimatedOutputBase ? 1 : -1));
  return candidates[0]!;
}

// ---------------------------------------------------------------------------
// 5. FlowX (Legacy/optional explicit override routed strictly through FlowX pools)
// ---------------------------------------------------------------------------

export async function quoteFlowXSpot(
  req: AggregatorQuoteRequest
): Promise<AggregatorVenueQuoteResult | null> {
  if (req.network !== 'mainnet') return null;
  const [cetusRes, afRes] = await Promise.allSettled([
    quoteCetusAggregator({
      ...req,
      providers: [FLOWXV2, FLOWXV3],
      asProtocol: 'flowx',
      backingAdapter: 'flowx_via_cetus',
      timeoutMs: req.timeoutMs ?? 4500,
    }),
    quoteAftermathRouter({
      ...req,
      protocolWhitelist: ['FlowX', 'FlowXClmm'],
      asProtocol: 'flowx',
      backingAdapter: 'flowx_via_aftermath',
      timeoutMs: req.timeoutMs ?? 4500,
    }),
  ]);
  const candidates: AggregatorVenueQuoteResult[] = [];
  if (cetusRes.status === 'fulfilled' && cetusRes.value) candidates.push(cetusRes.value);
  if (afRes.status === 'fulfilled' && afRes.value) candidates.push(afRes.value);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.estimatedOutputBase > a.estimatedOutputBase ? 1 : -1));
  return candidates[0]!;
}

// ---------------------------------------------------------------------------
// Composable Atomic PTB Swap Builders (consume withdrawnCoin -> return outputCoin)
// ---------------------------------------------------------------------------

export async function appendAggregatorVenueSwapToTx(
  params: AppendVenueSwapParams
): Promise<AppendVenueSwapResult> {
  const slippageFraction = Math.max(0.0005, Math.min(0.5, params.slippageBps / 10_000));
  const payload = params.sdkPayload;

  if (payload.kind === 'cetus') {
    const client = getCetusAggregatorClient(payload.network);
    const outputCoin = await client.routerSwap({
      router: payload.routerData,
      inputCoin: params.inputCoin as any,
      slippage: slippageFraction,
      txb: params.tx as any,
    });
    return { tx: params.tx, outputCoin: outputCoin as unknown as TransactionObjectArgument };
  }

  if (payload.kind === 'aftermath') {
    const af = await getAftermathClient(payload.network);
    const router = af.Router();
    const { tx: updatedTx, coinOutId } = await router.addTransactionForCompleteTradeRoute({
      tx: params.tx,
      completeRoute: payload.completeRoute,
      walletAddress: params.walletAddress,
      slippage: slippageFraction,
      isSponsoredTx: true,
      coinInId: params.inputCoin,
    });
    if (!coinOutId) {
      throw new Error('Aftermath Router did not return an output coin argument for atomic PTB composition.');
    }
    return { tx: updatedTx, outputCoin: coinOutId };
  }

  // SevenK / Bluefin7K SDK
  ensureBluefin7kConfigured();
  const built = await buildSevenKTx({
    quoteResponse: payload.quoteResponse,
    accountAddress: params.walletAddress,
    slippage: slippageFraction,
    commission: {
      partner: params.walletAddress,
      commissionBps: 0,
    },
    isSponsored: true,
    extendTx: {
      tx: params.tx,
      coinIn: params.inputCoin,
    },
  });
  if (!isSuiTransaction(built.tx) || !built.coinOut) {
    throw new Error('7K/Bluefin7K buildTx did not return a composable Sui Transaction and coinOut.');
  }
  return { tx: built.tx, outputCoin: built.coinOut };
}
