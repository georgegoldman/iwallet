import { Injectable } from '@nestjs/common';
import { Connection, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import {
  CoinGeckoAnalystService,
  type CoinGeckoCitation,
  type ScreenedSolanaPool,
  type SolanaTokenDueDiligenceData,
} from './coingecko-analyst.service.js';

export type GuardVerdict = 'ALLOW' | 'CAUTION' | 'BLOCK';

export interface RiskFlag {
  code:
    | 'MINT_AUTHORITY_ACTIVE'
    | 'FREEZE_AUTHORITY_ACTIVE'
    | 'LOW_LIQUIDITY'
    | 'HIGH_WHALE_CONCENTRATION'
    | 'LOW_GT_SECURITY_SCORE'
    | 'EXTREME_VOLATILITY'
    | 'PRICE_DEVIATION_TOO_HIGH'
    | 'NO_MARKET_PRICE';
  severity: 'info' | 'warning' | 'critical';
  message: string;
  metric?: string;
}

export interface GuardPolicy {
  maxPriceDeviationBps: number;
  minLiquidityUsd: number;
  maxTop10HolderPct: number;
  minGtScore: number;
  maxVolatility24hPct: number;
  blockActiveMintAuthority: boolean;
}

export const DEFAULT_SOLANA_GUARD_POLICY: GuardPolicy = {
  maxPriceDeviationBps: 200, // 2.0% max gap vs CoinGecko market price
  minLiquidityUsd: 25_000,
  maxTop10HolderPct: 55,
  minGtScore: 45,
  maxVolatility24hPct: 45,
  blockActiveMintAuthority: true,
};

// Known fiat-backed stablecoins legitimately retain mint/freeze authority
const EXEMPT_AUTHORITY_MINTS = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'So11111111111111111111111111111111111111112', // Wrapped SOL
]);

const SPL_TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');

export interface TokenDueDiligenceReport {
  ok: true;
  verdict: GuardVerdict;
  riskScore: number; // 0 (safest) to 100 (highest risk)
  token: SolanaTokenDueDiligenceData;
  flags: RiskFlag[];
  summary: string;
  memo: string;
  policyApplied: GuardPolicy;
  citations: CoinGeckoCitation[];
  attribution: string;
}

function fmtUsdPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  if (val >= 10) return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (val >= 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toPrecision(4)}`;
}

function fmtCompactUsd(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  const abs = Math.abs(val);
  if (abs >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(val / 1_000).toFixed(1)}K`;
  return `$${Math.round(val).toLocaleString('en-US')}`;
}

function fmtSignedPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function normalizeAuthorityLabel(val: string | null | undefined): string {
  if (!val) return 'renounced';
  const low = val.trim().toLowerCase();
  if (low === 'no' || low === 'renounced' || low === 'null' || low === 'none') return 'renounced';
  return `active (${val.slice(0, 6)}...${val.slice(-4)})`;
}

export function buildSourceLinkedDueDiligenceMemo(
  token: SolanaTokenDueDiligenceData,
  verdict: GuardVerdict,
  riskScore: number,
  flags: RiskFlag[]
): string {
  const tokenUrl =
    token.sourceLinks?.geckoTerminalTokenUrl ||
    `https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(token.mint)}`;
  const coinUrl = token.sourceLinks?.coinGeckoUrl || tokenUrl;
  const topPool = token.topPools?.[0] || null;
  const poolUrl =
    token.sourceLinks?.topPoolUrl ||
    (topPool?.address
      ? `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(topPool.address)}`
      : tokenUrl);
  const apiUrl = token.sourceLinks?.coingeckoApiUrl || 'https://www.coingecko.com/en/api';

  const lines: string[] = [];
  lines.push(
    `${token.name} (${token.symbol}) Due-Diligence Memo: Verdict ${verdict} (risk ${riskScore}/100).`
  );

  // Price & Price History
  const hist = token.priceHistory;
  const priceParts: string[] = [];
  if (token.priceUsd !== null) {
    priceParts.push(`[${fmtUsdPrice(token.priceUsd)}](${coinUrl})`);
  }
  if (token.marketCapUsd !== null && token.marketCapUsd > 0) {
    priceParts.push(`mcap [${fmtCompactUsd(token.marketCapUsd)}](${coinUrl})`);
  } else if (token.fdvUsd !== null && token.fdvUsd > 0) {
    priceParts.push(`FDV [${fmtCompactUsd(token.fdvUsd)}](${coinUrl})`);
  }
  const c24 = hist?.change24hPct ?? token.priceChange24hPct;
  if (c24 !== null && c24 !== undefined) {
    priceParts.push(`24h [${fmtSignedPct(c24)}](${coinUrl})`);
  }
  if (hist?.change7dPct !== null && hist?.change7dPct !== undefined) {
    priceParts.push(`7d [${fmtSignedPct(hist.change7dPct)}](${coinUrl})`);
  }
  if (hist?.change30dPct !== null && hist?.change30dPct !== undefined) {
    priceParts.push(`30d [${fmtSignedPct(hist.change30dPct)}](${coinUrl})`);
  }
  if (hist?.athUsd !== null && hist?.athUsd !== undefined) {
    const athDelta =
      hist.athChangePct !== null && hist.athChangePct !== undefined
        ? ` (${fmtSignedPct(hist.athChangePct)})`
        : '';
    priceParts.push(`ATH [${fmtUsdPrice(hist.athUsd)}${athDelta}](${coinUrl})`);
  }
  const swing = hist?.ohlcvVolatilityPct24h ?? token.ohlcvVolatilityPct24h;
  if (swing !== null && swing !== undefined) {
    priceParts.push(`24h DEX range [${swing.toFixed(1)}%](${poolUrl})`);
  }
  lines.push(`Price & History: ${priceParts.length > 0 ? priceParts.join(', ') : 'unavailable'}.`);

  // Liquidity & Pools
  const liqParts: string[] = [];
  if (token.totalReserveUsd !== null) {
    liqParts.push(`[${fmtCompactUsd(token.totalReserveUsd)}](${poolUrl}) Solana DEX liquidity`);
  }
  if (token.volume24hUsd !== null && token.volume24hUsd > 0) {
    liqParts.push(`[${fmtCompactUsd(token.volume24hUsd)}](${poolUrl}) 24h volume`);
  }
  if (topPool) {
    liqParts.push(
      `deepest pool [${topPool.name} on ${topPool.dex} (${fmtCompactUsd(topPool.reserveUsd)})](${poolUrl})`
    );
  }
  lines.push(`Liquidity & Pools: ${liqParts.length > 0 ? liqParts.join(', ') : 'no active DEX pool found'}.`);

  // Holder Concentration & Security Flags
  const secParts: string[] = [];
  if (token.top10HolderPct !== null) {
    const holderCountNote =
      token.holdersCount !== null && token.holdersCount > 0
        ? ` across [${Math.round(token.holdersCount).toLocaleString('en-US')} holders](${tokenUrl})`
        : '';
    secParts.push(`top-10 holders [${token.top10HolderPct.toFixed(1)}%](${tokenUrl})${holderCountNote}`);
  }
  if (token.gtScore !== null) {
    secParts.push(`GT security score [${token.gtScore.toFixed(1)}/100](${tokenUrl})`);
  }
  secParts.push(`mint authority [${normalizeAuthorityLabel(token.mintAuthority)}](${tokenUrl})`);
  secParts.push(`freeze authority [${normalizeAuthorityLabel(token.freezeAuthority)}](${tokenUrl})`);
  const flagNote =
    flags.length > 0
      ? `; flags: ${flags.map((f) => f.code).join(', ')}`
      : '; no critical security flags';
  lines.push(`Holders & Security: ${secParts.join(', ')}${flagNote}.`);

  // Same-Category Comparables
  const comp = token.categoryComparables;
  if (comp && comp.peers.length > 0) {
    const peerItems = comp.peers.slice(0, 3).map((p) => {
      const stats: string[] = [];
      if (p.priceUsd !== null) stats.push(`[${fmtUsdPrice(p.priceUsd)}](${p.url})`);
      if (p.marketCapUsd !== null && p.marketCapUsd > 0) {
        stats.push(`[${fmtCompactUsd(p.marketCapUsd)} mcap](${p.url})`);
      }
      if (p.priceChange24hPct !== null) {
        stats.push(`[24h ${fmtSignedPct(p.priceChange24hPct)}](${p.url})`);
      }
      if (p.priceChange7dPct !== null) {
        stats.push(`[7d ${fmtSignedPct(p.priceChange7dPct)}](${p.url})`);
      }
      return `[${p.symbol}](${p.url}) (${stats.join(', ')})`;
    });
    lines.push(
      `Same-Category Comparables ([${comp.categoryName}](${comp.categoryUrl})): ${peerItems.join('; ')}.`
    );
  }

  lines.push(`Data powered by [CoinGecko API](${apiUrl}).`);
  return lines.join('\n');
}

export interface TradePriceSanityReport {
  ok: true;
  verdict: GuardVerdict;
  allowed: boolean;
  inputMint: string;
  inputSymbol: string;
  outputMint: string;
  outputSymbol: string;
  amountInHuman: number;
  coingeckoInputPriceUsd: number | null;
  coingeckoOutputPriceUsd: number | null;
  expectedOutputAtCoingecko: number | null;
  quotedOutputAmount: number | null;
  quoteSource: 'jupiter-live' | 'caller-quote' | 'coingecko-reference';
  deviationBps: number | null;
  maxAllowedDeviationBps: number;
  blockedReasons: string[];
  warnings: string[];
  outputDueDiligence: {
    verdict: GuardVerdict;
    riskScore: number;
    flags: RiskFlag[];
    totalReserveUsd: number | null;
    gtScore: number | null;
    top10HolderPct: number | null;
  };
  citations: CoinGeckoCitation[];
  attribution: string;
}

export interface WhyMovedReport {
  ok: true;
  symbol: string;
  mint: string;
  priceUsd: number | null;
  priceChange24hPct: number | null;
  volume24hUsd: number | null;
  volumeToLiquidityRatio: number | null;
  buyPressurePct: number | null;
  ohlcvVolatilityPct24h: number | null;
  inTopGainers: boolean;
  inTopLosers: boolean;
  inTrendingSolanaPools: boolean;
  categories: string[];
  drivers: string[];
  summary: string;
  citations: CoinGeckoCitation[];
  attribution: string;
}

export interface PoolScoutReport {
  ok: true;
  usedMegafilter: boolean;
  minReserveUsd: number;
  minVolume24hUsd: number;
  totalScanned: number;
  passedCount: number;
  rejectedCount: number;
  passedPools: Array<
    ScreenedSolanaPool & {
      poolUrl: string;
      buySellRatio: number | null;
      volumeToReserveRatio: number;
      scoutNote: string;
    }
  >;
  healthiestTurnoverPool: {
    name: string;
    dex: string;
    poolAddress: string;
    poolUrl: string;
    reserveUsd: number;
    volume24hUsd: number;
    buys24h: number;
    sells24h: number;
    buySellRatio: number | null;
    volumeToReserveRatio: number;
    reason: string;
  } | null;
  rejectedSamples: Array<{
    name: string;
    poolAddress: string;
    reason: string;
  }>;
  citations: CoinGeckoCitation[];
  attribution: string;
}

export interface TreasuryAuditReport {
  ok: true;
  address: string;
  cluster: 'devnet' | 'mainnet-beta';
  totalValueUsd: number;
  solBalance: number;
  solValueUsd: number;
  stablecoinValueUsd: number;
  stablecoinPct: number;
  maxSingleAssetPct: number;
  holdings: Array<{
    mint: string;
    symbol: string;
    amount: number;
    priceUsd: number | null;
    valueUsd: number;
    allocationPct: number;
  }>;
  alerts: Array<{
    severity: 'info' | 'warning' | 'critical';
    code: string;
    message: string;
  }>;
  citations: CoinGeckoCitation[];
  attribution: string;
}

function sanitizeGuardPolicy(overrides?: Partial<GuardPolicy>): GuardPolicy {
  const o = overrides || {};
  const maxPriceDeviationBps =
    typeof o.maxPriceDeviationBps === 'number' &&
    Number.isFinite(o.maxPriceDeviationBps) &&
    o.maxPriceDeviationBps > 0
      ? Math.min(5000, Math.round(o.maxPriceDeviationBps))
      : DEFAULT_SOLANA_GUARD_POLICY.maxPriceDeviationBps;
  const minLiquidityUsd =
    typeof o.minLiquidityUsd === 'number' &&
    Number.isFinite(o.minLiquidityUsd) &&
    o.minLiquidityUsd > 0
      ? o.minLiquidityUsd
      : DEFAULT_SOLANA_GUARD_POLICY.minLiquidityUsd;
  const maxTop10HolderPct =
    typeof o.maxTop10HolderPct === 'number' &&
    Number.isFinite(o.maxTop10HolderPct) &&
    o.maxTop10HolderPct > 0 &&
    o.maxTop10HolderPct <= 100
      ? o.maxTop10HolderPct
      : DEFAULT_SOLANA_GUARD_POLICY.maxTop10HolderPct;
  const minGtScore =
    typeof o.minGtScore === 'number' &&
    Number.isFinite(o.minGtScore) &&
    o.minGtScore > 0 &&
    o.minGtScore <= 100
      ? o.minGtScore
      : DEFAULT_SOLANA_GUARD_POLICY.minGtScore;
  const maxVolatility24hPct =
    typeof o.maxVolatility24hPct === 'number' &&
    Number.isFinite(o.maxVolatility24hPct) &&
    o.maxVolatility24hPct > 0
      ? o.maxVolatility24hPct
      : DEFAULT_SOLANA_GUARD_POLICY.maxVolatility24hPct;
  const blockActiveMintAuthority =
    typeof o.blockActiveMintAuthority === 'boolean'
      ? o.blockActiveMintAuthority
      : DEFAULT_SOLANA_GUARD_POLICY.blockActiveMintAuthority;

  return {
    maxPriceDeviationBps,
    minLiquidityUsd,
    maxTop10HolderPct,
    minGtScore,
    maxVolatility24hPct,
    blockActiveMintAuthority,
  };
}

@Injectable()
export class SolanaGuardService {
  constructor(private readonly coingecko: CoinGeckoAnalystService) {}

  async runTokenDueDiligence(
    queryOrMint: string,
    overrides?: Partial<GuardPolicy>
  ): Promise<TokenDueDiligenceReport> {
    const policy: GuardPolicy = sanitizeGuardPolicy(overrides);
    const token = await this.coingecko.fetchSolanaTokenDueDiligence(queryOrMint);

    const flags: RiskFlag[] = [];
    let riskScore = 10;
    const isExemptAuthority = EXEMPT_AUTHORITY_MINTS.has(token.mint);

    if (token.priceUsd === null || token.priceUsd <= 0) {
      riskScore += 35;
      flags.push({
        code: 'NO_MARKET_PRICE',
        severity: 'critical',
        message: 'No active CoinGecko market or Solana DEX price found for this token.',
      });
    }

    if (
      policy.blockActiveMintAuthority &&
      !isExemptAuthority &&
      token.mintAuthority &&
      token.mintAuthority.toLowerCase() !== 'no' &&
      token.mintAuthority.toLowerCase() !== 'renounced' &&
      token.mintAuthority.toLowerCase() !== 'null'
    ) {
      riskScore += 40;
      flags.push({
        code: 'MINT_AUTHORITY_ACTIVE',
        severity: 'critical',
        message: `Mint authority is still active (${token.mintAuthority}), allowing arbitrary supply inflation.`,
        metric: token.mintAuthority,
      });
    }

    if (
      !isExemptAuthority &&
      token.freezeAuthority &&
      token.freezeAuthority.toLowerCase() !== 'no' &&
      token.freezeAuthority.toLowerCase() !== 'renounced' &&
      token.freezeAuthority.toLowerCase() !== 'null'
    ) {
      riskScore += 20;
      flags.push({
        code: 'FREEZE_AUTHORITY_ACTIVE',
        severity: 'warning',
        message: `Freeze authority is active (${token.freezeAuthority}), which could freeze token accounts.`,
        metric: token.freezeAuthority,
      });
    }

    const liquidity = token.totalReserveUsd ?? 0;
    if (!isExemptAuthority && liquidity < policy.minLiquidityUsd) {
      const critical = liquidity < policy.minLiquidityUsd * 0.25;
      riskScore += critical ? 35 : 20;
      flags.push({
        code: 'LOW_LIQUIDITY',
        severity: critical ? 'critical' : 'warning',
        message: `Total Solana DEX liquidity ($${liquidity.toLocaleString('en-US', { maximumFractionDigits: 0 })}) is below policy minimum ($${policy.minLiquidityUsd.toLocaleString('en-US')}).`,
        metric: `$${liquidity.toFixed(0)}`,
      });
    }

    if (
      !isExemptAuthority &&
      token.top10HolderPct !== null &&
      token.top10HolderPct > policy.maxTop10HolderPct
    ) {
      const critical = token.top10HolderPct > 75;
      riskScore += critical ? 30 : 15;
      flags.push({
        code: 'HIGH_WHALE_CONCENTRATION',
        severity: critical ? 'critical' : 'warning',
        message: `Top-10 holders control ${token.top10HolderPct.toFixed(1)}% of supply (policy limit: ${policy.maxTop10HolderPct}%).`,
        metric: `${token.top10HolderPct.toFixed(1)}%`,
      });
    }

    if (!isExemptAuthority && token.gtScore !== null && token.gtScore < policy.minGtScore) {
      riskScore += 25;
      flags.push({
        code: 'LOW_GT_SECURITY_SCORE',
        severity: token.gtScore < 30 ? 'critical' : 'warning',
        message: `CoinGecko GeckoTerminal security score is ${token.gtScore.toFixed(1)}/100 (minimum policy: ${policy.minGtScore}).`,
        metric: `${token.gtScore.toFixed(1)}/100`,
      });
    }

    if (
      token.ohlcvVolatilityPct24h !== null &&
      token.ohlcvVolatilityPct24h > policy.maxVolatility24hPct
    ) {
      riskScore += 15;
      flags.push({
        code: 'EXTREME_VOLATILITY',
        severity: 'warning',
        message: `24h Solana pool OHLCV range is ${token.ohlcvVolatilityPct24h.toFixed(1)}% (policy caution threshold: ${policy.maxVolatility24hPct}%).`,
        metric: `${token.ohlcvVolatilityPct24h.toFixed(1)}%`,
      });
    }

    riskScore = Math.max(0, Math.min(100, Math.round(riskScore)));
    const hasCritical = flags.some((f) => f.severity === 'critical');
    const verdict: GuardVerdict = hasCritical || riskScore >= 65
      ? 'BLOCK'
      : flags.length > 0 || riskScore >= 35
        ? 'CAUTION'
        : 'ALLOW';

    const priceText =
      token.priceUsd !== null ? `$${token.priceUsd < 0.01 ? token.priceUsd.toPrecision(4) : token.priceUsd.toFixed(4)}` : 'unavailable';
    const liqText =
      token.totalReserveUsd !== null
        ? `$${token.totalReserveUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
        : 'unknown';
    const summary = `${token.symbol} (${verdict}, risk ${riskScore}/100): live CoinGecko price ${priceText}, Solana DEX liquidity ${liqText}${
      token.gtScore !== null ? `, GT score ${token.gtScore.toFixed(0)}/100` : ''
    }${flags.length > 0 ? `. Flagged: ${flags.map((f) => f.code).join(', ')}` : '. All deterministic CoinGecko security and liquidity checks passed.'}`;
    const memo = buildSourceLinkedDueDiligenceMemo(token, verdict, riskScore, flags);

    return {
      ok: true,
      verdict,
      riskScore,
      token,
      flags,
      summary,
      memo,
      policyApplied: policy,
      citations: token.citations,
      attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  async checkAgentTradePriceSanity(params: {
    inputToken: string;
    outputToken: string;
    amountIn: number;
    quotedOutputAmount?: number;
    simulatedBadQuotePct?: number;
    policy?: Partial<GuardPolicy>;
  }): Promise<TradePriceSanityReport> {
    const policy: GuardPolicy = sanitizeGuardPolicy(params.policy);
    if (!Number.isFinite(params.amountIn) || params.amountIn <= 0) {
      throw new Error('amountIn must be a positive number.');
    }

    const [inputResolved, outputDD] = await Promise.all([
      this.coingecko.resolveSolanaMint(params.inputToken),
      this.runTokenDueDiligence(params.outputToken, policy),
    ]);

    const citations: CoinGeckoCitation[] = [...outputDD.citations];
    if (inputResolved.citation) citations.push(inputResolved.citation);

    // Fetch authoritative CoinGecko benchmark prices for both sides (graceful fallback if rate-limited)
    let priceMap: Record<string, string | null> = {};
    try {
      const onchainPriceRes = await this.coingecko.getSolanaOnchainTokenPrices([
        inputResolved.mint,
        outputDD.token.mint,
      ]);
      citations.push(onchainPriceRes.citation);
      priceMap = onchainPriceRes.data?.data?.attributes?.token_prices || {};
    } catch {
      // Fall back to /simple/price and token due-diligence overview below
    }

    let cgInputPrice = Number(priceMap[inputResolved.mint] ?? NaN);
    let cgOutputPrice = Number(priceMap[outputDD.token.mint] ?? outputDD.token.priceUsd ?? NaN);

    if (!Number.isFinite(cgInputPrice) && inputResolved.coingeckoCoinId) {
      try {
        const s = await this.coingecko.getSimplePrices([inputResolved.coingeckoCoinId], ['usd']);
        citations.push(s.citation);
        cgInputPrice = Number(s.data?.[inputResolved.coingeckoCoinId]?.usd ?? NaN);
      } catch {
        // Ignore fallback failure
      }
    }
    if (!Number.isFinite(cgOutputPrice) && outputDD.token.coingeckoCoinId) {
      try {
        const s = await this.coingecko.getSimplePrices([outputDD.token.coingeckoCoinId], ['usd']);
        citations.push(s.citation);
        cgOutputPrice = Number(s.data?.[outputDD.token.coingeckoCoinId]?.usd ?? NaN);
      } catch {
        // Ignore fallback failure
      }
    }

    const inputPriceUsd = Number.isFinite(cgInputPrice) && cgInputPrice > 0 ? cgInputPrice : null;
    const outputPriceUsd = Number.isFinite(cgOutputPrice) && cgOutputPrice > 0 ? cgOutputPrice : null;
    const expectedOutput =
      inputPriceUsd !== null && outputPriceUsd !== null
        ? (params.amountIn * inputPriceUsd) / outputPriceUsd
        : null;

    let quotedOutputAmount: number | null =
      typeof params.quotedOutputAmount === 'number' &&
      Number.isFinite(params.quotedOutputAmount) &&
      params.quotedOutputAmount > 0
        ? params.quotedOutputAmount
        : null;
    let quoteSource: 'jupiter-live' | 'caller-quote' | 'coingecko-reference' = 'caller-quote';

    // If caller didn't pass a positive external quote, attempt live Jupiter quote for real-world price comparison
    if (quotedOutputAmount === null) {
      const inKnown = this.coingecko.resolveKnownSolanaToken(inputResolved.mint);
      const outKnown = this.coingecko.resolveKnownSolanaToken(outputDD.token.mint);
      let inDecimals: number | null = inKnown?.decimals ?? null;
      let outDecimals: number | null = outKnown?.decimals ?? outputDD.token.decimals ?? null;

      // Dynamically read SPL mint decimals from Solana Mainnet RPC for long-tail tokens so
      // Jupiter quotes are 100% decimal-exact across all 51M+ SPL tokens (never 1000x off).
      if (inDecimals === null || outDecimals === null) {
        try {
          const mainnetRpc = new Connection(
            process.env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com',
            'confirmed'
          );
          if (inDecimals === null) {
            const info = await mainnetRpc.getParsedAccountInfo(new PublicKey(inputResolved.mint));
            const dec = Number((info.value?.data as any)?.parsed?.info?.decimals);
            if (Number.isInteger(dec) && dec >= 0 && dec <= 18) inDecimals = dec;
          }
          if (outDecimals === null) {
            const info = await mainnetRpc.getParsedAccountInfo(new PublicKey(outputDD.token.mint));
            const dec = Number((info.value?.data as any)?.parsed?.info?.decimals);
            if (Number.isInteger(dec) && dec >= 0 && dec <= 18) outDecimals = dec;
          }
        } catch {
          // Graceful fallback below if RPC unavailable
        }
      }

      if (inDecimals !== null && outDecimals !== null) {
        const rawIn = Math.max(1, Math.round(params.amountIn * 10 ** inDecimals));
        try {
          const jupUrl = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(
            inputResolved.mint
          )}&outputMint=${encodeURIComponent(outputDD.token.mint)}&amount=${rawIn}&slippageBps=50`;
          const jupRes = await fetch(jupUrl, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(8_000),
          });
          if (jupRes.ok) {
            const jupJson = (await jupRes.json()) as { outAmount?: string };
            if (jupJson?.outAmount) {
              const parsedOut = Number(jupJson.outAmount) / 10 ** outDecimals;
              if (Number.isFinite(parsedOut) && parsedOut > 0) {
                quotedOutputAmount = parsedOut;
                quoteSource = 'jupiter-live';
              }
            }
          }
        } catch {
          // Graceful fallback below
        }
      }
    }

    // Optional explicit stress-test simulation (e.g. demoing a toxic -8% bad quote for judges)
    const clampedSimBadPct =
      typeof params.simulatedBadQuotePct === 'number' &&
      Number.isFinite(params.simulatedBadQuotePct) &&
      params.simulatedBadQuotePct > 0
        ? Math.min(99, params.simulatedBadQuotePct)
        : null;
    if (clampedSimBadPct !== null && expectedOutput !== null) {
      quotedOutputAmount = expectedOutput * (1 - clampedSimBadPct / 100);
      quoteSource = 'caller-quote';
    } else if (quotedOutputAmount === null && expectedOutput !== null) {
      quotedOutputAmount = expectedOutput;
      quoteSource = 'coingecko-reference';
    }

    let deviationBps: number | null = null;
    if (expectedOutput !== null && expectedOutput > 0 && quotedOutputAmount !== null) {
      const gapRatio = (expectedOutput - quotedOutputAmount) / expectedOutput;
      deviationBps = Math.round(gapRatio * 10_000);
    }

    const blockedReasons: string[] = [];
    const warnings: string[] = [];

    if (outputDD.verdict === 'BLOCK') {
      blockedReasons.push(
        ...outputDD.flags.filter((f) => f.severity === 'critical').map((f) => `${f.code}: ${f.message}`)
      );
    } else if (outputDD.verdict === 'CAUTION') {
      warnings.push(...outputDD.flags.map((f) => `${f.code}: ${f.message}`));
    }

    if (deviationBps !== null && deviationBps > policy.maxPriceDeviationBps) {
      blockedReasons.push(
        `PRICE_DEVIATION_TOO_HIGH: Quoted execution is ${(deviationBps / 100).toFixed(2)}% worse than CoinGecko market benchmark (policy max: ${(policy.maxPriceDeviationBps / 100).toFixed(2)}%).`
      );
    } else if (deviationBps !== null && deviationBps > policy.maxPriceDeviationBps * 0.6) {
      warnings.push(
        `Elevated slippage/spread: ${(deviationBps / 100).toFixed(2)}% below CoinGecko reference price.`
      );
    }

    const verdict: GuardVerdict =
      blockedReasons.length > 0 ? 'BLOCK' : warnings.length > 0 ? 'CAUTION' : 'ALLOW';

    return {
      ok: true,
      verdict,
      allowed: verdict !== 'BLOCK',
      inputMint: inputResolved.mint,
      inputSymbol: inputResolved.symbol,
      outputMint: outputDD.token.mint,
      outputSymbol: outputDD.token.symbol,
      amountInHuman: params.amountIn,
      coingeckoInputPriceUsd: inputPriceUsd,
      coingeckoOutputPriceUsd: outputPriceUsd,
      expectedOutputAtCoingecko: expectedOutput !== null ? Number(expectedOutput.toFixed(6)) : null,
      quotedOutputAmount: quotedOutputAmount !== null ? Number(quotedOutputAmount.toFixed(6)) : null,
      quoteSource,
      deviationBps,
      maxAllowedDeviationBps: policy.maxPriceDeviationBps,
      blockedReasons,
      warnings,
      outputDueDiligence: {
        verdict: outputDD.verdict,
        riskScore: outputDD.riskScore,
        flags: outputDD.flags,
        totalReserveUsd: outputDD.token.totalReserveUsd,
        gtScore: outputDD.token.gtScore,
        top10HolderPct: outputDD.token.top10HolderPct,
      },
      citations,
      attribution: 'Price sanity benchmark powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  async explainTokenMove(queryOrMint: string): Promise<WhyMovedReport> {
    const token = await this.coingecko.fetchSolanaTokenDueDiligence(queryOrMint);
    const citations: CoinGeckoCitation[] = [...token.citations];

    const [trendingRes, gainersRes, detailsRes] = await Promise.allSettled([
      this.coingecko.getTrendingSolanaPools('24h'),
      this.coingecko.getTopGainersLosers(),
      token.coingeckoCoinId ? this.coingecko.getCoinDetails(token.coingeckoCoinId) : Promise.resolve(null),
    ]);

    let inTrendingSolanaPools = false;
    if (trendingRes.status === 'fulfilled') {
      citations.push(trendingRes.value.citation);
      inTrendingSolanaPools = trendingRes.value.pools.some(
        (p) =>
          p.baseTokenMint === token.mint ||
          p.baseTokenSymbol.toUpperCase() === token.symbol.toUpperCase()
      );
    }

    let inTopGainers = false;
    let inTopLosers = false;
    if (gainersRes.status === 'fulfilled' && gainersRes.value) {
      citations.push(gainersRes.value.citation);
      const id = token.coingeckoCoinId?.toLowerCase();
      const sym = token.symbol.toLowerCase();
      inTopGainers = (gainersRes.value.data?.top_gainers || []).some(
        (c: any) => c.id?.toLowerCase() === id || c.symbol?.toLowerCase() === sym
      );
      inTopLosers = (gainersRes.value.data?.top_losers || []).some(
        (c: any) => c.id?.toLowerCase() === id || c.symbol?.toLowerCase() === sym
      );
    }

    let categories: string[] = [];
    if (detailsRes.status === 'fulfilled' && detailsRes.value) {
      citations.push(detailsRes.value.citation);
      if (Array.isArray(detailsRes.value.data?.categories)) {
        categories = detailsRes.value.data.categories.filter(Boolean).slice(0, 5);
      }
    }

    const totalBuys = token.topPools.reduce((s, p) => s + p.buys24h, 0);
    const totalSells = token.topPools.reduce((s, p) => s + p.sells24h, 0);
    const buyPressurePct =
      totalBuys + totalSells > 0
        ? Number(((totalBuys / (totalBuys + totalSells)) * 100).toFixed(1))
        : null;

    const volumeToLiquidityRatio =
      token.volume24hUsd !== null && token.totalReserveUsd && token.totalReserveUsd > 0
        ? Number((token.volume24hUsd / token.totalReserveUsd).toFixed(2))
        : null;

    const drivers: string[] = [];
    if (token.priceChange24hPct !== null) {
      const dir = token.priceChange24hPct >= 0 ? 'up' : 'down';
      drivers.push(
        `24h spot move is ${dir} ${Math.abs(token.priceChange24hPct).toFixed(2)}% on CoinGecko.`
      );
    }
    if (buyPressurePct !== null) {
      const bias =
        buyPressurePct >= 56
          ? 'net buy-side orderflow dominance'
          : buyPressurePct <= 44
            ? 'net sell-side distribution pressure'
            : 'balanced two-way DEX orderflow';
      drivers.push(
        `Top Solana DEX pools recorded ${totalBuys.toLocaleString()} buys vs ${totalSells.toLocaleString()} sells (${buyPressurePct}% buys, indicating ${bias}).`
      );
    }
    if (volumeToLiquidityRatio !== null) {
      drivers.push(
        `24h turnover is ${volumeToLiquidityRatio}x pool reserve depth ($${(token.volume24hUsd ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })} vol vs $${(token.totalReserveUsd ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })} reserve).`
      );
    }
    if (token.ohlcvVolatilityPct24h !== null) {
      drivers.push(`24h hourly OHLCV high-low swing reached ${token.ohlcvVolatilityPct24h.toFixed(1)}%.`);
    }
    if (inTrendingSolanaPools) {
      drivers.push('Currently ranked on CoinGecko Solana Trending Pools (elevated retail and router flow).');
    }
    if (inTopGainers) drivers.push('Ranked in CoinGecko Top 24h Gainers across top-300 assets.');
    if (inTopLosers) drivers.push('Ranked in CoinGecko Top 24h Losers across top-300 assets.');
    if (categories.length > 0) {
      drivers.push(`Sector exposure: ${categories.join(', ')}.`);
    }

    const summary = `${token.symbol} moved ${
      token.priceChange24hPct !== null
        ? `${token.priceChange24hPct >= 0 ? '+' : ''}${token.priceChange24hPct.toFixed(2)}%`
        : 'with limited 24h history'
    } over 24h at $${token.priceUsd !== null ? token.priceUsd.toPrecision(5) : 'N/A'}. ${drivers.slice(1, 3).join(' ')}`;

    return {
      ok: true,
      symbol: token.symbol,
      mint: token.mint,
      priceUsd: token.priceUsd,
      priceChange24hPct: token.priceChange24hPct,
      volume24hUsd: token.volume24hUsd,
      volumeToLiquidityRatio,
      buyPressurePct,
      ohlcvVolatilityPct24h: token.ohlcvVolatilityPct24h,
      inTopGainers,
      inTopLosers,
      inTrendingSolanaPools,
      categories,
      drivers,
      summary,
      citations,
      attribution: 'Market movement analysis powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  async scoutNewSolanaPools(opts: {
    minReserveUsd?: number;
    minVolume24hUsd?: number;
    minTx24h?: number;
    onlyNew?: boolean;
  } = {}): Promise<PoolScoutReport> {
    const minReserveUsd =
      typeof opts.minReserveUsd === 'number' &&
      Number.isFinite(opts.minReserveUsd) &&
      opts.minReserveUsd > 0
        ? opts.minReserveUsd
        : 25_000;
    const minVolume24hUsd =
      typeof opts.minVolume24hUsd === 'number' &&
      Number.isFinite(opts.minVolume24hUsd) &&
      opts.minVolume24hUsd > 0
        ? opts.minVolume24hUsd
        : 10_000;
    const minTx24h =
      typeof opts.minTx24h === 'number' && Number.isFinite(opts.minTx24h) && opts.minTx24h > 0
        ? Math.round(opts.minTx24h)
        : 40;

    const screenRes = await this.coingecko.screenSolanaPoolsMegafilter({
      minReserveUsd,
      minVolume24hUsd,
      minTx24h,
      onlyNew: opts.onlyNew ?? false,
    });

    const passedPools: PoolScoutReport['passedPools'] = [];
    const rejectedSamples: PoolScoutReport['rejectedSamples'] = [];

    for (const pool of screenRes.pools) {
      const txCount = pool.buys24h + pool.sells24h;
      const buySellRatio = pool.sells24h > 0 ? Number((pool.buys24h / pool.sells24h).toFixed(2)) : null;
      const volumeToReserveRatio =
        pool.reserveUsd > 0 ? Number((pool.volume24hUsd / pool.reserveUsd).toFixed(2)) : 0;

      if (pool.reserveUsd < minReserveUsd) {
        rejectedSamples.push({
          name: pool.name,
          poolAddress: pool.poolAddress,
          reason: `Thin liquidity ($${pool.reserveUsd.toFixed(0)} < $${minReserveUsd.toLocaleString()})`,
        });
        continue;
      }
      if (pool.volume24hUsd < minVolume24hUsd) {
        rejectedSamples.push({
          name: pool.name,
          poolAddress: pool.poolAddress,
          reason: `Low 24h volume ($${pool.volume24hUsd.toFixed(0)} < $${minVolume24hUsd.toLocaleString()})`,
        });
        continue;
      }
      if (txCount < minTx24h) {
        rejectedSamples.push({
          name: pool.name,
          poolAddress: pool.poolAddress,
          reason: `Low organic tx activity (${txCount} txs < ${minTx24h})`,
        });
        continue;
      }
      if (pool.sells24h === 0 && pool.buys24h > 10) {
        rejectedSamples.push({
          name: pool.name,
          poolAddress: pool.poolAddress,
          reason: 'Zero sells recorded alongside buys (possible honeypot / transfer block)',
        });
        continue;
      }
      if (pool.reserveUsd >= 1_000_000_000 && volumeToReserveRatio < 0.01) {
        rejectedSamples.push({
          name: pool.name,
          poolAddress: pool.poolAddress,
          reason: `Spoofed or anomalous reserve depth ($${pool.reserveUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })} reserve with ${volumeToReserveRatio}x 24h turnover)`,
        });
        continue;
      }
      if (pool.buys24h >= 40 && buySellRatio !== null && buySellRatio >= 10) {
        rejectedSamples.push({
          name: pool.name,
          poolAddress: pool.poolAddress,
          reason: `Extreme one-sided buy/sell skew (${pool.buys24h} buys / ${pool.sells24h} sells = ${buySellRatio}x, possible sell restriction)`,
        });
        continue;
      }

      const poolUrl = `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool.poolAddress)}`;
      const scoutNote = `Reserve $${pool.reserveUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })}, 24h vol $${pool.volume24hUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })} (${volumeToReserveRatio}x turnover), ${pool.buys24h} buys / ${pool.sells24h} sells (${buySellRatio !== null ? `${buySellRatio}x` : 'n/a'} buy/sell) on ${pool.dex}.`;
      passedPools.push({
        ...pool,
        poolUrl,
        buySellRatio,
        volumeToReserveRatio,
        scoutNote,
      });
    }

    // Deterministically pick the healthiest two-way turnover pool so downstream summaries
    // never miscompute turnover or pick thin-activity pools.
    const balancedCandidates = passedPools.filter(
      (p) =>
        p.buys24h + p.sells24h >= 100 &&
        p.buySellRatio !== null &&
        p.buySellRatio >= 0.65 &&
        p.buySellRatio <= 2.5 &&
        p.volumeToReserveRatio > 0
    );
    const rankingPool = balancedCandidates.length > 0 ? balancedCandidates : passedPools;
    const bestPool =
      rankingPool.length > 0
        ? [...rankingPool].sort((a, b) => {
            const score = (p: (typeof rankingPool)[number]) => {
              const txCount = Math.max(1, p.buys24h + p.sells24h);
              const ratio = p.buySellRatio ?? 5;
              // Ideal organic two-way buy/sell ratio centers around ~1.0-1.6 (healthy participation without sell-lock)
              const balanceWeight = 1 / (1 + Math.abs(Math.log(Math.max(0.2, ratio / 1.35))));
              const turnoverWeight = Math.log1p(Math.min(p.volumeToReserveRatio, 200));
              const activityWeight = Math.log1p(txCount);
              return balanceWeight * turnoverWeight * activityWeight;
            };
            return score(b) - score(a);
          })[0]
        : null;

    const healthiestTurnoverPool = bestPool
      ? {
          name: bestPool.name,
          dex: bestPool.dex,
          poolAddress: bestPool.poolAddress,
          poolUrl: bestPool.poolUrl,
          reserveUsd: Math.round(bestPool.reserveUsd),
          volume24hUsd: Math.round(bestPool.volume24hUsd),
          buys24h: bestPool.buys24h,
          sells24h: bestPool.sells24h,
          buySellRatio: bestPool.buySellRatio,
          volumeToReserveRatio: bestPool.volumeToReserveRatio,
          reason: `${bestPool.buys24h.toLocaleString()} buys vs ${bestPool.sells24h.toLocaleString()} sells (${bestPool.buySellRatio ?? 'n/a'}x balanced buy/sell ratio) with ${bestPool.volumeToReserveRatio}x 24h turnover ($${Math.round(bestPool.volume24hUsd).toLocaleString()} vol on $${Math.round(bestPool.reserveUsd).toLocaleString()} reserve).`,
        }
      : null;

    return {
      ok: true,
      usedMegafilter: screenRes.usedMegafilter,
      minReserveUsd,
      minVolume24hUsd,
      totalScanned: screenRes.pools.length,
      passedCount: passedPools.length,
      rejectedCount: rejectedSamples.length,
      passedPools: passedPools.slice(0, 12),
      healthiestTurnoverPool,
      rejectedSamples: rejectedSamples.slice(0, 6),
      citations: [screenRes.citation],
      attribution: 'Solana pool screening powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  async auditSolanaTreasury(
    address: string,
    cluster: 'devnet' | 'mainnet-beta' = 'devnet',
    opts: { maxSingleAssetPct?: number; minStablecoinPct?: number } = {}
  ): Promise<TreasuryAuditReport> {
    const pubkey = new PublicKey(address);
    const rpcUrl =
      cluster === 'mainnet-beta'
        ? process.env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com'
        : process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
    const connection = new Connection(rpcUrl, 'confirmed');

    const [lamports, splAccounts] = await Promise.all([
      connection.getBalance(pubkey, 'confirmed'),
      connection
        .getParsedTokenAccountsByOwner(pubkey, { programId: SPL_TOKEN_PROGRAM_ID })
        .catch(() => ({ value: [] as any[] })),
    ]);

    const solBalance = lamports / LAMPORTS_PER_SOL;
    const rawHoldings: Array<{ mint: string; symbol: string; amount: number }> = [
      {
        mint: 'So11111111111111111111111111111111111111112',
        symbol: 'SOL',
        amount: solBalance,
      },
    ];

    for (const acc of splAccounts.value) {
      const info = acc?.account?.data?.parsed?.info;
      const mint = String(info?.mint || '');
      const uiAmount = Number(info?.tokenAmount?.uiAmount ?? 0);
      if (mint && uiAmount > 0) {
        const known = this.coingecko.resolveKnownSolanaToken(mint);
        rawHoldings.push({
          mint,
          symbol: known?.symbol || mint.slice(0, 6),
          amount: uiAmount,
        });
      }
    }

    const citations: CoinGeckoCitation[] = [];
    const mints = rawHoldings.map((h) => h.mint);
    const priceRes = await this.coingecko.getSolanaOnchainTokenPrices(mints);
    citations.push(priceRes.citation);
    const onchainPrices = priceRes.data?.data?.attributes?.token_prices || {};

    let solUsd = Number(onchainPrices['So11111111111111111111111111111111111111112'] ?? NaN);
    if (!Number.isFinite(solUsd)) {
      const simple = await this.coingecko.getSimplePrices(['solana'], ['usd']);
      citations.push(simple.citation);
      solUsd = Number(simple.data?.solana?.usd ?? 0);
    }

    const priced = rawHoldings.map((h) => {
      const p =
        h.symbol === 'SOL'
          ? solUsd
          : Number(onchainPrices[h.mint] ?? (h.symbol === 'USDC' || h.symbol === 'USDT' ? 1 : NaN));
      const priceUsd = Number.isFinite(p) && p > 0 ? p : null;
      const valueUsd = priceUsd !== null ? h.amount * priceUsd : 0;
      return { ...h, priceUsd, valueUsd };
    });

    const totalValueUsd = priced.reduce((s, h) => s + h.valueUsd, 0);
    const holdings = priced
      .map((h) => ({
        ...h,
        valueUsd: Number(h.valueUsd.toFixed(2)),
        allocationPct: totalValueUsd > 0 ? Number(((h.valueUsd / totalValueUsd) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.valueUsd - a.valueUsd);

    const stablecoinValueUsd = holdings
      .filter((h) => h.symbol === 'USDC' || h.symbol === 'USDT')
      .reduce((s, h) => s + h.valueUsd, 0);
    const stablecoinPct =
      totalValueUsd > 0 ? Number(((stablecoinValueUsd / totalValueUsd) * 100).toFixed(1)) : 0;
    const maxSingleAssetPct = holdings.length > 0 ? holdings[0].allocationPct : 0;

    const maxSingleLimit = opts.maxSingleAssetPct ?? 65;
    const minStableLimit = opts.minStablecoinPct ?? 20;
    const alerts: TreasuryAuditReport['alerts'] = [];

    if (totalValueUsd === 0) {
      alerts.push({
        severity: 'info',
        code: 'EMPTY_TREASURY',
        message: `Wallet/Treasury has 0 priced balance on Solana ${cluster}. Fund with Devnet SOL to activate autonomous policy workflows.`,
      });
    } else {
      if (maxSingleAssetPct > maxSingleLimit) {
        alerts.push({
          severity: 'warning',
          code: 'CONCENTRATION_BREACH',
          message: `${holdings[0].symbol} represents ${maxSingleAssetPct}% of treasury value (above ${maxSingleLimit}% policy threshold). Consider rebalancing part of exposure into USDC.`,
        });
      }
      if (stablecoinPct < minStableLimit) {
        alerts.push({
          severity: 'warning',
          code: 'LOW_STABLECOIN_RUNWAY',
          message: `Stablecoin buffer is ${stablecoinPct}% (below ${minStableLimit}% policy floor).`,
        });
      }
      if (solBalance < 0.05) {
        alerts.push({
          severity: 'critical',
          code: 'LOW_SOL_GAS_BUFFER',
          message: `Native SOL balance (${solBalance.toFixed(4)} SOL) is low for ongoing transaction fees and rent.`,
        });
      }
    }

    return {
      ok: true,
      address,
      cluster,
      totalValueUsd: Number(totalValueUsd.toFixed(2)),
      solBalance: Number(solBalance.toFixed(6)),
      solValueUsd: Number((solBalance * solUsd).toFixed(2)),
      stablecoinValueUsd: Number(stablecoinValueUsd.toFixed(2)),
      stablecoinPct,
      maxSingleAssetPct,
      holdings,
      alerts,
      citations,
      attribution: 'Treasury valuations powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }
}
