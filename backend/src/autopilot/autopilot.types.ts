import type { YieldProtocolId } from '../router/yield-router.service.js';

export type AutopilotRiskTier = 'CONSERVATIVE' | 'MODERATE' | 'AGGRESSIVE';

export type AutopilotSessionStatus =
  | 'ACTIVE'
  | 'PAUSED_IN_YIELD'
  | 'COOLDOWN_24H'
  | 'RECALLED';

export type AutopilotRegime = 'TREND_UP' | 'RANGING' | 'HIGH_VOL_DEFENSIVE';

export type AutopilotCartridgeId =
  | 'safe_harbor_yield'
  | 'micro_margin_spot'
  | 'spot_momentum'
  | 'range_grid_dca';

export type AutopilotPositionStatus = 'OPEN' | 'CLOSING' | 'CLOSED';

export interface SafeHarborVenueQuote {
  id: string;
  protocol: YieldProtocolId;
  protocolLabel: string;
  kind: 'yield_vault' | 'concentrated_lp' | 'dlmm_lp' | 'lst_staking';
  pairOrAsset: string;
  apyPct: number;
  tvlUsd: number | null;
  riskTier: 'low' | 'medium' | 'high';
  receiptToken: string;
  source: 'defillama_live' | 'canonical_catalog';
}

export interface WatchlistAssetEvaluation {
  symbol: string;
  spotPriceUsd: number;
  change24hPct: number | null;
  rsi14: number | null;
  ema20: number | null;
  ema50: number | null;
  atrPct: number | null;
  efficiencyRatio14: number | null;
  liquidityUsd: number | null;
  newsShock: boolean;
  newsShockReason: string | null;
  newsSentimentScore: number;
  newsSentimentLabel: string;
  mlRegime: string;
  mlPredictedP50Pct: number | null;
  mlPredictedP85Pct: number | null;
  grossUpsidePct: number;
  roundTripFeePct: number;
  netEdgeAfterFeesPct: number;
  stopLossPct: number;
  netRiskRewardRatio: number;
  suggestedEntryUsd: number;
  suggestedTakeProfitUsd: number;
  suggestedStopLossUsd: number;
  expectedProfitOnSliceUsd: number;
  qualifiesForMicroMargin: boolean;
  verdict: 'QUALIFIES_MICRO_MARGIN' | 'HOLD_SAFE_HARBOR';
  reason: string;
  confidenceScore: number;
}

export interface CioAllocationPlan {
  regime: AutopilotRegime;
  confidence: number;
  safeHarborPct: number;
  spotMomentumPct: number;
  rangeGridPct: number;
  reasoningSummary: string;
  selectedSymbols: string[];
  forcedSafeHarbor: boolean;
}

export interface AutopilotSessionRow {
  id: string;
  parent_identity_id: string;
  session_vault_id: string;
  keeper_address: string;
  owner_address: string | null;
  risk_tier: AutopilotRiskTier;
  initial_deposit_usd: number;
  high_water_equity_usd: number;
  max_slippage_bps: number;
  max_daily_drawdown_bps: number;
  paper_trade: boolean;
  status: AutopilotSessionStatus;
  expires_at: string;
  last_grpc_checkpoint: number;
  boot_tx_digest: string | null;
  created_at: string;
  updated_at: string;
}

export interface AutopilotAllocationRow {
  id: string;
  session_id: string;
  regime: AutopilotRegime;
  confidence: number;
  safe_harbor_pct: number;
  spot_momentum_pct: number;
  range_grid_pct: number;
  reasoning_summary: string;
  chat_node_id: string | null;
  tx_digest: string | null;
  simulated_only: boolean;
  created_at: string;
}

export interface AutopilotPositionRow {
  id: string;
  session_id: string;
  cartridge_id: string;
  coin_type: string;
  entry_price_usd: number;
  high_water_mark_usd: number;
  trailing_stop_usd: number;
  hard_stop_usd: number;
  trailing_stop_bps: number;
  stagnation_deadline: string;
  status: AutopilotPositionStatus;
  exit_reason: string | null;
  exit_tx_digest: string | null;
  realized_pnl_usd: number | null;
  created_at: string;
  updated_at: string;
}

export interface SafeHarborMeta {
  protocol: YieldProtocolId;
  protocolLabel: string;
  kind: 'yield_vault' | 'concentrated_lp' | 'dlmm_lp' | 'lst_staking';
  pairOrAsset: string;
  apyPct: number;
  apySource: 'defillama_live' | 'canonical_catalog';
  dailyTargetUsd: number;
  allocatedUsd: number;
  lastYieldTickAtMs: number;
  watchlist: string[];
}

export interface TradePositionMeta {
  allocatedUsd: number;
  quantity: number;
  takeProfitUsd: number;
  netTargetPct: number;
  roundTripFeePct: number;
  profitLockArmed: boolean;
  lastSpotUsd: number;
  unrealizedPnlUsd: number;
  entryReason?: string;
  exitNote?: string;
}

export interface AutopilotPositionView {
  id: string;
  cartridgeId: string;
  symbol: string;
  status: AutopilotPositionStatus;
  allocatedUsd: number;
  quantity: number;
  entryPriceUsd: number;
  currentPriceUsd: number;
  highWaterMarkUsd: number;
  takeProfitUsd: number;
  trailingStopUsd: number;
  hardStopUsd: number;
  trailingStopBps: number;
  profitLockArmed: boolean;
  unrealizedPnlUsd: number;
  unrealizedPnlPct: number;
  realizedPnlUsd: number | null;
  stagnationDeadline: string;
  exitReason: string | null;
  openedAt: string;
  updatedAt: string;
}

export interface AutopilotCockpitSnapshot {
  kind: 'autopilot_cockpit';
  mode: 'proposal' | 'active' | 'paused_in_yield' | 'cooldown_24h' | 'recalled';
  paperTrade: boolean;
  network: string;
  sessionId: string | null;
  sessionVaultId: string | null;
  parentIdentityId: string | null;
  riskTier: AutopilotRiskTier;
  initialDepositUsd: number;
  currentEquityUsd: number;
  highWaterEquityUsd: number;
  totalPnlUsd: number;
  totalPnlPct: number;
  accruedYieldUsd: number;
  realizedTradePnlUsd: number;
  unrealizedTradePnlUsd: number;
  dailyTargetUsd: number;
  requiredDailyPct: number;
  dailyGoalRealismStatus:
    | 'REALISTIC_DISCIPLINED'
    | 'AMBITIOUS_SELECTIVE'
    | 'UNDERCAPITALIZED_SCALED_DOWN';
  dailyGoalRealismNote: string;
  safeHarbor: {
    protocol: YieldProtocolId;
    protocolLabel: string;
    kind: 'yield_vault' | 'concentrated_lp' | 'dlmm_lp' | 'lst_staking';
    pairOrAsset: string;
    apyPct: number;
    apySource: 'defillama_live' | 'canonical_catalog';
    allocatedUsd: number;
    allocationPct: number;
    projectedDailyYieldUsd: number;
    projectedMonthlyYieldUsd: number;
    accruedYieldUsd: number;
  };
  availableSafeHarborVenues: SafeHarborVenueQuote[];
  activeTrading: {
    allocatedUsd: number;
    allocationPct: number;
    openPositionsCount: number;
    closedTradesCount: number;
    winningTradesCount: number;
    microMarginMinNetPct: number;
    roundTripFeePct: number;
    maxDailyDrawdownPct: number;
  };
  cioDecision: {
    regime: AutopilotRegime;
    confidence: number;
    safeHarborPct: number;
    spotMomentumPct: number;
    rangeGridPct: number;
    reasoningSummary: string;
    updatedAt: string;
  };
  openPositions: AutopilotPositionView[];
  recentClosedPositions: AutopilotPositionView[];
  watchlist: WatchlistAssetEvaluation[];
  recentEvents: Array<{
    timestamp: string;
    type: 'allocation' | 'trade_open' | 'trade_close' | 'yield_accrual' | 'risk_guard';
    summary: string;
  }>;
  expiresAt: string | null;
  lastScanAt: string;
  disclaimer: string;
}

export interface StartAutopilotSessionInput {
  amountUsd: number;
  dailyTargetUsd?: number;
  riskTier?: AutopilotRiskTier;
  safeHarborProtocol?: YieldProtocolId;
  durationHours?: number;
  maxSlippageBps?: number;
  maxDailyDrawdownBps?: number;
  watchlist?: string[];
  paperTrade?: boolean;
}
