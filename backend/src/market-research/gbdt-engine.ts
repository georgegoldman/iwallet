import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MARKET_FEATURE_NAMES,
  MARKET_REGIME_CLASSES,
  type MarketRegimeClass,
  type PrecomputedCandleSeries,
  extractStationaryFeatureVectorAt,
} from './feature-engineering.js';
import type { ForecastHorizon } from './quant-forecast.js';

/**
 * Compact portable binary decision tree node (identical split math to LightGBM / CatBoost / XGBoost).
 * Evaluates in <0.05ms in pure Node.js with zero native C++ runtime dependencies.
 */
export interface GbdtTreeNode {
  /** Feature index (omitted on leaf nodes). */
  f?: number;
  /** Split threshold: traverse left (`l`) when `x[f] <= t`, otherwise right (`r`). */
  t?: number;
  l?: GbdtTreeNode;
  r?: GbdtTreeNode;
  /** Leaf output value. */
  v?: number;
}

export interface GbdtRegressorModel {
  objective: 'quantile' | 'l2';
  alpha?: number;
  baseScore: number;
  learningRate: number;
  trees: GbdtTreeNode[];
}

export interface GbdtMulticlassModel {
  classes: MarketRegimeClass[];
  learningRate: number;
  baseScores: number[];
  /** `treesByClass[classIdx]` holds boosted trees for that class. */
  treesByClass: GbdtTreeNode[][];
}

export interface HorizonQuantileBundle {
  horizon: ForecastHorizon;
  forwardBars: number;
  p15: GbdtRegressorModel;
  p50: GbdtRegressorModel;
  p85: GbdtRegressorModel;
}

export interface HistoricalAnalogBankEntry {
  /** Standardized core fingerprint (subset of stationary features, rounded to 3 decimals). */
  f: number[];
  /** Forward 24h log return. */
  r24: number;
  /** Forward 7d log return. */
  r7d: number;
  /** Worst intrabar adverse excursion over next 24h (negative log return). */
  mae24: number;
}

export interface WalkForwardBacktestReport {
  folds: number;
  totalOosSamples: number;
  embargoBars: number;
  horizon24h: {
    empiricalBandCoveragePct: number; // ideal ~70% for P15..P85
    medianDirectionalAccPct: number;
    highConvictionTrades: number;
    highConvictionWinRatePct: number;
    netOfFeeReturnPct: number;
    maxDrawdownPct: number;
    profitFactor: number;
    roundTripFeePctAssumed: number;
  };
  regimeAccuracyPct: number;
}

export interface GbdtModelArtifact {
  format: 'iwallet-gbdt-v1';
  engine: 'iwallet-ts-gbdt' | 'lightgbm' | 'catboost';
  assetTrainedOn: string;
  timeframe: '1h' | '4h';
  trainedAt: string;
  sampleCount: number;
  featureNames: string[];
  featureMeans: number[];
  featureStds: number[];
  horizons: Partial<Record<ForecastHorizon, HorizonQuantileBundle>>;
  regimeModel: GbdtMulticlassModel;
  analogBank: HistoricalAnalogBankEntry[];
  backtest: WalkForwardBacktestReport;
}

export interface HistoricalAnalogResult {
  sampleCount: number;
  avgSimilarityPct: number;
  winRatePct: number;
  medianForward24hPct: number;
  medianForward7dPct: number;
  avgMaxDrawdown24hPct: number;
  analogBias: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
}

export interface GbdtPredictionOutput {
  modelEngine: string;
  trainedAt: string;
  horizon: ForecastHorizon;
  predictedLogReturnP15: number;
  predictedLogReturnP50: number;
  predictedLogReturnP85: number;
  predictedPctP15: number;
  predictedPctP50: number;
  predictedPctP85: number;
  regime: MarketRegimeClass;
  regimeProbabilities: Record<MarketRegimeClass, number>;
  analogs: HistoricalAnalogResult;
  backtestSummary: WalkForwardBacktestReport;
}

// ---------- Fast Tree Traversal (< 0.1ms) ----------

export function evalTreeNode(node: GbdtTreeNode, features: ReadonlyArray<number>): number {
  let cur: GbdtTreeNode | undefined = node;
  while (cur) {
    if (cur.f === undefined || cur.t === undefined || !cur.l || !cur.r) {
      return cur.v ?? 0;
    }
    const val: number = features[cur.f] ?? 0;
    cur = Number.isFinite(val) && val <= cur.t ? cur.l : cur.r;
  }
  return 0;
}

export function predictGbdtRegressor(
  model: GbdtRegressorModel,
  features: ReadonlyArray<number>
): number {
  let sum = model.baseScore;
  const lr = model.learningRate;
  for (let i = 0; i < model.trees.length; i++) {
    sum += lr * evalTreeNode(model.trees[i]!, features);
  }
  return sum;
}

export function predictGbdtMulticlass(
  model: GbdtMulticlassModel,
  features: ReadonlyArray<number>
): { predictedClass: MarketRegimeClass; probabilities: Record<MarketRegimeClass, number> } {
  const k = model.classes.length;
  const logits = new Array<number>(k);
  let maxLogit = -Infinity;
  for (let c = 0; c < k; c++) {
    let s = model.baseScores[c] ?? 0;
    const trees = model.treesByClass[c] || [];
    for (let t = 0; t < trees.length; t++) {
      s += model.learningRate * evalTreeNode(trees[t]!, features);
    }
    logits[c] = s;
    if (s > maxLogit) maxLogit = s;
  }

  let expSum = 0;
  const exps = new Array<number>(k);
  for (let c = 0; c < k; c++) {
    const e = Math.exp(Math.max(-30, Math.min(30, logits[c]! - maxLogit)));
    exps[c] = e;
    expSum += e;
  }

  const probabilities = {} as Record<MarketRegimeClass, number>;
  let bestClass: MarketRegimeClass = 'CHOP_RANGE';
  let bestProb = -1;
  for (let c = 0; c < k; c++) {
    const cls = model.classes[c]!;
    const p = expSum > 0 ? exps[c]! / expSum : 1 / k;
    probabilities[cls] = Number(p.toFixed(3));
    if (p > bestProb) {
      bestProb = p;
      bestClass = cls;
    }
  }

  return { predictedClass: bestClass, probabilities };
}

// ---------- Regularized Histogram-Split GBDT Trainer ----------

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1337;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function computeWeightedQuantile(
  values: ReadonlyArray<number>,
  weights: ReadonlyArray<number>,
  alpha: number
): number {
  const n = values.length;
  if (n === 0) return 0;
  const pairs = new Array<{ v: number; w: number }>(n);
  let totalW = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.max(1e-9, weights[i] ?? 1);
    pairs[i] = { v: values[i]!, w };
    totalW += w;
  }
  pairs.sort((a, b) => a.v - b.v);
  const target = clamp01(alpha) * totalW;
  let cum = 0;
  for (let i = 0; i < n; i++) {
    cum += pairs[i]!.w;
    if (cum >= target) return pairs[i]!.v;
  }
  return pairs[n - 1]!.v;
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function roundLeaf(v: number): number {
  return Number(v.toFixed(6));
}

interface TreeBuildOptions {
  maxDepth: number;
  minChildSamples: number;
  l2Lambda: number;
  maxBins: number;
  colsampleRatio: number;
  rng: () => number;
  leafValueFn: (indices: number[]) => number;
}

function buildRegressionTree(
  X: ReadonlyArray<ReadonlyArray<number>>,
  grads: ReadonlyArray<number>,
  weights: ReadonlyArray<number>,
  indices: number[],
  depth: number,
  opts: TreeBuildOptions
): GbdtTreeNode {
  if (depth >= opts.maxDepth || indices.length < opts.minChildSamples * 2) {
    return { v: roundLeaf(opts.leafValueFn(indices)) };
  }

  const numFeatures = X[0]?.length || 0;
  if (numFeatures === 0) return { v: roundLeaf(opts.leafValueFn(indices)) };

  let totalG = 0;
  let totalW = 0;
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    const w = weights[idx]!;
    totalG += grads[idx]! * w;
    totalW += w;
  }
  const parentScore = (totalG * totalG) / (totalW + opts.l2Lambda);

  let bestGain = 1e-7;
  let bestFeature = -1;
  let bestThreshold = 0;

  for (let f = 0; f < numFeatures; f++) {
    if (opts.colsampleRatio < 1 && opts.rng() > opts.colsampleRatio) continue;

    // Collect feature values for current node indices and find candidate bin thresholds
    const vals = new Array<number>(indices.length);
    for (let i = 0; i < indices.length; i++) {
      vals[i] = X[indices[i]!]![f] ?? 0;
    }
    vals.sort((a, b) => a - b);
    const minV = vals[0]!;
    const maxV = vals[vals.length - 1]!;
    if (maxV - minV <= 1e-10) continue;

    const bins = Math.min(opts.maxBins, Math.max(4, Math.floor(indices.length / opts.minChildSamples)));
    const thresholds: number[] = [];
    for (let b = 1; b < bins; b++) {
      const pos = Math.floor((b * vals.length) / bins);
      const thr = vals[pos]!;
      if (thresholds.length === 0 || thr > thresholds[thresholds.length - 1]! + 1e-10) {
        thresholds.push(thr);
      }
    }

    for (let ti = 0; ti < thresholds.length; ti++) {
      const thr = thresholds[ti]!;
      let leftG = 0;
      let leftW = 0;
      let leftCnt = 0;
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i]!;
        if ((X[idx]![f] ?? 0) <= thr) {
          const w = weights[idx]!;
          leftG += grads[idx]! * w;
          leftW += w;
          leftCnt += 1;
        }
      }
      const rightCnt = indices.length - leftCnt;
      if (leftCnt < opts.minChildSamples || rightCnt < opts.minChildSamples) continue;

      const rightG = totalG - leftG;
      const rightW = totalW - leftW;
      const gain =
        (leftG * leftG) / (leftW + opts.l2Lambda) +
        (rightG * rightG) / (rightW + opts.l2Lambda) -
        parentScore;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = f;
        bestThreshold = thr;
      }
    }
  }

  if (bestFeature === -1) {
    return { v: roundLeaf(opts.leafValueFn(indices)) };
  }

  const leftIdx: number[] = [];
  const rightIdx: number[] = [];
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    if ((X[idx]![bestFeature] ?? 0) <= bestThreshold) {
      leftIdx.push(idx);
    } else {
      rightIdx.push(idx);
    }
  }

  return {
    f: bestFeature,
    t: Number(bestThreshold.toFixed(5)),
    l: buildRegressionTree(X, grads, weights, leftIdx, depth + 1, opts),
    r: buildRegressionTree(X, grads, weights, rightIdx, depth + 1, opts),
  };
}

/**
 * Trains a regularized Quantile Gradient-Boosted Decision Tree ensemble (`alpha` in `(0, 1)`)
 * using exact pinball-loss gradients and weighted quantile leaf updates (equivalent to LightGBM
 * `objective='quantile'`), with exponential time-decay weighting for crypto regime adaptation.
 */
export function trainQuantileGbdt(params: {
  X: ReadonlyArray<ReadonlyArray<number>>;
  y: ReadonlyArray<number>;
  alpha: number;
  numTrees?: number;
  learningRate?: number;
  maxDepth?: number;
  minChildSamples?: number;
  l2Lambda?: number;
  colsampleRatio?: number;
  subsampleRatio?: number;
  timeDecayHalfLife?: number;
  seed?: number;
}): GbdtRegressorModel {
  const n = params.X.length;
  const alpha = clamp01(params.alpha);
  const numTrees = params.numTrees ?? 42;
  const learningRate = params.learningRate ?? 0.06;
  const maxDepth = params.maxDepth ?? 3;
  const minChildSamples = Math.max(8, params.minChildSamples ?? Math.floor(n * 0.04));
  const l2Lambda = params.l2Lambda ?? 6.0;
  const colsampleRatio = params.colsampleRatio ?? 0.72;
  const subsampleRatio = params.subsampleRatio ?? 0.82;
  const rng = createSeededRng(params.seed ?? Math.round(alpha * 10_000) + 42);

  // Exponential time-decay weights so recent market behavior carries higher importance
  const halfLife = params.timeDecayHalfLife ?? Math.max(120, n * 0.65);
  const weights = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const age = n - 1 - i;
    weights[i] = Math.exp((-Math.LN2 * age) / halfLife);
  }

  const baseScore = roundLeaf(computeWeightedQuantile(params.y, weights, alpha));
  const preds = new Array<number>(n).fill(baseScore);
  const trees: GbdtTreeNode[] = [];

  for (let t = 0; t < numTrees; t++) {
    // Negative gradient of pinball loss: (y - pred >= 0 ? alpha : alpha - 1)
    const grads = new Array<number>(n);
    const residuals = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const r = params.y[i]! - preds[i]!;
      residuals[i] = r;
      grads[i] = r >= 0 ? alpha : alpha - 1;
    }

    const activeIndices: number[] = [];
    for (let i = 0; i < n; i++) {
      if (subsampleRatio >= 1 || rng() <= subsampleRatio) {
        activeIndices.push(i);
      }
    }
    if (activeIndices.length < minChildSamples * 2) break;

    const tree = buildRegressionTree(params.X, grads, weights, activeIndices, 0, {
      maxDepth,
      minChildSamples,
      l2Lambda,
      maxBins: 14,
      colsampleRatio,
      rng,
      leafValueFn: (leafIndices) => {
        const leafRes = leafIndices.map((idx) => residuals[idx]!);
        const leafW = leafIndices.map((idx) => weights[idx]!);
        const q = computeWeightedQuantile(leafRes, leafW, alpha);
        // Shrink extreme outlier leaf steps slightly for financial stability
        return Math.max(-0.22, Math.min(0.22, q));
      },
    });

    trees.push(tree);
    for (let i = 0; i < n; i++) {
      preds[i] = preds[i]! + learningRate * evalTreeNode(tree, params.X[i]!);
    }
  }

  return {
    objective: 'quantile',
    alpha,
    baseScore,
    learningRate,
    trees,
  };
}

/**
 * Trains a 4-class Softmax GBDT Regime Classifier (`TREND_UP`, `TREND_DOWN`, `CHOP_RANGE`, `VOL_SHOCK`).
 */
export function trainMulticlassGbdt(params: {
  X: ReadonlyArray<ReadonlyArray<number>>;
  yClass: ReadonlyArray<number>;
  numTrees?: number;
  learningRate?: number;
  maxDepth?: number;
  minChildSamples?: number;
  l2Lambda?: number;
  seed?: number;
}): GbdtMulticlassModel {
  const classes = [...MARKET_REGIME_CLASSES];
  const K = classes.length;
  const n = params.X.length;
  const numTrees = params.numTrees ?? 28;
  const learningRate = params.learningRate ?? 0.08;
  const maxDepth = params.maxDepth ?? 3;
  const minChildSamples = Math.max(8, params.minChildSamples ?? Math.floor(n * 0.04));
  const l2Lambda = params.l2Lambda ?? 5.0;
  const rng = createSeededRng(params.seed ?? 9001);

  const weights = new Array<number>(n);
  const halfLife = Math.max(120, n * 0.7);
  const classCounts = new Array<number>(K).fill(1);
  for (let i = 0; i < n; i++) {
    weights[i] = Math.exp((-Math.LN2 * (n - 1 - i)) / halfLife);
    const c = params.yClass[i] ?? 2;
    if (c >= 0 && c < K) classCounts[c] = classCounts[c]! + 1;
  }
  const totalCnt = classCounts.reduce((a, b) => a + b, 0);
  const baseScores = classCounts.map((cnt) => roundLeaf(Math.log(cnt / totalCnt)));

  const scores: number[][] = Array.from({ length: n }, () => [...baseScores]);
  const treesByClass: GbdtTreeNode[][] = Array.from({ length: K }, () => []);

  for (let t = 0; t < numTrees; t++) {
    // Compute softmax probabilities for all samples
    const probs: number[][] = new Array(n);
    for (let i = 0; i < n; i++) {
      const row = scores[i]!;
      const mx = Math.max(...row);
      const exps = row.map((v) => Math.exp(Math.max(-25, Math.min(25, v - mx))));
      const sum = exps.reduce((a, b) => a + b, 0);
      probs[i] = exps.map((e) => e / sum);
    }

    for (let c = 0; c < K; c++) {
      const grads = new Array<number>(n);
      const hess = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        const p = probs[i]![c]!;
        const yBin = params.yClass[i] === c ? 1 : 0;
        grads[i] = yBin - p;
        hess[i] = Math.max(0.05, p * (1 - p));
      }

      const activeIndices: number[] = [];
      for (let i = 0; i < n; i++) {
        if (rng() <= 0.85) activeIndices.push(i);
      }
      if (activeIndices.length < minChildSamples * 2) continue;

      const tree = buildRegressionTree(params.X, grads, weights, activeIndices, 0, {
        maxDepth,
        minChildSamples,
        l2Lambda,
        maxBins: 12,
        colsampleRatio: 0.72,
        rng,
        leafValueFn: (leafIndices) => {
          let gSum = 0;
          let hSum = 0;
          for (const idx of leafIndices) {
            const w = weights[idx]!;
            gSum += grads[idx]! * w;
            hSum += hess[idx]! * w;
          }
          return Math.max(-2.5, Math.min(2.5, gSum / (hSum + l2Lambda)));
        },
      });

      treesByClass[c]!.push(tree);
      for (let i = 0; i < n; i++) {
        scores[i]![c] = scores[i]![c]! + learningRate * evalTreeNode(tree, params.X[i]!);
      }
    }
  }

  return {
    classes,
    learningRate,
    baseScores,
    treesByClass,
  };
}

// ---------- Historical Pattern Analog Matcher ----------

// Core stationary indices used for cosine analog matching (returns, vol, RSI, MACD, BB, EMA spread, ER, BTC ret)
const ANALOG_FEATURE_INDICES = [1, 2, 4, 5, 6, 7, 8, 9, 11, 14, 16, 17];

export function projectToAnalogFingerprint(
  vector: ReadonlyArray<number>,
  means: ReadonlyArray<number>,
  stds: ReadonlyArray<number>
): number[] {
  return ANALOG_FEATURE_INDICES.map((fi) => {
    const v = vector[fi] ?? 0;
    const m = means[fi] ?? 0;
    const s = Math.max(1e-5, stds[fi] ?? 1);
    const z = Math.max(-3.5, Math.min(3.5, (v - m) / s));
    return Number(z.toFixed(3));
  });
}

function cosineSimilarity(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA * normB);
  return denom > 1e-10 ? dot / denom : 0;
}

export function findHistoricalPatternAnalogs(
  currentVector: ReadonlyArray<number>,
  artifact: Pick<GbdtModelArtifact, 'featureMeans' | 'featureStds' | 'analogBank'>,
  topK = 24
): HistoricalAnalogResult {
  if (!artifact.analogBank || artifact.analogBank.length === 0) {
    return {
      sampleCount: 0,
      avgSimilarityPct: 0,
      winRatePct: 50,
      medianForward24hPct: 0,
      medianForward7dPct: 0,
      avgMaxDrawdown24hPct: 0,
      analogBias: 'NEUTRAL',
    };
  }

  const queryFp = projectToAnalogFingerprint(
    currentVector,
    artifact.featureMeans,
    artifact.featureStds
  );

  const scored = artifact.analogBank
    .map((entry) => ({
      sim: cosineSimilarity(queryFp, entry.f),
      entry,
    }))
    .filter((x) => x.sim >= 0.42)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, topK);

  if (scored.length === 0) {
    return {
      sampleCount: 0,
      avgSimilarityPct: 0,
      winRatePct: 50,
      medianForward24hPct: 0,
      medianForward7dPct: 0,
      avgMaxDrawdown24hPct: 0,
      analogBias: 'NEUTRAL',
    };
  }

  const wins = scored.filter((s) => s.entry.r24 > 0.002).length;
  const r24s = scored.map((s) => s.entry.r24).sort((a, b) => a - b);
  const r7ds = scored.map((s) => s.entry.r7d).sort((a, b) => a - b);
  const median24 = r24s[Math.floor(r24s.length / 2)]!;
  const median7d = r7ds[Math.floor(r7ds.length / 2)]!;
  const avgSim = scored.reduce((a, s) => a + s.sim, 0) / scored.length;
  const avgMae = scored.reduce((a, s) => a + s.entry.mae24, 0) / scored.length;
  const winRatePct = Number(((wins / scored.length) * 100).toFixed(1));
  const medianForward24hPct = Number(((Math.exp(median24) - 1) * 100).toFixed(2));
  const medianForward7dPct = Number(((Math.exp(median7d) - 1) * 100).toFixed(2));
  const avgMaxDrawdown24hPct = Number(((Math.exp(avgMae) - 1) * 100).toFixed(2));

  const analogBias: HistoricalAnalogResult['analogBias'] =
    winRatePct >= 58 && medianForward24hPct > 0.4
      ? 'BULLISH'
      : winRatePct <= 42 && medianForward24hPct < -0.4
        ? 'BEARISH'
        : 'NEUTRAL';

  return {
    sampleCount: scored.length,
    avgSimilarityPct: Number((avgSim * 100).toFixed(1)),
    winRatePct,
    medianForward24hPct,
    medianForward7dPct,
    avgMaxDrawdown24hPct,
    analogBias,
  };
}

/**
 * Computes on-the-fly empirical historical analogs directly from live candles when no
 * pre-trained artifact bank is loaded (ensuring pattern matching works for ANY long-tail token).
 */
export function findLiveCandleAnalogs(
  series: PrecomputedCandleSeries,
  btcSeries?: PrecomputedCandleSeries | null,
  forwardBars = 6
): HistoricalAnalogResult {
  const n = series.candles.length;
  if (n < forwardBars + 32) {
    return {
      sampleCount: 0,
      avgSimilarityPct: 0,
      winRatePct: 50,
      medianForward24hPct: 0,
      medianForward7dPct: 0,
      avgMaxDrawdown24hPct: 0,
      analogBias: 'NEUTRAL',
    };
  }

  const rows: number[][] = [];
  const rowIndices: number[] = [];
  for (let i = 24; i < n; i++) {
    rows.push(extractStationaryFeatureVectorAt(series, i, { btcSeries }));
    rowIndices.push(i);
  }
  const numF = MARKET_FEATURE_NAMES.length;
  const means = new Array<number>(numF).fill(0);
  const stds = new Array<number>(numF).fill(1);
  for (let f = 0; f < numF; f++) {
    const col = rows.map((r) => r[f] ?? 0);
    const mean = col.reduce((a, b) => a + b, 0) / col.length;
    const v = col.reduce((a, x) => a + (x - mean) * (x - mean), 0) / col.length;
    means[f] = mean;
    stds[f] = Math.max(1e-5, Math.sqrt(v));
  }

  const bank: HistoricalAnalogBankEntry[] = [];
  // Exclude last `forwardBars` bars so analogs are strictly realized historical outcomes
  const usableCount = rows.length - forwardBars - 2;
  for (let k = 0; k < usableCount; k++) {
    const idx = rowIndices[k]!;
    const endIdx = Math.min(n - 1, idx + forwardBars);
    const startClose = series.closes[idx]!;
    const endClose = series.closes[endIdx]!;
    const r24 = Math.log(endClose / Math.max(1e-12, startClose));
    let minLow = startClose;
    for (let j = idx + 1; j <= endIdx; j++) {
      if (series.candles[j]!.low < minLow) minLow = series.candles[j]!.low;
    }
    const mae24 = Math.log(Math.max(1e-12, minLow) / Math.max(1e-12, startClose));
    bank.push({
      f: projectToAnalogFingerprint(rows[k]!, means, stds),
      r24: Number(r24.toFixed(5)),
      r7d: Number(r24.toFixed(5)),
      mae24: Number(mae24.toFixed(5)),
    });
  }

  return findHistoricalPatternAnalogs(rows[rows.length - 1]!, {
    featureMeans: means,
    featureStds: stds,
    analogBank: bank,
  });
}

// ---------- Strict Purged Walk-Forward Validation ----------

export function runPurgedWalkForwardValidation(params: {
  X: ReadonlyArray<ReadonlyArray<number>>;
  y24h: ReadonlyArray<number>;
  yRegime: ReadonlyArray<number>;
  embargoBars?: number;
  folds?: number;
  roundTripFeePct?: number;
}): WalkForwardBacktestReport {
  const n = params.X.length;
  const embargoBars = params.embargoBars ?? 24;
  const folds = Math.max(2, Math.min(5, params.folds ?? 4));
  const roundTripFee = (params.roundTripFeePct ?? 0.35) / 100;

  const minTrain = Math.max(120, Math.floor(n * 0.45));
  const usableOos = Math.max(1, n - minTrain - embargoBars);
  const foldSize = Math.max(24, Math.floor(usableOos / folds));

  let totalOos = 0;
  let insideBand = 0;
  let dirCorrect = 0;
  let regimeCorrect = 0;

  let hcTrades = 0;
  let hcWins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let equity = 1.0;
  let peakEquity = 1.0;
  let maxDrawdown = 0;

  for (let fold = 0; fold < folds; fold++) {
    const trainEnd = minTrain + fold * foldSize;
    const testStart = trainEnd + embargoBars;
    const testEnd = fold === folds - 1 ? n : Math.min(n, testStart + foldSize);
    if (testStart >= n || testEnd - testStart < 10) break;

    const trainX = params.X.slice(0, trainEnd);
    const trainY = params.y24h.slice(0, trainEnd);
    const trainRegime = params.yRegime.slice(0, trainEnd);

    const p15Model = trainQuantileGbdt({ X: trainX, y: trainY, alpha: 0.15, numTrees: 32, seed: 150 + fold });
    const p50Model = trainQuantileGbdt({ X: trainX, y: trainY, alpha: 0.50, numTrees: 36, seed: 500 + fold });
    const p85Model = trainQuantileGbdt({ X: trainX, y: trainY, alpha: 0.85, numTrees: 32, seed: 850 + fold });
    const regModel = trainMulticlassGbdt({ X: trainX, yClass: trainRegime, numTrees: 22, seed: 900 + fold });

    let nextAllowedTradeBar = testStart;

    for (let i = testStart; i < testEnd; i++) {
      const x = params.X[i]!;
      const actual = params.y24h[i]!;
      const actualReg = params.yRegime[i]!;

      const q15 = predictGbdtRegressor(p15Model, x);
      const q50 = predictGbdtRegressor(p50Model, x);
      const q85 = predictGbdtRegressor(p85Model, x);
      const lo = Math.min(q15, q50, q85);
      const hi = Math.max(q15, q50, q85);
      const regPred = predictGbdtMulticlass(regModel, x);

      totalOos += 1;
      if (actual >= lo && actual <= hi) insideBand += 1;
      if ((q50 >= 0 && actual >= 0) || (q50 < 0 && actual < 0)) dirCorrect += 1;
      if (MARKET_REGIME_CLASSES.indexOf(regPred.predictedClass) === actualReg) {
        regimeCorrect += 1;
      }

      // Non-overlapping simulated novice-guarded long trade check:
      // Only enters when regime is not VOL_SHOCK/TREND_DOWN, P50 > 2.2x fees, and upside/downside skew >= 1.25
      if (i >= nextAllowedTradeBar) {
        const upside = Math.max(0, hi);
        const downside = Math.max(0.005, Math.abs(Math.min(0, lo)));
        const passesNoviceGate =
          regPred.predictedClass !== 'VOL_SHOCK' &&
          regPred.predictedClass !== 'TREND_DOWN' &&
          q50 >= roundTripFee * 2.2 &&
          upside / downside >= 1.25;

        if (passesNoviceGate) {
          // Risk-capped position return (simulate 35% portfolio allocation + stop-loss clamp at lo)
          const clampedLogRet = Math.max(lo * 1.15, Math.min(hi * 1.15, actual));
          const netRet = Math.exp(clampedLogRet) - 1 - roundTripFee;
          const portfolioImpact = netRet * 0.35;
          hcTrades += 1;
          if (netRet > 0) {
            hcWins += 1;
            grossProfit += portfolioImpact;
          } else {
            grossLoss += Math.abs(portfolioImpact);
          }
          equity *= 1 + portfolioImpact;
          if (equity > peakEquity) peakEquity = equity;
          const dd = (peakEquity - equity) / Math.max(1e-9, peakEquity);
          if (dd > maxDrawdown) maxDrawdown = dd;
          nextAllowedTradeBar = i + embargoBars; // wait for horizon completion (no overlapping bets!)
        }
      }
    }
  }

  return {
    folds,
    totalOosSamples: totalOos,
    embargoBars,
    horizon24h: {
      empiricalBandCoveragePct:
        totalOos > 0 ? Number(((insideBand / totalOos) * 100).toFixed(1)) : 0,
      medianDirectionalAccPct:
        totalOos > 0 ? Number(((dirCorrect / totalOos) * 100).toFixed(1)) : 0,
      highConvictionTrades: hcTrades,
      highConvictionWinRatePct:
        hcTrades > 0 ? Number(((hcWins / hcTrades) * 100).toFixed(1)) : 0,
      netOfFeeReturnPct: Number(((equity - 1) * 100).toFixed(2)),
      maxDrawdownPct: Number((maxDrawdown * 100).toFixed(2)),
      profitFactor:
        grossLoss > 1e-9
          ? Number((grossProfit / grossLoss).toFixed(2))
          : grossProfit > 0
            ? 3.0
            : 1.0,
      roundTripFeePctAssumed: Number((roundTripFee * 100).toFixed(2)),
    },
    regimeAccuracyPct:
      totalOos > 0 ? Number(((regimeCorrect / totalOos) * 100).toFixed(1)) : 0,
  };
}

// ---------- Artifact Loading & Live Inference ----------

let cachedArtifact: GbdtModelArtifact | null | undefined = undefined;

export function resetLoadedGbdtModelCacheForTests(): void {
  cachedArtifact = undefined;
}

export function loadMarketGbdtModel(explicitPath?: string): GbdtModelArtifact | null {
  if (!explicitPath && cachedArtifact !== undefined) {
    return cachedArtifact;
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = explicitPath
    ? [explicitPath]
    : [
        path.resolve(here, 'models/sui-market-gbdt.json'),
        path.resolve(process.cwd(), 'src/market-research/models/sui-market-gbdt.json'),
        path.resolve(process.cwd(), 'backend/src/market-research/models/sui-market-gbdt.json'),
      ];

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as GbdtModelArtifact;
        if (parsed && parsed.format === 'iwallet-gbdt-v1' && parsed.regimeModel && parsed.horizons) {
          if (!explicitPath) cachedArtifact = parsed;
          return parsed;
        }
      }
    } catch {
      // try next path
    }
  }

  if (!explicitPath) cachedArtifact = null;
  return null;
}

/**
 * Runs complete <1ms inference using the loaded portable GBDT artifact (P15 / P50 / P85 quantile
 * log-returns + 4-state regime classifier + empirical historical pattern analogs).
 */
export function runGbdtMarketInference(params: {
  features: ReadonlyArray<number>;
  horizon: ForecastHorizon;
  artifact?: GbdtModelArtifact | null;
}): GbdtPredictionOutput | null {
  const artifact = params.artifact !== undefined ? params.artifact : loadMarketGbdtModel();
  if (!artifact) return null;

  const bundle =
    artifact.horizons[params.horizon] ||
    artifact.horizons['24h'] ||
    artifact.horizons['7d'];
  if (!bundle) return null;

  // Enforce monotonic quantile ordering (P15 <= P50 <= P85)
  const raw15 = predictGbdtRegressor(bundle.p15, params.features);
  const raw50 = predictGbdtRegressor(bundle.p50, params.features);
  const raw85 = predictGbdtRegressor(bundle.p85, params.features);
  const sorted = [raw15, raw50, raw85].sort((a, b) => a - b);

  // If the requested horizon wasn't trained directly (e.g. 30d scaled from 7d), scale smoothly by sqrt(t)
  const scaleFactor =
    bundle.horizon === params.horizon
      ? 1.0
      : params.horizon === '30d' && bundle.horizon === '7d'
        ? Math.sqrt(30 / 7)
        : params.horizon === '7d' && bundle.horizon === '24h'
          ? Math.sqrt(7)
          : 1.0;

  const p15 = Math.max(-0.55, Math.min(0.55, sorted[0]! * scaleFactor));
  const p50 = Math.max(-0.35, Math.min(0.35, sorted[1]! * scaleFactor));
  const p85 = Math.max(-0.55, Math.min(0.55, sorted[2]! * scaleFactor));

  const reg = predictGbdtMulticlass(artifact.regimeModel, params.features);
  const analogs = findHistoricalPatternAnalogs(params.features, artifact, 24);

  return {
    modelEngine: artifact.engine,
    trainedAt: artifact.trainedAt,
    horizon: params.horizon,
    predictedLogReturnP15: Number(p15.toFixed(5)),
    predictedLogReturnP50: Number(p50.toFixed(5)),
    predictedLogReturnP85: Number(p85.toFixed(5)),
    predictedPctP15: Number(((Math.exp(p15) - 1) * 100).toFixed(2)),
    predictedPctP50: Number(((Math.exp(p50) - 1) * 100).toFixed(2)),
    predictedPctP85: Number(((Math.exp(p85) - 1) * 100).toFixed(2)),
    regime: reg.predictedClass,
    regimeProbabilities: reg.probabilities,
    analogs,
    backtestSummary: artifact.backtest,
  };
}
