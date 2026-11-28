export type ZkBackupAadScope = 'identityHashHex:v1';

export interface DirectZkSecretExportFile {
  format: 'iwallet-zk-secret-v1';
  zk_secret: string;
  salt: string;
  w?: string;
  identityHashHex?: string;
  identityHashLeHex?: string;
  identityHashDec?: string;
  passkeyAddress?: string;
  identityId?: string | null;
  exportedAt: string;
}

export interface EncryptedZkBackupFile {
  format: 'iwallet-zk-backup-v1';
  passkeyAddress: string;
  identityId: string | null;
  identityHashHex: string;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltHex: string;
  ivHex: string;
  ciphertextHex: string;
  exportedAt: string;
  aadScope?: ZkBackupAadScope;
}

export type ParsedZkKeyImport =
  | { kind: 'direct'; secret: DirectZkSecretExportFile }
  | { kind: 'legacy-encrypted'; backup: EncryptedZkBackupFile };

export const DIRECT_SECRET_CODE_PREFIX = 'iwallet-secret-v1:';
export const ENCRYPTED_BACKUP_CODE_PREFIX = 'iwallet-key-v1:';

function isEvenHex(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const clean = value.trim().replace(/^0x/i, '');
  return clean.length > 0 && clean.length % 2 === 0 && /^[0-9a-f]+$/i.test(clean);
}

function isNonNegativeDecimalString(value: unknown): value is string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    return false;
  }
  const clean = String(value).trim();
  return /^[0-9]+$/.test(clean);
}

function utf8ToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUtf8(encoded: string): string {
  const clean = encoded.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) {
    throw new Error('ZK key string contains invalid characters.');
  }
  const padLen = (4 - (clean.length % 4)) % 4;
  const padded = clean + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Validates a passwordless direct ZK secret payload (`iwallet-zk-secret-v1` or raw `{ zk_secret, salt }` JSON).
 */
export function validateDirectZkSecretPayload(raw: unknown): DirectZkSecretExportFile {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid iWallet ZK secret payload.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== undefined && obj.format !== 'iwallet-zk-secret-v1') {
    throw new Error(`Unsupported ZK secret file format: ${String(obj.format)}`);
  }
  const rawSecret = obj.zk_secret ?? obj.zkSecret;
  const rawSalt = obj.salt;
  if (!isNonNegativeDecimalString(rawSecret) || !isNonNegativeDecimalString(rawSalt)) {
    throw new Error('ZK secret file is missing valid zk_secret or salt fields.');
  }
  const wVal = obj.w !== undefined && obj.w !== null && String(obj.w).trim()
    ? String(obj.w).trim()
    : undefined;
  if (wVal !== undefined && !/^[0-9]+$/.test(wVal)) {
    throw new Error('ZK secret file contains an invalid witness field (w).');
  }

  const rawHashHex =
    typeof obj.identityHashHex === 'string' && obj.identityHashHex.trim()
      ? obj.identityHashHex.trim().toLowerCase()
      : undefined;
  const rawHashLeHex =
    typeof obj.identityHashLeHex === 'string' && obj.identityHashLeHex.trim()
      ? obj.identityHashLeHex.trim().replace(/^0x/i, '').toLowerCase()
      : undefined;
  const rawHashDec =
    obj.identityHashDec !== undefined && obj.identityHashDec !== null && String(obj.identityHashDec).trim()
      ? String(obj.identityHashDec).trim()
      : undefined;

  return {
    format: 'iwallet-zk-secret-v1',
    zk_secret: String(rawSecret).trim(),
    salt: String(rawSalt).trim(),
    ...(wVal ? { w: wVal } : {}),
    ...(rawHashHex ? { identityHashHex: rawHashHex.startsWith('0x') ? rawHashHex : `0x${rawHashHex}` } : {}),
    ...(rawHashLeHex ? { identityHashLeHex: rawHashLeHex } : {}),
    ...(rawHashDec ? { identityHashDec: rawHashDec } : {}),
    ...(typeof obj.passkeyAddress === 'string' && obj.passkeyAddress.trim()
      ? { passkeyAddress: obj.passkeyAddress.trim().toLowerCase() }
      : {}),
    identityId:
      typeof obj.identityId === 'string' && obj.identityId.trim()
        ? obj.identityId.trim().toLowerCase()
        : null,
    exportedAt:
      typeof obj.exportedAt === 'string' && obj.exportedAt.trim()
        ? obj.exportedAt.trim()
        : new Date().toISOString(),
  };
}

/**
 * Encodes a direct `DirectZkSecretExportFile` into a compact copy/paste-safe
 * `iwallet-secret-v1:<base64url>` string for 1-click transfer between devices.
 */
export function serializeDirectZkSecretCode(secret: DirectZkSecretExportFile): string {
  const validated = validateDirectZkSecretPayload(secret);
  const payload = JSON.stringify(validated);
  return `${DIRECT_SECRET_CODE_PREFIX}${utf8ToBase64Url(payload)}`;
}

export function validateEncryptedBackupPayload(raw: unknown): EncryptedZkBackupFile {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid iWallet backup payload.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== 'iwallet-zk-backup-v1') {
    throw new Error('Invalid iWallet backup file format.');
  }
  if (obj.kdf && obj.kdf !== 'PBKDF2-SHA256') {
    throw new Error(`Unsupported backup key derivation format: ${String(obj.kdf)}`);
  }
  const iterations = Number(obj.iterations ?? 210_000);
  if (!Number.isFinite(iterations) || iterations < 100_000) {
    throw new Error('Invalid KDF iteration count in backup payload.');
  }
  if (!isEvenHex(obj.saltHex) || !isEvenHex(obj.ivHex) || !isEvenHex(obj.ciphertextHex)) {
    throw new Error('Encrypted key backup is missing salt, IV, or ciphertext.');
  }
  if (typeof obj.identityHashHex !== 'string' || !obj.identityHashHex.trim()) {
    throw new Error('Encrypted key backup is missing identityHashHex.');
  }

  let aadScope: ZkBackupAadScope | undefined;
  if (obj.aadScope !== undefined) {
    if (obj.aadScope !== 'identityHashHex:v1') {
      throw new Error(`Unsupported backup AAD scope: ${String(obj.aadScope)}`);
    }
    aadScope = 'identityHashHex:v1';
  }

  return {
    format: 'iwallet-zk-backup-v1',
    passkeyAddress:
      typeof obj.passkeyAddress === 'string' ? obj.passkeyAddress.trim().toLowerCase() : '',
    identityId:
      typeof obj.identityId === 'string' && obj.identityId.trim()
        ? obj.identityId.trim().toLowerCase()
        : null,
    identityHashHex: obj.identityHashHex.trim().toLowerCase(),
    kdf: 'PBKDF2-SHA256',
    iterations: Math.round(iterations),
    saltHex: String(obj.saltHex).trim(),
    ivHex: String(obj.ivHex).trim(),
    ciphertextHex: String(obj.ciphertextHex).trim(),
    exportedAt:
      typeof obj.exportedAt === 'string' && obj.exportedAt.trim()
        ? obj.exportedAt.trim()
        : new Date().toISOString(),
    ...(aadScope ? { aadScope } : {}),
  };
}

/**
 * Legacy helper kept for backward-compatible parsing/testing of older password-encrypted backups.
 */
export function serializeEncryptedBackupCode(backup: EncryptedZkBackupFile): string {
  const validated = validateEncryptedBackupPayload(backup);
  const payload = JSON.stringify(validated);
  return `${ENCRYPTED_BACKUP_CODE_PREFIX}${utf8ToBase64Url(payload)}`;
}

/**
 * Parses legacy password-encrypted `.iwallet-key.json` JSON or `iwallet-key-v1:...` codes.
 */
export function parseEncryptedBackupInput(rawInput: string): EncryptedZkBackupFile {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Paste a ZK key or select your .iwallet-key.json file first.');
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith(ENCRYPTED_BACKUP_CODE_PREFIX)) {
    const encoded = trimmed.slice(ENCRYPTED_BACKUP_CODE_PREFIX.length);
    const decodedJson = base64UrlToUtf8(encoded);
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodedJson);
    } catch {
      throw new Error('Legacy recovery code could not be parsed as a valid key backup.');
    }
    return validateEncryptedBackupPayload(parsed);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(
      'Unrecognized backup format. Expected a .iwallet-key.json file or iwallet-secret-v1:... key.'
    );
  }
  return validateEncryptedBackupPayload(parsed);
}

/**
 * Unified auto-detecting parser for ZK key imports:
 * - Direct passwordless `iwallet-secret-v1:...` strings
 * - Direct passwordless `iwallet-zk-secret-v1` `.iwallet-key.json` files (or raw `{ zk_secret, salt }` JSON)
 * - Legacy password-encrypted `iwallet-key-v1:...` strings or `iwallet-zk-backup-v1` files
 */
export function parseZkKeyImportInput(rawInput: string): ParsedZkKeyImport {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Paste your ZK secret or select your .iwallet-key.json file first.');
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith(DIRECT_SECRET_CODE_PREFIX)) {
    const encoded = trimmed.slice(DIRECT_SECRET_CODE_PREFIX.length);
    const decodedJson = base64UrlToUtf8(encoded);
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodedJson);
    } catch {
      throw new Error('ZK secret code could not be parsed as valid JSON.');
    }
    return { kind: 'direct', secret: validateDirectZkSecretPayload(parsed) };
  }

  if (lower.startsWith(ENCRYPTED_BACKUP_CODE_PREFIX)) {
    return { kind: 'legacy-encrypted', backup: parseEncryptedBackupInput(trimmed) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(
      'Unrecognized ZK key format. Expected a .iwallet-key.json file or iwallet-secret-v1:... string.'
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid iWallet ZK key JSON payload.');
  }
  const obj = parsed as Record<string, unknown>;

  if (obj.format === 'iwallet-zk-backup-v1') {
    return { kind: 'legacy-encrypted', backup: validateEncryptedBackupPayload(obj) };
  }
  if (
    obj.format === 'iwallet-zk-secret-v1' ||
    obj.zk_secret !== undefined ||
    obj.zkSecret !== undefined
  ) {
    return { kind: 'direct', secret: validateDirectZkSecretPayload(obj) };
  }

  throw new Error(
    'Unrecognized iWallet key file format. Export a fresh .iwallet-key.json or iwallet-secret-v1:... key from Settings → Security.'
  );
}
