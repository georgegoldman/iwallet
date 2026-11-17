import { sb } from './supabase.js';
import { phoneticSkeleton } from './user_data.js';

export const PLATFORM_PARENT = (process.env.SUINS_PARENT_DOMAIN || 'iwallet.sui').trim().toLowerCase();

export interface PlatformName {
  /** Full SuiNS name, e.g. `chinoso.iwallet.sui` */
  name: string;
  /** Leaf label, e.g. `chinoso` */
  label: string;
  address: string | null;
  /** Other spoken handles for the same account (agent names, call names, pronunciations) */
  aliases: string[];
  source: string;
}

export interface PlatformNameMatch extends PlatformName {
  /** 0..1, higher is closer */
  score: number;
  reason: 'exact' | 'phonetic' | 'alias' | 'similar';
}

const isPlatformName = (n?: string | null): n is string =>
  !!n && n.toLowerCase().endsWith(`.${PLATFORM_PARENT}`);

async function safeAll<T>(table: string, columns: string): Promise<T[]> {
  try {
    const { data, error } = await sb.from(table).select(columns);
    if (error) return [];
    return (data || []) as unknown as T[];
  } catch {
    return [];
  }
}

/** Fetches every `<label>.iwallet.sui` subdomain known to the platform registry. */
export async function listPlatformSubnames(): Promise<PlatformName[]> {
  const byName = new Map<string, PlatformName>();
  const add = (
    name: string | null | undefined,
    address: string | null | undefined,
    aliases: Array<string | null | undefined>,
    source: string
  ) => {
    if (!isPlatformName(name)) return;
    const key = name.trim().toLowerCase();
    const existing = byName.get(key);
    const cleanAliases = aliases.map((a) => a?.trim()).filter((a): a is string => !!a);
    if (existing) {
      if (!existing.address && address) existing.address = address.toLowerCase();
      for (const a of cleanAliases) if (!existing.aliases.includes(a)) existing.aliases.push(a);
      return;
    }
    byName.set(key, {
      name: key,
      label: key.slice(0, -(PLATFORM_PARENT.length + 1)),
      address: address ? address.toLowerCase() : null,
      aliases: [...new Set(cleanAliases)],
      source,
    });
  };

  for (const r of await safeAll<any>('iwallet_user_agents', 'suins_name, identity_id, user_address, agent_name, agent_call_name, agent_pronunciation')) {
    add(r.suins_name, r.identity_id, [r.agent_name, r.agent_call_name, r.agent_pronunciation], 'iwallet_user_agents');
  }
  for (const r of await safeAll<any>('user_records', 'user_address, iwallet_suins_name, iwallet_identity_id, iwallet_agent_name, agent_call_name, agent_pronunciation')) {
    add(r.iwallet_suins_name, r.iwallet_identity_id, [r.iwallet_agent_name, r.agent_call_name, r.agent_pronunciation], 'user_records');
  }
  return [...byName.values()];
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 0 : 1 - levenshtein(a, b) / max;
}

/** Strips `@`, `.sui`, `.iwallet.sui` so only the spoken label remains. */
export function extractSpokenLabel(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(new RegExp(`\\.${PLATFORM_PARENT.replace('.', '\\.')}$`), '')
    .replace(/\.sui$/, '')
    .replace(/[\s_]+/g, '-');
}

/**
 * Fuzzy-matches a spoken/typed name against every platform subdomain, tolerating
 * speech-to-text diction/intonation errors (e.g. "chinonso" vs "chinoso").
 */
export async function findPlatformNameMatches(query: string, limit = 5): Promise<PlatformNameMatch[]> {
  const label = extractSpokenLabel(query);
  if (!label) return [];
  const qSkel = phoneticSkeleton(label);
  const all = await listPlatformSubnames();
  const matches: PlatformNameMatch[] = [];

  for (const entry of all) {
    let best = 0;
    let reason: PlatformNameMatch['reason'] = 'similar';

    if (entry.label === label) {
      best = 1;
      reason = 'exact';
    } else {
      const lSkel = phoneticSkeleton(entry.label);
      if (qSkel && lSkel && qSkel === lSkel) {
        best = 0.95;
        reason = 'phonetic';
      } else {
        const plain = similarity(label, entry.label);
        const phon = qSkel && lSkel ? similarity(qSkel, lSkel) : 0;
        best = Math.max(plain, phon * 0.95);
      }
      for (const alias of entry.aliases) {
        const aLabel = extractSpokenLabel(alias);
        const aSkel = phoneticSkeleton(aLabel);
        let s = aLabel === label ? 0.97 : qSkel && aSkel && qSkel === aSkel ? 0.92 : similarity(qSkel, aSkel) * 0.9;
        if (s > best) {
          best = s;
          reason = 'alias';
        }
      }
    }
    if (best >= 0.6) matches.push({ ...entry, score: Number(best.toFixed(3)), reason });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}
