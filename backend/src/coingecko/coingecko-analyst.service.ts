import { Injectable } from '@nestjs/common';
import {
  getCoinGeckoApiBaseUrl,
  getCoinGeckoApiKey,
  getCoinGeckoProApiKey,
} from '../utils/constants.js';

export interface CoinGeckoCitation {
  provider: 'CoinGecko API';
  plan: 'analyst-pro' | 'demo-public';
  endpoint: string;
  fetchedAt: string;
  attributionUrl: string;
  note?: string;
}

export interface CoinGeckoResponse<T> {
  data: T;
  citation: CoinGeckoCitation;
  cached: boolean;
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
  citation: CoinGeckoCitation;
}

const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';
const REQUEST_TIMEOUT_MS = 12_000;

@Injectable()
export class CoinGeckoAnalystService {
  private readonly cache = new Map<string, CacheEntry>();

  getPlanStatus() {
    const proKey = getCoinGeckoProApiKey();
    const demoKey = getCoinGeckoApiKey();
    const baseUrl = getCoinGeckoApiBaseUrl();
    return {
      plan: proKey ? ('analyst-pro' as const) : ('demo-public' as const),
      hasProKey: Boolean(proKey),
      hasDemoKey: Boolean(demoKey),
      baseUrl,
      attribution: 'Market data powered by CoinGecko API',
      attributionUrl: COINGECKO_ATTRIBUTION_URL,
    };
  }

  private async request<T>(
    endpointPath: string,
    query: Record<string, string | number | boolean | undefined> = {},
    ttlMs = 20_000,
    note?: string
  ): Promise<CoinGeckoResponse<T>> {
    const proKey = getCoinGeckoProApiKey();
    const demoKey = getCoinGeckoApiKey();
    const plan: 'analyst-pro' | 'demo-public' = proKey ? 'analyst-pro' : 'demo-public';
    const baseUrl = getCoinGeckoApiBaseUrl();

    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v));
    }
    const qs = params.toString();
    const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    const fullEndpoint = qs ? `${normalizedPath}?${qs}` : normalizedPath;
    const cacheKey = `${plan}:${fullEndpoint}`;

    const now = Date.now();
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return {
        data: hit.value as T,
        citation: hit.citation,
        cached: true,
      };
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (proKey) {
      headers['x-cg-pro-api-key'] = proKey;
    } else if (demoKey) {
      headers['x-cg-demo-api-key'] = demoKey;
    }

    const url = `${baseUrl}${fullEndpoint}`;
    const maxAttempts = 3;
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (!res.ok) {
          const bodySnippet = (await res.text().catch(() => '')).slice(0, 240);
          const err = new Error(
            `CoinGecko API ${res.status} on ${normalizedPath}: ${bodySnippet || res.statusText}`
          );
          if (attempt < maxAttempts && (res.status === 429 || res.status >= 500)) {
            lastError = err;
            await new Promise((r) => setTimeout(r, 450 * attempt));
            continue;
          }
          throw err;
        }

        const data = (await res.json()) as T;
        const citation: CoinGeckoCitation = {
          provider: 'CoinGecko API',
          plan,
          endpoint: fullEndpoint,
          fetchedAt: new Date().toISOString(),
          attributionUrl: COINGECKO_ATTRIBUTION_URL,
          ...(note ? { note } : {}),
        };

        if (ttlMs > 0) {
          this.cache.set(cacheKey, { expiresAt: now + ttlMs, value: data, citation });
        }
        return { data, citation, cached: false };
      } catch (err: any) {
        const msg = String(err?.message || err || '');
        const isTransient =
          /fetch failed|network|timeout|abort|econnreset|enotfound|etimedout|socket|429|50[0234]/i.test(
            msg
          );
        lastError = err instanceof Error ? err : new Error(msg);
        if (attempt < maxAttempts && isTransient) {
          await new Promise((r) => setTimeout(r, 450 * attempt));
          continue;
        }
        throw lastError;
      }
    }
    throw lastError || new Error(`CoinGecko API request failed on ${normalizedPath}`);
  }

  async ping(): Promise<CoinGeckoResponse<{ gecko_says?: string }>> {
    return this.request('/ping', {}, 15_000, 'CoinGecko API connectivity check');
  }

  async getSimplePrices(
    coinIds: string[],
    vsCurrencies = ['usd']
  ): Promise<CoinGeckoResponse<Record<string, Record<string, number>>>> {
    return this.request(
      '/simple/price',
      {
        ids: coinIds.join(','),
        vs_currencies: vsCurrencies.join(','),
        include_market_cap: true,
        include_24hr_vol: true,
        include_24hr_change: true,
        include_last_updated_at: true,
      },
      15_000,
      'CoinGecko Simple Price spot benchmark'
    );
  }
}
