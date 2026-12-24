import { SUI_EXPLORER_BASE_URL, type SuiNetworkId } from '../utils/constants.js';
import { Injectable } from '@nestjs/common';
import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from '@mysten/sui/jsonRpc';
import {
  sharedCoinGeckoOnChainClient,
  type SharedCategoryMove,
  type SharedCoinGeckoCitation,
  type SharedCoinGeckoOnChainClient,
  type SharedOnChainPoolRow,
  type SharedRecentTradesSummary,
} from '../shared/coingecko-onchain.client.js';
import {
  DEFAULT_MAX_PRICE_DEVIATION_BPS,
  bpsToSpreadPct,
  evaluateTradePriceSanity,
  loadPersistedMaxDeviationBps,
  savePersistedMaxDeviationBps,
  spreadPctToBps,
  type SharedGuardVerdict,
} from '../shared/price-guard.engine.js';
import {
  DEFAULT_SHARED_RISK_POLICY,
  evaluateSharedTokenRisk,
  screenPoolMicrostructure,
  type ChainSecurityFlagInput,
  type PoolRejectionReason,
  type SharedRiskFlag,
  type TokenRiskScoringPolicy,
} from '../shared/risk-scoring.engine.js';
import {
  evaluateTreasuryPolicyBreaches,
  isStablecoinSymbol,
  type SharedTreasuryHolding,
} from '../shared/treasury-policy.engine.js';
import { spotProtocolRouterSingleton } from '../router/spot-router.service.js';
import { tokenRegistryServiceSingleton } from '../wallet/token-registry.service.js';

const SUI_GUARD_POLICY_FILE = '/tmp/iwallet-sui-price-guard.json';

export interface SuiCanonicalTokenMeta {
  symbol: string;
  name: string;
  coinType: string;
  coingeckoId: string;
  decimals: number;
  exemptFromUpgradePenalty?: boolean;
}

export const SUI_CANONICAL_TOKENS: Record<string, SuiCanonicalTokenMeta> = {
  SUI: {
    symbol: 'SUI',
    name: 'Sui',
    coinType: '0x2::sui::SUI',
    coingeckoId: 'sui',
    decimals: 9,
    exemptFromUpgradePenalty: true,
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin',
    coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
    coingeckoId: 'usd-coin',
    decimals: 6,
    exemptFromUpgradePenalty: true,
  },
  DBUSDC: {
    symbol: 'DBUSDC',
    name: 'DeepBook Testnet USDC',
    coinType: '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac86a52e5d7::DBUSDC::DBUSDC',
    coingeckoId: 'usd-coin',
    decimals: 6,
    exemptFromUpgradePenalty: true,
  },
  USDT: {
    symbol: 'USDT',
    name: 'Tether USD',
    coinType: '0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN',
    coingeckoId: 'tether',
    decimals: 6,
    exemptFromUpgradePenalty: true,
  },
  DEEP: {
    symbol: 'DEEP',
    name: 'DeepBook Protocol',
    coinType: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP',
    coingeckoId: 'deep',
    decimals: 6,
  },
  CETUS: {
    symbol: 'CETUS',
    name: 'Cetus Protocol',
    coinType: '0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS',
    coingeckoId: 'cetus-protocol',
    decimals: 9,
  },
  WAL: {
    symbol: 'WAL',
    name: 'Walrus',
    coinType: '0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL',
    coingeckoId: 'walrus-2',
    decimals: 9,
  },
  NAVX: {
    symbol: 'NAVX',
    name: 'NAVI Protocol',
    coinType: '0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX',
    coingeckoId: 'navi',
    decimals: 9,
  },
  SCA: {
    symbol: 'SCA',
    name: 'Scallop',
    coinType: '0x7016aae72cfc67f2fadf55769c0a7dd54291a583b63051a5ed71081cce836ac6::sca::SCA',
    coingeckoId: 'scallop-2',
    decimals: 9,
  },
  BLUE: {
    symbol: 'BLUE',
    name: 'Bluefin',
    coinType: '0xe1b45a0e641b9955a20aa0ad1c1f4ad86aad8afb07296d4085e349a50e90bdca::blue::BLUE',
    coingeckoId: 'bluefin',
    decimals: 9,
  },
  NS: {
    symbol: 'NS',
    name: 'SuiNS',
    coinType: '0x5145494a5f5100e645e4b0aa950fa6b68f614e8c59e17bc5ded3495123a79178::ns::NS',
    coingeckoId: 'sui-name-service',
    decimals: 6,
  },
  BUCK: {
    symbol: 'BUCK',
    name: 'Bucket USD',
    coinType: '0xce7ff77a83ea0cb6fd39bd8748e2ec89a3f41e8efdc3f4eb123e0ca37b184db2::buck::BUCK',
    coingeckoId: 'bucket-protocol-buck-stablecoin',
    decimals: 9,
    exemptFromUpgradePenalty: true,
  },
  AFSUI: {
    symbol: 'afSUI',
    name: 'Aftermath Staked SUI',
    coinType: '0xf325ce1300e8dac124071d3152c5c5ee6174914f8bc2161e88329cf579246efc::afsui::AFSUI',
    coingeckoId: 'aftermath-staked-sui',
    decimals: 9,
    exemptFromUpgradePenalty: true,
  },
  HASUI: {
    symbol: 'haSUI',
    name: 'Haedal Staked SUI',
    coinType: '0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI',
    coingeckoId: 'haedal-staked-sui',
    decimals: 9,
    exemptFromUpgradePenalty: true,
  },
  TURBOS: {
    symbol: 'TURBOS',
    name: 'Turbos Finance',
    coinType: '0x5d1f47ea69bb0de31c313d7acf89b8903899912f::turbos::TURBOS',
    coingeckoId: 'turbos-finance',
    decimals: 9,
  },
  LOFI: {
    symbol: 'LOFI',
    name: 'Lofi the Yeti',
    coinType: '0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7417508::LOFI::LOFI',
    coingeckoId: 'lofi-2',
    decimals: 9,
  },
};

export interface SuiOnChainMoveSecurity {
  checkedOnChain: boolean;
  coinType: string;
  packageId: string | null;
  hasCoinMetadata: boolean;
  metadataName: string | null;
  metadataSymbol: string | null;
  decimals: number | null;
  totalSupplyRaw: string | null;
  packageImmutable: boolean | null;
  isRegulatedCoinPattern: boolean;
  explorerUrl: string;
}

export interface SuiTokenDueDiligenceReport {
  ok: true;
  chain: 'sui';
  verdict: SharedGuardVerdict;
  riskScore: number;
  token: {
    coinType: string;
    name: string;
    symbol: string;
    coingeckoCoinId: string | null;
    priceUsd: number | null;
    priceChange24hPct: number | null;
    change7dPct: number | null;
    change30dPct: number | null;
    athUsd: number | null;
    athChangePct: number | null;
    volume24hUsd: number | null;
    marketCapUsd: number | null;
    fdvUsd: number | null;
    totalReserveUsd: number | null;
    gtScore: number | null;
    holdersCount: number | null;
    top10HolderPct: number | null;
    topPools: SharedOnChainPoolRow[];
    onChainSecurity: SuiOnChainMoveSecurity;
    categoryComparables: {
      categoryName: string;
      peers: Array<{
        symbol: string;
        name: string;
        priceUsd: number | null;
        marketCapUsd: number | null;
        priceChange24hPct: number | null;
        url: string;
      }>;
    } | null;
    sourceLinks: {
      coinGeckoUrl: string | null;
      geckoTerminalTokenUrl: string;
      suiscanCoinUrl: string;
    };
  };
  flags: SharedRiskFlag[];
  summary: string;
  memo: string;
  policyApplied: TokenRiskScoringPolicy;
  citations: SharedCoinGeckoCitation[];
  attribution: string;
}

export interface SuiPriceSanityReport {
  ok: true;
  chain: 'sui';
  verdict: SharedGuardVerdict;
  allowed: boolean;
  inputSymbol: string;
  outputSymbol: string;
  fromCoinType: string;
  toCoinType: string;
  amountIn: number;
  inputPriceUsd: number | null;
  outputPriceUsd: number | null;
  expectedOutputAtCoingecko: number | null;
  quotedOutputAmount: number | null;
  deviationBps: number | null;
  deviationPct: number | null;
  maxAllowedDeviationBps: number;
  maxAllowedDeviationPct: number;
  quoteSource: string;
  reasons: string[];
  citations: SharedCoinGeckoCitation[];
  attribution: string;
}

export interface SuiGuardedSwapResult {
  ok: true;
  chain: 'sui';
  verdict: SharedGuardVerdict;
  allowed: boolean;
  executed: boolean;
  executionStatus:
    | 'BLOCKED_BY_COINGECKO_GUARD'
    | 'EXECUTED_ON_SUI'
    | 'AWAITING_ZK_SIGNER'
    | 'GUARD_PASSED_QUOTE_ONLY';
  guard: SuiPriceSanityReport;
  txDigest: string | null;
  explorerUrl: string | null;
  executionPayload?: Record<string, any> | null;
  memo: string;
  attribution: string;
}

export interface SuiWhyMovedReport {
  ok: true;
  chain: 'sui';
  coinType: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  priceChange24hPct: number | null;
  change7dPct: number | null;
  volume24hUsd: number | null;
  totalReserveUsd: number | null;
  buys24h: number;
  sells24h: number;
  buyPressurePct: number | null;
  turnoverRatio: number | null;
  categoryMoves: SharedCategoryMove[];
  topPools: SharedOnChainPoolRow[];
  newSuiPoolsCount: number;
  narrative: string;
  primaryUrl: string;
  citations: SharedCoinGeckoCitation[];
  attribution: string;
}

export interface SuiPoolScoutRules {
  minReserveUsd: number;
  minVolume24hUsd: number;
  minTx24h: number;
  onlyNew: boolean;
  requireOnChainCoinMetadata: boolean;
  checkRecentTrades: boolean;
  minUniqueRecentTraders: number;
}

export const DEFAULT_SUI_SCOUT_RULES: SuiPoolScoutRules = {
  minReserveUsd: 25_000,
  minVolume24hUsd: 10_000,
  minTx24h: 25,
  onlyNew: false,
  requireOnChainCoinMetadata: false,
  checkRecentTrades: true,
  minUniqueRecentTraders: 3,
};

export interface SuiScreenedPool extends SharedOnChainPoolRow {
  recentTrades?: SharedRecentTradesSummary | null;
  hasCoinMetadata?: boolean | null;
}

export interface SuiPoolScoutReport {
  ok: true;
  chain: 'sui';
  rules: SuiPoolScoutRules;
  totalScanned: number;
  passedCount: number;
  rejectedCount: number;
  passedPools: SuiScreenedPool[];
  rejectedPools: Array<{
    name: string;
    dex: string;
    poolAddress: string;
    poolUrl: string;
    reserveUsd: number;
    volume24hUsd: number;
    code: string;
    reason: string;
    reasons: PoolRejectionReason[];
  }>;
  memo: string;
  citations: SharedCoinGeckoCitation[];
  attribution: string;
}

export interface SuiTreasuryAuditReport {
  ok: true;
  chain: 'sui';
  network: SuiNetworkId;
  address: string;
  totalValueUsd: number;
  suiBalance: number;
  stablecoinValueUsd: number;
  stablecoinPct: number;
  maxSingleAssetPct: number;
  holdings: Array<{
    coinType: string;
    symbol: string;
    amount: number;
    priceUsd: number | null;
    valueUsd: number;
    allocationPct: number;
    isStablecoin: boolean;
  }>;
  alerts: Array<{ severity: 'info' | 'warning' | 'critical'; code: string; message: string }>;
  explorerUrl: string;
  citations: SharedCoinGeckoCitation[];
  attribution: string;
}

function fmtUsd(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  if (Math.abs(val) >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (Math.abs(val) >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (Math.abs(val) >= 1_000) return `$${(val / 1_000).toFixed(1)}K`;
  if (Math.abs(val) >= 1) return `$${val.toFixed(2)}`;
  return `$${val.toPrecision(4)}`;
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

export interface SuiGuardDeps {
  cgClient?: SharedCoinGeckoOnChainClient;
  mainnetRpc?: Pick<SuiJsonRpcClient, 'getCoinMetadata' | 'getTotalSupply' | 'getObject' | 'getAllBalances'>;
  testnetRpc?: Pick<SuiJsonRpcClient, 'getCoinMetadata' | 'getTotalSupply' | 'getObject' | 'getAllBalances'>;
}

@Injectable()
export class SuiGuardService {
  private readonly cg: SharedCoinGeckoOnChainClient;
  private readonly mainnetRpc: Pick<
    SuiJsonRpcClient,
    'getCoinMetadata' | 'getTotalSupply' | 'getObject' | 'getAllBalances'
  >;
  private readonly testnetRpc: Pick<
    SuiJsonRpcClient,
    'getCoinMetadata' | 'getTotalSupply' | 'getObject' | 'getAllBalances'
  >;
  private maxPriceDeviationBps: number;

  constructor(deps?: SuiGuardDeps) {
    this.cg = deps?.cgClient ?? sharedCoinGeckoOnChainClient;
    this.mainnetRpc =
      deps?.mainnetRpc ??
      new SuiJsonRpcClient({
        url: process.env.SUI_MAINNET_RPC_URL || getJsonRpcFullnodeUrl('mainnet'),
        network: 'mainnet',
      });
    this.testnetRpc =
      deps?.testnetRpc ??
      new SuiJsonRpcClient({
        url: process.env.SUI_RPC_URL || getJsonRpcFullnodeUrl('testnet'),
        network: 'testnet',
      });
    this.maxPriceDeviationBps = loadPersistedMaxDeviationBps(
      SUI_GUARD_POLICY_FILE,
      DEFAULT_MAX_PRICE_DEVIATION_BPS
    );
  }

  getPriceGuardConfig() {
    return {
      ok: true as const,
      chain: 'sui' as const,
      maxPriceDeviationBps: this.maxPriceDeviationBps,
      maxPriceDeviationPct: bpsToSpreadPct(this.maxPriceDeviationBps),
    };
  }

  updatePriceGuardConfig(params: { maxSpreadPct?: number; maxDeviationBps?: number }) {
    if (typeof params.maxSpreadPct === 'number' && Number.isFinite(params.maxSpreadPct)) {
      this.maxPriceDeviationBps = spreadPctToBps(params.maxSpreadPct);
    } else if (typeof params.maxDeviationBps === 'number' && Number.isFinite(params.maxDeviationBps)) {
      this.maxPriceDeviationBps = Math.max(10, Math.min(1500, Math.round(params.maxDeviationBps)));
    }
    savePersistedMaxDeviationBps(SUI_GUARD_POLICY_FILE, this.maxPriceDeviationBps);
    return this.getPriceGuardConfig();
  }

  async resolveSuiToken(rawQuery: string): Promise<SuiCanonicalTokenMeta> {
    const clean = String(rawQuery || '').trim().replace(/^\$/, '');
    const upper = clean.toUpperCase();
    if (SUI_CANONICAL_TOKENS[upper]) {
      return SUI_CANONICAL_TOKENS[upper]!;
    }
    // Check alias by name or coinType
    for (const meta of Object.values(SUI_CANONICAL_TOKENS)) {
      if (
        meta.coinType.toLowerCase() === clean.toLowerCase() ||
        meta.name.toLowerCase() === clean.toLowerCase() ||
        meta.coingeckoId.toLowerCase() === clean.toLowerCase()
      ) {
        return meta;
      }
    }
    // If full Move coinType passed (0x...::mod::Struct)
    if (clean.startsWith('0x') && clean.includes('::')) {
      const sym = clean.split('::').pop()?.toUpperCase() || 'TOKEN';
      return {
        symbol: sym,
        name: sym,
        coinType: clean,
        coingeckoId: '',
        decimals: 9,
      };
    }
    // Fallback to TokenRegistryService (Sui gRPC / DexScreener)
    try {
      const resolved = await tokenRegistryServiceSingleton.resolveTokenMetadata(clean, {
        network: 'mainnet',
        allowLongTailDiscovery: true,
      });
      if (resolved?.coinType) {
        return {
          symbol: resolved.symbol.toUpperCase(),
          name: resolved.name || resolved.symbol.toUpperCase(),
          coinType: resolved.coinType,
          coingeckoId: '',
          decimals: resolved.decimals ?? 9,
        };
      }
    } catch {
      // ignore fallback resolution error
    }
    return SUI_CANONICAL_TOKENS.SUI!;
  }

  async inspectSuiCoinSecurity(coinType: string): Promise<SuiOnChainMoveSecurity> {
    const pkgId = coinType.includes('::') ? coinType.split('::')[0] || null : null;
    const explorerUrl = `https://suiscan.xyz/mainnet/coin/${encodeURIComponent(coinType)}`;

    let hasCoinMetadata = false;
    let metadataName: string | null = null;
    let metadataSymbol: string | null = null;
    let decimals: number | null = null;
    let totalSupplyRaw: string | null = null;
    let packageImmutable: boolean | null = null;
    let checkedOnChain = false;

    const [metaRes, supplyRes, pkgRes] = await Promise.allSettled([
      this.mainnetRpc.getCoinMetadata({ coinType }),
      this.mainnetRpc.getTotalSupply({ coinType }),
      pkgId
        ? this.mainnetRpc.getObject({
            id: pkgId,
            options: { showOwner: true, showType: true },
          })
        : Promise.resolve(null),
    ]);

    if (metaRes.status === 'fulfilled' && metaRes.value) {
      checkedOnChain = true;
      hasCoinMetadata = true;
      metadataName = metaRes.value.name || null;
      metadataSymbol = metaRes.value.symbol || null;
      decimals = typeof metaRes.value.decimals === 'number' ? metaRes.value.decimals : null;
    }
    if (supplyRes.status === 'fulfilled' && supplyRes.value?.value !== undefined) {
      checkedOnChain = true;
      totalSupplyRaw = String(supplyRes.value.value);
    }
    if (pkgRes.status === 'fulfilled' && pkgRes.value?.data) {
      checkedOnChain = true;
      const owner = pkgRes.value.data.owner;
      packageImmutable = owner === 'Immutable';
    }

    const isRegulatedCoinPattern = /regulated|deny_list|usdc|usdt/i.test(coinType);

    return {
      checkedOnChain,
      coinType,
      packageId: pkgId,
      hasCoinMetadata,
      metadataName,
      metadataSymbol,
      decimals,
      totalSupplyRaw,
      packageImmutable,
      isRegulatedCoinPattern,
      explorerUrl,
    };
  }

  /**
   * 1. Sui-Unique Token Due-Diligence & Rug Shield (`sui_token_due_diligence`)
   * Combines Sui RPC Move contract checks + CoinGecko `sui-network` pools + shared risk scoring.
   */
  async auditSuiTokenDueDiligence(
    tokenQuery: string,
    policyOverrides?: Partial<TokenRiskScoringPolicy>
  ): Promise<SuiTokenDueDiligenceReport> {
    const resolved = await this.resolveSuiToken(tokenQuery);
    const citations: SharedCoinGeckoCitation[] = [];

    const [overviewRes, secRes, peersRes] = await Promise.allSettled([
      this.cg.fetchTokenOverview('sui-network', resolved.coinType),
      this.inspectSuiCoinSecurity(resolved.coinType),
      this.cg.fetchCoinGeckoMarketsByIds([
        ...(resolved.coingeckoId ? [resolved.coingeckoId] : []),
        'sui',
        'deep',
        'cetus-protocol',
        'walrus-2',
        'navi',
        'scallop-2',
        'bluefin',
      ]),
    ]);

    const overview = overviewRes.status === 'fulfilled' ? overviewRes.value : null;
    if (overview) citations.push(...overview.citations);

    const onChainSecurity: SuiOnChainMoveSecurity =
      secRes.status === 'fulfilled'
        ? secRes.value
        : {
            checkedOnChain: false,
            coinType: resolved.coinType,
            packageId: resolved.coinType.split('::')[0] || null,
            hasCoinMetadata: false,
            metadataName: null,
            metadataSymbol: null,
            decimals: resolved.decimals,
            totalSupplyRaw: null,
            packageImmutable: null,
            isRegulatedCoinPattern: false,
            explorerUrl: `https://suiscan.xyz/mainnet/coin/${encodeURIComponent(resolved.coinType)}`,
          };

    const marketRows = peersRes.status === 'fulfilled' ? peersRes.value.rows : [];
    if (peersRes.status === 'fulfilled') citations.push(peersRes.value.citation);

    const cgId = overview?.coingeckoCoinId || resolved.coingeckoId || null;
    const selfMarket = cgId ? marketRows.find((r) => r.id === cgId) || null : null;
    const peerRows = marketRows.filter((r) => r.id !== cgId).slice(0, 6);

    const priceUsd = overview?.priceUsd ?? selfMarket?.priceUsd ?? null;
    const priceChange24hPct = selfMarket?.change24hPct ?? overview?.priceChange24hPct ?? null;
    const volume24hUsd = overview?.volume24hUsd ?? selfMarket?.volume24hUsd ?? null;
    const marketCapUsd = selfMarket?.marketCapUsd ?? overview?.marketCapUsd ?? null;
    const totalReserveUsd = overview?.totalReserveUsd ?? null;
    const volatility24h =
      selfMarket?.high24hUsd && selfMarket?.low24hUsd && selfMarket.low24hUsd > 0
        ? Number((((selfMarket.high24hUsd - selfMarket.low24hUsd) / selfMarket.low24hUsd) * 100).toFixed(2))
        : null;

    // Sui-unique Move contract security flags fed into the shared scoring engine
    const chainFlags: ChainSecurityFlagInput[] = [];
    if (onChainSecurity.checkedOnChain && !onChainSecurity.hasCoinMetadata && resolved.symbol !== 'SUI') {
      chainFlags.push({
        code: 'MISSING_SUI_COIN_METADATA',
        severity: 'warning',
        message: 'On-chain Sui CoinMetadata<T> object was not found for this Move coin type.',
        penaltyPoints: 18,
      });
    }
    if (onChainSecurity.checkedOnChain && onChainSecurity.totalSupplyRaw === '0') {
      chainFlags.push({
        code: 'ZERO_ONCHAIN_SUPPLY',
        severity: 'critical',
        message: 'Sui RPC reports zero circulating supply for this coin type.',
        penaltyPoints: 45,
        hardBlock: true,
      });
    }
    if (
      onChainSecurity.checkedOnChain &&
      onChainSecurity.packageImmutable === false &&
      !resolved.exemptFromUpgradePenalty
    ) {
      chainFlags.push({
        code: 'MOVE_PACKAGE_UPGRADEABLE',
        severity: 'warning',
        message: 'Move package owner is not marked Immutable; verify UpgradeCap governance before large swaps.',
        penaltyPoints: 14,
      });
    }

    const riskEval = evaluateSharedTokenRisk({
      priceUsd,
      totalReserveUsd,
      gtScore: overview?.gtScore ?? null,
      top10HolderPct: overview?.top10HolderPct ?? null,
      ohlcvVolatilityPct24h: volatility24h,
      chainFlags,
      policy: policyOverrides,
    });

    const symbol = (overview?.symbol || onChainSecurity.metadataSymbol || resolved.symbol).toUpperCase();
    const name = overview?.name || onChainSecurity.metadataName || resolved.name;
    const geckoUrl =
      overview?.geckoTerminalTokenUrl ||
      `https://www.geckoterminal.com/sui-network/tokens/${encodeURIComponent(resolved.coinType)}`;
    const cgUrl = cgId ? `https://www.coingecko.com/en/coins/${encodeURIComponent(cgId)}` : null;

    const memoLines = [
      `**${name} (${symbol}) — Sui Due-Diligence Memo**`,
      `Verdict: **${riskEval.verdict}** · Composite Risk: **${riskEval.riskScore}/100**`,
      `Spot: [${fmtUsd(priceUsd)}](${cgUrl || geckoUrl}) · 24h: ${fmtPct(priceChange24hPct)} · 7d: ${fmtPct(selfMarket?.change7dPct)} · 30d: ${fmtPct(selfMarket?.change30dPct)}`,
      `DEX Liquidity: [${fmtUsd(totalReserveUsd)}](${geckoUrl}) · 24h Vol: ${fmtUsd(volume24hUsd)} · MCap: ${fmtUsd(marketCapUsd)}`,
      `Sui Move Security ([Suiscan](${onChainSecurity.explorerUrl})): Metadata ${onChainSecurity.hasCoinMetadata ? 'Verified' : 'Unverified'} · Package ${onChainSecurity.packageImmutable === true ? 'Immutable' : onChainSecurity.packageImmutable === false ? 'Mutable/Shared' : 'Unverified'}${overview?.top10HolderPct !== null && overview?.top10HolderPct !== undefined ? ` · Top-10 Share ${overview.top10HolderPct.toFixed(1)}%` : ''}`,
      riskEval.flags.length > 0
        ? `Risk Flags: ${riskEval.flags.map((f) => `[${f.severity.toUpperCase()}] ${f.message}`).join(' | ')}`
        : 'Risk Flags: None triggered under current Sui guard policy.',
    ];

    return {
      ok: true,
      chain: 'sui',
      verdict: riskEval.verdict,
      riskScore: riskEval.riskScore,
      token: {
        coinType: resolved.coinType,
        name,
        symbol,
        coingeckoCoinId: cgId,
        priceUsd,
        priceChange24hPct,
        change7dPct: selfMarket?.change7dPct ?? null,
        change30dPct: selfMarket?.change30dPct ?? null,
        athUsd: selfMarket?.athUsd ?? null,
        athChangePct: selfMarket?.athChangePct ?? null,
        volume24hUsd,
        marketCapUsd,
        fdvUsd: overview?.fdvUsd ?? null,
        totalReserveUsd,
        gtScore: overview?.gtScore ?? null,
        holdersCount: overview?.holdersCount ?? null,
        top10HolderPct: overview?.top10HolderPct ?? null,
        topPools: overview?.topPools || [],
        onChainSecurity,
        categoryComparables:
          peerRows.length > 0
            ? {
                categoryName: 'Sui Ecosystem',
                peers: peerRows.map((p) => ({
                  symbol: p.symbol,
                  name: p.name,
                  priceUsd: p.priceUsd,
                  marketCapUsd: p.marketCapUsd,
                  priceChange24hPct: p.change24hPct,
                  url: p.url,
                })),
              }
            : null,
        sourceLinks: {
          coinGeckoUrl: cgUrl,
          geckoTerminalTokenUrl: geckoUrl,
          suiscanCoinUrl: onChainSecurity.explorerUrl,
        },
      },
      flags: riskEval.flags,
      summary: `${symbol} Sui audit verdict: ${riskEval.verdict} (risk ${riskEval.riskScore}/100, spot ${fmtUsd(priceUsd)}, liquidity ${fmtUsd(totalReserveUsd)}).`,
      memo: memoLines.join('\n'),
      policyApplied: riskEval.policyApplied,
      citations,
      attribution: 'Data powered by CoinGecko API & Sui RPC',
    };
  }

  /**
   * 2. Sui Pre-Execution Price-Sanity Guard (`sui_price_guard`)
   * Races live Sui aggregator quotes (Cetus / Aftermath / 7K / Bluefin / DeepBook) against CoinGecko fair value.
   */
  async checkSuiPriceSanity(params: {
    fromAsset: string;
    toAsset: string;
    amountIn: number;
    quotedOutputOverride?: number;
    quoteSourceOverride?: string;
    maxSpreadPctOverride?: number;
  }): Promise<SuiPriceSanityReport> {
    const fromMeta = await this.resolveSuiToken(params.fromAsset);
    const toMeta = await this.resolveSuiToken(params.toAsset);
    const citations: SharedCoinGeckoCitation[] = [];

    const maxBps =
      typeof params.maxSpreadPctOverride === 'number' && Number.isFinite(params.maxSpreadPctOverride)
        ? spreadPctToBps(params.maxSpreadPctOverride)
        : this.maxPriceDeviationBps;

    const cgIds = [fromMeta.coingeckoId, toMeta.coingeckoId].filter(Boolean);
    const [pricesRes, fromOvRes, toOvRes] = await Promise.allSettled([
      cgIds.length > 0 ? this.cg.fetchCoinGeckoMarketsByIds(cgIds) : Promise.resolve(null),
      !fromMeta.coingeckoId ? this.cg.fetchTokenOverview('sui-network', fromMeta.coinType) : Promise.resolve(null),
      !toMeta.coingeckoId ? this.cg.fetchTokenOverview('sui-network', toMeta.coinType) : Promise.resolve(null),
    ]);

    let inputPriceUsd: number | null = isStablecoinSymbol(fromMeta.symbol) ? 1 : null;
    let outputPriceUsd: number | null = isStablecoinSymbol(toMeta.symbol) ? 1 : null;

    if (pricesRes.status === 'fulfilled' && pricesRes.value) {
      citations.push(pricesRes.value.citation);
      for (const row of pricesRes.value.rows) {
        if (row.id === fromMeta.coingeckoId && row.priceUsd) inputPriceUsd = row.priceUsd;
        if (row.id === toMeta.coingeckoId && row.priceUsd) outputPriceUsd = row.priceUsd;
      }
    }
    if (fromOvRes.status === 'fulfilled' && fromOvRes.value?.priceUsd) {
      inputPriceUsd = fromOvRes.value.priceUsd;
      citations.push(...fromOvRes.value.citations);
    }
    if (toOvRes.status === 'fulfilled' && toOvRes.value?.priceUsd) {
      outputPriceUsd = toOvRes.value.priceUsd;
      citations.push(...toOvRes.value.citations);
    }

    let quotedOutputAmount: number | null =
      typeof params.quotedOutputOverride === 'number' && params.quotedOutputOverride > 0
        ? params.quotedOutputOverride
        : null;
    let quoteSource = params.quoteSourceOverride || 'Sui Spot Aggregator';

    if (quotedOutputAmount === null) {
      try {
        const routeQuote = await spotProtocolRouterSingleton.getBestSwapQuote({
          fromAsset: params.fromAsset,
          toAsset: params.toAsset,
          amount: params.amountIn,
        });
        if (routeQuote?.bestRoute && routeQuote.bestRoute.estimatedOutput > 0) {
          quotedOutputAmount = routeQuote.bestRoute.estimatedOutput;
          quoteSource = routeQuote.bestRoute.protocol.replace(/_/g, ' ').toUpperCase();
        }
      } catch {
        // leave quotedOutputAmount null -> handled gracefully by evaluateTradePriceSanity
      }
    }

    const evalRes = evaluateTradePriceSanity({
      inputSymbol: fromMeta.symbol,
      outputSymbol: toMeta.symbol,
      amountIn: params.amountIn,
      inputPriceUsd,
      outputPriceUsd,
      quotedOutputAmount,
      quoteSource,
      maxAllowedDeviationBps: maxBps,
    });

    return {
      ok: true,
      chain: 'sui',
      verdict: evalRes.verdict,
      allowed: evalRes.allowed,
      inputSymbol: fromMeta.symbol,
      outputSymbol: toMeta.symbol,
      fromCoinType: fromMeta.coinType,
      toCoinType: toMeta.coinType,
      amountIn: params.amountIn,
      inputPriceUsd,
      outputPriceUsd,
      expectedOutputAtCoingecko: evalRes.expectedOutputAtBenchmark,
      quotedOutputAmount: evalRes.quotedOutputAmount,
      deviationBps: evalRes.deviationBps,
      deviationPct: evalRes.deviationPct,
      maxAllowedDeviationBps: evalRes.maxAllowedDeviationBps,
      maxAllowedDeviationPct: evalRes.maxAllowedDeviationPct,
      quoteSource: evalRes.quoteSource,
      reasons: evalRes.reasons,
      citations,
      attribution: 'Data powered by CoinGecko API & Sui Aggregator Router',
    };
  }

  async executeGuardedSuiSwap(params: {
    fromAsset: string;
    toAsset: string;
    amountIn: number;
    quotedOutputOverride?: number;
    maxSpreadPctOverride?: number;
    slippageBps?: number;
  }): Promise<SuiGuardedSwapResult> {
    const guard = await this.checkSuiPriceSanity(params);
    if (!guard.allowed || guard.verdict === 'BLOCK') {
      return {
        ok: true,
        chain: 'sui',
        verdict: 'BLOCK',
        allowed: false,
        executed: false,
        executionStatus: 'BLOCKED_BY_COINGECKO_GUARD',
        guard,
        txDigest: null,
        explorerUrl: null,
        memo: `BLOCKED BEFORE SIGNING: ${guard.reasons.join(' ')}`,
        attribution: guard.attribution,
      };
    }

    const exec = await spotProtocolRouterSingleton.executeSpotSwap({
      fromAsset: params.fromAsset,
      toAsset: params.toAsset,
      amount: params.amountIn,
      slippageBps: params.slippageBps ?? Math.min(300, guard.maxAllowedDeviationBps),
    });

    const digest = typeof (exec as any)?.digest === 'string' ? (exec as any).digest : null;
    const isPendingProof = (exec as any)?.status === 'NEEDS_CLIENT_PROOF';
    return {
      ok: true,
      chain: 'sui',
      verdict: guard.verdict,
      allowed: true,
      executed: Boolean(digest),
      executionStatus: digest
        ? 'EXECUTED_ON_SUI'
        : isPendingProof
          ? 'AWAITING_ZK_SIGNER'
          : 'GUARD_PASSED_QUOTE_ONLY',
      guard,
      txDigest: digest,
      explorerUrl: digest ? `${SUI_EXPLORER_BASE_URL}/tx/${digest}` : null,
      executionPayload: exec as Record<string, any>,
      memo: digest
        ? `Guarded Sui swap executed (${params.amountIn} ${guard.inputSymbol} → ${guard.outputSymbol}, spread ${guard.deviationPct ?? 0}%).`
        : `Price guard passed (${guard.verdict}); ${isPendingProof ? 'awaiting client ZK proof signature.' : 'quote verified.'}`,
      attribution: guard.attribution,
    };
  }

  /**
   * 3. Sui "Why Did It Move?" Intelligence (`sui_why_moved`)
   */
  async explainWhySuiTokenMoved(tokenQuery: string): Promise<SuiWhyMovedReport> {
    const resolved = await this.resolveSuiToken(tokenQuery);
    const citations: SharedCoinGeckoCitation[] = [];

    const [ovRes, mktRes, catRes, newPoolsRes] = await Promise.allSettled([
      this.cg.fetchTokenOverview('sui-network', resolved.coinType),
      resolved.coingeckoId ? this.cg.fetchCoinGeckoMarketsByIds([resolved.coingeckoId]) : Promise.resolve(null),
      this.cg.fetchCategoryMoves(['sui', 'layer-1', 'smart-contract', 'defi', 'dex', 'meme']),
      this.cg.fetchNewOrTrendingPools('sui-network', { onlyNew: true, limit: 10 }),
    ]);

    const overview = ovRes.status === 'fulfilled' ? ovRes.value : null;
    if (overview) citations.push(...overview.citations);
    const selfMarket =
      mktRes.status === 'fulfilled' && mktRes.value?.rows?.[0] ? mktRes.value.rows[0] : null;
    if (mktRes.status === 'fulfilled' && mktRes.value) citations.push(mktRes.value.citation);
    const categoryMoves = catRes.status === 'fulfilled' ? catRes.value.categories : [];
    if (catRes.status === 'fulfilled') citations.push(catRes.value.citation);
    const newPools = newPoolsRes.status === 'fulfilled' ? newPoolsRes.value.pools : [];
    if (newPoolsRes.status === 'fulfilled') citations.push(newPoolsRes.value.citation);

    const topPools = overview?.topPools || [];
    const buys24h = topPools.reduce((acc, p) => acc + p.buys24h, 0);
    const sells24h = topPools.reduce((acc, p) => acc + p.sells24h, 0);
    const totalTx = buys24h + sells24h;
    const buyPressurePct = totalTx > 0 ? Number(((buys24h / totalTx) * 100).toFixed(1)) : null;

    const priceUsd = selfMarket?.priceUsd ?? overview?.priceUsd ?? null;
    const priceChange24hPct = selfMarket?.change24hPct ?? overview?.priceChange24hPct ?? null;
    const volume24hUsd = selfMarket?.volume24hUsd ?? overview?.volume24hUsd ?? null;
    const totalReserveUsd = overview?.totalReserveUsd ?? null;
    const turnoverRatio =
      volume24hUsd && totalReserveUsd && totalReserveUsd > 0
        ? Number((volume24hUsd / totalReserveUsd).toFixed(2))
        : null;

    const symbol = (overview?.symbol || resolved.symbol).toUpperCase();
    const name = overview?.name || resolved.name;
    const primaryUrl =
      selfMarket?.url ||
      overview?.geckoTerminalTokenUrl ||
      `https://www.geckoterminal.com/sui-network/tokens/${encodeURIComponent(resolved.coinType)}`;

    const topCat = categoryMoves[0];
    const flowLine =
      buyPressurePct !== null
        ? `Sui DEX order flow is ${buyPressurePct}% buy-side (${buys24h.toLocaleString('en-US')} buys vs ${sells24h.toLocaleString('en-US')} sells across ${topPools.length} top pools)`
        : 'Sui DEX buy/sell split is currently light';
    const catLine = topCat
      ? `Sector context: ${topCat.name} moved ${fmtPct(topCat.marketCapChange24hPct)} over 24h.`
      : '';

    const narrative = `${name} (${symbol}) is trading at ${fmtUsd(priceUsd)} (${fmtPct(priceChange24hPct)} 24h, ${fmtPct(selfMarket?.change7dPct)} 7d) on ${fmtUsd(volume24hUsd)} 24h volume. ${flowLine}${turnoverRatio !== null ? ` with ${turnoverRatio}x vol/liquidity turnover` : ''}. ${catLine} ${newPools.length} new Sui DEX pools launched recently.`.trim();

    return {
      ok: true,
      chain: 'sui',
      coinType: resolved.coinType,
      symbol,
      name,
      priceUsd,
      priceChange24hPct,
      change7dPct: selfMarket?.change7dPct ?? null,
      volume24hUsd,
      totalReserveUsd,
      buys24h,
      sells24h,
      buyPressurePct,
      turnoverRatio,
      categoryMoves,
      topPools,
      newSuiPoolsCount: newPools.length,
      narrative,
      primaryUrl,
      citations,
      attribution: 'Data powered by CoinGecko API',
    };
  }

  /**
   * 4. Sui New-Pool Scout & Wash-Trade Screener (`sui_pool_scout`)
   * Reuses shared `screenPoolMicrostructure` + optional Sui RPC CoinMetadata verification.
   */
  async scoutSuiPools(ruleOverrides?: Partial<SuiPoolScoutRules>): Promise<SuiPoolScoutReport> {
    const rules: SuiPoolScoutRules = {
      ...DEFAULT_SUI_SCOUT_RULES,
      ...(ruleOverrides || {}),
    };
    const citations: SharedCoinGeckoCitation[] = [];
    const { pools, citation } = await this.cg.fetchNewOrTrendingPools('sui-network', {
      onlyNew: rules.onlyNew,
      limit: 14,
    });
    citations.push(citation);

    const passedPools: SuiScreenedPool[] = [];
    const rejectedPools: SuiPoolScoutReport['rejectedPools'] = [];

    for (const pool of pools) {
      let recentTrades: SharedRecentTradesSummary | null = null;
      if (rules.checkRecentTrades && pool.reserveUsd >= rules.minReserveUsd * 0.5) {
        try {
          const tr = await this.cg.fetchPoolRecentTrades('sui-network', pool.address);
          recentTrades = tr.summary;
        } catch {
          // best-effort recent trade check
        }
      }

      const reasons = screenPoolMicrostructure(
        {
          reserveUsd: pool.reserveUsd,
          volume24hUsd: pool.volume24hUsd,
          txCount24h: pool.txCount24h,
          buys24h: pool.buys24h,
          sells24h: pool.sells24h,
          recentTrades,
        },
        rules
      );

      let hasCoinMetadata: boolean | null = null;
      if (rules.requireOnChainCoinMetadata && pool.baseTokenAddress.includes('::')) {
        try {
          const md = await this.mainnetRpc.getCoinMetadata({ coinType: pool.baseTokenAddress });
          hasCoinMetadata = Boolean(md);
          if (!hasCoinMetadata) {
            reasons.push({
              code: 'MISSING_SUI_COIN_METADATA',
              reason: 'Base token lacks verified on-chain Sui CoinMetadata<T>.',
            });
          }
        } catch {
          // ignore transient RPC errors during bulk screening
        }
      }

      if (reasons.length === 0) {
        passedPools.push({ ...pool, recentTrades, hasCoinMetadata });
      } else {
        rejectedPools.push({
          name: pool.name,
          dex: pool.dex,
          poolAddress: pool.address,
          poolUrl: pool.poolUrl,
          reserveUsd: pool.reserveUsd,
          volume24hUsd: pool.volume24hUsd,
          code: reasons[0]!.code,
          reason: reasons[0]!.reason,
          reasons,
        });
      }
    }

    const memoLines = [
      `**Sui Pool Scout Report** — Scanned ${pools.length} Sui DEX pools: **${passedPools.length} passed**, **${rejectedPools.length} dropped**.`,
      ...passedPools
        .slice(0, 5)
        .map(
          (p) =>
            `• [${p.name}](${p.poolUrl}) (${p.dex}) — Liq ${fmtUsd(p.reserveUsd)}, 24h Vol ${fmtUsd(p.volume24hUsd)}, ${p.txCount24h} txs`
        ),
    ];

    return {
      ok: true,
      chain: 'sui',
      rules,
      totalScanned: pools.length,
      passedCount: passedPools.length,
      rejectedCount: rejectedPools.length,
      passedPools,
      rejectedPools,
      memo: memoLines.join('\n'),
      citations,
      attribution: 'Data powered by CoinGecko API & Sui RPC',
    };
  }

  /**
   * 5. Sui Treasury / Wallet Balance & Concentration Audit (`sui_treasury_audit`)
   */
  async auditSuiTreasury(
    address: string,
    network: SuiNetworkId = 'mainnet'
  ): Promise<SuiTreasuryAuditReport> {
    const cleanAddr = String(address || '').trim();
    const rpc = network === 'testnet' ? this.testnetRpc : this.mainnetRpc;
    const citations: SharedCoinGeckoCitation[] = [];

    const rawBalances = await rpc.getAllBalances({ owner: cleanAddr });
    const cgIdsToPrice = new Set<string>(['sui', 'usd-coin', 'tether']);
    const resolvedBalances: Array<{
      coinType: string;
      symbol: string;
      decimals: number;
      coingeckoId: string;
      amount: number;
    }> = [];

    for (const b of rawBalances) {
      const rawTotal = BigInt(b.totalBalance || '0');
      if (rawTotal <= 0n) continue;
      const coinType = String(b.coinType || '');
      const structSym = coinType.split('::').pop()?.toUpperCase() || 'COIN';
      const canonical =
        Object.values(SUI_CANONICAL_TOKENS).find(
          (t) => t.coinType.toLowerCase() === coinType.toLowerCase()
        ) || SUI_CANONICAL_TOKENS[structSym];
      const decimals = canonical?.decimals ?? (structSym === 'USDC' || structSym === 'USDT' ? 6 : 9);
      const amount = Number(rawTotal) / Math.pow(10, decimals);
      const cgId = canonical?.coingeckoId || '';
      if (cgId) cgIdsToPrice.add(cgId);
      resolvedBalances.push({
        coinType,
        symbol: canonical?.symbol || structSym,
        decimals,
        coingeckoId: cgId,
        amount: Number(amount.toFixed(6)),
      });
    }

    const priceById = new Map<string, number>();
    try {
      const mkt = await this.cg.fetchCoinGeckoMarketsByIds([...cgIdsToPrice]);
      citations.push(mkt.citation);
      for (const r of mkt.rows) {
        if (r.priceUsd !== null) priceById.set(r.id, r.priceUsd);
      }
    } catch {
      // fallback to stablecoin $1 pricing
    }

    const prelimHoldings: SharedTreasuryHolding[] = resolvedBalances.map((rb) => {
      const stable = isStablecoinSymbol(rb.symbol);
      const priceUsd = rb.coingeckoId ? (priceById.get(rb.coingeckoId) ?? (stable ? 1 : null)) : stable ? 1 : null;
      const valueUsd = priceUsd !== null ? Number((rb.amount * priceUsd).toFixed(2)) : 0;
      return {
        assetId: rb.coinType,
        symbol: rb.symbol,
        amount: rb.amount,
        priceUsd,
        valueUsd,
        allocationPct: 0,
        isStablecoin: stable,
      };
    });

    const totalVal = prelimHoldings.reduce((acc, h) => acc + h.valueUsd, 0);
    const holdings = prelimHoldings
      .map((h) => ({
        coinType: h.assetId,
        symbol: h.symbol,
        amount: h.amount,
        priceUsd: h.priceUsd,
        valueUsd: h.valueUsd,
        allocationPct: totalVal > 0 ? Number(((h.valueUsd / totalVal) * 100).toFixed(2)) : 0,
        isStablecoin: h.isStablecoin,
      }))
      .sort((a, b) => b.valueUsd - a.valueUsd || b.amount - a.amount);

    const policyEval = evaluateTreasuryPolicyBreaches(
      holdings.map((h) => ({ ...h, assetId: h.coinType })),
      {
        minStablecoinPct: 25,
        maxSingleTokenPct: 65,
        monthlyBurnUsd: 0,
        minRunwayMonths: 6,
        maxTradeImpactBps: 50,
      }
    );

    const alerts: SuiTreasuryAuditReport['alerts'] = policyEval.breaches.map((msg) => ({
      severity: msg.includes('exceeding') || msg.includes('below') ? 'warning' : 'info',
      code: msg.includes('Stablecoin') ? 'LOW_STABLECOIN_BUFFER' : 'CONCENTRATION_RISK',
      message: msg,
    }));

    const suiHolding = holdings.find((h) => h.symbol.toUpperCase() === 'SUI');

    return {
      ok: true,
      chain: 'sui',
      network,
      address: cleanAddr,
      totalValueUsd: policyEval.totalValueUsd,
      suiBalance: suiHolding?.amount ?? 0,
      stablecoinValueUsd: policyEval.stablecoinValueUsd,
      stablecoinPct: policyEval.stablecoinPct,
      maxSingleAssetPct: policyEval.maxSingleAssetPct,
      holdings,
      alerts,
      explorerUrl: `https://suiscan.xyz/${network}/account/${encodeURIComponent(cleanAddr)}`,
      citations,
      attribution: 'Data powered by Sui RPC & CoinGecko API',
    };
  }
}

export const suiGuardServiceSingleton = new SuiGuardService();
