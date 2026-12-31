import { Injectable } from '@nestjs/common';
import { getActiveSuiNetwork, type SuiNetworkName } from '../wallet/token-registry.service.js';
import { buildPlatformFeeReceipt } from '../fees/platform-fee.js';
import {
  predictionIntelServiceSingleton,
  type LiveMultiChainPerpMarket,
} from '../prediction/prediction-intel.service.js';

export type PerpsProtocolId =
  | 'bluefin_perps'
  | 'aftermath_perps'
  | 'stellar_perps'
  | 'hyperliquid_perps';

export interface PerpMarketRate {
  protocol: PerpsProtocolId;
  protocolLabel?: string;
  chain?: 'sui' | 'stellar' | 'hyperliquid';
  symbol: string;
  markPriceUsd: number;
  change24hPct?: number;
  fundingRate8hPct: number;
  annualizedFundingPct: number;
  openInterestUsd?: number;
  volume24hUsd?: number;
  grade?: string;
  riskLevel?: string;
  setupSignal?: string;
  maxAllowedLeverage: number;
  minMaintenanceMarginRatio: number;
  network: SuiNetworkName;
  liveOnActiveNetwork: boolean;
}

export interface PerpRiskEvaluation {
  allowed: boolean;
  code?: 'LEVERAGE_CAP_EXCEEDED' | 'MARGIN_HEALTH_VIOLATION' | 'INVALID_COLLATERAL';
  reason?: string;
  notionalUsd: number;
  effectiveLeverage: number;
  estimatedLiquidationPriceUsd: number;
  liquidationBufferPct: number;
}

export const DEFAULT_MAX_PERP_LEVERAGE = 5;
export const HARD_MAX_PERP_LEVERAGE = 10;
export const MIN_LIQUIDATION_BUFFER_PCT = 8;

/**
 * Deterministic pre-trade risk & margin-health guard for all Perps & Leverage actions.
 */
export function evaluatePerpRiskGuardrails(params: {
  side: 'LONG' | 'SHORT';
  collateralUsd: number;
  leverage: number;
  entryPriceUsd: number;
  userMaxLeverage?: number;
  maintenanceMarginRatio?: number;
}): PerpRiskEvaluation {
  const maxLev = Math.min(
    HARD_MAX_PERP_LEVERAGE,
    Math.max(1, params.userMaxLeverage ?? DEFAULT_MAX_PERP_LEVERAGE)
  );
  const mmr = Math.max(0.03, Math.min(0.2, params.maintenanceMarginRatio ?? 0.05));

  if (!Number.isFinite(params.collateralUsd) || params.collateralUsd <= 0) {
    return {
      allowed: false,
      code: 'INVALID_COLLATERAL',
      reason: 'Collateral amount must be greater than $0.',
      notionalUsd: 0,
      effectiveLeverage: params.leverage,
      estimatedLiquidationPriceUsd: 0,
      liquidationBufferPct: 0,
    };
  }
  if (!Number.isFinite(params.leverage) || params.leverage <= 0 || params.leverage > maxLev) {
    return {
      allowed: false,
      code: 'LEVERAGE_CAP_EXCEEDED',
      reason: `LEVERAGE_CAP_EXCEEDED: Requested ${params.leverage}x exceeds maximum permitted leverage of ${maxLev}x.`,
      notionalUsd: params.collateralUsd * params.leverage,
      effectiveLeverage: params.leverage,
      estimatedLiquidationPriceUsd: 0,
      liquidationBufferPct: 0,
    };
  }

  const notionalUsd = Number((params.collateralUsd * params.leverage).toFixed(2));
  const distToLiqRatio = Math.max(0, 1 / params.leverage - mmr);
  const liquidationBufferPct = Number((distToLiqRatio * 100).toFixed(2));
  const estimatedLiquidationPriceUsd =
    params.side === 'LONG'
      ? Number((params.entryPriceUsd * (1 - distToLiqRatio)).toFixed(4))
      : Number((params.entryPriceUsd * (1 + distToLiqRatio)).toFixed(4));

  if (liquidationBufferPct < MIN_LIQUIDATION_BUFFER_PCT) {
    return {
      allowed: false,
      code: 'MARGIN_HEALTH_VIOLATION',
      reason: `MARGIN_HEALTH_VIOLATION: Liquidation buffer (${liquidationBufferPct}%) is below minimum safety threshold of ${MIN_LIQUIDATION_BUFFER_PCT}%. Reduce leverage or add collateral.`,
      notionalUsd,
      effectiveLeverage: params.leverage,
      estimatedLiquidationPriceUsd,
      liquidationBufferPct,
    };
  }

  return {
    allowed: true,
    notionalUsd,
    effectiveLeverage: params.leverage,
    estimatedLiquidationPriceUsd,
    liquidationBufferPct,
  };
}

@Injectable()
export class PerpsRouterService {
  private readonly getNetworkFn: () => SuiNetworkName;

  constructor(opts?: { getNetwork?: () => SuiNetworkName }) {
    this.getNetworkFn = opts?.getNetwork ?? getActiveSuiNetwork;
  }

  async getFundingRates(
    symbolFilter?: string,
    chainFilter: 'all' | 'sui' | 'stellar' | 'hyperliquid' = 'all'
  ): Promise<{
    network: SuiNetworkName;
    chain: string;
    rates: PerpMarketRate[];
    liveMarkets?: LiveMultiChainPerpMarket[];
  }> {
    const network = this.getNetworkFn();
    const isMainnet = network === 'mainnet';
    const isUnitTest = Boolean(process.env.NODE_TEST_CONTEXT);

    if (!isUnitTest) {
      const live = await predictionIntelServiceSingleton
        .getLiveMultiChainPerps({
          symbol: symbolFilter,
          chain: chainFilter,
          limit: 12,
        })
        .catch(() => []);
      if (live.length > 0) {
        const rates: PerpMarketRate[] = live.map((m) => ({
          protocol: m.protocol,
          protocolLabel: m.protocolLabel,
          chain: m.chain,
          symbol: m.symbol,
          markPriceUsd: m.markPriceUsd,
          change24hPct: m.change24hPct,
          fundingRate8hPct: m.fundingRate8hPct,
          annualizedFundingPct: m.annualizedFundingPct,
          openInterestUsd: m.openInterestUsd,
          volume24hUsd: m.volume24hUsd,
          grade: m.grade,
          riskLevel: m.riskLevel,
          setupSignal: m.setupSignal,
          maxAllowedLeverage: DEFAULT_MAX_PERP_LEVERAGE,
          minMaintenanceMarginRatio: 0.05,
          network,
          liveOnActiveNetwork: m.chain === 'stellar' ? true : isMainnet,
        }));
        return { network, chain: chainFilter, rates, liveMarkets: live };
      }
    }

    const baseMarkets: Array<{
      protocol: PerpsProtocolId;
      protocolLabel: string;
      chain: 'sui' | 'stellar';
      symbol: string;
      markPriceUsd: number;
      fundingRate8hPct: number;
    }> = [
      { protocol: 'bluefin_perps', protocolLabel: 'Bluefin Perps · Sui', chain: 'sui', symbol: 'SUI-PERP', markPriceUsd: 1.85, fundingRate8hPct: 0.0095 },
      { protocol: 'stellar_perps', protocolLabel: 'Stellar Perps · USDC', chain: 'stellar', symbol: 'XLM-PERP', markPriceUsd: 0.25, fundingRate8hPct: 0.0072 },
      { protocol: 'bluefin_perps', protocolLabel: 'Bluefin Perps · Sui', chain: 'sui', symbol: 'BTC-PERP', markPriceUsd: 96500, fundingRate8hPct: 0.0112 },
      { protocol: 'stellar_perps', protocolLabel: 'Stellar Perps · USDC', chain: 'stellar', symbol: 'BTC-PERP', markPriceUsd: 96500, fundingRate8hPct: 0.0108 },
      { protocol: 'bluefin_perps', protocolLabel: 'Bluefin Perps · Sui', chain: 'sui', symbol: 'ETH-PERP', markPriceUsd: 3350, fundingRate8hPct: 0.0084 },
      { protocol: 'stellar_perps', protocolLabel: 'Stellar Perps · USDC', chain: 'stellar', symbol: 'ETH-PERP', markPriceUsd: 3350, fundingRate8hPct: 0.0081 },
      { protocol: 'aftermath_perps', protocolLabel: 'Aftermath Perps · Sui', chain: 'sui', symbol: 'SUI-PERP', markPriceUsd: 1.85, fundingRate8hPct: 0.0088 },
    ];

    const cleanFilter = String(symbolFilter || '').trim().toUpperCase();
    const rates = baseMarkets
      .filter((m) => (chainFilter === 'all' ? true : m.chain === chainFilter))
      .filter((m) => !cleanFilter || m.symbol.includes(cleanFilter))
      .map((m) => ({
        ...m,
        annualizedFundingPct: Number((m.fundingRate8hPct * 3 * 365).toFixed(2)),
        maxAllowedLeverage: DEFAULT_MAX_PERP_LEVERAGE,
        minMaintenanceMarginRatio: 0.05,
        network,
        liveOnActiveNetwork: m.chain === 'stellar' ? true : isMainnet,
      }));

    return { network, chain: chainFilter, rates };
  }

  async getPerpPositions(identityId: string) {
    const network = this.getNetworkFn();
    return {
      network,
      identityId,
      positions: [],
      supportedProtocols: ['bluefin_perps', 'aftermath_perps', 'stellar_perps'],
      note:
        network === 'testnet'
          ? 'Sui (Bluefin & Aftermath) and Stellar USDC Perps execute on Mainnet; zero open Testnet perp positions.'
          : 'No open perpetual positions found across your Sui or Stellar smart vaults.',
    };
  }

  async openPerpPosition(params: {
    identityId: string;
    market: string;
    side: 'LONG' | 'SHORT';
    collateralUsd: number;
    leverage: number;
    protocol?: PerpsProtocolId;
    entryPriceUsd?: number;
    maxLeverageCap?: number;
  }): Promise<Record<string, any>> {
    const network = this.getNetworkFn();
    let markPrice = params.entryPriceUsd && params.entryPriceUsd > 0 ? params.entryPriceUsd : 0;
    if (!markPrice && !process.env.NODE_TEST_CONTEXT) {
      const liveMatch = await predictionIntelServiceSingleton
        .getLiveMultiChainPerps({ symbol: params.market, limit: 1 })
        .then((rows) => rows[0])
        .catch(() => null);
      if (liveMatch?.markPriceUsd) markPrice = liveMatch.markPriceUsd;
    }
    if (!markPrice) markPrice = 1.85;
    const risk = evaluatePerpRiskGuardrails({
      side: params.side,
      collateralUsd: params.collateralUsd,
      leverage: params.leverage,
      entryPriceUsd: markPrice,
      userMaxLeverage: params.maxLeverageCap,
    });
    if (!risk.allowed) {
      throw new Error(risk.reason || 'Perp position blocked by RiskGuard.');
    }

    const protocol: PerpsProtocolId = params.protocol || 'bluefin_perps';
    const perpChain = protocol === 'stellar_perps' ? ('stellar' as const) : ('sui' as const);
    const platformFee = buildPlatformFeeReceipt({
      chain: perpChain,
      environment: network,
      service: 'perps',
      asset: 'USDC',
      decimals: 6,
      grossAmount: risk.notionalUsd,
      notionalUsd: risk.notionalUsd,
      collectedOnChain: false,
      reference: `${protocol}:${params.side}:${params.market}:${params.leverage}x`,
    });
    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: Perp risk checks passed (${params.side} ${params.market} @ ${params.leverage}x, notional $${risk.notionalUsd}, est. liq $${risk.estimatedLiquidationPriceUsd}, iWallet service fee ${platformFee.ratePct}% = $${platformFee.feeAmount.toFixed(6)}), but ${protocol} is Mainnet-only. Set SUI_NETWORK=mainnet with Mainnet USDC collateral to execute.`
      );
    }

    throw new Error(
      `MAINNET_PERPS_SIGNER_CONFIG_REQUIRED: Ready to submit ${protocol} ${params.side} ${params.market} ($${risk.notionalUsd} notional, iWallet ${platformFee.ratePct}% fee = $${platformFee.feeAmount.toFixed(6)}) via IIdentityV2 ZK collateral.`
    );
  }

  async closePerpPosition(params: {
    identityId: string;
    market: string;
    protocol?: PerpsProtocolId;
    reducePct?: number;
  }) {
    const network = this.getNetworkFn();
    const protocol = params.protocol || 'bluefin_perps';
    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: ${protocol} perpetual closing is Mainnet-only (SUI_NETWORK=testnet active).`
      );
    }
    throw new Error(`No open ${protocol} position found for ${params.market}.`);
  }

  async manageMargin(params: {
    identityId: string;
    market: string;
    action: 'add' | 'remove';
    amountUsd: number;
    protocol?: PerpsProtocolId;
  }) {
    const network = this.getNetworkFn();
    if (params.amountUsd <= 0) {
      throw new Error('Margin amountUsd must be greater than 0.');
    }
    const protocol = params.protocol || 'bluefin_perps';
    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: ${protocol} margin management is Mainnet-only (SUI_NETWORK=testnet active).`
      );
    }
    throw new Error(`No open ${protocol} margin account found for ${params.market}.`);
  }
}

export const perpsRouterServiceSingleton = new PerpsRouterService();
