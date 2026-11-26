import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ENCRYPTED_BACKUP_CODE_PREFIX,
  parseEncryptedBackupInput,
  serializeEncryptedBackupCode,
  type EncryptedZkBackupFile,
} from './zkBackupCodec';

const SAMPLE_BACKUP: EncryptedZkBackupFile = {
  format: 'iwallet-zk-backup-v1',
  passkeyAddress: '0xAbCd1234',
  identityId: '0x998877',
  identityHashHex: '0x1122334455667788',
  kdf: 'PBKDF2-SHA256',
  iterations: 210_000,
  saltHex: 'aa'.repeat(16),
  ivHex: 'bb'.repeat(12),
  ciphertextHex: 'cc'.repeat(48),
  exportedAt: '2026-11-25T12:00:00.000Z',
};

test('serializeEncryptedBackupCode encodes compact mobile-safe payload without plaintext secrets', () => {
  const code = serializeEncryptedBackupCode(SAMPLE_BACKUP);
  assert.ok(code.startsWith(ENCRYPTED_BACKUP_CODE_PREFIX));
  assert.ok(!code.includes('zk_secret'));
  assert.ok(!code.includes('0x998877'.toUpperCase()));

  // Simulate copy/paste line wrapping from mobile messaging apps
  const wrapped = `${code.slice(0, 42)}\n  ${code.slice(42, 95)}\r\n${code.slice(95)}  `;
  const decoded = parseEncryptedBackupInput(wrapped);

  assert.equal(decoded.format, 'iwallet-zk-backup-v1');
  assert.equal(decoded.passkeyAddress, '0xabcd1234');
  assert.equal(decoded.identityId, '0x998877');
  assert.equal(decoded.identityHashHex, '0x1122334455667788');
  assert.equal(decoded.iterations, 210_000);
  assert.equal(decoded.saltHex, SAMPLE_BACKUP.saltHex);
  assert.equal(decoded.ivHex, SAMPLE_BACKUP.ivHex);
  assert.equal(decoded.ciphertextHex, SAMPLE_BACKUP.ciphertextHex);
});

test('parseEncryptedBackupInput accepts raw .iwallet-key.json file contents', () => {
  const jsonText = JSON.stringify(SAMPLE_BACKUP, null, 2);
  const parsed = parseEncryptedBackupInput(jsonText);
  assert.equal(parsed.format, 'iwallet-zk-backup-v1');
  assert.equal(parsed.ciphertextHex, SAMPLE_BACKUP.ciphertextHex);
});

test('parseEncryptedBackupInput rejects empty, wrong format, or truncated backup envelopes', () => {
  assert.throws(() => parseEncryptedBackupInput('   '), /Paste a recovery code/i);
  assert.throws(
    () => parseEncryptedBackupInput(JSON.stringify({ format: 'wrong' })),
    /Invalid iWallet backup file format/i
  );
  assert.throws(
    () =>
      parseEncryptedBackupInput(
        JSON.stringify({
          ...SAMPLE_BACKUP,
          ciphertextHex: 'abc', // odd length hex
        })
      ),
    /missing salt, IV, or ciphertext/i
  );
  assert.throws(
    () =>
      parseEncryptedBackupInput(
        JSON.stringify({
          ...SAMPLE_BACKUP,
          aadScope: 'unknown-scope',
        })
      ),
    /Unsupported backup AAD scope/i
  );
});

test('serializeEncryptedBackupCode preserves aadScope identityHashHex:v1 for AES-GCM AAD backups', () => {
  const withAad: EncryptedZkBackupFile = {
    ...SAMPLE_BACKUP,
    iterations: 310_000,
    aadScope: 'identityHashHex:v1',
  };
  const decoded = parseEncryptedBackupInput(serializeEncryptedBackupCode(withAad));
  assert.equal(decoded.iterations, 310_000);
  assert.equal(decoded.aadScope, 'identityHashHex:v1');
});
