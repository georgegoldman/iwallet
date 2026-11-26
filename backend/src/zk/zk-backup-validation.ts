export type ZkBackupAadScope = 'identityHashHex:v1';

export interface EncryptedZkBackupPayload {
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

const FORBIDDEN_PLAINTEXT_SECRET_KEYS = [
  'zk_secret',
  'zkSecret',
  'salt',
  'w',
  'secret',
  'privateKey',
  'mnemonic',
  'passphrase',
  'password',
] as const;

const MIN_PBKDF2_ITERATIONS = 100_000;
const MAX_PBKDF2_ITERATIONS = 10_000_000;
const MAX_CIPHERTEXT_HEX_LEN = 65_536;

export function normalizeHexWithPrefix(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
}

export function stripHexPrefix(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
}

function assertCleanHex(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new Error(`INVALID_ENCRYPTED_BACKUP: ${fieldName} must be a hex string.`);
  }
  const clean = stripHexPrefix(value);
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error(`INVALID_ENCRYPTED_BACKUP: ${fieldName} contains invalid hex characters.`);
  }
  return clean;
}

/**
 * Validates that a client-submitted backup envelope contains only non-plaintext
 * AES-256-GCM ciphertext + PBKDF2-SHA256 metadata, never plaintext ZK secrets.
 */
export function validateEncryptedZkBackupPayload(
  raw: unknown,
  expectedIdentityHashHex?: string | null
): EncryptedZkBackupPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: Backup payload must be a JSON object.');
  }

  const record = raw as Record<string, unknown>;
  for (const key of FORBIDDEN_PLAINTEXT_SECRET_KEYS) {
    if (record[key] !== undefined && record[key] !== null) {
      throw new Error(
        `PLAINTEXT_SECRET_FORBIDDEN: Backup payload must never contain plaintext secret field "${key}".`
      );
    }
  }

  if (record.format !== 'iwallet-zk-backup-v1') {
    throw new Error('INVALID_ENCRYPTED_BACKUP: Unsupported backup format.');
  }
  if (record.kdf !== 'PBKDF2-SHA256') {
    throw new Error('INVALID_ENCRYPTED_BACKUP: Unsupported KDF (expected PBKDF2-SHA256).');
  }

  const iterations = Number(record.iterations);
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new Error(
      `INVALID_ENCRYPTED_BACKUP: PBKDF2 iterations must be between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}.`
    );
  }

  const passkeyAddressClean = assertCleanHex(record.passkeyAddress, 'passkeyAddress');
  if (passkeyAddressClean.length !== 64) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: passkeyAddress must be a 32-byte Sui address.');
  }

  if (record.identityId !== null && record.identityId !== undefined && typeof record.identityId !== 'string') {
    throw new Error('INVALID_ENCRYPTED_BACKUP: identityId must be a string or null.');
  }
  const identityId =
    typeof record.identityId === 'string' && record.identityId.trim() ? record.identityId.trim() : null;

  const identityHashClean = assertCleanHex(record.identityHashHex, 'identityHashHex');
  if (identityHashClean.length !== 64) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: identityHashHex must be a 32-byte hex hash.');
  }
  const identityHashHex = `0x${identityHashClean}`;

  if (expectedIdentityHashHex) {
    const expectedNormalized = normalizeHexWithPrefix(expectedIdentityHashHex);
    if (identityHashHex !== expectedNormalized) {
      throw new Error(
        `ENCRYPTED_BACKUP_IDENTITY_MISMATCH: Backup belongs to ${identityHashHex}, not active identity ${expectedNormalized}.`
      );
    }
  }

  const saltHex = assertCleanHex(record.saltHex, 'saltHex');
  if (saltHex.length < 32 || saltHex.length > 128) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: saltHex must be between 16 and 64 bytes.');
  }

  const ivHex = assertCleanHex(record.ivHex, 'ivHex');
  if (ivHex.length !== 24) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: ivHex must be exactly 12 bytes (24 hex chars) for AES-GCM.');
  }

  const ciphertextHex = assertCleanHex(record.ciphertextHex, 'ciphertextHex');
  if (ciphertextHex.length < 34 || ciphertextHex.length > MAX_CIPHERTEXT_HEX_LEN) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: ciphertextHex length is out of bounds.');
  }

  let aadScope: ZkBackupAadScope | undefined;
  if (record.aadScope !== undefined) {
    if (record.aadScope !== 'identityHashHex:v1') {
      throw new Error('INVALID_ENCRYPTED_BACKUP: Unsupported aadScope.');
    }
    aadScope = 'identityHashHex:v1';
  }

  if (typeof record.exportedAt !== 'string' || !record.exportedAt.trim() || Number.isNaN(Date.parse(record.exportedAt))) {
    throw new Error('INVALID_ENCRYPTED_BACKUP: exportedAt must be a valid ISO timestamp.');
  }

  return {
    format: 'iwallet-zk-backup-v1',
    passkeyAddress: `0x${passkeyAddressClean}`,
    identityId,
    identityHashHex,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltHex,
    ivHex,
    ciphertextHex,
    exportedAt: record.exportedAt.trim(),
    ...(aadScope ? { aadScope } : {}),
  };
}
