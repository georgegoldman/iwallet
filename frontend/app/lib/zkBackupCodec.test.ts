import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIRECT_SECRET_CODE_PREFIX,
  ENCRYPTED_BACKUP_CODE_PREFIX,
  parseEncryptedBackupInput,
  parseZkKeyImportInput,
  serializeDirectZkSecretCode,
  serializeEncryptedBackupCode,
  type DirectZkSecretExportFile,
  type EncryptedZkBackupFile,
} from './zkBackupCodec';

const SAMPLE_DIRECT_SECRET: DirectZkSecretExportFile = {
  format: 'iwallet-zk-secret-v1',
  zk_secret: '123456789012345678901234567890',
  salt: '987654321098765432109876543210',
  w: '555555555555555555555555555555',
  identityHashHex: '0x11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff',
  identityHashLeHex: '11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff',
  identityHashDec: '4242424242',
  passkeyAddress: '0xAbCd1234',
  identityId: '0x998877',
  exportedAt: '2026-11-28T11:00:00.000Z',
};

const SAMPLE_LEGACY_BACKUP: EncryptedZkBackupFile = {
  format: 'iwallet-zk-backup-v1',
  passkeyAddress: '0xAbCd1234',
  identityId: '0x998877',
  identityHashHex: '0x1122334455667788',
  kdf: 'PBKDF2-SHA256',
  iterations: 310_000,
  saltHex: 'aa'.repeat(16),
  ivHex: 'bb'.repeat(12),
  ciphertextHex: 'cc'.repeat(48),
  exportedAt: '2026-11-25T12:00:00.000Z',
  aadScope: 'identityHashHex:v1',
};

test('serializeDirectZkSecretCode & parseZkKeyImportInput round-trip passwordless iwallet-secret-v1 codes', () => {
  const code = serializeDirectZkSecretCode(SAMPLE_DIRECT_SECRET);
  assert.ok(code.startsWith(DIRECT_SECRET_CODE_PREFIX));

  // Simulate copy/paste line wrapping from mobile messaging apps
  const wrapped = `${code.slice(0, 44)}\n  ${code.slice(44, 102)}\r\n${code.slice(102)}  `;
  const parsed = parseZkKeyImportInput(wrapped);

  assert.equal(parsed.kind, 'direct');
  assert.equal(parsed.secret.format, 'iwallet-zk-secret-v1');
  assert.equal(parsed.secret.zk_secret, SAMPLE_DIRECT_SECRET.zk_secret);
  assert.equal(parsed.secret.salt, SAMPLE_DIRECT_SECRET.salt);
  assert.equal(parsed.secret.w, SAMPLE_DIRECT_SECRET.w);
  assert.equal(parsed.secret.passkeyAddress, '0xabcd1234');
  assert.equal(parsed.secret.identityId, '0x998877');
});

test('parseZkKeyImportInput accepts direct .iwallet-key.json and raw { zk_secret, salt } JSON', () => {
  const fromEnvelope = parseZkKeyImportInput(JSON.stringify(SAMPLE_DIRECT_SECRET, null, 2));
  assert.equal(fromEnvelope.kind, 'direct');
  assert.equal(fromEnvelope.secret.zk_secret, SAMPLE_DIRECT_SECRET.zk_secret);

  const fromRaw = parseZkKeyImportInput(
    JSON.stringify({
      zk_secret: '111222333444',
      salt: '555666777888',
    })
  );
  assert.equal(fromRaw.kind, 'direct');
  assert.equal(fromRaw.secret.format, 'iwallet-zk-secret-v1');
  assert.equal(fromRaw.secret.zk_secret, '111222333444');
  assert.equal(fromRaw.secret.salt, '555666777888');
});

test('parseZkKeyImportInput auto-detects legacy password-encrypted backups and codes for backward compatibility', () => {
  const legacyCode = serializeEncryptedBackupCode(SAMPLE_LEGACY_BACKUP);
  assert.ok(legacyCode.startsWith(ENCRYPTED_BACKUP_CODE_PREFIX));
  assert.ok(!legacyCode.includes('zk_secret'));

  const parsedCode = parseZkKeyImportInput(legacyCode);
  assert.equal(parsedCode.kind, 'legacy-encrypted');
  assert.equal(parsedCode.backup.format, 'iwallet-zk-backup-v1');
  assert.equal(parsedCode.backup.iterations, 310_000);
  assert.equal(parsedCode.backup.aadScope, 'identityHashHex:v1');

  const parsedFile = parseZkKeyImportInput(JSON.stringify(SAMPLE_LEGACY_BACKUP, null, 2));
  assert.equal(parsedFile.kind, 'legacy-encrypted');
  assert.equal(parsedFile.backup.ciphertextHex, SAMPLE_LEGACY_BACKUP.ciphertextHex);
});

test('parseZkKeyImportInput and parseEncryptedBackupInput reject malformed inputs cleanly', () => {
  assert.throws(() => parseZkKeyImportInput('   '), /Paste your ZK secret/i);
  assert.throws(
    () => parseZkKeyImportInput(JSON.stringify({ format: 'wrong' })),
    /Unrecognized iWallet key file format/i
  );
  assert.throws(
    () =>
      parseZkKeyImportInput(
        JSON.stringify({
          format: 'iwallet-zk-secret-v1',
          zk_secret: 'not-a-decimal',
          salt: '123',
        })
      ),
    /missing valid zk_secret or salt/i
  );
  assert.throws(
    () =>
      parseEncryptedBackupInput(
        JSON.stringify({
          ...SAMPLE_LEGACY_BACKUP,
          ciphertextHex: 'abc', // odd length hex
        })
      ),
    /missing salt, IV, or ciphertext/i
  );
  assert.throws(
    () =>
      parseEncryptedBackupInput(
        JSON.stringify({
          ...SAMPLE_LEGACY_BACKUP,
          aadScope: 'unknown-scope',
        })
      ),
    /Unsupported backup AAD scope/i
  );
});
