import fs from 'node:fs';
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  deliverSharedAlertChannels,
  isValidDiscordWebhook,
  isValidTelegramConfig,
  maskDiscordWebhook,
  type SharedChannelDeliveryStatus,
} from '../shared/alert-delivery.engine.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import {
  DEFAULT_SUI_SCOUT_RULES,
  SuiGuardService,
  suiGuardServiceSingleton,
  type SuiPoolScoutReport,
  type SuiPoolScoutRules,
} from './sui-guard.service.js';

const SUI_CONFIG_FILE_PATH = '/tmp/iwallet-sui-scout-config.json';

export interface SuiScoutAlertConfig {
  rules: SuiPoolScoutRules;
  watchlistTokens: string[];
  spikeAlertThresholdPct: number;
  dailyBriefEnabled: boolean;
  dailyBriefIntervalMinutes: number;
  spikeMonitorEnabled: boolean;
  spikeCheckIntervalMinutes: number;
  discordWebhookUrl: string;
  telegramBotToken: string;
  telegramChatId: string;
}

export interface PublicSuiScoutAlertConfig {
  rules: SuiPoolScoutRules;
  watchlistTokens: string[];
  spikeAlertThresholdPct: number;
  dailyBriefEnabled: boolean;
  dailyBriefIntervalMinutes: number;
  spikeMonitorEnabled: boolean;
  spikeCheckIntervalMinutes: number;
  hasDiscordWebhook: boolean;
  discordWebhookMasked: string | null;
  hasTelegramConfig: boolean;
  telegramChatId: string;
  lastDailyBriefAt: string | null;
  lastSpikeCheckAt: string | null;
  nextDailyBriefAt: string | null;
}

export interface SuiAlertFeedEntry {
  id: string;
  chain: 'sui';
  kind: 'daily_brief' | 'spike_alert' | 'treasury_alert';
  source: 'sui_bg_cron' | 'sui_ai_agent' | 'sui_manual';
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
  rejectedReasons?: Array<{
    name: string;
    poolUrl: string;
    code: string;
    reason: string;
  }>;
}

const SUI_WATCHLIST_ALIASES: Record<string, string> = {
  sui: 'SUI',
  deep: 'DEEP',
  deepbook: 'DEEP',
  cetus: 'CETUS',
  wal: 'WAL',
  walrus: 'WAL',
  navx: 'NAVX',
  navi: 'NAVX',
  sca: 'SCA',
  scallop: 'SCA',
  blue: 'BLUE',
  bluefin: 'BLUE',
  ns: 'NS',
  suins: 'NS',
  buck: 'BUCK',
  afsui: 'afSUI',
  hasui: 'haSUI',
  turbos: 'TURBOS',
  lofi: 'LOFI',
  usdc: 'USDC',
  usdt: 'USDT',
};

export function normalizeSuiWatchlistToken(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\$+/, '')
    .replace(/[.,;!?]+$/g, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('0x') && cleaned.includes('::')) return cleaned;
  const key = cleaned.toLowerCase().replace(/[\s_-]+/g, '');
  if (SUI_WATCHLIST_ALIASES[key]) return SUI_WATCHLIST_ALIASES[key]!;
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
export class SuiAlertBriefService implements OnModuleInit, OnModuleDestroy {
  private readonly guard: SuiGuardService;
  private config: SuiScoutAlertConfig;
  private feed: SuiAlertFeedEntry[] = [];
  private latestScoutReport: SuiPoolScoutReport | null = null;
  private lastDailyBriefAt: string | null = null;
  private lastSpikeCheckAt: string | null = null;
  private readonly lastSpikeAlertBySymbol = new Map<string, number>();
  private dailyBriefTimer: NodeJS.Timeout | null = null;
  private spikeMonitorTimer: NodeJS.Timeout | null = null;

  private gateway?: VaultEventsGateway;

  constructor(
    @Optional() guard?: SuiGuardService,
    @Optional() gateway?: VaultEventsGateway
  ) {
    this.guard = guard ?? suiGuardServiceSingleton;
    this.gateway = gateway;
    this.config = this.loadPersistedConfig();
  }

  attachGateway(gateway?: VaultEventsGateway): void {
    if (gateway) this.gateway = gateway;
  }

  private defaultConfig(): SuiScoutAlertConfig {
    return {
      rules: { ...DEFAULT_SUI_SCOUT_RULES },
      watchlistTokens: ['SUI', 'DEEP', 'CETUS', 'WAL', 'NAVX'],
      spikeAlertThresholdPct: 8,
      dailyBriefEnabled: true,
      dailyBriefIntervalMinutes: 1440,
      spikeMonitorEnabled: true,
      spikeCheckIntervalMinutes: 15,
      discordWebhookUrl: String(process.env.SUI_DISCORD_WEBHOOK_URL || process.env.SOLANA_DISCORD_WEBHOOK_URL || '').trim(),
      telegramBotToken: String(process.env.SUI_TELEGRAM_BOT_TOKEN || process.env.SOLANA_TELEGRAM_BOT_TOKEN || '').trim(),
      telegramChatId: String(process.env.SUI_TELEGRAM_CHAT_ID || process.env.SOLANA_TELEGRAM_CHAT_ID || '').trim(),
    };
  }

  private loadPersistedConfig(): SuiScoutAlertConfig {
    const base = this.defaultConfig();
    if (isTestProcess()) return base;
    try {
      if (!fs.existsSync(SUI_CONFIG_FILE_PATH)) return base;
      const parsed = JSON.parse(fs.readFileSync(SUI_CONFIG_FILE_PATH, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return base;
      return {
        ...base,
        ...parsed,
        rules: { ...base.rules, ...(parsed.rules || {}) },
        watchlistTokens: Array.isArray(parsed.watchlistTokens)
          ? parsed.watchlistTokens.map((t: string) => normalizeSuiWatchlistToken(t)).filter(Boolean)
          : base.watchlistTokens,
      };
    } catch {
      return base;
    }
  }

  private persistConfig(): void {
    if (isTestProcess()) return;
    try {
      fs.writeFileSync(SUI_CONFIG_FILE_PATH, JSON.stringify(this.config, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }

  onModuleInit(): void {
    if (isTestProcess()) return;
    this.rescheduleTimers();
  }

  onModuleDestroy(): void {
    if (this.dailyBriefTimer) clearInterval(this.dailyBriefTimer);
    if (this.spikeMonitorTimer) clearInterval(this.spikeMonitorTimer);
    this.dailyBriefTimer = null;
    this.spikeMonitorTimer = null;
  }

  private rescheduleTimers(): void {
    if (isTestProcess()) return;
    if (this.dailyBriefTimer) {
      clearInterval(this.dailyBriefTimer);
      this.dailyBriefTimer = null;
    }
    if (this.spikeMonitorTimer) {
      clearInterval(this.spikeMonitorTimer);
      this.spikeMonitorTimer = null;
    }
    if (this.config.dailyBriefEnabled) {
      const ms = Math.max(15, this.config.dailyBriefIntervalMinutes) * 60_000;
      this.dailyBriefTimer = setInterval(() => {
        void this.runDailyBriefNow('sui_bg_cron').catch(() => {});
      }, ms);
    }
    if (this.config.spikeMonitorEnabled) {
      const ms = Math.max(5, this.config.spikeCheckIntervalMinutes) * 60_000;
      this.spikeMonitorTimer = setInterval(() => {
        void this.checkWatchlistSpikesNow('sui_bg_cron').catch(() => {});
      }, ms);
    }
  }

  getPublicConfig(): PublicSuiScoutAlertConfig {
    const nextMs =
      this.config.dailyBriefEnabled && this.lastDailyBriefAt
        ? new Date(this.lastDailyBriefAt).getTime() + this.config.dailyBriefIntervalMinutes * 60_000
        : null;
    return {
      rules: { ...this.config.rules },
      watchlistTokens: [...this.config.watchlistTokens],
      spikeAlertThresholdPct: this.config.spikeAlertThresholdPct,
      dailyBriefEnabled: this.config.dailyBriefEnabled,
      dailyBriefIntervalMinutes: this.config.dailyBriefIntervalMinutes,
      spikeMonitorEnabled: this.config.spikeMonitorEnabled,
      spikeCheckIntervalMinutes: this.config.spikeCheckIntervalMinutes,
      hasDiscordWebhook: isValidDiscordWebhook(this.config.discordWebhookUrl),
      discordWebhookMasked: maskDiscordWebhook(this.config.discordWebhookUrl),
      hasTelegramConfig: isValidTelegramConfig(this.config.telegramBotToken, this.config.telegramChatId),
      telegramChatId: this.config.telegramChatId,
      lastDailyBriefAt: this.lastDailyBriefAt,
      lastSpikeCheckAt: this.lastSpikeCheckAt,
      nextDailyBriefAt: nextMs ? new Date(nextMs).toISOString() : null,
    };
  }

  getFeed(): SuiAlertFeedEntry[] {
    return [...this.feed];
  }

  getLatestScoutReport(): SuiPoolScoutReport | null {
    return this.latestScoutReport;
  }

  updateConfig(patch: {
    rules?: Partial<SuiPoolScoutRules>;
    watchlistTokens?: string[];
    spikeAlertThresholdPct?: number;
    dailyBriefEnabled?: boolean;
    dailyBriefIntervalMinutes?: number;
    spikeMonitorEnabled?: boolean;
    spikeCheckIntervalMinutes?: number;
    discordWebhookUrl?: string;
    clearDiscordWebhook?: boolean;
    telegramBotToken?: string;
    telegramChatId?: string;
    clearTelegramConfig?: boolean;
  }): PublicSuiScoutAlertConfig {
    if (patch.rules && typeof patch.rules === 'object') {
      this.config.rules = { ...this.config.rules, ...patch.rules };
    }
    if (Array.isArray(patch.watchlistTokens)) {
      this.config.watchlistTokens = [
        ...new Set(patch.watchlistTokens.map((t) => normalizeSuiWatchlistToken(t)).filter(Boolean)),
      ];
    }
    if (typeof patch.spikeAlertThresholdPct === 'number' && Number.isFinite(patch.spikeAlertThresholdPct)) {
      this.config.spikeAlertThresholdPct = Math.max(1, Math.min(50, Number(patch.spikeAlertThresholdPct.toFixed(1))));
    }
    if (typeof patch.dailyBriefEnabled === 'boolean') {
      this.config.dailyBriefEnabled = patch.dailyBriefEnabled;
    }
    if (typeof patch.dailyBriefIntervalMinutes === 'number' && Number.isFinite(patch.dailyBriefIntervalMinutes)) {
      this.config.dailyBriefIntervalMinutes = Math.max(15, Math.min(10080, Math.round(patch.dailyBriefIntervalMinutes)));
    }
    if (typeof patch.spikeMonitorEnabled === 'boolean') {
      this.config.spikeMonitorEnabled = patch.spikeMonitorEnabled;
    }
    if (typeof patch.spikeCheckIntervalMinutes === 'number' && Number.isFinite(patch.spikeCheckIntervalMinutes)) {
      this.config.spikeCheckIntervalMinutes = Math.max(5, Math.min(1440, Math.round(patch.spikeCheckIntervalMinutes)));
    }
    if (patch.clearDiscordWebhook) {
      this.config.discordWebhookUrl = '';
    } else if (typeof patch.discordWebhookUrl === 'string' && isValidDiscordWebhook(patch.discordWebhookUrl)) {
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
    this.rescheduleTimers();
    return this.getPublicConfig();
  }

  addWatchlistItems(tokens: string[]) {
    const normalized = tokens.map((t) => normalizeSuiWatchlistToken(t)).filter(Boolean);
    const merged = [...this.config.watchlistTokens];
    const added: string[] = [];
    for (const tok of normalized) {
      if (!merged.some((m) => m.toLowerCase() === tok.toLowerCase())) {
        merged.push(tok);
        added.push(tok);
      }
    }
    this.config.watchlistTokens = merged;
    this.persistConfig();
    return {
      ok: true,
      chain: 'sui' as const,
      added,
      watchlistTokens: [...this.config.watchlistTokens],
      config: this.getPublicConfig(),
    };
  }

  removeWatchlistItems(tokens: string[]) {
    const targets = new Set(tokens.map((t) => normalizeSuiWatchlistToken(t).toLowerCase()).filter(Boolean));
    const removed: string[] = [];
    this.config.watchlistTokens = this.config.watchlistTokens.filter((item) => {
      if (targets.has(item.toLowerCase())) {
        removed.push(item);
        return false;
      }
      return true;
    });
    this.persistConfig();
    return {
      ok: true,
      chain: 'sui' as const,
      removed,
      watchlistTokens: [...this.config.watchlistTokens],
      config: this.getPublicConfig(),
    };
  }

  async pushAlert(entry: Omit<SuiAlertFeedEntry, 'deliveries'>): Promise<SuiAlertFeedEntry> {
    const deliveries = await deliverSharedAlertChannels({
      title: entry.title,
      body: entry.body,
      discordWebhookUrl: this.config.discordWebhookUrl,
      telegramBotToken: this.config.telegramBotToken,
      telegramChatId: this.config.telegramChatId,
      gateway: this.gateway,
      wsPayload: {
        id: entry.id,
        chain: 'sui',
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
      },
    });

    const full: SuiAlertFeedEntry = { ...entry, deliveries };
    this.feed = [full, ...this.feed.filter((f) => f.id !== full.id)].slice(0, 40);
    return full;
  }

  async runDailyBriefNow(
    source: 'sui_bg_cron' | 'sui_ai_agent' | 'sui_manual' = 'sui_manual',
    ruleOverrides?: Partial<SuiPoolScoutRules>
  ) {
    const report = await this.guard.scoutSuiPools({ ...this.config.rules, ...(ruleOverrides || {}) });
    this.latestScoutReport = report;
    this.lastDailyBriefAt = new Date().toISOString();

    const title = `Sui Pool Scout: ${report.passedCount} passed · ${report.rejectedCount} filtered`;
    const summary =
      report.passedPools.length > 0
        ? `Top passing Sui pool: ${report.passedPools[0]!.name} (${report.passedPools[0]!.dex}) with $${Math.round(report.passedPools[0]!.reserveUsd).toLocaleString('en-US')} liquidity.`
        : `Scanned ${report.totalScanned} Sui pools; none cleared your current safety thresholds.`;

    const entry = await this.pushAlert({
      id: `sui-brief-${Date.now()}`,
      chain: 'sui',
      kind: 'daily_brief',
      source,
      severity: report.passedCount > 0 ? 'info' : 'warning',
      title,
      summary,
      body: report.memo,
      primaryUrl: report.passedPools[0]?.poolUrl || 'https://www.geckoterminal.com/sui-network/pools',
      createdAt: this.lastDailyBriefAt,
      passedCount: report.passedCount,
      rejectedCount: report.rejectedCount,
      rejectedReasons: report.rejectedPools.slice(0, 6).map((r) => ({
        name: r.name,
        poolUrl: r.poolUrl,
        code: r.code,
        reason: r.reason,
      })),
    });

    return { ok: true, chain: 'sui' as const, report, alert: entry };
  }

  async checkWatchlistSpikesNow(
    source: 'sui_bg_cron' | 'sui_ai_agent' | 'sui_manual' = 'sui_manual'
  ) {
    this.lastSpikeCheckAt = new Date().toISOString();
    const threshold = this.config.spikeAlertThresholdPct;
    const triggeredAlerts: SuiAlertFeedEntry[] = [];
    const checked: Array<{ symbol: string; priceUsd: number | null; change24hPct: number | null }> = [];

    for (const tok of this.config.watchlistTokens.slice(0, 12)) {
      try {
        const move = await this.guard.explainWhySuiTokenMoved(tok);
        checked.push({
          symbol: move.symbol,
          priceUsd: move.priceUsd,
          change24hPct: move.priceChange24hPct,
        });
        if (
          move.priceChange24hPct !== null &&
          Math.abs(move.priceChange24hPct) >= threshold
        ) {
          const lastAt = this.lastSpikeAlertBySymbol.get(move.symbol) || 0;
          if (source === 'sui_bg_cron' && Date.now() - lastAt < 3 * 60 * 60_000) {
            continue;
          }
          this.lastSpikeAlertBySymbol.set(move.symbol, Date.now());
          const dir = move.priceChange24hPct >= 0 ? '+' : '';
          const alert = await this.pushAlert({
            id: `sui-spike-${move.symbol}-${Date.now()}`,
            chain: 'sui',
            kind: 'spike_alert',
            source,
            severity: Math.abs(move.priceChange24hPct) >= threshold * 1.5 ? 'high' : 'warning',
            title: `${move.symbol} moved ${dir}${move.priceChange24hPct.toFixed(2)}% on Sui`,
            summary: move.narrative.slice(0, 180),
            body: move.narrative,
            primaryUrl: move.primaryUrl,
            createdAt: new Date().toISOString(),
            symbol: move.symbol,
            change24hPct: move.priceChange24hPct,
          });
          triggeredAlerts.push(alert);
        }
      } catch {
        // skip individual transient token lookup error
      }
    }

    return {
      ok: true,
      chain: 'sui' as const,
      thresholdPct: threshold,
      checked,
      triggeredAlerts,
    };
  }
}

export const suiAlertBriefServiceSingleton = new SuiAlertBriefService(suiGuardServiceSingleton);
