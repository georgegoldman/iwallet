import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEncryptedZkBackupPayload } from './zk-backup-validation.js';

const VALID_ADDRESS = '0x' + '11'.repeat(32);
const VALID_IDENTITY_HASH = '0x' + 'ab'.repeat(32);

function makeValidBackup(overrides: Record<string, unknown> = {}) {
  return {
    format: 'iwallet-zk-backup-v1',
    passkeyAddress: VALID_ADDRESS,
    identityId: '0x' + '22'.repeat(32),
    identityHashHex: VALID_IDENTITY_HASH,
    kdf: 'PBKDF2-SHA256',
    iterations: 310_000,
    saltHex: 'aa'.repeat(16),
    ivHex: 'bb'.repeat(12),
    ciphertextHex: 'cc'.repeat(64),
    exportedAt: '2026-11-26T09:00:00.000Z',
    aadScope: 'identityHashHex:v1',
    ...overrides,
  };
}

test('validateEncryptedZkBackupPayload accepts valid OWASP PBKDF2 + AES-GCM backup with aadScope', () => {
  const result = validateEncryptedZkBackupPayload(makeValidBackup(), VALID_IDENTITY_HASH.toUpperCase());
  assert.equal(result.format, 'iwallet-zk-backup-v1');
  assert.equal(result.iterations, 310_000);
  assert.equal(result.aadScope, 'identityHashHex:v1');
  assert.equal(result.identityHashHex, VALID_IDENTITY_HASH);
});

test('validateEncryptedZkBackupPayload accepts legacy 210k backup without aadScope', () => {
  const legacy = makeValidBackup({ iterations: 210_000 });
  delete (legacy as Record<string, unknown>).aadScope;
  const result = validateEncryptedZkBackupPayload(legacy);
  assert.equal(result.iterations, 210_000);
  assert.equal(result.aadScope, undefined);
});

test('validateEncryptedZkBackupPayload rejects plaintext ZK secret fields', () => {
  assert.throws(
    () => validateEncryptedZkBackupPayload(makeValidBackup({ zk_secret: '12345' })),
    /PLAINTEXT_SECRET_FORBIDDEN/
  );
  assert.throws(
    () => validateEncryptedZkBackupPayload(makeValidBackup({ w: '67890' })),
    /PLAINTEXT_SECRET_FORBIDDEN/
  );
  assert.throws(
    () => validateEncryptedZkBackupPayload(makeValidBackup({ passphrase: 'secret' })),
    /PLAINTEXT_SECRET_FORBIDDEN/
  );
});

test('validateEncryptedZkBackupPayload rejects weak iterations, invalid IV, and identity mismatch', () => {
  assert.throws(
    () => validateEncryptedZkBackupPayload(makeValidBackup({ iterations: 50_000 })),
    /iterations/
  );
  assert.throws(
    () => validateEncryptedZkBackupPayload(makeValidBackup({ ivHex: 'bb'.repeat(8) })),
    /ivHex/
  );
  assert.throws(
    () => validateEncryptedZkBackupPayload(makeValidBackup(), '0x' + 'ff'.repeat(32)),
    /ENCRYPTED_BACKUP_IDENTITY_MISMATCH/
  );
});
