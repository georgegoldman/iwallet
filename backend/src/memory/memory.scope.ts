import crypto from 'node:crypto';
import { getAuthPrincipalKey, type AuthUser } from '../auth/user-context.js';
import { getLatestIWalletAgentForUser } from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  FACT_CATEGORIES,
  SEMANTIC_MEMORY_TYPES,
  type AgentMemoryScope,
  type FactCategory,
  type SemanticMemoryType,
} from './memory.types.js';

const SECRET_PATTERNS: RegExp[] = [
  /\bsuiprivkey1[0-9a-z]{40,}\b/i,
  /\bsk-(?:or-v1-|proj-|[a-zA-Z0-9]{20,})[a-zA-Z0-9_-]*\b/,
  /\bsb_secret_[a-zA-Z0-9_-]{16,}\b/,
  /\beyJ[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}\b/,
  /\b(?:zk_secret|zkSecret|ephemeral_secret_key|passphrase|mnemonic|seed\s+phrase)\s*[:=]\s*\S+/i,
  /\biwallet-zk-backup-v1\b/i,
  /\biwallet-zk-secret-v1\b/i,
  /\biwallet-secret-v1:/i,
  // Discord webhook URLs and Telegram Bot API tokens must never persist in agent memory
  /https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{16,}/i,
  /\b\d{6,14}:[A-Za-z0-9_-]{25,64}\b/,
  // 12+ lowercase BIP-39-like words sequence heuristic when labeled as seed/recovery
  /\b(?:seed|mnemonic|recovery)\b[\s\S]{0,30}(?:\b[a-z]{3,10}\s+){11}[a-z]{3,10}\b/i,
];

/**
 * Returns true if candidate text contains secret/credential material that must NEVER
 * be embedded or persisted into SQL facts or pgvector semantic memory.
 */
export function containsSensitiveSecretMaterial(text: string): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  return SECRET_PATTERNS.some((re) => re.test(clean));
}

/**
 * Normalizes and validates memory text, throwing if secret material is detected.
 */
export function assertSafeMemoryText(text: string, fieldName = 'memory'): string {
  const clean = String(text || '')
    .replace(/\u0000/g, '')
    .trim();
  if (!clean) {
    throw new Error(`${fieldName} cannot be empty.`);
  }
  if (containsSensitiveSecretMaterial(clean)) {
    throw new Error(
      `MEMORY_SECRET_BLOCKED: Refusing to store sensitive key, passphrase, token, or ZK secret material in ${fieldName}.`
    );
  }
  return clean;
}

export function normalizeFactCategory(raw?: string | null): FactCategory {
  const clean = String(raw || 'general')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if ((FACT_CATEGORIES as readonly string[]).includes(clean)) {
    return clean as FactCategory;
  }
  if (clean === 'alias' || clean === 'person' || clean === 'relationship' || clean === 'recipient') {
    return 'contact';
  }
  if (clean === 'rule' || clean === 'trading' || clean === 'strategy' || clean === 'risk') {
    return 'trading_rule';
  }
  if (clean === 'pref' || clean === 'setting' || clean === 'style') {
    return 'preference';
  }
  if (clean === 'object' || clean === 'pool' || clean === 'token') {
    return 'bookmark';
  }
  return 'general';
}

export function normalizeSemanticMemoryType(raw?: string | null): SemanticMemoryType {
  const clean = String(raw || 'episodic')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if ((SEMANTIC_MEMORY_TYPES as readonly string[]).includes(clean)) {
    return clean as SemanticMemoryType;
  }
  if (clean === 'goal' || clean === 'trading' || clean === 'thesis') return 'strategy';
  if (clean === 'contact' || clean === 'person') return 'relationship';
  return 'episodic';
}

/**
 * Produces a deterministic lowercase `category:slug` fact key so updates to the same concept
 * atomically upsert instead of creating conflicting duplicate rows.
 */
export function normalizeFactKey(rawKey: string, category?: FactCategory): string {
  const cat = category || 'general';
  let clean = String(rawKey || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9:_.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[:_.-]+|[:_.-]+$/g, '');

  if (!clean) {
    throw new Error('factKey cannot be empty.');
  }
  if (!clean.includes(':')) {
    clean = `${cat}:${clean}`;
  }
  return clean.slice(0, 120);
}

/**
 * Deterministic SHA-256 content hash used to deduplicate semantic vector memories
 * within a single `(agentIdentityId, userKey)` scope.
 */
export function computeSemanticContentHash(content: string): string {
  const canonical = String(content || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Pure deterministic builder for `AgentMemoryScope` once DB lookups are resolved.
 * Exposed separately so unit tests can verify strict multi-tenant isolation deterministically.
 */
export function buildAgentMemoryScopeFromResolved(params: {
  user: Pick<AuthUser, 'address' | 'gmail' | 'agentId' | 'agentName' | 'kind'>;
  agentRow?: {
    identity_id?: string | null;
    user_address?: string | null;
    authorized_gmail?: string | null;
    suins_name?: string | null;
    agent_call_name?: string | null;
    agent_name?: string | null;
  } | null;
  userRecord?: {
    user_address?: string | null;
    gmail_email?: string | null;
    iwallet_identity_id?: string | null;
    iwallet_suins_name?: string | null;
    agent_call_name?: string | null;
  } | null;
}): AgentMemoryScope {
  const { user, agentRow, userRecord } = params;
  const principal = getAuthPrincipalKey(user);
  if (!principal) {
    throw new Error('Cannot resolve AgentMemoryScope for unauthenticated caller.');
  }

  const callerAddr = (user.address || '').trim().toLowerCase();
  const callerGmail = (user.gmail || '').trim().toLowerCase();
  const callerAgentId = (user.agentId || '').trim().toLowerCase();

  // Verify ownership parity before trusting `agentRow` so one user can never attach to another's agent
  let verifiedAgentId = '';
  let ownerAddr = callerAddr.startsWith('0x') ? callerAddr : '';
  let ownerGmail = callerGmail.includes('@') ? callerGmail : '';

  if (agentRow?.identity_id && agentRow.identity_id.trim().startsWith('0x')) {
    const rowId = agentRow.identity_id.trim().toLowerCase();
    const rowOwner = (agentRow.user_address || '').trim().toLowerCase();
    const rowGmail = (agentRow.authorized_gmail || '').trim().toLowerCase();

    const matchesCaller =
      (callerAgentId && callerAgentId === rowId) ||
      (ownerAddr && rowOwner === ownerAddr) ||
      (ownerGmail && rowGmail === ownerGmail);

    if (matchesCaller) {
      verifiedAgentId = rowId;
      if (!ownerAddr && rowOwner.startsWith('0x')) ownerAddr = rowOwner;
      if (!ownerGmail && rowGmail.includes('@')) ownerGmail = rowGmail;
    }
  }

  if (!verifiedAgentId && callerAgentId.startsWith('0x')) {
    verifiedAgentId = callerAgentId;
  }

  if (!verifiedAgentId && userRecord?.iwallet_identity_id?.trim().startsWith('0x')) {
    const recOwner = (userRecord.user_address || '').trim().toLowerCase();
    const recGmail = (userRecord.gmail_email || '').trim().toLowerCase();
    if ((ownerAddr && recOwner === ownerAddr) || (ownerGmail && recGmail === ownerGmail)) {
      verifiedAgentId = userRecord.iwallet_identity_id.trim().toLowerCase();
      if (!ownerAddr && recOwner.startsWith('0x')) ownerAddr = recOwner;
    }
  }

  // Canonical userKey: Passkey owner `0x...` address when bound, otherwise `gmail:<email>`, otherwise `agent-owner:<agentId>`
  const userKey = ownerAddr
    ? ownerAddr
    : ownerGmail
    ? `gmail:${ownerGmail}`
    : verifiedAgentId
    ? `agent-owner:${verifiedAgentId}`
    : principal;

  const agentIdentityId = verifiedAgentId || `unassigned:${userKey}`;
  const agentLabel =
    agentRow?.suins_name ||
    userRecord?.iwallet_suins_name ||
    agentRow?.agent_call_name ||
    userRecord?.agent_call_name ||
    user.agentName ||
    agentRow?.agent_name ||
    null;

  return {
    agentIdentityId,
    userKey,
    userAddress: ownerAddr || null,
    userGmail: ownerGmail || null,
    agentLabel,
  };
}

/**
 * Resolves the authenticated caller's strict `(agentIdentityId, userKey)` composite scope
 * from Supabase (`iwallet_user_agents` + `user_records`).
 */
export async function resolveAgentMemoryScope(user: AuthUser): Promise<AgentMemoryScope> {
  const lookupKey = (user.agentId || user.address || user.gmail || '').trim();
  const [agentRow, userRecord] = await Promise.all([
    lookupKey ? getLatestIWalletAgentForUser(lookupKey).catch(() => undefined) : Promise.resolve(undefined),
    (user.address ? getUserRecordByAddressOrEmail(user.address).catch(() => null) : Promise.resolve(null)).then(
      (r) => r || (user.gmail ? getUserRecordByAddressOrEmail(user.gmail).catch(() => null) : null)
    ),
  ]);

  return buildAgentMemoryScopeFromResolved({
    user,
    agentRow: agentRow || null,
    userRecord,
  });
}
