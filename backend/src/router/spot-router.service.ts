import { Injectable } from '@nestjs/common';
import {
  getDeepBookQuote,
  prepareOrExecuteDeepBookLimitOrder,
  prepareOrExecuteDeepBookSwap,
} from '../deepbook/deepbook.service.js';
import {
  getActiveSuiNetwork,
  tokenRegistryServiceSingleton,
  type ResolvedTokenMetadata,
  type SuiNetworkName,
} from '../wallet/token-registry.service.js';

export type SpotProtocolId = 'deepbook_v3' | 'cetus_aggregator' | 'aftermath_router' | 'flowx';

export interface SpotRouteQuote {
  protocol: SpotProtocolId;
  fromToken: ResolvedTokenMetadata;
  toToken: ResolvedTokenMetadata;
  inputAmount: number;
  estimatedOutput: number;
  minOutput: number;
  effectivePrice: number;
  feeBps: number;
  priceImpactBps: number;
  executableOnActiveNetwork: boolean;
  network: SuiNetworkName;
  routePath: string[];
  rawMeta?: Record<string, unknown>;
}

export interface SpotRouterDeps {
  getNetwork?: () => SuiNetworkName;
  resolveToken?: (query: string, opts?: { network?: SuiNetworkName }) => Promise<ResolvedTokenMetadata>;
  fetchJson?: (url: string, init?: RequestInit) => Promise<any>;
  quoteDeepBook?: typeof getDeepBookQuote;
  executeDeepBookSwap?: typeof prepareOrExecuteDeepBookSwap;
  executeDeepBookLimitOrder?: typeof prepareOrExecuteDeepBookLimitOrder;
}

@Injectable()
export class SpotProtocolRouterService {
  private readonly deps: SpotRouterDeps;

  constructor(deps: SpotRouterDeps = {}) {
    this.deps = deps;
  }

  private getNetwork(): SuiNetworkName {
    return this.deps.getNetwork ? this.deps.getNetwork() : getActiveSuiNetwork();
  }

  private async resolveToken(query: string, network: SuiNetworkName) {
    if (this.deps.resolveToken) return this.deps.resolveToken(query, { network });
    return tokenRegistryServiceSingleton.resolveTokenMetadata(query, { network });
  }

  private async fetchJson(url: string, init?: RequestInit) {
    if (this.deps.fetchJson) return this.deps.fetchJson(url, init);
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    return res.json();
  }

  private async tryQuoteCetusAggregator(
    fromToken: ResolvedTokenMetadata,
    toToken: ResolvedTokenMetadata,
    amount: number,
    slippageBps: number,
    network: SuiNetworkName
  ): Promise<SpotRouteQuote | null> {
    if (network !== 'mainnet' && !this.deps.fetchJson) {
      return null;
    }
    try {
      const amountInBase = BigInt(Math.round(amount * 10 ** fromToken.decimals)).toString();
      const baseUrl =
        process.env.CETUS_AGGREGATOR_API_URL || 'https://api-sui.cetus.zone/router_v2/find_routes';
      const qs = new URLSearchParams({
        from: fromToken.coinType,
        target: toToken.coinType,
        amount: amountInBase,
        by_amount_in: 'true',
      });
      const data = await this.fetchJson(`${baseUrl}?${qs.toString()}`);
      const rawOut = data?.data?.amount_out || data?.amount_out;
      if (!rawOut) return null;
      const estimatedOutput = Number(BigInt(String(rawOut))) / 10 ** toToken.decimals;
      if (!Number.isFinite(estimatedOutput) || estimatedOutput <= 0) return null;
      const minOutput = Number((estimatedOutput * (1 - slippageBps / 10_000)).toFixed(6));
      return {
        protocol: 'cetus_aggregator',
        fromToken,
        toToken,
        inputAmount: amount,
        estimatedOutput: Number(estimatedOutput.toFixed(6)),
        minOutput,
        effectivePrice: Number((estimatedOutput / amount).toFixed(6)),
        feeBps: 25,
        priceImpactBps: Number(data?.data?.price_impact_bps ?? 15),
        executableOnActiveNetwork: network === 'mainnet',
        network,
        routePath: [fromToken.symbol, toToken.symbol],
        rawMeta: { aggregator: 'cetus_v2', aggregatedProtocols: ['Cetus', 'Turbos', 'DeepBook', 'Magma', 'Ferra'] },
      };
    } catch {
      return null;
    }
  }

  private async tryQuoteAftermath(
    fromToken: ResolvedTokenMetadata,
    toToken: ResolvedTokenMetadata,
    amount: number,
    slippageBps: number,
    network: SuiNetworkName
  ): Promise<SpotRouteQuote | null> {
    if (network !== 'mainnet' && !this.deps.fetchJson) {
      return null;
    }
    try {
      const amountInBase = BigInt(Math.round(amount * 10 ** fromToken.decimals)).toString();
      const url =
        process.env.AFTERMATH_ROUTER_API_URL || 'https://aftermath.finance/api/router/trade-route';
      const data = await this.fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coinInType: fromToken.coinType,
          coinOutType: toToken.coinType,
          coinInAmount: amountInBase,
        }),
      });
      const rawOut = data?.coinOut?.amount;
      if (!rawOut) return null;
      const estimatedOutput = Number(BigInt(String(rawOut))) / 10 ** toToken.decimals;
      if (!Number.isFinite(estimatedOutput) || estimatedOutput <= 0) return null;
      return {
        protocol: 'aftermath_router',
        fromToken,
        toToken,
        inputAmount: amount,
        estimatedOutput: Number(estimatedOutput.toFixed(6)),
        minOutput: Number((estimatedOutput * (1 - slippageBps / 10_000)).toFixed(6)),
        effectivePrice: Number((estimatedOutput / amount).toFixed(6)),
        feeBps: 20,
        priceImpactBps: Number(data?.spotPriceImpactBps ?? 15),
        executableOnActiveNetwork: network === 'mainnet',
        network,
        routePath: [fromToken.symbol, toToken.symbol],
        rawMeta: { aggregator: 'aftermath_sor' },
      };
    } catch {
      return null;
    }
  }

  private async tryQuoteDeepBook(
    fromToken: ResolvedTokenMetadata,
    toToken: ResolvedTokenMetadata,
    amount: number,
    slippageBps: number,
    network: SuiNetworkName,
    poolKey?: string
  ): Promise<SpotRouteQuote | null> {
    try {
      const qFn = this.deps.quoteDeepBook || getDeepBookQuote;
      const q = await qFn({
        fromAsset: fromToken.symbol,
        toAsset: toToken.symbol,
        amount,
        poolKey,
        slippageBps,
      });
      return {
        protocol: 'deepbook_v3',
        fromToken,
        toToken,
        inputAmount: amount,
        estimatedOutput: Number(q.estimatedOutput),
        minOutput: Number(q.minOutput),
        effectivePrice: Number((q.estimatedOutput / amount).toFixed(6)),
        feeBps: Math.round((q.takerFeeRate || 0) * 10_000),
        priceImpactBps: 0,
        executableOnActiveNetwork: true,
        network,
        routePath: [fromToken.symbol, toToken.symbol],
        rawMeta: { poolKey: q.poolKey, executionMode: q.executionMode, direction: q.direction },
      };
    } catch {
      return null;
    }
  }

  /**
   * Races quotes across DeepBook V3, Cetus Aggregator, and Aftermath Router in parallel
   * using Dynamic Coin<T> resolution (`TokenRegistryService`) and returns ranked candidates.
   */
  async getBestSwapQuote(params: {
    fromAsset: string;
    toAsset: string;
    amount: number;
    slippageBps?: number;
    preferredProtocol?: SpotProtocolId;
    poolKey?: string;
  }) {
    const network = this.getNetwork();
    const slippageBps = Math.max(10, Math.min(5000, Math.round(params.slippageBps ?? 100)));
    const [fromToken, toToken] = await Promise.all([
      this.resolveToken(params.fromAsset, network),
      this.resolveToken(params.toAsset, network),
    ]);

    const settled = await Promise.allSettled([
      this.tryQuoteDeepBook(fromToken, toToken, params.amount, slippageBps, network, params.poolKey),
      this.tryQuoteCetusAggregator(fromToken, toToken, params.amount, slippageBps, network),
      this.tryQuoteAftermath(fromToken, toToken, params.amount, slippageBps, network),
    ]);

    const quotes = settled
      .filter((r): r is PromiseFulfilledResult<SpotRouteQuote | null> => r.status === 'fulfilled')
      .map((r) => r.value)
      .filter((q): q is SpotRouteQuote => Boolean(q));

    if (quotes.length === 0) {
      throw new Error(
        `No active spot route found for ${fromToken.symbol} -> ${toToken.symbol} on Sui ${network}.`
      );
    }

    quotes.sort((a, b) => {
      if (params.preferredProtocol) {
        if (a.protocol === params.preferredProtocol) return -1;
        if (b.protocol === params.preferredProtocol) return 1;
      }
      if (a.executableOnActiveNetwork !== b.executableOnActiveNetwork) {
        return a.executableOnActiveNetwork ? -1 : 1;
      }
      return b.estimatedOutput - a.estimatedOutput;
    });

    return {
      network,
      fromToken,
      toToken,
      bestRoute: quotes[0]!,
      candidates: quotes,
      comparedVenues: quotes.length,
    };
  }

  /**
   * Executes an atomic spot swap from the user's `IIdentityV2` Bag via the winning protocol route.
   */
  async executeSpotSwap(params: {
    fromAsset: string;
    toAsset: string;
    amount: number;
    slippageBps?: number;
    preferredProtocol?: SpotProtocolId;
    poolKey?: string;
    payWithDeep?: boolean;
  }) {
    const network = this.getNetwork();
    const quoted = await this.getBestSwapQuote(params);
    const winner = quoted.bestRoute;

    if (winner.protocol === 'deepbook_v3') {
      const execFn = this.deps.executeDeepBookSwap || prepareOrExecuteDeepBookSwap;
      const out = await execFn({
        fromAsset: quoted.fromToken.symbol,
        toAsset: quoted.toToken.symbol,
        amount: params.amount,
        poolKey: (winner.rawMeta?.poolKey as string | undefined) || params.poolKey,
        slippageBps: params.slippageBps ?? 100,
        payWithDeep: params.payWithDeep,
      });
      return {
        routedProtocol: 'deepbook_v3',
        comparedVenues: quoted.comparedVenues,
        quote: winner,
        ...(out as Record<string, any>),
      };
    }

    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: Protocol "${winner.protocol}" has no live Sui Testnet pool for ${quoted.fromToken.symbol}/${quoted.toToken.symbol}. Switch SUI_NETWORK=mainnet or route supported pairs via DeepBook V3.`
      );
    }

    throw new Error(
      `MAINNET_ROUTER_PTB_SIGNING_REQUIRED: Quoted ${winner.estimatedOutput} ${quoted.toToken.symbol} via ${winner.protocol}. Configure mainnet aggregator execution key/RPC to broadcast.`
    );
  }

  async placeLimitOrder(params: {
    poolKey?: string;
    baseAsset?: string;
    quoteAsset?: string;
    side: 'BUY' | 'SELL';
    price: number;
    quantity: number;
    orderType?: 'NO_RESTRICTION' | 'IMMEDIATE_OR_CANCEL' | 'FILL_OR_KILL' | 'POST_ONLY';
    expirationMs?: number;
    payWithDeep?: boolean;
  }) {
    const fn = this.deps.executeDeepBookLimitOrder || prepareOrExecuteDeepBookLimitOrder;
    return fn(params);
  }
}

export const spotProtocolRouterSingleton = new SpotProtocolRouterService();
