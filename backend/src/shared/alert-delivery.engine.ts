import type {
  SystemAlertWsPayload,
  VaultEventsGateway,
} from '../vault-worker/vault-events.gateway.js';

export type AlertChain = 'sui' | 'solana' | 'stellar';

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
