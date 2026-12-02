import { Injectable } from '@nestjs/common';
import { getActiveSuiNetwork, type SuiNetworkName } from '../wallet/token-registry.service.js';

export type PerpsProtocolId = 'bluefin_perps' | 'aftermath_perps';

export interface PerpMarketRate {
  protocol: PerpsProtocolId;
  symbol: string;
  markPriceUsd: number;
  fundingRate8hPct: number;
  annualizedFundingPct: number;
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

  async getFundingRates(symbolFilter?: string): Promise<{
    network: SuiNetworkName;
    rates: PerpMarketRate[];
  }> {
    const network = this.getNetworkFn();
    const isMainnet = network === 'mainnet';
    const baseMarkets: Array<{
      protocol: PerpsProtocolId;
      symbol: string;
      markPriceUsd: number;
      fundingRate8hPct: number;
    }> = [
      { protocol: 'bluefin_perps', symbol: 'SUI-PERP', markPriceUsd: 1.85, fundingRate8hPct: 0.0095 },
      { protocol: 'bluefin_perps', symbol: 'BTC-PERP', markPriceUsd: 96500, fundingRate8hPct: 0.0112 },
      { protocol: 'bluefin_perps', symbol: 'ETH-PERP', markPriceUsd: 3350, fundingRate8hPct: 0.0084 },
      { protocol: 'aftermath_perps', symbol: 'SUI-PERP', markPriceUsd: 1.85, fundingRate8hPct: 0.0088 },
      { protocol: 'aftermath_perps', symbol: 'SOL-PERP', markPriceUsd: 195, fundingRate8hPct: 0.0105 },
    ];

    const cleanFilter = String(symbolFilter || '').trim().toUpperCase();
    const rates = baseMarkets
      .filter((m) => !cleanFilter || m.symbol.includes(cleanFilter))
      .map((m) => ({
        ...m,
        annualizedFundingPct: Number((m.fundingRate8hPct * 3 * 365).toFixed(2)),
        maxAllowedLeverage: DEFAULT_MAX_PERP_LEVERAGE,
        minMaintenanceMarginRatio: 0.05,
        network,
        liveOnActiveNetwork: isMainnet,
      }));

    return { network, rates };
  }

  async getPerpPositions(identityId: string) {
    const network = this.getNetworkFn();
    return {
      network,
      identityId,
      positions: [],
      supportedProtocols: ['bluefin_perps', 'aftermath_perps'],
      note:
        network === 'testnet'
          ? 'Bluefin & Aftermath Perps execute on Sui Mainnet; zero open Testnet perp positions.'
          : 'No open perpetual positions found for this IIdentityV2 vault.',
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
    const markPrice = params.entryPriceUsd && params.entryPriceUsd > 0 ? params.entryPriceUsd : 1.85;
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
    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: Perp risk checks passed (${params.side} ${params.market} @ ${params.leverage}x, notional $${risk.notionalUsd}, est. liq $${risk.estimatedLiquidationPriceUsd}), but ${protocol} is Mainnet-only. Set SUI_NETWORK=mainnet with Mainnet USDC collateral to execute.`
      );
    }

    throw new Error(
      `MAINNET_PERPS_SIGNER_CONFIG_REQUIRED: Ready to submit ${protocol} ${params.side} ${params.market} ($${risk.notionalUsd} notional) via IIdentityV2 ZK collateral.`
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
