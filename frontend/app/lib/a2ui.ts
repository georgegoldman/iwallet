/**
 * Frontend A2UI v1.0 (Agent-to-User Interface) client protocol helpers & strict `@path` bindings.
 */

export const A2UI_PROTOCOL_VERSION = '1.0' as const;
export const A2UI_CATALOG_ID = 'iwallet.v1' as const;

export interface A2UIPathRef {
  '@path': string;
}

export interface A2UIActionDescriptor {
  name: string;
  payload?: Record<string, unknown>;
}

export interface A2UIComponentNodeClient {
  id: string;
  component: string;
  props?: Record<string, unknown>;
  children?: string[];
  visible?: boolean | A2UIPathRef;
}

export interface A2UINftCollectionChoiceItemClient {
  collectionId: string;
  name: string;
  symbol?: string;
  imageUrl?: string;
  styleLabel?: string;
  mintedCount: number;
  maxSupply: number;
  mintPaused?: boolean;
  mintAccess?: 'community' | 'private' | 'policy_gated';
  templateKind?: string;
}

export interface A2UINftMarketplaceListingItemClient {
  nftId: string;
  name: string;
  collectionName: string;
  collectionSymbol?: string;
  imageUrl?: string;
  priceSui: number;
  priceUsd?: number;
  royaltyPct?: number;
  totalCostSui?: number;
  templateKind?: string;
  isExternal?: boolean;
  sellerKioskId?: string;
  nftType?: string;
  requiresKioskLock?: boolean;
  autoSettleSupported?: boolean;
  source?: string;
  suiscanObjectUrl?: string;
}

export interface A2UINftMarketplaceCollectionItemClient {
  collectionId: string;
  name: string;
  symbol?: string;
  imageUrl?: string;
  creatorHandle?: string;
  isMine?: boolean;
  templateKind?: string;
  mintAccess: 'community' | 'private' | 'policy_gated';
  publicMintOpen: boolean;
  policyGatedOpen: boolean;
  soldOut?: boolean;
  mintPaused?: boolean;
  mintPriceSui: number;
  mintedCount: number;
  maxSupply: number;
  mintProgressPct?: number;
  royaltyPct?: number;
  floorPriceSui?: number | null;
  floorPriceUsd?: number | null;
  listedCount?: number;
  listedPct?: number;
  uniqueHolders?: number;
  totalVolumeSui?: number;
  salesCount?: number;
  metadataMode?: 'official_locked' | 'minter_customizable';
  activePhaseName?: string;
  activePhasePriceSui?: number;
  phasesCount?: number;
  nextPhaseStartsAtMs?: number;
  nextPhaseName?: string;
  blindRevealEnabled?: boolean;
  blindRevealRevealed?: boolean;
  requiresInviteCode?: boolean;
  requirements?: string[];
  policySummary?: string;
  viewerCanMintNow?: boolean;
  viewerCanMintWithCode?: boolean;
  viewerBlockedReason?: string;
}

export interface A2UINftDropCardPhaseItemClient {
  id: string;
  name: string;
  accessMode: 'community' | 'policy_gated';
  priceSui: number;
  scheduleState: 'live' | 'upcoming' | 'ended' | 'sold_out';
  eligible: boolean;
  isSelected?: boolean;
  reasons?: string[];
  needsInviteCode?: boolean;
  maxPerWallet?: number;
  userMintedInPhase?: number;
  remainingForUser?: number;
  phaseSupplyCap?: number;
  phaseMintedCount?: number;
  remainingInPhase?: number;
  startAtMs?: number;
  endAtMs?: number;
  requirements?: string[];
}

export interface A2UINftDropCardPropsClient {
  collectionId: string;
  name: string;
  symbol?: string;
  description?: string;
  imageUrl?: string;
  creatorHandle?: string;
  website?: string;
  collectionSuiscanUrl?: string;
  templateKind?: string;
  mintAccess: 'community' | 'private' | 'policy_gated';
  metadataMode: 'official_locked' | 'minter_customizable';
  mintedCount: number;
  maxSupply: number;
  remainingSupply?: number | null;
  mintProgressPct: number;
  soldOut: boolean;
  royaltyPct: number;
  effectivePriceSui: number;
  suiPriceUsd?: number;
  floorPriceSui?: number | null;
  floorPriceUsd?: number | null;
  listedCount: number;
  listedPct: number;
  uniqueHolders: number;
  totalVolumeSui: number;
  salesCount: number;
  unrevealedCount: number;
  blindReveal?: {
    enabled: boolean;
    revealed: boolean;
    revealedAtMs?: number;
    placeholderImageUrl?: string;
    placeholderName?: string;
  };
  isCreator: boolean;
  allowed: boolean;
  canMintWithCode: boolean;
  needsInviteCode: boolean;
  reasons: string[];
  alreadyMintedByUser: number;
  activePhase?: A2UINftDropCardPhaseItemClient;
  phases: A2UINftDropCardPhaseItemClient[];
  nextPhaseStartsAtMs?: number;
  nextPhaseName?: string;
  requirements: string[];
  policySummary?: string;
  topTraits?: Array<{ traitType: string; value: string; rarityPct: number }>;
}

export interface A2UITradePlanCardPropsClient {
  asset: string;
  horizon: string;
  spotPriceUsd: number;
  directionalBias: string;
  confidenceScore: number;
  newsSentiment?: {
    sentimentScore: number;
    sentimentLabel: string;
    shockFlag: boolean;
    shockReason?: string | null;
    dominantEventType: string;
    credibilityScore: number;
    scoringEngine: string;
    summary: string;
    headlines?: Array<{
      title: string;
      source: string;
      url?: string;
      polarity: number;
      eventType: string;
      impact: string;
    }>;
  };
  mlSignal?: {
    modelEngine: string;
    regime: string;
    predictedPctP15: number;
    predictedPctP50: number;
    predictedPctP85: number;
    analogs: {
      sampleCount: number;
      winRatePct: number;
      medianForward24hPct: number;
      avgMaxDrawdown24hPct: number;
      analogBias: string;
    };
    backtestSummary: {
      totalOosSamples: number;
      horizon24h: {
        empiricalBandCoveragePct: number;
        highConvictionWinRatePct: number;
      };
      regimeAccuracyPct: number;
    };
  };
  plan: {
    verdict: string;
    verdictTitle: string;
    verdictReason: string;
    capitalProtected: boolean;
    asset: string;
    regime: string;
    confidenceScore: number;
    dailyGoal: {
      targetUsd: number;
      maxDailyLossUsd: number;
      tradesToday: number;
      maxTradesPerDay: number;
      equityUsd: number;
      equitySource: string;
      requiredDailyPctForTarget: number;
      realismStatus: string;
      realismNote: string;
    };
    sizing: {
      suggestedPositionUsd: number;
      suggestedAssetQty: number;
      fundingAsset: string;
      fundingAmount: number;
      entryPriceUsd: number;
      pullbackEntryUsd: number;
      takeProfitUsd: number;
      stopLossUsd: number;
      grossRewardPct: number;
      netRewardPct: number;
      riskPct: number;
      estimatedRoundTripFeePct: number;
      netRiskRewardRatio: number;
      expectedNetProfitUsd: number;
      maxLossAtStopUsd: number;
    };
    checks: Array<{
      id: string;
      label: string;
      passed: boolean;
      detail: string;
    }>;
    execution: {
      canExecuteSwapNow: boolean;
      canPlacePullbackLimit: boolean;
      swapArgs?: { fromAsset: string; toAsset: string; amount: number };
      limitOrderArgs?: { pool: string; side: 'buy'; price: number; quantity: number };
    };
    beginnerGuidance: string;
    disclaimer: string;
  };
}

export interface A2UIAutopilotSafeHarborVenueClient {
  id: string;
  protocol: string;
  protocolLabel: string;
  kind: 'yield_vault' | 'concentrated_lp' | 'dlmm_lp' | 'lst_staking';
  pairOrAsset: string;
  apyPct: number;
  tvlUsd: number | null;
  riskTier: 'low' | 'medium' | 'high';
  receiptToken: string;
  source: 'defillama_live' | 'canonical_catalog';
}

export interface A2UIAutopilotWatchlistItemClient {
  symbol: string;
  spotPriceUsd: number;
  change24hPct: number | null;
  rsi14: number | null;
  liquidityUsd: number | null;
  newsShock: boolean;
  newsSentimentScore: number;
  newsSentimentLabel: string;
  mlRegime: string;
  grossUpsidePct: number;
  roundTripFeePct: number;
  netEdgeAfterFeesPct: number;
  expectedProfitOnSliceUsd: number;
  qualifiesForMicroMargin: boolean;
  verdict: 'QUALIFIES_MICRO_MARGIN' | 'HOLD_SAFE_HARBOR';
  reason: string;
  confidenceScore: number;
}

export interface A2UIAutopilotPositionClient {
  id: string;
  cartridgeId: string;
  symbol: string;
  status: 'OPEN' | 'CLOSING' | 'CLOSED';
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

export interface A2UIAutopilotCockpitSnapshotClient {
  kind: 'autopilot_cockpit';
  mode: 'proposal' | 'active' | 'paused_in_yield' | 'cooldown_24h' | 'recalled';
  paperTrade: boolean;
  network: string;
  sessionId: string | null;
  sessionVaultId: string | null;
  parentIdentityId: string | null;
  riskTier: 'CONSERVATIVE' | 'MODERATE' | 'AGGRESSIVE';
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
  dailyGoalRealismStatus: string;
  dailyGoalRealismNote: string;
  safeHarbor: {
    protocol: string;
    protocolLabel: string;
    kind: string;
    pairOrAsset: string;
    apyPct: number;
    apySource: 'defillama_live' | 'canonical_catalog';
    allocatedUsd: number;
    allocationPct: number;
    projectedDailyYieldUsd: number;
    projectedMonthlyYieldUsd: number;
    accruedYieldUsd: number;
  };
  availableSafeHarborVenues: A2UIAutopilotSafeHarborVenueClient[];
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
    regime: string;
    confidence: number;
    safeHarborPct: number;
    spotMomentumPct: number;
    rangeGridPct: number;
    reasoningSummary: string;
    updatedAt: string;
  };
  openPositions: A2UIAutopilotPositionClient[];
  recentClosedPositions: A2UIAutopilotPositionClient[];
  watchlist: A2UIAutopilotWatchlistItemClient[];
  recentEvents: Array<{
    timestamp: string;
    type: string;
    summary: string;
  }>;
  expiresAt: string | null;
  lastScanAt: string;
  disclaimer: string;
}

export interface A2UIVaultFundingCardDataClient {
  kind: 'vault_funding_card';
  reason: 'insufficient_balance' | 'deposit_request';
  primaryChain: 'sui' | 'stellar';
  requestedAsset?: string | null;
  requestedAmount?: string | null;
  shortfallNote?: string | null;
  sui?: {
    address: string;
    suinsName?: string | null;
    network: 'mainnet' | 'testnet' | 'devnet';
    networkLabel: string;
  } | null;
  stellar?: {
    vaultAddress?: string | null;
    classicAddress?: string | null;
    network: 'mainnet' | 'testnet';
    networkLabel: string;
  } | null;
}

export interface A2UISurfaceEnvelopeClient {
  version: '1.0';
  kind: 'a2ui_surface';
  surfaceId: string;
  catalogId: 'iwallet.v1';
  title?: string;
  subtitle?: string;
  presentation?: 'inline' | 'modal';
  triggerLabel?: string;
  autoOpenModal?: boolean;
  deterministic: boolean;
  rootId: string;
  components: A2UIComponentNodeClient[];
  dataModel: Record<string, unknown>;
}

export interface A2UIActionEnvelopeClient {
  version: '1.0';
  kind: 'a2ui_action';
  surfaceId: string;
  actionName: string;
  context: Record<string, unknown>;
}

export interface A2UIActionDispatchResult {
  ok: boolean;
  error?: string;
  message?: string;
}

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function isA2UIPathRef(value: unknown): value is A2UIPathRef {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>)['@path'] === 'string'
  );
}

export function getByA2UIPath(model: Record<string, unknown>, pathStr: string): unknown {
  const parts = String(pathStr || '').trim().split('.').filter(Boolean);
  if (parts.length === 0) return undefined;
  let cur: unknown = model;
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.has(part)) return undefined;
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function setByA2UIPath(
  model: Record<string, unknown>,
  pathStr: string,
  value: unknown
): Record<string, unknown> {
  const parts = String(pathStr || '').trim().split('.').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => FORBIDDEN_SEGMENTS.has(p))) {
    return model;
  }
  const clone: Record<string, unknown> = { ...model };
  let cur: Record<string, unknown> = clone;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]!;
    const existing = cur[key];
    const nextObj =
      existing && typeof existing === 'object' && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {};
    cur[key] = nextObj;
    cur = nextObj;
  }
  cur[parts[parts.length - 1]!] = value;
  return clone;
}

export function resolveA2UIValue(model: Record<string, unknown>, raw: unknown): unknown {
  if (isA2UIPathRef(raw)) {
    return getByA2UIPath(model, raw['@path']);
  }
  return raw;
}

export function filterValidA2UISurfaces(raw: unknown): A2UISurfaceEnvelopeClient[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s): s is A2UISurfaceEnvelopeClient =>
      Boolean(s) &&
      typeof s === 'object' &&
      (s as any).kind === 'a2ui_surface' &&
      (s as any).version === '1.0' &&
      (s as any).catalogId === 'iwallet.v1' &&
      typeof (s as any).surfaceId === 'string' &&
      typeof (s as any).rootId === 'string' &&
      Array.isArray((s as any).components)
  );
}
