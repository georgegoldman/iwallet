import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthUser } from '../auth/user-context.js';
import { getAuthPrincipalKey } from '../auth/user-context.js';
import {
  buildPlatformFeeReceipt,
  computePlatformFeeFloat,
  recordPlatformFeeEvent,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import {
  getSuiFeeTreasuryAddress,
  getVtuNgApiBaseUrl,
  getVtuNgApiKey,
  getVtuNgEnvironment,
  getVtuNgNgnPerUsdFallback,
  getVtuNgPlatformFeeBps,
  getVtuNgWebhookSecret,
  type VtuNgEnvironment,
} from '../utils/constants.js';
import { linqOnrampServiceSingleton } from '../naira/linq-onramp.service.js';

export type VtuBillCategory = 'airtime' | 'data' | 'electricity' | 'cable' | 'betting' | 'epin';
export type VtuTelecomNetwork = 'mtn' | 'airtel' | 'glo' | '9mobile';
export type VtuElectricityDisco =
  | 'ikedc'
  | 'ekedc'
  | 'aedc'
  | 'ibedc'
  | 'eedc'
  | 'phed'
  | 'kedco'
  | 'kaedco'
  | 'jed'
  | 'yedc'
  | 'bedc'
  | 'aba';
export type VtuMeterType = 'prepaid' | 'postpaid';
export type VtuCableProvider = 'dstv' | 'gotv' | 'startimes' | 'showmax';
export type VtuBettingProvider =
  | 'bet9ja'
  | 'sportybet'
  | '1xbet'
  | 'betking'
  | 'betway'
  | 'msport'
  | 'nairabet'
  | 'bangbet'
  | 'merrybet';

export interface VtuCatalogPlan {
  code: string;
  name: string;
  provider: string;
  category: 'data' | 'cable' | 'epin';
  priceNgn: number;
  validity?: string | null;
  sizeMb?: number | null;
  tier?: string | null;
}

export interface VtuVerifiedCustomer {
  category: 'electricity' | 'cable' | 'betting';
  provider: string;
  customerId: string;
  meterType?: VtuMeterType | null;
  customerName: string;
  address?: string | null;
  minimumAmountNgn?: number | null;
  currentBouquet?: string | null;
  verifiedAt: string;
  raw?: Record<string, any>;
}

export interface VtuBillOrderRecord {
  orderId: string;
  idempotencyKey: string;
  vtuReference: string;
  principalKey: string;
  environment: VtuNgEnvironment;
  category: VtuBillCategory;
  provider: string;
  beneficiary: string;
  customerName?: string | null;
  planCode?: string | null;
  planName?: string | null;
  meterType?: VtuMeterType | null;
  quantity?: number | null;
  amountNgn: number;
  platformFeePct: number;
  platformFeeNgn: number;
  totalNgn: number;
  ngnPerUsd: number;
  equivalentUsd: number;
  status: 'pending' | 'completed' | 'failed' | 'refunded';
  token?: string | null;
  units?: string | null;
  pins?: Array<{ pin: string; serial?: string }>;
  message: string;
  platformFeeReceipt?: PlatformFeeReceipt | null;
  createdAt: string;
  updatedAt: string;
}

export interface VtuNgServiceDeps {
  fetchFn?: typeof fetch;
  apiKey?: string;
  environment?: VtuNgEnvironment;
  baseUrl?: string;
  webhookSecret?: string;
  feeBps?: number;
  ngnPerUsdFn?: () => Promise<number>;
}

// ---------------------------------------------------------------------------
// Deterministic Nigerian Telecom, DisCo, Cable & Betting Normalizers (O(1))
// ---------------------------------------------------------------------------

const NIGERIA_PREFIX_NETWORK: Record<string, VtuTelecomNetwork> = {
  // MTN Nigeria
  '0703': 'mtn', '0704': 'mtn', '0706': 'mtn', '0803': 'mtn', '0806': 'mtn',
  '0810': 'mtn', '0813': 'mtn', '0814': 'mtn', '0816': 'mtn', '0903': 'mtn',
  '0906': 'mtn', '0913': 'mtn', '0916': 'mtn', '07025': 'mtn', '07026': 'mtn',
  // Airtel Nigeria
  '0701': 'airtel', '0708': 'airtel', '0802': 'airtel', '0808': 'airtel',
  '0812': 'airtel', '0901': 'airtel', '0902': 'airtel', '0904': 'airtel',
  '0907': 'airtel', '0912': 'airtel', '0911': 'airtel',
  // Glo (Globacom)
  '0705': 'glo', '0805': 'glo', '0807': 'glo', '0811': 'glo',
  '0815': 'glo', '0905': 'glo', '0915': 'glo',
  // 9mobile (T2 / Etisalat)
  '0809': '9mobile', '0817': '9mobile', '0818': '9mobile',
  '0908': '9mobile', '0909': '9mobile',
};

export function normalizeNigerianPhone(raw: string): string | null {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return null;
  let local = digits;
  if (local.startsWith('234') && local.length === 13) {
    local = `0${local.slice(3)}`;
  } else if (local.length === 10 && /^[789][01]\d{8}$/.test(local)) {
    local = `0${local}`;
  }
  if (!/^0[789][01]\d{8}$/.test(local)) return null;
  return local;
}

export function inferNigerianNetworkFromPhone(phone: string): VtuTelecomNetwork | null {
  const norm = normalizeNigerianPhone(phone);
  if (!norm) return null;
  return NIGERIA_PREFIX_NETWORK[norm.slice(0, 5)] || NIGERIA_PREFIX_NETWORK[norm.slice(0, 4)] || null;
}

export function normalizeTelecomNetwork(raw?: string | null): VtuTelecomNetwork | null {
  const c = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!c) return null;
  if (c === 'mtn' || c === 'mtnng' || c === 'mtnnigeria') return 'mtn';
  if (c === 'airtel' || c === 'airtelng' || c === 'zain') return 'airtel';
  if (c === 'glo' || c === 'globacom' || c === 'glong') return 'glo';
  if (c === '9mobile' || c === 'ninemobile' || c === 'etisalat' || c === 't2' || c === 't2mobile') {
    return '9mobile';
  }
  return null;
}

export const NIGERIAN_DISCOS: ReadonlyArray<{ id: VtuElectricityDisco; name: string; aliases: string[] }> = [
  { id: 'ikedc', name: 'Ikeja Electric (IKEDC)', aliases: ['ikedc', 'ikeja', 'ikeja-electric', 'ikejaelectric', 'ie'] },
  { id: 'ekedc', name: 'Eko Electric (EKEDC)', aliases: ['ekedc', 'eko', 'eko-electric', 'ekoelectric'] },
  { id: 'aedc', name: 'Abuja Electric (AEDC)', aliases: ['aedc', 'abuja', 'abuja-electric', 'abujaelectric'] },
  { id: 'ibedc', name: 'Ibadan Electric (IBEDC)', aliases: ['ibedc', 'ibadan', 'ibadan-electric', 'ibadanelectric'] },
  { id: 'eedc', name: 'Enugu Electric (EEDC)', aliases: ['eedc', 'enugu', 'enugu-electric', 'enuguelectric'] },
  { id: 'phed', name: 'Port Harcourt Electric (PHED)', aliases: ['phed', 'phedc', 'portharcourt', 'port-harcourt', 'ph'] },
  { id: 'kedco', name: 'Kano Electric (KEDCO)', aliases: ['kedco', 'kano', 'kano-electric', 'kanoelectric'] },
  { id: 'kaedco', name: 'Kaduna Electric (KAEDCO)', aliases: ['kaedco', 'kaduna', 'kaduna-electric', 'kadunaelectric'] },
  { id: 'jed', name: 'Jos Electric (JED)', aliases: ['jed', 'jedc', 'jos', 'jos-electric', 'joselectric'] },
  { id: 'yedc', name: 'Yola Electric (YEDC)', aliases: ['yedc', 'yola', 'yola-electric', 'yolaelectric'] },
  { id: 'bedc', name: 'Benin Electric (BEDC)', aliases: ['bedc', 'benin', 'benin-electric', 'beninelectric'] },
  { id: 'aba', name: 'Aba Power (APLE)', aliases: ['aba', 'aple', 'abapower', 'aba-electric'] },
];

export function normalizeElectricityDisco(raw?: string | null): VtuElectricityDisco | null {
  const c = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!c) return null;
  const compact = c.replace(/-/g, '');
  for (const d of NIGERIAN_DISCOS) {
    if (d.id === compact || d.aliases.includes(c) || d.aliases.includes(compact)) {
      return d.id;
    }
  }
  return null;
}

export function normalizeCableProvider(raw?: string | null): VtuCableProvider | null {
  const c = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (c === 'dstv' || c === 'multichoice') return 'dstv';
  if (c === 'gotv') return 'gotv';
  if (c === 'startimes' || c === 'startime') return 'startimes';
  if (c === 'showmax') return 'showmax';
  return null;
}

export function normalizeBettingProvider(raw?: string | null): VtuBettingProvider | null {
  const c = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (c === 'bet9ja' || c === 'betnaija') return 'bet9ja';
  if (c === 'sportybet' || c === 'sporty') return 'sportybet';
  if (c === '1xbet' || c === 'onexbet') return '1xbet';
  if (c === 'betking') return 'betking';
  if (c === 'betway') return 'betway';
  if (c === 'msport') return 'msport';
  if (c === 'nairabet') return 'nairabet';
  if (c === 'bangbet') return 'bangbet';
  if (c === 'merrybet') return 'merrybet';
  return null;
}

function parseDataSizeMb(text: string): number | null {
  const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*(gb|mb|tb)\b/i);
  if (!m) return null;
  const num = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  if (!Number.isFinite(num) || num <= 0) return null;
  if (unit === 'tb') return Math.round(num * 1024 * 1024);
  if (unit === 'gb') return Math.round(num * 1024);
  return Math.round(num);
}

/**
 * Deterministically matches a user's natural data plan request (e.g. "1gb sme", "2gb monthly", "500mb")
 * against a live VTU.ng catalog array — never hallucinates a plan code.
 */
export function matchCatalogPlan(
  plans: readonly VtuCatalogPlan[],
  query: string
): VtuCatalogPlan | null {
  const clean = String(query || '').trim().toLowerCase();
  if (!clean || plans.length === 0) return null;

  // 1. Exact code match
  const exactCode = plans.find((p) => p.code.toLowerCase() === clean);
  if (exactCode) return exactCode;

  // 2. Exact name match
  const exactName = plans.find((p) => p.name.toLowerCase() === clean);
  if (exactName) return exactName;

  // 3. Data volume + tier deterministic scorer
  const targetMb = parseDataSizeMb(clean);
  const wantSme = /\bsme\b/.test(clean);
  const wantCg = /\b(?:cg|corporate|gifting)\b/.test(clean);
  const wantMonthly = /\b(?:month|monthly|30\s*days?)\b/.test(clean);
  const wantWeekly = /\b(?:week|weekly|7\s*days?)\b/.test(clean);
  const wantDaily = /\b(?:day|daily|1\s*day|24\s*h)\b/.test(clean);

  const scored = plans
    .map((p) => {
      const hay = `${p.code} ${p.name} ${p.tier || ''} ${p.validity || ''}`.toLowerCase();
      let score = 0;
      if (targetMb !== null) {
        const planMb = p.sizeMb ?? parseDataSizeMb(hay);
        if (planMb === targetMb) score += 100;
        else if (planMb !== null && Math.abs(planMb - targetMb) <= 50) score += 40;
        else return { plan: p, score: -1 };
      } else {
        const tokens = clean.split(/\s+/).filter((t) => t.length >= 2);
        let hits = 0;
        for (const t of tokens) {
          if (hay.includes(t)) hits += 1;
        }
        if (hits === 0) return { plan: p, score: -1 };
        score += hits * 30;
      }
      if (wantSme && /\bsme\b/.test(hay)) score += 25;
      if (wantCg && /\b(?:cg|corporate|gifting)\b/.test(hay)) score += 25;
      if (wantMonthly && /\b(?:30|month)\b/.test(hay)) score += 15;
      if (wantWeekly && /\b(?:7|week)\b/.test(hay)) score += 15;
      if (wantDaily && /\b(?:1\s*day|2\s*days?|daily)\b/.test(hay)) score += 15;
      return { plan: p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.plan.priceNgn - b.plan.priceNgn);

  return scored[0]?.plan || null;
}

const DEFAULT_CABLE_CATALOG: Record<VtuCableProvider, VtuCatalogPlan[]> = {
  dstv: [
    { code: 'dstv-padi', name: 'DStv Padi', provider: 'dstv', category: 'cable', priceNgn: 4400, validity: '30 days' },
    { code: 'dstv-yanga', name: 'DStv Yanga', provider: 'dstv', category: 'cable', priceNgn: 6000, validity: '30 days' },
    { code: 'dstv-confam', name: 'DStv Confam', provider: 'dstv', category: 'cable', priceNgn: 11000, validity: '30 days' },
    { code: 'dstv-compact', name: 'DStv Compact', provider: 'dstv', category: 'cable', priceNgn: 19000, validity: '30 days' },
    { code: 'dstv-compact-plus', name: 'DStv Compact Plus', provider: 'dstv', category: 'cable', priceNgn: 30000, validity: '30 days' },
    { code: 'dstv-premium', name: 'DStv Premium', provider: 'dstv', category: 'cable', priceNgn: 44500, validity: '30 days' },
  ],
  gotv: [
    { code: 'gotv-smallie', name: 'GOtv Smallie', provider: 'gotv', category: 'cable', priceNgn: 1900, validity: '30 days' },
    { code: 'gotv-jinja', name: 'GOtv Jinja', provider: 'gotv', category: 'cable', priceNgn: 3900, validity: '30 days' },
    { code: 'gotv-jolli', name: 'GOtv Jolli', provider: 'gotv', category: 'cable', priceNgn: 5800, validity: '30 days' },
    { code: 'gotv-max', name: 'GOtv Max', provider: 'gotv', category: 'cable', priceNgn: 8500, validity: '30 days' },
    { code: 'gotv-supa', name: 'GOtv Supa', provider: 'gotv', category: 'cable', priceNgn: 11400, validity: '30 days' },
    { code: 'gotv-supa-plus', name: 'GOtv Supa Plus', provider: 'gotv', category: 'cable', priceNgn: 16800, validity: '30 days' },
  ],
  startimes: [
    { code: 'startimes-nova', name: 'StarTimes Nova', provider: 'startimes', category: 'cable', priceNgn: 1900, validity: '30 days' },
    { code: 'startimes-basic', name: 'StarTimes Basic', provider: 'startimes', category: 'cable', priceNgn: 3700, validity: '30 days' },
    { code: 'startimes-smart', name: 'StarTimes Smart', provider: 'startimes', category: 'cable', priceNgn: 4700, validity: '30 days' },
    { code: 'startimes-classic', name: 'StarTimes Classic', provider: 'startimes', category: 'cable', priceNgn: 5500, validity: '30 days' },
    { code: 'startimes-super', name: 'StarTimes Super', provider: 'startimes', category: 'cable', priceNgn: 9000, validity: '30 days' },
  ],
  showmax: [
    { code: 'showmax-mobile', name: 'Showmax Mobile', provider: 'showmax', category: 'cable', priceNgn: 1600, validity: '30 days' },
    { code: 'showmax-full', name: 'Showmax General Entertainment', provider: 'showmax', category: 'cable', priceNgn: 3500, validity: '30 days' },
    { code: 'showmax-pl-mobile', name: 'Showmax Premier League Mobile', provider: 'showmax', category: 'cable', priceNgn: 3200, validity: '30 days' },
  ],
};

const ORDERS_LEDGER_FILE = path.resolve(process.cwd(), '.iwallet-vtu-orders.json');
const MAX_STORED_ORDERS = 500;
const CATALOG_CACHE_TTL_MS = 10 * 60_000;
const VERIFY_CACHE_TTL_MS = 10 * 60_000;
const DEDUPE_WINDOW_MS = 45_000;

export class VtuNgService {
  private readonly fetchImpl: typeof fetch;
  private readonly deps: VtuNgServiceDeps;
  private readonly catalogCache = new Map<string, { fetchedAtMs: number; plans: VtuCatalogPlan[] }>();
  private readonly verifyCache = new Map<string, { fetchedAtMs: number; verified: VtuVerifiedCustomer }>();
  private readonly recentFingerprints = new Map<string, { atMs: number; orderId: string }>();
  private readonly inMemoryOrders: VtuBillOrderRecord[] = [];

  constructor(deps: VtuNgServiceDeps = {}) {
    this.deps = deps;
    this.fetchImpl = deps.fetchFn ?? fetch;
  }

  getConfigSummary() {
    const apiKey = this.deps.apiKey ?? getVtuNgApiKey();
    const env = this.deps.environment ?? getVtuNgEnvironment();
    const feeBps = this.deps.feeBps ?? getVtuNgPlatformFeeBps();
    return {
      ok: true,
      provider: 'iwallet_billpay',
      apiVersion: 'v1',
      environment: env,
      configured: Boolean(apiKey),
      webhookVerificationConfigured: Boolean(this.deps.webhookSecret ?? getVtuNgWebhookSecret()),
      platformFeeBps: feeBps,
      platformFeePct: Number((feeBps / 100).toFixed(4)),
      supportedCategories: ['airtime', 'data', 'electricity', 'cable', 'betting', 'epin'] as const,
      supportedNetworks: ['mtn', 'airtel', 'glo', '9mobile'] as const,
      supportedDiscos: NIGERIAN_DISCOS.map((d) => ({ id: d.id, name: d.name })),
      supportedCableProviders: ['dstv', 'gotv', 'startimes', 'showmax'] as const,
      supportedBettingProviders: [
        'bet9ja', 'sportybet', '1xbet', 'betking', 'betway', 'msport', 'nairabet', 'bangbet', 'merrybet',
      ] as const,
    };
  }

  private getApiKeyOrThrow(): string {
    const key = (this.deps.apiKey ?? getVtuNgApiKey()).trim();
    if (!key) {
      throw new Error(
        'BILL_PAYMENT_NOT_CONFIGURED: Utility bill payment service is currently unavailable. Please configure your billing credentials and try again.'
      );
    }
    return key;
  }

  private getBaseUrl(): string {
    const env = this.deps.environment ?? getVtuNgEnvironment();
    return (this.deps.baseUrl ?? getVtuNgApiBaseUrl(env)).replace(/\/+$/, '');
  }

  private async requestJson(params: {
    method: 'GET' | 'POST';
    paths: string[];
    body?: Record<string, unknown>;
    idempotencyKey?: string;
    timeoutMs?: number;
  }): Promise<any> {
    const apiKey = this.getApiKeyOrThrow();
    const baseUrl = this.getBaseUrl();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (params.method === 'POST') {
      headers['Idempotency-Key'] = params.idempotencyKey || crypto.randomUUID();
    }

    let lastErr: Error | null = null;
    for (let i = 0; i < params.paths.length; i += 1) {
      const p = params.paths[i]!;
      const url = `${baseUrl}${p.startsWith('/') ? p : `/${p}`}`;
      try {
        const res = await this.fetchImpl(url, {
          method: params.method,
          headers,
          ...(params.method === 'POST' ? { body: JSON.stringify(params.body || {}) } : {}),
          signal: AbortSignal.timeout(params.timeoutMs ?? 15_000),
        });
        const text = await res.text();
        let json: any = null;
        try {
          json = text ? JSON.parse(text) : {};
        } catch {
          json = { message: text };
        }
        // If first candidate path returned 404 and we have a fallback alias path, try next path
        if (res.status === 404 && i < params.paths.length - 1) {
          continue;
        }
        if (!res.ok || json?.status === false || json?.status === 'error' || json?.status === 'failed') {
          const msg =
            json?.message || json?.error || `Bill payment request failed (HTTP ${res.status})`;
          throw new Error(String(msg));
        }
        return json;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (i === params.paths.length - 1) throw lastErr;
      }
    }
    throw lastErr || new Error('Bill payment request failed.');
  }

  private async resolveLiveNgnPerUsd(): Promise<number> {
    if (this.deps.ngnPerUsdFn) {
      try {
        const v = await this.deps.ngnPerUsdFn();
        if (Number.isFinite(v) && v > 100) return v;
      } catch {
        // fallback below
      }
    }
    if (!process.env.NODE_TEST_CONTEXT) {
      try {
        const quote = await linqOnrampServiceSingleton.getOnrampRate('sui').catch(() => null);
        const r = Number(quote?.ngnPerUsd ?? NaN);
        if (Number.isFinite(r) && r > 100) return r;
      } catch {
        // fallback below
      }
    }
    return getVtuNgNgnPerUsdFallback();
  }

  private readOrders(): VtuBillOrderRecord[] {
    if (process.env.NODE_TEST_CONTEXT) return this.inMemoryOrders;
    try {
      if (!fs.existsSync(ORDERS_LEDGER_FILE)) return [];
      const parsed = JSON.parse(fs.readFileSync(ORDERS_LEDGER_FILE, 'utf8'));
      return Array.isArray(parsed?.orders) ? (parsed.orders as VtuBillOrderRecord[]) : [];
    } catch {
      return [];
    }
  }

  private writeOrders(orders: VtuBillOrderRecord[]): void {
    if (process.env.NODE_TEST_CONTEXT) {
      this.inMemoryOrders.length = 0;
      this.inMemoryOrders.push(...orders.slice(-MAX_STORED_ORDERS));
      return;
    }
    try {
      fs.writeFileSync(
        ORDERS_LEDGER_FILE,
        JSON.stringify({ orders: orders.slice(-MAX_STORED_ORDERS) }, null, 2),
        { mode: 0o600 }
      );
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private persistOrder(order: VtuBillOrderRecord): VtuBillOrderRecord {
    const existing = this.readOrders().filter((o) => o.orderId !== order.orderId);
    existing.push(order);
    this.writeOrders(existing);
    return order;
  }

  listUserOrders(principalKey: string, limit = 20): VtuBillOrderRecord[] {
    return this.readOrders()
      .filter((o) => o.principalKey === principalKey)
      .slice(-Math.max(1, Math.min(50, limit)))
      .reverse();
  }

  findOrderByReference(ref: string): VtuBillOrderRecord | null {
    const clean = String(ref || '').trim();
    if (!clean) return null;
    return (
      this.readOrders().find(
        (o) => o.vtuReference === clean || o.orderId === clean || o.idempotencyKey === clean
      ) || null
    );
  }

  private checkDuplicateGuard(fingerprint: string): VtuBillOrderRecord | null {
    const hit = this.recentFingerprints.get(fingerprint);
    if (!hit) return null;
    if (Date.now() - hit.atMs > DEDUPE_WINDOW_MS) {
      this.recentFingerprints.delete(fingerprint);
      return null;
    }
    return this.readOrders().find((o) => o.orderId === hit.orderId) || null;
  }

  private markDuplicateFingerprint(fingerprint: string, orderId: string): void {
    this.recentFingerprints.set(fingerprint, { atMs: Date.now(), orderId });
    if (this.recentFingerprints.size > 200) {
      const oldest = this.recentFingerprints.keys().next().value;
      if (oldest) this.recentFingerprints.delete(oldest);
    }
  }

  private async computeEconomics(amountNgn: number, ref: string): Promise<{
    feePct: number;
    feeNgn: number;
    totalNgn: number;
    ngnPerUsd: number;
    equivalentUsd: number;
    feeReceipt: PlatformFeeReceipt;
  }> {
    const ngnPerUsd = await this.resolveLiveNgnPerUsd();
    const feeBps = this.deps.feeBps ?? getVtuNgPlatformFeeBps();
    const feePctOverride = Number((feeBps / 100).toFixed(4));
    const notionalUsd = Number((amountNgn / ngnPerUsd).toFixed(4));
    const calc = computePlatformFeeFloat(amountNgn, 2, {
      notionalUsd,
      service: 'bill_payment',
      feePctOverride,
    });
    const feeNgn = Number(calc.feeAmount.toFixed(2));
    const totalNgn = Number((amountNgn + feeNgn).toFixed(2));
    const equivalentUsd = Number((totalNgn / ngnPerUsd).toFixed(4));
    const feeReceipt = recordPlatformFeeEvent(
      buildPlatformFeeReceipt({
        chain: 'sui',
        service: 'bill_payment',
        asset: 'USDC',
        decimals: 6,
        grossAmount: equivalentUsd,
        notionalUsd: equivalentUsd,
        feePctOverride,
        treasuryAddress: getSuiFeeTreasuryAddress(),
        collectedOnChain: false,
        reference: ref,
      })
    );
    return {
      feePct: calc.ratePct,
      feeNgn,
      totalNgn,
      ngnPerUsd,
      equivalentUsd,
      feeReceipt,
    };
  }

  // -------------------------------------------------------------------------
  // 1. Wallet Balance & Profile
  // -------------------------------------------------------------------------
  async getWalletBalance(): Promise<{
    ok: true;
    environment: VtuNgEnvironment;
    balanceNgn: number;
    currency: string;
    email?: string | null;
  }> {
    const env = this.deps.environment ?? getVtuNgEnvironment();
    const json = await this.requestJson({
      method: 'GET',
      paths: ['/wallet/balance', '/user/profile', '/wallet'],
    });
    const data = json?.data ?? json;
    const balanceNgn = Number(data?.balance ?? data?.wallet_balance ?? 0);
    return {
      ok: true,
      environment: env,
      balanceNgn: Number.isFinite(balanceNgn) ? balanceNgn : 0,
      currency: String(data?.currency || 'NGN').toUpperCase(),
      email: data?.email ? String(data.email) : null,
    };
  }

  // -------------------------------------------------------------------------
  // 2. Cached Catalog Lookups (Data Plans, Cable Bouquets, ePIN Products)
  // -------------------------------------------------------------------------
  async listCatalog(params: {
    category: 'data' | 'cable' | 'epin' | 'electricity' | 'betting';
    provider?: string;
    search?: string;
  }): Promise<{
    ok: true;
    category: string;
    provider: string;
    cached: boolean;
    plans: VtuCatalogPlan[];
    providers?: Array<{ id: string; name: string }>;
  }> {
    if (params.category === 'electricity') {
      return {
        ok: true,
        category: 'electricity',
        provider: params.provider || 'all',
        cached: true,
        plans: [],
        providers: NIGERIAN_DISCOS.map((d) => ({ id: d.id, name: d.name })),
      };
    }
    if (params.category === 'betting') {
      const bettingList = [
        'bet9ja', 'sportybet', '1xbet', 'betking', 'betway', 'msport', 'nairabet', 'bangbet', 'merrybet',
      ].map((id) => ({ id, name: id.toUpperCase() }));
      return {
        ok: true,
        category: 'betting',
        provider: params.provider || 'all',
        cached: true,
        plans: [],
        providers: bettingList,
      };
    }

    const normProvider =
      params.category === 'data'
        ? normalizeTelecomNetwork(params.provider) || 'mtn'
        : params.category === 'cable'
          ? normalizeCableProvider(params.provider) || 'dstv'
          : String(params.provider || 'all').trim().toLowerCase();

    const cacheKey = `${params.category}:${normProvider}`;
    const cachedHit = this.catalogCache.get(cacheKey);
    let plans: VtuCatalogPlan[] = [];
    let cached = false;

    if (cachedHit && Date.now() - cachedHit.fetchedAtMs < CATALOG_CACHE_TTL_MS) {
      plans = cachedHit.plans;
      cached = true;
    } else {
      const hasKey = Boolean((this.deps.apiKey ?? getVtuNgApiKey()).trim());
      if (hasKey) {
        try {
          const paths =
            params.category === 'data'
              ? [
                  `/bills/data/plans?network=${encodeURIComponent(normProvider)}`,
                  `/data/plans?network=${encodeURIComponent(normProvider)}`,
                ]
              : params.category === 'cable'
                ? [
                    `/bills/tv/packages?provider=${encodeURIComponent(normProvider)}`,
                    `/cable/packages?provider=${encodeURIComponent(normProvider)}`,
                  ]
                : ['/bills/epins/products', '/epin/products'];
          const json = await this.requestJson({ method: 'GET', paths, timeoutMs: 10_000 });
          const rawList: any[] = Array.isArray(json?.data)
            ? json.data
            : Array.isArray(json?.plans)
              ? json.plans
              : Array.isArray(json?.products)
                ? json.products
                : Array.isArray(json)
                  ? json
                  : [];
          plans = rawList
            .map((row): VtuCatalogPlan | null => {
              const code = String(
                row?.plan_code || row?.product_code || row?.package_code || row?.variation_id || row?.code || row?.id || ''
              ).trim();
              const name = String(row?.name || row?.plan_name || row?.title || code).trim();
              const price = Number(row?.price ?? row?.amount ?? row?.selling_price ?? 0);
              if (!code || !Number.isFinite(price) || price <= 0) return null;
              return {
                code,
                name,
                provider: String(row?.network || row?.provider || normProvider).toLowerCase(),
                category: params.category as 'data' | 'cable' | 'epin',
                priceNgn: Math.round(price),
                validity: row?.validity ? String(row.validity) : null,
                sizeMb: parseDataSizeMb(name) ?? parseDataSizeMb(code),
                tier: row?.type || row?.category || null,
              };
            })
            .filter((x): x is VtuCatalogPlan => Boolean(x));
          if (plans.length > 0) {
            this.catalogCache.set(cacheKey, { fetchedAtMs: Date.now(), plans });
          }
        } catch {
          // Fall back gracefully to curated catalog for cable/epin if upstream catalog endpoint is unreachable
        }
      }

      if (plans.length === 0 && params.category === 'cable') {
        plans = DEFAULT_CABLE_CATALOG[normProvider as VtuCableProvider] || [];
      }
      if (plans.length === 0 && params.category === 'epin') {
        plans = [
          { code: 'waec', name: 'WAEC Result Checker PIN', provider: 'waec', category: 'epin', priceNgn: 3800 },
          { code: 'neco', name: 'NECO Result Token', provider: 'neco', category: 'epin', priceNgn: 1300 },
          { code: 'jamb', name: 'JAMB ePIN', provider: 'jamb', category: 'epin', priceNgn: 6200 },
        ];
      }
    }

    const q = String(params.search || '').trim().toLowerCase();
    const filtered = q
      ? plans.filter((p) => `${p.code} ${p.name} ${p.tier || ''} ${p.validity || ''}`.toLowerCase().includes(q))
      : plans;

    return {
      ok: true,
      category: params.category,
      provider: normProvider,
      cached,
      plans: filtered.slice(0, 25),
    };
  }

  // -------------------------------------------------------------------------
  // 3. Pre-Payment Customer Verification (Electricity, Cable TV, Betting)
  // -------------------------------------------------------------------------
  async verifyCustomer(params: {
    category: 'electricity' | 'cable' | 'betting';
    provider: string;
    customerId: string;
    meterType?: VtuMeterType;
    bypassCache?: boolean;
  }): Promise<VtuVerifiedCustomer> {
    const cleanId = String(params.customerId || '').trim().replace(/\s+/g, '');
    if (!cleanId) {
      throw new Error('Customer meter number, smartcard/IUC number, or betting account ID is required.');
    }

    let provider = '';
    let paths: string[] = [];
    let body: Record<string, unknown> = {};
    let meterType: VtuMeterType | null = null;

    if (params.category === 'electricity') {
      const disco = normalizeElectricityDisco(params.provider);
      if (!disco) {
        throw new Error(
          `Unknown electricity DisCo "${params.provider}". Supported: ${NIGERIAN_DISCOS.map((d) => d.id.toUpperCase()).join(', ')}.`
        );
      }
      provider = disco;
      meterType = params.meterType === 'postpaid' ? 'postpaid' : 'prepaid';
      paths = ['/bills/electricity/verify', '/electricity/verify'];
      body = { disco, meter_number: cleanId, type: meterType, meter_type: meterType };
    } else if (params.category === 'cable') {
      const cp = normalizeCableProvider(params.provider);
      if (!cp) {
        throw new Error(`Unknown cable TV provider "${params.provider}". Supported: DStv, GOtv, StarTimes, Showmax.`);
      }
      provider = cp;
      paths = ['/bills/tv/verify', '/cable/verify'];
      body = { provider: cp, smartcard_number: cleanId };
    } else {
      const bp = normalizeBettingProvider(params.provider);
      if (!bp) {
        throw new Error(
          `Unknown betting provider "${params.provider}". Supported: Bet9ja, SportyBet, 1xBet, BetKing, Betway, MSport, NairaBet.`
        );
      }
      provider = bp;
      paths = ['/bills/betting/verify', '/betting/verify'];
      body = { provider: bp, customer_id: cleanId };
    }

    const cacheKey = `${params.category}:${provider}:${cleanId}:${meterType || ''}`;
    const hit = !params.bypassCache ? this.verifyCache.get(cacheKey) : undefined;
    if (hit && Date.now() - hit.fetchedAtMs < VERIFY_CACHE_TTL_MS) {
      return hit.verified;
    }

    const json = await this.requestJson({ method: 'POST', paths, body });
    const data = json?.data ?? json;
    const customerName = String(
      data?.customer_name || data?.customerName || data?.name || data?.account_name || ''
    ).trim();
    if (!customerName) {
      throw new Error(`Could not verify ${provider.toUpperCase()} account "${cleanId}". Check the number and try again.`);
    }

    const verified: VtuVerifiedCustomer = {
      category: params.category,
      provider,
      customerId: cleanId,
      meterType,
      customerName,
      address: data?.address ? String(data.address) : null,
      minimumAmountNgn: Number.isFinite(Number(data?.minimum_amount ?? data?.min_amount))
        ? Number(data?.minimum_amount ?? data?.min_amount)
        : null,
      currentBouquet: data?.current_bouquet || data?.package ? String(data?.current_bouquet || data?.package) : null,
      verifiedAt: new Date().toISOString(),
      raw: data,
    };
    this.verifyCache.set(cacheKey, { fetchedAtMs: Date.now(), verified });
    return verified;
  }

  // -------------------------------------------------------------------------
  // 4. Purchase Airtime (Instant VTU, Auto-Carrier Prefix Inference)
  // -------------------------------------------------------------------------
  async purchaseAirtime(params: {
    user: AuthUser;
    phone: string;
    amountNgn: number;
    network?: string | null;
    idempotencyKey?: string;
  }): Promise<VtuBillOrderRecord> {
    const phone = normalizeNigerianPhone(params.phone);
    if (!phone) {
      throw new Error(`Invalid Nigerian phone number "${params.phone}". Provide an 11-digit number like 08031234567.`);
    }
    const network = normalizeTelecomNetwork(params.network) || inferNigerianNetworkFromPhone(phone);
    if (!network) {
      throw new Error(`Could not infer telecom network for ${phone}. Specify MTN, Airtel, Glo, or 9mobile.`);
    }
    const amountNgn = Math.round(Number(params.amountNgn));
    if (!Number.isFinite(amountNgn) || amountNgn < 50 || amountNgn > 500_000) {
      throw new Error('Airtime amount must be between ₦50 and ₦500,000.');
    }

    const principalKey = getAuthPrincipalKey(params.user);
    const fp = `airtime:${principalKey}:${network}:${phone}:${amountNgn}`;
    const dup = this.checkDuplicateGuard(fp);
    if (dup) return dup;

    const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
    const orderId = `bill-air-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const econ = await this.computeEconomics(amountNgn, orderId);

    const json = await this.requestJson({
      method: 'POST',
      paths: ['/bills/airtime', '/airtime'],
      body: { network, phone, amount: amountNgn, ref: orderId },
      idempotencyKey,
    });
    const data = json?.data ?? json;
    const vtuReference = String(data?.reference || data?.ref || data?.order_id || orderId);
    const rawStatus = String(data?.status || 'completed').toLowerCase();
    const status: VtuBillOrderRecord['status'] =
      rawStatus.includes('pend') || rawStatus.includes('process')
        ? 'pending'
        : rawStatus.includes('fail')
          ? 'failed'
          : 'completed';

    const nowIso = new Date().toISOString();
    const order = this.persistOrder({
      orderId,
      idempotencyKey,
      vtuReference,
      principalKey,
      environment: this.deps.environment ?? getVtuNgEnvironment(),
      category: 'airtime',
      provider: network.toUpperCase(),
      beneficiary: phone,
      amountNgn,
      platformFeePct: econ.feePct,
      platformFeeNgn: econ.feeNgn,
      totalNgn: econ.totalNgn,
      ngnPerUsd: econ.ngnPerUsd,
      equivalentUsd: econ.equivalentUsd,
      status,
      message: String(json?.message || `₦${amountNgn.toLocaleString('en-NG')} ${network.toUpperCase()} airtime sent to ${phone}.`),
      platformFeeReceipt: econ.feeReceipt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    this.markDuplicateFingerprint(fp, order.orderId);
    return order;
  }

  // -------------------------------------------------------------------------
  // 5. Purchase Mobile Data Bundle (Catalog-Grounded — Zero Hallucinated Codes)
  // -------------------------------------------------------------------------
  async purchaseData(params: {
    user: AuthUser;
    phone: string;
    network?: string | null;
    planCode?: string | null;
    planQuery?: string | null;
    idempotencyKey?: string;
  }): Promise<VtuBillOrderRecord> {
    const phone = normalizeNigerianPhone(params.phone);
    if (!phone) {
      throw new Error(`Invalid Nigerian phone number "${params.phone}". Provide an 11-digit number like 08031234567.`);
    }
    const network = normalizeTelecomNetwork(params.network) || inferNigerianNetworkFromPhone(phone);
    if (!network) {
      throw new Error(`Could not infer telecom network for ${phone}. Specify MTN, Airtel, Glo, or 9mobile.`);
    }

    const catalog = await this.listCatalog({ category: 'data', provider: network });
    let matchedPlan: VtuCatalogPlan | null = null;
    if (params.planCode) {
      matchedPlan =
        catalog.plans.find((p) => p.code.toLowerCase() === params.planCode!.trim().toLowerCase()) ||
        null;
    }
    if (!matchedPlan && params.planQuery) {
      matchedPlan = matchCatalogPlan(catalog.plans, params.planQuery);
    }
    const resolvedPlanCode = matchedPlan?.code || String(params.planCode || '').trim();
    if (!resolvedPlanCode) {
      const sample = catalog.plans
        .slice(0, 5)
        .map((p) => `${p.name} (₦${p.priceNgn.toLocaleString('en-NG')}, code: ${p.code})`)
        .join('; ');
      throw new Error(
        sample
          ? `Could not match data plan "${params.planQuery || ''}" on ${network.toUpperCase()}. Available plans include: ${sample}`
          : `Specify a valid ${network.toUpperCase()} data plan code (check available plans first).`
      );
    }

    const principalKey = getAuthPrincipalKey(params.user);
    const fp = `data:${principalKey}:${network}:${phone}:${resolvedPlanCode}`;
    const dup = this.checkDuplicateGuard(fp);
    if (dup) return dup;

    const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
    const orderId = `bill-dat-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const json = await this.requestJson({
      method: 'POST',
      paths: ['/bills/data', '/data'],
      body: {
        network,
        phone,
        plan_code: resolvedPlanCode,
        product_code: resolvedPlanCode,
        ref: orderId,
      },
      idempotencyKey,
    });
    const data = json?.data ?? json;
    const amountNgn = Math.round(Number(data?.amount ?? matchedPlan?.priceNgn ?? 0));
    const econ = await this.computeEconomics(Math.max(50, amountNgn), orderId);
    const vtuReference = String(data?.reference || data?.ref || data?.order_id || orderId);
    const rawStatus = String(data?.status || 'completed').toLowerCase();
    const status: VtuBillOrderRecord['status'] =
      rawStatus.includes('pend') || rawStatus.includes('process')
        ? 'pending'
        : rawStatus.includes('fail')
          ? 'failed'
          : 'completed';

    const nowIso = new Date().toISOString();
    const order = this.persistOrder({
      orderId,
      idempotencyKey,
      vtuReference,
      principalKey,
      environment: this.deps.environment ?? getVtuNgEnvironment(),
      category: 'data',
      provider: network.toUpperCase(),
      beneficiary: phone,
      planCode: resolvedPlanCode,
      planName: matchedPlan?.name || String(data?.plan_name || resolvedPlanCode),
      amountNgn,
      platformFeePct: econ.feePct,
      platformFeeNgn: econ.feeNgn,
      totalNgn: econ.totalNgn,
      ngnPerUsd: econ.ngnPerUsd,
      equivalentUsd: econ.equivalentUsd,
      status,
      message: String(
        json?.message || `${matchedPlan?.name || resolvedPlanCode} data sent to ${phone}.`
      ),
      platformFeeReceipt: econ.feeReceipt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    this.markDuplicateFingerprint(fp, order.orderId);
    return order;
  }

  // -------------------------------------------------------------------------
  // 6. Pay Electricity Bill (Mandatory Meter Verification + Token Retrieval)
  // -------------------------------------------------------------------------
  async purchaseElectricity(params: {
    user: AuthUser;
    disco: string;
    meterNumber: string;
    meterType?: VtuMeterType;
    amountNgn: number;
    phone?: string | null;
    idempotencyKey?: string;
  }): Promise<VtuBillOrderRecord> {
    const disco = normalizeElectricityDisco(params.disco);
    if (!disco) {
      throw new Error(
        `Unknown DisCo "${params.disco}". Supported: ${NIGERIAN_DISCOS.map((d) => d.id.toUpperCase()).join(', ')}.`
      );
    }
    const meterNumber = String(params.meterNumber || '').trim().replace(/\s+/g, '');
    if (!/^\d{6,16}$/.test(meterNumber)) {
      throw new Error(`Invalid electricity meter number "${params.meterNumber}".`);
    }
    const meterType: VtuMeterType = params.meterType === 'postpaid' ? 'postpaid' : 'prepaid';
    const amountNgn = Math.round(Number(params.amountNgn));
    if (!Number.isFinite(amountNgn) || amountNgn < 500 || amountNgn > 1_000_000) {
      throw new Error('Electricity payment amount must be between ₦500 and ₦1,000,000.');
    }

    // Mandatory pre-payment meter verification (uses 10-min cache if already verified!)
    const verified = await this.verifyCustomer({
      category: 'electricity',
      provider: disco,
      customerId: meterNumber,
      meterType,
    });
    if (verified.minimumAmountNgn && amountNgn < verified.minimumAmountNgn) {
      throw new Error(
        `${disco.toUpperCase()} requires a minimum purchase of ₦${verified.minimumAmountNgn.toLocaleString('en-NG')} for meter ${meterNumber} (${verified.customerName}).`
      );
    }

    const principalKey = getAuthPrincipalKey(params.user);
    const fp = `electricity:${principalKey}:${disco}:${meterNumber}:${meterType}:${amountNgn}`;
    const dup = this.checkDuplicateGuard(fp);
    if (dup) return dup;

    const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
    const orderId = `bill-pwr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const econ = await this.computeEconomics(amountNgn, orderId);
    const normPhone = params.phone ? normalizeNigerianPhone(params.phone) : null;

    const json = await this.requestJson({
      method: 'POST',
      paths: ['/bills/electricity', '/electricity'],
      body: {
        disco,
        meter_number: meterNumber,
        type: meterType,
        meter_type: meterType,
        amount: amountNgn,
        ...(normPhone ? { phone: normPhone } : {}),
        ref: orderId,
      },
      idempotencyKey,
    });
    const data = json?.data ?? json;
    const vtuReference = String(data?.reference || data?.ref || data?.order_id || orderId);
    let token = data?.token || data?.electricity_token || data?.purchased_code || null;
    let units = data?.units ? String(data.units) : null;
    const rawStatus = String(data?.status || 'completed').toLowerCase();
    const status: VtuBillOrderRecord['status'] =
      rawStatus.includes('pend') || rawStatus.includes('process')
        ? 'pending'
        : rawStatus.includes('fail')
          ? 'failed'
          : 'completed';

    // Per VTU.ng security design, sensitive prepaid tokens may only be returned via transaction fetch
    if (meterType === 'prepaid' && !token && status === 'completed') {
      const detail = await this.fetchUpstreamTransactionDetail(vtuReference).catch(() => null);
      if (detail?.token) token = detail.token;
      if (detail?.units) units = detail.units;
    }

    const nowIso = new Date().toISOString();
    const order = this.persistOrder({
      orderId,
      idempotencyKey,
      vtuReference,
      principalKey,
      environment: this.deps.environment ?? getVtuNgEnvironment(),
      category: 'electricity',
      provider: disco.toUpperCase(),
      beneficiary: meterNumber,
      customerName: verified.customerName,
      meterType,
      amountNgn,
      platformFeePct: econ.feePct,
      platformFeeNgn: econ.feeNgn,
      totalNgn: econ.totalNgn,
      ngnPerUsd: econ.ngnPerUsd,
      equivalentUsd: econ.equivalentUsd,
      status,
      token: token ? String(token) : null,
      units,
      message: token
        ? `${disco.toUpperCase()} ${meterType} token for ${verified.customerName} (${meterNumber}): ${token}`
        : String(json?.message || `₦${amountNgn.toLocaleString('en-NG')} ${disco.toUpperCase()} electricity payment submitted for ${verified.customerName}.`),
      platformFeeReceipt: econ.feeReceipt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    this.markDuplicateFingerprint(fp, order.orderId);
    return order;
  }

  // -------------------------------------------------------------------------
  // 7. Cable TV Subscription (Mandatory Smartcard/IUC Verification)
  // -------------------------------------------------------------------------
  async purchaseCableTv(params: {
    user: AuthUser;
    provider: string;
    smartcardNumber: string;
    packageCode?: string | null;
    packageQuery?: string | null;
    phone?: string | null;
    idempotencyKey?: string;
  }): Promise<VtuBillOrderRecord> {
    const provider = normalizeCableProvider(params.provider);
    if (!provider) {
      throw new Error(`Unknown cable TV provider "${params.provider}". Supported: DStv, GOtv, StarTimes, Showmax.`);
    }
    const smartcardNumber = String(params.smartcardNumber || '').trim().replace(/\s+/g, '');
    if (!/^\d{6,16}$/.test(smartcardNumber)) {
      throw new Error(`Invalid smartcard / IUC number "${params.smartcardNumber}".`);
    }

    const [verified, catalog] = await Promise.all([
      this.verifyCustomer({ category: 'cable', provider, customerId: smartcardNumber }),
      this.listCatalog({ category: 'cable', provider }),
    ]);

    const matched =
      (params.packageCode
        ? catalog.plans.find((p) => p.code.toLowerCase() === params.packageCode!.trim().toLowerCase())
        : null) ||
      (params.packageQuery ? matchCatalogPlan(catalog.plans, params.packageQuery) : null);

    const resolvedPackageCode = matched?.code || String(params.packageCode || '').trim();
    if (!resolvedPackageCode) {
      const sample = catalog.plans.slice(0, 5).map((p) => `${p.name} (₦${p.priceNgn.toLocaleString('en-NG')})`).join(', ');
      throw new Error(`Specify a valid ${provider.toUpperCase()} package (${sample}).`);
    }

    const principalKey = getAuthPrincipalKey(params.user);
    const fp = `cable:${principalKey}:${provider}:${smartcardNumber}:${resolvedPackageCode}`;
    const dup = this.checkDuplicateGuard(fp);
    if (dup) return dup;

    const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
    const orderId = `bill-tv-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const normPhone = params.phone ? normalizeNigerianPhone(params.phone) : null;

    const json = await this.requestJson({
      method: 'POST',
      paths: ['/bills/tv', '/cable'],
      body: {
        provider,
        smartcard_number: smartcardNumber,
        package_code: resolvedPackageCode,
        ...(normPhone ? { phone: normPhone } : {}),
        ref: orderId,
      },
      idempotencyKey,
    });
    const data = json?.data ?? json;
    const amountNgn = Math.round(Number(data?.amount ?? matched?.priceNgn ?? 0));
    const econ = await this.computeEconomics(Math.max(100, amountNgn), orderId);
    const vtuReference = String(data?.reference || data?.ref || data?.order_id || orderId);
    const rawStatus = String(data?.status || 'completed').toLowerCase();
    const status: VtuBillOrderRecord['status'] =
      rawStatus.includes('pend') || rawStatus.includes('process')
        ? 'pending'
        : rawStatus.includes('fail')
          ? 'failed'
          : 'completed';

    const nowIso = new Date().toISOString();
    const order = this.persistOrder({
      orderId,
      idempotencyKey,
      vtuReference,
      principalKey,
      environment: this.deps.environment ?? getVtuNgEnvironment(),
      category: 'cable',
      provider: provider.toUpperCase(),
      beneficiary: smartcardNumber,
      customerName: verified.customerName,
      planCode: resolvedPackageCode,
      planName: matched?.name || resolvedPackageCode,
      amountNgn,
      platformFeePct: econ.feePct,
      platformFeeNgn: econ.feeNgn,
      totalNgn: econ.totalNgn,
      ngnPerUsd: econ.ngnPerUsd,
      equivalentUsd: econ.equivalentUsd,
      status,
      message: String(
        json?.message || `${matched?.name || resolvedPackageCode} renewed for ${verified.customerName} (${smartcardNumber}).`
      ),
      platformFeeReceipt: econ.feeReceipt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    this.markDuplicateFingerprint(fp, order.orderId);
    return order;
  }

  // -------------------------------------------------------------------------
  // 8. Betting Wallet Funding (Mandatory Betting Account Verification)
  // -------------------------------------------------------------------------
  async fundBettingWallet(params: {
    user: AuthUser;
    provider: string;
    customerId: string;
    amountNgn: number;
    phone?: string | null;
    idempotencyKey?: string;
  }): Promise<VtuBillOrderRecord> {
    const provider = normalizeBettingProvider(params.provider);
    if (!provider) {
      throw new Error(
        `Unknown betting provider "${params.provider}". Supported: Bet9ja, SportyBet, 1xBet, BetKing, Betway, MSport, NairaBet.`
      );
    }
    const customerId = String(params.customerId || '').trim();
    if (!customerId) throw new Error('Betting customer ID / username is required.');
    const amountNgn = Math.round(Number(params.amountNgn));
    if (!Number.isFinite(amountNgn) || amountNgn < 100 || amountNgn > 500_000) {
      throw new Error('Betting wallet funding amount must be between ₦100 and ₦500,000.');
    }

    const verified = await this.verifyCustomer({ category: 'betting', provider, customerId });
    const principalKey = getAuthPrincipalKey(params.user);
    const fp = `betting:${principalKey}:${provider}:${customerId}:${amountNgn}`;
    const dup = this.checkDuplicateGuard(fp);
    if (dup) return dup;

    const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
    const orderId = `bill-bet-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const econ = await this.computeEconomics(amountNgn, orderId);
    const normPhone = params.phone ? normalizeNigerianPhone(params.phone) : null;

    const json = await this.requestJson({
      method: 'POST',
      paths: ['/bills/betting', '/betting'],
      body: {
        provider,
        customer_id: customerId,
        amount: amountNgn,
        ...(normPhone ? { phone: normPhone } : {}),
        ref: orderId,
      },
      idempotencyKey,
    });
    const data = json?.data ?? json;
    const vtuReference = String(data?.reference || data?.ref || data?.order_id || orderId);
    const rawStatus = String(data?.status || 'completed').toLowerCase();
    const status: VtuBillOrderRecord['status'] =
      rawStatus.includes('pend') || rawStatus.includes('process')
        ? 'pending'
        : rawStatus.includes('fail')
          ? 'failed'
          : 'completed';

    const nowIso = new Date().toISOString();
    const order = this.persistOrder({
      orderId,
      idempotencyKey,
      vtuReference,
      principalKey,
      environment: this.deps.environment ?? getVtuNgEnvironment(),
      category: 'betting',
      provider: provider.toUpperCase(),
      beneficiary: customerId,
      customerName: verified.customerName,
      amountNgn,
      platformFeePct: econ.feePct,
      platformFeeNgn: econ.feeNgn,
      totalNgn: econ.totalNgn,
      ngnPerUsd: econ.ngnPerUsd,
      equivalentUsd: econ.equivalentUsd,
      status,
      message: String(
        json?.message || `₦${amountNgn.toLocaleString('en-NG')} funded into ${provider.toUpperCase()} account ${verified.customerName} (${customerId}).`
      ),
      platformFeeReceipt: econ.feeReceipt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    this.markDuplicateFingerprint(fp, order.orderId);
    return order;
  }

  // -------------------------------------------------------------------------
  // 9. ePINs (WAEC / NECO / JAMB / Recharge Card Printing)
  // -------------------------------------------------------------------------
  async purchaseEpins(params: {
    user: AuthUser;
    service: string;
    quantity?: number;
    denomination?: number;
    phone?: string | null;
    idempotencyKey?: string;
  }): Promise<VtuBillOrderRecord> {
    const service = String(params.service || '').trim().toLowerCase();
    if (!service) throw new Error('Specify an ePIN service (e.g. waec, neco, jamb, or mtn/airtel/glo recharge pin).');
    const quantity = Math.max(1, Math.min(20, Math.trunc(Number(params.quantity || 1))));
    const principalKey = getAuthPrincipalKey(params.user);
    const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
    const orderId = `bill-pin-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const normPhone = params.phone ? normalizeNigerianPhone(params.phone) : null;

    const json = await this.requestJson({
      method: 'POST',
      paths: ['/bills/epins', '/epin'],
      body: {
        service,
        network: normalizeTelecomNetwork(service) || undefined,
        quantity,
        ...(params.denomination ? { denomination: Math.round(params.denomination) } : {}),
        ...(normPhone ? { phone: normPhone } : {}),
        ref: orderId,
      },
      idempotencyKey,
    });
    const data = json?.data ?? json;
    const vtuReference = String(data?.reference || data?.ref || data?.order_id || orderId);
    let pins: Array<{ pin: string; serial?: string }> = Array.isArray(data?.pins)
      ? data.pins.map((p: any) => ({
          pin: String(p?.pin || p?.code || p),
          ...(p?.serial ? { serial: String(p.serial) } : {}),
        }))
      : data?.pin
        ? [{ pin: String(data.pin), ...(data?.serial ? { serial: String(data.serial) } : {}) }]
        : [];

    if (pins.length === 0) {
      const detail = await this.fetchUpstreamTransactionDetail(vtuReference).catch(() => null);
      if (detail?.pins?.length) pins = detail.pins;
    }

    const amountNgn = Math.round(
      Number(data?.amount ?? (params.denomination ? params.denomination * quantity : 1000 * quantity))
    );
    const econ = await this.computeEconomics(Math.max(100, amountNgn), orderId);
    const nowIso = new Date().toISOString();
    return this.persistOrder({
      orderId,
      idempotencyKey,
      vtuReference,
      principalKey,
      environment: this.deps.environment ?? getVtuNgEnvironment(),
      category: 'epin',
      provider: service.toUpperCase(),
      beneficiary: normPhone || service.toUpperCase(),
      quantity,
      amountNgn,
      platformFeePct: econ.feePct,
      platformFeeNgn: econ.feeNgn,
      totalNgn: econ.totalNgn,
      ngnPerUsd: econ.ngnPerUsd,
      equivalentUsd: econ.equivalentUsd,
      status: 'completed',
      pins,
      message:
        pins.length > 0
          ? `Issued ${pins.length} ${service.toUpperCase()} ePIN(s): ${pins.map((p) => p.pin).join(', ')}`
          : String(json?.message || `Purchased ${quantity} ${service.toUpperCase()} ePIN(s).`),
      platformFeeReceipt: econ.feeReceipt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  // -------------------------------------------------------------------------
  // 10. Transaction Requery & Secure Token Retrieval
  // -------------------------------------------------------------------------
  private async fetchUpstreamTransactionDetail(reference: string): Promise<{
    status: VtuBillOrderRecord['status'];
    token?: string | null;
    units?: string | null;
    pins?: Array<{ pin: string; serial?: string }>;
    raw?: Record<string, any>;
  }> {
    const json = await this.requestJson({
      method: 'GET',
      paths: [
        `/bills/transactions/${encodeURIComponent(reference)}`,
        `/transactions/${encodeURIComponent(reference)}`,
      ],
    });
    const data = json?.data ?? json;
    const rawStatus = String(data?.status || 'completed').toLowerCase();
    const status: VtuBillOrderRecord['status'] =
      rawStatus.includes('refund')
        ? 'refunded'
        : rawStatus.includes('fail')
          ? 'failed'
          : rawStatus.includes('pend') || rawStatus.includes('process')
            ? 'pending'
            : 'completed';
    const token = data?.token || data?.electricity_token || data?.purchased_code || null;
    const units = data?.units ? String(data.units) : null;
    const pins: Array<{ pin: string; serial?: string }> = Array.isArray(data?.pins)
      ? data.pins.map((p: any) => ({
          pin: String(p?.pin || p?.code || p),
          ...(p?.serial ? { serial: String(p.serial) } : {}),
        }))
      : [];
    return { status, token: token ? String(token) : null, units, pins, raw: data };
  }

  async requeryTransaction(reference: string): Promise<{
    ok: true;
    reference: string;
    status: VtuBillOrderRecord['status'];
    token?: string | null;
    units?: string | null;
    pins?: Array<{ pin: string; serial?: string }>;
    order: VtuBillOrderRecord | null;
  }> {
    const cleanRef = String(reference || '').trim();
    if (!cleanRef) throw new Error('Transaction reference is required.');
    const existing = this.findOrderByReference(cleanRef);
    const upstreamRef = existing?.vtuReference || cleanRef;
    const detail = await this.fetchUpstreamTransactionDetail(upstreamRef);

    let updated: VtuBillOrderRecord | null = existing;
    if (existing) {
      updated = this.persistOrder({
        ...existing,
        status: detail.status,
        ...(detail.token ? { token: detail.token } : {}),
        ...(detail.units ? { units: detail.units } : {}),
        ...(detail.pins?.length ? { pins: detail.pins } : {}),
        updatedAt: new Date().toISOString(),
      });
    }
    return {
      ok: true,
      reference: upstreamRef,
      status: detail.status,
      token: detail.token ?? updated?.token ?? null,
      units: detail.units ?? updated?.units ?? null,
      pins: detail.pins?.length ? detail.pins : updated?.pins,
      order: updated,
    };
  }

  // -------------------------------------------------------------------------
  // 11. HMAC-SHA256 Webhook Verification & Reconciliation
  // -------------------------------------------------------------------------
  verifyWebhookSignature(rawBody: string | Buffer, signatureHeader?: string | null): boolean {
    const secret = (this.deps.webhookSecret ?? getVtuNgWebhookSecret()).trim();
    if (!secret) return false;
    const provided = String(signatureHeader || '').trim().replace(/^sha256=/i, '');
    if (!provided || !/^[0-9a-fA-F]{64}$/.test(provided)) return false;
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    try {
      return crypto.timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
    } catch {
      return false;
    }
  }

  async handleWebhookEvent(params: {
    rawBody: string | Buffer;
    payload: Record<string, any>;
    signatureHeader?: string | null;
  }): Promise<{ ok: true; updated: boolean; reference: string | null; status: string }> {
    const secret = (this.deps.webhookSecret ?? getVtuNgWebhookSecret()).trim();
    if (secret && !this.verifyWebhookSignature(params.rawBody, params.signatureHeader)) {
      throw new Error('INVALID_VTU_WEBHOOK_SIGNATURE');
    }

    const event = String(params.payload?.event || '').toLowerCase();
    const data = params.payload?.data ?? params.payload;
    const ref = String(data?.reference || data?.ref || data?.order_id || '').trim() || null;
    if (!ref) return { ok: true, updated: false, reference: null, status: 'ignored' };

    const existing = this.findOrderByReference(ref);
    if (!existing) return { ok: true, updated: false, reference: ref, status: 'unknown_order' };

    const rawStatus = String(data?.status || event).toLowerCase();
    const nextStatus: VtuBillOrderRecord['status'] =
      rawStatus.includes('refund')
        ? 'refunded'
        : rawStatus.includes('fail')
          ? 'failed'
          : rawStatus.includes('succ') || rawStatus.includes('comp')
            ? 'completed'
            : existing.status;

    let token = existing.token || null;
    let units = existing.units || null;
    let pins = existing.pins;
    // Fetch sensitive prepaid tokens/ePINs via authenticated API when webhook confirms completion
    if (
      nextStatus === 'completed' &&
      ((existing.category === 'electricity' && !token) || (existing.category === 'epin' && !pins?.length))
    ) {
      const detail = await this.fetchUpstreamTransactionDetail(existing.vtuReference).catch(() => null);
      if (detail?.token) token = detail.token;
      if (detail?.units) units = detail.units;
      if (detail?.pins?.length) pins = detail.pins;
    }

    this.persistOrder({
      ...existing,
      status: nextStatus,
      ...(token ? { token } : {}),
      ...(units ? { units } : {}),
      ...(pins?.length ? { pins } : {}),
      updatedAt: new Date().toISOString(),
    });
    return { ok: true, updated: true, reference: ref, status: nextStatus };
  }
}

export const vtuNgServiceSingleton = new VtuNgService();
