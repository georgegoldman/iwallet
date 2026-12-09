import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OhlcvCandle } from '../src/market/sui-market-intel.js';
import {
  extractStationaryFeatureVectorAt,
  labelForwardRegimeClass,
  MARKET_FEATURE_NAMES,
  precomputeCandleSeries,
} from '../src/market-research/feature-engineering.js';
import {
  projectToAnalogFingerprint,
  runPurgedWalkForwardValidation,
  trainMulticlassGbdt,
  trainQuantileGbdt,
  type GbdtModelArtifact,
  type HistoricalAnalogBankEntry,
} from '../src/market-research/gbdt-engine.js';

const COINBASE_BASE = 'https://api.exchange.coinbase.com/products';
const BINANCE_KLINES_URLS = [
  'https://data-api.binance.vision/api/v3/klines',
  'https://api.binance.com/api/v3/klines',
];
const FNG_HISTORY_URL = 'https://api.alternative.me/fng/?limit=220';

async function fetchCoinbaseHourlyCandles(
  productId: string,
  targetBars = 2_200
): Promise<OhlcvCandle[]> {
  const stepSec = 3600;
  const maxPerReq = 290;
  let endSec = Math.floor(Date.now() / 1000);
  const byTs = new Map<number, OhlcvCandle>();

  const maxCalls = Math.ceil(targetBars / maxPerReq) + 2;
  for (let i = 0; i < maxCalls && byTs.size < targetBars; i++) {
    const startSec = endSec - maxPerReq * stepSec;
    const url = `${COINBASE_BASE}/${productId}/candles?granularity=${stepSec}&start=${new Date(startSec * 1000).toISOString()}&end=${new Date(endSec * 1000).toISOString()}`;
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'iWalletTrainer/1.0' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) break;
      const rows = (await res.json()) as number[][];
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const r of rows) {
        if (!Array.isArray(r) || r.length < 6) continue;
        const ts = Number(r[0]);
        const low = Number(r[1]);
        const high = Number(r[2]);
        const open = Number(r[3]);
        const close = Number(r[4]);
        const volume = Number(r[5]);
        if (ts > 0 && close > 0) {
          byTs.set(ts, { timestampSec: ts, open, high, low, close, volume });
        }
      }
      endSec = startSec;
    } catch {
      break;
    }
  }

  return Array.from(byTs.values()).sort((a, b) => a.timestampSec - b.timestampSec);
}

async function fetchBinanceHourlyCandles(
  symbol: string,
  targetBars = 2_400
): Promise<OhlcvCandle[]> {
  const byTs = new Map<number, OhlcvCandle>();
  for (const baseUrl of BINANCE_KLINES_URLS) {
    let endTimeMs: number | null = null;
    for (let page = 0; page < 4 && byTs.size < targetBars; page++) {
      const endParam = endTimeMs !== null ? `&endTime=${endTimeMs}` : '';
      const url = `${baseUrl}?symbol=${encodeURIComponent(symbol)}&interval=1h&limit=1000${endParam}`;
      try {
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
          console.warn(`[ML Trainer] ${baseUrl} HTTP ${res.status} for ${symbol}`);
          break;
        }
        const rows = (await res.json()) as any[];
        if (!Array.isArray(rows) || rows.length === 0) break;
        let earliestMs = Number.MAX_SAFE_INTEGER;
        for (const r of rows) {
          const openMs = Number(r[0]);
          const open = Number(r[1]);
          const high = Number(r[2]);
          const low = Number(r[3]);
          const close = Number(r[4]);
          const volume = Number(r[5]);
          if (openMs > 0 && close > 0) {
            const ts = Math.floor(openMs / 1000);
            byTs.set(ts, { timestampSec: ts, open, high, low, close, volume });
            if (openMs < earliestMs) earliestMs = openMs;
          }
        }
        if (earliestMs === Number.MAX_SAFE_INTEGER) break;
        endTimeMs = earliestMs - 3_600_000;
      } catch (err) {
        console.warn(`[ML Trainer] ${baseUrl} fetch failed for ${symbol}: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }
    if (byTs.size >= 400) break;
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestampSec - b.timestampSec);
}

async function fetchHistoricalCandles(
  coinbaseProduct: string,
  binanceSymbol: string,
  targetBars = 2_400
): Promise<{ candles: OhlcvCandle[]; source: string }> {
  const binance = await fetchBinanceHourlyCandles(binanceSymbol, targetBars);
  if (binance.length >= 600) {
    return { candles: binance, source: `Binance (${binanceSymbol})` };
  }
  const coinbase = await fetchCoinbaseHourlyCandles(coinbaseProduct, targetBars);
  if (coinbase.length >= 400) {
    return { candles: coinbase, source: `Coinbase (${coinbaseProduct})` };
  }
  throw new Error(
    `Could not fetch sufficient historical candles for ${coinbaseProduct}/${binanceSymbol} (got binance=${binance.length}, coinbase=${coinbase.length}).`
  );
}

async function fetchHistoricalFearAndGreedByDay(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const res = await fetch(FNG_HISTORY_URL, { signal: AbortSignal.timeout(6_000) });
    if (!res.ok) return map;
    const json = (await res.json()) as { data?: Array<{ value: string; timestamp: string }> };
    for (const row of json.data || []) {
      const ts = Number(row.timestamp);
      const val = Number(row.value);
      if (Number.isFinite(ts) && Number.isFinite(val)) {
        const dayKey = new Date(ts * 1000).toISOString().slice(0, 10);
        map.set(dayKey, val);
      }
    }
  } catch {
    // optional
  }
  return map;
}

async function main() {
  console.log('[ML Trainer] Fetching real historical 1h candles for SUI & BTC + Fear & Greed...');
  const [suiData, btcData, fngByDay] = await Promise.all([
    fetchHistoricalCandles('SUI-USD', 'SUIUSDT', 2_400),
    fetchHistoricalCandles('BTC-USD', 'BTCUSDT', 2_400),
    fetchHistoricalFearAndGreedByDay(),
  ]);

  console.log(
    `[ML Trainer] Loaded ${suiData.candles.length} SUI bars (${suiData.source}), ${btcData.candles.length} BTC bars (${btcData.source}), ${fngByDay.size} daily Fear & Greed observations.`
  );

  const suiSeries = precomputeCandleSeries(suiData.candles, '1h');
  const btcSeries = precomputeCandleSeries(btcData.candles, '1h');

  const warmup = 55;
  const horizon24Bars = 24;
  const horizon7dBars = 168;
  const maxUsableIdx = suiSeries.candles.length - horizon7dBars - 1;

  if (maxUsableIdx - warmup < 250) {
    throw new Error(`Not enough aligned bars to train (usable=${maxUsableIdx - warmup}).`);
  }

  const X: number[][] = [];
  const y24h: number[] = [];
  const y7d: number[] = [];
  const yRegime: number[] = [];
  const mae24h: number[] = [];

  for (let i = warmup; i <= maxUsableIdx; i++) {
    const c = suiSeries.candles[i]!;
    const dayKey = new Date(c.timestampSec * 1000).toISOString().slice(0, 10);
    const fngVal = fngByDay.get(dayKey) ?? null;

    const vec = extractStationaryFeatureVectorAt(suiSeries, i, {
      btcSeries,
      fearAndGreedValue: fngVal,
      newsSentimentScore: 0, // historical news archive neutral; live inference injects live scored sentiment
    });

    const curClose = suiSeries.closes[i]!;
    const fwd24 = Math.log(suiSeries.closes[i + horizon24Bars]! / curClose);
    const fwd7d = Math.log(suiSeries.closes[i + horizon7dBars]! / curClose);
    const reg = labelForwardRegimeClass(suiSeries, i, horizon24Bars);

    let minLow24 = curClose;
    for (let j = i + 1; j <= i + horizon24Bars; j++) {
      if (suiSeries.candles[j]!.low < minLow24) minLow24 = suiSeries.candles[j]!.low;
    }
    const mae = Math.log(Math.max(1e-12, minLow24) / curClose);

    X.push(vec);
    y24h.push(Math.max(-0.45, Math.min(0.45, fwd24)));
    y7d.push(Math.max(-0.75, Math.min(0.75, fwd7d)));
    yRegime.push(reg);
    mae24h.push(Math.max(-0.45, Math.min(0, mae)));
  }

  console.log(
    `[ML Trainer] Built stationary feature matrix: ${X.length} samples x ${MARKET_FEATURE_NAMES.length} features.`
  );

  // Feature standardization stats (used by Historical Pattern Analog Matcher)
  const numF = MARKET_FEATURE_NAMES.length;
  const featureMeans = new Array<number>(numF).fill(0);
  const featureStds = new Array<number>(numF).fill(1);
  for (let f = 0; f < numF; f++) {
    const mean = X.reduce((acc, row) => acc + (row[f] ?? 0), 0) / X.length;
    const variance =
      X.reduce((acc, row) => {
        const d = (row[f] ?? 0) - mean;
        return acc + d * d;
      }, 0) / X.length;
    featureMeans[f] = Number(mean.toFixed(6));
    featureStds[f] = Number(Math.max(1e-5, Math.sqrt(variance)).toFixed(6));
  }

  console.log('[ML Trainer] Running strict purged walk-forward out-of-sample validation (embargo=24h)...');
  const backtest = runPurgedWalkForwardValidation({
    X,
    y24h,
    yRegime,
    embargoBars: horizon24Bars,
    folds: 4,
    roundTripFeePct: 0.35,
  });

  console.log('[ML Trainer] Walk-Forward Out-of-Sample Results:');
  console.log(JSON.stringify(backtest, null, 2));

  console.log('[ML Trainer] Training final production Quantile GBDT ensembles (24h + 7d) & Regime Classifier...');
  const h24 = {
    horizon: '24h' as const,
    forwardBars: horizon24Bars,
    p15: trainQuantileGbdt({ X, y: y24h, alpha: 0.15, numTrees: 44, learningRate: 0.055, maxDepth: 3, seed: 2415 }),
    p50: trainQuantileGbdt({ X, y: y24h, alpha: 0.50, numTrees: 48, learningRate: 0.055, maxDepth: 3, seed: 2450 }),
    p85: trainQuantileGbdt({ X, y: y24h, alpha: 0.85, numTrees: 44, learningRate: 0.055, maxDepth: 3, seed: 2485 }),
  };

  const h7d = {
    horizon: '7d' as const,
    forwardBars: horizon7dBars,
    p15: trainQuantileGbdt({ X, y: y7d, alpha: 0.15, numTrees: 40, learningRate: 0.055, maxDepth: 3, seed: 715 }),
    p50: trainQuantileGbdt({ X, y: y7d, alpha: 0.50, numTrees: 44, learningRate: 0.055, maxDepth: 3, seed: 750 }),
    p85: trainQuantileGbdt({ X, y: y7d, alpha: 0.85, numTrees: 40, learningRate: 0.055, maxDepth: 3, seed: 785 }),
  };

  const regimeModel = trainMulticlassGbdt({
    X,
    yClass: yRegime,
    numTrees: 30,
    learningRate: 0.08,
    maxDepth: 3,
    seed: 9024,
  });

  // Compact subsampled historical analog bank (every ~6h -> ~300 diverse market snapshots)
  const stride = Math.max(1, Math.floor(X.length / 320));
  const analogBank: HistoricalAnalogBankEntry[] = [];
  for (let i = 0; i < X.length; i += stride) {
    analogBank.push({
      f: projectToAnalogFingerprint(X[i]!, featureMeans, featureStds),
      r24: Number(y24h[i]!.toFixed(5)),
      r7d: Number(y7d[i]!.toFixed(5)),
      mae24: Number(mae24h[i]!.toFixed(5)),
    });
  }

  const artifact: GbdtModelArtifact = {
    format: 'iwallet-gbdt-v1',
    engine: 'iwallet-ts-gbdt',
    assetTrainedOn: 'SUI-USD',
    timeframe: '1h',
    trainedAt: new Date().toISOString(),
    sampleCount: X.length,
    featureNames: [...MARKET_FEATURE_NAMES],
    featureMeans,
    featureStds,
    horizons: {
      '24h': h24,
      '7d': h7d,
    },
    regimeModel,
    analogBank,
    backtest,
  };

  const here = path.dirname(fileURLToPath(import.meta.url));
  const outPath = path.resolve(here, '../src/market-research/models/sui-market-gbdt.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const serialized = JSON.stringify(artifact);
  fs.writeFileSync(outPath, serialized, 'utf8');

  console.log(
    `[ML Trainer] ✅ Saved portable GBDT artifact (${(serialized.length / 1024).toFixed(1)} KB) -> ${outPath}`
  );
}

main().catch((err) => {
  console.error('[ML Trainer] Failed:', err);
  process.exit(1);
});
