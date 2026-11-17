import crypto from 'node:crypto';
import { SealClient, SessionKey } from '@mysten/seal';
import { Transaction } from '@mysten/sui/transactions';
import { client, agentKeypair, agentAddress } from '../index.js';

/**
 * Seal-based encryption for iWallet Groth16 ZK credentials (zk_secret, salt, w).
 *
 * Ciphertexts are encrypted under the identity `[VaultPolicy object id] ++ [random nonce]`.
 * Decryption requires a Seal key-server approval: the backend relayer key signs a session key and
 * the key servers dry-run `zk_vault::seal_approve` (see ../../seal_policy) which only passes for
 * addresses on the on-chain VaultPolicy allowlist.
 */

// Mysten open-mode testnet key servers (override with SEAL_KEY_SERVER_IDS, comma separated)
const DEFAULT_TESTNET_KEY_SERVERS = [
  '0x73d05d62c18d9374e3ea529e8e0ed6161da1a141a94d3f76ae3fe4e99356db75',
  '0xf5d14a81a982144ae441cd7d64b09027f116a468bd36e7eca494f750591623c8',
];

export interface SealedBlob {
  /** base64 Seal EncryptedObject */
  ciphertext: string;
  /** hex of the full Seal identity (policy object id bytes ++ nonce) */
  id_hex: string;
  package_id: string;
  policy_object_id: string;
}

export interface ZkCredentials {
  zk_secret: string;
  salt: string;
  w: string;
}

export function getSealConfig() {
  const packageId = (process.env.SEAL_POLICY_PACKAGE_ID || '').trim();
  const policyObjectId = (process.env.SEAL_POLICY_OBJECT_ID || '').trim();
  const servers = (process.env.SEAL_KEY_SERVER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const threshold = Math.max(1, Number(process.env.SEAL_THRESHOLD || 1));
  return {
    enabled: Boolean(packageId && policyObjectId),
    packageId,
    policyObjectId,
    keyServerIds: servers.length ? servers : DEFAULT_TESTNET_KEY_SERVERS,
    threshold,
  };
}

export function isSealEnabled(): boolean {
  return getSealConfig().enabled;
}

let sealClient: SealClient | null = null;
function getSealClient(): SealClient {
  if (!sealClient) {
    const cfg = getSealConfig();
    sealClient = new SealClient({
      suiClient: client as any,
      serverConfigs: cfg.keyServerIds.map((objectId) => ({ objectId, weight: 1 })),
      verifyKeyServers: false,
    });
  }
  return sealClient;
}

const hexToBytes = (hex: string) => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ''), 'hex'));

export async function sealEncryptCredentials(creds: ZkCredentials): Promise<SealedBlob> {
  const cfg = getSealConfig();
  if (!cfg.enabled) {
    throw new Error('Seal is not configured (SEAL_POLICY_PACKAGE_ID / SEAL_POLICY_OBJECT_ID)');
  }
  const idBytes = Buffer.concat([
    Buffer.from(cfg.policyObjectId.replace(/^0x/, ''), 'hex'),
    crypto.randomBytes(5),
  ]);
  const idHex = idBytes.toString('hex');
  const { encryptedObject } = await getSealClient().encrypt({
    threshold: cfg.threshold,
    packageId: cfg.packageId,
    id: idHex,
    data: new TextEncoder().encode(JSON.stringify(creds)),
  });
  return {
    ciphertext: Buffer.from(encryptedObject).toString('base64'),
    id_hex: idHex,
    package_id: cfg.packageId,
    policy_object_id: cfg.policyObjectId,
  };
}

export async function sealDecryptCredentials(blob: SealedBlob): Promise<ZkCredentials> {
  const sessionKey = await SessionKey.create({
    address: agentAddress,
    packageId: blob.package_id,
    ttlMin: 10,
    signer: agentKeypair,
    suiClient: client as any,
  });

  const tx = new Transaction();
  tx.moveCall({
    target: `${blob.package_id}::zk_vault::seal_approve`,
    arguments: [tx.pure.vector('u8', hexToBytes(blob.id_hex)), tx.object(blob.policy_object_id)],
  });
  const txBytes = await tx.build({ client: client as any, onlyTransactionKind: true });

  const plain = await getSealClient().decrypt({
    data: Uint8Array.from(Buffer.from(blob.ciphertext, 'base64')),
    sessionKey,
    txBytes,
  });
  const parsed = JSON.parse(new TextDecoder().decode(plain));
  return { zk_secret: parsed.zk_secret, salt: parsed.salt, w: parsed.w || '' };
}
