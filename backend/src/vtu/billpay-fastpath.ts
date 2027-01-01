import {
  inferNigerianNetworkFromPhone,
  normalizeBettingProvider,
  normalizeCableProvider,
  normalizeElectricityDisco,
  normalizeNigerianPhone,
  normalizeTelecomNetwork,
  type VtuMeterType,
} from './vtu-ng.service.js';

export type DirectVtuBillIntent =
  | {
      kind: 'wallet_balance';
      tool: 'vtu_wallet_balance';
      args: Record<string, never>;
    }
  | {
      kind: 'list_catalog';
      tool: 'vtu_list_catalog';
      args: {
        category: 'data' | 'cable' | 'epin' | 'electricity' | 'betting';
        provider?: string;
        search?: string;
      };
    }
  | {
      kind: 'verify_customer';
      tool: 'vtu_verify_customer';
      args: {
        category: 'electricity' | 'cable' | 'betting';
        provider: string;
        customerId: string;
        meterType?: VtuMeterType;
      };
    }
  | {
      kind: 'transaction_status';
      tool: 'vtu_transaction_status';
      args: { reference?: string };
    }
  | {
      kind: 'buy_airtime';
      tool: 'vtu_buy_airtime';
      args: { phone: string; amountNgn: number; network?: string };
    }
  | {
      kind: 'buy_data';
      tool: 'vtu_buy_data';
      args: { phone: string; network?: string; planQuery: string };
    }
  | {
      kind: 'pay_utility';
      tool: 'vtu_pay_utility_bill';
      args: {
        category: 'electricity' | 'cable' | 'betting' | 'epin';
        provider: string;
        customerId?: string;
        meterType?: VtuMeterType;
        amountNgn?: number;
        packageQuery?: string;
        quantity?: number;
        phone?: string;
      };
    };

function extractNgnAmount(text: string): number | null {
  const m = text.match(/(?:₦|ngn\s*|naira\s*)(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i)
    || text.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:naira|ngn)\b/i);
  if (m) {
    const base = Number(m[1]!.replace(/,/g, ''));
    if (Number.isFinite(base) && base > 0) return Math.round(m[2] ? base * 1000 : base);
  }
  const plain = text.match(
    /\b(?:buy|recharge|top\s*up|send|pay|fund|put|worth\s+of|with)\s+(?:me\s+|my\s+)?(\d[\d,]{1,6})(k)?\b/i
  );
  if (plain) {
    const base = Number(plain[1]!.replace(/,/g, ''));
    // Guard against accidentally grabbing a 10-11 digit phone/meter number
    if (Number.isFinite(base) && base >= 50 && base <= 1_000_000) {
      return Math.round(plain[2] ? base * 1000 : base);
    }
  }
  return null;
}

function extractNigerianPhone(text: string): string | null {
  const m = text.match(/(?:\+?234[\s-]?|0)[789][01]\d[\s-]?\d{3}[\s-]?\d{4}\b/);
  return m ? normalizeNigerianPhone(m[0]) : null;
}

function extractFirstMatchingProvider<T extends string>(
  text: string,
  candidates: readonly string[],
  normalizer: (raw: string) => T | null
): T | null {
  const lower = text.toLowerCase();
  for (const c of candidates) {
    if (new RegExp(`\\b${c}\\b`, 'i').test(lower)) {
      const n = normalizer(c);
      if (n) return n;
    }
  }
  return null;
}

const DISCO_TOKENS = [
  'ikedc', 'ikeja electric', 'ikeja', 'ekedc', 'eko electric', 'eko',
  'aedc', 'abuja electric', 'abuja', 'ibedc', 'ibadan electric', 'ibadan',
  'eedc', 'enugu electric', 'enugu', 'phed', 'phedc', 'port harcourt',
  'kedco', 'kano electric', 'kano', 'kaedco', 'kaduna electric', 'kaduna',
  'jed', 'jedc', 'jos electric', 'jos', 'yedc', 'yola electric', 'yola',
  'bedc', 'benin electric', 'benin', 'aba power', 'aple',
] as const;

const CABLE_TOKENS = ['dstv', 'gotv', 'startimes', 'showmax'] as const;
const BETTING_TOKENS = [
  'bet9ja', 'sportybet', '1xbet', 'betking', 'betway', 'msport', 'nairabet', 'bangbet', 'merrybet',
] as const;
const TELECOM_TOKENS = ['mtn', 'airtel', 'glo', 'globacom', '9mobile', 'etisalat'] as const;

/**
 * Zero-LLM deterministic bill-payment parser (<0.5ms) for the dedicated VTU.ng BillPay Specialist Agent.
 * Only returns a direct intent when EVERY required field is unambiguous; otherwise returns null
 * so the tightly scoped 1-2 tool BillPay LLM specialist handles clarification gracefully.
 */
export function parseDirectBillPaymentIntent(rawInput: string): DirectVtuBillIntent | null {
  const text = String(rawInput || '').trim();
  if (!text || text.length > 260) return null;
  // Never hijack scheduled recurring bills ("every month", "tomorrow") from the Scheduler agent
  if (/\b(?:every\s+(?:day|week|month)|tomorrow|next\s+(?:week|month)|remind\s+me|schedule)\b/i.test(text)) {
    return null;
  }

  // 1. VTU.ng Wallet Balance
  if (/\bvtu(?:\.ng)?\s+(?:wallet\s+)?balance\b|\bcheck\s+(?:my\s+)?vtu(?:\.ng)?\s+balance\b/i.test(text)) {
    return { kind: 'wallet_balance', tool: 'vtu_wallet_balance', args: {} };
  }

  // 2. Bill Payment Status / Requery / History
  if (
    /\b(?:status|requery|track|receipt|token\s+for|history|recent)\b/i.test(text) &&
    /\b(?:vtu|bill\s+payment|electricity|airtime|data\s+order|vtu-(?:air|dat|pwr|tv|bet|pin)-)\b/i.test(text)
  ) {
    const refMatch = text.match(/\b(vtu-(?:air|dat|pwr|tv|bet|pin)-[a-z0-9-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
    return {
      kind: 'transaction_status',
      tool: 'vtu_transaction_status',
      args: refMatch ? { reference: refMatch[1] } : {},
    };
  }

  // 3. Catalog Listing ("list mtn data plans", "show dstv packages", "list electricity discos")
  if (/\b(?:list|show|view|what(?:'s|\s+are)?|get|available|check)\b/i.test(text) && /\b(?:plans?|packages?|bouquets?|discos?|products?|prices?)\b/i.test(text)) {
    const network = extractFirstMatchingProvider(text, TELECOM_TOKENS, normalizeTelecomNetwork);
    if (/\bdata\b/i.test(text) || network) {
      return {
        kind: 'list_catalog',
        tool: 'vtu_list_catalog',
        args: { category: 'data', provider: network || 'mtn' },
      };
    }
    const cable = extractFirstMatchingProvider(text, CABLE_TOKENS, normalizeCableProvider);
    if (cable || /\bcable|tv\b/i.test(text)) {
      return {
        kind: 'list_catalog',
        tool: 'vtu_list_catalog',
        args: { category: 'cable', provider: cable || 'dstv' },
      };
    }
    if (/\b(?:disco|electric|electricity|power)\b/i.test(text)) {
      return { kind: 'list_catalog', tool: 'vtu_list_catalog', args: { category: 'electricity' } };
    }
    if (/\b(?:epin|waec|neco|jamb)\b/i.test(text)) {
      return { kind: 'list_catalog', tool: 'vtu_list_catalog', args: { category: 'epin' } };
    }
  }

  const disco = extractFirstMatchingProvider(text, DISCO_TOKENS, normalizeElectricityDisco);
  const cable = extractFirstMatchingProvider(text, CABLE_TOKENS, normalizeCableProvider);
  const betting = extractFirstMatchingProvider(text, BETTING_TOKENS, normalizeBettingProvider);
  const network = extractFirstMatchingProvider(text, TELECOM_TOKENS, normalizeTelecomNetwork);
  const phone = extractNigerianPhone(text);
  const amountNgn = extractNgnAmount(text);

  // 4. Explicit Customer Verification ("verify ikedc prepaid meter 04123456789", "check dstv smartcard 1023456789")
  const isVerifyOnly =
    /\b(?:verify|validate|check|confirm|lookup|look\s+up)\b/i.test(text) &&
    !/\b(?:pay|buy|vend|fund|renew|subscribe|top\s*up|purchase)\b/i.test(text);

  if (isVerifyOnly) {
    if (disco) {
      const meterMatch = text.match(/\b(\d{7,15})\b/);
      if (meterMatch) {
        const meterType: VtuMeterType = /\bpostpaid\b/i.test(text) ? 'postpaid' : 'prepaid';
        return {
          kind: 'verify_customer',
          tool: 'vtu_verify_customer',
          args: { category: 'electricity', provider: disco, customerId: meterMatch[1]!, meterType },
        };
      }
    }
    if (cable) {
      const iucMatch = text.match(/\b(\d{7,15})\b/);
      if (iucMatch) {
        return {
          kind: 'verify_customer',
          tool: 'vtu_verify_customer',
          args: { category: 'cable', provider: cable, customerId: iucMatch[1]! },
        };
      }
    }
    if (betting) {
      const idMatch = text.match(/(?:account|id|user(?:name)?|for|on)\s+([a-z0-9_.-]{3,32})\b/i) || text.match(/\b(\d{5,15})\b/);
      if (idMatch) {
        return {
          kind: 'verify_customer',
          tool: 'vtu_verify_customer',
          args: { category: 'betting', provider: betting, customerId: idMatch[1]! },
        };
      }
    }
  }

  // 5. Direct Data Purchase ("buy 1gb mtn data for 08031234567", "buy 2gb sme data on 08031234567")
  const dataSizeMatch = text.match(/\b(\d+(?:\.\d+)?\s*(?:gb|mb)(?:\s+(?:sme|cg|corporate|gifting|monthly|weekly|daily))?)\b/i);
  if (phone && dataSizeMatch && (/\bdata\b/i.test(text) || network)) {
    const resolvedNet = network || inferNigerianNetworkFromPhone(phone) || undefined;
    return {
      kind: 'buy_data',
      tool: 'vtu_buy_data',
      args: {
        phone,
        ...(resolvedNet ? { network: resolvedNet } : {}),
        planQuery: dataSizeMatch[1]!.trim(),
      },
    };
  }

  // 6. Direct Airtime Purchase ("buy 1000 mtn airtime for 08031234567", "recharge 08031234567 with 500")
  if (phone && amountNgn && /\b(?:airtime|recharge|credit|top\s*up)\b/i.test(text) && !/\bdata|pin|card\s+print\b/i.test(text)) {
    const resolvedNet = network || inferNigerianNetworkFromPhone(phone) || undefined;
    return {
      kind: 'buy_airtime',
      tool: 'vtu_buy_airtime',
      args: {
        phone,
        amountNgn,
        ...(resolvedNet ? { network: resolvedNet } : {}),
      },
    };
  }

  // 7. Direct Electricity Payment ("pay 5000 ikedc prepaid meter 04123456789")
  if (disco && amountNgn) {
    // Find meter number (distinct from phone number)
    const numTokens = [...text.matchAll(/\b(\d{7,15})\b/g)].map((m) => m[1]!);
    const meterNumber = numTokens.find((n) => n !== phone && (!phone || normalizeNigerianPhone(n) !== phone));
    if (meterNumber) {
      const meterType: VtuMeterType = /\bpostpaid\b/i.test(text) ? 'postpaid' : 'prepaid';
      return {
        kind: 'pay_utility',
        tool: 'vtu_pay_utility_bill',
        args: {
          category: 'electricity',
          provider: disco,
          customerId: meterNumber,
          meterType,
          amountNgn,
          ...(phone ? { phone } : {}),
        },
      };
    }
  }

  // 8. Direct Cable TV Renewal ("renew dstv compact on 1023456789", "subscribe gotv jolli 7012345678")
  if (cable) {
    const numTokens = [...text.matchAll(/\b(\d{7,15})\b/g)].map((m) => m[1]!);
    const smartcard = numTokens.find((n) => n !== phone && (!phone || normalizeNigerianPhone(n) !== phone));
    const pkgMatch = text.match(
      /\b(padi|yanga|confam|compact\s*plus|compact|premium|smallie|jinja|jolli|max|supa\s*plus|supa|nova|basic|smart|classic|super|mobile|full)\b/i
    );
    if (smartcard && pkgMatch) {
      return {
        kind: 'pay_utility',
        tool: 'vtu_pay_utility_bill',
        args: {
          category: 'cable',
          provider: cable,
          customerId: smartcard,
          packageQuery: `${cable} ${pkgMatch[1]!.trim()}`,
          ...(phone ? { phone } : {}),
        },
      };
    }
  }

  // 9. Direct Betting Wallet Funding ("fund sportybet 123456789 with 2000", "top up bet9ja 9876543 ₦5000")
  if (betting && amountNgn) {
    const numTokens = [...text.matchAll(/\b(\d{5,15})\b/g)].map((m) => m[1]!);
    const customerId = numTokens.find(
      (n) => Number(n) !== amountNgn && n !== phone && (!phone || normalizeNigerianPhone(n) !== phone)
    );
    if (customerId) {
      return {
        kind: 'pay_utility',
        tool: 'vtu_pay_utility_bill',
        args: {
          category: 'betting',
          provider: betting,
          customerId,
          amountNgn,
          ...(phone ? { phone } : {}),
        },
      };
    }
  }

  // 10. Direct Exam ePIN Purchase ("buy 1 waec pin", "buy 2 neco tokens")
  const epinMatch = text.match(/\b(waec|neco|jamb)\b/i);
  if (epinMatch && /\b(?:buy|purchase|get|generate)\b/i.test(text) && /\b(?:pins?|epins?|e-pins?|tokens?|scratch\s*cards?)\b/i.test(text)) {
    const qtyMatch = text.match(/\b(\d{1,2})\s+(?:waec|neco|jamb)\b/i);
    return {
      kind: 'pay_utility',
      tool: 'vtu_pay_utility_bill',
      args: {
        category: 'epin',
        provider: epinMatch[1]!.toLowerCase(),
        quantity: qtyMatch ? Math.max(1, Math.min(20, Number(qtyMatch[1]))) : 1,
        ...(phone ? { phone } : {}),
      },
    };
  }

  return null;
}
