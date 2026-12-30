import fs from 'node:fs';
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { getSolanaWatcherDefaults } from '../utils/constants.js';
import {
  pruneExpiredWatcherNotifications,
  WATCHER_NOTIFICATION_TTL_MS,
} from '../shared/alert-delivery.engine.js';
import { gatherStructuredNewsSentiment } from '../market-research/news-sentiment.service.js';
import {
  VaultEventsGateway,
  type SystemAlertWsPayload,
} from '../vault-worker/vault-events.gateway.js';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import {
  SolanaGuardService,
  type PoolScoutReport,
  type PoolScoutRules,
  type WhyMovedReport,
} from './solana-guard.service.js';

const CONFIG_FILE_PATH = '/tmp/iwallet-solana-scout-config.json';
const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;
const TELEGRAM_BOT_TOKEN_RE = /^\d{6,14}:[A-Za-z0-9_-]{25,64}$/;
const TELEGRAM_CHAT_ID_RE = /^-?\d{4,20}$|^@[A-Za-z0-9_]{4,32}$/;

export interface SolanaScoutAlertConfig {
  rules: PoolScoutRules;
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

export interface ChannelDeliveryStatus {
  discord: { attempted: boolean; ok: boolean; error?: string };
  telegram: { attempted: boolean; ok: boolean; error?: string };
  wsClients?: number;
}

export interface SolanaAlertFeedEntry {
  id: string;
  kind: 'daily_brief' | 'spike_alert';
  source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
  severity?: 'info' | 'warning' | 'high';
  title: string;
  summary?: string;
  body: string;
  primaryUrl?: string | null;
  createdAt: string;
  deliveries: ChannelDeliveryStatus;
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

export interface PublicSolanaScoutAlertConfig {
  rules: PoolScoutRules;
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

const DEFAULT_SCOUT_RULES: PoolScoutRules = {
  minReserveUsd: 50_000,
  minVolume24hUsd: 25_000,
  minTx24h: 40,
  onlyNew: true,
  dropActiveMintAuthority: true,
  dropActiveFreezeAuthority: true,
  dropToken2022DangerousExtensions: true,
  checkRecentTrades: true,
  minUniqueRecentTraders: 3,
};

const WATCHLIST_VOICE_ALIASES: Record<string, string> = {
  sol: 'SOL',
  solana: 'SOL',
  soul: 'SOL',
  jup: 'JUP',
  jupiter: 'JUP',
  bonk: 'BONK',
  bank: 'BONK',
  wif: 'WIF',
  dogwifhat: 'WIF',
  dogwifcoin: 'WIF',
  'dog wif hat': 'WIF',
  jitosol: 'JitoSOL',
  'jito sol': 'JitoSOL',
  'jito staked sol': 'JitoSOL',
  jto: 'JTO',
  jito: 'JTO',
  ray: 'RAY',
  raydium: 'RAY',
  orca: 'ORCA',
  pyth: 'PYTH',
  'pyth network': 'PYTH',
  popcat: 'POPCAT',
  'pop cat': 'POPCAT',
  pyusd: 'PYUSD',
  'paypal usd': 'PYUSD',
  usdc: 'USDC',
  'usd coin': 'USDC',
  usdt: 'USDT',
  tether: 'USDT',
  msol: 'mSOL',
  'marinade staked sol': 'mSOL',
  bome: 'BOME',
  mew: 'MEW',
  pengu: 'PENGU',
  render: 'RENDER',
  rndr: 'RENDER',
  hnt: 'HNT',
  helium: 'HNT',
};

const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function normalizeWatchlistToken(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\$+/, '')
    .replace(/[.,;!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (BASE58_MINT_RE.test(cleaned)) return cleaned;
  const key = cleaned.toLowerCase();
  if (WATCHLIST_VOICE_ALIASES[key]) return WATCHLIST_VOICE_ALIASES[key];
  const compactKey = key.replace(/[\s_-]+/g, '');
  if (WATCHLIST_VOICE_ALIASES[compactKey]) return WATCHLIST_VOICE_ALIASES[compactKey];
  if (cleaned.length <= 12 && /^[A-Za-z0-9-]+$/.test(cleaned)) {
    return cleaned.toUpperCase();
  }
  return cleaned.slice(0, 48);
}

function isTestProcess(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts'))
  );
}

function envBool(name: string, fallback = false): boolean {
  const raw = String(process.env[name] || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return fallback;
}

function buildDefaultConfig(): SolanaScoutAlertConfig {
  const envDefaults = getSolanaWatcherDefaults();
  return {
    rules: { ...DEFAULT_SCOUT_RULES },
    watchlistTokens: ['SOL', 'JUP', 'BONK', 'WIF', 'JitoSOL'],
    spikeAlertThresholdPct: 8,
    dailyBriefEnabled: envDefaults.dailyBriefEnabled,
    dailyBriefIntervalMinutes: envDefaults.dailyBriefIntervalMinutes,
    spikeMonitorEnabled: envDefaults.spikeMonitorEnabled,
    spikeCheckIntervalMinutes: envDefaults.spikeCheckIntervalMinutes,
    discordWebhookUrl: envDefaults.discordWebhookUrl,
    telegramBotToken: envDefaults.telegramBotToken,
    telegramChatId: envDefaults.telegramChatId,
  };
}

function maskWebhookUrl(url: string): string | null {
  if (!url) return null;
  const idx = url.lastIndexOf('/');
  if (idx < 0) return 'configured';
  return `${url.slice(0, Math.min(idx + 5, url.length))}...${url.slice(-4)}`;
}

@Injectable()
export class SolanaAlertBriefService implements OnModuleInit, OnModuleDestroy {
  private config: SolanaScoutAlertConfig;
  private feed: SolanaAlertFeedEntry[] = [];
  private latestScoutReport: PoolScoutReport | null = null;
  private lastDailyBriefAtMs = 0;
  private lastSpikeCheckAtMs = 0;
  private lastHeadlineCheckAtMs = 0;
  private readonly lastTokenSpikeAlertMs = new Map<string, number>();
  private readonly seenHeadlineAlertKeys = new Map<string, number>();
  private cronTimer: ReturnType<typeof setInterval> | null = null;
  private warmupTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;

  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService,
    @Optional() private readonly vaultGateway?: VaultEventsGateway
  ) {
    this.config = this.loadConfigFromDisk();
  }

  onModuleInit() {
    if (isTestProcess()) {
      return;
    }
    // Kick off first autonomous background check shortly after boot so Pool Scout & Spike
    // monitoring run on their own without manual user clicks.
    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = null;
      void this.tickScheduler();
    }, 12_000);
    this.warmupTimer.unref?.();

    this.cronTimer = setInterval(() => {
      void this.tickScheduler();
    }, 60_000);
    this.cronTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.warmupTimer) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    if (this.cronTimer) {
      clearInterval(this.cronTimer);
      this.cronTimer = null;
    }
  }

  private loadConfigFromDisk(): SolanaScoutAlertConfig {
    const base = buildDefaultConfig();
    if (isTestProcess()) return base;
    try {
      if (!fs.existsSync(CONFIG_FILE_PATH)) return base;
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return base;
      return {
        ...base,
        ...parsed,
        rules: {
          ...base.rules,
          ...(parsed.rules && typeof parsed.rules === 'object' ? parsed.rules : {}),
        },
        watchlistTokens: Array.isArray(parsed.watchlistTokens)
          ? parsed.watchlistTokens
              .slice(0, 20)
              .map((t: unknown) => normalizeWatchlistToken(String(t || '')))
              .filter(Boolean)
          : base.watchlistTokens,
      };
    } catch {
      return base;
    }
  }

  private persistConfigToDisk(): void {
    if (isTestProcess()) return;
    try {
      fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(this.config, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // non-fatal on read-only fs
    }
  }

  getPublicConfig(): PublicSolanaScoutAlertConfig {
    const nextDailyMs =
      this.config.dailyBriefEnabled
        ? (this.lastDailyBriefAtMs || Date.now()) +
          this.config.dailyBriefIntervalMinutes * 60_000
        : null;
    return {
      rules: { ...this.config.rules },
      watchlistTokens: [...this.config.watchlistTokens],
      spikeAlertThresholdPct: this.config.spikeAlertThresholdPct,
      dailyBriefEnabled: this.config.dailyBriefEnabled,
      dailyBriefIntervalMinutes: this.config.dailyBriefIntervalMinutes,
      spikeMonitorEnabled: this.config.spikeMonitorEnabled,
      spikeCheckIntervalMinutes: this.config.spikeCheckIntervalMinutes,
      hasDiscordWebhook: Boolean(this.config.discordWebhookUrl),
      discordWebhookMasked: maskWebhookUrl(this.config.discordWebhookUrl),
      hasTelegramConfig: Boolean(this.config.telegramBotToken && this.config.telegramChatId),
      telegramChatId: this.config.telegramChatId,
      lastDailyBriefAt: this.lastDailyBriefAtMs ? new Date(this.lastDailyBriefAtMs).toISOString() : null,
      lastSpikeCheckAt: this.lastSpikeCheckAtMs ? new Date(this.lastSpikeCheckAtMs).toISOString() : null,
      nextDailyBriefAt: nextDailyMs ? new Date(nextDailyMs).toISOString() : null,
    };
  }

  updateConfig(patch: Partial<{
    rules: Partial<PoolScoutRules>;
    watchlistTokens: string[];
    addWatchlistTokens: string[];
    removeWatchlistTokens: string[];
    clearWatchlist: boolean;
    spikeAlertThresholdPct: number;
    dailyBriefEnabled: boolean;
    dailyBriefIntervalMinutes: number;
    spikeMonitorEnabled: boolean;
    spikeCheckIntervalMinutes: number;
    discordWebhookUrl: string;
    telegramBotToken: string;
    telegramChatId: string;
    clearDiscordWebhook: boolean;
    clearTelegramConfig: boolean;
  }>): PublicSolanaScoutAlertConfig {
    if (patch.rules && typeof patch.rules === 'object') {
      const r = patch.rules;
      if (typeof r.minReserveUsd === 'number' && Number.isFinite(r.minReserveUsd) && r.minReserveUsd > 0) {
        this.config.rules.minReserveUsd = Math.round(r.minReserveUsd);
      }
      if (typeof r.minVolume24hUsd === 'number' && Number.isFinite(r.minVolume24hUsd) && r.minVolume24hUsd > 0) {
        this.config.rules.minVolume24hUsd = Math.round(r.minVolume24hUsd);
      }
      if (typeof r.minTx24h === 'number' && Number.isFinite(r.minTx24h) && r.minTx24h > 0) {
        this.config.rules.minTx24h = Math.round(r.minTx24h);
      }
      if (typeof r.onlyNew === 'boolean') this.config.rules.onlyNew = r.onlyNew;
      if (typeof r.dropActiveMintAuthority === 'boolean') {
        this.config.rules.dropActiveMintAuthority = r.dropActiveMintAuthority;
      }
      if (typeof r.dropActiveFreezeAuthority === 'boolean') {
        this.config.rules.dropActiveFreezeAuthority = r.dropActiveFreezeAuthority;
      }
      if (typeof r.dropToken2022DangerousExtensions === 'boolean') {
        this.config.rules.dropToken2022DangerousExtensions = r.dropToken2022DangerousExtensions;
      }
      if (typeof r.checkRecentTrades === 'boolean') {
        this.config.rules.checkRecentTrades = r.checkRecentTrades;
      }
      if (
        typeof r.minUniqueRecentTraders === 'number' &&
        Number.isFinite(r.minUniqueRecentTraders) &&
        r.minUniqueRecentTraders > 0
      ) {
        this.config.rules.minUniqueRecentTraders = Math.round(r.minUniqueRecentTraders);
      }
    }

    if (patch.clearWatchlist) {
      this.config.watchlistTokens = [];
    } else if (Array.isArray(patch.watchlistTokens)) {
      const seen = new Set<string>();
      const clean: string[] = [];
      for (const raw of patch.watchlistTokens) {
        const tok = normalizeWatchlistToken(String(raw || ''));
        if (tok.length < 2 || tok.length > 48) continue;
        const key = tok.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        clean.push(tok);
        if (clean.length >= 20) break;
      }
      this.config.watchlistTokens = clean;
    }

    if (Array.isArray(patch.addWatchlistTokens) && patch.addWatchlistTokens.length > 0) {
      const seen = new Set(this.config.watchlistTokens.map((t) => t.toLowerCase()));
      for (const raw of patch.addWatchlistTokens) {
        const tok = normalizeWatchlistToken(String(raw || ''));
        if (tok.length < 2 || tok.length > 48) continue;
        const key = tok.toLowerCase();
        if (seen.has(key)) continue;
        if (this.config.watchlistTokens.length >= 20) break;
        seen.add(key);
        this.config.watchlistTokens.push(tok);
      }
    }

    if (Array.isArray(patch.removeWatchlistTokens) && patch.removeWatchlistTokens.length > 0) {
      const removeKeys = new Set(
        patch.removeWatchlistTokens
          .map((raw) => normalizeWatchlistToken(String(raw || '')).toLowerCase())
          .filter(Boolean)
      );
      if (removeKeys.size > 0) {
        this.config.watchlistTokens = this.config.watchlistTokens.filter(
          (tok) => !removeKeys.has(normalizeWatchlistToken(tok).toLowerCase())
        );
      }
    }

    if (
      typeof patch.spikeAlertThresholdPct === 'number' &&
      Number.isFinite(patch.spikeAlertThresholdPct) &&
      patch.spikeAlertThresholdPct >= 1 &&
      patch.spikeAlertThresholdPct <= 200
    ) {
      this.config.spikeAlertThresholdPct = Number(patch.spikeAlertThresholdPct.toFixed(1));
    }

    if (typeof patch.dailyBriefEnabled === 'boolean') {
      this.config.dailyBriefEnabled = patch.dailyBriefEnabled;
    }
    if (
      typeof patch.dailyBriefIntervalMinutes === 'number' &&
      Number.isFinite(patch.dailyBriefIntervalMinutes) &&
      patch.dailyBriefIntervalMinutes >= 15
    ) {
      this.config.dailyBriefIntervalMinutes = Math.round(patch.dailyBriefIntervalMinutes);
    }

    if (typeof patch.spikeMonitorEnabled === 'boolean') {
      this.config.spikeMonitorEnabled = patch.spikeMonitorEnabled;
    }
    if (!this.config.dailyBriefEnabled && !this.config.spikeMonitorEnabled && this.warmupTimer) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    if (
      typeof patch.spikeCheckIntervalMinutes === 'number' &&
      Number.isFinite(patch.spikeCheckIntervalMinutes) &&
      patch.spikeCheckIntervalMinutes >= 5
    ) {
      this.config.spikeCheckIntervalMinutes = Math.round(patch.spikeCheckIntervalMinutes);
    }

    if (patch.clearDiscordWebhook) {
      this.config.discordWebhookUrl = '';
    } else if (typeof patch.discordWebhookUrl === 'string' && patch.discordWebhookUrl.trim()) {
      const url = patch.discordWebhookUrl.trim();
      if (!DISCORD_WEBHOOK_RE.test(url)) {
        throw new Error(
          'Discord webhook URL must match https://discord.com/api/webhooks/<id>/<token>'
        );
      }
      this.config.discordWebhookUrl = url;
    }

    if (patch.clearTelegramConfig) {
      this.config.telegramBotToken = '';
      this.config.telegramChatId = '';
    } else {
      if (typeof patch.telegramBotToken === 'string' && patch.telegramBotToken.trim()) {
        const tok = patch.telegramBotToken.trim();
        if (!TELEGRAM_BOT_TOKEN_RE.test(tok)) {
          throw new Error('Invalid Telegram Bot Token format (expected <digits>:<token>)');
        }
        this.config.telegramBotToken = tok;
      }
      if (typeof patch.telegramChatId === 'string' && patch.telegramChatId.trim()) {
        const chatId = patch.telegramChatId.trim();
        if (!TELEGRAM_CHAT_ID_RE.test(chatId)) {
          throw new Error('Invalid Telegram Chat ID (expected numeric chat ID or @channel_username)');
        }
        this.config.telegramChatId = chatId;
      }
    }

    this.persistConfigToDisk();
    return this.getPublicConfig();
  }

  addWatchlistItems(tokens: string[]): {
    ok: true;
    added: string[];
    alreadyWatched: string[];
    watchlistTokens: string[];
    config: PublicSolanaScoutAlertConfig;
  } {
    const existingKeys = new Set(
      this.config.watchlistTokens.map((t) => normalizeWatchlistToken(t).toLowerCase())
    );
    const added: string[] = [];
    const alreadyWatched: string[] = [];
    for (const raw of tokens || []) {
      const tok = normalizeWatchlistToken(String(raw || ''));
      if (tok.length < 2 || tok.length > 48) continue;
      const key = tok.toLowerCase();
      if (existingKeys.has(key)) {
        alreadyWatched.push(tok);
        continue;
      }
      if (this.config.watchlistTokens.length >= 20) break;
      existingKeys.add(key);
      this.config.watchlistTokens.push(tok);
      added.push(tok);
    }
    if (added.length > 0) {
      this.persistConfigToDisk();
    }
    return {
      ok: true,
      added,
      alreadyWatched,
      watchlistTokens: [...this.config.watchlistTokens],
      config: this.getPublicConfig(),
    };
  }

  removeWatchlistItems(tokens: string[]): {
    ok: true;
    removed: string[];
    notFound: string[];
    watchlistTokens: string[];
    config: PublicSolanaScoutAlertConfig;
  } {
    const normalizedTargets = Array.from(
      new Set(
        (tokens || [])
          .map((raw) => normalizeWatchlistToken(String(raw || '')))
          .filter((t) => t.length >= 2 && t.length <= 48)
      )
    );
    const targetKeys = new Set(normalizedTargets.map((t) => t.toLowerCase()));
    const removed: string[] = [];
    const remaining: string[] = [];
    const removedKeys = new Set<string>();

    for (const current of this.config.watchlistTokens) {
      const key = normalizeWatchlistToken(current).toLowerCase();
      if (targetKeys.has(key)) {
        removed.push(current);
        removedKeys.add(key);
      } else {
        remaining.push(current);
      }
    }

    const notFound = normalizedTargets.filter((t) => !removedKeys.has(t.toLowerCase()));
    if (removed.length > 0) {
      this.config.watchlistTokens = remaining;
      this.persistConfigToDisk();
    }

    return {
      ok: true,
      removed,
      notFound,
      watchlistTokens: [...this.config.watchlistTokens],
      config: this.getPublicConfig(),
    };
  }

  private pruneExpiredFeed(nowMs: number = Date.now()): void {
    this.feed = pruneExpiredWatcherNotifications(this.feed, nowMs);
    for (const [sym, ts] of this.lastTokenSpikeAlertMs.entries()) {
      if (nowMs - ts >= WATCHER_NOTIFICATION_TTL_MS) this.lastTokenSpikeAlertMs.delete(sym);
    }
    for (const [k, ts] of this.seenHeadlineAlertKeys.entries()) {
      if (nowMs - ts >= WATCHER_NOTIFICATION_TTL_MS) this.seenHeadlineAlertKeys.delete(k);
    }
  }

  getFeed(nowMs: number = Date.now()): SolanaAlertFeedEntry[] {
    this.pruneExpiredFeed(nowMs);
    return this.feed.slice(0, 20);
  }

  getLatestScoutReport(): PoolScoutReport | null {
    return this.latestScoutReport;
  }

  private pushFeedEntry(entry: SolanaAlertFeedEntry): void {
    this.pruneExpiredFeed();
    this.feed = pruneExpiredWatcherNotifications([
      entry,
      ...this.feed.filter((f) => f.id !== entry.id),
    ]).slice(0, 25);
  }

  private buildCompactSummary(markdownBody: string, maxLen = 190): string {
    const plain = markdownBody
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (plain.length <= maxLen) return plain;
    const cut = plain.slice(0, maxLen);
    const space = cut.lastIndexOf(' ');
    return `${(space > 50 ? cut.slice(0, space) : cut).replace(/[.,;:]+$/, '')}...`;
  }

  private emitWsNotificationFrame(entry: SolanaAlertFeedEntry): number {
    if (!this.vaultGateway) return 0;
    const wsPayload: SystemAlertWsPayload = {
      id: entry.id,
      chain: 'solana',
      source: entry.source || 'solana_manual',
      kind: entry.kind,
      severity: entry.severity || (entry.kind === 'spike_alert' ? 'high' : 'info'),
      title: entry.title,
      summary: entry.summary || this.buildCompactSummary(entry.body),
      body: entry.body,
      createdAt: entry.createdAt,
      symbol: entry.symbol,
      change24hPct: entry.change24hPct,
      passedCount: entry.passedCount,
      rejectedCount: entry.rejectedCount,
      rejectedReasons: entry.rejectedReasons,
      primaryUrl: entry.primaryUrl || null,
      deliveries: entry.deliveries,
    };
    const delivered = this.vaultGateway.broadcastSystemAlert(wsPayload);
    entry.deliveries.wsClients = delivered;
    return delivered;
  }

  async deliverToChannels(title: string, markdownBody: string): Promise<ChannelDeliveryStatus> {
    const result: ChannelDeliveryStatus = {
      discord: { attempted: false, ok: false },
      telegram: { attempted: false, ok: false },
    };

    const fullMsg = `**${title}**\n\n${markdownBody}`;

    // 1. Discord Webhook delivery (strictly validated Discord URL)
    if (this.config.discordWebhookUrl && DISCORD_WEBHOOK_RE.test(this.config.discordWebhookUrl)) {
      result.discord.attempted = true;
      try {
        const content = fullMsg.length > 1950 ? `${fullMsg.slice(0, 1940)}...` : fullMsg;
        const res = await fetch(this.config.discordWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'iWallet Solana Agent',
            content,
          }),
          signal: AbortSignal.timeout(8_000),
        });
        result.discord.ok = res.ok;
        if (!res.ok) {
          result.discord.error = `Discord HTTP ${res.status}`;
        }
      } catch (err: any) {
        result.discord.error = err?.message || 'Discord webhook delivery failed';
      }
    }

    // 2. Telegram Bot API delivery
    if (
      this.config.telegramBotToken &&
      this.config.telegramChatId &&
      TELEGRAM_BOT_TOKEN_RE.test(this.config.telegramBotToken)
    ) {
      result.telegram.attempted = true;
      try {
        // Telegram legacy Markdown uses single *bold* rather than **bold**
        const tgText = `*${title}*\n\n${markdownBody.replace(/\*\*([^*]+)\*\*/g, '*$1*')}`;
        const truncated = tgText.length > 3950 ? `${tgText.slice(0, 3940)}...` : tgText;
        const res = await fetch(
          `https://api.telegram.org/bot${this.config.telegramBotToken}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: this.config.telegramChatId,
              text: truncated,
              parse_mode: 'Markdown',
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(8_000),
          }
        );
        result.telegram.ok = res.ok;
        if (!res.ok) {
          const snippet = (await res.text().catch(() => '')).slice(0, 160);
          result.telegram.error = `Telegram HTTP ${res.status}: ${snippet}`;
        }
      } catch (err: any) {
        result.telegram.error = err?.message || 'Telegram Bot delivery failed';
      }
    }

    return result;
  }

  async runDailyScoutBrief(opts?: {
    ruleOverrides?: Partial<PoolScoutRules>;
    postToChannels?: boolean;
    source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
  }): Promise<{
    ok: true;
    report: PoolScoutReport;
    deliveries: ChannelDeliveryStatus;
    feedEntry: SolanaAlertFeedEntry;
  }> {
    const mergedRules: Partial<PoolScoutRules> = {
      ...this.config.rules,
      ...(opts?.ruleOverrides || {}),
    };
    const report = await this.guard.scoutNewSolanaPools(mergedRules);
    this.latestScoutReport = report;
    this.lastDailyBriefAtMs = Date.now();

    const title = `iWallet Solana Daily Pool Scout Brief (${report.passedCount} passed, ${report.rejectedCount} dropped)`;
    const deliveries: ChannelDeliveryStatus = opts?.postToChannels
      ? await this.deliverToChannels(title, report.brief)
      : {
          discord: { attempted: false, ok: false },
          telegram: { attempted: false, ok: false },
        };

    const primaryUrl =
      report.healthiestTurnoverPool?.poolUrl ||
      report.passedPools[0]?.poolUrl ||
      'https://www.geckoterminal.com/solana/pools';
    const summary = report.healthiestTurnoverPool
      ? `${report.passedCount} pools passed RPC mint & trade checks (${report.rejectedCount} dropped). Healthiest turnover: ${report.healthiestTurnoverPool.name} on ${report.healthiestTurnoverPool.dex}.`
      : this.buildCompactSummary(report.brief);

    const feedEntry: SolanaAlertFeedEntry = {
      id: `brief-${Date.now()}`,
      kind: 'daily_brief',
      source: opts?.source || 'solana_manual',
      severity: report.passedCount > 0 ? 'info' : 'warning',
      title,
      summary,
      body: report.brief,
      primaryUrl,
      createdAt: new Date().toISOString(),
      deliveries,
      passedCount: report.passedCount,
      rejectedCount: report.rejectedCount,
      rejectedReasons: report.rejectedSamples.slice(0, 6).map((r) => ({
        name: r.name,
        poolUrl: r.poolUrl,
        code: r.code,
        reason: r.reason,
      })),
    };
    this.emitWsNotificationFrame(feedEntry);
    this.pushFeedEntry(feedEntry);

    return { ok: true, report, deliveries, feedEntry };
  }

  /**
   * Proactive "Why did it move?" Spike Alert Monitor:
   * Scans watchlist tokens via CoinGecko `/simple/price` (`include_24hr_change=true`), triggers a full
   * CoinGecko AI Insights + Category 24h Moves + New-Pool Activity analysis whenever |24h%| >= threshold
   * (or for `forceToken` during live demo), and posts alerts to Discord/Telegram + WS notification frame + in-app feed.
   */
  async checkWatchlistSpikes(opts?: {
    thresholdPct?: number;
    watchlist?: string[];
    forceToken?: string;
    postToChannels?: boolean;
    source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
  }): Promise<{
    ok: true;
    thresholdPct: number;
    scannedCount: number;
    triggeredAlerts: Array<{
      symbol: string;
      change24hPct: number | null;
      report: WhyMovedReport;
      deliveries: ChannelDeliveryStatus;
      feedEntry: SolanaAlertFeedEntry;
    }>;
    watchlistSnapshot: Array<{
      symbol: string;
      priceUsd: number | null;
      change24hPct: number | null;
      exceededThreshold: boolean;
    }>;
  }> {
    const thresholdPct =
      typeof opts?.thresholdPct === 'number' && Number.isFinite(opts.thresholdPct) && opts.thresholdPct > 0
        ? opts.thresholdPct
        : this.config.spikeAlertThresholdPct;
    const watchlist =
      Array.isArray(opts?.watchlist) && opts.watchlist.length > 0
        ? opts.watchlist
        : this.config.watchlistTokens;

    this.lastSpikeCheckAtMs = Date.now();

    const coinIds: string[] = [];
    const symbolByCoinId = new Map<string, string>();
    for (const item of watchlist) {
      const known = this.coingecko.resolveKnownSolanaToken(item);
      if (known?.coingeckoId) {
        coinIds.push(known.coingeckoId);
        symbolByCoinId.set(known.coingeckoId, known.symbol);
      }
    }

    const watchlistSnapshot: Array<{
      symbol: string;
      priceUsd: number | null;
      change24hPct: number | null;
      exceededThreshold: boolean;
    }> = [];
    const toExplain: string[] = [];

    if (coinIds.length > 0) {
      const priceRes = await this.coingecko.getSimplePrices(Array.from(new Set(coinIds)), ['usd']);
      for (const id of Array.from(new Set(coinIds))) {
        const row = priceRes.data?.[id];
        const sym = symbolByCoinId.get(id) || id.toUpperCase();
        const priceUsd = typeof row?.usd === 'number' ? row.usd : null;
        const change24hPct =
          typeof row?.usd_24h_change === 'number' ? Number(row.usd_24h_change.toFixed(2)) : null;
        const exceeded = change24hPct !== null && Math.abs(change24hPct) >= thresholdPct;
        watchlistSnapshot.push({ symbol: sym, priceUsd, change24hPct, exceededThreshold: exceeded });

        const lastAlertMs = this.lastTokenSpikeAlertMs.get(sym.toUpperCase()) || 0;
        const cooldownExpired = Date.now() - lastAlertMs >= 4 * 3_600_000;
        if (exceeded && (opts?.forceToken || !opts?.postToChannels || cooldownExpired)) {
          toExplain.push(sym);
        }
      }
    }

    if (opts?.forceToken && opts.forceToken.trim()) {
      const forced = opts.forceToken.trim();
      if (!toExplain.some((s) => s.toLowerCase() === forced.toLowerCase())) {
        toExplain.unshift(forced);
      }
    }

    const triggeredAlerts: Array<{
      symbol: string;
      change24hPct: number | null;
      report: WhyMovedReport;
      deliveries: ChannelDeliveryStatus;
      feedEntry: SolanaAlertFeedEntry;
    }> = [];

    for (const sym of toExplain.slice(0, 3)) {
      try {
        const report = await this.guard.explainTokenMove(sym);
        this.lastTokenSpikeAlertMs.set(report.symbol.toUpperCase(), Date.now());
        const moveLabel =
          report.priceChange24hPct !== null
            ? `${report.priceChange24hPct >= 0 ? '+' : ''}${report.priceChange24hPct.toFixed(2)}% (24h)`
            : 'active move';
        const title = `iWallet Solana Spike Alert: ${report.symbol} ${moveLabel}`;
        const deliveries: ChannelDeliveryStatus = opts?.postToChannels
          ? await this.deliverToChannels(title, report.memo)
          : {
              discord: { attempted: false, ok: false },
              telegram: { attempted: false, ok: false },
            };

        const primaryUrl =
          report.coinInsights?.[0]?.url ||
          report.categoryMoves?.[0]?.url ||
          `https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(report.mint)}`;
        const absMove = Math.abs(report.priceChange24hPct ?? 0);
        const severity: 'info' | 'warning' | 'high' =
          absMove >= 10 ? 'high' : absMove >= 5 ? 'warning' : 'info';

        const feedEntry: SolanaAlertFeedEntry = {
          id: `spike-${report.symbol}-${Date.now()}`,
          kind: 'spike_alert',
          source: opts?.source || 'solana_manual',
          severity,
          title,
          summary: this.buildCompactSummary(report.memo),
          body: report.memo,
          primaryUrl,
          createdAt: new Date().toISOString(),
          deliveries,
          symbol: report.symbol,
          change24hPct: report.priceChange24hPct,
        };
        this.emitWsNotificationFrame(feedEntry);
        this.pushFeedEntry(feedEntry);
        triggeredAlerts.push({
          symbol: report.symbol,
          change24hPct: report.priceChange24hPct,
          report,
          deliveries,
          feedEntry,
        });
      } catch {
        // Skip individual transient error cleanly
      }
    }

    return {
      ok: true,
      thresholdPct,
      scannedCount: watchlistSnapshot.length,
      triggeredAlerts,
      watchlistSnapshot,
    };
  }

  private async tickScheduler(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = Date.now();
      this.pruneExpiredFeed(now);
      if (
        this.config.dailyBriefEnabled &&
        now - this.lastDailyBriefAtMs >= this.config.dailyBriefIntervalMinutes * 60_000
      ) {
        await this.runDailyScoutBrief({
          postToChannels: true,
          source: 'solana_bg_cron',
        }).catch(() => {});
      }
      if (
        this.config.spikeMonitorEnabled &&
        now - this.lastSpikeCheckAtMs >= this.config.spikeCheckIntervalMinutes * 60_000
      ) {
        await this.checkWatchlistSpikes({
          postToChannels: true,
          source: 'solana_bg_cron',
        }).catch(() => {});
      }
      if (
        this.config.spikeMonitorEnabled &&
        now - this.lastHeadlineCheckAtMs >= 10 * 60_000
      ) {
        await this.checkBreakingHeadlines({
          postToChannels: true,
          source: 'solana_bg_cron',
        }).catch(() => {});
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * Scans live breaking crypto & Solana news feeds (CoinDesk, CoinTelegraph, Decrypt,
   * DeFiLlama Hacks, CryptoPanic) and broadcasts high-impact/shock headlines immediately.
   */
  async checkBreakingHeadlines(opts?: {
    postToChannels?: boolean;
    source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
  }) {
    this.lastHeadlineCheckAtMs = Date.now();
    const source = opts?.source || 'solana_manual';
    const snap = await gatherStructuredNewsSentiment({
      asset: 'SOL',
      useLlmScoring: false,
      fresh: source === 'solana_manual',
    });

    const now = Date.now();
    for (const [k, ts] of this.seenHeadlineAlertKeys.entries()) {
      if (now - ts > 12 * 60 * 60_000) this.seenHeadlineAlertKeys.delete(k);
    }

    const candidates = snap.headlines
      .filter((h) => h.assetRelevant && (h.impact === 'high' || snap.shockFlag))
      .slice(0, 2);

    const triggeredAlerts: SolanaAlertFeedEntry[] = [];
    for (const headline of candidates) {
      const dedupKey = headline.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 72);
      if (!dedupKey) continue;
      if (source === 'solana_bg_cron' && this.seenHeadlineAlertKeys.has(dedupKey)) {
        continue;
      }
      this.seenHeadlineAlertKeys.set(dedupKey, now);
      const isNegative = headline.polarity < -0.15 || snap.shockFlag;
      const severity: 'info' | 'warning' | 'high' =
        headline.eventType === 'hack_exploit' || headline.eventType === 'depeg' || snap.shockFlag
          ? 'high'
          : isNegative
            ? 'warning'
            : 'info';
      const tag = headline.eventType.replace(/_/g, ' ');
      const title = `Solana Market Headline (${headline.source}): ${headline.title.slice(0, 96)}`;
      const body = [
        `**${headline.title}**`,
        `Source: [${headline.source}](${headline.url || 'https://www.coingecko.com/en/coins/solana'}) · Signal: **${snap.sentimentLabel.replace(/_/g, ' ')}** (${tag})`,
        snap.shockReason ? `Shock Catalyst: ${snap.shockReason}` : snap.summary,
      ]
        .filter(Boolean)
        .join('\n');

      const deliveries: ChannelDeliveryStatus = opts?.postToChannels
        ? await this.deliverToChannels(title, body)
        : {
            discord: { attempted: false, ok: false },
            telegram: { attempted: false, ok: false },
          };

      const feedEntry: SolanaAlertFeedEntry = {
        id: `solana-headline-${now}-${triggeredAlerts.length}`,
        kind: 'spike_alert',
        source,
        severity,
        title,
        summary: `${snap.sentimentLabel.replace(/_/g, ' ')} · ${tag} · ${headline.title}`,
        body,
        primaryUrl: headline.url || 'https://www.coingecko.com/en/coins/solana',
        createdAt: new Date(now).toISOString(),
        deliveries,
        symbol: 'SOL',
      };
      this.emitWsNotificationFrame(feedEntry);
      this.pushFeedEntry(feedEntry);
      triggeredAlerts.push(feedEntry);
    }

    return {
      ok: true,
      shockFlag: snap.shockFlag,
      triggeredAlerts,
    };
  }
}
