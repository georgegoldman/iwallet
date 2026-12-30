import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type { AuthUser } from '../auth/user-context.js';
import {
  executeIWalletOwnerDirectSend,
  getLiveVaultNonZeroHoldings,
  prepareIWalletOwnerDirectSend,
} from '../account/account-lifecycle.js';
import { fetchLiveSpotPricesUsd } from '../autopilot/feature-engine.service.js';
import { getLatestIWalletAgentForUser } from '../db.js';
import { gasStationAddress } from '../gas-station/gas-station.service.js';
import { fetchOnChainIWalletForAddress } from '../iwallet_zk.js';
import { MemoryService } from '../memory/memory.service.js';
import { sb } from '../supabase.js';
import {
  getUserRecordByAddressOrEmail,
  saveUserRecordToDb,
  type UserRecord,
} from '../user_data.js';
import { resolveCanonicalRoomKey } from './chat-dag.extractor.js';
import {
  buildBackupPaymentOptions,
  computeNextBackupAtMs,
  computeWalStorageRequirement,
  formatAssetAmount,
  isValidBackupFrequency,
  normalizeStoredMemWalBackupPrefs,
  roundWal,
  WALRUS_MIN_WAL_PER_BACKUP,
  WALRUS_WAL_PER_MB_PER_EPOCH,
  WALRUS_WRITE_FEE_WAL_PER_MB,
  type BackupHoldingInput,
  type MemWalBackupConfig,
  type MemWalBackupFrequency,
  type MemWalBackupPaymentQuote,
  type MemWalBackupRunRecord,
  type MemWalBackupStatusSnapshot,
  type StoredMemWalBackupPrefs,
} from './memwal-backup.types.js';
import { isEphemeralWatcherMemoryEntry } from '../shared/alert-delivery.engine.js';
import { MemWalChatSyncService } from './memwal-chat-sync.service.js';

const SCHEDULER_INTERVAL_MS = 30 * 60 * 1000; // Check every 30 minutes for due Daily/Weekly/Monthly backups
const LOW_RESERVE_RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000; // Re-check in 6h if user reserve needs top-up
const MAX_HISTORY_ITEMS = 20;

export interface MemWalBackupTestDeps {
  memwalSync?: MemWalChatSyncService;
  loadUserRecord?: (user: AuthUser) => Promise<UserRecord | null>;
  saveBackupPrefs?: (params: {
    userAddress: string;
    gmailEmail?: string | null;
    prefs: StoredMemWalBackupPrefs;
  }) => Promise<void>;
  listScheduledRecords?: () => Promise<UserRecord[]>;
  fetchHoldings?: (user: AuthUser, record: UserRecord | null) => Promise<BackupHoldingInput[]>;
  fetchSpotPricesUsd?: (symbols: ReadonlyArray<string>) => Promise<Record<string, number>>;
  fetchMemorySnapshot?: (
    user: AuthUser
  ) => Promise<{ facts: Array<Record<string, any>>; semanticMemories: Array<Record<string, any>> }>;
  prepareOwnerSend?: typeof prepareIWalletOwnerDirectSend;
  executeOwnerSend?: typeof executeIWalletOwnerDirectSend;
  treasuryAddress?: string;
}

function isTestOrWorkerRuntime(): boolean {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
      process.env.IWALLET_TOOL_WORKER === '1' ||
      process.env.IWALLET_DISABLE_BACKGROUND_LOOPS === '1'
  );
}

function safeParsePrefsObject(raw?: string | null): Record<string, any> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveBackupTreasuryAddress(override?: string): string {
  const configured = (override || process.env.MEMWAL_WAL_TREASURY_ADDRESS || '').trim();
  if (configured && configured.startsWith('0x')) return configured;
  return gasStationAddress;
}

function buildSuiscanTxUrl(digest?: string | null): string | null {
  const d = String(digest || '').trim();
  if (!d) return null;
  const network = (process.env.SUI_NETWORK || 'testnet').trim().toLowerCase();
  return `https://suiscan.xyz/${network}/tx/${d}`;
}

@Injectable()
export class MemWalBackupService implements OnModuleInit, OnModuleDestroy {
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private readonly inFlightRooms = new Set<string>();
  private deps: MemWalBackupTestDeps | null = null;

  constructor(
    private readonly memwalSync: MemWalChatSyncService,
    @Optional() private readonly memory?: MemoryService
  ) {}

  static createWithDeps(deps: MemWalBackupTestDeps): MemWalBackupService {
    const sync = deps.memwalSync ?? MemWalChatSyncService.createForTest();
    const svc = new MemWalBackupService(sync, undefined);
    svc.deps = deps;
    return svc;
  }

  onModuleInit(): void {
    if (isTestOrWorkerRuntime()) return;
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.runScheduledSweep().catch((err) => {
        console.warn('[MemWalBackup] Scheduled sweep error:', err instanceof Error ? err.message : String(err));
      });
    }, SCHEDULER_INTERVAL_MS);
    if (typeof this.schedulerTimer.unref === 'function') {
      this.schedulerTimer.unref();
    }
    console.log(
      '[MemWalBackup] ✅ Automated Daily/Weekly/Monthly MemWal Cloud Backup scheduler online (sweep every 30m)'
    );
  }

  onModuleDestroy(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private getSyncService(): MemWalChatSyncService {
    return this.deps?.memwalSync ?? this.memwalSync;
  }

  private async resolveRecordAndRoom(user: AuthUser): Promise<{
    record: UserRecord | null;
    roomKey: string;
    aliasRoomKeys: string[];
    vaultId: string | null;
    userAddress: string;
    userGmail: string | null;
    prefsObj: Record<string, any>;
    backupPrefs: StoredMemWalBackupPrefs;
  }> {
    let record: UserRecord | null = null;
    if (this.deps?.loadUserRecord) {
      record = await this.deps.loadUserRecord(user);
    } else {
      record =
        (user.address ? await getUserRecordByAddressOrEmail(user.address).catch(() => null) : null) ||
        (user.agentId ? await getUserRecordByAddressOrEmail(user.agentId).catch(() => null) : null) ||
        (user.gmail ? await getUserRecordByAddressOrEmail(user.gmail).catch(() => null) : null);
    }

    const vaultId = record?.iwallet_identity_id || user.agentId || null;
    const canonicalAddress = (user.address || record?.user_address || vaultId || '').trim().toLowerCase();
    const gmail = (user.gmail || record?.gmail_email || '').trim().toLowerCase() || null;

    const roomKey = resolveCanonicalRoomKey({
      userAddress: canonicalAddress || null,
      gmail,
      vaultId,
    });
    const aliasRoomKeys = Array.from(
      new Set(
        [
          roomKey,
          user.address ? user.address.trim().toLowerCase() : '',
          record?.user_address ? record.user_address.trim().toLowerCase() : '',
          vaultId ? vaultId.trim().toLowerCase() : '',
          gmail ? `gmail:${gmail}` : '',
        ].filter(Boolean)
      )
    );

    const prefsObj = safeParsePrefsObject(record?.preferences_json);
    const backupPrefs = normalizeStoredMemWalBackupPrefs(prefsObj.memwalBackup);

    return {
      record,
      roomKey,
      aliasRoomKeys,
      vaultId,
      userAddress: record?.user_address || canonicalAddress || (gmail ? `gmail:${gmail}` : roomKey),
      userGmail: gmail,
      prefsObj,
      backupPrefs,
    };
  }

  private async persistBackupPrefs(params: {
    userAddress: string;
    gmailEmail?: string | null;
    existingPrefsObj: Record<string, any>;
    backupPrefs: StoredMemWalBackupPrefs;
  }): Promise<void> {
    if (this.deps?.saveBackupPrefs) {
      await this.deps.saveBackupPrefs({
        userAddress: params.userAddress,
        gmailEmail: params.gmailEmail,
        prefs: params.backupPrefs,
      });
      return;
    }

    const nextPrefs = {
      ...params.existingPrefsObj,
      memwalBackup: params.backupPrefs,
    };
    await saveUserRecordToDb({
      userAddress: params.userAddress,
      gmailEmail: params.gmailEmail || null,
      preferencesJson: JSON.stringify(nextPrefs),
    });
  }

  private async fetchUserHoldings(
    user: AuthUser,
    record: UserRecord | null
  ): Promise<BackupHoldingInput[]> {
    if (this.deps?.fetchHoldings) {
      return this.deps.fetchHoldings(user, record);
    }

    try {
      let identityId = record?.iwallet_identity_id || user.agentId || '';
      if (!identityId || !identityId.startsWith('0x')) {
        const latestAgent =
          (user.gmail ? await getLatestIWalletAgentForUser(user.gmail).catch(() => undefined) : undefined) ||
          (user.address ? await getLatestIWalletAgentForUser(user.address).catch(() => undefined) : undefined);
        identityId = latestAgent?.identity_id || '';
      }
      if (!identityId || !identityId.startsWith('0x')) return [];

      const onChain = await fetchOnChainIWalletForAddress(identityId).catch(() => null);
      const rawHoldings = await getLiveVaultNonZeroHoldings(
        identityId,
        onChain?.stagedBagId,
        onChain?.stagedBagSize ?? -1
      );
      return rawHoldings.map((h) => ({
        coinType: h.coinType,
        symbol: h.symbol,
        name: h.name,
        decimals: h.decimals,
        totalRaw: h.totalRaw,
        formattedBalance: h.formattedBalance,
      }));
    } catch {
      return [];
    }
  }

  private async fetchUserMemoryForBackup(
    user: AuthUser,
    includeMemory: boolean
  ): Promise<{ facts: Array<Record<string, any>>; semanticMemories: Array<Record<string, any>> }> {
    if (!includeMemory) {
      return { facts: [], semanticMemories: [] };
    }
    if (this.deps?.fetchMemorySnapshot) {
      const snap = await this.deps.fetchMemorySnapshot(user);
      return {
        facts: Array.isArray(snap.facts)
          ? snap.facts.filter((f) => !isEphemeralWatcherMemoryEntry(f))
          : [],
        semanticMemories: Array.isArray(snap.semanticMemories)
          ? snap.semanticMemories.filter((m) => !isEphemeralWatcherMemoryEntry(m))
          : [],
      };
    }
    if (!this.memory) {
      return { facts: [], semanticMemories: [] };
    }
    try {
      const snap = await this.memory.getSnapshot(user);
      return {
        facts: Array.isArray(snap.facts)
          ? (snap.facts as Array<Record<string, any>>).filter(
              (f) => !isEphemeralWatcherMemoryEntry(f)
            )
          : [],
        semanticMemories: Array.isArray(snap.semanticMemories)
          ? (snap.semanticMemories as Array<Record<string, any>>).filter(
              (m) => !isEphemeralWatcherMemoryEntry(m)
            )
          : [],
      };
    } catch {
      return { facts: [], semanticMemories: [] };
    }
  }

  private async fetchPrices(symbols: ReadonlyArray<string>): Promise<Record<string, number>> {
    if (this.deps?.fetchSpotPricesUsd) {
      return this.deps.fetchSpotPricesUsd(symbols);
    }
    return fetchLiveSpotPricesUsd(symbols).catch(() => ({}));
  }

  async getBackupStatus(user: AuthUser): Promise<MemWalBackupStatusSnapshot> {
    const resolved = await this.resolveRecordAndRoom(user);
    const { backupPrefs, prefsObj, roomKey, aliasRoomKeys, record, userAddress, userGmail } = resolved;

    const deletedIds = Array.isArray(prefsObj.deletedConversationIds)
      ? prefsObj.deletedConversationIds.map((id: unknown) => String(id))
      : [];

    const [metrics, holdings, memorySnap] = await Promise.all([
      this.getSyncService().inspectAccountStorageMetrics({
        roomKey,
        aliasRoomKeys,
        deletedConversationIds: deletedIds,
        record,
        userAddress,
        userGmail,
      }),
      this.fetchUserHoldings(user, record),
      this.fetchUserMemoryForBackup(user, backupPrefs.config.includeMemory),
    ]);

    const memoryItemCount = memorySnap.facts.length + memorySnap.semanticMemories.length;
    const memoryApproxBytes =
      memoryItemCount > 0 ? Math.ceil(JSON.stringify(memorySnap).length * 0.42) : 0;
    const totalCompressedBytes = metrics.compressedBytes + memoryApproxBytes;

    const priceSymbols = Array.from(
      new Set([
        'WAL',
        'SUI',
        'USDC',
        ...holdings.map((h) => String(h.symbol || '').trim().toUpperCase()),
      ].filter(Boolean))
    );
    const livePrices = await this.fetchPrices(priceSymbols);

    const walCalc = computeWalStorageRequirement({
      compressedBytes: totalCompressedBytes,
      frequency: backupPrefs.config.frequency,
      walPriceUsd: livePrices.WAL,
    });

    const { options, recommendedAsset } = buildBackupPaymentOptions({
      walNeeded: walCalc.walRequiredPerBackup,
      walPriceUsd: walCalc.walPriceUsd,
      holdings,
      livePricesUsd: livePrices,
    });

    const effectivePaymentAsset =
      options.some((o) => o.symbol === backupPrefs.config.paymentAsset && o.canAfford)
        ? backupPrefs.config.paymentAsset
        : options.some((o) => o.symbol === backupPrefs.config.paymentAsset)
          ? backupPrefs.config.paymentAsset
          : recommendedAsset;

    const estimatedBackupsRemaining =
      walCalc.walRequiredPerBackup > 0
        ? Math.floor(backupPrefs.reserve.walCreditsBalance / walCalc.walRequiredPerBackup)
        : 0;

    return {
      config: {
        ...backupPrefs.config,
        paymentAsset: effectivePaymentAsset,
      },
      estimate: {
        totalThreads: Math.max(
          metrics.totalThreads,
          Array.isArray(prefsObj.chatConversations) ? prefsObj.chatConversations.length : 0
        ),
        totalMessages: metrics.totalMessages,
        totalSegments: metrics.totalSegments,
        memoryItemCount,
        compressedBytes: walCalc.compressedBytes,
        encodedWalrusBytes: walCalc.encodedWalrusBytes,
        storageUnitsMb: walCalc.storageUnitsMb,
        retentionEpochs: walCalc.retentionEpochs,
        walPerMbPerEpoch: WALRUS_WAL_PER_MB_PER_EPOCH,
        walWriteFeePerMb: WALRUS_WRITE_FEE_WAL_PER_MB,
        walRequiredPerBackup: walCalc.walRequiredPerBackup,
        walPriceUsd: walCalc.walPriceUsd,
        estimatedUsdPerBackup: walCalc.estimatedUsdPerBackup,
        recommendedAsset,
        options,
      },
      reserve: {
        ...backupPrefs.reserve,
        estimatedBackupsRemaining,
      },
      schedule: {
        lastBackupAtMs: backupPrefs.lastBackupAtMs,
        nextBackupAtMs: backupPrefs.nextBackupAtMs,
        lastBackupStatus: backupPrefs.lastBackupStatus,
        lastBackupError: backupPrefs.lastBackupError,
        memwalAccountId: metrics.memwalAccountId,
        memwalNamespace: metrics.memwalNamespace,
        settlementTreasuryAddress: resolveBackupTreasuryAddress(this.deps?.treasuryAddress),
      },
      history: backupPrefs.history,
    };
  }

  async updateBackupConfig(
    user: AuthUser,
    patch: {
      frequency?: MemWalBackupFrequency;
      preferredHourUtc?: number;
      paymentAsset?: string;
      includeMemory?: boolean;
    }
  ): Promise<MemWalBackupStatusSnapshot> {
    const resolved = await this.resolveRecordAndRoom(user);
    const { backupPrefs, prefsObj, userAddress, userGmail } = resolved;

    const nextFrequency: MemWalBackupFrequency =
      patch.frequency !== undefined && isValidBackupFrequency(patch.frequency)
        ? patch.frequency
        : backupPrefs.config.frequency;

    const nextHourUtc =
      patch.preferredHourUtc !== undefined && Number.isFinite(Number(patch.preferredHourUtc))
        ? Math.max(0, Math.min(23, Math.floor(Number(patch.preferredHourUtc))))
        : backupPrefs.config.preferredHourUtc;

    const nextPaymentAsset =
      typeof patch.paymentAsset === 'string' && patch.paymentAsset.trim()
        ? patch.paymentAsset.trim().toUpperCase()
        : backupPrefs.config.paymentAsset;

    const nextIncludeMemory =
      typeof patch.includeMemory === 'boolean'
        ? patch.includeMemory
        : backupPrefs.config.includeMemory;

    const nowMs = Date.now();
    const scheduleChanged =
      nextFrequency !== backupPrefs.config.frequency ||
      nextHourUtc !== backupPrefs.config.preferredHourUtc;

    const nextPrefs: StoredMemWalBackupPrefs = {
      ...backupPrefs,
      config: {
        frequency: nextFrequency,
        preferredHourUtc: nextHourUtc,
        paymentAsset: nextPaymentAsset,
        includeMemory: nextIncludeMemory,
        autoConvertToWal: true,
        updatedAtMs: nowMs,
      },
      nextBackupAtMs:
        nextFrequency === 'off'
          ? null
          : scheduleChanged || !backupPrefs.nextBackupAtMs
            ? computeNextBackupAtMs(nextFrequency, nextHourUtc, nowMs)
            : backupPrefs.nextBackupAtMs,
      lastBackupError: nextFrequency === 'off' ? null : backupPrefs.lastBackupError,
    };

    await this.persistBackupPrefs({
      userAddress,
      gmailEmail: userGmail,
      existingPrefsObj: prefsObj,
      backupPrefs: nextPrefs,
    });

    return this.getBackupStatus(user);
  }

  async prepareBackupPayment(
    user: AuthUser,
    input: {
      asset?: string;
      backupCount?: number;
      mode?: 'backup_now' | 'topup_reserve';
    }
  ): Promise<{
    quote: MemWalBackupPaymentQuote;
    preparedSend: Awaited<ReturnType<typeof prepareIWalletOwnerDirectSend>>;
  }> {
    const status = await this.getBackupStatus(user);
    const mode: 'backup_now' | 'topup_reserve' =
      input.mode === 'topup_reserve' ? 'topup_reserve' : 'backup_now';
    const rawCount = Number(input.backupCount ?? 1);
    const backupCount = Number.isFinite(rawCount)
      ? Math.max(1, Math.min(90, Math.floor(rawCount)))
      : 1;

    const requestedAsset = String(
      input.asset || status.config.paymentAsset || status.estimate.recommendedAsset || 'SUI'
    )
      .trim()
      .toUpperCase();

    const walAmount = roundWal(
      Math.max(WALRUS_MIN_WAL_PER_BACKUP, status.estimate.walRequiredPerBackup * backupCount)
    );

    const resolved = await this.resolveRecordAndRoom(user);
    const holdings = await this.fetchUserHoldings(user, resolved.record);
    const priceSymbols = Array.from(
      new Set(['WAL', 'SUI', 'USDC', requestedAsset, ...holdings.map((h) => h.symbol.toUpperCase())])
    );
    const livePrices = await this.fetchPrices(priceSymbols);

    const { options } = buildBackupPaymentOptions({
      walNeeded: walAmount,
      walPriceUsd: status.estimate.walPriceUsd,
      holdings,
      livePricesUsd: livePrices,
    });

    const chosen =
      options.find(
        (o) =>
          o.symbol.toUpperCase() === requestedAsset ||
          o.coinType.toLowerCase() === requestedAsset.toLowerCase()
      ) || options.find((o) => o.canAfford);

    if (!chosen) {
      throw new Error(
        `Could not quote ${requestedAsset} for WAL conversion. Add SUI, USDC, or WAL to your iWallet first.`
      );
    }
    if (!chosen.canAfford) {
      throw new Error(
        `Insufficient ${chosen.symbol} balance for ${walAmount} WAL backup (${formatAssetAmount(
          chosen.requiredHuman,
          chosen.decimals
        )} ${chosen.symbol} needed, you have ${chosen.formattedBalance}). Pick another asset you hold or add funds.`
      );
    }

    const treasuryAddress = resolveBackupTreasuryAddress(this.deps?.treasuryAddress);
    const prepareFn = this.deps?.prepareOwnerSend ?? prepareIWalletOwnerDirectSend;

    const preparedSend = await prepareFn({
      recipientAddress: treasuryAddress,
      asset: chosen.coinType,
      amountRaw: chosen.requiredRaw,
    });

    const quote: MemWalBackupPaymentQuote = {
      mode,
      backupCount,
      walAmount,
      walPriceUsd: status.estimate.walPriceUsd,
      estimatedUsd: Number((walAmount * status.estimate.walPriceUsd).toFixed(4)),
      asset: chosen.symbol,
      assetSymbol: chosen.symbol,
      coinType: chosen.coinType,
      decimals: chosen.decimals,
      assetPriceUsd: chosen.assetPriceUsd,
      paymentAmountHuman: chosen.requiredHuman,
      paymentAmountFormatted: `${formatAssetAmount(chosen.requiredHuman, chosen.decimals)} ${chosen.symbol}`,
      paymentAmountRaw: chosen.requiredRaw,
      conversionFeePct: chosen.conversionFeePct,
      conversionRoute: chosen.conversionRoute,
      isDirectWal: chosen.isDirectWal,
    };

    return { quote, preparedSend };
  }

  async executeBackupPayment(
    user: AuthUser,
    input: {
      sendTicket: string;
      txBytesBase64: string;
      passkeySignature: string;
      quote: Partial<MemWalBackupPaymentQuote>;
    }
  ): Promise<{
    txDigest: string;
    suiscanUrl: string | null;
    walCredited: number;
    paidAsset: string;
    paidAmountHuman: string;
    conversionRoute: string;
    backupRun: MemWalBackupRunRecord | null;
    status: MemWalBackupStatusSnapshot;
  }> {
    const executeFn = this.deps?.executeOwnerSend ?? executeIWalletOwnerDirectSend;
    const txRes = await executeFn({
      sendTicket: input.sendTicket,
      txBytesBase64: input.txBytesBase64,
      passkeySignature: input.passkeySignature,
    });

    const txDigest = String(txRes.digest || '');
    const suiscanUrl = buildSuiscanTxUrl(txDigest);
    const paidAsset = String(txRes.symbol || input.quote.assetSymbol || input.quote.asset || 'SUI')
      .trim()
      .toUpperCase();
    const paidAmountHuman = String(
      txRes.amountFormatted || input.quote.paymentAmountFormatted || `0 ${paidAsset}`
    );
    const walCredited = roundWal(
      Math.max(WALRUS_MIN_WAL_PER_BACKUP, Number(input.quote.walAmount || WALRUS_MIN_WAL_PER_BACKUP))
    );
    const conversionRoute =
      String(input.quote.conversionRoute || '').trim() ||
      (paidAsset === 'WAL'
        ? 'Direct WAL storage payment'
        : `${paidAsset} → WAL (Auto-converted via iWallet WAL Desk)`);
    const mode = input.quote.mode === 'topup_reserve' ? 'topup_reserve' : 'backup_now';

    const resolved = await this.resolveRecordAndRoom(user);
    const nowMs = Date.now();
    const creditedPrefs: StoredMemWalBackupPrefs = {
      ...resolved.backupPrefs,
      config: {
        ...resolved.backupPrefs.config,
        paymentAsset: paidAsset,
        updatedAtMs: nowMs,
      },
      reserve: {
        ...resolved.backupPrefs.reserve,
        walCreditsBalance: roundWal(resolved.backupPrefs.reserve.walCreditsBalance + walCredited),
        lastTopUpAtMs: nowMs,
        lastTopUpAsset: paidAsset,
        lastTopUpAmountHuman: paidAmountHuman,
        lastTopUpTxDigest: txDigest || null,
      },
      lastBackupError: null,
    };

    await this.persistBackupPrefs({
      userAddress: resolved.userAddress,
      gmailEmail: resolved.userGmail,
      existingPrefsObj: resolved.prefsObj,
      backupPrefs: creditedPrefs,
    });

    let backupRun: MemWalBackupRunRecord | null = null;
    if (mode === 'backup_now') {
      const committed = await this.commitBackupSnapshot({
        user,
        trigger: 'manual',
        paidAssetOverride: paidAsset,
        paidAmountHumanOverride: paidAmountHuman,
        conversionRouteOverride: conversionRoute,
        txDigestOverride: txDigest,
        suiscanUrlOverride: suiscanUrl,
      });
      backupRun = committed.run;
    }

    const updatedStatus = await this.getBackupStatus(user);
    return {
      txDigest,
      suiscanUrl,
      walCredited,
      paidAsset,
      paidAmountHuman,
      conversionRoute,
      backupRun,
      status: updatedStatus,
    };
  }

  async runManualBackupFromReserve(user: AuthUser): Promise<
    | { ok: true; run: MemWalBackupRunRecord; status: MemWalBackupStatusSnapshot }
    | {
        ok: false;
        needsPayment: true;
        walRequired: number;
        walReserveBalance: number;
        shortfallWal: number;
        status: MemWalBackupStatusSnapshot;
      }
  > {
    const status = await this.getBackupStatus(user);
    const walNeeded = status.estimate.walRequiredPerBackup;
    const balance = status.reserve.walCreditsBalance;

    if (balance + 1e-7 < walNeeded) {
      return {
        ok: false,
        needsPayment: true,
        walRequired: walNeeded,
        walReserveBalance: balance,
        shortfallWal: roundWal(Math.max(0, walNeeded - balance)),
        status,
      };
    }

    const { run } = await this.commitBackupSnapshot({
      user,
      trigger: 'manual',
    });
    const updatedStatus = await this.getBackupStatus(user);
    return { ok: true, run, status: updatedStatus };
  }

  private async commitBackupSnapshot(params: {
    user: AuthUser;
    trigger: 'manual' | 'scheduled';
    paidAssetOverride?: string;
    paidAmountHumanOverride?: string;
    conversionRouteOverride?: string;
    txDigestOverride?: string | null;
    suiscanUrlOverride?: string | null;
  }): Promise<{ run: MemWalBackupRunRecord }> {
    const resolved = await this.resolveRecordAndRoom(params.user);
    const { roomKey, aliasRoomKeys, record, userAddress, userGmail, prefsObj, backupPrefs } = resolved;

    if (this.inFlightRooms.has(roomKey)) {
      throw new Error('A MemWal backup is already running for your account. Please wait a moment.');
    }

    this.inFlightRooms.add(roomKey);
    try {
      const deletedIds = Array.isArray(prefsObj.deletedConversationIds)
        ? prefsObj.deletedConversationIds.map((id: unknown) => String(id))
        : [];
      const memorySnap = await this.fetchUserMemoryForBackup(
        params.user,
        backupPrefs.config.includeMemory
      );
      const metrics = await this.getSyncService().inspectAccountStorageMetrics({
        roomKey,
        aliasRoomKeys,
        deletedConversationIds: deletedIds,
        record,
        userAddress,
        userGmail,
      });
      const memoryItemCount = memorySnap.facts.length + memorySnap.semanticMemories.length;
      const memoryApproxBytes =
        memoryItemCount > 0 ? Math.ceil(JSON.stringify(memorySnap).length * 0.42) : 0;

      const walPrices = await this.fetchPrices(['WAL']);
      const walCalc = computeWalStorageRequirement({
        compressedBytes: metrics.compressedBytes + memoryApproxBytes,
        frequency: backupPrefs.config.frequency,
        walPriceUsd: walPrices.WAL,
      });

      const backupId = `bkp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      const paidAsset = params.paidAssetOverride || 'WAL_RESERVE';
      const paidAmountHuman =
        params.paidAmountHumanOverride || `${formatAssetAmount(walCalc.walRequiredPerBackup, 6)} WAL (Reserve)`;
      const conversionRoute =
        params.conversionRouteOverride ||
        (backupPrefs.reserve.lastTopUpAsset && backupPrefs.reserve.lastTopUpAsset !== 'WAL'
          ? `WAL Backup Reserve (auto-converted from ${backupPrefs.reserve.lastTopUpAsset})`
          : 'WAL Backup Reserve');

      const pushed = await this.getSyncService().pushFullAccountBackupToMemWal({
        roomKey,
        aliasRoomKeys,
        deletedConversationIds: deletedIds,
        userAddress,
        userGmail,
        record,
        backupId,
        frequency: backupPrefs.config.frequency,
        walCost: walCalc.walRequiredPerBackup,
        paidAsset,
        paidAmountHuman,
        txDigest: params.txDigestOverride || null,
        memoryPayload: backupPrefs.config.includeMemory ? memorySnap : null,
      });

      const nowMs = Date.now();
      const walDeducted = Math.min(backupPrefs.reserve.walCreditsBalance, walCalc.walRequiredPerBackup);
      const nextWalBalance = roundWal(Math.max(0, backupPrefs.reserve.walCreditsBalance - walDeducted));

      const run: MemWalBackupRunRecord = {
        id: backupId,
        createdAtMs: nowMs,
        trigger: params.trigger,
        status: 'completed',
        walrusStatus: pushed.walrusStatus,
        threadsCount: Math.max(
          pushed.threadsCount,
          Array.isArray(prefsObj.chatConversations) ? prefsObj.chatConversations.length : 0
        ),
        messagesCount: pushed.messagesCount,
        memoryItemCount: pushed.memoryItemCount,
        compressedBytes: pushed.compressedBytes,
        encodedWalrusBytes: walCalc.encodedWalrusBytes,
        storageUnitsMb: walCalc.storageUnitsMb,
        retentionEpochs: walCalc.retentionEpochs,
        walCost: walCalc.walRequiredPerBackup,
        paidAsset,
        paidAmountHuman,
        conversionRoute,
        txDigest: params.txDigestOverride || null,
        suiscanUrl: params.suiscanUrlOverride || buildSuiscanTxUrl(params.txDigestOverride),
        memwalJobIds: pushed.memwalJobIds,
        error: null,
      };

      const nextPrefs: StoredMemWalBackupPrefs = {
        ...backupPrefs,
        reserve: {
          ...backupPrefs.reserve,
          walCreditsBalance: nextWalBalance,
          totalWalSpent: roundWal(backupPrefs.reserve.totalWalSpent + walCalc.walRequiredPerBackup),
          totalBackupsCompleted: backupPrefs.reserve.totalBackupsCompleted + 1,
        },
        lastBackupAtMs: nowMs,
        nextBackupAtMs:
          backupPrefs.config.frequency === 'off'
            ? null
            : computeNextBackupAtMs(
                backupPrefs.config.frequency,
                backupPrefs.config.preferredHourUtc,
                nowMs
              ),
        lastBackupStatus: 'completed',
        lastBackupError: null,
        history: [run, ...backupPrefs.history].slice(0, MAX_HISTORY_ITEMS),
      };

      await this.persistBackupPrefs({
        userAddress,
        gmailEmail: userGmail,
        existingPrefsObj: prefsObj,
        backupPrefs: nextPrefs,
      });

      return { run };
    } finally {
      this.inFlightRooms.delete(roomKey);
    }
  }

  /**
   * Periodic WhatsApp-style backup sweep: executes scheduled Daily / Weekly / Monthly backups
   * for any user whose `nextBackupAtMs <= nowMs`.
   */
  async runScheduledSweep(nowMs: number = Date.now()): Promise<{
    scanned: number;
    completed: number;
    needsTopUp: number;
    failed: number;
  }> {
    let records: UserRecord[] = [];
    if (this.deps?.listScheduledRecords) {
      records = await this.deps.listScheduledRecords();
    } else {
      const { data, error } = await sb
        .from('user_records')
        .select('user_address, gmail_email, iwallet_identity_id, iwallet_agent_name, preferences_json')
        .ilike('preferences_json', '%"memwalBackup"%')
        .limit(200);
      if (error || !Array.isArray(data)) {
        return { scanned: 0, completed: 0, needsTopUp: 0, failed: 0 };
      }
      records = data as UserRecord[];
    }

    let completed = 0;
    let needsTopUp = 0;
    let failed = 0;

    for (const rec of records) {
      const prefsObj = safeParsePrefsObject(rec.preferences_json);
      if (!prefsObj.memwalBackup) continue;
      const bkp = normalizeStoredMemWalBackupPrefs(prefsObj.memwalBackup);
      if (bkp.config.frequency === 'off') continue;
      if (!bkp.nextBackupAtMs || bkp.nextBackupAtMs > nowMs) continue;

      const user: AuthUser = {
        address: rec.user_address || '',
        gmail: rec.gmail_email || '',
        sub: rec.gmail_email || rec.user_address || 'scheduled-backup',
        kind: 'user',
        method: 'google',
        agentId: rec.iwallet_identity_id || undefined,
        agentName: rec.iwallet_agent_name || undefined,
      };

      try {
        const status = await this.getBackupStatus(user);
        if (bkp.reserve.walCreditsBalance + 1e-7 < status.estimate.walRequiredPerBackup) {
          needsTopUp += 1;
          const missedRun: MemWalBackupRunRecord = {
            id: `bkp_due_${nowMs.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
            createdAtMs: nowMs,
            trigger: 'scheduled',
            status: 'needs_topup',
            walrusStatus: 'skipped',
            threadsCount: status.estimate.totalThreads,
            messagesCount: status.estimate.totalMessages,
            memoryItemCount: status.estimate.memoryItemCount,
            compressedBytes: status.estimate.compressedBytes,
            encodedWalrusBytes: status.estimate.encodedWalrusBytes,
            storageUnitsMb: status.estimate.storageUnitsMb,
            retentionEpochs: status.estimate.retentionEpochs,
            walCost: status.estimate.walRequiredPerBackup,
            paidAsset: bkp.config.paymentAsset,
            paidAmountHuman: 'Top-up needed',
            conversionRoute: `${bkp.config.paymentAsset} → WAL (Waiting for reserve top-up)`,
            txDigest: null,
            suiscanUrl: null,
            memwalJobIds: [],
            error: `Need ${status.estimate.walRequiredPerBackup} WAL (~$${status.estimate.estimatedUsdPerBackup}) in backup reserve. Top up with ${bkp.config.paymentAsset} or any asset you hold.`,
          };
          const updated: StoredMemWalBackupPrefs = {
            ...bkp,
            lastBackupStatus: 'needs_topup',
            lastBackupError: missedRun.error || null,
            nextBackupAtMs: nowMs + LOW_RESERVE_RETRY_COOLDOWN_MS,
            history: [missedRun, ...bkp.history].slice(0, MAX_HISTORY_ITEMS),
          };
          await this.persistBackupPrefs({
            userAddress: rec.user_address,
            gmailEmail: rec.gmail_email,
            existingPrefsObj: prefsObj,
            backupPrefs: updated,
          });
          continue;
        }

        await this.commitBackupSnapshot({ user, trigger: 'scheduled' });
        completed += 1;
      } catch (err) {
        failed += 1;
        console.warn(
          `[MemWalBackup] Scheduled backup failed for ${rec.user_address?.slice(0, 14)}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    return {
      scanned: records.length,
      completed,
      needsTopUp,
      failed,
    };
  }
}
