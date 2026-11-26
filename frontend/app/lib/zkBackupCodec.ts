export type ZkBackupAadScope = 'identityHashHex:v1';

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

export const ENCRYPTED_BACKUP_CODE_PREFIX = 'iwallet-key-v1:';

function isEvenHex(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const clean = value.trim().replace(/^0x/i, '');
  return clean.length > 0 && clean.length % 2 === 0 && /^[0-9a-f]+$/i.test(clean);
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
    throw new Error('Recovery code contains invalid characters.');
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
 * Encodes an encrypted `.iwallet-key.json` envelope (containing ciphertext only, never raw keys)
 * into a copy/paste-safe `iwallet-key-v1:<base64url>` recovery string for mobile transfer.
 */
export function serializeEncryptedBackupCode(backup: EncryptedZkBackupFile): string {
  const validated = validateEncryptedBackupPayload(backup);
  const payload = JSON.stringify(validated);
  return `${ENCRYPTED_BACKUP_CODE_PREFIX}${utf8ToBase64Url(payload)}`;
}

/**
 * Parses either raw `.iwallet-key.json` JSON text or a compact `iwallet-key-v1:...` recovery string.
 */
export function parseEncryptedBackupInput(rawInput: string): EncryptedZkBackupFile {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Paste a recovery code or select your .iwallet-key.json file first.');
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith(ENCRYPTED_BACKUP_CODE_PREFIX)) {
    const encoded = trimmed.slice(ENCRYPTED_BACKUP_CODE_PREFIX.length);
    const decodedJson = base64UrlToUtf8(encoded);
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodedJson);
    } catch {
      throw new Error('Recovery code could not be parsed as a valid key backup.');
    }
    return validateEncryptedBackupPayload(parsed);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(
      'Unrecognized backup format. Expected a .iwallet-key.json file or iwallet-key-v1:... code.'
    );
  }
  return validateEncryptedBackupPayload(parsed);
}
