'use client';

import type { Keypair } from '@stellar/stellar-sdk';
import { backendFetch } from './backendFetch';
import { resolveWebAuthnRpId } from './googleAuth';
import { BACKEND_URL, type StellarNetworkId } from '../utils/constants';

/** NIST P-256 (secp256r1) group order N and half-order N/2 for CAP-0051 low-S normalization. */
const SECP256R1_N =
  0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const SECP256R1_HALF_N = SECP256R1_N >> 1n;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, '').trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function bigIntTo32Bytes(v: bigint): Uint8Array {
  const hex = v.toString(16).padStart(64, '0');
  return hexToBytes(hex);
}

/**
 * Converts a WebAuthn ASN.1 DER-encoded ECDSA P-256 signature into a canonical 64-byte
 * low-S raw signature (`r(32) || s(32)`) required by Stellar CAP-0051 `secp256r1_verify`.
 */
export function normalizeWebAuthnDerSignatureToLowS64(derBytes: Uint8Array): Uint8Array {
  let pos = 0;
  if (derBytes[pos++] !== 0x30) {
    throw new Error('Invalid WebAuthn ECDSA DER signature: missing SEQUENCE tag.');
  }
  let seqLen = derBytes[pos++]!;
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) {
      seqLen = (seqLen << 8) | derBytes[pos++]!;
    }
  }
  if (derBytes[pos++] !== 0x02) {
    throw new Error('Invalid WebAuthn ECDSA DER signature: missing R INTEGER tag.');
  }
  const rLen = derBytes[pos++]!;
  const rRaw = derBytes.slice(pos, pos + rLen);
  pos += rLen;

  if (derBytes[pos++] !== 0x02) {
    throw new Error('Invalid WebAuthn ECDSA DER signature: missing S INTEGER tag.');
  }
  const sLen = derBytes[pos++]!;
  const sRaw = derBytes.slice(pos, pos + sLen);

  const r = bytesToBigInt(rRaw);
  let s = bytesToBigInt(sRaw);
  if (r <= 0n || r >= SECP256R1_N || s <= 0n || s >= SECP256R1_N) {
    throw new Error('WebAuthn ECDSA P-256 signature scalar out of range.');
  }
  if (s > SECP256R1_HALF_N) {
    s = SECP256R1_N - s;
  }

  const out = new Uint8Array(64);
  out.set(bigIntTo32Bytes(r), 0);
  out.set(bigIntTo32Bytes(s), 32);
  return out;
}

/**
 * Extracts the uncompressed 65-byte SEC1 P-256 public key (`0x04 || x(32) || y(32)`)
 * from an SPKI DER public key returned by `AuthenticatorAttestationResponse.getPublicKey()`.
 */
export function extractUncompressedP256FromSpki(spkiDer: Uint8Array): Uint8Array {
  if (spkiDer.length < 65) {
    throw new Error('SPKI public key too short to contain an uncompressed P-256 key.');
  }
  const tail = spkiDer.slice(spkiDer.length - 65);
  if (tail[0] !== 0x04) {
    throw new Error('Expected uncompressed SEC1 P-256 key (0x04 prefix) in WebAuthn SPKI.');
  }
  return tail;
}

export interface CreatedSorobanPasskeyCredential {
  credentialIdBase64Url: string;
  credentialIdHex: string;
  publicKeySec1Hex: string;
  rpId: string;
}

/**
 * Creates a hardware-backed WebAuthn P-256 (ES256 / secp256r1) Passkey specifically usable
 * as an on-chain CAP-0051 Soroban Custom Account signer.
 */
export async function createSorobanPasskeyCredential(
  gmail: string,
  displayName?: string | null
): Promise<CreatedSorobanPasskeyCredential> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error('WebAuthn Passkeys are not supported in this browser.');
  }
  const rpId = resolveWebAuthnRpId();
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userIdBytes = new TextEncoder().encode(`stellar:${gmail.trim().toLowerCase()}`);

  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'iWallet Stellar Vault', id: rpId },
      user: {
        id: toArrayBuffer(userIdBytes),
        name: gmail.trim().toLowerCase(),
        displayName: displayName || gmail,
      },
      challenge: toArrayBuffer(challenge),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }], // ES256 (secp256r1)
      authenticatorSelection: {
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'preferred',
      },
      timeout: 180_000,
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;

  if (!cred) {
    throw new Error('Passkey creation was cancelled.');
  }
  const resp = cred.response as AuthenticatorAttestationResponse;
  const spkiBuf = typeof resp.getPublicKey === 'function' ? resp.getPublicKey() : null;
  if (!spkiBuf) {
    throw new Error(
      'This browser did not expose AuthenticatorAttestationResponse.getPublicKey(). Use modern Chrome, Safari, Edge, or Brave.'
    );
  }
  const rawId = new Uint8Array(cred.rawId);
  const pubkeySec1 = extractUncompressedP256FromSpki(new Uint8Array(spkiBuf));

  return {
    credentialIdBase64Url: bytesToBase64Url(rawId),
    credentialIdHex: bytesToHex(rawId),
    publicKeySec1Hex: bytesToHex(pubkeySec1),
    rpId,
  };
}

/**
 * Prompts the user's hardware P-256 Passkey to sign a Soroban `signature_payload` (32-byte digest)
 * for on-chain CAP-0051 `__check_auth` verification.
 */
export async function signSorobanChallengeWithPasskey(params: {
  challengeBase64Url: string;
  credentialIdHex?: string | null;
}): Promise<{
  credentialIdHex: string;
  authenticatorDataHex: string;
  clientDataJsonHex: string;
  signature64Hex: string;
}> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error('WebAuthn Passkeys are not supported in this browser.');
  }
  const challengeBytes = base64UrlToBytes(params.challengeBase64Url);
  const allowCredentials: PublicKeyCredentialDescriptor[] | undefined = params.credentialIdHex
    ? [{ type: 'public-key', id: toArrayBuffer(hexToBytes(params.credentialIdHex)) }]
    : undefined;

  const assertion = (await navigator.credentials.get({
    publicKey: {
      rpId: resolveWebAuthnRpId(),
      challenge: toArrayBuffer(challengeBytes),
      ...(allowCredentials ? { allowCredentials } : {}),
      userVerification: 'preferred',
      timeout: 180_000,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error('Passkey authorization was cancelled.');
  }
  const resp = assertion.response as AuthenticatorAssertionResponse;
  const rawId = new Uint8Array(assertion.rawId);
  const authData = new Uint8Array(resp.authenticatorData);
  const clientData = new Uint8Array(resp.clientDataJSON);
  const lowS64 = normalizeWebAuthnDerSignatureToLowS64(new Uint8Array(resp.signature));

  return {
    credentialIdHex: bytesToHex(rawId),
    authenticatorDataHex: bytesToHex(authData),
    clientDataJsonHex: bytesToHex(clientData),
    signature64Hex: bytesToHex(lowS64),
  };
}

/**
 * Signs a Soroban `signature_payload` using the optional domain-independent backup Recovery Ed25519
 * keypair (allowed on-chain ONLY for `add_passkey`, `set_paused`, `owner_withdraw`, and `accept_owner`).
 */
export function signSorobanChallengeWithRecoveryEd25519(params: {
  signaturePayloadHex: string;
  keypair: Keypair;
}): {
  publicKeyHex: string;
  signature64Hex: string;
} {
  const payload = Buffer.from(params.signaturePayloadHex.replace(/^0x/i, ''), 'hex');
  const sig = params.keypair.sign(payload);
  return {
    publicKeyHex: bytesToHex(new Uint8Array(params.keypair.rawPublicKey())),
    signature64Hex: bytesToHex(new Uint8Array(sig)),
  };
}

export async function getStellarPasskeyAccountApi(
  passkeyAccountId: string,
  network: StellarNetworkId = 'mainnet'
) {
  const res = await backendFetch(
    `${BACKEND_URL}/api/stellar/passkey/${encodeURIComponent(passkeyAccountId)}?network=${encodeURIComponent(network)}`,
    { cache: 'no-store' }
  );
  const data = await res.json();
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function deployStellarPasskeyAccountApi(params: {
  credentialIdHex: string;
  publicKeySec1Hex: string;
  recoveryEd25519?: string | null;
  network?: StellarNetworkId;
}) {
  const res = await backendFetch(`${BACKEND_URL}/api/stellar/passkey/deploy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function executeStellarPasskeyGuardedActionApi(params: {
  passkeyAccountId: string;
  credentialIdHex?: string | null;
  action:
    | 'create_vault'
    | 'update_vault_policy'
    | 'set_token_policy'
    | 'set_paused'
    | 'rotate_identity'
    | 'owner_withdraw'
    | 'propose_owner'
    | 'accept_owner'
    | 'cancel_owner_transfer'
    | 'add_passkey'
    | 'remove_passkey'
    | 'set_recovery_signer';
  vaultContractId?: string;
  payload?: Record<string, unknown>;
  network?: StellarNetworkId;
  recoveryKeypair?: Keypair | null;
}) {
  const prepRes = await backendFetch(`${BACKEND_URL}/api/stellar/passkey/prepare-action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      passkeyAccountId: params.passkeyAccountId,
      action: params.action,
      vaultContractId: params.vaultContractId,
      payload: params.payload || {},
      network: params.network || 'mainnet',
    }),
  });
  const prepared = await prepRes.json();
  if (!prepRes.ok || !prepared?.ok) {
    throw new Error(prepared?.message || prepared?.error || `HTTP ${prepRes.status}`);
  }

  const submitBody: Record<string, unknown> = {
    authTicket: prepared.authTicket,
  };
  if (params.recoveryKeypair) {
    submitBody.signatureType = 'recovery_ed25519';
    submitBody.recoveryEd25519 = signSorobanChallengeWithRecoveryEd25519({
      signaturePayloadHex: prepared.signaturePayloadHex,
      keypair: params.recoveryKeypair,
    });
  } else {
    submitBody.signatureType = 'webauthn';
    submitBody.webauthn = await signSorobanChallengeWithPasskey({
      challengeBase64Url: prepared.challengeBase64Url,
      credentialIdHex: params.credentialIdHex,
    });
  }

  const subRes = await backendFetch(`${BACKEND_URL}/api/stellar/passkey/submit-action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(submitBody),
  });
  const submitted = await subRes.json();
  if (!subRes.ok || !submitted?.ok) {
    throw new Error(submitted?.message || submitted?.error || `HTTP ${subRes.status}`);
  }
  return submitted;
}
