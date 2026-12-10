import type { MarketFetchFn } from '../market/sui-market-intel.js';
import {
  yieldProtocolRouterSingleton,
  type YieldProtocolId,
} from '../router/yield-router.service.js';
import type {
  AutopilotRiskTier,
  SafeHarborVenueQuote,
} from './autopilot.types.js';

const DEFILLAMA_YIELDS_URL = 'https://yields.llama.fi/pools';
const YIELD_CACHE_TTL_MS = 10 * 60_000;
const YIELD_FETCH_TIMEOUT_MS = 4_500;
const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

export type YieldFetchFn = MarketFetchFn;

interface CachedVenues {
  fetchedAtMs: number;
  venues: SafeHarborVenueQuote[];
}

let cachedSuiVenues: CachedVenues | null = null;

function roundNum(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(decimals));
}

function mapDefiLlamaProjectToProtocol(projectRaw: string): YieldProtocolId | null {
  const p = String(projectRaw || '').trim().toLowerCase();
  if (!p) return null;
  if (p.includes('suilend') || p.includes('steamm')) return 'steamm';
  if (p.includes('kriya')) return 'kriya';
  if (p.includes('turbos')) return 'turbos';
  if (p.includes('momentum')) return 'momentum';
  if (p.includes('flowx')) return 'flowx';
  if (p.includes('aftermath')) return 'aftermath_lst';
  if (p.includes('magma') || p.includes('ferra')) return 'magma_ferra';
  return null;
}

/**
 * Fetches live Sui yield/liquidity protocol APYs from DeFiLlama Yields API and blends them
 * with the canonical Sui YieldProtocolRouter catalog (guaranteed instant fallback offline/tests).
 */
export async function listSafeHarborVenues(opts?: {
  fresh?: boolean;
  fetchFn?: YieldFetchFn;
}): Promise<SafeHarborVenueQuote[]> {
  const now = Date.now();
  if (
    !opts?.fresh &&
    !opts?.fetchFn &&
    cachedSuiVenues &&
    now - cachedSuiVenues.fetchedAtMs < YIELD_CACHE_TTL_MS
  ) {
    return cachedSuiVenues.venues;
  }

  const catalog = await yieldProtocolRouterSingleton.listOpportunities();
  const baseByProtocol = new Map<YieldProtocolId, SafeHarborVenueQuote>();
  for (const opp of catalog.opportunities) {
    if (!baseByProtocol.has(opp.protocol)) {
      baseByProtocol.set(opp.protocol, {
        id: opp.id,
        protocol: opp.protocol,
        protocolLabel: opp.protocolLabel,
        kind: opp.kind,
        pairOrAsset: opp.pairOrAsset,
        apyPct: opp.estimatedApyPct,
        tvlUsd: null,
        riskTier: opp.riskTier,
        receiptToken: opp.receiptToken,
        source: 'canonical_catalog',
      });
    }
  }

  // Enrich with live DeFiLlama Sui pools (strictly filtered for real TVL >= $250k and sane APY)
  const fetchImpl = opts?.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  if (fetchImpl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), YIELD_FETCH_TIMEOUT_MS);
      const res = await fetchImpl(DEFILLAMA_YIELDS_URL, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const json: any = await res.json();
        const rows: any[] = Array.isArray(json?.data) ? json.data : [];
        const suiPools = rows.filter(
          (r) =>
            String(r?.chain || '').toLowerCase() === 'sui' &&
            Number(r?.tvlUsd || 0) >= 250_000 &&
            Number(r?.apy || 0) > 0.2 &&
            Number(r?.apy || 0) <= 120
        );

        // Best live pool per mapped protocol (prefer USDC / SUI-USDC pools)
        const bestByProto = new Map<YieldProtocolId, any>();
        for (const pool of suiPools) {
          const proto = mapDefiLlamaProjectToProtocol(String(pool.project || ''));
          if (!proto) continue;
          const sym = String(pool.symbol || '').toUpperCase();
          const isStableOrCore =
            sym.includes('USDC') || sym.includes('USDT') || sym.includes('SUI') || sym.includes('AFSUI');
          if (!isStableOrCore) continue;
          const prev = bestByProto.get(proto);
          const score =
            (sym === 'USDC' || sym.includes('SUI-USDC') || sym.includes('USDC-SUI') ? 3 : 1) *
            Math.log10(Math.max(10, Number(pool.tvlUsd || 10)));
          const prevScore = prev
            ? (String(prev.symbol || '').toUpperCase() === 'USDC' ||
              String(prev.symbol || '').toUpperCase().includes('SUI-USDC')
                ? 3
                : 1) * Math.log10(Math.max(10, Number(prev.tvlUsd || 10)))
            : -1;
          if (!prev || score > prevScore) {
            bestByProto.set(proto, pool);
          }
        }

        for (const [proto, pool] of bestByProto.entries()) {
          const existing = baseByProtocol.get(proto);
          if (!existing) continue;
          const liveApy = Number(Number(pool.apy).toFixed(2));
          if (Number.isFinite(liveApy) && liveApy > 0.2 && liveApy <= 120) {
            baseByProtocol.set(proto, {
              ...existing,
              pairOrAsset: String(pool.symbol || existing.pairOrAsset),
              apyPct: liveApy,
              tvlUsd: Math.round(Number(pool.tvlUsd || 0)),
              source: 'defillama_live',
            });
          }
        }
      }
    } catch {
      // Keep canonical Sui yield catalog silently when upstream is slow or offline
    }
  }

  const venues = Array.from(baseByProtocol.values()).sort((a, b) => {
    // Stable low-risk first for clarity, then higher APY
    const tierOrder = { low: 0, medium: 1, high: 2 };
    if (tierOrder[a.riskTier] !== tierOrder[b.riskTier]) {
      return tierOrder[a.riskTier] - tierOrder[b.riskTier];
    }
    return b.apyPct - a.apyPct;
  });

  if (!opts?.fetchFn) {
    cachedSuiVenues = { fetchedAtMs: now, venues };
  }
  return venues;
}

/**
 * Selects the best Safe Harbor Yield / Liquidity Protocol venue for the requested risk tier
 * (or honors an explicit user protocol preference).
 */
export function selectSafeHarborVenue(
  venues: ReadonlyArray<SafeHarborVenueQuote>,
  opts: {
    riskTier: AutopilotRiskTier;
    preferredProtocol?: YieldProtocolId;
  }
): SafeHarborVenueQuote {
  if (opts.preferredProtocol) {
    const exact = venues.find((v) => v.protocol === opts.preferredProtocol);
    if (exact) return exact;
  }

  const preferredOrderByTier: Record<AutopilotRiskTier, YieldProtocolId[]> = {
    CONSERVATIVE: ['kriya', 'aftermath_lst', 'steamm', 'flowx'],
    MODERATE: ['steamm', 'kriya', 'turbos', 'momentum', 'flowx'],
    AGGRESSIVE: ['turbos', 'momentum', 'steamm', 'magma_ferra', 'kriya'],
  };

  for (const proto of preferredOrderByTier[opts.riskTier]) {
    const found = venues.find((v) => v.protocol === proto);
    if (found) return found;
  }

  return (
    venues[0] || {
      id: 'kriya-usdc-vault',
      protocol: 'kriya',
      protocolLabel: 'Kriya Auto-Compound Vault',
      kind: 'yield_vault',
      pairOrAsset: 'USDC',
      apyPct: 11.4,
      tvlUsd: null,
      riskTier: 'low',
      receiptToken: 'kUSDC',
      source: 'canonical_catalog',
    }
  );
}

/**
 * Computes accrued Safe Harbor passive yield over `elapsedMs` down to 6 decimal places
 * (so even sub-cent and cent-level continuous earnings are transparently tracked).
 */
export function computeAccruedSafeHarborYieldUsd(params: {
  principalUsd: number;
  apyPct: number;
  elapsedMs: number;
}): number {
  const principal = Math.max(0, Number(params.principalUsd) || 0);
  const apy = Math.max(0, Math.min(200, Number(params.apyPct) || 0));
  const elapsed = Math.max(0, Number(params.elapsedMs) || 0);
  if (principal <= 0 || apy <= 0 || elapsed <= 0) return 0;

  const yearFraction = elapsed / MS_PER_YEAR;
  const accrued = principal * (apy / 100) * yearFraction;
  return roundNum(accrued, 6);
}

export function computeProjectedYieldUsd(principalUsd: number, apyPct: number): {
  dailyUsd: number;
  monthlyUsd: number;
  yearlyUsd: number;
} {
  const principal = Math.max(0, Number(principalUsd) || 0);
  const apy = Math.max(0, Number(apyPct) || 0);
  const yearlyUsd = roundNum(principal * (apy / 100), 4);
  const dailyUsd = roundNum(yearlyUsd / 365.25, 4);
  const monthlyUsd = roundNum(yearlyUsd / 12, 4);
  return { dailyUsd, monthlyUsd, yearlyUsd };
}
