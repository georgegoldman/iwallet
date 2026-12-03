import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Injectable } from '@nestjs/common';
import { MemWal, MemWalMock } from '@mysten-incubation/memwal';
import { EncryptedObject, SealClient, SessionKey } from '@mysten/seal';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import {
  buildUserSponsoredTransaction,
  gasStationClient,
  submitUserSponsoredTransaction,
} from '../gas-station/gas-station.service.js';
import {
  getUserRecordByAddressOrEmail,
  saveUserRecordToDb,
  type UserRecord,
} from '../user_data.js';

export const DEFAULT_MEMWAL_TESTNET_SERVER_URL = 'https://relayer-testnet.memory.walrus.xyz';
export const DEFAULT_MEMWAL_CHAT_NAMESPACE = 'iwallet-chat-dag-v1';
const SUI_CLOCK_OBJECT_ID = '0x0000000000000000000000000000000000000000000000000000000000000006';
const ENVELOPE_HEADER_PREFIX = 'IWALLET_CHAT_DAG_SEGMENT_V1';
const SPONSORED_ACCOUNT_GAS_BUDGET_MIST = 25_000_000n; // 0.025 SUI max budget (actual ~0.003 SUI)

const TESTNET_SEAL_SERVERS = [
  {
    objectId: '0x73d05d62c18d9374e3ea529e8e0ed6161da1a141a94d3f76ae3fe4e99356db75',
    weight: 1,
  },
  {
    objectId: '0xf5d14a81a982144ae441cd7d64b09027f116a468bd36e7eca494f750591623c8',
    weight: 1,
  },
];

const MAINNET_SEAL_SERVERS = [
  {
    objectId: '0x145540d931f182fef76467dd8074c9839aea126852d90d18e1556fcbbd1208b6',
    weight: 1,
  },
  {
    objectId: '0xe0eb52eba9261b96e895bbb4deca10dcd64fbc626a1133017adcd5131353fd10',
    weight: 1,
  },
];

export interface PortableChatDagSegment {
  segmentId: string;
  roomKey: string;
  minClock: number;
  maxClock: number;
  createdAtMs: number;
  nodes: Array<Record<string, any>>;
  edges: Array<Record<string, any>>;
}

export interface StoredUserMemWalAccount {
  version: 1;
  serverUrl: string;
  network: 'testnet' | 'mainnet';
  packageId: string;
  registryId: string;
  accountId: string;
  ownerAddress: string;
  delegatePublicKeyHex: string;
  namespace: string;
  encryptedSeeds: string;
  provisionedAt: string;
  createTxDigest?: string;
  delegateTxDigest?: string;
}

interface DecryptedMemWalSeeds {
  ownerSeedHex: string;
  delegateSeedHex: string;
  payloadKeyHex: string;
}

interface RelayerDeploymentConfig {
  packageId: string;
  registryId: string;
  network: 'testnet' | 'mainnet';
  suiGrpcUrl?: string;
  suiRpcUrl?: string;
}

interface EphemeralStagedSegment {
  segment: PortableChatDagSegment;
  stagedAtMs: number;
  jobId?: string;
}

export interface MemWalChatSyncTestDeps {
  createMemWalClient?: (params: {
    roomKey: string;
    namespace: string;
    account: StoredUserMemWalAccount;
    seeds: DecryptedMemWalSeeds;
  }) => any;
  provisionAccount?: (params: {
    roomKey: string;
    serverUrl: string;
    namespace: string;
  }) => Promise<{ account: StoredUserMemWalAccount; seeds: DecryptedMemWalSeeds }>;
  loadStoredAccount?: (roomKey: string) => Promise<StoredUserMemWalAccount | null>;
  saveStoredAccount?: (roomKey: string, account: StoredUserMemWalAccount) => Promise<void>;
}

const EPHEMERAL_STAGING_TTL_MS = 30 * 60 * 1000;
const MAX_EPHEMERAL_SEGMENTS_PER_ROOM = 48;

function getMasterWrappingSecret(): string {
  const secret = (
    process.env.MEMWAL_VAULT_SECRET ||
    process.env.SUI_PRIVATE_KEY ||
    process.env.GAS_STATION_PRIVATE_KEY ||
    'iwallet-dev-memwal-secret'
  ).trim();
  return secret;
}

function deriveRoomWrappingKey(roomKey: string): Buffer {
  const ikm = Buffer.from(getMasterWrappingSecret(), 'utf8');
  const salt = Buffer.from('iwallet-memwal-account-wrap-v1', 'utf8');
  const info = Buffer.from(roomKey.trim().toLowerCase(), 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
}

function aesGcmEncrypt(key32: Buffer, plaintext: Buffer, aad?: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key32, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

function aesGcmDecrypt(key32: Buffer, encoded: string, aad?: string): Buffer {
  const raw = Buffer.from(encoded, 'base64url');
  if (raw.length < 29) {
    throw new Error('Ciphertext envelope too short.');
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key32, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encodeEncryptedDagSegmentEnvelope(
  segment: PortableChatDagSegment,
  payloadKeyHex: string
): string {
  const key = Buffer.from(payloadKeyHex, 'hex');
  const jsonBytes = Buffer.from(JSON.stringify(segment), 'utf8');
  const compressed = zlib.gzipSync(jsonBytes, { level: 6 });
  const encryptedPayload = aesGcmEncrypt(
    key,
    compressed,
    `${segment.roomKey}:${segment.segmentId}`
  );
  return [
    `${ENVELOPE_HEADER_PREFIX} sid=${segment.segmentId} clk=${segment.minClock}-${segment.maxClock} n=${segment.nodes.length}`,
    `PAYLOAD:${encryptedPayload}`,
  ].join('\n');
}

export function decodeEncryptedDagSegmentEnvelope(
  wireText: string,
  expectedRoomKey: string,
  payloadKeyHex: string
): PortableChatDagSegment | null {
  const text = String(wireText || '').trim();
  if (!text.startsWith(ENVELOPE_HEADER_PREFIX)) return null;
  const headerMatch = text.match(/sid=([A-Za-z0-9_-]+)/);
  const payloadIdx = text.indexOf('\nPAYLOAD:');
  if (!headerMatch?.[1] || payloadIdx < 0) return null;

  const segmentId = headerMatch[1];
  const encodedPayload = text.slice(payloadIdx + '\nPAYLOAD:'.length).trim();
  if (!encodedPayload) return null;

  const key = Buffer.from(payloadKeyHex, 'hex');
  const cleanRoom = expectedRoomKey.trim().toLowerCase();
  const compressed = aesGcmDecrypt(key, encodedPayload, `${cleanRoom}:${segmentId}`);
  const decompressed = zlib.gunzipSync(compressed);
  const parsed = JSON.parse(decompressed.toString('utf8')) as PortableChatDagSegment;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.nodes)) {
    return null;
  }
  return {
    segmentId: String(parsed.segmentId || segmentId),
    roomKey: cleanRoom,
    minClock: Number(parsed.minClock || 0),
    maxClock: Number(parsed.maxClock || 0),
    createdAtMs: Number(parsed.createdAtMs || Date.now()),
    nodes: parsed.nodes,
    edges: Array.isArray(parsed.edges) ? parsed.edges : [],
  };
}

function safeParsePreferences(raw?: string | null): Record<string, any> {
  if (!raw || !raw.trim()) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
}

@Injectable()
export class MemWalChatSyncService {
  private readonly provisioningLocks = new Map<
    string,
    Promise<{ account: StoredUserMemWalAccount; seeds: DecryptedMemWalSeeds }>
  >();
  private readonly relayerConfigCache = new Map<string, RelayerDeploymentConfig>();
  private readonly ephemeralStagingByRoom = new Map<string, Map<string, EphemeralStagedSegment>>();
  private testDeps: MemWalChatSyncTestDeps | null = null;

  static createForTest(deps?: MemWalChatSyncTestDeps): MemWalChatSyncService {
    const svc = new MemWalChatSyncService();
    const memAccounts = new Map<string, StoredUserMemWalAccount>();
    const mocksByAccount = new Map<string, any>();

    svc.testDeps = {
      loadStoredAccount: async (roomKey) => memAccounts.get(roomKey) || null,
      saveStoredAccount: async (roomKey, acc) => {
        memAccounts.set(roomKey, acc);
      },
      provisionAccount: async ({ roomKey, serverUrl, namespace }) => {
        const ownerSeedHex = crypto.randomBytes(32).toString('hex');
        const delegateSeedHex = crypto.randomBytes(32).toString('hex');
        const payloadKeyHex = crypto.randomBytes(32).toString('hex');
        const ownerKp = Ed25519Keypair.fromSecretKey(Buffer.from(ownerSeedHex, 'hex'));
        const delegateKp = Ed25519Keypair.fromSecretKey(Buffer.from(delegateSeedHex, 'hex'));
        const seeds: DecryptedMemWalSeeds = { ownerSeedHex, delegateSeedHex, payloadKeyHex };
        const wrapKey = deriveRoomWrappingKey(roomKey);
        const encryptedSeeds = aesGcmEncrypt(
          wrapKey,
          Buffer.from(JSON.stringify(seeds), 'utf8'),
          roomKey
        );
        const account: StoredUserMemWalAccount = {
          version: 1,
          serverUrl,
          network: 'testnet',
          packageId: '0x0a625e2db2af6f591a4c80a3d8551ddf11656089cc3a20c5e9e7f8fb75b9265c',
          registryId: '0x736aef9906798fca4460490ccdf8e8502ef170122dc26ecae32111b78c6b42dd',
          accountId: `0x${crypto.createHash('sha256').update(roomKey).digest('hex')}`,
          ownerAddress: ownerKp.toSuiAddress(),
          delegatePublicKeyHex: Buffer.from(delegateKp.getPublicKey().toRawBytes()).toString('hex'),
          namespace,
          encryptedSeeds,
          provisionedAt: new Date().toISOString(),
        };
        memAccounts.set(roomKey, account);
        return { account, seeds };
      },
      createMemWalClient: ({ account, namespace }) => {
        let mock = mocksByAccount.get(account.accountId);
        if (!mock) {
          mock = MemWalMock.create({
            namespace,
            owner: account.ownerAddress,
          });
          mocksByAccount.set(account.accountId, mock);
        }
        return mock;
      },
      ...deps,
    };
    return svc;
  }

  getConfiguredServerUrl(): string {
    return (
      (process.env.MEMWAL_SERVER_URL || DEFAULT_MEMWAL_TESTNET_SERVER_URL)
        .trim()
        .replace(/\/+$/, '')
    );
  }

  getConfiguredNamespace(): string {
    return (process.env.MEMWAL_CHAT_NAMESPACE || DEFAULT_MEMWAL_CHAT_NAMESPACE).trim();
  }

  private stageSegmentInMemory(roomKey: string, segment: PortableChatDagSegment, jobId?: string): void {
    const cleanRoom = roomKey.trim().toLowerCase();
    let bucket = this.ephemeralStagingByRoom.get(cleanRoom);
    if (!bucket) {
      bucket = new Map();
      this.ephemeralStagingByRoom.set(cleanRoom, bucket);
    }
    const now = Date.now();
    for (const [k, v] of bucket.entries()) {
      if (now - v.stagedAtMs > EPHEMERAL_STAGING_TTL_MS) {
        bucket.delete(k);
      }
    }
    if (bucket.size >= MAX_EPHEMERAL_SEGMENTS_PER_ROOM) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey) bucket.delete(oldestKey);
    }
    bucket.set(segment.segmentId, {
      segment,
      stagedAtMs: now,
      jobId,
    });
  }

  private getStagedSegmentsInMemory(roomKey: string): PortableChatDagSegment[] {
    const cleanRoom = roomKey.trim().toLowerCase();
    const bucket = this.ephemeralStagingByRoom.get(cleanRoom);
    if (!bucket) return [];
    const now = Date.now();
    const out: PortableChatDagSegment[] = [];
    for (const [k, entry] of bucket.entries()) {
      if (now - entry.stagedAtMs > EPHEMERAL_STAGING_TTL_MS) {
        bucket.delete(k);
        continue;
      }
      out.push(entry.segment);
    }
    return out;
  }

  private async fetchRelayerConfig(serverUrl: string): Promise<RelayerDeploymentConfig> {
    const cached = this.relayerConfigCache.get(serverUrl);
    if (cached) return cached;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${serverUrl}/config`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`MemWal relayer GET /config failed with HTTP ${res.status}`);
      }
      const data = (await res.json()) as Record<string, any>;
      const packageId = String(data.packageId || '').trim();
      const registryId = String(data.registryId || '').trim();
      const network = data.network === 'mainnet' ? 'mainnet' : 'testnet';
      if (!packageId.startsWith('0x') || !registryId.startsWith('0x')) {
        throw new Error('MemWal relayer /config missing valid packageId or registryId.');
      }
      const cfg: RelayerDeploymentConfig = {
        packageId,
        registryId,
        network,
        suiGrpcUrl: typeof data.suiGrpcUrl === 'string' ? data.suiGrpcUrl : undefined,
        suiRpcUrl: typeof data.suiRpcUrl === 'string' ? data.suiRpcUrl : undefined,
      };
      this.relayerConfigCache.set(serverUrl, cfg);
      return cfg;
    } finally {
      clearTimeout(timer);
    }
  }

  private decryptAccountSeeds(roomKey: string, account: StoredUserMemWalAccount): DecryptedMemWalSeeds {
    const wrapKey = deriveRoomWrappingKey(roomKey);
    const plain = aesGcmDecrypt(wrapKey, account.encryptedSeeds, roomKey.trim().toLowerCase());
    const parsed = JSON.parse(plain.toString('utf8')) as DecryptedMemWalSeeds;
    if (!parsed?.delegateSeedHex || !parsed?.payloadKeyHex) {
      throw new Error('Invalid decrypted MemWal seed bundle.');
    }
    return parsed;
  }

  private async loadStoredAccountFromUserRecord(
    roomKey: string,
    record?: UserRecord | null,
    userAddress?: string | null,
    userGmail?: string | null
  ): Promise<{ account: StoredUserMemWalAccount | null; record: UserRecord | null }> {
    if (this.testDeps?.loadStoredAccount) {
      const acc = await this.testDeps.loadStoredAccount(roomKey);
      return { account: acc, record: record || null };
    }
    const resolvedRecord =
      record ||
      (userAddress ? await getUserRecordByAddressOrEmail(userAddress).catch(() => null) : null) ||
      (userGmail ? await getUserRecordByAddressOrEmail(userGmail).catch(() => null) : null) ||
      (roomKey ? await getUserRecordByAddressOrEmail(roomKey).catch(() => null) : null);

    const prefs = safeParsePreferences(resolvedRecord?.preferences_json);
    const stored = prefs.memwalAccount as StoredUserMemWalAccount | undefined;
    if (
      stored &&
      typeof stored === 'object' &&
      stored.version === 1 &&
      typeof stored.accountId === 'string' &&
      stored.accountId.startsWith('0x') &&
      typeof stored.encryptedSeeds === 'string'
    ) {
      return { account: stored, record: resolvedRecord };
    }
    return { account: null, record: resolvedRecord };
  }

  private async saveStoredAccountToUserRecord(params: {
    roomKey: string;
    account: StoredUserMemWalAccount;
    record?: UserRecord | null;
    userAddress?: string | null;
    userGmail?: string | null;
  }): Promise<void> {
    if (this.testDeps?.saveStoredAccount) {
      await this.testDeps.saveStoredAccount(params.roomKey, params.account);
      return;
    }

    const targetAddress =
      params.record?.user_address ||
      (params.userAddress && params.userAddress.trim()) ||
      (params.userGmail ? `gmail:${params.userGmail.trim().toLowerCase()}` : params.roomKey);

    const existingPrefs = safeParsePreferences(params.record?.preferences_json);
    const nextPrefs = {
      ...existingPrefs,
      memwalAccount: params.account,
    };

    await saveUserRecordToDb({
      userAddress: targetAddress,
      gmailEmail: params.userGmail || params.record?.gmail_email || null,
      preferencesJson: JSON.stringify(nextPrefs),
    });
  }

  /**
   * Lazily provisions a dedicated per-user `MemWalAccount` + `delegateKey` on Sui Testnet,
   * 100% sponsored behind the scenes by iWallet's Gas Station (`gasStationKeypair`) so the
   * user never sees wallet popups, gas prompts, or manual export files.
   */
  async ensureProvisionedAccount(params: {
    roomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
  }): Promise<{ account: StoredUserMemWalAccount; seeds: DecryptedMemWalSeeds }> {
    const cleanRoom = params.roomKey.trim().toLowerCase();
    const serverUrl = this.getConfiguredServerUrl();
    const namespace = this.getConfiguredNamespace();

    const { account: existing, record } = await this.loadStoredAccountFromUserRecord(
      cleanRoom,
      params.record,
      params.userAddress,
      params.userGmail
    );

    if (existing && existing.serverUrl === serverUrl) {
      try {
        const seeds = this.decryptAccountSeeds(cleanRoom, existing);
        return { account: existing, seeds };
      } catch {
        // Re-provision if wrapping secret changed in dev
      }
    }

    const inFlight = this.provisioningLocks.get(cleanRoom);
    if (inFlight) return inFlight;

    const task = (async () => {
      if (this.testDeps?.provisionAccount) {
        return this.testDeps.provisionAccount({ roomKey: cleanRoom, serverUrl, namespace });
      }

      const relayerCfg = await this.fetchRelayerConfig(serverUrl);

      // Optional shared env override if operator explicitly pins MEMWAL_ACCOUNT_ID + MEMWAL_PRIVATE_KEY
      const envAccountId = (process.env.MEMWAL_ACCOUNT_ID || '').trim();
      const envDelegateKey = (process.env.MEMWAL_PRIVATE_KEY || '').trim();
      if (envAccountId.startsWith('0x') && envDelegateKey.length >= 64) {
        const cleanHex = envDelegateKey.replace(/^0x/i, '');
        const delegateKp = Ed25519Keypair.fromSecretKey(Buffer.from(cleanHex, 'hex'));
        const payloadKeyHex = crypto
          .hkdfSync(
            'sha256',
            Buffer.from(cleanHex, 'hex'),
            Buffer.from('iwallet-memwal-payload-v1', 'utf8'),
            Buffer.from(cleanRoom, 'utf8'),
            32
          );
        const seeds: DecryptedMemWalSeeds = {
          ownerSeedHex: cleanHex,
          delegateSeedHex: cleanHex,
          payloadKeyHex: Buffer.from(payloadKeyHex).toString('hex'),
        };
        const wrapKey = deriveRoomWrappingKey(cleanRoom);
        const account: StoredUserMemWalAccount = {
          version: 1,
          serverUrl,
          network: relayerCfg.network,
          packageId: relayerCfg.packageId,
          registryId: relayerCfg.registryId,
          accountId: envAccountId,
          ownerAddress: delegateKp.toSuiAddress(),
          delegatePublicKeyHex: Buffer.from(delegateKp.getPublicKey().toRawBytes()).toString('hex'),
          namespace: `${namespace}-${ crypto.createHash('sha256').update(cleanRoom).digest('hex').slice(0, 16) }`,
          encryptedSeeds: aesGcmEncrypt(wrapKey, Buffer.from(JSON.stringify(seeds), 'utf8'), cleanRoom),
          provisionedAt: new Date().toISOString(),
        };
        await this.saveStoredAccountToUserRecord({
          roomKey: cleanRoom,
          account,
          record,
          userAddress: params.userAddress,
          userGmail: params.userGmail,
        });
        return { account, seeds };
      }

      // Generate dedicated per-user MemWal Owner + Delegate + Inner Payload keys
      const ownerSeed = crypto.randomBytes(32);
      const delegateSeed = crypto.randomBytes(32);
      const payloadKey = crypto.randomBytes(32);

      const ownerKeypair = Ed25519Keypair.fromSecretKey(ownerSeed);
      const delegateKeypair = Ed25519Keypair.fromSecretKey(delegateSeed);
      const ownerAddress = ownerKeypair.toSuiAddress();
      const delegatePkBytes = delegateKeypair.getPublicKey().toRawBytes();

      // Tx 1: Gas-Station-sponsored `create_account(registry, clock)` on Sui Testnet
      const createTx = new Transaction();
      createTx.moveCall({
        target: `${relayerCfg.packageId}::account::create_account`,
        arguments: [
          createTx.object(relayerCfg.registryId),
          createTx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });

      const createBytes = await buildUserSponsoredTransaction(
        createTx,
        ownerAddress,
        SPONSORED_ACCOUNT_GAS_BUDGET_MIST
      );
      const ownerCreateSig = await ownerKeypair.signTransaction(createBytes);
      const createExec: any = await submitUserSponsoredTransaction(
        createBytes,
        ownerCreateSig.signature
      );

      if (createExec?.$kind === 'FailedTransaction' || createExec?.FailedTransaction) {
        const reason =
          createExec?.FailedTransaction?.status?.error?.message ||
          JSON.stringify(createExec?.FailedTransaction?.status || 'create_account failed');
        throw new Error(`MemWal sponsored create_account failed: ${reason}`);
      }

      const createTxData = createExec?.Transaction ?? createExec;
      const createDigest = String(createTxData?.digest || '');
      if (createDigest) {
        await gasStationClient.waitForTransaction({
          digest: createDigest,
          include: { effects: true, objectTypes: true },
        });
      }

      let accountId = '';
      const objectTypes: Record<string, string> = createTxData?.objectTypes || {};
      const changedObjects: Array<any> = createTxData?.effects?.changedObjects || [];
      for (const ch of changedObjects) {
        if (
          ch?.idOperation === 'Created' &&
          typeof objectTypes[ch.objectId] === 'string' &&
          objectTypes[ch.objectId]!.includes('::account::MemWalAccount')
        ) {
          accountId = ch.objectId;
          break;
        }
      }
      if (!accountId) {
        // Fallback: look up created shared object excluding registry/clock
        for (const ch of changedObjects) {
          if (
            ch?.idOperation === 'Created' &&
            ch?.outputOwner?.$kind === 'Shared' &&
            ch.objectId !== relayerCfg.registryId
          ) {
            accountId = ch.objectId;
            break;
          }
        }
      }
      if (!accountId) {
        throw new Error(
          `MemWal create_account succeeded (${createDigest}) but MemWalAccount objectId was not found in effects.`
        );
      }

      // Tx 2: Gas-Station-sponsored `add_delegate_key(account, registry, pkBytes, label, clock)`
      const delegateTx = new Transaction();
      delegateTx.moveCall({
        target: `${relayerCfg.packageId}::account::add_delegate_key`,
        arguments: [
          delegateTx.object(accountId),
          delegateTx.object(relayerCfg.registryId),
          delegateTx.pure.vector('u8', Array.from(delegatePkBytes)),
          delegateTx.pure.string('iwallet-silent-sync'),
          delegateTx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });

      const delegateBytes = await buildUserSponsoredTransaction(
        delegateTx,
        ownerAddress,
        SPONSORED_ACCOUNT_GAS_BUDGET_MIST
      );
      const ownerDelegateSig = await ownerKeypair.signTransaction(delegateBytes);
      const delegateExec: any = await submitUserSponsoredTransaction(
        delegateBytes,
        ownerDelegateSig.signature
      );

      if (delegateExec?.$kind === 'FailedTransaction' || delegateExec?.FailedTransaction) {
        const reason =
          delegateExec?.FailedTransaction?.status?.error?.message ||
          JSON.stringify(delegateExec?.FailedTransaction?.status || 'add_delegate_key failed');
        throw new Error(`MemWal sponsored add_delegate_key failed: ${reason}`);
      }

      const delegateTxData = delegateExec?.Transaction ?? delegateExec;
      const delegateDigest = String(delegateTxData?.digest || '');
      if (delegateDigest) {
        await gasStationClient.waitForTransaction({
          digest: delegateDigest,
          include: { effects: true },
        });
      }

      const seeds: DecryptedMemWalSeeds = {
        ownerSeedHex: ownerSeed.toString('hex'),
        delegateSeedHex: delegateSeed.toString('hex'),
        payloadKeyHex: payloadKey.toString('hex'),
      };
      const wrapKey = deriveRoomWrappingKey(cleanRoom);
      const encryptedSeeds = aesGcmEncrypt(
        wrapKey,
        Buffer.from(JSON.stringify(seeds), 'utf8'),
        cleanRoom
      );

      const account: StoredUserMemWalAccount = {
        version: 1,
        serverUrl,
        network: relayerCfg.network,
        packageId: relayerCfg.packageId,
        registryId: relayerCfg.registryId,
        accountId,
        ownerAddress,
        delegatePublicKeyHex: Buffer.from(delegatePkBytes).toString('hex'),
        namespace,
        encryptedSeeds,
        provisionedAt: new Date().toISOString(),
        createTxDigest: createDigest || undefined,
        delegateTxDigest: delegateDigest || undefined,
      };

      await this.saveStoredAccountToUserRecord({
        roomKey: cleanRoom,
        account,
        record,
        userAddress: params.userAddress,
        userGmail: params.userGmail,
      });

      return { account, seeds };
    })().finally(() => {
      this.provisioningLocks.delete(cleanRoom);
    });

    this.provisioningLocks.set(cleanRoom, task);
    return task;
  }

  private buildSdkClient(
    roomKey: string,
    account: StoredUserMemWalAccount,
    seeds: DecryptedMemWalSeeds
  ): any {
    if (this.testDeps?.createMemWalClient) {
      return this.testDeps.createMemWalClient({
        roomKey,
        namespace: account.namespace,
        account,
        seeds,
      });
    }
    return MemWal.create({
      key: seeds.delegateSeedHex,
      accountId: account.accountId,
      serverUrl: account.serverUrl,
      namespace: account.namespace,
      requestTimeoutMs: 25_000,
      recallTimeoutMs: 18_000,
      preflightTimeoutMs: 6_000,
    });
  }

  /**
   * Encrypts portable Chat DAG segments (inner AES-256-GCM + outer Mysten SEAL on Walrus)
   * and commits them idempotently via `@mysten-incubation/memwal`.
   */
  async pushSegments(params: {
    roomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
    segments: ReadonlyArray<PortableChatDagSegment>;
  }): Promise<{
    accountId: string;
    namespace: string;
    acceptedSegments: Array<{ segmentId: string; jobId: string; status: string }>;
  }> {
    const cleanRoom = params.roomKey.trim().toLowerCase();
    if (!cleanRoom || params.segments.length === 0) {
      return { accountId: '', namespace: '', acceptedSegments: [] };
    }

    // Stage immediately in ephemeral memory so concurrent tabs/devices pulling within seconds
    // receive the segment even before Walrus blob finalization completes.
    for (const seg of params.segments) {
      this.stageSegmentInMemory(cleanRoom, seg);
    }

    const { account, seeds } = await this.ensureProvisionedAccount({
      roomKey: cleanRoom,
      userAddress: params.userAddress,
      userGmail: params.userGmail,
      record: params.record,
    });

    const client = this.buildSdkClient(cleanRoom, account, seeds);
    const acceptedSegments: Array<{ segmentId: string; jobId: string; status: string }> = [];

    try {
      for (const seg of params.segments) {
        if (!seg?.segmentId || !Array.isArray(seg.nodes) || seg.nodes.length === 0) continue;
        const normalizedSeg: PortableChatDagSegment = {
          segmentId: String(seg.segmentId).slice(0, 64),
          roomKey: cleanRoom,
          minClock: Number(seg.minClock || 0),
          maxClock: Number(seg.maxClock || 0),
          createdAtMs: Number(seg.createdAtMs || Date.now()),
          nodes: seg.nodes,
          edges: Array.isArray(seg.edges) ? seg.edges : [],
        };
        const envelopeText = encodeEncryptedDagSegmentEnvelope(normalizedSeg, seeds.payloadKeyHex);
        const idempotencyKey = `iw_dag_${normalizedSeg.segmentId}`.replace(/[^A-Za-z0-9_-]/g, '_');

        const accepted = await client.remember(envelopeText, account.namespace, {
          idempotencyKey,
          dedupe: true,
        });
        const jobId = String(accepted?.job_id || accepted?.id || normalizedSeg.segmentId);
        this.stageSegmentInMemory(cleanRoom, normalizedSeg, jobId);
        acceptedSegments.push({
          segmentId: normalizedSeg.segmentId,
          jobId,
          status: String(accepted?.status || 'accepted'),
        });
      }
    } finally {
      if (typeof client?.destroy === 'function' && !this.testDeps?.createMemWalClient) {
        client.destroy();
      }
    }

    return {
      accountId: account.accountId,
      namespace: account.namespace,
      acceptedSegments,
    };
  }

  private async downloadAndDecryptWalrusBlobs(params: {
    blobIds: string[];
    account: StoredUserMemWalAccount;
    seeds: DecryptedMemWalSeeds;
  }): Promise<string[]> {
    if (params.blobIds.length === 0) return [];
    const aggregatorBase =
      params.account.network === 'mainnet'
        ? 'https://aggregator.walrus-mainnet.walrus.space'
        : 'https://aggregator.walrus-testnet.walrus.space';

    const downloaded: Array<{ blobId: string; bytes: Uint8Array; parsed: any }> = [];
    const immutablePkg = normalizeSuiAddress(params.account.packageId);

    await Promise.all(
      params.blobIds.map(async (blobId) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const resp = await fetch(`${aggregatorBase}/v1/blobs/${encodeURIComponent(blobId)}`, {
            signal: controller.signal,
          });
          if (!resp.ok) return;
          const bytes = new Uint8Array(await resp.arrayBuffer());
          const parsed = EncryptedObject.parse(bytes);
          if (normalizeSuiAddress(parsed.packageId) !== immutablePkg) return;
          downloaded.push({ blobId, bytes, parsed });
        } catch {
          // Blob may still be propagating on public aggregator; recall() fallback handles it
        } finally {
          clearTimeout(timer);
        }
      })
    );

    if (downloaded.length === 0) return [];

    const delegateKeypair = Ed25519Keypair.fromSecretKey(
      Buffer.from(params.seeds.delegateSeedHex, 'hex')
    );
    const sealClient = new SealClient({
      suiClient: gasStationClient as any,
      serverConfigs:
        params.account.network === 'mainnet' ? MAINNET_SEAL_SERVERS : TESTNET_SEAL_SERVERS,
      verifyKeyServers: false,
    });

    const sessionKey = await SessionKey.create({
      address: delegateKeypair.toSuiAddress(),
      packageId: params.account.packageId,
      ttlMin: 5,
      signer: delegateKeypair,
      suiClient: gasStationClient as any,
    });

    const plaintexts: string[] = [];
    for (const item of downloaded) {
      try {
        const idHex = String(item.parsed.id || '').replace(/^0x/i, '');
        const idBytes = Array.from(Buffer.from(idHex, 'hex'));
        const tx = new Transaction();
        tx.moveCall({
          target: `${params.account.packageId}::account::seal_approve`,
          arguments: [
            tx.pure.vector('u8', idBytes),
            tx.object(params.account.registryId),
            tx.object(params.account.accountId),
          ],
        });
        const txBytes = await tx.build({
          client: gasStationClient as any,
          onlyTransactionKind: true,
        });
        await sealClient.fetchKeys({
          ids: [item.parsed.id],
          txBytes,
          sessionKey,
          threshold: 2,
        });
        const decrypted = await sealClient.decrypt({
          data: item.bytes,
          sessionKey,
          txBytes,
        });
        plaintexts.push(new TextDecoder().decode(decrypted));
      } catch {
        // Fallback handled by relayer recall below if any blob fails direct decrypt
      }
    }

    return plaintexts;
  }

  /**
   * Silently pulls & decrypts missing Chat DAG segments from MemWal / Walrus for a second device.
   * Performs zero chain transactions when no MemWal account has been provisioned yet.
   */
  async pullSegments(params: {
    roomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
    cursor?: string | null;
    knownSegmentIds?: ReadonlyArray<string>;
  }): Promise<{
    provisioned: boolean;
    accountId: string | null;
    namespace: string | null;
    segments: PortableChatDagSegment[];
    nextCursor: string | null;
  }> {
    const cleanRoom = params.roomKey.trim().toLowerCase();
    if (!cleanRoom) {
      return {
        provisioned: false,
        accountId: null,
        namespace: null,
        segments: [],
        nextCursor: null,
      };
    }

    const knownIds = new Set((params.knownSegmentIds || []).map((s) => String(s)));
    const segmentsById = new Map<string, PortableChatDagSegment>();

    // 1. Include any hot ephemeral segments pushed moments ago
    for (const staged of this.getStagedSegmentsInMemory(cleanRoom)) {
      if (!knownIds.has(staged.segmentId)) {
        segmentsById.set(staged.segmentId, staged);
      }
    }

    const { account } = await this.loadStoredAccountFromUserRecord(
      cleanRoom,
      params.record,
      params.userAddress,
      params.userGmail
    );

    if (!account) {
      return {
        provisioned: false,
        accountId: null,
        namespace: null,
        segments: Array.from(segmentsById.values()).sort((a, b) => a.minClock - b.minClock),
        nextCursor: params.cursor || null,
      };
    }

    let seeds: DecryptedMemWalSeeds;
    try {
      seeds = this.decryptAccountSeeds(cleanRoom, account);
    } catch {
      return {
        provisioned: false,
        accountId: account.accountId,
        namespace: account.namespace,
        segments: Array.from(segmentsById.values()).sort((a, b) => a.minClock - b.minClock),
        nextCursor: params.cursor || null,
      };
    }

    const client = this.buildSdkClient(cleanRoom, account, seeds);
    let nextCursor: string | null = params.cursor || null;

    try {
      const discoveredBlobIds: string[] = [];

      // 2. Enumerate inventory via cursor-paginated `listMemories`
      if (typeof client.listMemories === 'function') {
        let pageCursor: string | undefined = params.cursor || undefined;
        for (let pageIdx = 0; pageIdx < 5; pageIdx += 1) {
          const page = await client.listMemories({
            cursor: pageCursor,
            namespace: account.namespace,
            limit: 100,
          });
          const memories = Array.isArray(page?.memories) ? page.memories : [];
          for (const m of memories) {
            if (m?.blob_id) discoveredBlobIds.push(String(m.blob_id));
          }
          if (page?.next_cursor) {
            pageCursor = String(page.next_cursor);
            nextCursor = pageCursor;
          }
          if (!page?.has_more) break;
        }
      }

      // 3. Direct Walrus download + SEAL decrypt for discovered blobs (skipping in mock mode)
      let decodedFromDirectWalrus = 0;
      if (discoveredBlobIds.length > 0 && !this.testDeps?.createMemWalClient) {
        const plaintexts = await this.downloadAndDecryptWalrusBlobs({
          blobIds: discoveredBlobIds,
          account,
          seeds,
        });
        for (const text of plaintexts) {
          try {
            const seg = decodeEncryptedDagSegmentEnvelope(text, cleanRoom, seeds.payloadKeyHex);
            if (seg && !knownIds.has(seg.segmentId)) {
              segmentsById.set(seg.segmentId, seg);
              decodedFromDirectWalrus += 1;
            }
          } catch {
            // Ignore non-DAG memories in namespace
          }
        }
      }

      // 4. Fallback / Mock path: relayer `recall` for any newly minted blobs not yet on public aggregator
      if (
        (this.testDeps?.createMemWalClient ||
          (discoveredBlobIds.length > 0 && decodedFromDirectWalrus < discoveredBlobIds.length) ||
          (!params.cursor && segmentsById.size === 0)) &&
        typeof client.recall === 'function'
      ) {
        const recalled = await client
          .recall({
            query: ENVELOPE_HEADER_PREFIX,
            limit: 100,
            sort: 'recent',
            namespace: account.namespace,
          })
          .catch(() => ({ results: [] }));
        for (const hit of recalled?.results || []) {
          if (!hit?.text) continue;
          try {
            const seg = decodeEncryptedDagSegmentEnvelope(
              String(hit.text),
              cleanRoom,
              seeds.payloadKeyHex
            );
            if (seg && !knownIds.has(seg.segmentId)) {
              segmentsById.set(seg.segmentId, seg);
            }
          } catch {
            // Ignore unrelated items
          }
        }
      }
    } finally {
      if (typeof client?.destroy === 'function' && !this.testDeps?.createMemWalClient) {
        client.destroy();
      }
    }

    const orderedSegments = Array.from(segmentsById.values()).sort((a, b) => {
      if (a.minClock !== b.minClock) return a.minClock - b.minClock;
      return a.createdAtMs - b.createdAtMs;
    });

    return {
      provisioned: true,
      accountId: account.accountId,
      namespace: account.namespace,
      segments: orderedSegments,
      nextCursor,
    };
  }
}
