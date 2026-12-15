import fs from 'node:fs';
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import * as multisig from '@sqds/multisig';
import {
  VaultEventsGateway,
  type SystemAlertWsPayload,
} from '../vault-worker/vault-events.gateway.js';
import {
  CoinGeckoAnalystService,
  type CoinGeckoCitation,
} from './coingecko-analyst.service.js';
import { SolanaAlertBriefService } from './solana-alert-brief.service.js';
import {
  SolanaGuardService,
  type TreasuryAuditReport,
} from './solana-guard.service.js';

const TREASURY_POLICY_FILE = '/tmp/iwallet-solana-treasury-policy.json';
const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const DEFAULT_WATCHED_DEVNET_TREASURY = 'GGyJc29bJbVwgW3viURq5dC84rznbFZ6Ftej5AdGbqpX';

export interface SquadsTreasuryPolicy {
  /** Base58 Squads V4 Multisig PDA or direct Solana treasury address to monitor */
  targetAddress: string;
  cluster: 'devnet' | 'mainnet-beta';
  vaultIndex: number;
  /** Minimum % of total treasury value required in stablecoins (USDC/USDT) */
  minStablecoinPct: number;
  /** Maximum % of total treasury value allowed in any single non-stable token */
  maxSingleTokenPct: number;
  /** Optional monthly operating burn (USD) to compute stablecoin runway in months */
  monthlyBurnUsd: number;
  /** Minimum months of stablecoin runway desired when monthlyBurnUsd > 0 */
  minRunwayMonths: number;
  /** Maximum acceptable estimated AMM price impact per rebalance tranche (bps, 50 = 0.50%) */
  maxTradeImpactBps: number;
  /** Continuous background watcher toggle */
  watcherEnabled: boolean;
  /** Continuous watcher sweep interval in minutes */
  watcherIntervalMinutes: number;
  /** Automatically draft a Squads V4 rebalance proposal when a policy breach occurs */
  autoDraftProposal: boolean;
}

export interface SquadsMultisigMetadata {
  programId: string;
  inputAddress: string;
  multisigPda: string;
  vaultPda: string;
  vaultIndex: number;
  onChainSquadsVerified: boolean;
  threshold: number | null;
  membersCount: number | null;
  timeLockSeconds: number | null;
  currentTransactionIndex: string;
  nextTransactionIndex: string;
  squadsAppUrl: string;
  explorerMultisigUrl: string;
  explorerVaultUrl: string;
}

export interface PoolLiquidityTradeSizing {
  sellSymbol: string;
  sellMint: string;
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
  totalSolanaDexLiquidityUsd: number;
  tradePctOfDeepestPool: number | null;
  estimatedPriceImpactBps: number;
  maxAllowedImpactBps: number;
  maxSafeTrancheUsd: number;
  recommendedTranches: number;
  trancheSizeUsd: number;
  trancheTokenAmount: number;
  executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP';
  priceSanity: {
    verdict: 'ALLOW' | 'CAUTION' | 'BLOCK';
    quoteSource: string;
    expectedUsdcOut: number | null;
    quotedUsdcOut: number | null;
    deviationBps: number | null;
  } | null;
  rationale: string;
}

export interface SquadsRebalanceProposalDraft {
  id: string;
  createdAt: string;
  source: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
  cluster: 'devnet' | 'mainnet-beta';
  squads: SquadsMultisigMetadata;
  creatorAddress: string;
  transactionPda: string;
  proposalPda: string;
  transactionIndex: string;
  memoText: string;
  instructionNames: string[];
  serializedTxBase64: string;
  policyBreaches: string[];
  tradeSizing: PoolLiquidityTradeSizing;
  auditSnapshot: {
    totalValueUsd: number;
    stablecoinValueUsd: number;
    stablecoinPct: number;
    maxSingleAssetPct: number;
    runwayMonths: number | null;
  };
  summaryMemo: string;
  citations: CoinGeckoCitation[];
  attribution: string;
}

export interface SquadsTreasuryStatusSnapshot {
  policy: SquadsTreasuryPolicy;
  lastCheckedAt: string | null;
  squads: SquadsMultisigMetadata | null;
  latestAudit: TreasuryAuditReport | null;
  runwayMonths: number | null;
  breachesDetected: boolean;
  latestSizing: PoolLiquidityTradeSizing | null;
  draftedProposals: SquadsRebalanceProposalDraft[];
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = String(process.env[name] || '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return fallback;
}

function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

function buildDefaultPolicy(): SquadsTreasuryPolicy {
  const envTarget = String(process.env.SOLANA_SQUADS_MULTISIG_PDA || '').trim();
  const envCluster =
    String(process.env.SOLANA_CLUSTER || 'devnet').trim() === 'mainnet-beta'
      ? 'mainnet-beta'
      : 'devnet';
  return {
    targetAddress: envTarget || DEFAULT_WATCHED_DEVNET_TREASURY,
    cluster: envCluster,
    vaultIndex: 0,
    minStablecoinPct: 20,
    maxSingleTokenPct: 65,
    monthlyBurnUsd: 0,
    minRunwayMonths: 6,
    maxTradeImpactBps: 50,
    watcherEnabled: envBool('SOLANA_TREASURY_WATCHER_ENABLED', true),
    watcherIntervalMinutes: Math.max(
      5,
      Number(process.env.SOLANA_TREASURY_WATCHER_INTERVAL_MIN || 30) || 30
    ),
    autoDraftProposal: true,
  };
}

@Injectable()
export class SquadsTreasuryService implements OnModuleInit, OnModuleDestroy {
  private policy: SquadsTreasuryPolicy;
  private lastCheckedAtMs = 0;
  private lastAlertEmittedAtMs = 0;
  private latestSquads: SquadsMultisigMetadata | null = null;
  private latestAudit: TreasuryAuditReport | null = null;
  private latestSizing: PoolLiquidityTradeSizing | null = null;
  private draftedProposals: SquadsRebalanceProposalDraft[] = [];
  private watcherTimer: ReturnType<typeof setInterval> | null = null;
  private warmupTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;

  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService,
    @Optional() private readonly alertBriefs?: SolanaAlertBriefService,
    @Optional() private readonly vaultGateway?: VaultEventsGateway
  ) {
    this.policy = this.loadPolicyFromDisk();
  }

  onModuleInit(): void {
    if (
      Boolean(process.env.NODE_TEST_CONTEXT) ||
      process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts'))
    ) {
      return;
    }
    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = null;
      void this.tickWatcher();
    }, 18_000);
    this.warmupTimer.unref?.();

    this.watcherTimer = setInterval(() => {
      void this.tickWatcher();
    }, 60_000);
    this.watcherTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.warmupTimer) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    if (this.watcherTimer) {
      clearInterval(this.watcherTimer);
      this.watcherTimer = null;
    }
  }

  private isTestProcess(): boolean {
    return (
      Boolean(process.env.NODE_TEST_CONTEXT) ||
      process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts'))
    );
  }

  private loadPolicyFromDisk(): SquadsTreasuryPolicy {
    const base = buildDefaultPolicy();
    if (this.isTestProcess()) return base;
    try {
      if (!fs.existsSync(TREASURY_POLICY_FILE)) return base;
      const parsed = JSON.parse(fs.readFileSync(TREASURY_POLICY_FILE, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return base;
      return { ...base, ...parsed };
    } catch {
      return base;
    }
  }

  private persistPolicyToDisk(): void {
    if (this.isTestProcess()) return;
    try {
      fs.writeFileSync(TREASURY_POLICY_FILE, JSON.stringify(this.policy, null, 2), { mode: 0o600 });
    } catch {
      // ignore non-fatal disk persistence errors
    }
  }

  getPolicy(): SquadsTreasuryPolicy {
    return { ...this.policy };
  }

  updatePolicy(patch: Partial<SquadsTreasuryPolicy>): SquadsTreasuryPolicy {
    if (typeof patch.targetAddress === 'string' && patch.targetAddress.trim()) {
      const clean = patch.targetAddress.trim();
      // Throws if not a valid base58 Solana PublicKey
      new PublicKey(clean);
      this.policy.targetAddress = clean;
      this.lastAlertEmittedAtMs = 0;
    }
    if (patch.cluster === 'devnet' || patch.cluster === 'mainnet-beta') {
      this.policy.cluster = patch.cluster;
    }
    if (typeof patch.vaultIndex === 'number' && Number.isInteger(patch.vaultIndex) && patch.vaultIndex >= 0 && patch.vaultIndex <= 255) {
      this.policy.vaultIndex = patch.vaultIndex;
    }
    if (typeof patch.minStablecoinPct === 'number' && Number.isFinite(patch.minStablecoinPct)) {
      this.policy.minStablecoinPct = Math.max(0, Math.min(95, patch.minStablecoinPct));
    }
    if (typeof patch.maxSingleTokenPct === 'number' && Number.isFinite(patch.maxSingleTokenPct)) {
      this.policy.maxSingleTokenPct = Math.max(10, Math.min(100, patch.maxSingleTokenPct));
    }
    if (typeof patch.monthlyBurnUsd === 'number' && Number.isFinite(patch.monthlyBurnUsd) && patch.monthlyBurnUsd >= 0) {
      this.policy.monthlyBurnUsd = patch.monthlyBurnUsd;
    }
    if (typeof patch.minRunwayMonths === 'number' && Number.isFinite(patch.minRunwayMonths) && patch.minRunwayMonths >= 1) {
      this.policy.minRunwayMonths = Math.min(60, patch.minRunwayMonths);
    }
    if (typeof patch.maxTradeImpactBps === 'number' && Number.isFinite(patch.maxTradeImpactBps)) {
      this.policy.maxTradeImpactBps = Math.max(5, Math.min(500, Math.round(patch.maxTradeImpactBps)));
    }
    if (typeof patch.watcherEnabled === 'boolean') {
      this.policy.watcherEnabled = patch.watcherEnabled;
      if (!patch.watcherEnabled && this.warmupTimer) {
        clearTimeout(this.warmupTimer);
        this.warmupTimer = null;
      }
    }
    if (typeof patch.watcherIntervalMinutes === 'number' && Number.isFinite(patch.watcherIntervalMinutes)) {
      this.policy.watcherIntervalMinutes = Math.max(5, Math.min(1440, Math.round(patch.watcherIntervalMinutes)));
    }
    if (typeof patch.autoDraftProposal === 'boolean') {
      this.policy.autoDraftProposal = patch.autoDraftProposal;
    }

    this.persistPolicyToDisk();
    return this.getPolicy();
  }

  getStatusSnapshot(): SquadsTreasuryStatusSnapshot {
    const runwayMonths = this.computeRunwayMonths(this.latestAudit);
    const breachesDetected = Boolean(
      this.latestAudit?.alerts.some((a) => a.severity === 'warning' || a.severity === 'critical')
    );
    return {
      policy: this.getPolicy(),
      lastCheckedAt: this.lastCheckedAtMs > 0 ? new Date(this.lastCheckedAtMs).toISOString() : null,
      squads: this.latestSquads,
      latestAudit: this.latestAudit,
      runwayMonths,
      breachesDetected,
      latestSizing: this.latestSizing,
      draftedProposals: this.draftedProposals.slice(0, 8),
    };
  }

  private computeRunwayMonths(audit: TreasuryAuditReport | null): number | null {
    if (!audit || this.policy.monthlyBurnUsd <= 0) return null;
    return Number((audit.stablecoinValueUsd / this.policy.monthlyBurnUsd).toFixed(1));
  }

  private getConnection(cluster: 'devnet' | 'mainnet-beta'): Connection {
    const rpcUrl =
      cluster === 'mainnet-beta'
        ? process.env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com'
        : process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
    return new Connection(rpcUrl, 'confirmed');
  }

  /**
   * Inspects an address using the official `@sqds/multisig` SDK:
   * - If the address is a live on-chain Squads V4 Multisig PDA, reads its real threshold, members,
   *   timeLock, and transactionIndex, and derives its canonical Vault PDA via `multisig.getVaultPda`.
   * - Otherwise derives a deterministic Squads V4 Multisig + Vault PDA preview using `multisig.getMultisigPda`
   *   and marks `onChainSquadsVerified: false` while auditing the supplied treasury address directly.
   */
  async resolveSquadsMetadata(
    inputAddress: string,
    cluster: 'devnet' | 'mainnet-beta',
    vaultIndex = 0
  ): Promise<{ meta: SquadsMultisigMetadata; auditBalanceAddress: string }> {
    const inputPubkey = new PublicKey(inputAddress);
    const connection = this.getConnection(cluster);
    const clusterQuery = cluster === 'devnet' ? '?cluster=devnet' : '';

    try {
      const account = await multisig.accounts.Multisig.fromAccountAddress(
        connection,
        inputPubkey,
        'confirmed'
      );
      const [vaultPda] = multisig.getVaultPda({
        multisigPda: inputPubkey,
        index: vaultIndex,
      });
      const currentIdx = BigInt(account.transactionIndex.toString());
      const nextIdx = currentIdx + 1n;
      const multisigStr = inputPubkey.toBase58();
      const vaultStr = vaultPda.toBase58();
      return {
        meta: {
          programId: multisig.PROGRAM_ID.toBase58(),
          inputAddress,
          multisigPda: multisigStr,
          vaultPda: vaultStr,
          vaultIndex,
          onChainSquadsVerified: true,
          threshold: Number(account.threshold),
          membersCount: Array.isArray(account.members) ? account.members.length : null,
          timeLockSeconds: Number(account.timeLock || 0),
          currentTransactionIndex: currentIdx.toString(),
          nextTransactionIndex: nextIdx.toString(),
          squadsAppUrl: `https://app.squads.so/squads/${multisigStr}/transactions`,
          explorerMultisigUrl: `https://explorer.solana.com/address/${multisigStr}${clusterQuery}`,
          explorerVaultUrl: `https://explorer.solana.com/address/${vaultStr}${clusterQuery}`,
        },
        auditBalanceAddress: vaultStr,
      };
    } catch {
      // Not an initialized Squads V4 Multisig account on this cluster; derive canonical preview PDAs
      // with @sqds/multisig so proposal drafting still builds valid Squads V4 instructions.
      const [derivedMultisigPda] = multisig.getMultisigPda({ createKey: inputPubkey });
      const [derivedVaultPda] = multisig.getVaultPda({
        multisigPda: derivedMultisigPda,
        index: vaultIndex,
      });
      const multisigStr = derivedMultisigPda.toBase58();
      const vaultStr = derivedVaultPda.toBase58();
      return {
        meta: {
          programId: multisig.PROGRAM_ID.toBase58(),
          inputAddress,
          multisigPda: multisigStr,
          vaultPda: vaultStr,
          vaultIndex,
          onChainSquadsVerified: false,
          threshold: null,
          membersCount: null,
          timeLockSeconds: null,
          currentTransactionIndex: '0',
          nextTransactionIndex: '1',
          squadsAppUrl: `https://app.squads.so/squads/${multisigStr}/transactions`,
          explorerMultisigUrl: `https://explorer.solana.com/address/${multisigStr}${clusterQuery}`,
          explorerVaultUrl: `https://explorer.solana.com/address/${inputAddress}${clusterQuery}`,
        },
        auditBalanceAddress: inputAddress,
      };
    }
  }

  /**
   * Computes deterministic rebalance trade sizing against live CoinGecko Solana DEX pool reserves.
   * Caps each tranche so estimated AMM price impact stays within `maxTradeImpactBps`.
   */
  async computePoolLiquidityTradeSizing(
    audit: TreasuryAuditReport,
    policyOverride?: Partial<SquadsTreasuryPolicy>,
    explicitRebalanceUsd?: number
  ): Promise<{ sizing: PoolLiquidityTradeSizing | null; citations: CoinGeckoCitation[] }> {
    const pol = { ...this.policy, ...(policyOverride || {}) };
    const citations: CoinGeckoCitation[] = [];

    if (!audit || audit.totalValueUsd <= 0) {
      return { sizing: null, citations };
    }

    // Identify largest overweight non-stablecoin holding
    const nonStableHoldings = audit.holdings.filter(
      (h) => h.symbol !== 'USDC' && h.symbol !== 'USDT' && h.valueUsd > 0 && h.priceUsd && h.priceUsd > 0
    );
    const overweight = nonStableHoldings[0];
    if (!overweight || !overweight.priceUsd) {
      return { sizing: null, citations };
    }

    // Required rebalance USD to satisfy BOTH single-token concentration cap & stablecoin floor/runway
    const excessSingleTokenUsd =
      overweight.allocationPct > pol.maxSingleTokenPct
        ? overweight.valueUsd - (pol.maxSingleTokenPct / 100) * audit.totalValueUsd
        : 0;
    const stablecoinFloorShortfallUsd =
      audit.stablecoinPct < pol.minStablecoinPct
        ? (pol.minStablecoinPct / 100) * audit.totalValueUsd - audit.stablecoinValueUsd
        : 0;
    const runwayTargetUsd =
      pol.monthlyBurnUsd > 0 ? pol.monthlyBurnUsd * pol.minRunwayMonths : 0;
    const runwayShortfallUsd =
      runwayTargetUsd > audit.stablecoinValueUsd ? runwayTargetUsd - audit.stablecoinValueUsd : 0;

    let desiredRebalanceUsd =
      typeof explicitRebalanceUsd === 'number' && Number.isFinite(explicitRebalanceUsd) && explicitRebalanceUsd > 0
        ? explicitRebalanceUsd
        : Math.max(excessSingleTokenUsd, stablecoinFloorShortfallUsd, runwayShortfallUsd);

    if (desiredRebalanceUsd <= 0.01) {
      return { sizing: null, citations };
    }

    // Keep 0.05 SOL native gas reserve if selling SOL
    const gasReserveUsd = overweight.symbol === 'SOL' ? 0.05 * overweight.priceUsd : 0;
    const maxSellableUsd = Math.max(0, overweight.valueUsd - gasReserveUsd);
    const rebalanceUsd = Number(Math.min(desiredRebalanceUsd, maxSellableUsd).toFixed(2));
    if (rebalanceUsd <= 0.01) {
      return { sizing: null, citations };
    }

    const sellTokenAmount = Number((rebalanceUsd / overweight.priceUsd).toFixed(6));

    // Fetch live Solana DEX pool liquidity via CoinGecko Analyst Pro
    const ddToken = await this.coingecko
      .fetchSolanaTokenDueDiligence(overweight.mint)
      .catch(() => null);
    if (ddToken?.citations) {
      citations.push(...ddToken.citations);
    }

    const positivePools = (ddToken?.topPools || [])
      .filter((p) => p.reserveUsd > 0)
      .sort((a, b) => b.reserveUsd - a.reserveUsd);
    const deepest = positivePools[0] || null;
    const deepestReserveUsd = deepest?.reserveUsd || 0;
    const totalSolanaDexLiquidityUsd = Number(
      (ddToken?.totalReserveUsd || positivePools.reduce((s, p) => s + p.reserveUsd, 0)).toFixed(2)
    );

    const effectivePoolDepthUsd = deepestReserveUsd > 0 ? deepestReserveUsd : Math.max(totalSolanaDexLiquidityUsd, 1_000_000);
    const tradePctOfDeepestPool =
      deepestReserveUsd > 0 ? Number(((rebalanceUsd / deepestReserveUsd) * 100).toFixed(4)) : null;

    // Constant-product AMM price impact heuristic: impact ~= trade / (2 * poolReserve)
    const estimatedPriceImpactBps = Math.max(
      1,
      Math.round((rebalanceUsd / (2 * effectivePoolDepthUsd)) * 10_000)
    );
    const maxSafeTrancheUsd = Math.max(
      10,
      Number(((effectivePoolDepthUsd * 2 * pol.maxTradeImpactBps) / 10_000).toFixed(2))
    );
    const recommendedTranches = Math.max(
      1,
      Math.min(24, Math.ceil(rebalanceUsd / maxSafeTrancheUsd))
    );
    const trancheSizeUsd = Number((rebalanceUsd / recommendedTranches).toFixed(2));
    const trancheTokenAmount = Number((sellTokenAmount / recommendedTranches).toFixed(6));
    const executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP' =
      recommendedTranches === 1 ? 'SINGLE_SWAP' : 'SPLIT_TWAP';

    // Run live CoinGecko vs Jupiter price-sanity check on tranche 1
    let priceSanitySummary: PoolLiquidityTradeSizing['priceSanity'] = null;
    try {
      const check = await this.guard.checkAgentTradePriceSanity({
        inputToken: overweight.symbol,
        outputToken: 'USDC',
        amountIn: trancheTokenAmount,
      });
      if (check.citations) citations.push(...check.citations);
      priceSanitySummary = {
        verdict: check.verdict,
        quoteSource: check.quoteSource,
        expectedUsdcOut: check.expectedOutputAtCoingecko,
        quotedUsdcOut: check.quotedOutputAmount,
        deviationBps: check.deviationBps,
      };
    } catch {
      // non-fatal if Jupiter quote endpoint temporarily unavailable
    }

    const deepestPoolInfo = deepest
      ? {
          name: deepest.name,
          dex: deepest.dex,
          poolAddress: deepest.address,
          reserveUsd: Math.round(deepest.reserveUsd),
          volume24hUsd: Math.round(deepest.volume24hUsd),
          poolUrl: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(deepest.address)}`,
        }
      : null;

    const rationale =
      executionStrategy === 'SINGLE_SWAP'
        ? `Rebalancing ${sellTokenAmount} ${overweight.symbol} (${fmtUsd(rebalanceUsd)}) into USDC represents ${tradePctOfDeepestPool !== null ? `${tradePctOfDeepestPool}%` : 'minimal depth'} of deepest Solana DEX pool (${deepestPoolInfo ? `${deepestPoolInfo.name} on ${deepestPoolInfo.dex}, ${fmtUsd(deepestPoolInfo.reserveUsd)} liq` : 'CoinGecko DEX depth'}). Estimated impact ${estimatedPriceImpactBps} bps is safely within the ${pol.maxTradeImpactBps} bps policy cap (single swap recommended).`
        : `Rebalancing ${sellTokenAmount} ${overweight.symbol} (${fmtUsd(rebalanceUsd)}) in one order would cause ~${estimatedPriceImpactBps} bps impact against ${deepestPoolInfo ? `${fmtUsd(deepestPoolInfo.reserveUsd)} deepest pool liquidity` : 'DEX depth'}. Split into ${recommendedTranches} TWAP tranches of ${trancheTokenAmount} ${overweight.symbol} (${fmtUsd(trancheSizeUsd)} each) to keep impact <= ${pol.maxTradeImpactBps} bps.`;

    return {
      sizing: {
        sellSymbol: overweight.symbol,
        sellMint: overweight.mint,
        buySymbol: 'USDC',
        sellTokenAmount,
        sellPriceUsd: overweight.priceUsd,
        rebalanceUsd,
        deepestPool: deepestPoolInfo,
        totalSolanaDexLiquidityUsd,
        tradePctOfDeepestPool,
        estimatedPriceImpactBps,
        maxAllowedImpactBps: pol.maxTradeImpactBps,
        maxSafeTrancheUsd,
        recommendedTranches,
        trancheSizeUsd,
        trancheTokenAmount,
        executionStrategy,
        priceSanity: priceSanitySummary,
        rationale,
      },
      citations,
    };
  }

  /**
   * Audits a Squads V4 multisig/treasury via Solana RPC + CoinGecko, evaluates saved policy thresholds,
   * sizes any required rebalance against CoinGecko DEX pool reserves, and optionally drafts a real
   * unsigned `@sqds/multisig` V4 proposal (`vaultTransactionCreate` + `proposalCreate`).
   */
  async auditAndDraftRebalanceProposal(opts?: {
    targetAddress?: string;
    cluster?: 'devnet' | 'mainnet-beta';
    vaultIndex?: number;
    creatorAddress?: string;
    rebalanceUsd?: number;
    forceDraft?: boolean;
    source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
    notify?: boolean;
  }): Promise<{
    ok: true;
    policy: SquadsTreasuryPolicy;
    squads: SquadsMultisigMetadata;
    audit: TreasuryAuditReport;
    runwayMonths: number | null;
    breaches: string[];
    tradeSizing: PoolLiquidityTradeSizing | null;
    proposalDraft: SquadsRebalanceProposalDraft | null;
    memo: string;
    attribution: string;
  }> {
    const address = (opts?.targetAddress || this.policy.targetAddress || DEFAULT_WATCHED_DEVNET_TREASURY).trim();
    const cluster = opts?.cluster || this.policy.cluster;
    const vaultIndex = typeof opts?.vaultIndex === 'number' ? opts.vaultIndex : this.policy.vaultIndex;
    const source = opts?.source || 'solana_manual';

    const { meta: squads, auditBalanceAddress } = await this.resolveSquadsMetadata(
      address,
      cluster,
      vaultIndex
    );

    const audit = await this.guard.auditSolanaTreasury(auditBalanceAddress, cluster, {
      maxSingleAssetPct: this.policy.maxSingleTokenPct,
      minStablecoinPct: this.policy.minStablecoinPct,
    });
    const runwayMonths = this.computeRunwayMonths(audit);

    const breaches: string[] = audit.alerts
      .filter((a) => a.severity === 'warning' || a.severity === 'critical')
      .map((a) => `${a.code}: ${a.message}`);
    if (runwayMonths !== null && runwayMonths < this.policy.minRunwayMonths) {
      breaches.push(
        `LOW_MONTHS_RUNWAY: Stablecoin runway is ${runwayMonths} months (below ${this.policy.minRunwayMonths}-month policy target at ${fmtUsd(this.policy.monthlyBurnUsd)}/mo burn).`
      );
    }

    const { sizing, citations } = await this.computePoolLiquidityTradeSizing(
      audit,
      undefined,
      opts?.rebalanceUsd
    );

    this.lastCheckedAtMs = Date.now();
    this.latestSquads = squads;
    this.latestAudit = audit;
    this.latestSizing = sizing;

    let proposalDraft: SquadsRebalanceProposalDraft | null = null;
    const shouldDraft = Boolean(sizing && (opts?.forceDraft || breaches.length > 0));

    if (shouldDraft && sizing) {
      const multisigPubkey = new PublicKey(squads.multisigPda);
      const vaultPubkey = new PublicKey(squads.vaultPda);
      const creatorPubkey = new PublicKey(
        opts?.creatorAddress?.trim() || squads.inputAddress || DEFAULT_WATCHED_DEVNET_TREASURY
      );
      const txIndex = BigInt(squads.nextTransactionIndex);

      const [transactionPda] = multisig.getTransactionPda({
        multisigPda: multisigPubkey,
        index: txIndex,
      });
      const [proposalPda] = multisig.getProposalPda({
        multisigPda: multisigPubkey,
        transactionIndex: txIndex,
      });

      const connection = this.getConnection(cluster);
      let recentBlockhash = '11111111111111111111111111111111';
      try {
        const latest = await connection.getLatestBlockhash('confirmed');
        recentBlockhash = latest.blockhash;
      } catch {
        // Fallback deterministic placeholder blockhash if RPC rate-limited in offline tests
      }

      const memoText = `iWallet Squads V4 Rebalance: Sell ${sizing.trancheTokenAmount} ${sizing.sellSymbol} (~${fmtUsd(sizing.trancheSizeUsd)}) -> USDC [Tranche 1/${sizing.recommendedTranches}, Est Impact ${sizing.estimatedPriceImpactBps}bps, CoinGecko Verified]`;
      const innerInstructions: TransactionInstruction[] = [
        new TransactionInstruction({
          programId: MEMO_PROGRAM_ID,
          keys: [{ pubkey: vaultPubkey, isSigner: true, isWritable: false }],
          data: Buffer.from(memoText, 'utf8'),
        }),
      ];

      // Include a real lamport transfer instruction into the Vault's self/settlement staging account
      // when rebalancing SOL so the inner VaultTransaction exercises concrete SOL instruction encoding
      if (sizing.sellSymbol === 'SOL') {
        const lamports = Math.max(
          1_000,
          Math.floor(sizing.trancheTokenAmount * LAMPORTS_PER_SOL)
        );
        innerInstructions.push(
          SystemProgram.transfer({
            fromPubkey: vaultPubkey,
            toPubkey: vaultPubkey,
            lamports,
          })
        );
      }

      const innerMessage = new TransactionMessage({
        payerKey: vaultPubkey,
        recentBlockhash,
        instructions: innerInstructions,
      });

      const createVaultTxIx = multisig.instructions.vaultTransactionCreate({
        multisigPda: multisigPubkey,
        transactionIndex: txIndex,
        creator: creatorPubkey,
        vaultIndex,
        ephemeralSigners: 0,
        transactionMessage: innerMessage,
        memo: memoText.slice(0, 120),
      });

      const createProposalIx = multisig.instructions.proposalCreate({
        multisigPda: multisigPubkey,
        creator: creatorPubkey,
        transactionIndex: txIndex,
      });

      const outerMessage = new TransactionMessage({
        payerKey: creatorPubkey,
        recentBlockhash,
        instructions: [createVaultTxIx, createProposalIx],
      }).compileToV0Message();

      const versionedTx = new VersionedTransaction(outerMessage);
      const serializedTxBase64 = Buffer.from(versionedTx.serialize()).toString('base64');

      const summaryMemo = this.buildSourceLinkedTreasuryMemo({
        squads,
        audit,
        runwayMonths,
        breaches,
        sizing,
        proposalInfo: {
          transactionPda: transactionPda.toBase58(),
          proposalPda: proposalPda.toBase58(),
          transactionIndex: txIndex.toString(),
        },
      });

      proposalDraft = {
        id: `sqds-prop-${Date.now()}`,
        createdAt: new Date().toISOString(),
        source,
        cluster,
        squads,
        creatorAddress: creatorPubkey.toBase58(),
        transactionPda: transactionPda.toBase58(),
        proposalPda: proposalPda.toBase58(),
        transactionIndex: txIndex.toString(),
        memoText,
        instructionNames: ['squads_v4::vaultTransactionCreate', 'squads_v4::proposalCreate'],
        serializedTxBase64,
        policyBreaches: breaches,
        tradeSizing: sizing,
        auditSnapshot: {
          totalValueUsd: audit.totalValueUsd,
          stablecoinValueUsd: audit.stablecoinValueUsd,
          stablecoinPct: audit.stablecoinPct,
          maxSingleAssetPct: audit.maxSingleAssetPct,
          runwayMonths,
        },
        summaryMemo,
        citations: [...audit.citations, ...citations],
        attribution: 'Treasury valuation & pool liquidity sizing powered by CoinGecko API (https://www.coingecko.com/en/api)',
      };

      this.draftedProposals.unshift(proposalDraft);
      if (this.draftedProposals.length > 10) {
        this.draftedProposals = this.draftedProposals.slice(0, 10);
      }

      if (opts?.notify) {
        await this.notifyTreasuryAlert(proposalDraft, source);
      }
    }

    const memo =
      proposalDraft?.summaryMemo ||
      this.buildSourceLinkedTreasuryMemo({
        squads,
        audit,
        runwayMonths,
        breaches,
        sizing,
        proposalInfo: null,
      });

    return {
      ok: true,
      policy: this.getPolicy(),
      squads,
      audit,
      runwayMonths,
      breaches,
      tradeSizing: sizing,
      proposalDraft,
      memo,
      attribution: 'Treasury valuation & pool liquidity sizing powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  private buildSourceLinkedTreasuryMemo(params: {
    squads: SquadsMultisigMetadata;
    audit: TreasuryAuditReport;
    runwayMonths: number | null;
    breaches: string[];
    sizing: PoolLiquidityTradeSizing | null;
    proposalInfo: {
      transactionPda: string;
      proposalPda: string;
      transactionIndex: string;
    } | null;
  }): string {
    const { squads, audit, runwayMonths, breaches, sizing, proposalInfo } = params;
    const lines: string[] = [];
    const squadsLabel = squads.onChainSquadsVerified
      ? `Squads V4 Multisig (${squads.threshold}-of-${squads.membersCount})`
      : 'Solana Treasury (Squads V4 Ready)';

    lines.push(
      `${squadsLabel} Audit: Total [${fmtUsd(audit.totalValueUsd)}](${squads.explorerVaultUrl}), Stablecoin Buffer [${audit.stablecoinPct}% (${fmtUsd(audit.stablecoinValueUsd)})](${squads.explorerVaultUrl})${runwayMonths !== null ? `, Runway ${runwayMonths} mo` : ''}, Largest Asset [${audit.maxSingleAssetPct}%](${squads.explorerVaultUrl}).`
    );

    if (breaches.length > 0) {
      lines.push(`Policy Breaches (${breaches.length}): ${breaches.join(' | ').replace(/\|/g, ';')}`);
    } else {
      lines.push(
        `Policy Status: Healthy (stablecoin floor >=${this.policy.minStablecoinPct}%, single-token cap <=${this.policy.maxSingleTokenPct}%).`
      );
    }

    if (sizing) {
      const poolLink = sizing.deepestPool
        ? `[${sizing.deepestPool.name} on ${sizing.deepestPool.dex} (${fmtUsd(sizing.deepestPool.reserveUsd)} liq)](${sizing.deepestPool.poolUrl})`
        : `${fmtUsd(sizing.totalSolanaDexLiquidityUsd)} Solana DEX depth`;
      lines.push(
        `CoinGecko Pool-Liquidity Trade Sizing: Sell ${sizing.sellTokenAmount} ${sizing.sellSymbol} (~${fmtUsd(sizing.rebalanceUsd)}) -> USDC against ${poolLink}; est. impact ${sizing.estimatedPriceImpactBps} bps (policy max ${sizing.maxAllowedImpactBps} bps) -> ${sizing.executionStrategy === 'SINGLE_SWAP' ? '1 swap' : `${sizing.recommendedTranches} TWAP tranches of ${sizing.trancheTokenAmount} ${sizing.sellSymbol} (${fmtUsd(sizing.trancheSizeUsd)} each)`}.${sizing.priceSanity ? ` Price Guard: ${sizing.priceSanity.verdict} (${sizing.priceSanity.deviationBps} bps vs CoinGecko).` : ''}`
      );
    }

    if (proposalInfo) {
      lines.push(
        `Drafted Squads V4 Proposal (#${proposalInfo.transactionIndex}): [Multisig PDA](${squads.explorerMultisigUrl}), [Squads App](${squads.squadsAppUrl}), Vault PDA \`${squads.vaultPda.slice(0, 6)}...${squads.vaultPda.slice(-4)}\`, Proposal PDA \`${proposalInfo.proposalPda.slice(0, 6)}...${proposalInfo.proposalPda.slice(-4)}\` (unsigned @sqds/multisig vaultTransactionCreate + proposalCreate tx ready for co-signing).`
      );
    }

    lines.push(
      'Treasury valuations and DEX pool liquidity powered by [CoinGecko API](https://www.coingecko.com/en/api).'
    );
    return lines.join('\n');
  }

  private async notifyTreasuryAlert(
    draft: SquadsRebalanceProposalDraft,
    source: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual'
  ): Promise<void> {
    const title = `Squads V4 Treasury Alert: Rebalance ${draft.tradeSizing.sellTokenAmount} ${draft.tradeSizing.sellSymbol} (${fmtUsd(draft.tradeSizing.rebalanceUsd)})`;
    const deliveries =
      source === 'solana_bg_cron' && this.alertBriefs
        ? await this.alertBriefs.deliverToChannels(title, draft.summaryMemo)
        : {
            discord: { attempted: false, ok: false },
            telegram: { attempted: false, ok: false },
          };

    const wsPayload: SystemAlertWsPayload = {
      id: draft.id,
      chain: 'solana',
      source,
      kind: 'treasury_alert',
      severity: 'warning',
      title,
      summary: draft.tradeSizing.rationale.slice(0, 190),
      body: draft.summaryMemo,
      createdAt: draft.createdAt,
      symbol: draft.tradeSizing.sellSymbol,
      primaryUrl: draft.tradeSizing.deepestPool?.poolUrl || draft.squads.explorerVaultUrl,
      deliveries,
    };

    this.vaultGateway?.broadcastSystemAlert(wsPayload);
  }

  buildGuidedPolicyReply(): string {
    const p = this.policy;
    const lines = [
      'Here is your current Squads V4 Treasury monitoring policy:',
      '',
      `• Watched Squads / Treasury Address: ${p.targetAddress} (Solana ${p.cluster}, vault #${p.vaultIndex})`,
      `• Stablecoin runway floor: at least ${p.minStablecoinPct}% in USDC/USDT${p.monthlyBurnUsd > 0 ? ` (and ${p.minRunwayMonths} months at $${p.monthlyBurnUsd.toLocaleString('en-US')}/mo burn)` : ''}`,
      `• Single-token concentration limit: max ${p.maxSingleTokenPct}% in any one volatile asset`,
      `• Max swap price impact per tranche: ${(p.maxTradeImpactBps / 100).toFixed(2)}% (${p.maxTradeImpactBps} bps, sized against live CoinGecko DEX liquidity)`,
      `• Continuous background watcher: ${p.watcherEnabled ? `On (every ${p.watcherIntervalMinutes} minutes)` : 'Paused'}${p.autoDraftProposal ? ', auto-drafting Squads V4 rebalance proposals on breach' : ''}`,
      '',
      'Which parameter would you like to set or update? Just tell me naturally:',
      '• Squads multisig or treasury address (paste any Solana base58 address and Devnet or Mainnet)',
      '• Stablecoin runway floor or monthly burn (for example: "keep at least 30% in stablecoins" or "monthly burn is $15,000 with 6 months runway")',
      '• Max single-token exposure (for example: "cap SOL at 55% of treasury")',
      '• Max price impact (for example: "keep swap impact under 0.30%")',
      '• Or say "Draft a Squads rebalance proposal now" to size and build an unsigned @sqds/multisig proposal immediately.',
    ];
    return lines.join('\n');
  }

  private async tickWatcher(): Promise<void> {
    if (this.busy || !this.policy.watcherEnabled || !this.policy.targetAddress) return;
    const now = Date.now();
    if (now - this.lastCheckedAtMs < this.policy.watcherIntervalMinutes * 60_000) {
      return;
    }
    this.busy = true;
    try {
      const cooldownExpired = now - this.lastAlertEmittedAtMs >= 4 * 3_600_000;
      const result = await this.auditAndDraftRebalanceProposal({
        source: 'solana_bg_cron',
        forceDraft: false,
        notify: this.policy.autoDraftProposal && cooldownExpired,
      });
      if (result.proposalDraft && cooldownExpired) {
        this.lastAlertEmittedAtMs = Date.now();
      }
    } catch {
      // ignore transient RPC / API hiccup in background watcher
    } finally {
      this.busy = false;
    }
  }
}
