import type {
  SystemAlertWsPayload,
  VaultEventsGateway,
} from '../vault-worker/vault-events.gateway.js';

export type AlertChain = 'sui' | 'solana' | 'stellar';

/**
 * Watcher notifications are ephemeral on-chain signals: auto-expire after 72 hours
 * in both backend & frontend RAM and NEVER back them up to MemWal / Walrus or durable DB.
 */
export const WATCHER_NOTIFICATION_TTL_HOURS = 72;
export const WATCHER_NOTIFICATION_TTL_MS = WATCHER_NOTIFICATION_TTL_HOURS * 60 * 60 * 1000;

export function isWatcherNotificationExpired(
  createdAt?: string | number | null,
  nowMs: number = Date.now()
): boolean {
  if (createdAt === null || createdAt === undefined || createdAt === '') return false;
  const ts = typeof createdAt === 'number' ? createdAt : Date.parse(String(createdAt));
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return nowMs - ts >= WATCHER_NOTIFICATION_TTL_MS;
}

export function pruneExpiredWatcherNotifications<
  T extends { createdAt?: string | number | null },
>(entries: readonly T[], nowMs: number = Date.now()): T[] {
  return entries.filter((entry) => !isWatcherNotificationExpired(entry?.createdAt, nowMs));
}

const EPHEMERAL_WATCHER_SOURCES = new Set([
  'sui_bg_cron',
  'sui_ai_agent',
  'sui_manual',
  'solana_bg_cron',
  'solana_ai_agent',
  'solana_manual',
  'stellar_bg_cron',
  'stellar_ai_agent',
  'stellar_manual',
  'system_bg',
  'watcher_alert',
  'watcher_notification',
]);

const EPHEMERAL_WATCHER_KINDS = new Set([
  'spike_alert',
  'daily_brief',
  'treasury_alert',
  'watcher_alert',
  'watcher_notification',
]);

/**
 * Returns true if a memory/fact object represents an ephemeral on-chain watcher notification
 * that must NEVER be included in MemWal / Walrus cloud backups.
 */
export function isEphemeralWatcherMemoryEntry(entry: Record<string, any> | null | undefined): boolean {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.ephemeral === true || entry.excludeFromBackup === true) return true;
  const source = String(entry.source || entry.origin || '').trim().toLowerCase();
  if (source && EPHEMERAL_WATCHER_SOURCES.has(source)) return true;
  const kind = String(entry.kind || entry.category || entry.type || '').trim().toLowerCase();
  if (kind && EPHEMERAL_WATCHER_KINDS.has(kind)) return true;
  const key = String(entry.key || entry.id || '').trim().toLowerCase();
  if (
    key.startsWith('sui-brief-') ||
    key.startsWith('sui-spike-') ||
    key.startsWith('sui-headline-') ||
    key.startsWith('stellar-brief-') ||
    key.startsWith('stellar-spike-') ||
    key.startsWith('solana-headline-') ||
    key.startsWith('watcher_notif:') ||
    key.startsWith('watcher_alert:')
  ) {
    return true;
  }
  return false;
}

export const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;
export const TELEGRAM_BOT_TOKEN_RE = /^\d{6,14}:[A-Za-z0-9_-]{25,64}$/;
export const TELEGRAM_CHAT_ID_RE = /^-?\d{4,20}$|^@[A-Za-z0-9_]{4,32}$/;

export interface SharedChannelDeliveryStatus {
  discord: { attempted: boolean; ok: boolean; error?: string };
  telegram: { attempted: boolean; ok: boolean; error?: string };
  wsClients?: number;
}

export function isValidDiscordWebhook(url?: string | null): boolean {
  return DISCORD_WEBHOOK_RE.test(String(url || '').trim());
}

export function isValidTelegramConfig(botToken?: string | null, chatId?: string | null): boolean {
  return (
    TELEGRAM_BOT_TOKEN_RE.test(String(botToken || '').trim()) &&
    TELEGRAM_CHAT_ID_RE.test(String(chatId || '').trim())
  );
}

export function maskDiscordWebhook(url?: string | null): string | null {
  const s = String(url || '').trim();
  if (!s) return null;
  if (s.length <= 42) return `${s.slice(0, 18)}...`;
  return `${s.slice(0, 36)}...${s.slice(-6)}`;
}

/**
 * Shared alert channel delivery dispatcher (WebSocket in-app toast + Discord webhook + Telegram Bot API).
 * Reused identically by BOTH Sui Alert Briefs and Solana Alert Briefs.
 */
export async function deliverSharedAlertChannels(params: {
  title: string;
  body: string;
  discordWebhookUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  gateway?: VaultEventsGateway | null;
  wsPayload?: SystemAlertWsPayload;
}): Promise<SharedChannelDeliveryStatus> {
  const deliveries: SharedChannelDeliveryStatus = {
    discord: { attempted: false, ok: false },
    telegram: { attempted: false, ok: false },
    wsClients: 0,
  };

  const discordUrl = String(params.discordWebhookUrl || '').trim();
  if (isValidDiscordWebhook(discordUrl)) {
    deliveries.discord.attempted = true;
    try {
      const content = `**${params.title}**\n${params.body}`.slice(0, 1950);
      const res = await fetch(discordUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
        signal: AbortSignal.timeout(8_000),
      });
      deliveries.discord.ok = res.ok;
      if (!res.ok) deliveries.discord.error = `HTTP ${res.status}`;
    } catch (err) {
      deliveries.discord.error = err instanceof Error ? err.message : String(err);
    }
  }

  const tgToken = String(params.telegramBotToken || '').trim();
  const tgChatId = String(params.telegramChatId || '').trim();
  if (isValidTelegramConfig(tgToken, tgChatId)) {
    deliveries.telegram.attempted = true;
    try {
      const text = `${params.title}\n\n${params.body}`.slice(0, 3900);
      const res = await fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: tgChatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      deliveries.telegram.ok = res.ok;
      if (!res.ok) deliveries.telegram.error = `HTTP ${res.status}`;
    } catch (err) {
      deliveries.telegram.error = err instanceof Error ? err.message : String(err);
    }
  }

  if (params.gateway && params.wsPayload) {
    try {
      const payloadWithDeliveries: SystemAlertWsPayload = {
        ...params.wsPayload,
        deliveries: {
          discord: deliveries.discord,
          telegram: deliveries.telegram,
        },
      };
      const pushed = params.gateway.broadcastSystemAlert(payloadWithDeliveries);
      deliveries.wsClients = typeof pushed === 'number' ? pushed : 0;
    } catch {
      deliveries.wsClients = 0;
    }
  }

  return deliveries;
}
