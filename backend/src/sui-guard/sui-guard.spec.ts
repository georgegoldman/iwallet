import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { MultiSigPublicKey } from '@mysten/sui/multisig';
import {
  classifyTurnDomains,
  selectScopedToolsForTurn,
} from '../agent/context-engine.js';
import { MCP_TOOLS, MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import {
  executeSuiManageAlerts,
  executeSuiMultisigTreasury,
  executeSuiPoolScout,
  executeSuiPriceGuard,
  executeSuiTokenDueDiligence,
  executeSuiTreasuryAudit,
  executeSuiWhyMoved,
} from '../mcp/tools/sui-guard.tool.js';
import {
  evaluateTradePriceSanity,
  spreadPctToBps,
} from '../shared/price-guard.engine.js';
import {
  evaluateSharedTokenRisk,
  screenPoolMicrostructure,
} from '../shared/risk-scoring.engine.js';
import {
  computePoolLiquidityTwapSizing,
  evaluateTreasuryPolicyBreaches,
} from '../shared/treasury-policy.engine.js';
import { autoSynthesizeVisualizationsFromSteps } from '../visualization/auto-visualizer.service.js';
import { SuiAlertBriefService } from './sui-alert-brief.service.js';
import { SuiGuardService } from './sui-guard.service.js';
import { SuiMultisigTreasuryService } from './sui-multisig-treasury.service.js';

function createMockSharedCgClient() {
  return {
    fetchTokenOverview: async (_network: any, coinType: string) => ({
      network: 'sui-network' as const,
      address: coinType,
      name: 'DeepBook Protocol',
      symbol: 'DEEP',
      decimals: 6,
      coingeckoCoinId: 'deep',
      priceUsd: 0.2,
      priceChange24hPct: 12.4,
      volume24hUsd: 42_000_000,
      fdvUsd: 2_000_000_000,
      marketCapUsd: 500_000_000,
      totalReserveUsd: 8_500_000,
      gtScore: 84,
      holdersCount: 18_500,
      top10HolderPct: 28.5,
      websites: ['https://deepbook.tech'],
      topPools: [
        {
          address: '0xpool1',
          name: 'DEEP / SUI',
          dex: 'cetus',
          baseTokenAddress: coinType,
          baseTokenSymbol: 'DEEP',
          quoteTokenSymbol: 'SUI',
          priceUsd: 0.2,
          reserveUsd: 5_200_000,
          volume24hUsd: 26_000_000,
          priceChange24hPct: 12.4,
          buys24h: 3200,
          sells24h: 2100,
          txCount24h: 5300,
          poolCreatedAt: '2025-01-01T00:00:00Z',
          poolUrl: 'https://www.geckoterminal.com/sui-network/pools/0xpool1',
        },
        {
          address: '0xpool2',
          name: 'DEEP / USDC',
          dex: 'bluefin',
          baseTokenAddress: coinType,
          baseTokenSymbol: 'DEEP',
          quoteTokenSymbol: 'USDC',
          priceUsd: 0.2,
          reserveUsd: 3_300_000,
          volume24hUsd: 16_000_000,
          priceChange24hPct: 11.9,
          buys24h: 1900,
          sells24h: 1400,
          txCount24h: 3300,
          poolCreatedAt: '2025-01-02T00:00:00Z',
          poolUrl: 'https://www.geckoterminal.com/sui-network/pools/0xpool2',
        },
      ],
      geckoTerminalTokenUrl: `https://www.geckoterminal.com/sui-network/tokens/${encodeURIComponent(coinType)}`,
      coinGeckoUrl: 'https://www.coingecko.com/en/coins/deep',
      citations: [
        {
          provider: 'CoinGecko API' as const,
          plan: 'analyst-pro' as const,
          endpoint: '/networks/sui-network/tokens/deep',
          fetchedAt: new Date().toISOString(),
          attributionUrl: 'https://www.coingecko.com/en/api',
        },
      ],
    }),
    fetchCoinGeckoMarketsByIds: async (ids: string[]) => ({
      rows: [
        {
          id: 'sui',
          symbol: 'SUI',
          name: 'Sui',
          priceUsd: 3.5,
          marketCapUsd: 10_500_000_000,
          volume24hUsd: 1_200_000_000,
          change24hPct: 4.2,
          change7dPct: 11.4,
          change30dPct: 22.1,
          high24hUsd: 3.6,
          low24hUsd: 3.3,
          athUsd: 5.35,
          athChangePct: -34.5,
          url: 'https://www.coingecko.com/en/coins/sui',
        },
        {
          id: 'deep',
          symbol: 'DEEP',
          name: 'DeepBook Protocol',
          priceUsd: 0.2,
          marketCapUsd: 500_000_000,
          volume24hUsd: 42_000_000,
          change24hPct: 12.4,
          change7dPct: 18.2,
          change30dPct: 35.0,
          high24hUsd: 0.21,
          low24hUsd: 0.178,
          athUsd: 0.34,
          athChangePct: -41.1,
          url: 'https://www.coingecko.com/en/coins/deep',
        },
        {
          id: 'cetus-protocol',
          symbol: 'CETUS',
          name: 'Cetus Protocol',
          priceUsd: 0.32,
          marketCapUsd: 190_000_000,
          volume24hUsd: 24_000_000,
          change24hPct: 6.1,
          change7dPct: 9.0,
          change30dPct: 14.5,
          high24hUsd: 0.33,
          low24hUsd: 0.3,
          athUsd: 0.49,
          athChangePct: -34.6,
          url: 'https://www.coingecko.com/en/coins/cetus-protocol',
        },
        {
          id: 'usd-coin',
          symbol: 'USDC',
          name: 'USD Coin',
          priceUsd: 1.0,
          marketCapUsd: 50_000_000_000,
          volume24hUsd: 6_000_000_000,
          change24hPct: 0.01,
          change7dPct: 0,
          change30dPct: 0,
          high24hUsd: 1.001,
          low24hUsd: 0.999,
          athUsd: 1.17,
          athChangePct: -14.5,
          url: 'https://www.coingecko.com/en/coins/usd-coin',
        },
      ].filter((r) => ids.includes(r.id) || ids.length === 0),
      citation: {
        provider: 'CoinGecko API' as const,
        plan: 'analyst-pro' as const,
        endpoint: '/coins/markets',
        fetchedAt: new Date().toISOString(),
        attributionUrl: 'https://www.coingecko.com/en/api',
      },
    }),
    fetchCategoryMoves: async () => ({
      categories: [
        {
          id: 'sui-ecosystem',
          name: 'Sui Ecosystem',
          marketCapChange24hPct: 5.8,
          volume24hUsd: 2_100_000_000,
          marketCapUsd: 14_000_000_000,
          url: 'https://www.coingecko.com/en/categories/sui-ecosystem',
        },
        {
          id: 'smart-contract-platform',
          name: 'Smart Contract Platform',
          marketCapChange24hPct: 2.1,
          volume24hUsd: 28_000_000_000,
          marketCapUsd: 900_000_000_000,
          url: 'https://www.coingecko.com/en/categories/smart-contract-platform',
        },
      ],
      citation: {
        provider: 'CoinGecko API' as const,
        plan: 'analyst-pro' as const,
        endpoint: '/coins/categories',
        fetchedAt: new Date().toISOString(),
        attributionUrl: 'https://www.coingecko.com/en/api',
      },
    }),
    fetchNewOrTrendingPools: async () => ({
      pools: [
        {
          address: '0xgood1',
          name: 'DEEP / SUI',
          dex: 'cetus',
          baseTokenAddress: '0xdeeb::deep::DEEP',
          baseTokenSymbol: 'DEEP',
          quoteTokenSymbol: 'SUI',
          priceUsd: 0.2,
          reserveUsd: 1_200_000,
          volume24hUsd: 480_000,
          priceChange24hPct: 12.4,
          buys24h: 410,
          sells24h: 290,
          txCount24h: 700,
          poolCreatedAt: new Date().toISOString(),
          poolUrl: 'https://www.geckoterminal.com/sui-network/pools/0xgood1',
        },
        {
          address: '0xgood2',
          name: 'CETUS / USDC',
          dex: 'bluefin',
          baseTokenAddress: '0x0686::cetus::CETUS',
          baseTokenSymbol: 'CETUS',
          quoteTokenSymbol: 'USDC',
          priceUsd: 0.32,
          reserveUsd: 780_000,
          volume24hUsd: 290_000,
          priceChange24hPct: 6.1,
          buys24h: 240,
          sells24h: 190,
          txCount24h: 430,
          poolCreatedAt: new Date().toISOString(),
          poolUrl: 'https://www.geckoterminal.com/sui-network/pools/0xgood2',
        },
        {
          address: '0xbad1',
          name: 'SCAM / SUI',
          dex: 'turbos',
          baseTokenAddress: '0xdead::scam::SCAM',
          baseTokenSymbol: 'SCAM',
          quoteTokenSymbol: 'SUI',
          priceUsd: 0.001,
          reserveUsd: 90_000,
          volume24hUsd: 45_000,
          priceChange24hPct: 95,
          buys24h: 42,
          sells24h: 0,
          txCount24h: 42,
          poolCreatedAt: new Date().toISOString(),
          poolUrl: 'https://www.geckoterminal.com/sui-network/pools/0xbad1',
        },
      ],
      citation: {
        provider: 'CoinGecko API' as const,
        plan: 'analyst-pro' as const,
        endpoint: '/networks/sui-network/trending_pools',
        fetchedAt: new Date().toISOString(),
        attributionUrl: 'https://www.coingecko.com/en/api',
      },
    }),
    fetchPoolRecentTrades: async (_network: any, poolAddress: string) => ({
      summary:
        poolAddress === '0xbad1'
          ? { totalTrades: 20, uniqueTradersCount: 1, buyCount: 20, sellCount: 0, buyVolumeUsd: 4000, sellVolumeUsd: 0 }
          : { totalTrades: 24, uniqueTradersCount: 14, buyCount: 14, sellCount: 10, buyVolumeUsd: 18000, sellVolumeUsd: 12000 },
      citation: {
        provider: 'CoinGecko API' as const,
        plan: 'analyst-pro' as const,
        endpoint: `/networks/sui-network/pools/${poolAddress}/trades`,
        fetchedAt: new Date().toISOString(),
        attributionUrl: 'https://www.coingecko.com/en/api',
      },
    }),
  } as any;
}

function createMockSuiRpc() {
  return {
    getCoinMetadata: async () => ({
      id: '0xmeta',
      decimals: 6,
      name: 'DeepBook Protocol',
      symbol: 'DEEP',
      description: 'DeepBook',
      iconUrl: null,
    }),
    getTotalSupply: async () => ({ value: '10000000000000000' }),
    getObject: async () => ({ data: { owner: 'Immutable', type: 'package' } }),
    getAllBalances: async () => [
      { coinType: '0x2::sui::SUI', totalBalance: String(50_000n * 1_000_000_000n) }, // 50,000 SUI ($175,000)
      {
        coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
        totalBalance: String(25_000n * 1_000_000n), // 25,000 USDC ($25,000 -> 12.5% stables -> breaches 25% floor!)
      },
    ],
  } as any;
}

test('Shared chain-agnostic core engines compute deterministic risk, spread guard, pool screening, and TWAP sizing', () => {
  // 1. Price guard blocks 8% bad quote under 1.5% cap and allows 0.4% tight quote
  const blocked = evaluateTradePriceSanity({
    inputSymbol: 'SUI',
    outputSymbol: 'DEEP',
    amountIn: 100,
    inputPriceUsd: 3.5,
    outputPriceUsd: 0.2,
    quotedOutputAmount: 1610, // fair = 1750 -> -8%
    quoteSource: 'CETUS',
    maxAllowedDeviationBps: spreadPctToBps(1.5),
  });
  assert.equal(blocked.verdict, 'BLOCK');
  assert.equal(blocked.allowed, false);
  assert.ok((blocked.deviationBps ?? 0) <= -790);

  const allowed = evaluateTradePriceSanity({
    inputSymbol: 'SUI',
    outputSymbol: 'DEEP',
    amountIn: 100,
    inputPriceUsd: 3.5,
    outputPriceUsd: 0.2,
    quotedOutputAmount: 1743, // -0.4%
    quoteSource: 'CETUS',
    maxAllowedDeviationBps: 150,
  });
  assert.equal(allowed.verdict, 'ALLOW');
  assert.equal(allowed.allowed, true);

  // 2. Shared risk scorer merges chain-unique flags with market microstructure
  const risk = evaluateSharedTokenRisk({
    priceUsd: 0.002,
    totalReserveUsd: 4000,
    gtScore: 22,
    top10HolderPct: 82,
    ohlcvVolatilityPct24h: 65,
    chainFlags: [
      {
        code: 'MOVE_PACKAGE_UPGRADEABLE',
        severity: 'warning',
        message: 'Upgradeable package',
        penaltyPoints: 14,
      },
    ],
  });
  assert.equal(risk.verdict, 'BLOCK');
  assert.ok(risk.riskScore >= 70);

  // 3. Shared wash-trading + one-sided sell-lock pool screener
  const rejects = screenPoolMicrostructure(
    {
      reserveUsd: 80_000,
      volume24hUsd: 30_000,
      txCount24h: 50,
      buys24h: 50,
      sells24h: 0,
      recentTrades: { totalTrades: 15, uniqueTradersCount: 1, buyCount: 15, sellCount: 0 },
    },
    {
      minReserveUsd: 25_000,
      minVolume24hUsd: 10_000,
      minTx24h: 25,
      checkRecentTrades: true,
      minUniqueRecentTraders: 3,
    }
  );
  assert.ok(rejects.some((r) => r.code === 'ONE_SIDED_SELL_LOCK'));
  assert.ok(rejects.some((r) => r.code === 'WASH_TRADING'));

  // 4. Shared treasury policy breach + TWAP tranche sizing
  const breachEval = evaluateTreasuryPolicyBreaches(
    [
      { assetId: '0x2::sui::SUI', symbol: 'SUI', amount: 50_000, priceUsd: 3.5, valueUsd: 175_000, allocationPct: 87.5, isStablecoin: false },
      { assetId: '0xusdc', symbol: 'USDC', amount: 25_000, priceUsd: 1, valueUsd: 25_000, allocationPct: 12.5, isStablecoin: true },
    ],
    {
      minStablecoinPct: 25,
      maxSingleTokenPct: 65,
      monthlyBurnUsd: 10_000,
      minRunwayMonths: 6,
      maxTradeImpactBps: 50,
    }
  );
  assert.equal(breachEval.breachesDetected, true);
  assert.equal(breachEval.breaches.length, 3);
  assert.equal(breachEval.runwayMonths, 2.5);
  assert.ok(breachEval.recommendedRebalanceUsd >= 35_000);

  const twap = computePoolLiquidityTwapSizing({
    sellSymbol: 'SUI',
    sellPriceUsd: 3.5,
    rebalanceUsd: 100_000,
    deepestPoolReserveUsd: 2_000_000, // 100k / 1M = 1000 bps > 50 bps -> SPLIT_TWAP!
    maxAllowedImpactBps: 50,
  });
  assert.equal(twap.executionStrategy, 'SPLIT_TWAP');
  assert.ok(twap.recommendedTranches >= 2);
});

test('All 7 Sui Guard / Watcher / MultiSig Treasury tools execute end-to-end, route cleanly without Solana bleed, and auto-visualize', async () => {
  const cg = createMockSharedCgClient();
  const rpc = createMockSuiRpc();
  const guard = new SuiGuardService({ cgClient: cg, mainnetRpc: rpc, testnetRpc: rpc });
  const alerts = new SuiAlertBriefService(guard);
  const treasury = new SuiMultisigTreasuryService(guard, alerts, cg);

  // 1. Sui Due Diligence
  const ddRaw = await executeSuiTokenDueDiligence({ token: 'DEEP' }, { guard });
  const dd = JSON.parse(ddRaw.content[0]!.text);
  assert.equal(dd.ok, true);
  assert.equal(dd.chain, 'sui');
  assert.equal(dd.verdict, 'ALLOW');
  assert.equal(dd.token.onChainSecurity.packageImmutable, true);

  // 2. Sui Price Guard: blocks bad quote BEFORE signing, updates spread config
  const guardBlockedRaw = await executeSuiPriceGuard(
    {
      action: 'execute_guarded_swap',
      fromAsset: 'SUI',
      toAsset: 'DEEP',
      amountIn: 10,
      quotedOutputOverride: 150, // fair = 175 -> -14.3% -> BLOCK!
    },
    { guard }
  );
  const guardBlocked = JSON.parse(guardBlockedRaw.content[0]!.text);
  assert.equal(guardBlocked.verdict, 'BLOCK');
  assert.equal(guardBlocked.executed, false);
  assert.equal(guardBlocked.executionStatus, 'BLOCKED_BY_COINGECKO_GUARD');

  const updatedCfgRaw = await executeSuiPriceGuard({ action: 'update_config', maxSpreadPct: 2.5 }, { guard });
  assert.equal(JSON.parse(updatedCfgRaw.content[0]!.text).maxPriceDeviationBps, 250);

  // 3. Sui Why Moved
  const whyRaw = await executeSuiWhyMoved({ token: 'DEEP' }, { guard });
  const why = JSON.parse(whyRaw.content[0]!.text);
  assert.equal(why.ok, true);
  assert.equal(why.chain, 'sui');
  assert.ok(why.buyPressurePct > 50);

  // 4. Sui Pool Scout drops wash-traded / sell-locked pool and keeps clean Sui pools
  const scoutRaw = await executeSuiPoolScout({ pushNotification: true }, { guard, alerts });
  const scout = JSON.parse(scoutRaw.content[0]!.text);
  assert.equal(scout.ok, true);
  assert.equal(scout.passedCount, 2);
  assert.equal(scout.rejectedCount, 1);
  assert.equal(scout.rejectedPools[0].code, 'ONE_SIDED_SELL_LOCK');
  assert.ok(alerts.getFeed().length >= 1);

  // 5. Sui Watchlist & Alerts Manager
  const addRes = JSON.parse(
    (await executeSuiManageAlerts({ action: 'add_watched_items', tokens: ['SCA', 'BLUE'] }, { alerts, treasury })).content[0]!.text
  );
  assert.ok(addRes.watchlistTokens.includes('SCA'));
  assert.ok(addRes.watchlistTokens.includes('BLUE'));
  const spikeRes = JSON.parse(
    (await executeSuiManageAlerts({ action: 'check_spikes_now' }, { alerts, treasury })).content[0]!.text
  );
  assert.equal(spikeRes.ok, true);
  assert.ok(spikeRes.triggeredAlerts.length >= 1);

  // 6. Sui Treasury Audit + Native Sui k-of-n MultiSig Policy & Unsigned PTB Draft
  const k1 = new Ed25519Keypair().getPublicKey();
  const k2 = new Ed25519Keypair().getPublicKey();
  const derivedMs = MultiSigPublicKey.fromPublicKeys({
    threshold: 2,
    publicKeys: [
      { publicKey: k1, weight: 1 },
      { publicKey: k2, weight: 1 },
    ],
  }).toSuiAddress();

  treasury.updatePolicy({
    targetAddress: derivedMs,
    threshold: 2,
    signers: [
      { label: 'Signer 1', weight: 1, scheme: 'ED25519', publicKeyBase64: Buffer.from(k1.toRawBytes()).toString('base64') },
      { label: 'Signer 2', weight: 1, scheme: 'ED25519', publicKeyBase64: Buffer.from(k2.toRawBytes()).toString('base64') },
    ],
    monthlyBurnUsd: 10_000,
    minRunwayMonths: 6,
    autoDraftProposal: true,
  });

  const auditRaw = await executeSuiTreasuryAudit({ address: derivedMs }, { guard });
  const audit = JSON.parse(auditRaw.content[0]!.text);
  assert.equal(audit.ok, true);
  assert.equal(audit.totalValueUsd, 200_000);
  assert.equal(audit.stablecoinPct, 12.5);

  const checkRaw = await executeSuiMultisigTreasury({ action: 'check_now' }, { treasury });
  const check = JSON.parse(checkRaw.content[0]!.text);
  assert.equal(check.ok, true);
  assert.equal(check.multisig.derivedMultisigAddress, derivedMs);
  assert.equal(check.multisig.addressMatchesSigners, true);
  assert.equal(check.breachesDetected, true);
  assert.ok(check.proposal?.unsignedPtbBase64?.length > 8);

  // 7. ContextEngine routes Sui Guard prompts strictly to sui_* tools (never solana_coingecko_*)
  const fullTools = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));

  const suiChecks: Array<[string, string]> = [
    ['Run due diligence rug check on DEEP on Sui', 'sui_token_due_diligence'],
    ['Check price sanity for swapping 10 SUI to CETUS', 'sui_price_guard'],
    ['Why did DEEP move today on Sui?', 'sui_why_moved'],
    ['Scout new Sui DEX pools', 'sui_pool_scout'],
    ['Add WAL to my Sui watchlist', 'sui_manage_alerts'],
    ['Audit Sui treasury 0x1111111111111111111111111111111111111111111111111111111111111111', 'sui_treasury_audit'],
    ['Configure my Sui MultiSig treasury rebalance policy', 'sui_multisig_treasury'],
  ];
  for (const [prompt, expectedTool] of suiChecks) {
    assert.ok(MCP_TOOLS_BY_NAME.has(expectedTool));
    const domains = classifyTurnDomains(prompt);
    const scoped = selectScopedToolsForTurn(fullTools, domains, prompt).map((t) =>
      t.type === 'function' ? t.function.name : ''
    );
    assert.ok(scoped.includes(expectedTool), `Expected ${expectedTool} for "${prompt}", got ${JSON.stringify(scoped)}`);
    assert.equal(
      scoped.some((n) => n.startsWith('solana_')),
      false,
      `Sui prompt "${prompt}" must NOT mount Solana tools, got ${JSON.stringify(scoped)}`
    );
  }

  // 8. Autonomous ECharts 6 visualization works across Sui Guard tools
  const ddCharts = autoSynthesizeVisualizationsFromSteps(
    [{ tool: 'sui_token_due_diligence', args: { token: 'DEEP' }, result: ddRaw.content[0]!.text }],
    []
  );
  assert.equal(ddCharts.length, 1);
  assert.match(ddCharts[0]!.title, /DEEP Sui Due-Diligence/);

  const guardCharts = autoSynthesizeVisualizationsFromSteps(
    [{ tool: 'sui_price_guard', args: {}, result: guardBlockedRaw.content[0]!.text }],
    []
  );
  assert.equal(guardCharts.length, 1);
  assert.match(guardCharts[0]!.title, /Sui Price-Sanity Guard/);

  const scoutCharts = autoSynthesizeVisualizationsFromSteps(
    [{ tool: 'sui_pool_scout', args: {}, result: scoutRaw.content[0]!.text }],
    []
  );
  assert.equal(scoutCharts.length, 1);
  assert.match(scoutCharts[0]!.title, /Sui DEX Screened Pools/);

  const treasuryCharts = autoSynthesizeVisualizationsFromSteps(
    [{ tool: 'sui_treasury_audit', args: {}, result: auditRaw.content[0]!.text }],
    []
  );
  assert.equal(treasuryCharts.length, 1);
  assert.match(treasuryCharts[0]!.title, /Sui Treasury Risk & Allocation Audit/);
});
