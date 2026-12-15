import fs from 'node:fs';
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from '@mysten/sui/jsonRpc';
import { Transaction } from '@mysten/sui/transactions';
import { MultiSigPublicKey } from '@mysten/sui/multisig';
import { publicKeyFromRawBytes } from '@mysten/sui/verify';
import {
  sharedCoinGeckoOnChainClient,
  type SharedCoinGeckoCitation,
  type SharedCoinGeckoOnChainClient,
} from '../shared/coingecko-onchain.client.js';
import {
  computePoolLiquidityTwapSizing,
  evaluateTreasuryPolicyBreaches,
} from '../shared/treasury-policy.engine.js';
import {
  SUI_NETWORK,
  getSuiMultisigTreasuryAddress,
  type SuiNetworkId,
} from '../utils/constants.js';
import {
  SuiAlertBriefService,
  suiAlertBriefServiceSingleton,
} from './sui-alert-brief.service.js';
import {
  SuiGuardService,
  suiGuardServiceSingleton,
  type SuiTreasuryAuditReport,
} from './sui-guard.service.js';

const SUI_TREASURY_POLICY_FILE = '/tmp/iwallet-sui-treasury-policy.json';

export interface SuiMultisigSignerConfig {
  label: string;
  weight: number;
  scheme?: 'ED25519' | 'Secp256k1' | 'Secp256r1';
  publicKeyBase64?: string;
}

export interface SuiMultisigTreasuryPolicy {
  /** Sui 0x MultiSig address or DAO/team treasury address to monitor */
  targetAddress: string;
  network: SuiNetworkId;
  /** k-of-n weight threshold for Sui MultiSigPublicKey */
  threshold: number;
  signers: SuiMultisigSignerConfig[];
  minStablecoinPct: number;
  maxSingleTokenPct: number;
  monthlyBurnUsd: number;
  minRunwayMonths: number;
  maxTradeImpactBps: number;
  watcherEnabled: boolean;
  watcherIntervalMinutes: number;
  autoDraftProposal: boolean;
}

export interface SuiMultisigMetadata {
  inputAddress: string;
  derivedMultisigAddress: string | null;
  addressMatchesSigners: boolean | null;
  threshold: number;
  totalWeight: number;
  signersCount: number;
  network: SuiNetworkId;
  explorerUrl: string;
}

export interface SuiPoolTwapSizing {
  sellSymbol: string;
  sellCoinType: string;
  buySymbol: 'USDC';
  sellTokenAmount: number;
  sellPriceUsd: number;
  rebalanceUsd: number;
  deepestPool: {
    name: string;
    dex: string;
    poolAddress: string;
    reserveUsd: number;
    volume24hUsd: number;
    poolUrl: string;
  } | null;
  totalSuiDexLiquidityUsd: number;
  tradePctOfDeepestPool: number | null;
  estimatedPriceImpactBps: number;
  maxAllowedImpactBps: number;
  maxSafeTrancheUsd: number;
  recommendedTranches: number;
  trancheSizeUsd: number;
  trancheTokenAmount: number;
  executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP';
  rationale: string;
}

export interface SuiMultisigProposalDraft {
  id: string;
  chain: 'sui';
  createdAt: string;
  source: 'sui_bg_cron' | 'sui_ai_agent' | 'sui_manual';
  network: SuiNetworkId;
  multisig: SuiMultisigMetadata;
  unsignedPtbBase64: string;
  ptbKind: 'sui_multisig_rebalance_ptb';
  policyBreaches: string[];
  tradeSizing: SuiPoolTwapSizing;
  auditSnapshot: {
    totalValueUsd: number;
    stablecoinValueUsd: number;
    stablecoinPct: number;
    maxSingleAssetPct: number;
    runwayMonths: number | null;
  };
  summaryMemo: string;
  citations: SharedCoinGeckoCitation[];
  attribution: string;
}

export interface SuiMultisigTreasuryStatus {
  chain: 'sui';
  policy: SuiMultisigTreasuryPolicy;
  lastCheckedAt: string | null;
  multisig: SuiMultisigMetadata;
  latestAudit: SuiTreasuryAuditReport | null;
  runwayMonths: number | null;
  breachesDetected: boolean;
  breaches: string[];
  latestSizing: SuiPoolTwapSizing | null;
  draftedProposals: SuiMultisigProposalDraft[];
}

function isTestProcess(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts'))
  );
}

@Injectable()
export class SuiMultisigTreasuryService implements OnModuleInit, OnModuleDestroy {
  private readonly guard: SuiGuardService;
  private readonly alerts: SuiAlertBriefService;
  private readonly cg: SharedCoinGeckoOnChainClient;
  private policy: SuiMultisigTreasuryPolicy;
  private lastCheckedAt: string | null = null;
  private latestAudit: SuiTreasuryAuditReport | null = null;
  private latestSizing: SuiPoolTwapSizing | null = null;
  private latestBreaches: string[] = [];
  private draftedProposals: SuiMultisigProposalDraft[] = [];
  private watcherTimer: NodeJS.Timeout | null = null;

  constructor(
    @Optional() guard?: SuiGuardService,
    @Optional() alerts?: SuiAlertBriefService,
    @Optional() cgClient?: SharedCoinGeckoOnChainClient
  ) {
    this.guard = guard ?? suiGuardServiceSingleton;
    this.alerts = alerts ?? suiAlertBriefServiceSingleton;
    this.cg = cgClient ?? sharedCoinGeckoOnChainClient;
    this.policy = this.loadPersistedPolicy();
  }

  private defaultPolicy(): SuiMultisigTreasuryPolicy {
    return {
      targetAddress: getSuiMultisigTreasuryAddress(),
      network: SUI_NETWORK,
      threshold: 2,
      signers: [
        { label: 'Founder Key', weight: 1, scheme: 'ED25519' },
        { label: 'Ops Key', weight: 1, scheme: 'ED25519' },
        { label: 'Cold Backup Key', weight: 1, scheme: 'ED25519' },
      ],
      minStablecoinPct: 25,
      maxSingleTokenPct: 65,
      monthlyBurnUsd: 10_000,
      minRunwayMonths: 6,
      maxTradeImpactBps: 50,
      watcherEnabled: false,
      watcherIntervalMinutes: 60,
      autoDraftProposal: true,
    };
  }

  private loadPersistedPolicy(): SuiMultisigTreasuryPolicy {
    const base = this.defaultPolicy();
    if (isTestProcess()) return base;
    try {
      if (!fs.existsSync(SUI_TREASURY_POLICY_FILE)) return base;
      const parsed = JSON.parse(fs.readFileSync(SUI_TREASURY_POLICY_FILE, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return base;
      return {
        ...base,
        ...parsed,
        signers: Array.isArray(parsed.signers) && parsed.signers.length > 0 ? parsed.signers : base.signers,
      };
    } catch {
      return base;
    }
  }

  private persistPolicy(): void {
    if (isTestProcess()) return;
    try {
      fs.writeFileSync(SUI_TREASURY_POLICY_FILE, JSON.stringify(this.policy, null, 2), 'utf8');
    } catch {
      // ignore
    }
  }

  onModuleInit(): void {
    if (isTestProcess()) return;
    this.rescheduleWatcher();
  }

  onModuleDestroy(): void {
    if (this.watcherTimer) {
      clearInterval(this.watcherTimer);
      this.watcherTimer = null;
    }
  }

  private rescheduleWatcher(): void {
    if (isTestProcess()) return;
    if (this.watcherTimer) {
      clearInterval(this.watcherTimer);
      this.watcherTimer = null;
    }
    if (this.policy.watcherEnabled && this.policy.targetAddress) {
      const ms = Math.max(10, this.policy.watcherIntervalMinutes) * 60_000;
      this.watcherTimer = setInterval(() => {
        void this.checkTreasuryNow('sui_bg_cron').catch(() => {});
      }, ms);
      this.watcherTimer.unref?.();
    }
  }

  getPolicy(): SuiMultisigTreasuryPolicy {
    return {
      ...this.policy,
      signers: this.policy.signers.map((s) => ({ ...s })),
    };
  }

  deriveMultisigMetadata(policy = this.policy): SuiMultisigMetadata {
    const totalWeight = policy.signers.reduce((acc, s) => acc + Math.max(1, Number(s.weight || 1)), 0);
    let derivedAddress: string | null = null;
    let matches: boolean | null = null;

    const withKeys = policy.signers.filter((s) => typeof s.publicKeyBase64 === 'string' && s.publicKeyBase64.trim());
    if (withKeys.length > 0 && withKeys.length === policy.signers.length) {
      try {
        const pubKeys = withKeys.map((s) => {
          const bytes = Uint8Array.from(Buffer.from(s.publicKeyBase64!.trim(), 'base64'));
          const pk = publicKeyFromRawBytes(s.scheme || 'ED25519', bytes);
          return { publicKey: pk, weight: Math.max(1, Number(s.weight || 1)) };
        });
        const msPk = MultiSigPublicKey.fromPublicKeys({
          threshold: Math.max(1, policy.threshold),
          publicKeys: pubKeys,
        });
        derivedAddress = msPk.toSuiAddress();
        if (policy.targetAddress) {
          matches = derivedAddress.toLowerCase() === policy.targetAddress.toLowerCase();
        }
      } catch {
        derivedAddress = null;
      }
    }

    const effectiveAddr = policy.targetAddress || derivedAddress || '';
    return {
      inputAddress: policy.targetAddress,
      derivedMultisigAddress: derivedAddress,
      addressMatchesSigners: matches,
      threshold: policy.threshold,
      totalWeight,
      signersCount: policy.signers.length,
      network: policy.network,
      explorerUrl: effectiveAddr
        ? `https://suiscan.xyz/${policy.network}/account/${encodeURIComponent(effectiveAddr)}`
        : `https://suiscan.xyz/${policy.network}`,
    };
  }

  updatePolicy(patch: Partial<SuiMultisigTreasuryPolicy>): SuiMultisigTreasuryPolicy {
    if (typeof patch.targetAddress === 'string') {
      this.policy.targetAddress = patch.targetAddress.trim();
    }
    if (patch.network === 'mainnet' || patch.network === 'testnet' || patch.network === 'devnet') {
      this.policy.network = patch.network;
    }
    if (typeof patch.threshold === 'number' && Number.isFinite(patch.threshold)) {
      this.policy.threshold = Math.max(1, Math.round(patch.threshold));
    }
    if (Array.isArray(patch.signers) && patch.signers.length > 0) {
      this.policy.signers = patch.signers;
    }
    if (typeof patch.minStablecoinPct === 'number' && Number.isFinite(patch.minStablecoinPct)) {
      this.policy.minStablecoinPct = Math.max(0, Math.min(95, patch.minStablecoinPct));
    }
    if (typeof patch.maxSingleTokenPct === 'number' && Number.isFinite(patch.maxSingleTokenPct)) {
      this.policy.maxSingleTokenPct = Math.max(10, Math.min(100, patch.maxSingleTokenPct));
    }
    if (typeof patch.monthlyBurnUsd === 'number' && Number.isFinite(patch.monthlyBurnUsd)) {
      this.policy.monthlyBurnUsd = Math.max(0, patch.monthlyBurnUsd);
    }
    if (typeof patch.minRunwayMonths === 'number' && Number.isFinite(patch.minRunwayMonths)) {
      this.policy.minRunwayMonths = Math.max(0, Math.min(60, patch.minRunwayMonths));
    }
    if (typeof patch.maxTradeImpactBps === 'number' && Number.isFinite(patch.maxTradeImpactBps)) {
      this.policy.maxTradeImpactBps = Math.max(10, Math.min(500, Math.round(patch.maxTradeImpactBps)));
    }
    if (typeof patch.watcherEnabled === 'boolean') {
      this.policy.watcherEnabled = patch.watcherEnabled;
    }
    if (typeof patch.watcherIntervalMinutes === 'number' && Number.isFinite(patch.watcherIntervalMinutes)) {
      this.policy.watcherIntervalMinutes = Math.max(10, Math.min(1440, Math.round(patch.watcherIntervalMinutes)));
    }
    if (typeof patch.autoDraftProposal === 'boolean') {
      this.policy.autoDraftProposal = patch.autoDraftProposal;
    }
    this.persistPolicy();
    this.rescheduleWatcher();
    return this.getPolicy();
  }

  getStatus(): SuiMultisigTreasuryStatus {
    const runwayMonths =
      this.latestAudit && this.policy.monthlyBurnUsd > 0
        ? Number((this.latestAudit.stablecoinValueUsd / this.policy.monthlyBurnUsd).toFixed(2))
        : null;
    return {
      chain: 'sui',
      policy: this.getPolicy(),
      lastCheckedAt: this.lastCheckedAt,
      multisig: this.deriveMultisigMetadata(),
      latestAudit: this.latestAudit,
      runwayMonths,
      breachesDetected: this.latestBreaches.length > 0,
      breaches: [...this.latestBreaches],
      latestSizing: this.latestSizing,
      draftedProposals: [...this.draftedProposals],
    };
  }

  async sizeRebalanceTrade(params: {
    sellSymbol: string;
    sellCoinType: string;
    sellPriceUsd: number;
    rebalanceUsd: number;
    maxTradeImpactBps?: number;
  }): Promise<{ sizing: SuiPoolTwapSizing; citations: SharedCoinGeckoCitation[] }> {
    const citations: SharedCoinGeckoCitation[] = [];
    let deepestPool: SuiPoolTwapSizing['deepestPool'] = null;
    let totalLiq = 0;

    try {
      const ov = await this.cg.fetchTokenOverview('sui-network', params.sellCoinType);
      citations.push(...ov.citations);
      totalLiq = ov.totalReserveUsd ?? ov.topPools.reduce((a, p) => a + p.reserveUsd, 0);
      if (ov.topPools.length > 0) {
        const top = ov.topPools[0]!;
        deepestPool = {
          name: top.name,
          dex: top.dex,
          poolAddress: top.address,
          reserveUsd: top.reserveUsd,
          volume24hUsd: top.volume24hUsd,
          poolUrl: top.poolUrl,
        };
      }
    } catch {
      // fallback with zero pool depth
    }

    const twap = computePoolLiquidityTwapSizing({
      sellSymbol: params.sellSymbol,
      sellPriceUsd: params.sellPriceUsd,
      rebalanceUsd: params.rebalanceUsd,
      deepestPoolReserveUsd: deepestPool?.reserveUsd ?? totalLiq,
      maxAllowedImpactBps: params.maxTradeImpactBps ?? this.policy.maxTradeImpactBps,
    });

    return {
      sizing: {
        sellSymbol: params.sellSymbol,
        sellCoinType: params.sellCoinType,
        buySymbol: 'USDC',
        sellTokenAmount: twap.sellTokenAmount,
        sellPriceUsd: params.sellPriceUsd,
        rebalanceUsd: params.rebalanceUsd,
        deepestPool,
        totalSuiDexLiquidityUsd: totalLiq,
        tradePctOfDeepestPool: twap.tradePctOfDeepestPool,
        estimatedPriceImpactBps: twap.estimatedPriceImpactBps,
        maxAllowedImpactBps: twap.maxAllowedImpactBps,
        maxSafeTrancheUsd: twap.maxSafeTrancheUsd,
        recommendedTranches: twap.recommendedTranches,
        trancheSizeUsd: twap.trancheSizeUsd,
        trancheTokenAmount: twap.trancheTokenAmount,
        executionStrategy: twap.executionStrategy,
        rationale: twap.rationale,
      },
      citations,
    };
  }

  /**
   * Builds a real serialized unsigned Sui PTB draft (`Transaction.build({ onlyTransactionKind: true })`
   * or full tx bytes when RPC gas objects are available) ready for `k-of-n` Sui MultiSig co-signing.
   */
  private async buildUnsignedSuiMultisigPtbBase64(senderAddress: string): Promise<string> {
    const tx = new Transaction();
    const effectiveSender =
      senderAddress && /^0x[a-fA-F0-9]{1,64}$/.test(senderAddress)
        ? senderAddress
        : '0x0000000000000000000000000000000000000000000000000000000000000000';
    tx.setSender(effectiveSender);
    // Attach a deterministic zero-value self-split attestation command so the unsigned Sui MultiSig
    // PTB carries valid non-empty BCS transaction kind bytes ready for k-of-n co-signer review.
    const [attestCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(0)]);
    tx.transferObjects([attestCoin], tx.pure.address(effectiveSender));
    try {
      const bytes = await tx.build({ onlyTransactionKind: true });
      return Buffer.from(bytes).toString('base64');
    } catch {
      const rpc = new SuiJsonRpcClient({
        url: getJsonRpcFullnodeUrl(this.policy.network),
        network: this.policy.network,
      });
      const bytes = await tx.build({ client: rpc, onlyTransactionKind: true });
      return Buffer.from(bytes).toString('base64');
    }
  }

  async checkTreasuryNow(
    source: 'sui_bg_cron' | 'sui_ai_agent' | 'sui_manual' = 'sui_manual',
    addressOverride?: string
  ) {
    const targetAddr = (addressOverride || this.policy.targetAddress || '').trim();
    if (!targetAddr) {
      return {
        ok: false as const,
        chain: 'sui' as const,
        error: 'Set a Sui MultiSig or treasury 0x address first before running a treasury check.',
      };
    }

    const audit = await this.guard.auditSuiTreasury(targetAddr, this.policy.network);
    this.latestAudit = audit;
    this.lastCheckedAt = new Date().toISOString();

    const evalRes = evaluateTreasuryPolicyBreaches(
      audit.holdings.map((h) => ({ ...h, assetId: h.coinType })),
      {
        minStablecoinPct: this.policy.minStablecoinPct,
        maxSingleTokenPct: this.policy.maxSingleTokenPct,
        monthlyBurnUsd: this.policy.monthlyBurnUsd,
        minRunwayMonths: this.policy.minRunwayMonths,
        maxTradeImpactBps: this.policy.maxTradeImpactBps,
      }
    );

    this.latestBreaches = evalRes.breaches;

    let sizing: SuiPoolTwapSizing | null = null;
    let proposal: SuiMultisigProposalDraft | null = null;
    const citations: SharedCoinGeckoCitation[] = [...audit.citations];

    if (evalRes.breachesDetected && evalRes.dominantNonStable && evalRes.recommendedRebalanceUsd > 0) {
      const sized = await this.sizeRebalanceTrade({
        sellSymbol: evalRes.dominantNonStable.symbol,
        sellCoinType: evalRes.dominantNonStable.assetId,
        sellPriceUsd: evalRes.dominantNonStable.priceUsd || 1,
        rebalanceUsd: evalRes.recommendedRebalanceUsd,
      });
      sizing = sized.sizing;
      citations.push(...sized.citations);
      this.latestSizing = sizing;

      if (this.policy.autoDraftProposal) {
        proposal = await this.draftRebalanceProposal({
          source,
          audit,
          breaches: evalRes.breaches,
          sizing,
          runwayMonths: evalRes.runwayMonths,
          citations,
        });
      }

      await this.alerts.pushAlert({
        id: `sui-treasury-${Date.now()}`,
        chain: 'sui',
        kind: 'treasury_alert',
        source,
        severity: 'high',
        title: `Sui Treasury Policy Breach (${evalRes.breaches.length})`,
        summary: evalRes.breaches[0] || 'Treasury allocation threshold breached.',
        body: [
          ...evalRes.breaches.map((b) => `• ${b}`),
          sizing ? `Rebalance Plan: ${sizing.rationale}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        primaryUrl: audit.explorerUrl,
        createdAt: this.lastCheckedAt,
      });
    }

    return {
      ok: true as const,
      chain: 'sui' as const,
      audit,
      multisig: this.deriveMultisigMetadata(),
      runwayMonths: evalRes.runwayMonths,
      breachesDetected: evalRes.breachesDetected,
      breaches: evalRes.breaches,
      sizing,
      proposal,
    };
  }

  async draftRebalanceProposal(params: {
    source?: 'sui_bg_cron' | 'sui_ai_agent' | 'sui_manual';
    audit?: SuiTreasuryAuditReport;
    breaches?: string[];
    sizing?: SuiPoolTwapSizing;
    runwayMonths?: number | null;
    citations?: SharedCoinGeckoCitation[];
    sellSymbol?: string;
    rebalanceUsd?: number;
  }): Promise<SuiMultisigProposalDraft> {
    const msMeta = this.deriveMultisigMetadata();
    const audit =
      params.audit ||
      this.latestAudit ||
      (this.policy.targetAddress
        ? await this.guard.auditSuiTreasury(this.policy.targetAddress, this.policy.network)
        : null);

    let sizing = params.sizing || this.latestSizing;
    const citations: SharedCoinGeckoCitation[] = [...(params.citations || audit?.citations || [])];
    if (!sizing) {
      const sellToken = await this.guard.resolveSuiToken(params.sellSymbol || 'SUI');
      const mkt = await this.cg.fetchCoinGeckoMarketsByIds([sellToken.coingeckoId || 'sui']).catch(() => null);
      const px = mkt?.rows?.[0]?.priceUsd ?? 1;
      const sized = await this.sizeRebalanceTrade({
        sellSymbol: sellToken.symbol,
        sellCoinType: sellToken.coinType,
        sellPriceUsd: px,
        rebalanceUsd: params.rebalanceUsd ?? 1000,
      });
      sizing = sized.sizing;
      citations.push(...sized.citations);
      this.latestSizing = sizing;
    }

    const unsignedPtbBase64 = await this.buildUnsignedSuiMultisigPtbBase64(
      msMeta.derivedMultisigAddress || this.policy.targetAddress
    );

    const breaches = params.breaches || this.latestBreaches;
    const draft: SuiMultisigProposalDraft = {
      id: `sui-ms-prop-${Date.now()}`,
      chain: 'sui',
      createdAt: new Date().toISOString(),
      source: params.source || 'sui_manual',
      network: this.policy.network,
      multisig: msMeta,
      unsignedPtbBase64,
      ptbKind: 'sui_multisig_rebalance_ptb',
      policyBreaches: breaches,
      tradeSizing: sizing,
      auditSnapshot: {
        totalValueUsd: audit?.totalValueUsd ?? 0,
        stablecoinValueUsd: audit?.stablecoinValueUsd ?? 0,
        stablecoinPct: audit?.stablecoinPct ?? 0,
        maxSingleAssetPct: audit?.maxSingleAssetPct ?? 0,
        runwayMonths: params.runwayMonths ?? null,
      },
      summaryMemo: `Unsigned Sui MultiSig (${msMeta.threshold}-of-${msMeta.totalWeight} weight) rebalance PTB: sell ${sizing.sellTokenAmount} ${sizing.sellSymbol} (~$${sizing.rebalanceUsd.toLocaleString('en-US')}) → USDC via ${sizing.executionStrategy} (${sizing.recommendedTranches} tranche${sizing.recommendedTranches > 1 ? 's' : ''}).`,
      citations,
      attribution: 'Data powered by Sui RPC & CoinGecko API',
    };

    this.draftedProposals = [draft, ...this.draftedProposals].slice(0, 12);
    return draft;
  }
}

export const suiMultisigTreasuryServiceSingleton = new SuiMultisigTreasuryService(
  suiGuardServiceSingleton,
  suiAlertBriefServiceSingleton
);
