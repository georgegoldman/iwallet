import fs from 'node:fs';
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  deliverSharedAlertChannels,
  isValidDiscordWebhook,
  isValidTelegramConfig,
  maskDiscordWebhook,
  pruneExpiredWatcherNotifications,
  WATCHER_NOTIFICATION_TTL_MS,
  type SharedChannelDeliveryStatus,
} from '../shared/alert-delivery.engine.js';
import { CoinGeckoAnalystService } from '../coingecko/coingecko-analyst.service.js';
import {
  getStellarExplorerBaseUrl,
  getStellarHorizonUrl,
  getStellarNetwork,
  getStellarWatcherDefaults,
  isValidStellarContractId,
} from '../utils/constants.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';

export interface StellarPoolScoutRules {
  minReserveUsd: number;
  minVolume24hUsd: number;
  dropActiveMintAuthority: boolean;
  checkRecentTrades: boolean;
}

export function getDefaultStellarScoutRules(): StellarPoolScoutRules {
  const defaults = getStellarWatcherDefaults();
  return {
    minReserveUsd: defaults.minReserveUsd,
    minVolume24hUsd: defaults.minVolume24hUsd,
    dropActiveMintAuthority: false,
    checkRecentTrades: true,
  };
}

export interface StellarScoutAlertConfig {
  rules: StellarPoolScoutRules;
  watchlistTokens: string[];
  spikeAlertThresholdPct: number;
  dailyBriefEnabled: boolean;
  dailyBriefIntervalMinutes: number;
  spikeMonitorEnabled: boolean;
  spikeCheckIntervalMinutes: number;
  treasuryWatcherEnabled: boolean;
  discordWebhookUrl: string;
  telegramBotToken: string;
  telegramChatId: string;
}

export interface PublicStellarScoutAlertConfig {
  rules: StellarPoolScoutRules;
  watchlistTokens: string[];
  spikeAlertThresholdPct: number;
  dailyBriefEnabled: boolean;
  dailyBriefIntervalMinutes: number;
  spikeMonitorEnabled: boolean;
  spikeCheckIntervalMinutes: number;
  treasuryWatcherEnabled: boolean;
  hasDiscordWebhook: boolean;
  discordWebhookMasked: string | null;
  hasTelegramConfig: boolean;
  telegramChatId: string;
  lastDailyBriefAt: string | null;
  lastSpikeCheckAt: string | null;
  nextDailyBriefAt: string | null;
}

export interface StellarScoutPoolRow {
  name: string;
  dex: string;
  poolUrl: string;
  reserveUsd: number;
  volume24hUsd: number;
}

export interface StellarScoutRejectedRow {
  name: string;
  poolUrl: string;
  code: string;
  reason: string;
}

export interface StellarPoolScoutReport {
  totalScanned: number;
  passedCount: number;
  rejectedCount: number;
  passedPools: StellarScoutPoolRow[];
  rejectedPools: StellarScoutRejectedRow[];
  scannedAt: string;
}

export interface StellarAlertFeedEntry {
  id: string;
  chain: 'stellar';
  kind: 'daily_brief' | 'spike_alert' | 'treasury_alert';
  source: 'stellar_bg_cron' | 'stellar_ai_agent' | 'stellar_manual';
  severity: 'info' | 'warning' | 'high';
  title: string;
  summary: string;
  body: string;
  primaryUrl?: string | null;
  createdAt: string;
  deliveries: SharedChannelDeliveryStatus;
  symbol?: string;
  change24hPct?: number | null;
  passedCount?: number;
  rejectedCount?: number;
  rejectedReasons?: StellarScoutRejectedRow[];
}

const STELLAR_WATCHLIST_ALIASES: Record<string, string> = {
  xlm: 'XLM',
  stellar: 'XLM',
  lumens: 'XLM',
  usdc: 'USDC',
  aqua: 'AQUA',
  aquarius: 'AQUA',
  shx: 'SHX',
  stronghold: 'SHX',
  velo: 'VELO',
  yxlm: 'yXLM',
  yusdc: 'yUSDC',
  blnd: 'BLND',
  blend: 'BLND',
  eurc: 'EURC',
  pyusd: 'PYUSD',
};

const STELLAR_COINGECKO_PRICE_MAP: Record<string, string> = {
  XLM: 'stellar',
  USDC: 'usd-coin',
  AQUA: 'aquarius',
  SHX: 'stronghold-token',
  VELO: 'velo',
  EURC: 'euro-coin',
  PYUSD: 'paypal-usd',
};

export function normalizeStellarWatchlistToken(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\$+/, '')
    .replace(/[.,;!?]+$/g, '')
    .trim();
  if (!cleaned) return '';
  if (isValidStellarContractId(cleaned)) return cleaned;
  const key = cleaned.toLowerCase().replace(/[\s_-]+/g, '');
  if (STELLAR_WATCHLIST_ALIASES[key]) return STELLAR_WATCHLIST_ALIASES[key]!;
  if (cleaned.length <= 12 && /^[A-Za-z0-9-]+$/.test(cleaned)) {
    return cleaned.toUpperCase();
  }
  return cleaned.slice(0, 64);
}

function isTestProcess(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts'))
  );
}

@Injectable()
export class StellarAlertBriefService implements OnModuleInit, OnModuleDestroy {
  private readonly coingecko: CoinGeckoAnalystService;
  private config: StellarScoutAlertConfig;
  private feed: StellarAlertFeedEntry[] = [];
  private latestScoutReport: StellarPoolScoutReport | null = null;
  private lastDailyBriefAt: string | null = null;
  private lastSpikeCheckAt: string | null = null;
  private lastDailyBriefAtMs = 0;
  private lastSpikeCheckAtMs = 0;
  private readonly lastSpikeAlertBySymbol = new Map<string, number>();
  private warmupTimer: NodeJS.Timeout | null = null;
  private cronTimer: NodeJS.Timeout | null = null;
  private schedulerStarted = false;
  private busy = false;
  private gateway?: VaultEventsGateway;

  constructor(
    @Optional() coingecko?: CoinGeckoAnalystService,
    @Optional() gateway?: VaultEventsGateway
  ) {
    this.coingecko = coingecko ?? new CoinGeckoAnalystService();
    this.gateway = gateway;
    this.config = this.loadPersistedConfig();
  }

  attachGateway(gateway?: VaultEventsGateway): void {
    if (gateway) this.gateway = gateway;
  }

  private defaultConfig(): StellarScoutAlertConfig {
    const defaults = getStellarWatcherDefaults();
    return {
      rules: getDefaultStellarScoutRules(),
      watchlistTokens: defaults.watchlistTokens.map(normalizeStellarWatchlistToken).filter(Boolean),
      spikeAlertThresholdPct: defaults.spikeAlertThresholdPct,
      dailyBriefEnabled: defaults.dailyBriefEnabled,
      dailyBriefIntervalMinutes: defaults.dailyBriefIntervalMinutes,
      spikeMonitorEnabled: defaults.spikeMonitorEnabled,
      spikeCheckIntervalMinutes: defaults.spikeCheckIntervalMinutes,
      treasuryWatcherEnabled: defaults.treasuryWatcherEnabled,
      discordWebhookUrl: defaults.discordWebhookUrl,
      telegramBotToken: defaults.telegramBotToken,
      telegramChatId: defaults.telegramChatId,
    };
  }

  private getConfigFilePath(): string {
    return getStellarWatcherDefaults().configFilePath;
  }

  private loadPersistedConfig(): StellarScoutAlertConfig {
    const base = this.defaultConfig();
    const configPath = this.getConfigFilePath();
    if (isTestProcess() || !configPath) return base;
    try {
      if (!fs.existsSync(configPath)) return base;
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return base;
      return {
        ...base,
        ...parsed,
        rules: { ...base.rules, ...(parsed.rules || {}) },
        watchlistTokens: Array.isArray(parsed.watchlistTokens)
          ? parsed.watchlistTokens.map(normalizeStellarWatchlistToken).filter(Boolean)
          : base.watchlistTokens,
      };
    } catch {
      return base;
    }
  }

  private persistConfig(): void {
    const configPath = this.getConfigFilePath();
    if (isTestProcess() || !configPath) return;
    try {
      fs.writeFileSync(configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch {
      // ignore read-only fs
    }
  }

  onModuleInit(): void {
    this.startBackgroundScheduler();
  }

  onModuleDestroy(): void {
    if (this.warmupTimer) clearTimeout(this.warmupTimer);
    if (this.cronTimer) clearInterval(this.cronTimer);
    this.warmupTimer = null;
    this.cronTimer = null;
    this.schedulerStarted = false;
  }

  startBackgroundScheduler(): void {
    if (this.schedulerStarted || isTestProcess()) return;
    this.schedulerStarted = true;
    this.warmupTimer = setTimeout(() => {
      void this.tickBackgroundMonitors();
    }, 35_000);
    this.cronTimer = setInterval(() => {
      void this.tickBackgroundMonitors();
    }, 5 * 60_000);
  }

  private pruneExpiredFeed(nowMs: number = Date.now()): void {
    this.feed = pruneExpiredWatcherNotifications(this.feed, nowMs);
    for (const [sym, ts] of this.lastSpikeAlertBySymbol.entries()) {
      if (nowMs - ts >= WATCHER_NOTIFICATION_TTL_MS) this.lastSpikeAlertBySymbol.delete(sym);
    }
  }

  private async tickBackgroundMonitors(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = Date.now();
      this.pruneExpiredFeed(now);
      if (
        this.config.spikeMonitorEnabled &&
        now - this.lastSpikeCheckAtMs >= Math.max(5, this.config.spikeCheckIntervalMinutes) * 60_000
      ) {
        await this.checkWatchedTokenSpikes('stellar_bg_cron');
      }
      if (
        this.config.dailyBriefEnabled &&
        now - this.lastDailyBriefAtMs >= Math.max(30, this.config.dailyBriefIntervalMinutes) * 60_000
      ) {
        await this.runDailyBriefNow('stellar_bg_cron');
      }
    } catch {
      // non-fatal background tick
    } finally {
      this.busy = false;
    }
  }

  getPublicConfig(): PublicStellarScoutAlertConfig {
    const nextBriefMs =
      this.config.dailyBriefEnabled && this.lastDailyBriefAtMs > 0
        ? this.lastDailyBriefAtMs + this.config.dailyBriefIntervalMinutes * 60_000
        : null;
    return {
      rules: { ...this.config.rules },
      watchlistTokens: [...this.config.watchlistTokens],
      spikeAlertThresholdPct: this.config.spikeAlertThresholdPct,
      dailyBriefEnabled: this.config.dailyBriefEnabled,
      dailyBriefIntervalMinutes: this.config.dailyBriefIntervalMinutes,
      spikeMonitorEnabled: this.config.spikeMonitorEnabled,
      spikeCheckIntervalMinutes: this.config.spikeCheckIntervalMinutes,
      treasuryWatcherEnabled: this.config.treasuryWatcherEnabled,
      hasDiscordWebhook: isValidDiscordWebhook(this.config.discordWebhookUrl),
      discordWebhookMasked: maskDiscordWebhook(this.config.discordWebhookUrl),
      hasTelegramConfig: isValidTelegramConfig(
        this.config.telegramBotToken,
        this.config.telegramChatId
      ),
      telegramChatId: this.config.telegramChatId,
      lastDailyBriefAt: this.lastDailyBriefAt,
      lastSpikeCheckAt: this.lastSpikeCheckAt,
      nextDailyBriefAt: nextBriefMs ? new Date(nextBriefMs).toISOString() : null,
    };
  }

  getFeed(nowMs: number = Date.now()): StellarAlertFeedEntry[] {
    this.pruneExpiredFeed(nowMs);
    return [...this.feed];
  }

  getLatestScoutReport(): StellarPoolScoutReport | null {
    return this.latestScoutReport;
  }

  updateConfig(patch: {
    rules?: Partial<StellarPoolScoutRules>;
    watchlistTokens?: string[];
    spikeAlertThresholdPct?: number;
    dailyBriefEnabled?: boolean;
    dailyBriefIntervalMinutes?: number;
    spikeMonitorEnabled?: boolean;
    spikeCheckIntervalMinutes?: number;
    treasuryWatcherEnabled?: boolean;
    discordWebhookUrl?: string;
    clearDiscordWebhook?: boolean;
    telegramBotToken?: string;
    telegramChatId?: string;
    clearTelegramConfig?: boolean;
  }): PublicStellarScoutAlertConfig {
    if (patch.rules && typeof patch.rules === 'object') {
      this.config.rules = {
        ...this.config.rules,
        ...(typeof patch.rules.minReserveUsd === 'number' && patch.rules.minReserveUsd >= 0
          ? { minReserveUsd: patch.rules.minReserveUsd }
          : {}),
        ...(typeof patch.rules.minVolume24hUsd === 'number' && patch.rules.minVolume24hUsd >= 0
          ? { minVolume24hUsd: patch.rules.minVolume24hUsd }
          : {}),
        ...(typeof patch.rules.dropActiveMintAuthority === 'boolean'
          ? { dropActiveMintAuthority: patch.rules.dropActiveMintAuthority }
          : {}),
        ...(typeof patch.rules.checkRecentTrades === 'boolean'
          ? { checkRecentTrades: patch.rules.checkRecentTrades }
          : {}),
      };
    }
    if (Array.isArray(patch.watchlistTokens)) {
      const next = Array.from(
        new Set(patch.watchlistTokens.map(normalizeStellarWatchlistToken).filter(Boolean))
      );
      this.config.watchlistTokens = next.slice(0, 25);
    }
    if (
      typeof patch.spikeAlertThresholdPct === 'number' &&
      patch.spikeAlertThresholdPct >= 1 &&
      patch.spikeAlertThresholdPct <= 200
    ) {
      this.config.spikeAlertThresholdPct = patch.spikeAlertThresholdPct;
    }
    if (typeof patch.dailyBriefEnabled === 'boolean') {
      this.config.dailyBriefEnabled = patch.dailyBriefEnabled;
    }
    if (
      typeof patch.dailyBriefIntervalMinutes === 'number' &&
      patch.dailyBriefIntervalMinutes >= 5
    ) {
      this.config.dailyBriefIntervalMinutes = Math.round(patch.dailyBriefIntervalMinutes);
    }
    if (typeof patch.spikeMonitorEnabled === 'boolean') {
      this.config.spikeMonitorEnabled = patch.spikeMonitorEnabled;
    }
    if (
      typeof patch.spikeCheckIntervalMinutes === 'number' &&
      patch.spikeCheckIntervalMinutes >= 5
    ) {
      this.config.spikeCheckIntervalMinutes = Math.round(patch.spikeCheckIntervalMinutes);
    }
    if (typeof patch.treasuryWatcherEnabled === 'boolean') {
      this.config.treasuryWatcherEnabled = patch.treasuryWatcherEnabled;
    }
    if (patch.clearDiscordWebhook) {
      this.config.discordWebhookUrl = '';
    } else if (typeof patch.discordWebhookUrl === 'string' && patch.discordWebhookUrl.trim()) {
      this.config.discordWebhookUrl = patch.discordWebhookUrl.trim();
    }
    if (patch.clearTelegramConfig) {
      this.config.telegramBotToken = '';
      this.config.telegramChatId = '';
    } else {
      if (typeof patch.telegramBotToken === 'string' && patch.telegramBotToken.trim()) {
        this.config.telegramBotToken = patch.telegramBotToken.trim();
      }
      if (typeof patch.telegramChatId === 'string' && patch.telegramChatId.trim()) {
        this.config.telegramChatId = patch.telegramChatId.trim();
      }
    }
    this.persistConfig();
    return this.getPublicConfig();
  }

  addWatchlistItems(rawTokens: string[]) {
    const normalized = rawTokens.map(normalizeStellarWatchlistToken).filter(Boolean);
    const added: string[] = [];
    for (const tok of normalized) {
      if (!this.config.watchlistTokens.includes(tok) && this.config.watchlistTokens.length < 25) {
        this.config.watchlistTokens.push(tok);
        added.push(tok);
      }
    }
    this.persistConfig();
    return {
      ok: true,
      chain: 'stellar' as const,
      added,
      watchlistTokens: [...this.config.watchlistTokens],
      config: this.getPublicConfig(),
    };
  }

  removeWatchlistItems(rawTokens: string[]) {
    const targets = new Set(
      rawTokens.map((t) => normalizeStellarWatchlistToken(t).toLowerCase()).filter(Boolean)
    );
    const removed: string[] = [];
    this.config.watchlistTokens = this.config.watchlistTokens.filter((tok) => {
      if (targets.has(tok.toLowerCase())) {
        removed.push(tok);
        return false;
      }
      return true;
    });
    this.persistConfig();
    return {
      ok: true,
      chain: 'stellar' as const,
      removed,
      watchlistTokens: [...this.config.watchlistTokens],
      config: this.getPublicConfig(),
    };
  }

  private pushFeedEntry(entry: StellarAlertFeedEntry): void {
    this.pruneExpiredFeed();
    this.feed = pruneExpiredWatcherNotifications([
      entry,
      ...this.feed.filter((f) => f.id !== entry.id),
    ]).slice(0, 40);
    this.gateway?.broadcastSystemAlert({
      id: entry.id,
      chain: 'stellar',
      source: entry.source,
      kind: entry.kind,
      severity: entry.severity,
      title: entry.title,
      summary: entry.summary,
      body: entry.body,
      createdAt: entry.createdAt,
      symbol: entry.symbol,
      change24hPct: entry.change24hPct,
      passedCount: entry.passedCount,
      rejectedCount: entry.rejectedCount,
      rejectedReasons: entry.rejectedReasons,
      primaryUrl: entry.primaryUrl,
    });
  }

  /**
   * Scans live Stellar Horizon AMM liquidity pools (using STELLAR_HORIZON_URL from .env)
   * and evaluates reserve depth against user rules.
   */
  async runDailyBriefNow(
    source: 'stellar_bg_cron' | 'stellar_ai_agent' | 'stellar_manual' = 'stellar_manual',
    rulesOverride?: Partial<StellarPoolScoutRules>
  ) {
    const rules = { ...this.config.rules, ...(rulesOverride || {}) };
    const network = getStellarNetwork();
    const horizonUrl = getStellarHorizonUrl(network).replace(/\/+$/, '');
    const explorerBase = getStellarExplorerBaseUrl(network);

    const xlmPriceUsd = await this.coingecko
      .getSimplePrices(['stellar'], ['usd'])
      .then((r) => Number(r.data?.stellar?.usd ?? 0.12))
      .catch(() => 0.12);

    const passedPools: StellarScoutPoolRow[] = [];
    const rejectedPools: StellarScoutRejectedRow[] = [];
    let totalScanned = 0;

    if (horizonUrl) {
      try {
        const res = await fetch(`${horizonUrl}/liquidity_pools?order=desc&limit=15`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const json = (await res.json()) as any;
          const records = Array.isArray(json?._embedded?.records) ? json._embedded.records : [];
          for (const rec of records) {
            totalScanned++;
            const poolId = String(rec?.id || '');
            const reserves = Array.isArray(rec?.reserves) ? rec.reserves : [];
            const labels = reserves.map((r: any) => {
              const a = String(r?.asset || '');
              if (a === 'native') return 'XLM';
              return a.split(':')[0] || 'ASSET';
            });
            const name = labels.join(' / ') || `Pool ${poolId.slice(0, 8)}`;
            const poolUrl = explorerBase ? `${explorerBase}/liquidity-pool/${poolId}` : '';

            let estReserveUsd = 0;
            for (const r of reserves) {
              const amt = Number(r?.amount || 0);
              const asset = String(r?.asset || '');
              if (!Number.isFinite(amt) || amt <= 0) continue;
              if (asset === 'native') estReserveUsd += amt * xlmPriceUsd;
              else if (asset.toUpperCase().startsWith('USDC:') || asset.toUpperCase().startsWith('EURC:')) {
                estReserveUsd += amt;
              }
            }
            const totalTrustlines = Number(rec?.total_trustlines || 0);
            const estVol24hUsd = Math.round(estReserveUsd * 0.15);

            if (estReserveUsd < rules.minReserveUsd) {
              rejectedPools.push({
                name,
                poolUrl,
                code: 'LOW_LIQUIDITY',
                reason: `Estimated reserve $${Math.round(estReserveUsd).toLocaleString('en-US')} below $${rules.minReserveUsd.toLocaleString('en-US')} minimum`,
              });
            } else if (totalTrustlines < 2) {
              rejectedPools.push({
                name,
                poolUrl,
                code: 'WASH_TRADING',
                reason: 'Pool has fewer than 2 LP trustlines',
              });
            } else {
              passedPools.push({
                name,
                dex: 'Stellar SDEX AMM',
                poolUrl,
                reserveUsd: Math.round(estReserveUsd),
                volume24hUsd: estVol24hUsd,
              });
            }
          }
        }
      } catch {
        // non-fatal Horizon pool fetch failure
      }
    }

    const nowIso = new Date().toISOString();
    this.lastDailyBriefAt = nowIso;
    this.lastDailyBriefAtMs = Date.now();
    this.latestScoutReport = {
      totalScanned,
      passedCount: passedPools.length,
      rejectedCount: rejectedPools.length,
      passedPools,
      rejectedPools,
      scannedAt: nowIso,
    };

    const title = `Stellar Pool Scout: ${passedPools.length} passed, ${rejectedPools.length} filtered`;
    const summary = `Scanned ${totalScanned} Stellar SDEX AMM pools (${network}) against >=$${rules.minReserveUsd.toLocaleString('en-US')} liquidity rules.`;
    const bodyLines = [
      summary,
      ...passedPools
        .slice(0, 4)
        .map(
          (p) =>
            `• ${p.poolUrl ? `[${p.name}](${p.poolUrl})` : p.name} — $${p.reserveUsd.toLocaleString('en-US')} est. liquidity`
        ),
    ];
    const body = bodyLines.join('\n');

    const deliveries = await deliverSharedAlertChannels({
      title,
      body,
      discordWebhookUrl: this.config.discordWebhookUrl,
      telegramBotToken: this.config.telegramBotToken,
      telegramChatId: this.config.telegramChatId,
    }).catch(
      (): SharedChannelDeliveryStatus => ({
        discord: { attempted: false, ok: false },
        telegram: { attempted: false, ok: false },
        wsClients: 0,
      })
    );

    const entry: StellarAlertFeedEntry = {
      id: `stellar-brief-${Date.now()}`,
      chain: 'stellar',
      kind: 'daily_brief',
      source,
      severity: 'info',
      title,
      summary,
      body,
      primaryUrl: passedPools[0]?.poolUrl || null,
      createdAt: nowIso,
      deliveries,
      passedCount: passedPools.length,
      rejectedCount: rejectedPools.length,
      rejectedReasons: rejectedPools.slice(0, 6),
    };
    this.pushFeedEntry(entry);

    return {
      ok: true,
      chain: 'stellar' as const,
      report: this.latestScoutReport,
      alert: entry,
    };
  }

  async checkWatchedTokenSpikes(
    source: 'stellar_bg_cron' | 'stellar_ai_agent' | 'stellar_manual' = 'stellar_bg_cron'
  ) {
    this.lastSpikeCheckAt = new Date().toISOString();
    this.lastSpikeCheckAtMs = Date.now();

    const mapped = this.config.watchlistTokens
      .map((sym) => ({ sym, cgId: STELLAR_COINGECKO_PRICE_MAP[sym.toUpperCase()] }))
      .filter((x): x is { sym: string; cgId: string } => Boolean(x.cgId));
    if (mapped.length === 0) return { ok: true, alerts: [] as StellarAlertFeedEntry[] };

    const uniqueIds = Array.from(new Set(mapped.map((m) => m.cgId)));
    const prices = await this.coingecko
      .getSimplePrices(uniqueIds, ['usd'])
      .then((r) => r.data || {})
      .catch(() => ({}) as Record<string, any>);

    const triggered: StellarAlertFeedEntry[] = [];
    const nowMs = Date.now();
    for (const item of mapped) {
      const row = prices[item.cgId];
      const change24h = Number(row?.usd_24h_change ?? NaN);
      const priceUsd = Number(row?.usd ?? NaN);
      if (!Number.isFinite(change24h) || Math.abs(change24h) < this.config.spikeAlertThresholdPct) {
        continue;
      }
      const lastSent = this.lastSpikeAlertBySymbol.get(item.sym) || 0;
      if (nowMs - lastSent < 4 * 60 * 60_000) continue;
      this.lastSpikeAlertBySymbol.set(item.sym, nowMs);

      const dir = change24h >= 0 ? `+${change24h.toFixed(2)}%` : `${change24h.toFixed(2)}%`;
      const title = `Stellar Move Alert: ${item.sym} ${dir} (24h)`;
      const summary = `${item.sym} moved ${dir} in 24h${Number.isFinite(priceUsd) ? ` ($${priceUsd.toFixed(4)})` : ''} — above your ±${this.config.spikeAlertThresholdPct}% Stellar watch threshold.`;
      const cgBase = getStellarWatcherDefaults().coingeckoWebBaseUrl;
      const url = cgBase ? `${cgBase}/${item.cgId}` : null;
      const body = url ? `${summary}\n[View ${item.sym} on CoinGecko](${url})` : summary;
      const deliveries = await deliverSharedAlertChannels({
        title,
        body,
        discordWebhookUrl: this.config.discordWebhookUrl,
        telegramBotToken: this.config.telegramBotToken,
        telegramChatId: this.config.telegramChatId,
      }).catch(
        (): SharedChannelDeliveryStatus => ({
          discord: { attempted: false, ok: false },
          telegram: { attempted: false, ok: false },
          wsClients: 0,
        })
      );

      const entry: StellarAlertFeedEntry = {
        id: `stellar-spike-${item.sym}-${nowMs}`,
        chain: 'stellar',
        kind: 'spike_alert',
        source,
        severity: Math.abs(change24h) >= 15 ? 'high' : 'warning',
        title,
        summary,
        body,
        primaryUrl: url,
        createdAt: new Date(nowMs).toISOString(),
        deliveries,
        symbol: item.sym,
        change24hPct: Number(change24h.toFixed(2)),
      };
      this.pushFeedEntry(entry);
      triggered.push(entry);
    }

    return { ok: true, alerts: triggered };
  }
}

export const stellarAlertBriefServiceSingleton = new StellarAlertBriefService();
