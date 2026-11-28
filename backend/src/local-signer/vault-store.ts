import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePoseidonIdentity } from '../zk/prover.js';

export const DEFAULT_MACHINE_VAULT_DIR = path.join(os.homedir(), '.iwallet', 'zk-keys');
export const DIRECT_SECRET_CODE_PREFIX = 'iwallet-secret-v1:';

export interface MachineZkSecretRecord {
  format: 'iwallet-zk-secret-v1';
  zk_secret: string;
  salt: string;
  w: string;
  identityHashHex: string;
  identityHashLeHex: string;
  identityHashDec: string;
  passkeyAddress: string;
  identityId: string | null;
  exportedAt: string;
}

export interface MachineVaultEntrySummary {
  identityHashHex: string;
  identityHashLeHex: string;
  identityId: string | null;
  passkeyAddress: string;
  fileName: string;
  exportedAt: string;
}

export function getMachineVaultDir(override?: string): string {
  const raw = (override || process.env.IWALLET_MACHINE_VAULT_DIR || '').trim();
  return raw ? path.resolve(raw) : DEFAULT_MACHINE_VAULT_DIR;
}

export function normalizeCommitmentHex(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return null;
  return `0x${clean}`;
}

function isNonNegativeDecimal(value: unknown): value is string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    return false;
  }
  return /^[0-9]+$/.test(String(value).trim());
}

/**
 * Decodes either a compact `iwallet-secret-v1:<base64url>` string or raw JSON text
 * (`.iwallet-key.json` / `{ zk_secret, salt }`).
 */
export function decodeMachineSecretInput(rawInput: string): unknown {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new Error('Empty ZK secret input.');
  }
  if (trimmed.toLowerCase().startsWith(DIRECT_SECRET_CODE_PREFIX)) {
    const encoded = trimmed
      .slice(DIRECT_SECRET_CODE_PREFIX.length)
      .replace(/\s+/g, '')
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const padLen = (4 - (encoded.length % 4)) % 4;
    const decoded = Buffer.from(encoded + '='.repeat(padLen), 'base64').toString('utf8');
    return JSON.parse(decoded);
  }
  return JSON.parse(trimmed);
}

/**
 * Validates raw ZK secret fields, recomputes `w = Poseidon(zk_secret, salt)` and
 * `identityHash = Poseidon(w)`, and returns a canonical `iwallet-zk-secret-v1` record.
 */
export async function verifyAndNormalizeMachineSecret(
  raw: unknown
): Promise<MachineZkSecretRecord> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid ZK secret object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== undefined && obj.format !== 'iwallet-zk-secret-v1') {
    throw new Error(`Unsupported ZK secret format: ${String(obj.format)}`);
  }
  const rawSecret = obj.zk_secret ?? obj.zkSecret;
  const rawSalt = obj.salt;
  if (!isNonNegativeDecimal(rawSecret) || !isNonNegativeDecimal(rawSalt)) {
    throw new Error('ZK secret must contain valid numeric zk_secret and salt fields.');
  }

  const derived = await generatePoseidonIdentity(String(rawSecret).trim(), String(rawSalt).trim());
  const computedHex = derived.identityHashHex.toLowerCase();
  const computedLeHex = computedHex.replace(/^0x/i, '');

  const suppliedHex = normalizeCommitmentHex(
    typeof obj.identityHashHex === 'string'
      ? obj.identityHashHex
      : typeof obj.identityHashLeHex === 'string'
        ? obj.identityHashLeHex
        : null
  );
  if (suppliedHex && suppliedHex !== computedHex) {
    throw new Error(
      `ZK secret commitment mismatch: Poseidon(zk_secret, salt) produced ${computedHex}, expected ${suppliedHex}.`
    );
  }

  return {
    format: 'iwallet-zk-secret-v1',
    zk_secret: derived.zk_secret,
    salt: derived.salt,
    w: derived.w,
    identityHashHex: computedHex,
    identityHashLeHex: computedLeHex,
    identityHashDec: derived.identityHashDec,
    passkeyAddress:
      typeof obj.passkeyAddress === 'string' ? obj.passkeyAddress.trim().toLowerCase() : '',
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

function ensureVaultDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Non-POSIX filesystems may ignore chmod
  }
}

export async function saveSecretToMachineVault(
  raw: unknown,
  vaultDirOverride?: string
): Promise<{ record: MachineZkSecretRecord; filePath: string }> {
  const record = await verifyAndNormalizeMachineSecret(raw);
  const dir = getMachineVaultDir(vaultDirOverride);
  ensureVaultDir(dir);

  const filePath = path.join(dir, `${record.identityHashLeHex}.json`);
  const tmpPath = path.join(
    dir,
    `.${record.identityHashLeHex}.${process.pid}.${Date.now()}.tmp`
  );
  const serialized = JSON.stringify(record, null, 2) + '\n';
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // ignore on non-POSIX
  }
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore on non-POSIX
  }
  return { record, filePath };
}

/**
 * Scans `vaultDir` for all valid `*.json` ZK secret files and returns public commitment metadata only
 * (never returns `zk_secret`, `salt`, or `w`). Supports files dropped with any `.json` filename.
 */
export async function listMachineVaultEntries(
  vaultDirOverride?: string
): Promise<MachineVaultEntrySummary[]> {
  const dir = getMachineVaultDir(vaultDirOverride);
  if (!fs.existsSync(dir)) return [];

  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
      .sort();
  } catch {
    return [];
  }

  const byCommitment = new Map<string, MachineVaultEntrySummary>();
  for (const fileName of files) {
    const fullPath = path.join(dir, fileName);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size > 65_536) continue;
      const rawText = fs.readFileSync(fullPath, 'utf8');
      const parsed = decodeMachineSecretInput(rawText);
      const verified = await verifyAndNormalizeMachineSecret(parsed);
      const isCanonicalName = fileName.toLowerCase() === `${verified.identityHashLeHex}.json`;
      if (!byCommitment.has(verified.identityHashHex) || isCanonicalName) {
        byCommitment.set(verified.identityHashHex, {
          identityHashHex: verified.identityHashHex,
          identityHashLeHex: verified.identityHashLeHex,
          identityId: verified.identityId,
          passkeyAddress: verified.passkeyAddress,
          fileName,
          exportedAt: verified.exportedAt,
        });
      }
    } catch {
      // Skip non-ZK or malformed JSON files safely
    }
  }

  return Array.from(byCommitment.values());
}

/**
 * Loads and cryptographically verifies the machine-stored ZK secret matching `identityHashHex`.
 */
export async function loadSecretFromMachineVault(
  identityHashHex: string,
  vaultDirOverride?: string
): Promise<MachineZkSecretRecord | null> {
  const target = normalizeCommitmentHex(identityHashHex);
  if (!target) return null;
  const targetLe = target.replace(/^0x/i, '');
  const dir = getMachineVaultDir(vaultDirOverride);
  if (!fs.existsSync(dir)) return null;

  // Fast path: canonical `<leHex>.json`
  const canonicalPath = path.join(dir, `${targetLe}.json`);
  if (fs.existsSync(canonicalPath)) {
    try {
      const rawText = fs.readFileSync(canonicalPath, 'utf8');
      const verified = await verifyAndNormalizeMachineSecret(decodeMachineSecretInput(rawText));
      if (verified.identityHashHex === target) {
        return verified;
      }
    } catch {
      // Fall through to full scan
    }
  }

  // Fallback scan: match any `.iwallet-key.json` dropped into the machine vault directory
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.'));
  } catch {
    return null;
  }
  for (const fileName of files) {
    const fullPath = path.join(dir, fileName);
    if (fullPath === canonicalPath) continue;
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size > 65_536) continue;
      const rawText = fs.readFileSync(fullPath, 'utf8');
      const verified = await verifyAndNormalizeMachineSecret(decodeMachineSecretInput(rawText));
      if (verified.identityHashHex === target) {
        return verified;
      }
    } catch {
      // ignore non-matching files
    }
  }

  return null;
}
