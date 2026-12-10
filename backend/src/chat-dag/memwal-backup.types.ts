export type MemWalBackupFrequency = 'off' | 'daily' | 'weekly' | 'monthly';

export type MemWalBackupTrigger = 'manual' | 'scheduled';

export type MemWalBackupRunStatus = 'completed' | 'needs_topup' | 'failed';

export type MemWalWalrusCommitStatus = 'committed_walrus' | 'staged_durable' | 'skipped';

export interface MemWalBackupConfig {
  frequency: MemWalBackupFrequency;
  /** Preferred UTC hour (0-23) when scheduled backups run (default 2 = 2:00 AM, WhatsApp style). */
  preferredHourUtc: number;
  /** Preferred asset symbol or Move coinType to pay with (auto-converted to WAL if not WAL). */
  paymentAsset: string;
  /** Whether to bundle Assistant Memory (contacts, preferences, notes) alongside chat threads. */
  includeMemory: boolean;
  /** Always true when paying with a non-WAL asset; system converts equivalent WAL automatically. */
  autoConvertToWal: boolean;
  updatedAtMs: number;
}

export interface MemWalBackupReserve {
  walCreditsBalance: number;
  totalWalSpent: number;
  totalBackupsCompleted: number;
  lastTopUpAtMs: number | null;
  lastTopUpAsset: string | null;
  lastTopUpAmountHuman: string | null;
  lastTopUpTxDigest: string | null;
}

export interface MemWalBackupRunRecord {
  id: string;
  createdAtMs: number;
  trigger: MemWalBackupTrigger;
  status: MemWalBackupRunStatus;
  walrusStatus: MemWalWalrusCommitStatus;
  threadsCount: number;
  messagesCount: number;
  memoryItemCount: number;
  compressedBytes: number;
  encodedWalrusBytes: number;
  storageUnitsMb: number;
  retentionEpochs: number;
  walCost: number;
  paidAsset: string;
  paidAmountHuman: string;
  conversionRoute: string;
  txDigest: string | null;
  suiscanUrl: string | null;
  memwalJobIds: string[];
  error?: string | null;
}

export interface StoredMemWalBackupPrefs {
  version: 1;
  config: MemWalBackupConfig;
  reserve: MemWalBackupReserve;
  lastBackupAtMs: number | null;
  nextBackupAtMs: number | null;
  lastBackupStatus: MemWalBackupRunStatus | 'idle';
  lastBackupError: string | null;
  history: MemWalBackupRunRecord[];
}

export interface MemWalBackupAssetOption {
  symbol: string;
  name: string;
  coinType: string;
  decimals: number;
  availableHuman: number;
  availableRaw: string;
  formattedBalance: string;
  assetPriceUsd: number;
  requiredHuman: number;
  requiredRaw: string;
  walEquivalent: number;
  conversionFeePct: number;
  conversionRoute: string;
  canAfford: boolean;
  isDirectWal: boolean;
}

export interface MemWalBackupEstimate {
  totalThreads: number;
  totalMessages: number;
  totalSegments: number;
  memoryItemCount: number;
  compressedBytes: number;
  encodedWalrusBytes: number;
  storageUnitsMb: number;
  retentionEpochs: number;
  walPerMbPerEpoch: number;
  walWriteFeePerMb: number;
  walRequiredPerBackup: number;
  walPriceUsd: number;
  estimatedUsdPerBackup: number;
  recommendedAsset: string;
  options: MemWalBackupAssetOption[];
}

export interface MemWalBackupStatusSnapshot {
  config: MemWalBackupConfig;
  estimate: MemWalBackupEstimate;
  reserve: MemWalBackupReserve & {
    estimatedBackupsRemaining: number;
  };
  schedule: {
    lastBackupAtMs: number | null;
    nextBackupAtMs: number | null;
    lastBackupStatus: MemWalBackupRunStatus | 'idle';
    lastBackupError: string | null;
    memwalAccountId: string | null;
    memwalNamespace: string | null;
    settlementTreasuryAddress: string;
  };
  history: MemWalBackupRunRecord[];
}

export interface MemWalBackupPaymentQuote {
  mode: 'backup_now' | 'topup_reserve';
  backupCount: number;
  walAmount: number;
  walPriceUsd: number;
  estimatedUsd: number;
  asset: string;
  assetSymbol: string;
  coinType: string;
  decimals: number;
  assetPriceUsd: number;
  paymentAmountHuman: number;
  paymentAmountFormatted: string;
  paymentAmountRaw: string;
  conversionFeePct: number;
  conversionRoute: string;
  isDirectWal: boolean;
}

export interface BackupHoldingInput {
  coinType: string;
  symbol: string;
  name: string;
  decimals: number;
  totalRaw: string;
  formattedBalance: string;
}

// Canonical Walrus storage pricing constants (RedStuff erasure-coded ~4.8x expansion)
export const WALRUS_REDSTUFF_EXPANSION = 4.8;
export const WALRUS_MIN_ENCODED_BYTES = 64 * 1024; // 64 KiB minimum encoded unit
export const WALRUS_WAL_PER_MB_PER_EPOCH = 0.0005; // 0.0005 WAL / MiB / epoch
export const WALRUS_WRITE_FEE_WAL_PER_MB = 0.002; // 0.002 WAL / MiB write certification
export const WALRUS_MIN_WAL_PER_BACKUP = 0.005; // Floor per encrypted backup snapshot
export const WAL_AUTO_CONVERSION_BUFFER_PCT = 0.5; // 0.5% slippage/conversion buffer for non-WAL assets

export const RETENTION_EPOCHS_BY_FREQUENCY: Record<MemWalBackupFrequency, number> = {
  off: 30,
  daily: 30,
  weekly: 90,
  monthly: 180,
};

export const FALLBACK_SPOT_PRICES_USD: Record<string, number> = {
  WAL: 0.42,
  SUI: 1.95,
  USDC: 1.0,
  DBUSDC: 1.0,
  USDT: 1.0,
  DBUSDT: 1.0,
  BUCK: 1.0,
  DEEP: 0.14,
  CETUS: 0.18,
  NAVX: 0.08,
  SCA: 0.16,
  SEND: 0.55,
  BLUE: 0.12,
  NS: 0.2,
  DBTC: 92000,
  BTC: 92000,
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function roundWal(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Number(val.toFixed(6));
}

export function roundAssetAmount(val: number, decimals: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  const places = Math.min(Math.max(2, decimals), 6);
  const factor = Math.pow(10, places);
  return Math.ceil(val * factor) / factor;
}

export function formatAssetAmount(val: number, decimals: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const places = Math.min(Math.max(2, decimals), 6);
  return val.toFixed(places).replace(/\.?0+$/, '');
}

export function amountHumanToRaw(val: number, decimals: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const safeDec = Math.max(0, Math.min(18, Math.trunc(decimals || 0)));
  const scaled = Math.max(1, Math.ceil(val * Math.pow(10, safeDec)));
  return BigInt(scaled).toString();
}

export function rawToHuman(raw: string, decimals: number): number {
  try {
    const n = BigInt(raw || '0');
    const safeDec = Math.max(0, Math.min(18, Math.trunc(decimals || 0)));
    return Number(n) / Math.pow(10, safeDec);
  } catch {
    return 0;
  }
}

export function isValidBackupFrequency(raw: unknown): raw is MemWalBackupFrequency {
  return raw === 'off' || raw === 'daily' || raw === 'weekly' || raw === 'monthly';
}

export function computeNextBackupAtMs(
  frequency: MemWalBackupFrequency,
  preferredHourUtc: number,
  fromMs: number = Date.now()
): number | null {
  if (frequency === 'off') return null;
  const safeHour = Number.isFinite(preferredHourUtc)
    ? Math.max(0, Math.min(23, Math.floor(preferredHourUtc)))
    : 2;

  const base = new Date(fromMs);
  const candidate = new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), safeHour, 0, 0, 0)
  );

  if (frequency === 'daily') {
    if (candidate.getTime() <= fromMs + 60_000) {
      return candidate.getTime() + DAY_MS;
    }
    return candidate.getTime();
  }

  if (frequency === 'weekly') {
    let next = candidate.getTime();
    if (next <= fromMs + 60_000) {
      next += 7 * DAY_MS;
    } else {
      // Schedule 7 days out at preferredHourUtc unless it's a brand-new first run today
      next += 7 * DAY_MS;
    }
    return next;
  }

  // Monthly: same day next month (clamped safely to day 28 so Feb never overflows)
  const clampedDay = Math.min(28, base.getUTCDate());
  const nextMonth = new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, clampedDay, safeHour, 0, 0, 0)
  );
  return nextMonth.getTime();
}

export function computeWalStorageRequirement(params: {
  compressedBytes: number;
  frequency: MemWalBackupFrequency;
  walPriceUsd?: number;
}): {
  compressedBytes: number;
  encodedWalrusBytes: number;
  storageUnitsMb: number;
  retentionEpochs: number;
  walRequiredPerBackup: number;
  walPriceUsd: number;
  estimatedUsdPerBackup: number;
} {
  const compressedBytes = Math.max(0, Math.floor(params.compressedBytes || 0));
  const encodedWalrusBytes = Math.max(
    WALRUS_MIN_ENCODED_BYTES,
    Math.ceil(Math.max(compressedBytes, 4096) * WALRUS_REDSTUFF_EXPANSION)
  );
  const storageUnitsMb = Math.max(1, Math.ceil(encodedWalrusBytes / (1024 * 1024)));
  const retentionEpochs = RETENTION_EPOCHS_BY_FREQUENCY[params.frequency] || 30;
  const rawWal =
    storageUnitsMb * (WALRUS_WAL_PER_MB_PER_EPOCH * retentionEpochs + WALRUS_WRITE_FEE_WAL_PER_MB);
  const walRequiredPerBackup = roundWal(Math.max(WALRUS_MIN_WAL_PER_BACKUP, rawWal));
  const walPriceUsd =
    params.walPriceUsd && Number.isFinite(params.walPriceUsd) && params.walPriceUsd > 0
      ? params.walPriceUsd
      : FALLBACK_SPOT_PRICES_USD.WAL!;
  const estimatedUsdPerBackup = Number((walRequiredPerBackup * walPriceUsd).toFixed(4));

  return {
    compressedBytes,
    encodedWalrusBytes,
    storageUnitsMb,
    retentionEpochs,
    walRequiredPerBackup,
    walPriceUsd,
    estimatedUsdPerBackup,
  };
}

export function resolveNormalizedSpotPriceUsd(
  symbol: string,
  livePrices: Record<string, number>
): number {
  const upper = String(symbol || '').trim().toUpperCase();
  if (!upper) return 0;
  if (livePrices[upper] && livePrices[upper]! > 0) return livePrices[upper]!;
  if (upper === 'DBUSDC' || upper === 'USDC' || upper === 'DBUSDT' || upper === 'USDT') {
    return 1.0;
  }
  if (upper === 'DBTC' && livePrices.BTC && livePrices.BTC > 0) return livePrices.BTC;
  return FALLBACK_SPOT_PRICES_USD[upper] ?? 0;
}

export function buildBackupPaymentOptions(params: {
  walNeeded: number;
  walPriceUsd: number;
  holdings: ReadonlyArray<BackupHoldingInput>;
  livePricesUsd: Record<string, number>;
}): { options: MemWalBackupAssetOption[]; recommendedAsset: string } {
  const walNeeded = Math.max(WALRUS_MIN_WAL_PER_BACKUP, params.walNeeded);
  const walPriceUsd =
    params.walPriceUsd > 0 ? params.walPriceUsd : FALLBACK_SPOT_PRICES_USD.WAL!;

  const options: MemWalBackupAssetOption[] = [];
  const seenSymbols = new Set<string>();

  for (const h of params.holdings) {
    const symbol = String(h.symbol || '').trim().toUpperCase();
    if (!symbol || seenSymbols.has(symbol)) continue;
    const availableHuman = rawToHuman(h.totalRaw, h.decimals);
    if (availableHuman <= 0) continue;

    const isDirectWal = symbol === 'WAL';
    const assetPriceUsd = isDirectWal
      ? walPriceUsd
      : resolveNormalizedSpotPriceUsd(symbol, params.livePricesUsd);
    if (assetPriceUsd <= 0) continue;

    seenSymbols.add(symbol);
    const conversionFeePct = isDirectWal ? 0 : WAL_AUTO_CONVERSION_BUFFER_PCT;
    const rawRequired = isDirectWal
      ? walNeeded
      : (walNeeded * walPriceUsd * (1 + conversionFeePct / 100)) / assetPriceUsd;
    const requiredHuman = roundAssetAmount(rawRequired, h.decimals);
    const requiredRaw = amountHumanToRaw(requiredHuman, h.decimals);
    const canAfford = BigInt(h.totalRaw || '0') >= BigInt(requiredRaw || '0');

    const conversionRoute = isDirectWal
      ? 'Direct WAL storage payment (0% conversion fee)'
      : symbol === 'SUI' || symbol === 'USDC' || symbol === 'DBUSDC'
        ? `${symbol} → WAL (Auto-converted via DeepBook V3 / iWallet WAL Desk)`
        : `${symbol} → SUI → WAL (Auto-converted via iWallet WAL Desk)`;

    options.push({
      symbol,
      name: h.name || symbol,
      coinType: h.coinType,
      decimals: h.decimals,
      availableHuman,
      availableRaw: h.totalRaw,
      formattedBalance: h.formattedBalance,
      assetPriceUsd,
      requiredHuman,
      requiredRaw,
      walEquivalent: roundWal(walNeeded),
      conversionFeePct,
      conversionRoute,
      canAfford,
      isDirectWal,
    });
  }

  // Always include SUI and USDC reference options if user has zero holdings yet so pricing is still transparent
  for (const fallback of [
    { symbol: 'SUI', name: 'Sui', coinType: '0x2::sui::SUI', decimals: 9 },
    {
      symbol: 'USDC',
      name: 'USD Coin',
      coinType: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
      decimals: 6,
    },
  ]) {
    if (seenSymbols.has(fallback.symbol)) continue;
    const assetPriceUsd = resolveNormalizedSpotPriceUsd(fallback.symbol, params.livePricesUsd);
    if (assetPriceUsd <= 0) continue;
    const conversionFeePct = WAL_AUTO_CONVERSION_BUFFER_PCT;
    const requiredHuman = roundAssetAmount(
      (walNeeded * walPriceUsd * (1 + conversionFeePct / 100)) / assetPriceUsd,
      fallback.decimals
    );
    options.push({
      symbol: fallback.symbol,
      name: fallback.name,
      coinType: fallback.coinType,
      decimals: fallback.decimals,
      availableHuman: 0,
      availableRaw: '0',
      formattedBalance: `0 ${fallback.symbol}`,
      assetPriceUsd,
      requiredHuman,
      requiredRaw: amountHumanToRaw(requiredHuman, fallback.decimals),
      walEquivalent: roundWal(walNeeded),
      conversionFeePct,
      conversionRoute: `${fallback.symbol} → WAL (Auto-converted via DeepBook V3 / iWallet WAL Desk)`,
      canAfford: false,
      isDirectWal: false,
    });
  }

  // Sort: affordable first, then WAL > USDC/DBUSDC > SUI > highest USD value
  const priorityRank = (sym: string): number => {
    if (sym === 'WAL') return 0;
    if (sym === 'USDC' || sym === 'DBUSDC') return 1;
    if (sym === 'SUI') return 2;
    return 3;
  };
  options.sort((a, b) => {
    if (a.canAfford !== b.canAfford) return a.canAfford ? -1 : 1;
    const rDiff = priorityRank(a.symbol) - priorityRank(b.symbol);
    if (rDiff !== 0) return rDiff;
    return b.availableHuman * b.assetPriceUsd - a.availableHuman * a.assetPriceUsd;
  });

  const recommendedAsset =
    options.find((o) => o.canAfford)?.symbol || options[0]?.symbol || 'SUI';

  return { options, recommendedAsset };
}

export function defaultStoredMemWalBackupPrefs(nowMs = Date.now()): StoredMemWalBackupPrefs {
  return {
    version: 1,
    config: {
      frequency: 'off',
      preferredHourUtc: 2,
      paymentAsset: 'SUI',
      includeMemory: true,
      autoConvertToWal: true,
      updatedAtMs: nowMs,
    },
    reserve: {
      walCreditsBalance: 0,
      totalWalSpent: 0,
      totalBackupsCompleted: 0,
      lastTopUpAtMs: null,
      lastTopUpAsset: null,
      lastTopUpAmountHuman: null,
      lastTopUpTxDigest: null,
    },
    lastBackupAtMs: null,
    nextBackupAtMs: null,
    lastBackupStatus: 'idle',
    lastBackupError: null,
    history: [],
  };
}

export function normalizeStoredMemWalBackupPrefs(raw: unknown): StoredMemWalBackupPrefs {
  const base = defaultStoredMemWalBackupPrefs();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, any>;
  const cfg = r.config && typeof r.config === 'object' ? r.config : {};
  const res = r.reserve && typeof r.reserve === 'object' ? r.reserve : {};

  const frequency: MemWalBackupFrequency = isValidBackupFrequency(cfg.frequency)
    ? cfg.frequency
    : base.config.frequency;
  const preferredHourUtc =
    typeof cfg.preferredHourUtc === 'number' && Number.isFinite(cfg.preferredHourUtc)
      ? Math.max(0, Math.min(23, Math.floor(cfg.preferredHourUtc)))
      : base.config.preferredHourUtc;

  const history: MemWalBackupRunRecord[] = Array.isArray(r.history)
    ? r.history
        .filter((h: any) => h && typeof h === 'object' && typeof h.id === 'string')
        .slice(0, 20)
    : [];

  return {
    version: 1,
    config: {
      frequency,
      preferredHourUtc,
      paymentAsset:
        typeof cfg.paymentAsset === 'string' && cfg.paymentAsset.trim()
          ? cfg.paymentAsset.trim().toUpperCase()
          : base.config.paymentAsset,
      includeMemory: cfg.includeMemory !== false,
      autoConvertToWal: true,
      updatedAtMs:
        typeof cfg.updatedAtMs === 'number' && Number.isFinite(cfg.updatedAtMs)
          ? cfg.updatedAtMs
          : base.config.updatedAtMs,
    },
    reserve: {
      walCreditsBalance:
        typeof res.walCreditsBalance === 'number' && Number.isFinite(res.walCreditsBalance) && res.walCreditsBalance >= 0
          ? roundWal(res.walCreditsBalance)
          : 0,
      totalWalSpent:
        typeof res.totalWalSpent === 'number' && Number.isFinite(res.totalWalSpent) && res.totalWalSpent >= 0
          ? roundWal(res.totalWalSpent)
          : 0,
      totalBackupsCompleted:
        typeof res.totalBackupsCompleted === 'number' && Number.isFinite(res.totalBackupsCompleted) && res.totalBackupsCompleted >= 0
          ? Math.floor(res.totalBackupsCompleted)
          : 0,
      lastTopUpAtMs:
        typeof res.lastTopUpAtMs === 'number' && Number.isFinite(res.lastTopUpAtMs)
          ? res.lastTopUpAtMs
          : null,
      lastTopUpAsset: typeof res.lastTopUpAsset === 'string' ? res.lastTopUpAsset : null,
      lastTopUpAmountHuman:
        typeof res.lastTopUpAmountHuman === 'string' ? res.lastTopUpAmountHuman : null,
      lastTopUpTxDigest: typeof res.lastTopUpTxDigest === 'string' ? res.lastTopUpTxDigest : null,
    },
    lastBackupAtMs:
      typeof r.lastBackupAtMs === 'number' && Number.isFinite(r.lastBackupAtMs)
        ? r.lastBackupAtMs
        : null,
    nextBackupAtMs:
      frequency === 'off'
        ? null
        : typeof r.nextBackupAtMs === 'number' && Number.isFinite(r.nextBackupAtMs)
          ? r.nextBackupAtMs
          : computeNextBackupAtMs(frequency, preferredHourUtc),
    lastBackupStatus:
      r.lastBackupStatus === 'completed' ||
      r.lastBackupStatus === 'needs_topup' ||
      r.lastBackupStatus === 'failed'
        ? r.lastBackupStatus
        : 'idle',
    lastBackupError: typeof r.lastBackupError === 'string' ? r.lastBackupError : null,
    history,
  };
}
