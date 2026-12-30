import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { bcs } from '@mysten/sui/bcs';
import { gasStationClient } from '../gas-station/gas-station.service.js';
import {
  IWALLET_PACKAGE_ID,
  IWALLET_STRUCT_PACKAGE_ID,
  canonicalCoinTypeKey,
  listAllOwnerIncomingBalances,
  readPublicVaultBalanceSnapshot,
  registerVaultStagingNotificationHook,
  resolveIWalletCoinType,
  stageVaultIncomingAssetsByIdentityId,
  type PublicVaultBalanceSnapshot,
  type VaultLocalStagedNotification,
} from '../iwallet_zk.js';
import {
  listAllActiveVaultIdentities,
  recordAssetTransferIfMissing,
  recordVaultTransaction,
  type ActiveVaultIdentityDescriptor,
} from '../db.js';
import { fetchRealtimeSuiPrice } from '../price/sui-price.js';
import { registerVaultAutoStageTriggerHook } from './auto-stage-bus.js';

// ============================================================================
// BCS SCHEMAS FOR `iwallet::prototype` EVENTS (matching prototype.move)
// ============================================================================

export const VAULT_DEPOSIT_EVENT_BCS = bcs.struct('VaultDepositEvent', {
  identity_id: bcs.Address,
  coin_type: bcs.string(),
  amount: bcs.u64(),
});

export const AGENT_EXECUTION_EVENT_BCS = bcs.struct('AgentExecutionEvent', {
  identity_id: bcs.Address,
  nonce: bcs.vector(bcs.u8()),
  amount: bcs.u64(),
  recipient: bcs.Address,
  coin_type: bcs.string(),
});

export const OWNER_WITHDRAW_EVENT_BCS = bcs.struct('OwnerWithdrawEvent', {
  identity_id: bcs.Address,
  coin_type: bcs.string(),
  amount: bcs.u64(),
  owner: bcs.Address,
});

export const POLICY_UPDATED_EVENT_BCS = bcs.struct('PolicyUpdatedEvent', {
  identity_id: bcs.Address,
  budget_cap: bcs.u64(),
  expiration_ms: bcs.u64(),
});

export const COIN_POLICY_UPDATED_EVENT_BCS = bcs.struct('CoinPolicyUpdatedEvent', {
  identity_id: bcs.Address,
  coin_type: bcs.string(),
  budget_cap: bcs.u64(),
  expiration_ms: bcs.u64(),
});

export const IDENTITY_CREATED_EVENT_BCS = bcs.struct('IdentityCreated', {
  id: bcs.Address,
  msg: bcs.string(),
});

export type PrototypeMoveEventName =
  | 'VaultDepositEvent'
  | 'AgentExecutionEvent'
  | 'OwnerWithdrawEvent'
  | 'PolicyUpdatedEvent'
  | 'CoinPolicyUpdatedEvent'
  | 'IdentityCreated';

export type VaultSystemEventKind =
  | 'BAG_DEPOSIT'
  | 'BAG_WITHDRAW'
  | 'POLICY_UPDATED'
  | 'IDENTITY_CREATED';

export interface RawChainEventInput {
  eventType?: string | null;
  packageId?: string | null;
  module?: string | null;
  sender?: string | null;
  bcs?: Uint8Array | null;
  contents?: { value?: Uint8Array | null } | null;
  json?: unknown;
  checkpoint?: string | bigint | number | null;
  transactionDigest?: string | null;
  eventIndex?: number | null;
}

export interface ParsedVaultChainEvent {
  kind: VaultSystemEventKind;
  moveEventName: PrototypeMoveEventName;
  identityId: string;
  txDigest: string;
  eventIndex: number;
  checkpoint: string | null;
  sender: string | null;
  coinType: string | null;
  amountRaw: string | null;
  counterparty: string | null;
  budgetCapRaw: string | null;
  expirationMs: number | null;
}

export interface VaultSystemEvent {
  kind: VaultSystemEventKind;
  moveEventName: PrototypeMoveEventName;
  identityId: string;
  txDigest: string;
  eventIndex: number;
  checkpoint: string | null;
  sender: string | null;
  coinType: string | null;
  symbol: string | null;
  amountRaw: string | null;
  amountFormatted: string | null;
  counterparty: string | null;
  budgetCapRaw: string | null;
  expirationMs: number | null;
  snapshot: PublicVaultBalanceSnapshot | null;
  suiPriceUsd: number | null;
  timestamp: string;
}

export type VaultEventSubscriber = (event: VaultSystemEvent) => void | Promise<void>;

function normalizeHexAddr(raw?: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('0x') || s.startsWith('0X')) {
    return `0x${s.slice(2).toLowerCase().padStart(64, '0')}`;
  }
  if (/^[0-9a-fA-F]{40,64}$/.test(s)) {
    return `0x${s.toLowerCase().padStart(64, '0')}`;
  }
  return s;
}

/**
 * Unwraps either a plain JS JSON object (from `client.listEvents`) or a
 * `google.protobuf.Value` tree (from `subscriptionService.subscribeEvents`).
 */
export function unwrapProtobufOrJsonValue(val: unknown): any {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'object') return val;
  const obj = val as Record<string, any>;
  if (obj.kind && typeof obj.kind === 'object' && 'oneofKind' in obj.kind) {
    const k = obj.kind;
    switch (k.oneofKind) {
      case 'nullValue':
        return null;
      case 'numberValue':
        return k.numberValue;
      case 'stringValue':
        return k.stringValue;
      case 'boolValue':
        return k.boolValue;
      case 'listValue':
        return Array.isArray(k.listValue?.values)
          ? k.listValue.values.map((item: unknown) => unwrapProtobufOrJsonValue(item))
          : [];
      case 'structValue': {
        const out: Record<string, any> = {};
        const fields = k.structValue?.fields || {};
        for (const [fieldKey, fieldVal] of Object.entries(fields)) {
          out[fieldKey] = unwrapProtobufOrJsonValue(fieldVal);
        }
        return out;
      }
      default:
        return null;
    }
  }
  return obj;
}

function extractShortPrototypeEventName(eventType?: string | null): PrototypeMoveEventName | null {
  if (!eventType) return null;
  const clean = eventType.trim().split('<')[0]!;
  const parts = clean.split('::');
  if (parts.length < 3) return null;
  const mod = parts[parts.length - 2];
  const shortName = parts[parts.length - 1];
  if (mod !== 'prototype') return null;
  switch (shortName) {
    case 'VaultDepositEvent':
    case 'AgentExecutionEvent':
    case 'OwnerWithdrawEvent':
    case 'PolicyUpdatedEvent':
    case 'CoinPolicyUpdatedEvent':
    case 'IdentityCreated':
      return shortName;
    default:
      return null;
  }
}

/**
 * Deterministically decodes a Move event emitted by `iwallet::prototype` from either
 * raw BCS bytes (`event.contents.value` / `event.bcs`) or JSON (`event.json`).
 */
export function decodeRawPrototypeEvent(raw: RawChainEventInput): ParsedVaultChainEvent | null {
  const moveEventName = extractShortPrototypeEventName(raw.eventType);
  if (!moveEventName) return null;

  const bcsBytes =
    raw.bcs instanceof Uint8Array && raw.bcs.length > 0
      ? raw.bcs
      : raw.contents?.value instanceof Uint8Array && raw.contents.value.length > 0
        ? raw.contents.value
        : null;

  const jsonObj = (unwrapProtobufOrJsonValue(raw.json) || {}) as Record<string, any>;
  const txDigest = String(raw.transactionDigest || '').trim();
  const eventIndex = typeof raw.eventIndex === 'number' ? raw.eventIndex : 0;
  const checkpoint =
    raw.checkpoint !== undefined && raw.checkpoint !== null ? String(raw.checkpoint) : null;
  const sender = raw.sender ? normalizeHexAddr(raw.sender) : null;

  try {
    if (moveEventName === 'VaultDepositEvent') {
      const parsed = bcsBytes ? VAULT_DEPOSIT_EVENT_BCS.parse(bcsBytes) : null;
      const identityId = normalizeHexAddr(parsed?.identity_id ?? jsonObj.identity_id);
      const rawCoin = String(parsed?.coin_type ?? jsonObj.coin_type ?? '').trim();
      const coinType =
        rawCoin && !rawCoin.startsWith('0x') && rawCoin.includes('::') ? `0x${rawCoin}` : rawCoin;
      const amountRaw = String(parsed?.amount ?? jsonObj.amount ?? '0');
      if (!identityId.startsWith('0x')) return null;
      return {
        kind: 'BAG_DEPOSIT',
        moveEventName,
        identityId,
        txDigest,
        eventIndex,
        checkpoint,
        sender,
        coinType: coinType || null,
        amountRaw,
        counterparty: sender,
        budgetCapRaw: null,
        expirationMs: null,
      };
    }

    if (moveEventName === 'AgentExecutionEvent') {
      const parsed = bcsBytes ? AGENT_EXECUTION_EVENT_BCS.parse(bcsBytes) : null;
      const identityId = normalizeHexAddr(parsed?.identity_id ?? jsonObj.identity_id);
      const recipient = normalizeHexAddr(parsed?.recipient ?? jsonObj.recipient);
      const rawCoin = String(parsed?.coin_type ?? jsonObj.coin_type ?? '').trim();
      const coinType =
        rawCoin && !rawCoin.startsWith('0x') && rawCoin.includes('::') ? `0x${rawCoin}` : rawCoin;
      const amountRaw = String(parsed?.amount ?? jsonObj.amount ?? '0');
      if (!identityId.startsWith('0x')) return null;
      return {
        kind: 'BAG_WITHDRAW',
        moveEventName,
        identityId,
        txDigest,
        eventIndex,
        checkpoint,
        sender,
        coinType: coinType || null,
        amountRaw,
        counterparty: recipient || null,
        budgetCapRaw: null,
        expirationMs: null,
      };
    }

    if (moveEventName === 'OwnerWithdrawEvent') {
      const parsed = bcsBytes ? OWNER_WITHDRAW_EVENT_BCS.parse(bcsBytes) : null;
      const identityId = normalizeHexAddr(parsed?.identity_id ?? jsonObj.identity_id);
      const owner = normalizeHexAddr(parsed?.owner ?? jsonObj.owner);
      const rawCoin = String(parsed?.coin_type ?? jsonObj.coin_type ?? '').trim();
      const coinType =
        rawCoin && !rawCoin.startsWith('0x') && rawCoin.includes('::') ? `0x${rawCoin}` : rawCoin;
      const amountRaw = String(parsed?.amount ?? jsonObj.amount ?? '0');
      if (!identityId.startsWith('0x')) return null;
      return {
        kind: 'BAG_WITHDRAW',
        moveEventName,
        identityId,
        txDigest,
        eventIndex,
        checkpoint,
        sender,
        coinType: coinType || null,
        amountRaw,
        counterparty: owner || null,
        budgetCapRaw: null,
        expirationMs: null,
      };
    }

    if (moveEventName === 'PolicyUpdatedEvent') {
      const parsed = bcsBytes ? POLICY_UPDATED_EVENT_BCS.parse(bcsBytes) : null;
      const identityId = normalizeHexAddr(parsed?.identity_id ?? jsonObj.identity_id);
      const budgetCapRaw = String(parsed?.budget_cap ?? jsonObj.budget_cap ?? '0');
      const expirationMs = Number(parsed?.expiration_ms ?? jsonObj.expiration_ms ?? 0);
      if (!identityId.startsWith('0x')) return null;
      return {
        kind: 'POLICY_UPDATED',
        moveEventName,
        identityId,
        txDigest,
        eventIndex,
        checkpoint,
        sender,
        coinType: null,
        amountRaw: null,
        counterparty: null,
        budgetCapRaw,
        expirationMs,
      };
    }

    if (moveEventName === 'CoinPolicyUpdatedEvent') {
      const parsed = bcsBytes ? COIN_POLICY_UPDATED_EVENT_BCS.parse(bcsBytes) : null;
      const identityId = normalizeHexAddr(parsed?.identity_id ?? jsonObj.identity_id);
      const rawCoin = String(parsed?.coin_type ?? jsonObj.coin_type ?? '').trim();
      const coinType =
        rawCoin && !rawCoin.startsWith('0x') && rawCoin.includes('::') ? `0x${rawCoin}` : rawCoin;
      const budgetCapRaw = String(parsed?.budget_cap ?? jsonObj.budget_cap ?? '0');
      const expirationMs = Number(parsed?.expiration_ms ?? jsonObj.expiration_ms ?? 0);
      if (!identityId.startsWith('0x')) return null;
      return {
        kind: 'POLICY_UPDATED',
        moveEventName,
        identityId,
        txDigest,
        eventIndex,
        checkpoint,
        sender,
        coinType: coinType || null,
        amountRaw: null,
        counterparty: null,
        budgetCapRaw,
        expirationMs,
      };
    }

    if (moveEventName === 'IdentityCreated') {
      const parsed = bcsBytes ? IDENTITY_CREATED_EVENT_BCS.parse(bcsBytes) : null;
      const identityId = normalizeHexAddr(parsed?.id ?? jsonObj.id);
      if (!identityId.startsWith('0x')) return null;
      return {
        kind: 'IDENTITY_CREATED',
        moveEventName,
        identityId,
        txDigest,
        eventIndex,
        checkpoint,
        sender,
        coinType: null,
        amountRaw: null,
        counterparty: null,
        budgetCapRaw: null,
        expirationMs: null,
      };
    }
  } catch {
    return null;
  }

  return null;
}

export interface VaultEventListenerDeps {
  resolveCoinMetaFn?: typeof resolveIWalletCoinType;
  readSnapshotFn?: (identityId: string) => Promise<PublicVaultBalanceSnapshot | null>;
  recordTransferFn?: typeof recordAssetTransferIfMissing;
  recordVaultTxFn?: typeof recordVaultTransaction;
  stageIncomingFn?: typeof stageVaultIncomingAssetsByIdentityId;
  listIncomingBalancesFn?: typeof listAllOwnerIncomingBalances;
  listActiveVaultsFn?: typeof listAllActiveVaultIdentities;
  fetchSuiPriceUsdFn?: () => Promise<number | null>;
}

const MAX_SEEN_KEYS = 2_048;
const DEFAULT_SWEEP_INTERVAL_MS = 20_000;
const DEFAULT_DIRECTORY_REFRESH_MS = 60_000;
const DEFAULT_FALLBACK_EVENT_POLL_MS = 15_000;
const STAGE_COOLDOWN_MS = 2_000;

@Injectable()
export class VaultEventListenerService implements OnModuleInit, OnModuleDestroy {
  private readonly subscribers = new Set<VaultEventSubscriber>();
  private readonly knownVaults = new Map<string, ActiveVaultIdentityDescriptor>();
  private readonly seenEventKeys = new Map<string, number>();
  private readonly eventCursorsByPackage = new Map<string, string>();
  private readonly inFlightStaging = new Set<string>();
  private readonly pendingRestage = new Set<string>();
  private readonly lastStageCompletedAt = new Map<string, number>();

  private deps: VaultEventListenerDeps = {};
  private started = false;
  private destroyed = false;
  private eventStreamConnected = false;
  private txStreamConnected = false;
  private lastEventReceivedAt: string | null = null;
  private lastStagingRunAt: string | null = null;
  private processedEventCount = 0;
  private autoStagedBatchCount = 0;

  private eventStreamAbort: AbortController | null = null;
  private txStreamAbort: AbortController | null = null;
  private currentTxSubscribedKey = '';
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private directoryTimer: ReturnType<typeof setInterval> | null = null;
  private fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
  private unregisterLocalStageHook: (() => void) | null = null;
  private unregisterAutoStageTriggerHook: (() => void) | null = null;

  static createForTest(deps: VaultEventListenerDeps): VaultEventListenerService {
    const svc = new VaultEventListenerService();
    svc.deps = deps;
    return svc;
  }

  onModuleInit(): void {
    const isNodeTestRunner =
      process.execArgv.includes('--test') || process.argv.includes('--test');
    if (process.env.VAULT_WORKER_ENABLED === 'false' || isNodeTestRunner) {
      return;
    }
    void this.start();
  }

  onModuleDestroy(): void {
    this.stop();
  }

  subscribe(listener: VaultEventSubscriber): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  registerKnownVault(descriptor: ActiveVaultIdentityDescriptor): void {
    const clean = normalizeHexAddr(descriptor.identityId);
    if (!clean.startsWith('0x')) return;
    const key = clean.toLowerCase();
    const prev = this.knownVaults.get(key);
    const isNew = !prev;
    this.knownVaults.set(key, {
      identityId: clean,
      userAddress: descriptor.userAddress || prev?.userAddress || null,
      agentName: descriptor.agentName || prev?.agentName || null,
      suinsName: descriptor.suinsName || prev?.suinsName || null,
      authorizedGmail: descriptor.authorizedGmail || prev?.authorizedGmail || null,
    });
    if (isNew && this.started && !this.destroyed) {
      this.restartTransactionStreamIfVaultSetChanged();
    }
  }

  isKnownVault(identityId?: string | null): boolean {
    if (!identityId) return false;
    return this.knownVaults.has(normalizeHexAddr(identityId).toLowerCase());
  }

  getWorkerStatus() {
    return {
      running: this.started && !this.destroyed,
      eventStreamConnected: this.eventStreamConnected,
      txStreamConnected: this.txStreamConnected,
      monitoredVaultCount: this.knownVaults.size,
      processedEventCount: this.processedEventCount,
      autoStagedBatchCount: this.autoStagedBatchCount,
      lastEventReceivedAt: this.lastEventReceivedAt,
      lastStagingRunAt: this.lastStagingRunAt,
    };
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.destroyed = false;

    this.unregisterLocalStageHook = registerVaultStagingNotificationHook((payload) =>
      this.handleInProcessStageNotification(payload)
    );
    this.unregisterAutoStageTriggerHook = registerVaultAutoStageTriggerHook(
      (identityId, reason, opts) => {
        if (!this.isKnownVault(identityId)) {
          this.registerKnownVault({
            identityId,
            userAddress: null,
            agentName: opts?.agentName || null,
            suinsName: null,
            authorizedGmail: null,
          });
        }
        this.nudgeVaultStaging(identityId, reason);
      }
    );

    await this.refreshKnownVaultDirectory().catch(() => {});
    await this.seedInitialEventCursors().catch(() => {});

    // Kick off non-blocking initial zero-gas sweep so any coins received while backend was offline stage immediately
    void this.sweepAllKnownVaultsOnce();

    void this.runEventSubscriptionLoop();
    void this.runTransactionSubscriptionLoop();

    this.sweepTimer = setInterval(() => {
      void this.sweepAllKnownVaultsOnce();
    }, DEFAULT_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();

    this.directoryTimer = setInterval(() => {
      void this.refreshKnownVaultDirectory();
    }, DEFAULT_DIRECTORY_REFRESH_MS);
    this.directoryTimer.unref?.();

    this.fallbackPollTimer = setInterval(() => {
      if (!this.eventStreamConnected) {
        void this.catchUpEventsFromCursors();
      }
    }, DEFAULT_FALLBACK_EVENT_POLL_MS);
    this.fallbackPollTimer.unref?.();
  }

  stop(): void {
    this.destroyed = true;
    this.started = false;
    this.eventStreamConnected = false;
    this.txStreamConnected = false;
    this.eventStreamAbort?.abort();
    this.txStreamAbort?.abort();
    this.eventStreamAbort = null;
    this.txStreamAbort = null;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.directoryTimer) clearInterval(this.directoryTimer);
    if (this.fallbackPollTimer) clearInterval(this.fallbackPollTimer);
    this.sweepTimer = null;
    this.directoryTimer = null;
    this.fallbackPollTimer = null;
    if (this.unregisterLocalStageHook) {
      this.unregisterLocalStageHook();
      this.unregisterLocalStageHook = null;
    }
    if (this.unregisterAutoStageTriggerHook) {
      this.unregisterAutoStageTriggerHook();
      this.unregisterAutoStageTriggerHook = null;
    }
  }

  /**
   * Queues an immediate zero-gas incoming-balance check + automatic staging PTB (if > 0)
   * for `identityId`, coalescing burst nudges cleanly per vault.
   */
  nudgeVaultStaging(identityId: string | null | undefined, _reason = 'nudge'): void {
    const clean = normalizeHexAddr(identityId);
    if (!clean.startsWith('0x') || this.destroyed) return;
    void this.runVaultStageCheck(clean, false);
  }

  async runVaultStageCheck(identityId: string, bypassCooldown = false): Promise<boolean> {
    const clean = normalizeHexAddr(identityId);
    if (!clean.startsWith('0x')) return false;
    const key = clean.toLowerCase();

    if (this.inFlightStaging.has(key)) {
      this.pendingRestage.add(key);
      return false;
    }

    const lastDone = this.lastStageCompletedAt.get(key) || 0;
    if (!bypassCooldown && Date.now() - lastDone < STAGE_COOLDOWN_MS) {
      return false;
    }

    this.inFlightStaging.add(key);
    try {
      const listFn = this.deps.listIncomingBalancesFn || listAllOwnerIncomingBalances;
      const incoming = await listFn(clean).catch(() => []);
      const hasPending = incoming.some(
        (b) => b.totalBalance > 0n || b.coinBalance > 0n || b.addressBalance > 0n
      );
      if (!hasPending) {
        return false;
      }

      const descriptor = this.knownVaults.get(key);
      const stageFn = this.deps.stageIncomingFn || stageVaultIncomingAssetsByIdentityId;
      const res = await stageFn(clean, {
        agentName: descriptor?.agentName || null,
      });
      this.lastStageCompletedAt.set(key, Date.now());
      this.lastStagingRunAt = new Date().toISOString();
      if (res.status === 'success') {
        this.autoStagedBatchCount += 1;
        return true;
      }
      return false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[VaultWorker] Auto-stage check failed for ${clean.slice(0, 10)}...: ${msg}`);
      return false;
    } finally {
      this.inFlightStaging.delete(key);
      if (this.pendingRestage.delete(key) && !this.destroyed) {
        setTimeout(() => {
          if (!this.destroyed) void this.runVaultStageCheck(clean, true);
        }, 400).unref?.();
      }
    }
  }

  /**
   * Processes a decoded `iwallet::prototype` Move event idempotently:
   * 1. Deduplicates against `(txDigest:eventIndex)` and semantic `(txDigest:eventName:identityId:coinKey:amount)`
   * 2. Performs automatic system adjustments (Supabase `asset_transfers` ledger sync, cross-vault `@user -> @user` staging)
   * 3. Reads a fresh canonical `PublicVaultBalanceSnapshot`
   * 4. Broadcasts `VaultSystemEvent` to `/ws/vault-events` subscribers
   */
  async processParsedChainEvent(parsed: ParsedVaultChainEvent): Promise<VaultSystemEvent | null> {
    if (this.markOrCheckDuplicate(parsed)) {
      return null;
    }

    this.processedEventCount += 1;
    this.lastEventReceivedAt = new Date().toISOString();

    if (parsed.kind === 'IDENTITY_CREATED') {
      this.registerKnownVault({
        identityId: parsed.identityId,
        userAddress: parsed.sender,
        agentName: null,
        suinsName: null,
        authorizedGmail: null,
      });
    }

    const resolveMetaFn = this.deps.resolveCoinMetaFn || resolveIWalletCoinType;
    const recordTransferFn = this.deps.recordTransferFn || recordAssetTransferIfMissing;
    const readSnapshotFn = this.deps.readSnapshotFn || readPublicVaultBalanceSnapshot;
    const fetchPriceFn =
      this.deps.fetchSuiPriceUsdFn ||
      (async () => {
        const q = await fetchRealtimeSuiPrice({ currency: 'USD' }).catch(() => null);
        return q?.priceUsd ?? null;
      });

    let symbol: string | null = null;
    let resolvedCoinType: string | null = parsed.coinType;
    let amountFormatted: string | null = null;

    if (parsed.coinType) {
      const meta = await resolveMetaFn(parsed.coinType).catch(() => ({
        symbol: (parsed.coinType!.split('::').pop() || 'TOKEN').toUpperCase(),
        name: 'Token',
        coinType: parsed.coinType!,
        decimals: 9,
      }));
      symbol = meta.symbol;
      resolvedCoinType = meta.coinType;
      if (parsed.amountRaw !== null) {
        const rawBig = BigInt(parsed.amountRaw || '0');
        const div = Math.pow(10, meta.decimals || (meta.symbol === 'USDC' ? 6 : 9));
        amountFormatted = `${(Number(rawBig) / div).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        })} ${meta.symbol}`;
      }
    }

    // Adjustment 1: Deduplicated Supabase `asset_transfers` ledger sync
    if (
      parsed.kind === 'BAG_DEPOSIT' &&
      parsed.amountRaw &&
      BigInt(parsed.amountRaw) > 0n &&
      symbol &&
      resolvedCoinType &&
      amountFormatted
    ) {
      await recordTransferFn({
        direction: 'RECEIVE',
        assetSymbol: symbol,
        coinType: resolvedCoinType,
        amountFormatted,
        amountRaw: parsed.amountRaw,
        senderAddress: parsed.sender || 'external-sui-wallet',
        recipientAddress: parsed.identityId,
        txDigest: parsed.txDigest || null,
        policyObjectId: parsed.identityId,
      }).catch(() => {});
    } else if (
      parsed.kind === 'BAG_WITHDRAW' &&
      parsed.amountRaw &&
      BigInt(parsed.amountRaw) > 0n &&
      symbol &&
      resolvedCoinType &&
      amountFormatted
    ) {
      await recordTransferFn({
        direction: 'SEND',
        assetSymbol: symbol,
        coinType: resolvedCoinType,
        amountFormatted,
        amountRaw: parsed.amountRaw,
        senderAddress: parsed.identityId,
        recipientAddress: parsed.counterparty || parsed.identityId,
        txDigest: parsed.txDigest || null,
        policyObjectId: parsed.identityId,
      }).catch(() => {});

      // Adjustment 2: Cross-vault `@user -> @user` automatic staging trigger!
      // When Vault A sends coins to Vault B (`counterparty`), immediately stage Vault B's incoming asset!
      if (
        parsed.counterparty &&
        parsed.counterparty.toLowerCase() !== parsed.identityId.toLowerCase() &&
        this.isKnownVault(parsed.counterparty)
      ) {
        this.nudgeVaultStaging(parsed.counterparty, 'cross_vault_transfer');
      }
    }

    // Adjustment 2B: Idempotently upsert observed on-chain Move events into `vault_transactions`
    const vaultTxFn =
      this.deps.recordVaultTxFn ?? (!this.deps.recordTransferFn ? recordVaultTransaction : null);
    if (vaultTxFn && parsed.txDigest) {
      const known = this.knownVaults.get(parsed.identityId.toLowerCase());
      const mapped =
        parsed.moveEventName === 'VaultDepositEvent'
          ? {
              protocol: 'iwallet' as const,
              action: 'receive',
              category: 'transfer' as const,
              direction: 'IN' as const,
              summary: `On-chain deposit of ${amountFormatted || parsed.amountRaw || 'assets'}`,
            }
          : parsed.moveEventName === 'AgentExecutionEvent'
            ? {
                protocol: 'iwallet' as const,
                action: 'send',
                category: 'transfer' as const,
                direction: 'OUT' as const,
                summary: `On-chain ZK agent transfer of ${amountFormatted || parsed.amountRaw || 'assets'}`,
              }
            : parsed.moveEventName === 'OwnerWithdrawEvent'
              ? {
                  protocol: 'iwallet' as const,
                  action: 'owner_sweep',
                  category: 'transfer' as const,
                  direction: 'OUT' as const,
                  summary: `On-chain Passkey owner withdrawal of ${amountFormatted || parsed.amountRaw || 'assets'}`,
                }
              : parsed.moveEventName === 'PolicyUpdatedEvent' ||
                  parsed.moveEventName === 'CoinPolicyUpdatedEvent'
                ? {
                    protocol: 'policy' as const,
                    action: 'update_policy',
                    category: 'policy' as const,
                    direction: 'SELF' as const,
                    summary: `On-chain ${symbol || 'SUI'} policy budget updated`,
                  }
                : {
                    protocol: 'iwallet' as const,
                    action: 'create_vault',
                    category: 'account' as const,
                    direction: 'SELF' as const,
                    summary: `Created IIdentityV2 vault ${parsed.identityId.slice(0, 10)}...`,
                  };
      await vaultTxFn({
        txDigest: parsed.txDigest,
        identityId: parsed.identityId,
        userAddress: known?.userAddress || parsed.sender || null,
        userGmail: known?.authorizedGmail || null,
        protocol: mapped.protocol,
        action: mapped.action,
        category: mapped.category,
        direction: mapped.direction,
        assetSymbol: symbol,
        coinType: resolvedCoinType,
        amountRaw: parsed.amountRaw || parsed.budgetCapRaw || null,
        amountFormatted,
        counterpartyAddress: parsed.counterparty || parsed.sender || null,
        summary: mapped.summary,
        metadata: {
          moveEventName: parsed.moveEventName,
          checkpoint: parsed.checkpoint,
          source: 'vault_event_listener',
        },
      }).catch(() => {});
    }

    // Adjustment 3: Read fresh canonical on-chain bag & incoming snapshot + live SUI USD price
    const [snapshot, suiPriceUsd] = await Promise.all([
      readSnapshotFn(parsed.identityId).catch(() => null),
      fetchPriceFn().catch(() => null),
    ]);

    const systemEvent: VaultSystemEvent = {
      kind: parsed.kind,
      moveEventName: parsed.moveEventName,
      identityId: snapshot?.identityId || parsed.identityId,
      txDigest: parsed.txDigest,
      eventIndex: parsed.eventIndex,
      checkpoint: parsed.checkpoint,
      sender: parsed.sender,
      coinType: resolvedCoinType,
      symbol,
      amountRaw: parsed.amountRaw,
      amountFormatted,
      counterparty: parsed.counterparty,
      budgetCapRaw: parsed.budgetCapRaw,
      expirationMs: parsed.expirationMs,
      snapshot,
      suiPriceUsd,
      timestamp: new Date().toISOString(),
    };

    await this.emitToSubscribers(systemEvent);
    return systemEvent;
  }

  async processRawChainEvent(raw: RawChainEventInput): Promise<VaultSystemEvent | null> {
    const decoded = decodeRawPrototypeEvent(raw);
    if (!decoded) return null;
    return this.processParsedChainEvent(decoded);
  }

  private async handleInProcessStageNotification(
    payload: VaultLocalStagedNotification
  ): Promise<void> {
    if (this.destroyed || payload.stagedCoins.length === 0) return;

    // Group staged coins by `(digest, canonicalCoinType)` to emit immediate BAG_DEPOSIT events
    // while registering semantic dedup keys so the subsequent chain stream frame won't double-fire
    const primaryDigest = payload.digests[payload.digests.length - 1] || '';
    const totalsByCoin = new Map<string, { coinType: string; rawSum: bigint }>();
    for (const item of payload.stagedCoins) {
      const k = canonicalCoinTypeKey(item.coinType);
      const prev = totalsByCoin.get(k);
      totalsByCoin.set(k, {
        coinType: item.bagKey || item.coinType,
        rawSum: (prev?.rawSum ?? 0n) + BigInt(item.balanceRaw || '0'),
      });
    }

    let syntheticIdx = 0;
    for (const entry of totalsByCoin.values()) {
      await this.processParsedChainEvent({
        kind: 'BAG_DEPOSIT',
        moveEventName: 'VaultDepositEvent',
        identityId: normalizeHexAddr(payload.identityId),
        txDigest: primaryDigest,
        eventIndex: -1 - syntheticIdx++,
        checkpoint: null,
        sender: null,
        coinType: entry.coinType,
        amountRaw: entry.rawSum.toString(),
        counterparty: null,
        budgetCapRaw: null,
        expirationMs: null,
      });
    }
  }

  private markOrCheckDuplicate(parsed: ParsedVaultChainEvent): boolean {
    const now = Date.now();
    const tx = (parsed.txDigest || '').trim();
    const idLower = parsed.identityId.toLowerCase();
    const coinCanon = parsed.coinType ? canonicalCoinTypeKey(parsed.coinType) : '';

    const exactKey =
      tx && parsed.eventIndex >= 0 ? `idx:${tx}:${parsed.eventIndex}` : '';
    const semanticKey = tx
      ? `sem:${tx}:${parsed.moveEventName}:${idLower}:${coinCanon}:${parsed.amountRaw ?? parsed.budgetCapRaw ?? ''}`
      : '';

    if ((exactKey && this.seenEventKeys.has(exactKey)) || (semanticKey && this.seenEventKeys.has(semanticKey))) {
      return true;
    }

    if (exactKey) this.seenEventKeys.set(exactKey, now);
    if (semanticKey) this.seenEventKeys.set(semanticKey, now);

    while (this.seenEventKeys.size > MAX_SEEN_KEYS) {
      const oldest = this.seenEventKeys.keys().next().value;
      if (!oldest) break;
      this.seenEventKeys.delete(oldest);
    }
    return false;
  }

  private async emitToSubscribers(event: VaultSystemEvent): Promise<void> {
    for (const sub of this.subscribers) {
      try {
        await sub(event);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private getMonitoredPackageIds(): string[] {
    const set = new Set<string>();
    if (IWALLET_STRUCT_PACKAGE_ID) set.add(IWALLET_STRUCT_PACKAGE_ID);
    if (IWALLET_PACKAGE_ID) set.add(IWALLET_PACKAGE_ID);
    return Array.from(set);
  }

  private async refreshKnownVaultDirectory(): Promise<void> {
    const listFn = this.deps.listActiveVaultsFn || listAllActiveVaultIdentities;
    const rows = await listFn();
    let added = false;
    for (const r of rows) {
      const clean = normalizeHexAddr(r.identityId);
      if (!clean.startsWith('0x')) continue;
      const key = clean.toLowerCase();
      if (!this.knownVaults.has(key)) added = true;
      this.knownVaults.set(key, { ...r, identityId: clean });
    }
    if (added && this.started && !this.destroyed) {
      this.restartTransactionStreamIfVaultSetChanged();
    }
  }

  private async sweepAllKnownVaultsOnce(): Promise<void> {
    if (this.destroyed || this.knownVaults.size === 0) return;
    const vaultIds = Array.from(this.knownVaults.values()).map((v) => v.identityId);
    const concurrency = 3;
    for (let i = 0; i < vaultIds.length; i += concurrency) {
      if (this.destroyed) break;
      const batch = vaultIds.slice(i, i + concurrency);
      await Promise.all(batch.map((id) => this.runVaultStageCheck(id, false)));
    }
  }

  private async seedInitialEventCursors(): Promise<void> {
    for (const pkg of this.getMonitoredPackageIds()) {
      const res = await gasStationClient
        .listEvents({
          filter: { eventType: `${pkg}::prototype` },
          order: 'descending',
          limit: 1,
        })
        .catch(() => null);
      if (res?.startCursor) {
        this.eventCursorsByPackage.set(pkg, res.startCursor);
      }
    }
  }

  private async catchUpEventsFromCursors(): Promise<void> {
    if (this.destroyed) return;
    for (const pkg of this.getMonitoredPackageIds()) {
      const cursor = this.eventCursorsByPackage.get(pkg);
      if (!cursor) {
        const latest = await gasStationClient
          .listEvents({
            filter: { eventType: `${pkg}::prototype` },
            order: 'descending',
            limit: 1,
          })
          .catch(() => null);
        if (latest?.startCursor) {
          this.eventCursorsByPackage.set(pkg, latest.startCursor);
        }
        continue;
      }

      let afterCursor: string | null = cursor;
      for (let page = 0; page < 5; page++) {
        if (this.destroyed || !afterCursor) break;
        const pageRes: Awaited<ReturnType<typeof gasStationClient.listEvents>> | null =
          await gasStationClient
            .listEvents({
              filter: { eventType: `${pkg}::prototype` },
              after: afterCursor,
              order: 'ascending',
              limit: 50,
            })
            .catch(() => null);
        if (!pageRes) break;

        for (const ev of pageRes.events || []) {
          await this.processRawChainEvent({
            eventType: ev.eventType,
            packageId: ev.packageId,
            module: ev.module,
            sender: ev.sender,
            bcs: ev.bcs,
            json: ev.json,
            checkpoint: ev.checkpoint,
            transactionDigest: ev.transactionDigest,
            eventIndex: ev.eventIndex,
          });
        }

        if (pageRes.endCursor) {
          afterCursor = pageRes.endCursor;
          this.eventCursorsByPackage.set(pkg, pageRes.endCursor);
        }
        if (!pageRes.hasNextPage) break;
      }
    }
  }

  private async runEventSubscriptionLoop(): Promise<void> {
    let backoffMs = 2_000;
    let lastStreamResetLogAt = 0;

    while (!this.destroyed) {
      const abort = new AbortController();
      this.eventStreamAbort = abort;
      try {
        const pkgs = this.getMonitoredPackageIds();
        const terms = pkgs.flatMap((pkg) => [
          {
            literals: [
              {
                negated: false,
                predicate: {
                  oneofKind: 'eventType' as const,
                  eventType: { eventType: `${pkg}::prototype` },
                },
              },
            ],
          },
          {
            literals: [
              {
                negated: false,
                predicate: {
                  oneofKind: 'emitModule' as const,
                  emitModule: { module: `${pkg}::prototype` },
                },
              },
            ],
          },
        ]);

        const call = gasStationClient.subscriptionService.subscribeEvents(
          {
            readMask: {
              paths: [
                'package_id',
                'module',
                'sender',
                'event_type',
                'contents',
                'json',
                'checkpoint',
                'transaction_digest',
                'event_index',
              ],
            },
            filter: { terms },
          },
          { abort: abort.signal }
        );

        let receivedFirstFrame = false;
        for await (const frame of call.responses) {
          if (this.destroyed) break;
          if (!receivedFirstFrame) {
            receivedFirstFrame = true;
            this.eventStreamConnected = true;
            backoffMs = 2_000;
            // Replay any gap between our last cursor and the stream's start watermark
            void this.catchUpEventsFromCursors();
          }
          if (frame.watermark?.cursor && frame.watermark.cursor.length > 0) {
            const b64 = Buffer.from(frame.watermark.cursor).toString('base64');
            for (const pkg of pkgs) {
              this.eventCursorsByPackage.set(pkg, b64);
            }
          }
          if (frame.event) {
            await this.processRawChainEvent({
              eventType: frame.event.eventType,
              packageId: frame.event.packageId,
              module: frame.event.module,
              sender: frame.event.sender,
              contents: frame.event.contents,
              json: frame.event.json,
              checkpoint: frame.event.checkpoint,
              transactionDigest: frame.event.transactionDigest,
              eventIndex: frame.event.eventIndex,
            });
          }
        }
      } catch (err) {
        this.eventStreamConnected = false;
        if (this.destroyed || abort.signal.aborted) break;
        const now = Date.now();
        if (now - lastStreamResetLogAt > 10 * 60_000) {
          lastStreamResetLogAt = now;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(
            `[VaultWorker] gRPC subscribeEvents stream reset (${msg.slice(0, 120)}); cursor catch-up active.`
          );
        }
        await this.catchUpEventsFromCursors().catch(() => {});
      }

      this.eventStreamConnected = false;
      if (this.destroyed) break;
      await new Promise((r) => setTimeout(r, backoffMs));
      backoffMs = Math.min(30_000, backoffMs * 2);
    }
  }

  private restartTransactionStreamIfVaultSetChanged(): void {
    const nextKey = Array.from(this.knownVaults.keys()).sort().join(',');
    if (nextKey && nextKey !== this.currentTxSubscribedKey) {
      this.txStreamAbort?.abort();
    }
  }

  private async runTransactionSubscriptionLoop(): Promise<void> {
    let backoffMs = 2_500;

    while (!this.destroyed) {
      const vaultEntries = Array.from(this.knownVaults.values());
      if (vaultEntries.length === 0) {
        await new Promise((r) => setTimeout(r, 5_000));
        continue;
      }

      // Cap gRPC DNF filter terms to 128 addresses; remaining vaults are covered by the 15s zero-gas sweep
      const watchedIds = vaultEntries.slice(0, 128).map((v) => v.identityId);
      this.currentTxSubscribedKey = Array.from(this.knownVaults.keys()).sort().join(',');
      const abort = new AbortController();
      this.txStreamAbort = abort;

      try {
        const call = gasStationClient.subscriptionService.subscribeTransactions(
          {
            readMask: {
              paths: ['digest', 'checkpoint', 'effects', 'balance_changes'],
            },
            filter: {
              terms: watchedIds.map((addr) => ({
                literals: [
                  {
                    negated: false,
                    predicate: {
                      oneofKind: 'affectedAddress' as const,
                      affectedAddress: { address: addr },
                    },
                  },
                ],
              })),
            },
          },
          { abort: abort.signal }
        );

        let firstFrame = false;
        for await (const frame of call.responses) {
          if (this.destroyed) break;
          if (!firstFrame) {
            firstFrame = true;
            this.txStreamConnected = true;
            backoffMs = 2_500;
          }
          if (!frame.transaction) continue;

          const matchedVaults = new Set<string>();
          for (const bc of frame.transaction.balanceChanges || []) {
            const addr = normalizeHexAddr(bc.address);
            if (addr && this.knownVaults.has(addr.toLowerCase())) {
              matchedVaults.add(addr);
            }
          }
          for (const co of frame.transaction.effects?.changedObjects || []) {
            const objId = normalizeHexAddr(co.objectId);
            if (objId && this.knownVaults.has(objId.toLowerCase())) {
              matchedVaults.add(objId);
            }
            const outOwner =
              co.outputOwner?.kind === 1 || co.outputOwner?.kind === 2
                ? normalizeHexAddr(co.outputOwner.address)
                : '';
            if (outOwner && this.knownVaults.has(outOwner.toLowerCase())) {
              matchedVaults.add(outOwner);
            }
          }

          if (matchedVaults.size > 0) {
            for (const vId of matchedVaults) {
              this.nudgeVaultStaging(vId, 'tx_stream');
            }
          } else {
            // Fallback if mask omitted owner details: check watched vaults with zero-gas balance check
            void this.sweepAllKnownVaultsOnce();
          }
        }
      } catch {
        this.txStreamConnected = false;
        if (this.destroyed) break;
        if (abort.signal.aborted) {
          // Intentional re-subscribe when `knownVaults` grew
          continue;
        }
      }

      this.txStreamConnected = false;
      if (this.destroyed) break;
      await new Promise((r) => setTimeout(r, backoffMs));
      backoffMs = Math.min(30_000, backoffMs * 2);
    }
  }
}
