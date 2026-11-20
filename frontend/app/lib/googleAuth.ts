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
  exchangeGoogleIdTokenForSession,
  getStoredBackendSessionUser,
  hasActiveGoogleAuthSession,
  revokeBackendSessionOnServer,
  storeSession,
} from './backendFetch';
import {
  bindLocalZkSecretToIdentityId,
  generateClientPoseidonIdentity,
  saveLocalZkSecret,
} from './zkClient';
import { normalizeBackendOrigin, parseApiJsonResponse } from './backendUrl';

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
  authMode: 'google_oauth';
}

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
  JWT: 'iwallet_google_id_token',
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

function readJwtClaims(): GoogleJwtClaims | null {
  if (typeof window === 'undefined') return null;
  const rawJwt =
    localStorage.getItem(STORAGE_KEYS.JWT) || sessionStorage.getItem(STORAGE_KEYS.JWT);
  if (!rawJwt) return null;
  try {
    return decodeGoogleIdToken(rawJwt);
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

/**
 * Queries Sui Testnet GraphQL via `/api/balance` to verify directly on-chain that `identityId`
 * is a live `::prototype::IIdentityV2` Move object and read its metadata, `owner`, and SUI balance.
 */
export async function verifyIIdentityOnChain(
  identityId: string
): Promise<OnChainIWalletVerification | null> {
  if (!identityId || !identityId.trim().startsWith('0x')) return null;
  try {
    const res = await fetch(
      `/api/balance?address=${encodeURIComponent(identityId.trim())}`,
      { cache: 'no-store' }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.error) return null;
    return {
      address: String(data.address || identityId),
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
  } catch {
    return null;
  }
}

/**
 * Reads the persisted Google OAuth + Passkey + `IIdentityV2` session from `localStorage`.
 * Never expires or clears `localStorage` automatically unless the user clicks Sign Out.
 */
export function getStoredGoogleSession(): GoogleAuthSession | null {
  if (typeof window === 'undefined') return null;
  if (!hasActiveGoogleAuthSession()) {
    return null;
  }

  const jwtClaims = readJwtClaims();
  const backendUser = getStoredBackendSessionUser();

  const gmail = (
    jwtClaims?.email ||
    backendUser?.gmail ||
    localStorage.getItem(STORAGE_KEYS.GMAIL) ||
    ''
  )
    .trim()
    .toLowerCase();

  if (!gmail || !gmail.includes('@')) return null;

  const rawIdentityId = (
    localStorage.getItem(STORAGE_KEYS.IWALLET_ID) ||
    backendUser?.agentId ||
    ''
  ).trim();
  const validIdentityId =
    rawIdentityId && rawIdentityId.startsWith('0x') ? rawIdentityId.toLowerCase() : null;

  const rawPasskey = (
    localStorage.getItem(STORAGE_KEYS.PASSKEY_ADDRESS) ||
    (backendUser?.address && backendUser.address !== validIdentityId ? backendUser.address : '') ||
    ''
  ).trim();
  const storedPubKey = localStorage.getItem(STORAGE_KEYS.PASSKEY_PUBKEY) || null;
  const storedCredId = localStorage.getItem(STORAGE_KEYS.PASSKEY_CRED_ID) || null;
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

  const rawSuins = localStorage.getItem(STORAGE_KEYS.IWALLET_SUINS) || null;
  const validSuins =
    rawSuins && rawSuins.toLowerCase().endsWith(`.${SUINS_PARENT_DOMAIN}`) ? rawSuins : null;

  let activePolicy: ActivePolicySummary | null = null;
  const rawPolicy = localStorage.getItem(STORAGE_KEYS.IWALLET_POLICY_JSON);
  if (rawPolicy) {
    try {
      activePolicy = JSON.parse(rawPolicy) as ActivePolicySummary;
    } catch {
      activePolicy = null;
    }
  }

  const verifiedFlag = localStorage.getItem(STORAGE_KEYS.IWALLET_VERIFIED);
  const onChainVerified =
    passkeyVerified && validIdentityId !== null
      ? verifiedFlag === null
        ? undefined
        : verifiedFlag === 'true'
      : false;
  const hasVerifiedVault = passkeyVerified && validIdentityId !== null && onChainVerified !== false;
  const scopedSuins = hasVerifiedVault ? validSuins : null;

  return {
    gmail,
    googleSub: jwtClaims?.sub || localStorage.getItem(STORAGE_KEYS.GOOGLE_SUB) || null,
    googleName:
      jwtClaims?.name ||
      backendUser?.name ||
      localStorage.getItem(STORAGE_KEYS.GOOGLE_NAME) ||
      null,
    googlePicture:
      jwtClaims?.picture ||
      backendUser?.picture ||
      localStorage.getItem(STORAGE_KEYS.GOOGLE_PICTURE) ||
      null,
    passkeyAddress: validPasskeyAddress,
    passkeyPublicKey: validPasskeyPublicKey,
    passkeyCredentialId: validPasskeyCredentialId,
    iwalletIdentityId: hasVerifiedVault ? validIdentityId : null,
    iwalletAgentName: hasVerifiedVault
      ? localStorage.getItem(STORAGE_KEYS.IWALLET_NAME) || backendUser?.agentName || null
      : null,
    iwalletObjectType: hasVerifiedVault
      ? localStorage.getItem(STORAGE_KEYS.IWALLET_OBJECT_TYPE) || null
      : null,
    iwalletIdentityHashHex: hasVerifiedVault
      ? localStorage.getItem(STORAGE_KEYS.IWALLET_HASH_HEX) || null
      : null,
    iwalletSuinsName: scopedSuins,
    iwalletSuinsNftId: scopedSuins ? localStorage.getItem(STORAGE_KEYS.SUINS_NFT_ID) : null,
    suinsExplorerUrl: scopedSuins ? localStorage.getItem(STORAGE_KEYS.SUINS_EXPLORER_URL) : null,
    suinsTxDigest: scopedSuins ? localStorage.getItem(STORAGE_KEYS.SUINS_TX_DIGEST) : null,
    custodyMode: hasVerifiedVault
      ? (localStorage.getItem(STORAGE_KEYS.CUSTODY_MODE) as GoogleAuthSession['custodyMode']) ||
        null
      : null,
    requiresClientZkProof: hasVerifiedVault
      ? localStorage.getItem(STORAGE_KEYS.REQUIRES_CLIENT_PROOF) === 'true'
      : false,
    activePolicy: hasVerifiedVault ? activePolicy : null,
    onChainVerified: Boolean(hasVerifiedVault && onChainVerified),
    agentCallName: hasVerifiedVault ? localStorage.getItem(STORAGE_KEYS.AGENT_CALL_NAME) || null : null,
    agentPronunciation: hasVerifiedVault
      ? localStorage.getItem(STORAGE_KEYS.AGENT_PRONUNCIATION) || null
      : null,
    gasStationTxDigest: scopedSuins ? localStorage.getItem(STORAGE_KEYS.GAS_DIGEST) : null,
    authMode: 'google_oauth',
  };
}

export function saveGoogleSession(session: GoogleAuthSession): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(STORAGE_KEYS.GMAIL, session.gmail);
  localStorage.setItem(STORAGE_KEYS.AUTH_MODE, 'google_oauth');

  if (session.googleSub) {
    localStorage.setItem(STORAGE_KEYS.GOOGLE_SUB, session.googleSub);
  }
  if (session.googleName) {
    localStorage.setItem(STORAGE_KEYS.GOOGLE_NAME, session.googleName);
  }
  if (session.googlePicture) {
    localStorage.setItem(STORAGE_KEYS.GOOGLE_PICTURE, session.googlePicture);
  }

  if (session.passkeyAddress && /^0x[0-9a-f]{64}$/i.test(session.passkeyAddress)) {
    localStorage.setItem(STORAGE_KEYS.PASSKEY_ADDRESS, session.passkeyAddress.toLowerCase());
  } else if (session.passkeyAddress === null) {
    localStorage.removeItem(STORAGE_KEYS.PASSKEY_ADDRESS);
  }

  if (session.passkeyPublicKey) {
    localStorage.setItem(STORAGE_KEYS.PASSKEY_PUBKEY, session.passkeyPublicKey);
  } else if (session.passkeyPublicKey === null) {
    localStorage.removeItem(STORAGE_KEYS.PASSKEY_PUBKEY);
  }

  if (session.passkeyCredentialId) {
    localStorage.setItem(STORAGE_KEYS.PASSKEY_CRED_ID, session.passkeyCredentialId);
  } else if (session.passkeyCredentialId === null) {
    localStorage.removeItem(STORAGE_KEYS.PASSKEY_CRED_ID);
  }

  if (session.iwalletIdentityId && session.iwalletIdentityId.startsWith('0x')) {
    localStorage.setItem(STORAGE_KEYS.IWALLET_ID, session.iwalletIdentityId.toLowerCase());
  } else {
    localStorage.removeItem(STORAGE_KEYS.IWALLET_ID);
  }

  if (session.iwalletAgentName) {
    localStorage.setItem(STORAGE_KEYS.IWALLET_NAME, session.iwalletAgentName);
  } else if (session.iwalletAgentName === null) {
    localStorage.removeItem(STORAGE_KEYS.IWALLET_NAME);
  }

  if (session.iwalletObjectType) {
    localStorage.setItem(STORAGE_KEYS.IWALLET_OBJECT_TYPE, session.iwalletObjectType);
  } else if (session.iwalletObjectType === null) {
    localStorage.removeItem(STORAGE_KEYS.IWALLET_OBJECT_TYPE);
  }

  if (session.iwalletIdentityHashHex) {
    localStorage.setItem(STORAGE_KEYS.IWALLET_HASH_HEX, session.iwalletIdentityHashHex);
  } else if (session.iwalletIdentityHashHex === null) {
    localStorage.removeItem(STORAGE_KEYS.IWALLET_HASH_HEX);
  }

  if (session.activePolicy) {
    localStorage.setItem(STORAGE_KEYS.IWALLET_POLICY_JSON, JSON.stringify(session.activePolicy));
  } else if (session.activePolicy === null) {
    localStorage.removeItem(STORAGE_KEYS.IWALLET_POLICY_JSON);
  }

  if (typeof session.onChainVerified === 'boolean') {
    localStorage.setItem(STORAGE_KEYS.IWALLET_VERIFIED, String(session.onChainVerified));
  }

  if (
    session.iwalletSuinsName &&
    session.iwalletSuinsName.toLowerCase().endsWith(`.${SUINS_PARENT_DOMAIN}`)
  ) {
    localStorage.setItem(STORAGE_KEYS.IWALLET_SUINS, session.iwalletSuinsName);
  } else {
    localStorage.removeItem(STORAGE_KEYS.IWALLET_SUINS);
  }

  if (session.iwalletSuinsNftId) {
    localStorage.setItem(STORAGE_KEYS.SUINS_NFT_ID, session.iwalletSuinsNftId);
  } else if (session.iwalletSuinsNftId === null) {
    localStorage.removeItem(STORAGE_KEYS.SUINS_NFT_ID);
  }

  if (session.suinsExplorerUrl) {
    localStorage.setItem(STORAGE_KEYS.SUINS_EXPLORER_URL, session.suinsExplorerUrl);
  } else if (session.suinsExplorerUrl === null) {
    localStorage.removeItem(STORAGE_KEYS.SUINS_EXPLORER_URL);
  }

  if (session.suinsTxDigest) {
    localStorage.setItem(STORAGE_KEYS.SUINS_TX_DIGEST, session.suinsTxDigest);
  } else if (session.suinsTxDigest === null) {
    localStorage.removeItem(STORAGE_KEYS.SUINS_TX_DIGEST);
  }

  if (session.custodyMode) {
    localStorage.setItem(STORAGE_KEYS.CUSTODY_MODE, session.custodyMode);
  } else if (session.custodyMode === null) {
    localStorage.removeItem(STORAGE_KEYS.CUSTODY_MODE);
  }

  if (typeof session.requiresClientZkProof === 'boolean') {
    localStorage.setItem(STORAGE_KEYS.REQUIRES_CLIENT_PROOF, String(session.requiresClientZkProof));
  } else if (session.custodyMode === 'agent-seal') {
    localStorage.setItem(STORAGE_KEYS.REQUIRES_CLIENT_PROOF, 'false');
  } else if (session.custodyMode === 'user-machine') {
    localStorage.setItem(STORAGE_KEYS.REQUIRES_CLIENT_PROOF, 'true');
  }

  if (session.agentCallName && session.agentCallName.trim()) {
    localStorage.setItem(STORAGE_KEYS.AGENT_CALL_NAME, session.agentCallName.trim());
  } else if (session.agentCallName === null) {
    localStorage.removeItem(STORAGE_KEYS.AGENT_CALL_NAME);
  }

  if (session.agentPronunciation && session.agentPronunciation.trim()) {
    localStorage.setItem(STORAGE_KEYS.AGENT_PRONUNCIATION, session.agentPronunciation.trim());
  } else if (session.agentPronunciation === null) {
    localStorage.removeItem(STORAGE_KEYS.AGENT_PRONUNCIATION);
  }

  if (session.gasStationTxDigest && session.iwalletSuinsName) {
    localStorage.setItem(STORAGE_KEYS.GAS_DIGEST, session.gasStationTxDigest);
  } else {
    localStorage.removeItem(STORAGE_KEYS.GAS_DIGEST);
  }

  window.dispatchEvent(new CustomEvent('iwallet-session-changed', { detail: { session } }));

  if (
    isValidPasskeyCredential(session) &&
    session.iwalletIdentityId &&
    session.iwalletIdentityId.startsWith('0x')
  ) {
    backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userAddress: session.passkeyAddress,
        gmail: session.gmail || '',
        authMode: 'google-passkey',
        iwalletAgentName: session.iwalletAgentName || '',
        iwalletIdentityId: session.iwalletIdentityId || '',
        iwalletSuinsName: session.iwalletSuinsName || '',
        agentCallName: session.agentCallName || '',
        agentPronunciation: session.agentPronunciation || '',
        gasStationTxDigest: session.gasStationTxDigest || '',
      }),
    }).catch(() => {});
  }
}

export function clearGoogleSession(): void {
  if (typeof window === 'undefined') return;
  try {
    const backendOrigin = new URL(getBackendBaseUrl()).origin;
    void revokeBackendSessionOnServer(backendOrigin);
  } catch {
    clearBackendSession();
  }
  localStorage.removeItem('iwallet_oauth_tx');
  sessionStorage.removeItem('iwallet_oauth_tx');
  Object.values(STORAGE_KEYS).forEach((k) => {
    localStorage.removeItem(k);
    sessionStorage.removeItem(k);
  });
  window.dispatchEvent(new CustomEvent('iwallet-session-changed', { detail: { session: null } }));
}

function resolveWebAuthnRpId(): string {
  return (process.env.NEXT_PUBLIC_WEBAUTHN_RP_ID || window.location.hostname).trim();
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
      const localHint =
        host === 'localhost' || host === '127.0.0.1'
          ? ' Passkeys are domain-bound by W3C WebAuthn—if this vault Passkey was created on your online domain, authorize guardrails from that domain (or test with a fresh localhost account).'
          : '';
      return new Error(
        `Passkey authentication was cancelled or timed out on "${host}". Confirm Face ID / Touch ID / device Passkey to authorize this change.${localHint}`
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

function createPasskeySigner(passkeyPublicKey: string): PasskeyKeypair {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error('WebAuthn Passkeys are not supported in this browser.');
  }
  const cleanPk = (passkeyPublicKey || '').trim();
  if (!cleanPk) {
    throw new Error('Missing Passkey public key. Recover or create a Passkey profile first.');
  }
  const pk = new PasskeyPublicKey(cleanPk);
  const provider = new BrowserPasskeyProvider('iWallet', {
    rp: {
      name: 'iWallet',
      id: resolveWebAuthnRpId(),
    },
    timeout: 180_000,
    authenticatorSelection: {
      userVerification: 'preferred',
    },
  });
  return new PasskeyKeypair(pk.toRawBytes(), provider);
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
  passkeyPublicKey: string
): Promise<string> {
  try {
    const signer = createPasskeySigner(passkeyPublicKey);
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
  passkeyPublicKey: string
): Promise<string> {
  return signSponsoredPasskeyTransaction(txBytesBase64, passkeyPublicKey);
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

  localStorage.setItem(STORAGE_KEYS.PASSKEY_ADDRESS, passkeyAddress);
  localStorage.setItem(STORAGE_KEYS.PASSKEY_PUBKEY, passkeyPublicKey);
  localStorage.setItem(STORAGE_KEYS.PASSKEY_CRED_ID, capturedCredentialId);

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
  expectedPasskeyPublicKey?: string | null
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
      id: resolveWebAuthnRpId(),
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

  localStorage.setItem(STORAGE_KEYS.PASSKEY_ADDRESS, passkeyAddress);
  localStorage.setItem(STORAGE_KEYS.PASSKEY_PUBKEY, passkeyPublicKey);
  localStorage.setItem(STORAGE_KEYS.PASSKEY_CRED_ID, capturedCredentialId);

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
  await exchangeGoogleIdTokenForSession(backendOrigin, {
    idToken: jwt,
    nonce: pendingTx.nonce,
    intent: pendingTx.intent,
  });

  localStorage.setItem(STORAGE_KEYS.GMAIL, gmail);
  if (googleSub) localStorage.setItem(STORAGE_KEYS.GOOGLE_SUB, googleSub);
  if (googleName) localStorage.setItem(STORAGE_KEYS.GOOGLE_NAME, googleName);
  if (googlePicture) localStorage.setItem(STORAGE_KEYS.GOOGLE_PICTURE, googlePicture);

  try {
    const checkRes = await backendFetch(`${getBackendBaseUrl()}/api/user-account`);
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
            authMode: 'google_oauth',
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
    // Proceed with authenticated Google session; onboarding modal provisions Passkey + IIdentityV2
  }

  const storedAddr = localStorage.getItem(STORAGE_KEYS.PASSKEY_ADDRESS) || null;
  const storedPub = localStorage.getItem(STORAGE_KEYS.PASSKEY_PUBKEY) || null;
  const storedCred = localStorage.getItem(STORAGE_KEYS.PASSKEY_CRED_ID) || null;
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
    authMode: 'google_oauth',
  };
  saveGoogleSession(initialSession);

  return {
    session: initialSession,
    result: null,
    receipt: null,
    portfolio: null,
  };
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

  const effectiveSealMode = params.sealMode || 'agent-seal';
  // Generate Poseidon identity locally; in autonomous 'agent-seal' mode we also Seal-encrypt for MCP execution.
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

  const chainCheck = mintedIdentityId ? await verifyIIdentityOnChain(mintedIdentityId) : null;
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
    authMode: 'google_oauth',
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
export async function executePendingZkIntent(proof: {
  intentToken: string;
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}): Promise<{
  ok: boolean;
  action: string;
  result: any;
  receipt: any;
  error?: string;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/zk/execute-intent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(proof),
  });
  const data = await parseApiJsonResponse(res, 'ZK intent execution');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to execute ZK-authorized intent');
  }
  return data;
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
  action: 'rename_username' | 'delete_agent',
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

export async function fetchAccountHoldings(): Promise<{
  identityId: string;
  passkeyAddress: string;
  iwalletSuinsName: string | null;
  hasAssets: boolean;
  holdings: VaultHoldingSummary[];
  activePolicy?: ActivePolicySummary | null;
  coinPolicies?: CoinPolicySummary[];
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/account/holdings`, { cache: 'no-store' });
  const data = await parseApiJsonResponse(res, 'vault holdings');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Failed to inspect live Agent vault holdings on Sui Testnet');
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
        budgetCapAmount: number;
        coinType?: string;
        symbol?: string;
        expirationDays?: number;
      }
): Promise<{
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
  previousBudgetCapMist: string;
  previousAmountSpentMist: string;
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
  const { normalizeHistoryPanelData } = await import('./historyVoiceCommands');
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
