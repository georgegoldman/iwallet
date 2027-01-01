'use client';

import {
  BrowserPasskeyProvider,
  findCommonPublicKey,
  PasskeyKeypair,
  PasskeyPublicKey,
  type PasskeyProvider,
} from '@mysten/sui/keypairs/passkey';
import {
  backendFetch,
  clearBackendSession,
  ensureBackendSessionToken,
  exchangeGoogleIdTokenForSession,
  getStoredBackendSessionUser,
  hasActiveGoogleAuthSession,
  requestAppleAuthorizeUrl,
  revokeBackendSessionOnServer,
  startEmailOtpSignIn,
  storeSession,
  verifyEmailOtpSignIn,
  type EmailOtpStartResult,
} from './backendFetch';
import {
  bindLocalZkSecretToIdentityId,
  generateClientPoseidonIdentity,
  saveLocalZkSecret,
} from './zkClient';
import { normalizeBackendOrigin, parseApiJsonResponse } from './backendUrl';
import { normalizeHistoryPanelData } from './historyVoiceCommands';

const LOCAL_BACKEND_URL =
  normalizeBackendOrigin(process.env.NEXT_PUBLIC_BACKEND_URL) || 'http://localhost:3001';

/**
 * Resolves the API base URL at runtime:
 * - When NEXT_PUBLIC_BACKEND_URL is an explicit HTTPS deployment URL (e.g. Railway),
 *   call it directly from the browser to avoid serverless proxy timeouts on Vercel.
 * - Otherwise over HTTPS/non-localhost tunnels (e.g. local Cloudflare tunnel), use
 *   `window.location.origin` so Next.js fallback rewrites avoid Mixed Content errors.
 * - On `http://localhost:3000`, preserves direct calls to `:3001`.
 */
export function getBackendBaseUrl(): string {
  if (/^https:\/\//i.test(LOCAL_BACKEND_URL)) {
    return LOCAL_BACKEND_URL;
  }
  if (typeof window !== 'undefined') {
    const h = window.location.hostname;
    if (window.location.protocol === 'https:' || (h !== 'localhost' && h !== '127.0.0.1')) {
      return window.location.origin;
    }
  }
  return LOCAL_BACKEND_URL;
}
const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';
export const SUINS_PARENT_DOMAIN = (
  process.env.NEXT_PUBLIC_SUINS_PARENT_DOMAIN || 'iwallet.sui'
)
  .trim()
  .toLowerCase()
  .replace(/^\.+/, '');

/**
 * Derives the canonical SuiNS subdomain label (`[a-z0-9-]`) from a single
 * unified person-like Agent & iWallet name (e.g., `"Chinedu"` -> `"chinedu"`).
 */
export function deriveUnifiedSuiNSLabel(rawName: string): string {
  const clean = (rawName || '').trim().toLowerCase().replace(/^@/, '');
  const escapedParent = SUINS_PARENT_DOMAIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return clean
    .replace(new RegExp(`\\.${escapedParent}$`, 'i'), '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.sui$/i, '')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 62);
}

export interface ActivePolicySummary {
  budgetCapMist: string;
  budgetCapSui: number;
  amountSpentMist: string;
  amountSpentSui: number;
  remainingMist: string;
  allowRecipients: string[];
  expirationMs: number;
  isExpired: boolean;
}

export interface OnChainIWalletVerification {
  address: string;
  onChainVerified: boolean;
  objectType: string | null;
  version: number | null;
  agentName: string | null;
  owner?: string | null;
  identityHashHex: string | null;
  activePolicy: ActivePolicySummary | null;
  stagedMist?: string;
  receivingMist?: string;
  mist: string;
  sui: number;
  formattedSui: string;
}

export interface GoogleAuthSession {
  gmail: string;
  googleSub?: string | null;
  googleName?: string | null;
  googlePicture?: string | null;
  passkeyAddress?: string | null;
  passkeyPublicKey?: string | null;
  passkeyCredentialId?: string | null;
  iwalletAgentName?: string | null;
  iwalletIdentityId?: string | null;
  iwalletObjectType?: string | null;
  iwalletIdentityHashHex?: string | null;
  iwalletSuinsName?: string | null;
  iwalletSuinsNftId?: string | null;
  suinsExplorerUrl?: string | null;
  suinsTxDigest?: string | null;
  custodyMode?: 'user-machine' | 'agent-seal' | 'local-cli' | 'legacy-server' | null;
  requiresClientZkProof?: boolean;
  activePolicy?: ActivePolicySummary | null;
  onChainVerified?: boolean;
  agentCallName?: string | null;
  agentPronunciation?: string | null;
  gasStationTxDigest?: string | null;
  authMode: 'google_oauth' | 'apple_oauth' | 'email_otp';
}

const PROFILE_NAMESPACE_PREFIX = 'iwallet:profile:';
const ACTIVE_USER_SESSION_KEY = 'iwallet:active_user_id';
const TAB_PENDING_PASSKEY_KEY = 'iwallet:pending_passkey';

const STORAGE_KEYS = {
  GMAIL: 'iwallet_google_gmail',
  GOOGLE_SUB: 'iwallet_google_sub',
  GOOGLE_NAME: 'iwallet_google_name',
  GOOGLE_PICTURE: 'iwallet_google_picture',
  PASSKEY_ADDRESS: 'iwallet_passkey_address',
  PASSKEY_PUBKEY: 'iwallet_passkey_pubkey',
  PASSKEY_CRED_ID: 'iwallet_passkey_cred_id',
  IWALLET_ID: 'iwallet_identity_id',
  IWALLET_NAME: 'iwallet_agent_name',
  IWALLET_OBJECT_TYPE: 'iwallet_identity_object_type',
  IWALLET_HASH_HEX: 'iwallet_identity_hash_hex',
  IWALLET_POLICY_JSON: 'iwallet_identity_active_policy',
  IWALLET_VERIFIED: 'iwallet_identity_onchain_verified',
  IWALLET_SUINS: 'iwallet_suins_name',
  SUINS_NFT_ID: 'iwallet_suins_nft_id',
  SUINS_EXPLORER_URL: 'iwallet_suins_explorer_url',
  SUINS_TX_DIGEST: 'iwallet_suins_tx_digest',
  CUSTODY_MODE: 'iwallet_custody_mode',
  REQUIRES_CLIENT_PROOF: 'iwallet_requires_client_proof',
  AGENT_CALL_NAME: 'iwallet_agent_call_name',
  AGENT_PRONUNCIATION: 'iwallet_agent_pronunciation',
  GAS_DIGEST: 'iwallet_gas_digest',
  AUTH_MODE: 'iwallet_auth_mode',
  LEGACY_JWT: 'iwallet_google_id_token',
};

interface GoogleJwtClaims {
  email?: string;
  email_verified?: boolean;
  sub?: string;
  name?: string;
  picture?: string;
  nonce?: string;
  exp?: number;
}

function decodeGoogleIdToken(jwt: string): GoogleJwtClaims {
  const parts = jwt.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid Google ID token format');
  }
  const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as GoogleJwtClaims;
}

function normalizeProfileUserKey(rawGmail?: string | null): string | null {
  const clean = String(rawGmail || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._+-]/g, '');
  if (!clean || !clean.includes('@')) return null;
  return clean.slice(0, 120);
}

function buildNamespacedProfileKey(userKey: string): string {
  return `${PROFILE_NAMESPACE_PREFIX}${userKey}`;
}

function purgeLegacyUnscopedProfileKeys(): void {
  if (typeof window === 'undefined') return;
  try {
    Object.values(STORAGE_KEYS).forEach((k) => {
      window.localStorage.removeItem(k);
      window.sessionStorage.removeItem(k);
    });
  } catch {
    // ignore storage errors
  }
}

function readNamespacedProfile(userKey: string): Partial<GoogleAuthSession> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(buildNamespacedProfileKey(userKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GoogleAuthSession>;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeTabPendingPasskey(creds: {
  passkeyAddress: string;
  passkeyPublicKey: string;
  passkeyCredentialId: string;
  gmail?: string | null;
}): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(TAB_PENDING_PASSKEY_KEY, JSON.stringify(creds));
    const userKey = normalizeProfileUserKey(
      creds.gmail || window.sessionStorage.getItem(ACTIVE_USER_SESSION_KEY)
    );
    if (userKey) {
      const existing = readNamespacedProfile(userKey) || { gmail: userKey, authMode: 'google_oauth' as const };
      window.localStorage.setItem(
        buildNamespacedProfileKey(userKey),
        JSON.stringify({
          ...existing,
          gmail: userKey,
          passkeyAddress: creds.passkeyAddress,
          passkeyPublicKey: creds.passkeyPublicKey,
          passkeyCredentialId: creds.passkeyCredentialId,
        })
      );
    }
  } catch {
    // ignore
  }
}

function readTabPendingPasskey(expectedGmail?: string | null): {
  passkeyAddress: string | null;
  passkeyPublicKey: string | null;
  passkeyCredentialId: string | null;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(TAB_PENDING_PASSKEY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      passkeyAddress?: string;
      passkeyPublicKey?: string;
      passkeyCredentialId?: string;
      gmail?: string | null;
    };
    if (
      expectedGmail &&
      parsed.gmail &&
      parsed.gmail.trim().toLowerCase() !== expectedGmail.trim().toLowerCase()
    ) {
      return null;
    }
    return {
      passkeyAddress: parsed.passkeyAddress || null,
      passkeyPublicKey: parsed.passkeyPublicKey || null,
      passkeyCredentialId: parsed.passkeyCredentialId || null,
    };
  } catch {
    return null;
  }
}

function migrateLegacyProfileIfPresent(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    window.localStorage.removeItem(STORAGE_KEYS.LEGACY_JWT);
    window.sessionStorage.removeItem(STORAGE_KEYS.LEGACY_JWT);
    const legacyGmail = normalizeProfileUserKey(window.localStorage.getItem(STORAGE_KEYS.GMAIL));
    if (!legacyGmail) return null;

    let activePolicy: ActivePolicySummary | null = null;
    const rawPolicy = window.localStorage.getItem(STORAGE_KEYS.IWALLET_POLICY_JSON);
    if (rawPolicy) {
      try {
        activePolicy = JSON.parse(rawPolicy) as ActivePolicySummary;
      } catch {
        activePolicy = null;
      }
    }
    const verifiedRaw = window.localStorage.getItem(STORAGE_KEYS.IWALLET_VERIFIED);
    const migrated: GoogleAuthSession = {
      gmail: legacyGmail,
      googleSub: window.localStorage.getItem(STORAGE_KEYS.GOOGLE_SUB) || null,
      googleName: window.localStorage.getItem(STORAGE_KEYS.GOOGLE_NAME) || null,
      googlePicture: window.localStorage.getItem(STORAGE_KEYS.GOOGLE_PICTURE) || null,
      passkeyAddress: window.localStorage.getItem(STORAGE_KEYS.PASSKEY_ADDRESS) || null,
      passkeyPublicKey: window.localStorage.getItem(STORAGE_KEYS.PASSKEY_PUBKEY) || null,
      passkeyCredentialId: window.localStorage.getItem(STORAGE_KEYS.PASSKEY_CRED_ID) || null,
      iwalletIdentityId: window.localStorage.getItem(STORAGE_KEYS.IWALLET_ID) || null,
      iwalletAgentName: window.localStorage.getItem(STORAGE_KEYS.IWALLET_NAME) || null,
      iwalletObjectType: window.localStorage.getItem(STORAGE_KEYS.IWALLET_OBJECT_TYPE) || null,
      iwalletIdentityHashHex: window.localStorage.getItem(STORAGE_KEYS.IWALLET_HASH_HEX) || null,
      iwalletSuinsName: window.localStorage.getItem(STORAGE_KEYS.IWALLET_SUINS) || null,
      iwalletSuinsNftId: window.localStorage.getItem(STORAGE_KEYS.SUINS_NFT_ID) || null,
      suinsExplorerUrl: window.localStorage.getItem(STORAGE_KEYS.SUINS_EXPLORER_URL) || null,
      suinsTxDigest: window.localStorage.getItem(STORAGE_KEYS.SUINS_TX_DIGEST) || null,
      custodyMode:
        (window.localStorage.getItem(STORAGE_KEYS.CUSTODY_MODE) as GoogleAuthSession['custodyMode']) ||
        null,
      requiresClientZkProof: window.localStorage.getItem(STORAGE_KEYS.REQUIRES_CLIENT_PROOF) === 'true',
      activePolicy,
      onChainVerified: verifiedRaw === null ? undefined : verifiedRaw === 'true',
      agentCallName: window.localStorage.getItem(STORAGE_KEYS.AGENT_CALL_NAME) || null,
      agentPronunciation: window.localStorage.getItem(STORAGE_KEYS.AGENT_PRONUNCIATION) || null,
      gasStationTxDigest: window.localStorage.getItem(STORAGE_KEYS.GAS_DIGEST) || null,
      authMode: 'google_oauth',
    };
    window.localStorage.setItem(buildNamespacedProfileKey(legacyGmail), JSON.stringify(migrated));
    window.sessionStorage.setItem(ACTIVE_USER_SESSION_KEY, legacyGmail);
    purgeLegacyUnscopedProfileKeys();
    return legacyGmail;
  } catch {
    return null;
  }
}

export function isValidPasskeyCredential(
  params?: {
    passkeyAddress?: string | null;
    passkeyPublicKey?: string | null;
    passkeyCredentialId?: string | null;
  } | null
): boolean {
  if (!params) return false;
  const addr = (params.passkeyAddress || '').trim().toLowerCase();
  const pub = (params.passkeyPublicKey || '').trim();
  const credId = (params.passkeyCredentialId || '').trim();
  if (!/^0x[0-9a-f]{64}$/.test(addr) || !pub || !credId) return false;
  try {
    return new PasskeyPublicKey(pub).toSuiAddress().toLowerCase() === addr;
  } catch {
    return false;
  }
}

export function isGoogleOAuthClientConfigured(): boolean {
  return Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_ID.trim().length > 5);
}

const inFlightVerifyByAddress = new Map<string, Promise<OnChainIWalletVerification | null>>();

/**
 * Queries Sui Testnet GraphQL via `/api/balance` to verify directly on-chain that `identityId`
 * is a live `::prototype::IIdentityV2` Move object and read its metadata, `owner`, and SUI balance.
 * Never caches balances across calls (only coalesces simultaneous in-flight requests unless `force` is set).
 */
export async function verifyIIdentityOnChain(
  identityId: string,
  options?: { force?: boolean }
): Promise<OnChainIWalletVerification | null> {
  if (!identityId || !identityId.trim().startsWith('0x')) return null;
  const normalizedAddr = identityId.trim().toLowerCase();
  const force = Boolean(options?.force);

  if (!force) {
    const existingInFlight = inFlightVerifyByAddress.get(normalizedAddr);
    if (existingInFlight) {
      return existingInFlight;
    }
  }

  const reqPromise = (async (): Promise<OnChainIWalletVerification | null> => {
    try {
      const qs = `address=${encodeURIComponent(normalizedAddr)}${force ? '&force=1' : ''}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8_000);
      let res: Response;
      try {
        res = await fetch(`/api/balance?${qs}`, { cache: 'no-store', signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || data.error) return null;
      const parsed: OnChainIWalletVerification = {
        address: String(data.address || normalizedAddr),
        onChainVerified: Boolean(data.onChainVerified),
        objectType: data.objectType || null,
        version: typeof data.version === 'number' ? data.version : null,
        agentName: data.agentName || null,
        owner: data.owner || null,
        identityHashHex: data.identityHashHex || null,
        activePolicy: data.activePolicy || null,
        stagedMist: data.stagedMist,
        receivingMist: data.receivingMist,
        mist: String(data.mist || '0'),
        sui: Number(data.sui || 0),
        formattedSui: String(data.formattedSui || '0.00'),
      };
      return parsed;
    } catch {
      return null;
    } finally {
      inFlightVerifyByAddress.delete(normalizedAddr);
    }
  })();

  inFlightVerifyByAddress.set(normalizedAddr, reqPromise);
  return reqPromise;
}

/**
 * Reads the persisted user-namespaced Google OAuth + Passkey + `IIdentityV2` profile from
 * `iwallet:profile:<userId>`, strictly enforcing principal parity with `getStoredBackendSessionUser()`.
 * Never stores or reads raw bearer/ID tokens from `localStorage`.
 */
export function getStoredGoogleSession(): GoogleAuthSession | null {
  if (typeof window === 'undefined') return null;
  migrateLegacyProfileIfPresent();
  if (!hasActiveGoogleAuthSession()) {
    return null;
  }

  const backendUser = getStoredBackendSessionUser();
  const backendGmail = normalizeProfileUserKey(backendUser?.gmail);
  const tabActiveGmail = normalizeProfileUserKey(
    window.sessionStorage.getItem(ACTIVE_USER_SESSION_KEY)
  );

  let gmail = backendGmail || tabActiveGmail || null;
  if (!gmail) {
    // Fresh tab open while HttpOnly cookie rehydrates: pick the sole namespaced profile if unambiguous
    const discoveredKeys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(PROFILE_NAMESPACE_PREFIX)) {
        const candidate = normalizeProfileUserKey(k.slice(PROFILE_NAMESPACE_PREFIX.length));
        if (candidate) discoveredKeys.push(candidate);
      }
    }
    if (discoveredKeys.length === 1) {
      gmail = discoveredKeys[0]!;
    }
  }

  if (!gmail) return null;

  const profile = readNamespacedProfile(gmail);
  // Enforce strict principal parity if profile envelope carries a different gmail
  const safeProfile =
    profile && (!profile.gmail || normalizeProfileUserKey(profile.gmail) === gmail)
      ? profile
      : null;
  const pendingPk = readTabPendingPasskey(gmail);

  const rawIdentityId = (safeProfile?.iwalletIdentityId || backendUser?.agentId || '').trim();
  const validIdentityId =
    rawIdentityId && rawIdentityId.startsWith('0x') ? rawIdentityId.toLowerCase() : null;

  const rawPasskey = (
    safeProfile?.passkeyAddress ||
    pendingPk?.passkeyAddress ||
    (backendUser?.address && backendUser.address !== validIdentityId ? backendUser.address : '') ||
    ''
  ).trim();
  const storedPubKey = safeProfile?.passkeyPublicKey || pendingPk?.passkeyPublicKey || null;
  const storedCredId = safeProfile?.passkeyCredentialId || pendingPk?.passkeyCredentialId || null;
  const candidatePasskeyAddress =
    rawPasskey && /^0x[0-9a-f]{64}$/i.test(rawPasskey) ? rawPasskey.toLowerCase() : null;
  const passkeyVerified = isValidPasskeyCredential({
    passkeyAddress: candidatePasskeyAddress,
    passkeyPublicKey: storedPubKey,
    passkeyCredentialId: storedCredId,
  });
  const validPasskeyAddress = passkeyVerified ? candidatePasskeyAddress : null;
  const validPasskeyPublicKey = passkeyVerified ? storedPubKey : null;
  const validPasskeyCredentialId = passkeyVerified ? storedCredId : null;

  const rawSuins = safeProfile?.iwalletSuinsName || null;
  const validSuins =
    rawSuins && rawSuins.toLowerCase().endsWith(`.${SUINS_PARENT_DOMAIN}`) ? rawSuins : null;

  const activePolicy: ActivePolicySummary | null = safeProfile?.activePolicy || null;
  const onChainVerified =
    passkeyVerified && validIdentityId !== null ? safeProfile?.onChainVerified : false;
  const hasVerifiedVault = passkeyVerified && validIdentityId !== null && onChainVerified !== false;
  const scopedSuins = hasVerifiedVault ? validSuins : null;

  return {
    gmail,
    googleSub: backendUser?.sub || safeProfile?.googleSub || null,
    googleName: backendUser?.name || safeProfile?.googleName || null,
    googlePicture: backendUser?.picture || safeProfile?.googlePicture || null,
    passkeyAddress: validPasskeyAddress,
    passkeyPublicKey: validPasskeyPublicKey,
    passkeyCredentialId: validPasskeyCredentialId,
    iwalletIdentityId: hasVerifiedVault ? validIdentityId : null,
    iwalletAgentName: hasVerifiedVault
      ? safeProfile?.iwalletAgentName || backendUser?.agentName || null
      : null,
    iwalletObjectType: hasVerifiedVault ? safeProfile?.iwalletObjectType || null : null,
    iwalletIdentityHashHex: hasVerifiedVault ? safeProfile?.iwalletIdentityHashHex || null : null,
    iwalletSuinsName: scopedSuins,
    iwalletSuinsNftId: scopedSuins ? safeProfile?.iwalletSuinsNftId || null : null,
    suinsExplorerUrl: scopedSuins ? safeProfile?.suinsExplorerUrl || null : null,
    suinsTxDigest: scopedSuins ? safeProfile?.suinsTxDigest || null : null,
    custodyMode: hasVerifiedVault ? safeProfile?.custodyMode || null : null,
    requiresClientZkProof: hasVerifiedVault ? Boolean(safeProfile?.requiresClientZkProof) : false,
    activePolicy: hasVerifiedVault ? activePolicy : null,
    onChainVerified: Boolean(hasVerifiedVault && onChainVerified),
    agentCallName: hasVerifiedVault ? safeProfile?.agentCallName || null : null,
    agentPronunciation: hasVerifiedVault ? safeProfile?.agentPronunciation || null : null,
    gasStationTxDigest: scopedSuins ? safeProfile?.gasStationTxDigest || null : null,
    authMode:
      safeProfile?.authMode === 'apple_oauth'
        ? 'apple_oauth'
        : safeProfile?.authMode === 'email_otp'
          ? 'email_otp'
          : backendUser?.method === 'apple'
            ? 'apple_oauth'
            : backendUser?.method === 'email'
              ? 'email_otp'
              : 'google_oauth',
  };
}

let lastSyncedProfileMetadataPayload = '';

export function saveGoogleSession(session: GoogleAuthSession): void {
  if (typeof window === 'undefined') return;
  const userKey = normalizeProfileUserKey(session.gmail);
  if (!userKey) return;

  purgeLegacyUnscopedProfileKeys();

  const cleanPasskeyAddr =
    session.passkeyAddress && /^0x[0-9a-f]{64}$/i.test(session.passkeyAddress)
      ? session.passkeyAddress.toLowerCase()
      : null;
  const cleanIdentityId =
    session.iwalletIdentityId && session.iwalletIdentityId.startsWith('0x')
      ? session.iwalletIdentityId.toLowerCase()
      : null;
  const cleanSuins =
    session.iwalletSuinsName &&
    session.iwalletSuinsName.toLowerCase().endsWith(`.${SUINS_PARENT_DOMAIN}`)
      ? session.iwalletSuinsName
      : null;

  const requiresClientZkProof =
    typeof session.requiresClientZkProof === 'boolean'
      ? session.requiresClientZkProof
      : session.custodyMode === 'agent-seal'
        ? false
        : session.custodyMode === 'user-machine'
          ? true
          : false;

  const envelope: GoogleAuthSession = {
    gmail: userKey,
    googleSub: session.googleSub || null,
    googleName: session.googleName || null,
    googlePicture: session.googlePicture || null,
    passkeyAddress: cleanPasskeyAddr,
    passkeyPublicKey: session.passkeyPublicKey || null,
    passkeyCredentialId: session.passkeyCredentialId || null,
    iwalletAgentName: session.iwalletAgentName || null,
    iwalletIdentityId: cleanIdentityId,
    iwalletObjectType: session.iwalletObjectType || null,
    iwalletIdentityHashHex: session.iwalletIdentityHashHex || null,
    iwalletSuinsName: cleanSuins,
    iwalletSuinsNftId: session.iwalletSuinsNftId || null,
    suinsExplorerUrl: session.suinsExplorerUrl || null,
    suinsTxDigest: session.suinsTxDigest || null,
    custodyMode: session.custodyMode || null,
    requiresClientZkProof,
    activePolicy: session.activePolicy || null,
    onChainVerified: session.onChainVerified,
    agentCallName: session.agentCallName?.trim() || null,
    agentPronunciation: session.agentPronunciation?.trim() || null,
    gasStationTxDigest: cleanSuins && session.gasStationTxDigest ? session.gasStationTxDigest : null,
    authMode: session.authMode || 'google_oauth',
  };

  try {
    window.localStorage.setItem(buildNamespacedProfileKey(userKey), JSON.stringify(envelope));
    window.sessionStorage.setItem(ACTIVE_USER_SESSION_KEY, userKey);
    window.sessionStorage.removeItem(TAB_PENDING_PASSKEY_KEY);
  } catch {
    // ignore storage quota errors
  }

  window.dispatchEvent(new CustomEvent('iwallet-session-changed', { detail: { session: envelope } }));

  if (
    isValidPasskeyCredential(envelope) &&
    envelope.iwalletIdentityId &&
    envelope.iwalletIdentityId.startsWith('0x')
  ) {
    const metadataPayload = JSON.stringify({
      userAddress: envelope.passkeyAddress,
      gmail: envelope.gmail || '',
      authMode: 'google-passkey',
      iwalletAgentName: envelope.iwalletAgentName || '',
      iwalletIdentityId: envelope.iwalletIdentityId || '',
      iwalletSuinsName: envelope.iwalletSuinsName || '',
      agentCallName: envelope.agentCallName || '',
      agentPronunciation: envelope.agentPronunciation || '',
      gasStationTxDigest: envelope.gasStationTxDigest || '',
    });
    if (metadataPayload !== lastSyncedProfileMetadataPayload) {
      lastSyncedProfileMetadataPayload = metadataPayload;
      backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: metadataPayload,
      })
        .then((res) => {
          if (!res.ok) {
            lastSyncedProfileMetadataPayload = '';
          }
        })
        .catch(() => {
          lastSyncedProfileMetadataPayload = '';
        });
    }
  }
}

export function clearGoogleSession(): void {
  if (typeof window === 'undefined') return;
  lastSyncedProfileMetadataPayload = '';
  const activeKey = normalizeProfileUserKey(
    getStoredBackendSessionUser()?.gmail || window.sessionStorage.getItem(ACTIVE_USER_SESSION_KEY)
  );
  try {
    const backendOrigin = new URL(getBackendBaseUrl()).origin;
    void revokeBackendSessionOnServer(backendOrigin);
  } catch {
    clearBackendSession();
  }
  try {
    window.localStorage.removeItem('iwallet_oauth_tx');
    window.sessionStorage.removeItem('iwallet_oauth_tx');
    window.sessionStorage.removeItem(ACTIVE_USER_SESSION_KEY);
    window.sessionStorage.removeItem(TAB_PENDING_PASSKEY_KEY);
    if (activeKey) {
      window.localStorage.removeItem(buildNamespacedProfileKey(activeKey));
    }
  } catch {
    // ignore
  }
  purgeLegacyUnscopedProfileKeys();
  window.dispatchEvent(new CustomEvent('iwallet-session-changed', { detail: { session: null } }));
}

export function resolveWebAuthnRpId(): string {
  const host = typeof window !== 'undefined' ? window.location.hostname.trim().toLowerCase() : '';
  if (host === 'localhost' || host === '127.0.0.1') {
    return host;
  }
  const configured = (process.env.NEXT_PUBLIC_WEBAUTHN_RP_ID || '').trim().toLowerCase();
  if (configured) {
    return configured;
  }
  if (host === 'iwallet.finance' || host.endsWith('.iwallet.finance')) {
    return 'iwallet.finance';
  }
  return host;
}

function formatWebAuthnError(err: unknown, mode: 'create' | 'recover' | 'sign'): Error {
  const msg = err instanceof Error ? err.message : String(err || '');
  const name = err instanceof Error ? err.name : '';
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this site';
  if (name === 'NotAllowedError' || /timed out|not allowed/i.test(msg)) {
    if (mode === 'recover') {
      return new Error(
        `No matching Passkey was signed or found on that device for "${host}". If you haven't created a Passkey on this exact domain yet, enter your name below and click "Create Passkey & Claim Name".`
      );
    }
    if (mode === 'sign') {
      const domainHint = ` Passkeys are locked by browsers to the exact domain they were created on. If you changed domains or moved from production to "${host}", open Settings → Security → Re-bind Passkey for This Domain to create a fresh Passkey here with 0 gas.`;
      return new Error(
        `Passkey authentication was cancelled or no matching Passkey was found on "${host}". Confirm Face ID / Touch ID / device Passkey to authorize.${domainHint}`
      );
    }
    return new Error(
      `Passkey creation was cancelled or timed out on "${host}". Try clicking "Create Passkey & Claim Name" again and confirm Face ID / Touch ID / device unlock within 3 minutes.`
    );
  }
  if (name === 'SecurityError') {
    return new Error(
      `Passkey blocked by origin security policy for "${host}". Access the app over https:// (tunnel/domain) or http://localhost.`
    );
  }
  if (/No unique public key found/i.test(msg)) {
    return new Error(
      'Passkey recovery requires choosing the same Passkey twice (the second verification did not match).'
    );
  }
  return err instanceof Error ? err : new Error(msg || 'WebAuthn Passkey operation failed.');
}

function base64UrlToUint8Array(raw: string): Uint8Array<ArrayBuffer> | null {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  try {
    const b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bin = atob(b64 + pad);
    const buf = new ArrayBuffer(bin.length);
    const out = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function createPasskeySigner(
  passkeyPublicKey: string,
  rpIdOverride?: string,
  passkeyCredentialId?: string | null
): PasskeyKeypair {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error('WebAuthn Passkeys are not supported in this browser.');
  }
  const cleanPk = (passkeyPublicKey || '').trim();
  if (!cleanPk) {
    throw new Error('Missing Passkey public key. Recover or create a Passkey profile first.');
  }
  const pk = new PasskeyPublicKey(cleanPk);
  const rpId = (rpIdOverride || resolveWebAuthnRpId()).trim();
  const activeSession = getStoredGoogleSession();
  const resolvedCredId =
    (passkeyCredentialId || '').trim() ||
    (activeSession?.passkeyPublicKey?.trim() === cleanPk
      ? (activeSession.passkeyCredentialId || '').trim()
      : '');
  const credBytes = resolvedCredId ? base64UrlToUint8Array(resolvedCredId) : null;

  const rawProvider = new BrowserPasskeyProvider('iWallet', {
    rp: {
      name: 'iWallet',
      id: rpId,
    },
    timeout: 180_000,
    authenticatorSelection: {
      userVerification: 'preferred',
    },
  });

  // Pass explicit rpId + allowCredentials so users with multiple emails (e.g. Gmail + Yahoo/Outlook)
  // on the same device sign immediately with the exact matching Passkey without picking the wrong one.
  type PasskeyGetResult = Awaited<ReturnType<PasskeyProvider['get']>>;
  const scopedProvider: PasskeyProvider = {
    create: () => rawProvider.create(),
    get: async (challenge): Promise<PasskeyGetResult> => {
      const challengeBuf = new Uint8Array(new ArrayBuffer(challenge.byteLength));
      challengeBuf.set(challenge);
      if (credBytes) {
        try {
          const scoped = (await navigator.credentials.get({
            publicKey: {
              challenge: challengeBuf,
              rpId,
              allowCredentials: [{ id: credBytes, type: 'public-key' }],
              userVerification: 'preferred',
              timeout: 180_000,
            },
          })) as PasskeyGetResult | null;
          if (scoped) return scoped;
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          // Only fall back to discoverable credential picker if the authenticator didn't recognize credId;
          // if the user explicitly cancelled, propagate immediately instead of double-prompting.
          if (name === 'AbortError') throw err;
        }
      }
      return (await navigator.credentials.get({
        publicKey: {
          challenge: challengeBuf,
          rpId,
          userVerification: 'preferred',
          timeout: 180_000,
        },
      })) as PasskeyGetResult;
    },
  };

  return new PasskeyKeypair(pk.toRawBytes(), scopedProvider);
}

/**
 * Prompts the user's WebAuthn Passkey to sign a server-issued authorization challenge message
 * proving ownership of `IIdentityV2.owner` before renaming or deleting an agent.
 */
export async function signAccountPasskeyChallenge(
  challengeMessage: string,
  passkeyPublicKey: string
): Promise<string> {
  try {
    const signer = createPasskeySigner(passkeyPublicKey);
    const signed = await signer.signPersonalMessage(new TextEncoder().encode(challengeMessage));
    return signed.signature;
  } catch (err) {
    throw formatWebAuthnError(err, 'sign');
  }
}

/**
 * Prompts the user's WebAuthn Passkey to sign any Gas-Station-sponsored PTB (`txBytesBase64`)
 * where `tx.sender == IIdentityV2.owner` (e.g. `owner_withdraw_v2`, `set_policy_v2`).
 */
export async function signSponsoredPasskeyTransaction(
  txBytesBase64: string,
  passkeyPublicKey: string,
  rpIdOverride?: string
): Promise<string> {
  try {
    const signer = createPasskeySigner(passkeyPublicKey, rpIdOverride);
    const binary = atob(txBytesBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const signed = await signer.signTransaction(bytes);
    return signed.signature;
  } catch (err) {
    throw formatWebAuthnError(err, 'sign');
  }
}

/**
 * Prompts the user's WebAuthn Passkey to sign a Gas-Station-sponsored `owner_withdraw_v2` sweep
 * transaction moving all remaining assets out of `IIdentityV2` to their destination account.
 */
export async function signSponsoredSweepTransaction(
  txBytesBase64: string,
  passkeyPublicKey: string,
  rpIdOverride?: string
): Promise<string> {
  return signSponsoredPasskeyTransaction(txBytesBase64, passkeyPublicKey, rpIdOverride);
}

/**
 * Creates a non-custodial Sui Passkey profile on the user's device via `@mysten/sui/keypairs/passkey`.
 * Its ONLY purpose is generating the user's `passkeyAddress` (`0x...`) for `IIdentityV2.owner`
 * so the user retains exclusive owner recovery rights and the Agent/Relayer never holds `owner`.
 */
export async function createPasskeyUserProfile(
  gmail: string,
  displayName?: string | null
): Promise<{
  passkeyAddress: string;
  passkeyPublicKey: string;
  passkeyCredentialId: string | null;
}> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error(
      'WebAuthn Passkeys are not supported in this browser context. Use Chrome, Edge, Brave, or Safari on HTTPS/localhost to create your Passkey owner address.'
    );
  }

  let capturedCredentialId: string | null = null;
  const rawProvider = new BrowserPasskeyProvider('iWallet', {
    rp: {
      name: 'iWallet',
      id: resolveWebAuthnRpId(),
    },
    user: {
      name: gmail,
      displayName: displayName || gmail,
    },
    timeout: 180_000,
    authenticatorSelection: {
      authenticatorAttachment: undefined,
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'preferred',
    },
  });

  const wrappedProvider: PasskeyProvider = {
    create: async () => {
      const cred = await rawProvider.create();
      capturedCredentialId = (cred as unknown as { id?: string })?.id || null;
      return cred;
    },
    get: (challenge) => rawProvider.get(challenge),
  };

  let passkeyPair: PasskeyKeypair;
  try {
    passkeyPair = await PasskeyKeypair.getPasskeyInstance(wrappedProvider);
  } catch (err) {
    throw formatWebAuthnError(err, 'create');
  }
  const publicKey = passkeyPair.getPublicKey();
  const passkeyAddress = publicKey.toSuiAddress().toLowerCase();
  const passkeyPublicKey = publicKey.toBase64();
  if (!capturedCredentialId) {
    throw new Error('WebAuthn did not return a Passkey credential ID.');
  }

  writeTabPendingPasskey({
    passkeyAddress,
    passkeyPublicKey,
    passkeyCredentialId: capturedCredentialId,
    gmail,
  });

  return {
    passkeyAddress,
    passkeyPublicKey,
    passkeyCredentialId: capturedCredentialId,
  };
}

/**
 * Recovers an existing browser WebAuthn Passkey via `PasskeyKeypair.signAndRecover`
 * (`navigator.credentials.get`) so returning users can re-bind a previously created device Passkey.
 */
export async function recoverPasskeyUserProfile(
  expectedPasskeyPublicKey?: string | null,
  options?: { expectedPasskeyAddress?: string | null; rpIdOverride?: string | null }
): Promise<{
  passkeyAddress: string;
  passkeyPublicKey: string;
  passkeyCredentialId: string;
}> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error(
      'WebAuthn Passkeys are not supported in this browser context. Use Chrome, Edge, Brave, or Safari on HTTPS/localhost to recover your Passkey.'
    );
  }

  let capturedCredentialId: string | null = null;
  const rawProvider = new BrowserPasskeyProvider('iWallet', {
    rp: {
      name: 'iWallet',
      id: (options?.rpIdOverride || resolveWebAuthnRpId()).trim(),
    },
    timeout: 180_000,
    authenticatorSelection: {
      userVerification: 'preferred',
    },
  });

  const wrappedProvider: PasskeyProvider = {
    create: () => rawProvider.create(),
    get: async (challenge) => {
      const cred = await rawProvider.get(challenge);
      const id = (cred as unknown as { id?: string })?.id || null;
      if (id) capturedCredentialId = id;
      return cred;
    },
  };

  let recoveredPk: { toSuiAddress(): string; toBase64(): string } | null = null;
  try {
    const msg1 = crypto.getRandomValues(new Uint8Array(32));
    const candidates1 = await PasskeyKeypair.signAndRecover(wrappedProvider, msg1);

    if (expectedPasskeyPublicKey?.trim()) {
      const target = expectedPasskeyPublicKey.trim();
      recoveredPk = candidates1.find((pk) => pk.toBase64() === target) || null;
      if (!recoveredPk) {
        throw new Error(
          'Selected Passkey does not match the Passkey public key registered for this account.'
        );
      }
    } else if (options?.expectedPasskeyAddress?.trim()) {
      const targetAddr = options.expectedPasskeyAddress.trim().toLowerCase();
      recoveredPk =
        candidates1.find((pk) => pk.toSuiAddress().toLowerCase() === targetAddr) || null;
      if (!recoveredPk) {
        throw new Error(
          `Selected Passkey does not match vault owner ${targetAddr.slice(0, 10)}…. Make sure you select the Passkey originally created for this vault on "${options.rpIdOverride || resolveWebAuthnRpId()}".`
        );
      }
    } else {
      const msg2 = crypto.getRandomValues(new Uint8Array(32));
      const candidates2 = await PasskeyKeypair.signAndRecover(wrappedProvider, msg2);
      recoveredPk = findCommonPublicKey(candidates1, candidates2);
    }
  } catch (err) {
    throw formatWebAuthnError(err, 'recover');
  }

  const passkeyAddress = recoveredPk.toSuiAddress().toLowerCase();
  const passkeyPublicKey = recoveredPk.toBase64();
  if (!capturedCredentialId) {
    throw new Error('WebAuthn recovery did not return a Passkey credential ID.');
  }

  writeTabPendingPasskey({
    passkeyAddress,
    passkeyPublicKey,
    passkeyCredentialId: capturedCredentialId,
  });

  return {
    passkeyAddress,
    passkeyPublicKey,
    passkeyCredentialId: capturedCredentialId,
  };
}

export type AuthFlowIntent = 'login' | 'signup';

const OAUTH_TX_STORAGE_KEY = 'iwallet_oauth_tx';
const OAUTH_TX_TTL_MS = 10 * 60 * 1000; // 10 minutes single-use TTL

interface PendingOAuthTransaction {
  state: string;
  nonce: string;
  intent: AuthFlowIntent;
  createdAt: number;
  expiresAt: number;
}

function randomHex256(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function consumePendingOAuthTransaction(): PendingOAuthTransaction | null {
  if (typeof window === 'undefined') return null;
  const raw =
    sessionStorage.getItem(OAUTH_TX_STORAGE_KEY) ||
    localStorage.getItem(OAUTH_TX_STORAGE_KEY);
  sessionStorage.removeItem(OAUTH_TX_STORAGE_KEY);
  localStorage.removeItem(OAUTH_TX_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PendingOAuthTransaction;
    if (
      !parsed?.state ||
      !parsed?.nonce ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt < Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Starts the hardened Google OIDC redirect flow (`openid email profile`) bound to
 * 256-bit single-use `state` (Login-CSRF guard) + 256-bit `nonce` (replay guard).
 */
export async function startGoogleOAuthRedirect(
  intent: AuthFlowIntent = 'login'
): Promise<void> {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error('NEXT_PUBLIC_GOOGLE_CLIENT_ID is not set');
  }

  const state = randomHex256();
  const nonce = randomHex256();
  const tx: PendingOAuthTransaction = {
    state,
    nonce,
    intent,
    createdAt: Date.now(),
    expiresAt: Date.now() + OAUTH_TX_TTL_MS,
  };
  const serializedTx = JSON.stringify(tx);
  sessionStorage.setItem(OAUTH_TX_STORAGE_KEY, serializedTx);
  localStorage.setItem(OAUTH_TX_STORAGE_KEY, serializedTx);

  const redirectUri = `${window.location.origin}/auth/callback`;
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'id_token',
    scope: 'openid email profile',
    state,
    nonce,
    prompt: 'select_account',
  });

  clearBackendSession();
  window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/**
 * Processes the Google OIDC `#id_token=...&state=...` callback:
 * 1. Consumes & verifies single-use 256-bit `state` + `nonce` (blocking Login-CSRF & replay).
 * 2. Exchanges `{ idToken, nonce, intent }` at `POST /auth/google` (setting `HttpOnly` session cookie).
 * 3. Immediately wipes the raw Google `id_token` from browser storage and hydrates `IIdentityV2`.
 */
export async function processGoogleOAuthCallbackHash(hashString?: string) {
  const rawHash = (hashString ?? window.location.hash).replace(/^#/, '');
  const urlParams = new URLSearchParams(rawHash);
  const oauthError = urlParams.get('error');
  if (oauthError) {
    consumePendingOAuthTransaction();
    throw new Error(`Google sign-in was cancelled or denied (${oauthError}).`);
  }

  const jwt = urlParams.get('id_token');
  const returnedState = (urlParams.get('state') || '').trim();
  if (!jwt) {
    throw new Error('No id_token found in Google OAuth callback URL');
  }

  const pendingTx = consumePendingOAuthTransaction();
  if (!pendingTx || !returnedState || returnedState !== pendingTx.state) {
    throw new Error('Your sign-in link expired. Please try again.');
  }

  const decoded = decodeGoogleIdToken(jwt);
  if (!decoded.email || decoded.email_verified === false) {
    throw new Error('Could not verify your Google email address. Please try again.');
  }
  if (!decoded.nonce || decoded.nonce !== pendingTx.nonce) {
    throw new Error('Your sign-in link expired. Please try again.');
  }

  const gmail = decoded.email.trim().toLowerCase();
  const googleSub = decoded.sub ? String(decoded.sub) : null;
  const googleName = decoded.name ? String(decoded.name).trim() : null;
  const googlePicture = decoded.picture ? String(decoded.picture).trim() : null;

  clearBackendSession();
  const backendOrigin = new URL(getBackendBaseUrl()).origin;
  const exchanged = await exchangeGoogleIdTokenForSession(backendOrigin, {
    idToken: jwt,
    nonce: pendingTx.nonce,
    intent: pendingTx.intent,
  });

  if ('requiresEmailVerification' in exchanged && exchanged.requiresEmailVerification) {
    return {
      requiresEmailVerification: true as const,
      provider: 'google' as const,
      challengeId: exchanged.challengeId,
      email: (exchanged.email || gmail).trim().toLowerCase(),
      name: exchanged.name || googleName || undefined,
      picture: exchanged.picture || googlePicture || undefined,
      expiresInSeconds: exchanged.expiresInSeconds,
      deliveryMode: exchanged.deliveryMode,
      devCode: exchanged.devCode,
    };
  }

  const hydrated = await hydrateAuthenticatedProfileSession({
    email: gmail,
    sub: googleSub,
    name: googleName,
    picture: googlePicture,
    authMode: 'google_oauth',
  });
  return {
    requiresEmailVerification: false as const,
    ...hydrated,
  };
}

async function hydrateAuthenticatedProfileSession(params: {
  email: string;
  sub?: string | null;
  name?: string | null;
  picture?: string | null;
  authMode: 'google_oauth' | 'apple_oauth' | 'email_otp';
}) {
  const gmail = params.email.trim().toLowerCase();
  const googleSub = params.sub ? String(params.sub) : null;
  const googleName = params.name ? String(params.name).trim() : null;
  const googlePicture = params.picture ? String(params.picture).trim() : null;

  migrateLegacyProfileIfPresent();
  const existingUserProfile = readNamespacedProfile(gmail);
  window.sessionStorage.setItem(ACTIVE_USER_SESSION_KEY, gmail);

  try {
    const accountCtrl = new AbortController();
    const accountTimer = setTimeout(() => accountCtrl.abort(), 12_000);
    let checkRes: Response;
    try {
      checkRes = await backendFetch(`${getBackendBaseUrl()}/api/user-account`, {
        signal: accountCtrl.signal,
      });
    } finally {
      clearTimeout(accountTimer);
    }
    if (checkRes.ok) {
      const checkData = await checkRes.json();
      if (checkData?.session?.token && checkData?.session?.expiresAt) {
        storeSession(new URL(getBackendBaseUrl()).origin, checkData.session);
      }
      if (
        checkData?.ok &&
        checkData.exists &&
        checkData.onChainVerified &&
        checkData.account?.iwalletIdentityId
      ) {
        const candidateId = String(checkData.account.iwalletIdentityId).toLowerCase();
        const chainCheck = await verifyIIdentityOnChain(candidateId);
        const verifiedOnChain = chainCheck ? chainCheck.onChainVerified : true;

        if (verifiedOnChain && isValidPasskeyCredential(checkData.account)) {
          const restoredSession: GoogleAuthSession = {
            gmail: checkData.account.gmail || gmail,
            googleSub,
            googleName: checkData.account.name || googleName,
            googlePicture: checkData.account.picture || googlePicture,
            passkeyAddress: checkData.account.passkeyAddress,
            passkeyPublicKey: checkData.account.passkeyPublicKey,
            passkeyCredentialId: checkData.account.passkeyCredentialId,
            iwalletAgentName: chainCheck?.agentName || checkData.account.iwalletAgentName || null,
            iwalletIdentityId: candidateId,
            iwalletObjectType:
              chainCheck?.objectType || checkData.account.iwalletObjectType || null,
            iwalletIdentityHashHex:
              chainCheck?.identityHashHex || checkData.account.iwalletIdentityHashHex || null,
            iwalletSuinsName: checkData.account.iwalletSuinsName || null,
            iwalletSuinsNftId: checkData.account.iwalletSuinsNftId || null,
            suinsExplorerUrl: checkData.account.suinsExplorerUrl || null,
            suinsTxDigest: checkData.account.suinsTxDigest || null,
            custodyMode: checkData.account.custodyMode || null,
            requiresClientZkProof: Boolean(
              checkData.account.requiresClientZkProof ??
                checkData.account.custodyMode === 'user-machine'
            ),
            activePolicy: chainCheck?.activePolicy || checkData.account.activePolicy || null,
            onChainVerified: true,
            agentCallName: checkData.account.agentCallName || null,
            agentPronunciation: checkData.account.agentPronunciation || null,
            gasStationTxDigest: checkData.account.gasStationTxDigest || null,
            authMode: params.authMode,
          };
          saveGoogleSession(restoredSession);

          return {
            session: restoredSession,
            result: checkData.account,
            receipt: null,
            portfolio: null,
          };
        }
      }
    }
  } catch {
    // Proceed with authenticated session; onboarding modal provisions Passkey + IIdentityV2
  }

  const pendingPk = readTabPendingPasskey(gmail);
  const storedAddr = existingUserProfile?.passkeyAddress || pendingPk?.passkeyAddress || null;
  const storedPub = existingUserProfile?.passkeyPublicKey || pendingPk?.passkeyPublicKey || null;
  const storedCred =
    existingUserProfile?.passkeyCredentialId || pendingPk?.passkeyCredentialId || null;
  const hasStoredPasskey = isValidPasskeyCredential({
    passkeyAddress: storedAddr,
    passkeyPublicKey: storedPub,
    passkeyCredentialId: storedCred,
  });

  const initialSession: GoogleAuthSession = {
    gmail,
    googleSub,
    googleName,
    googlePicture,
    passkeyAddress: hasStoredPasskey ? storedAddr : null,
    passkeyPublicKey: hasStoredPasskey ? storedPub : null,
    passkeyCredentialId: hasStoredPasskey ? storedCred : null,
    iwalletIdentityId: null,
    iwalletAgentName: null,
    iwalletObjectType: null,
    iwalletIdentityHashHex: null,
    iwalletSuinsName: null,
    activePolicy: null,
    onChainVerified: false,
    agentCallName: null,
    agentPronunciation: null,
    authMode: params.authMode,
  };
  saveGoogleSession(initialSession);

  return {
    session: initialSession,
    result: null,
    receipt: null,
    portfolio: null,
  };
}

/** Starts Sign in with Apple via server-bound state + nonce and redirects to Apple OIDC. */
export async function startAppleOAuthRedirect(
  intent: AuthFlowIntent = 'login'
): Promise<void> {
  const backendOrigin = new URL(getBackendBaseUrl()).origin;
  const redirectUri = `${window.location.origin}/auth/apple/callback`;
  const { authorizeUrl } = await requestAppleAuthorizeUrl(backendOrigin, {
    redirectUri,
    intent,
  });
  clearBackendSession();
  window.location.href = authorizeUrl;
}

/** Completes Apple `form_post` sign-in after the HttpOnly cookie was set by `/auth/apple/callback`. */
export async function completeAppleCookieCallback() {
  const backendOrigin = new URL(getBackendBaseUrl()).origin;
  const token = await ensureBackendSessionToken(backendOrigin, { forceRefresh: true });
  const user = getStoredBackendSessionUser();
  if (!token || !user?.gmail) {
    throw new Error('Could not restore your Apple sign-in session. Please try again.');
  }
  return hydrateAuthenticatedProfileSession({
    email: user.gmail,
    sub: user.sub || null,
    name: user.name || null,
    picture: user.picture || null,
    authMode: 'apple_oauth',
  });
}

/** Step 1 of Personal Email sign-in: sends a 6-digit verification code to any email address. */
export async function requestEmailSignInCode(
  email: string,
  intent: AuthFlowIntent = 'login'
): Promise<EmailOtpStartResult> {
  const backendOrigin = new URL(getBackendBaseUrl()).origin;
  return startEmailOtpSignIn(backendOrigin, { email, intent });
}

/** Step 2 of Personal Email sign-in: verifies the 6-digit code and hydrates the user's vault profile. */
export async function completeEmailOtpSignIn(params: {
  email: string;
  code: string;
  challengeId?: string;
}) {
  clearBackendSession();
  const backendOrigin = new URL(getBackendBaseUrl()).origin;
  const exchanged = await verifyEmailOtpSignIn(backendOrigin, params);
  const email = (exchanged.user?.gmail || params.email).trim().toLowerCase();
  const authMode = exchanged.user?.method === 'google' ? 'google_oauth' : 'email_otp';
  return hydrateAuthenticatedProfileSession({
    email,
    sub: exchanged.user?.sub || null,
    name: exchanged.user?.name || email.split('@')[0] || null,
    picture: exchanged.user?.picture || null,
    authMode,
  });
}

/**
 * Checks whether the user's desired agent call name is unique across all users.
 */
export async function checkAgentCallNameAvailability(params: {
  checkName: string;
  address?: string | null;
  gmail?: string | null;
}): Promise<{
  available: boolean;
  reason?: string;
  verifiedOnChain?: boolean;
  existingTargetAddress?: string | null;
  existingNftId?: string | null;
  suinsExplorerUrl?: string | null;
}> {
  const clean = params.checkName.trim();
  if (!clean) {
    return { available: false, verifiedOnChain: false, reason: 'Please enter a name for your agent.' };
  }
  const qs = new URLSearchParams({ checkName: clean });
  if (params.address) qs.set('address', params.address);
  if (params.gmail) qs.set('gmail', params.gmail);
  const res = await backendFetch(`${getBackendBaseUrl()}/api/agent-voice-identity?${qs.toString()}`);
  const data = await parseApiJsonResponse(res, 'name availability check');
  if (!data.ok) {
    return {
      available: false,
      verifiedOnChain: false,
      reason: data.error || 'Failed to check agent name availability',
    };
  }
  return {
    available: Boolean(data.available),
    reason: data.reason || '',
    verifiedOnChain: Boolean(data.verifiedOnChain),
    existingTargetAddress: data.existingTargetAddress || null,
    existingNftId: data.existingNftId || null,
    suinsExplorerUrl: data.suinsExplorerUrl || null,
  };
}

/**
 * Persists the user's unique agent call name and pronunciation in the backend store.
 */
export async function saveAgentVoiceIdentity(params: {
  userAddress?: string | null;
  gmail?: string | null;
  agentCallName: string;
  agentPronunciation?: string;
}): Promise<{ ok: boolean; agentCallName: string; agentPronunciation: string }> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/agent-voice-identity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userAddress: params.userAddress || '',
      gmail: params.gmail || '',
      agentCallName: params.agentCallName.trim(),
      agentPronunciation: (params.agentPronunciation || params.agentCallName).trim(),
    }),
  });
  const data = await parseApiJsonResponse(res, 'save voice identity');
  if (!data.ok) {
    throw new Error(data.error || 'Failed to save agent name and pronunciation');
  }
  return {
    ok: true,
    agentCallName: data.agentCallName,
    agentPronunciation: data.agentPronunciation,
  };
}

/**
 * Creates the user's Passkey profile (generating `passkeyAddress` for `IIdentityV2.owner`),
 * generates the Poseidon secret/witness strictly on the user's device, provisions their on-chain
 * `IIdentityV2` object + `.${SUINS_PARENT_DOMAIN}` subdomain (Gas-Station-sponsored),
 * and verifies on-chain that `IIdentityV2.owner === passkeyAddress`.
 */
export async function provisionAgentIWallet(params: {
  gmail: string;
  googleName?: string | null;
  passkeyAddress?: string | null;
  passkeyPublicKey?: string | null;
  passkeyCredentialId?: string | null;
  suinsName: string;
  agentCallName?: string;
  agentPronunciation?: string;
  budgetCapSui?: number;
  forceNew?: boolean;
  sealMode?: 'agent-seal' | 'user-machine';
}) {
  const cleanUnifiedName = (params.agentCallName || params.suinsName || '').trim();
  const cleanSuins = deriveUnifiedSuiNSLabel(params.suinsName || cleanUnifiedName);
  if (!cleanUnifiedName || cleanSuins.length < 3) {
    throw new Error(
      'Please enter a unique Agent & iWallet name with at least 3 letters or numbers (e.g. Chinedu).'
    );
  }

  let passkeyAddress = params.passkeyAddress?.trim().toLowerCase() || '';
  let passkeyPublicKey = params.passkeyPublicKey || null;
  let passkeyCredentialId = params.passkeyCredentialId || null;

  if (
    !isValidPasskeyCredential({
      passkeyAddress,
      passkeyPublicKey,
      passkeyCredentialId,
    })
  ) {
    const created = await createPasskeyUserProfile(params.gmail, params.googleName);
    passkeyAddress = created.passkeyAddress;
    passkeyPublicKey = created.passkeyPublicKey;
    passkeyCredentialId = created.passkeyCredentialId;
  }

  const effectiveSealMode = params.sealMode || 'user-machine';
  // Generate Poseidon identity locally; default 'user-machine' keeps secrets AES-256-GCM encrypted in IndexedDB only.
  const { record: localSecretRecord, publicCommitment } = await generateClientPoseidonIdentity({
    passkeyAddress,
  });
  await saveLocalZkSecret(localSecretRecord);

  const res = await backendFetch(`${getBackendBaseUrl()}/api/onboard-user`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      gmail: params.gmail,
      passkeyAddress,
      passkeyPublicKey,
      passkeyCredentialId,
      passkeyRpId: resolveWebAuthnRpId(),
      suinsName: cleanSuins,
      agentCallName: params.agentCallName,
      agentPronunciation: params.agentPronunciation,
      budgetCapSui: params.budgetCapSui ?? 0.5,
      forceNew: Boolean(params.forceNew),
      sealMode: effectiveSealMode,
      ...(effectiveSealMode === 'agent-seal'
        ? {
            sealDelegation: {
              zk_secret: localSecretRecord.zk_secret,
              salt: localSecretRecord.salt,
              w: localSecretRecord.w,
            },
          }
        : {}),
      identityHashHex: publicCommitment.identityHashHex,
      identityHashDec: publicCommitment.identityHashDec,
      identityHashLeHex: publicCommitment.identityHashLeHex,
      vkBytesHex: publicCommitment.vkBytesHex,
    }),
  });
  const data = await parseApiJsonResponse(res, 'onboard user');
  if (!data.ok) {
    throw new Error(data.error || 'Failed to provision on-chain Agent IIdentityV2');
  }

  if (data.session?.token && data.session?.expiresAt) {
    storeSession(new URL(getBackendBaseUrl()).origin, data.session);
  }

  const mintedIdentityId = String(data.iwalletIdentityId || '').toLowerCase();
  if (mintedIdentityId) {
    await bindLocalZkSecretToIdentityId({
      identityHashHex: publicCommitment.identityHashHex,
      passkeyAddress,
      identityId: mintedIdentityId,
    }).catch(() => {});
  }

  const chainCheck = mintedIdentityId
    ? await verifyIIdentityOnChain(mintedIdentityId, { force: true })
    : null;
  const existing = getStoredGoogleSession();

  const session: GoogleAuthSession = {
    gmail: data.gmail || params.gmail,
    googleSub: existing?.googleSub || null,
    googleName: existing?.googleName || params.googleName || null,
    googlePicture: existing?.googlePicture || null,
    passkeyAddress: data.passkeyAddress || passkeyAddress,
    passkeyPublicKey,
    passkeyCredentialId,
    iwalletAgentName: chainCheck?.agentName || data.iwalletAgentName || null,
    iwalletIdentityId: mintedIdentityId || null,
    iwalletObjectType: chainCheck?.objectType || data.onChain?.objectType || null,
    iwalletIdentityHashHex:
      chainCheck?.identityHashHex || data.iwalletIdentityHashHex || null,
    iwalletSuinsName: data.iwalletSuinsName || null,
    iwalletSuinsNftId: data.iwalletSuinsNftId || null,
    suinsExplorerUrl: data.suinsExplorerUrl || null,
    suinsTxDigest: data.suinsTxDigest || null,
    custodyMode: data.custodyMode || effectiveSealMode,
    requiresClientZkProof: Boolean(
      data.requiresClientZkProof ?? (data.custodyMode || effectiveSealMode) === 'user-machine'
    ),
    activePolicy: chainCheck?.activePolicy || data.onChain?.activePolicy || null,
    onChainVerified: chainCheck ? chainCheck.onChainVerified : Boolean(mintedIdentityId),
    agentCallName: data.agentCallName || params.agentCallName || null,
    agentPronunciation:
      data.agentPronunciation || params.agentPronunciation || params.agentCallName || null,
    gasStationTxDigest: data.gasStationTxDigest || null,
    authMode: existing?.authMode || 'google_oauth',
  };
  saveGoogleSession(session);

  return {
    session,
    result: data,
    receipt: data.receipt,
    portfolio: null,
  };
}

/**
 * Threshold-encrypts an existing vault's local Poseidon secret under Mysten Seal so MCP tools
 * execute transfers autonomously within Passkey-configured spending guardrails.
 */
export async function delegateSecretToSeal(params: {
  zkSecret: string;
  salt: string;
}): Promise<{
  ok: boolean;
  custodyMode: 'agent-seal';
  requiresClientZkProof: false;
  identityId: string;
  session?: { token: string; expiresAt: string; kind: string };
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/delegate-seal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'delegate secret to Mysten Seal');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to enable autonomous Mysten Seal MCP execution');
  }
  if (data.session?.token && data.session?.expiresAt) {
    storeSession(new URL(getBackendBaseUrl()).origin, data.session);
  }
  const existing = getStoredGoogleSession();
  if (existing) {
    saveGoogleSession({
      ...existing,
      custodyMode: 'agent-seal',
      requiresClientZkProof: false,
    });
  }
  return data;
}

/**
 * Submits a browser-generated Groth16 ZK proof for a single-use pending intent token.
 */
export async function executePendingZkIntent(
  proof: {
    intentToken: string;
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
  },
  opts?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<{
  ok: boolean;
  action: string;
  result: any;
  receipt: any;
  error?: string;
}> {
  const timeoutMs = opts?.timeoutMs ?? 75_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Transaction submission timed out on the network. Please check your activity or try again.')), timeoutMs);
  const onExternalAbort = () => controller.abort(opts?.signal?.reason);
  opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    const res = await backendFetch(`${getBackendBaseUrl()}/api/zk/execute-intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(proof),
      signal: controller.signal,
    });
    const data = await parseApiJsonResponse(res, 'ZK intent execution');
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Failed to execute ZK-authorized intent');
    }
    return data;
  } catch (err) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      throw reason instanceof Error
        ? reason
        : new Error('Transaction submission timed out on the network. Please check your activity or try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function executePendingZkBundle(
  bundle: {
    bundleToken: string;
    proofs: Array<{
      legIndex: number;
      nonceHex: string;
      proofBytesHex: string;
      publicInputsBytesHex: string;
    }>;
  },
  opts?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<{
  ok: boolean;
  action: string;
  bundleId?: string;
  result: any;
  receipt: any;
  error?: string;
}> {
  const timeoutMs = opts?.timeoutMs ?? 75_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Transaction submission timed out on the network. Please check your activity or try again.')), timeoutMs);
  const onExternalAbort = () => controller.abort(opts?.signal?.reason);
  opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    const res = await backendFetch(`${getBackendBaseUrl()}/api/zk/execute-bundle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bundle),
      signal: controller.signal,
    });
    const data = await parseApiJsonResponse(res, 'Atomic ZK PTB bundle execution');
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Failed to execute atomic cross-agent ZK PTB bundle');
    }
    return data;
  } catch (err) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      throw reason instanceof Error
        ? reason
        : new Error('Transaction submission timed out on the network. Please check your activity or try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface VaultHoldingSummary {
  coinType: string;
  symbol: string;
  name: string;
  decimals: number;
  stagedRaw: string;
  receivingRaw: string;
  totalRaw: string;
  formattedBalance: string;
}

export interface CoinPolicySummary {
  coinType: string;
  symbol: string;
  name: string;
  decimals: number;
  budgetCapRaw: string;
  budgetCapHuman: number;
  amountSpentRaw: string;
  amountSpentHuman: number;
  remainingRaw: string;
  remainingHuman: number;
  expirationMs: number;
  isExpired: boolean;
}

export async function fetchAccountPasskeyChallenge(
  action: 'rename_username' | 'delete_agent' | 'migrate_to_aes',
  targetLabel?: string
): Promise<{
  challengeToken: string;
  challengeMessage: string;
  identityId: string;
  passkeyAddress: string;
  expiresAt: string;
}> {
  const qs = new URLSearchParams({ action });
  if (targetLabel) qs.set('targetLabel', targetLabel);
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-challenge?${qs.toString()}`);
  const data = await parseApiJsonResponse(res, 'passkey challenge');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to issue Passkey authorization challenge');
  }
  return data;
}

export interface TrustedRecipientSummary {
  recipient: string;
  expirationMs: number;
  isExpired: boolean;
  isGasStation?: boolean;
}

export interface PreparedTrustedRecipientUpdate {
  action: 'add' | 'remove';
  identityId: string;
  passkeyAddress: string;
  recipientAddress: string;
  shortAddress: string;
  recipientDisplay: string;
  recipientDomain?: string | null;
  isGasStation?: boolean;
  expirationMs: number;
  trustTicket: string;
  txBytesBase64: string;
}

export async function fetchAccountHoldings(network?: 'devnet' | 'testnet' | 'mainnet'): Promise<{
  network?: 'devnet' | 'testnet' | 'mainnet';
  serverDefaultNetwork?: 'devnet' | 'testnet' | 'mainnet';
  rpcUrl?: string;
  explorerBaseUrl?: string;
  packageId?: string | null;
  structPackageId?: string | null;
  packageConfigured?: boolean;
  usdcCoinType?: string;
  missingEnvKeys?: string[];
  vaultDeployedOnNetwork?: boolean;
  identityId: string;
  passkeyAddress: string;
  iwalletSuinsName: string | null;
  gasStationAddress?: string;
  hasAssets: boolean;
  holdings: VaultHoldingSummary[];
  activePolicy?: ActivePolicySummary | null;
  coinPolicies?: CoinPolicySummary[];
  trustedRecipients?: TrustedRecipientSummary[];
}> {
  const qs = network ? `?network=${encodeURIComponent(network)}` : '';
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/holdings${qs}`, {
    cache: 'no-store',
  });
  const data = await parseApiJsonResponse(res, 'vault holdings');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to inspect live Agent vault holdings on Sui ${network || 'testnet'}`);
  }
  return data;
}

export interface ResolvedTransferRecipientApiResponse {
  ok: boolean;
  query?: string;
  matchedAlias?: string | null;
  status:
    | 'empty'
    | 'platform_exact'
    | 'platform_fuzzy'
    | 'external_suins'
    | 'address'
    | 'invalid_address'
    | 'not_found';
  recipientType?:
    | 'platform_suins'
    | 'platform_fuzzy'
    | 'platform_vault_address'
    | 'external_suins'
    | 'external_address';
  isExternal?: boolean;
  isIWalletVault?: boolean;
  label?: string;
  handle?: string;
  domain?: string;
  targetAddress?: string;
  shortAddress?: string;
  displayLabel?: string;
  candidateDomain?: string;
  reason?: string;
  message?: string;
  suggestions?: Array<{
    name: string;
    label: string;
    address: string | null;
    spelled?: { spelledDash: string; spelledSpeech: string };
  }>;
}

export interface PreparedOwnerDirectSend {
  identityId: string;
  passkeyAddress: string;
  recipientAddress: string;
  recipientDisplay: string;
  recipientDomain?: string | null;
  recipientType: string;
  isExternal: boolean;
  shortAddress: string;
  coinType: string;
  symbol: string;
  decimals: number;
  amountRaw: string;
  amountFormatted: string;
  remainingRaw: string;
  remainingFormatted: string;
  sendTicket: string;
  txBytesBase64: string;
}

export interface BulkOwnerSendRecipientSummary {
  recipientAddress: string;
  recipientDisplay: string;
  recipientDomain?: string | null;
  shortAddress?: string;
  symbol: string;
  amountFormatted: string;
  isExternal?: boolean;
  note?: string;
}

export interface PendingOwnerSendState {
  mode: 'prepared' | 'budget_exceeded_offer';
  sendTicket?: string;
  txBytesBase64?: string;
  identityId?: string;
  passkeyAddress?: string;
  isBulk?: boolean;
  recipientCount?: number;
  bulkRecipients?: BulkOwnerSendRecipientSummary[];
  totalsByAsset?: Array<{ symbol: string; totalFormatted: string; recipientCount: number }>;
  recipientAddress: string;
  recipientDisplay?: string;
  recipientDomain?: string | null;
  recipientType?: string;
  isExternal?: boolean;
  shortAddress?: string;
  symbol: string;
  coinType?: string;
  amountRaw?: string;
  amountFormatted?: string;
  amount?: string;
  remainingFormatted?: string;
  offrampOrderId?: string;
}

export interface PendingPolicyBudgetState {
  mode: 'prepared' | 'offer';
  identityId?: string;
  passkeyAddress?: string;
  coinType?: string;
  symbol: string;
  decimals?: number;
  isSui?: boolean;
  isVaultWideUsdc?: boolean;
  syncedTokenSymbols?: string[];
  blockedAssetSymbol?: string | null;
  blockedAssetAmount?: number | null;
  budgetCapRaw?: string;
  budgetCapHuman: number;
  budgetCapMist?: string;
  budgetCapSui?: number;
  previousBudgetCapRaw?: string;
  previousAmountSpentRaw?: string;
  previousBudgetCapHuman?: number;
  previousAmountSpentHuman?: number;
  hasDedicatedPolicy?: boolean;
  vaultBalanceHuman?: number | null;
  requestedAmountHuman?: number | null;
  allowDecrease?: boolean;
  expirationMs?: number;
  policyTicket?: string;
  txBytesBase64?: string;
  resumeRequest?: string | null;
}

export async function resolveTransferRecipientApi(
  query: string
): Promise<ResolvedTransferRecipientApiResponse> {
  const res = await backendFetch(
    `${getBackendBaseUrl()}/api/account/resolve-recipient?q=${encodeURIComponent(query)}`,
    { method: 'GET' }
  );
  const data = await parseApiJsonResponse(res, 'resolve transfer recipient');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to resolve recipient');
  }
  return data;
}

export async function submitVaultZkSend(params: {
  recipientAddress: string;
  asset: string;
  amount?: string | number;
  amountRaw?: string;
}): Promise<{
  ok: boolean;
  status: string;
  result?: any;
  receipt?: any;
  pendingZkIntent?: any;
  message?: string;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/zk-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'send assets via ZK proof');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to send assets');
  }
  return data;
}

export async function prepareOwnerDirectSend(params: {
  recipientAddress: string;
  asset: string;
  amount?: string | number;
  amountRaw?: string;
  sendAll?: boolean;
  autoTopUpFromAsset?: string;
  platformFeeService?: string;
}): Promise<PreparedOwnerDirectSend> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/owner-send/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'prepare Passkey direct send');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to prepare Passkey direct send');
  }
  return data;
}

export async function executeOwnerDirectSend(params: {
  sendTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  isBulk?: boolean;
  bulkRecipients?: BulkOwnerSendRecipientSummary[];
  recipientAddress: string;
  recipientDisplay: string;
  recipientDomain?: string | null;
  recipientType: string;
  isExternal: boolean;
  symbol: string;
  amountFormatted: string;
  remainingHoldings: VaultHoldingSummary[];
  receipt: any;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/owner-send/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute Passkey direct send');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to execute Passkey direct send');
  }
  return data;
}

export async function prepareAccountAssetSweep(destinationAddress: string): Promise<{
  empty: boolean;
  identityId: string;
  destinationAddress: string;
  assets: VaultHoldingSummary[];
  sweepTicket: string | null;
  txBytesBase64: string | null;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/prepare-sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ destinationAddress }),
  });
  const data = await parseApiJsonResponse(res, 'prepare asset sweep');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to prepare Passkey asset sweep transaction');
  }
  return data;
}

export async function executeAccountAssetSweep(params: {
  sweepTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  destinationAddress: string;
  movedAssets: any[];
  remainingHoldings: VaultHoldingSummary[];
  receipt: any;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/execute-sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute asset sweep');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to execute Passkey asset sweep');
  }
  return data;
}

export async function preparePolicyBudgetUpdate(
  budgetCapAmountOrParams:
    | number
    | {
        budgetCapAmount?: number;
        coinType?: string;
        symbol?: string;
        expirationDays?: number;
        allowDecrease?: boolean;
        requestedAmount?: number | string;
        vaultWide?: boolean;
      }
): Promise<{
  identityId: string;
  passkeyAddress: string;
  coinType: string;
  symbol: string;
  decimals: number;
  isSui: boolean;
  isVaultWideUsdc?: boolean;
  syncedTokenSymbols?: string[];
  selfVaultTrustedAdded?: boolean;
  budgetCapRaw: string;
  budgetCapHuman: number;
  budgetCapMist: string;
  budgetCapSui: number;
  previousBudgetCapMist: string;
  previousAmountSpentMist: string;
  previousBudgetCapHuman?: number;
  previousAmountSpentHuman?: number;
  hasDedicatedPolicy?: boolean;
  vaultBalanceHuman?: number | null;
  requestedAmountHuman?: number | null;
  allowDecrease?: boolean;
  expirationMs: number;
  policyTicket: string;
  txBytesBase64: string;
}> {
  const payload =
    typeof budgetCapAmountOrParams === 'number'
      ? { budgetCapSui: budgetCapAmountOrParams, budgetCapAmount: budgetCapAmountOrParams }
      : budgetCapAmountOrParams;
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/prepare-policy-budget`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseApiJsonResponse(res, 'prepare policy budget');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to prepare Passkey spending budget transaction');
  }
  return data;
}

export async function executePolicyBudgetUpdate(params: {
  policyTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  identityId: string;
  passkeyAddress: string;
  coinType: string;
  symbol: string;
  decimals: number;
  isSui: boolean;
  budgetCapRaw: string;
  budgetCapHuman: number;
  budgetCapMist: string;
  budgetCapSui: number;
  coinPolicy?: CoinPolicySummary | null;
  coinPolicies?: CoinPolicySummary[];
  activePolicy: ActivePolicySummary;
  receipt: any;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/execute-policy-budget`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute policy budget');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to update spending budget cap on-chain');
  }
  return data;
}

export async function prepareTrustedRecipientUpdate(params: {
  action: 'add' | 'remove';
  recipient: string;
  expirationDays?: number;
}): Promise<PreparedTrustedRecipientUpdate> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/prepare-trusted-recipient`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'prepare trusted allowlist');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to prepare Passkey Trusted Allowlist transaction');
  }
  return data;
}

export async function executeTrustedRecipientUpdate(params: {
  trustTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}): Promise<{
  action: 'add' | 'remove';
  digest: string;
  suiscanUrl: string;
  identityId: string;
  passkeyAddress: string;
  recipientAddress: string;
  shortAddress: string;
  recipientDisplay: string;
  recipientDomain?: string | null;
  expirationMs: number;
  trustedRecipients: TrustedRecipientSummary[];
  receipt: any;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/execute-trusted-recipient`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute trusted allowlist');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to update Trusted Allowlist on-chain');
  }
  return data;
}

export async function prepareZkKeyReset(commitment: {
  identityHashHex: string;
  identityHashLeHex: string;
  identityHashDec: string;
}): Promise<{
  identityId: string;
  passkeyAddress: string;
  oldIdentityHashHex: string;
  newIdentityHashHex: string;
  newIdentityHashLeHex: string;
  newIdentityHashDec: string;
  resetTicket: string;
  txBytesBase64: string;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/zk-key/reset/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identityHashHex: commitment.identityHashHex,
      identityHashLeHex: commitment.identityHashLeHex,
      identityHashDec: commitment.identityHashDec,
    }),
  });
  const data = await parseApiJsonResponse(res, 'prepare ZK key reset');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to prepare Passkey ZK key reset transaction');
  }
  return data;
}

export async function executeZkKeyReset(params: {
  resetTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  identityId: string;
  passkeyAddress: string;
  oldIdentityHashHex: string;
  identityHashHex: string;
  identityHashLeHex: string;
  identityHashDec: string;
  custodyMode: 'user-machine';
  requiresClientZkProof: true;
  receipt: any;
  session: GoogleAuthSession | null;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/zk-key/reset/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute ZK key reset');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to rotate ZK signing key on-chain');
  }

  const existing = getStoredGoogleSession();
  let nextSession: GoogleAuthSession | null = existing;
  if (existing) {
    nextSession = {
      ...existing,
      iwalletIdentityHashHex: data.identityHashHex || existing.iwalletIdentityHashHex || null,
      custodyMode: 'user-machine',
      requiresClientZkProof: true,
      gasStationTxDigest: data.digest || existing.gasStationTxDigest || null,
    };
    saveGoogleSession(nextSession);
  }

  return {
    digest: String(data.digest || ''),
    suiscanUrl: String(data.suiscanUrl || ''),
    identityId: String(data.identityId || ''),
    passkeyAddress: String(data.passkeyAddress || ''),
    oldIdentityHashHex: String(data.oldIdentityHashHex || ''),
    identityHashHex: String(data.identityHashHex || ''),
    identityHashLeHex: String(data.identityHashLeHex || ''),
    identityHashDec: String(data.identityHashDec || ''),
    custodyMode: 'user-machine',
    requiresClientZkProof: true,
    receipt: data.receipt,
    session: nextSession,
  };
}

export async function renameAgentUsernameWithPasskey(params: {
  newName: string;
  agentPronunciation?: string;
  challengeToken: string;
  passkeySignature: string;
}): Promise<{
  session: GoogleAuthSession;
  iwalletSuinsName: string;
  agentCallName: string;
  agentPronunciation: string;
  digest: string;
  suiscanTxUrl: string | null;
  receipt: any;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'rename username');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to rename iWallet username');
  }

  if (data.session?.token && data.session?.expiresAt) {
    storeSession(new URL(getBackendBaseUrl()).origin, data.session);
  }
  const existing = getStoredGoogleSession();
  const nextSession: GoogleAuthSession = {
    ...(existing || { gmail: data.session?.user?.gmail || '', authMode: 'google_oauth' }),
    iwalletSuinsName: data.iwalletSuinsName || null,
    iwalletSuinsNftId: null,
    suinsExplorerUrl: data.suiscanTxUrl || null,
    suinsTxDigest: data.digest || existing?.suinsTxDigest || null,
    gasStationTxDigest: data.digest || existing?.gasStationTxDigest || null,
    agentCallName: data.agentCallName || existing?.agentCallName || null,
    agentPronunciation: data.agentPronunciation || data.agentCallName || null,
  };
  saveGoogleSession(nextSession);

  return {
    session: nextSession,
    iwalletSuinsName: data.iwalletSuinsName,
    agentCallName: data.agentCallName,
    agentPronunciation: data.agentPronunciation,
    digest: data.digest || '',
    suiscanTxUrl: data.suiscanTxUrl || null,
    receipt: data.receipt,
  };
}

export interface PlatformDirectoryUser {
  username: string;
  handle: string;
  domain: string;
  identityId: string;
  callName: string | null;
  spelled: string;
  isSelf: boolean;
  isIWalletVault?: boolean;
  onChainVerified: true;
}

export async function fetchPlatformUsers(query?: string): Promise<{
  parentDomain: string;
  users: PlatformDirectoryUser[];
}> {
  const qs = query && query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  const res = await backendFetch(`${getBackendBaseUrl()}/api/platform-users${qs}`, {
    cache: 'no-store',
  });
  const data = await parseApiJsonResponse(res, 'fetch platform users');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to load platform users');
  }
  return {
    parentDomain: String(data.parentDomain || SUINS_PARENT_DOMAIN),
    users: Array.isArray(data.users) ? (data.users as PlatformDirectoryUser[]) : [],
  };
}

export async function deleteAgentWithPasskey(params: {
  challengeToken: string;
  passkeySignature: string;
  resetPasskeyAlso?: boolean;
}): Promise<{
  session: GoogleAuthSession;
  releasedSuinsName: string | null;
  deletedIdentityId: string;
  digest: string;
  suiscanTxUrl: string | null;
  receipt: any;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/delete-agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challengeToken: params.challengeToken,
      passkeySignature: params.passkeySignature,
      resetPasskeyAlso: Boolean(params.resetPasskeyAlso),
    }),
  });
  const data = await parseApiJsonResponse(res, 'delete agent');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to delete Agent iWallet');
  }

  if (data.session?.token && data.session?.expiresAt) {
    storeSession(new URL(getBackendBaseUrl()).origin, data.session);
  }
  const existing = getStoredGoogleSession();
  const nextSession: GoogleAuthSession = {
    ...(existing || { gmail: data.session?.user?.gmail || '', authMode: 'google_oauth' }),
    ...(params.resetPasskeyAlso
      ? {
          passkeyAddress: null,
          passkeyPublicKey: null,
          passkeyCredentialId: null,
        }
      : {}),
    iwalletAgentName: null,
    iwalletIdentityId: null,
    iwalletObjectType: null,
    iwalletIdentityHashHex: null,
    iwalletSuinsName: null,
    iwalletSuinsNftId: null,
    suinsExplorerUrl: null,
    suinsTxDigest: null,
    activePolicy: null,
    onChainVerified: false,
    agentCallName: null,
    agentPronunciation: null,
    gasStationTxDigest: null,
  };
  saveGoogleSession(nextSession);

  return {
    session: nextSession,
    releasedSuinsName: data.releasedSuinsName || null,
    deletedIdentityId: data.deletedIdentityId,
    digest: data.digest || '',
    suiscanTxUrl: data.suiscanTxUrl || null,
    receipt: data.receipt,
  };
}

// =============================================================================
// PER-AGENT -> PER-USER DUAL MEMORY LAYER API HELPERS (SQL Facts + pgvector)
// =============================================================================

export interface AgentMemoryFactItem {
  id: number;
  agentIdentityId: string;
  userKey: string;
  category: string;
  factKey: string;
  factValue: string;
  confidence: number;
  importance: number;
  pinned: boolean;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSemanticMemoryItem {
  id: number;
  agentIdentityId: string;
  userKey: string;
  memoryType: string;
  content: string;
  summary: string | null;
  tags: string[];
  importance: number;
  accessCount: number;
  similarity?: number;
  hybridScore?: number;
  createdAt: string;
}

export interface AgentMemorySnapshot {
  scope: {
    agentIdentityId: string;
    userKey: string;
    userAddress: string | null;
    userGmail: string | null;
    agentLabel: string | null;
  };
  schemaReady: boolean;
  pgvectorRpcReady: boolean;
  missingReason: string | null;
  facts: AgentMemoryFactItem[];
  semanticMemories: AgentSemanticMemoryItem[];
}

export async function fetchAgentMemorySnapshot(): Promise<AgentMemorySnapshot> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory`, {
    cache: 'no-store',
  });
  const data = await parseApiJsonResponse(res, 'fetch agent memory');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to load agent memory');
  }
  return {
    scope: data.scope,
    schemaReady: Boolean(data.schemaReady),
    pgvectorRpcReady: Boolean(data.pgvectorRpcReady),
    missingReason: data.missingReason || null,
    facts: Array.isArray(data.facts) ? data.facts : [],
    semanticMemories: Array.isArray(data.semanticMemories) ? data.semanticMemories : [],
  };
}

export async function addAgentMemoryFact(params: {
  category?: string;
  factKey: string;
  factValue: string;
  semanticContext?: string;
}): Promise<{ fact: AgentMemoryFactItem; semanticMemory: AgentSemanticMemoryItem | null }> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory/facts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'save agent fact');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to save fact');
  }
  return {
    fact: data.fact,
    semanticMemory: data.semanticMemory || null,
  };
}

export async function searchAgentMemory(query: string): Promise<{
  facts: AgentMemoryFactItem[];
  semanticMemories: AgentSemanticMemoryItem[];
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const data = await parseApiJsonResponse(res, 'search agent memory');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to search agent memory');
  }
  return {
    facts: Array.isArray(data.facts) ? data.facts : [],
    semanticMemories: Array.isArray(data.semanticMemories) ? data.semanticMemories : [],
  };
}

export async function deleteAgentMemoryFact(id: number): Promise<void> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory/facts/${id}`, {
    method: 'DELETE',
  });
  const data = await parseApiJsonResponse(res, 'delete agent fact');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to delete fact');
  }
}

export async function deleteAgentSemanticMemory(id: number): Promise<void> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory/semantic/${id}`, {
    method: 'DELETE',
  });
  const data = await parseApiJsonResponse(res, 'delete semantic memory');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to delete semantic memory');
  }
}

export async function clearAllAgentMemory(): Promise<void> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory/clear`, {
    method: 'DELETE',
  });
  const data = await parseApiJsonResponse(res, 'clear agent memory');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to clear agent memory');
  }
}

export async function ingestAgentMemoryFile(params: {
  fileName: string;
  content: string;
}): Promise<{
  fileName: string;
  chunksStored: number;
  previewExcerpt: string;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/memory/ingest-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'ingest document into agent memory');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to embed file into agent memory');
  }
  return {
    fileName: String(data.fileName || params.fileName),
    chunksStored: Number(data.chunksStored || 0),
    previewExcerpt: String(data.previewExcerpt || ''),
  };
}

export async function fetchAccountHistory(params?: {
  target?: string;
  protocol?: string;
  action?: string;
  limit?: number;
  objCursor?: string | null;
  addrCursor?: string | null;
  rowOffset?: number;
}) {
  const qs = new URLSearchParams();
  if (params?.target && params.target.trim()) qs.set('target', params.target.trim());
  if (params?.protocol && params.protocol.trim()) qs.set('protocol', params.protocol.trim());
  if (params?.action && params.action.trim()) qs.set('action', params.action.trim());
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.objCursor) qs.set('objCursor', params.objCursor);
  if (params?.addrCursor) qs.set('addrCursor', params.addrCursor);
  if (params?.rowOffset !== undefined) qs.set('rowOffset', String(params.rowOffset));

  const queryStr = qs.toString() ? `?${qs.toString()}` : '';
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/history${queryStr}`, {
    cache: 'no-store',
  });
  const data = await parseApiJsonResponse(res, 'fetch account history');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to load transaction history');
  }
  const normalized = normalizeHistoryPanelData(data);
  if (!normalized) {
    throw new Error('Invalid history response payload');
  }
  return normalized;
}

/**
 * Passkey-verified migration off legacy Mysten Seal (`agent-seal`) custody to device-only
 * AES-256-GCM (`user-machine`) custody, optionally performing a one-time export before wipe.
 */
export async function migrateVaultOffSealToAes(params: {
  challengeToken: string;
  passkeySignature: string;
  requestOneTimeExport?: boolean;
}): Promise<{
  custodyMode: 'user-machine';
  requiresClientZkProof: true;
  wipedServerSealBlob: boolean;
  oneTimeExport: {
    zk_secret: string;
    salt: string;
    w: string;
    identityId: string;
    identityHashHex: string | null;
    passkeyAddress: string;
  } | null;
  identityId: string;
  passkeyAddress: string;
  session: GoogleAuthSession;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/migrate-to-aes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challengeToken: params.challengeToken,
      passkeySignature: params.passkeySignature,
      requestOneTimeExport: Boolean(params.requestOneTimeExport),
    }),
  });
  const data = await parseApiJsonResponse(res, 'migrate vault off Seal');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to migrate vault off Mysten Seal');
  }
  if (data.session?.token && data.session?.expiresAt) {
    storeSession(new URL(getBackendBaseUrl()).origin, data.session);
  }
  const existing = getStoredGoogleSession();
  const nextSession: GoogleAuthSession = {
    ...(existing || { gmail: data.session?.user?.gmail || '', authMode: 'google_oauth' }),
    custodyMode: 'user-machine',
    requiresClientZkProof: true,
    passkeyAddress: data.passkeyAddress || existing?.passkeyAddress || null,
    iwalletIdentityId: data.identityId || existing?.iwalletIdentityId || null,
  };
  saveGoogleSession(nextSession);

  return {
    custodyMode: 'user-machine',
    requiresClientZkProof: true,
    wipedServerSealBlob: Boolean(data.wipedServerSealBlob),
    oneTimeExport: data.oneTimeExport || null,
    identityId: String(data.identityId || nextSession.iwalletIdentityId || ''),
    passkeyAddress: String(data.passkeyAddress || nextSession.passkeyAddress || ''),
    session: nextSession,
  };
}

export async function unstageLegacyVaultBalances(): Promise<{
  alreadyClear: boolean;
  digest?: string;
  suiscanUrl?: string;
  suiscanAccountUrl: string;
  identityId: string;
  unstagedAssets: Array<{ bagKey: string; coinType: string; symbol: string; rawAmount: string }>;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/unstage-vault`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await parseApiJsonResponse(res, 'surface legacy vault balances on Suiscan');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return {
    alreadyClear: Boolean(data.alreadyClear),
    digest: data.digest ? String(data.digest) : undefined,
    suiscanUrl: data.suiscanUrl ? String(data.suiscanUrl) : undefined,
    suiscanAccountUrl: String(data.suiscanAccountUrl || ''),
    identityId: String(data.identityId || ''),
    unstagedAssets: Array.isArray(data.unstagedAssets) ? data.unstagedAssets : [],
  };
}

export interface PasskeyRebindStatusClient {
  gmail: string;
  oldVaultId: string | null;
  oldIdentityHashHex: string | null;
  oldPasskeyAddress: string | null;
  suinsName: string | null;
  agentCallName: string | null;
  agentPronunciation: string | null;
  storedPasskeyRpId: string | null;
  oldVaultHasFunds: boolean;
  oldVaultHoldings: Array<{
    symbol: string;
    coinType?: string;
    decimals?: number;
    formattedBalance: string;
    rawAmount: string;
  }>;
}

export interface PasskeyRebindZkSweepLegClient {
  intentToken: string;
  identityId: string;
  identityHashHex: string;
  action: string;
  asset: string;
  coinType: string;
  amountBase: string;
  amountFormatted: string;
  recipient: string;
  nonceHex: string;
  intentHashHex: string;
  intentCoinKey?: string;
}

export async function preparePasskeyRebindZkSweepApi(params: {
  destinationAddress: string;
  oldVaultId?: string;
}): Promise<{
  zkSweepTicket: string;
  oldVaultId: string;
  oldIdentityHashHex: string;
  destinationAddress: string;
  expiresAt: string;
  legs: PasskeyRebindZkSweepLegClient[];
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/prepare-zk-sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'prepare ZK balance recovery sweep');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function executePasskeyRebindZkSweepApi(params: {
  zkSweepTicket: string;
  proofs: Array<{
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
  }>;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  oldVaultId: string;
  destinationAddress: string;
  sweptHoldings: Array<{ symbol: string; coinType: string; formattedBalance: string; amountBase: string }>;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/execute-zk-sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute ZK balance recovery sweep');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function preparePasskeyRebindOwnerSweepApi(params: {
  destinationAddress: string;
  oldVaultId?: string;
}): Promise<{
  ownerSweepTicket: string;
  oldVaultId: string;
  ownerAddress: string;
  destinationAddress: string;
  txBytesBase64: string;
  expiresAt: string;
  holdings: Array<{ symbol: string; coinType: string; formattedBalance: string; amountBase: string }>;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/prepare-owner-sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'prepare Passkey owner balance sweep');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function executePasskeyRebindOwnerSweepApi(params: {
  ownerSweepTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}): Promise<{
  digest: string;
  suiscanUrl: string;
  oldVaultId: string;
  destinationAddress: string;
  sweptHoldings: Array<{ symbol: string; coinType: string; formattedBalance: string; amountBase: string }>;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/execute-owner-sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'execute Passkey owner balance sweep');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function getPasskeyRebindStatusApi(): Promise<PasskeyRebindStatusClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/status`, {
    cache: 'no-store',
  });
  const data = await parseApiJsonResponse(res, 'check Passkey domain recovery status');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data as PasskeyRebindStatusClient;
}

export async function requestPasskeyRebindChallengeApi(params: {
  newPasskeyAddress: string;
  newPasskeyPublicKey: string;
  newPasskeyCredentialId: string;
  newPasskeyRpId: string;
}): Promise<{
  rebindTicket: string;
  challengeMessage: string;
  newPasskeyAddress: string;
  newPasskeyRpId: string;
  expiresAt: string;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'request Passkey domain recovery challenge');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function completePasskeyRebindApi(params: {
  rebindTicket: string;
  newPasskeySignature: string;
  identityHashHex: string;
  identityHashLeHex: string;
  identityHashDec?: string;
  vkBytesHex?: string;
  acknowledgeOldVaultBalance?: boolean;
}): Promise<{
  passkeyAddress: string;
  iwalletIdentityId: string;
  iwalletIdentityHashHex: string;
  iwalletSuinsName: string | null;
  iwalletAgentName: string;
  agentCallName: string;
  agentPronunciation: string;
  passkeyRpId: string;
  previousVaultId: string | null;
  session: GoogleAuthSession;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/passkey-rebind/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseApiJsonResponse(res, 'complete Passkey domain recovery');
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  if (data.session?.token) {
    storeSession(new URL(getBackendBaseUrl()).origin, data.session);
  }
  const existing = getStoredGoogleSession();
  const nextSession: GoogleAuthSession = {
    ...(existing || { gmail: data.gmail || '', authMode: 'google_oauth' }),
    gmail: String(data.gmail || existing?.gmail || ''),
    passkeyAddress: String(data.passkeyAddress || ''),
    passkeyPublicKey: data.passkeyPublicKey
      ? String(data.passkeyPublicKey)
      : params.rebindTicket
        ? (() => {
            try {
              const p = JSON.parse(atob(params.rebindTicket.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
              return p.newPasskeyPublicKey || existing?.passkeyPublicKey || null;
            } catch {
              return existing?.passkeyPublicKey || null;
            }
          })()
        : existing?.passkeyPublicKey || null,
    passkeyCredentialId: data.passkeyCredentialId
      ? String(data.passkeyCredentialId)
      : params.rebindTicket
        ? (() => {
            try {
              const p = JSON.parse(atob(params.rebindTicket.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
              return p.newPasskeyCredentialId || existing?.passkeyCredentialId || null;
            } catch {
              return existing?.passkeyCredentialId || null;
            }
          })()
        : existing?.passkeyCredentialId || null,
    iwalletIdentityId: String(data.iwalletIdentityId || ''),
    iwalletIdentityHashHex: String(data.iwalletIdentityHashHex || ''),
    iwalletSuinsName: data.iwalletSuinsName ? String(data.iwalletSuinsName) : existing?.iwalletSuinsName || null,
    iwalletAgentName: data.iwalletAgentName ? String(data.iwalletAgentName) : existing?.iwalletAgentName || null,
    agentCallName: data.agentCallName ? String(data.agentCallName) : existing?.agentCallName || null,
    agentPronunciation: data.agentPronunciation ? String(data.agentPronunciation) : existing?.agentPronunciation || null,
    custodyMode: 'user-machine',
    requiresClientZkProof: true,
    onChainVerified: true,
  };
  saveGoogleSession(nextSession);
  return {
    passkeyAddress: String(data.passkeyAddress || ''),
    iwalletIdentityId: String(data.iwalletIdentityId || ''),
    iwalletIdentityHashHex: String(data.iwalletIdentityHashHex || ''),
    iwalletSuinsName: data.iwalletSuinsName ? String(data.iwalletSuinsName) : null,
    iwalletAgentName: String(data.iwalletAgentName || ''),
    agentCallName: String(data.agentCallName || ''),
    agentPronunciation: String(data.agentPronunciation || ''),
    passkeyRpId: String(data.passkeyRpId || ''),
    previousVaultId: data.previousVaultId ? String(data.previousVaultId) : null,
    session: nextSession,
  };
}
