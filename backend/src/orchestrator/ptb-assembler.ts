import crypto from 'node:crypto';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { currentUser, type AuthUser } from '../auth/user-context.js';
import { getPlatformNftByIdOrName, recordVaultTransaction } from '../db.js';
import { nftKioskServiceSingleton } from '../nft/nft-kiosk.service.js';
import { computeIntentHash } from '../zk/prover.js';
import {
  DEEPBOOK_TESTNET_COINS,
  appendDeepBookLimitOrderFragment,
  appendDeepBookSwapFragment,
  getDeepBookQuote,
  resolveDeepBookLimitOrderPlan,
  resolveDeepBookSwapMarketParams,
  resolveDeepBookSwapRoute,
  toBaseUnitsBigInt,
  type DeepBookQuoteResult,
  type DeepBookSwapRoute,
} from '../deepbook/deepbook.service.js';
import {
  gasStationAddress,
  gasStationClient,
  sponsorAndSignTransaction,
} from '../gas-station/gas-station.service.js';
import {
  IWALLET_PACKAGE_ID,
  appendReturnCoinToVaultAddress,
  appendTransferFragment,
  appendUnstageToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  checkLoopbackMachineSignerKey,
  computeObjectIdTagV7,
  createZkWithdrawalPrefetchContext,
  getAgentCustodyMode,
  prepareIWalletZkWithdrawalIntent,
  prewarmZkWithdrawalPrefetchContext,
  requestProofFromLoopbackMachineSigner,
  resolveIWalletAgent,
  tryAppendVaultGasReimbursementToTx,
  withVaultMutationLock,
  type ZkWithdrawalPrefetchContext,
} from '../iwallet_zk.js';
import {
  spotProtocolRouterSingleton,
  type SpotProtocolId,
} from '../router/spot-router.service.js';
import { toAggregatorCoinType } from '../router/spot-venues.js';
import {
  getSuiAutopilotPackageId,
  getSuiNetwork,
  getSuiPredictionPackageId,
  readEnvBool,
  SUI_EXPLORER_BASE_URL,
} from '../utils/constants.js';
import {
  createSignedZkBundleToken,
  type PendingZkBundleProofRequest,
  type SignedPendingZkBundle,
} from '../zk/zk-intent.js';
import type { OrchestratorBlackboard } from './blackboard.js';
import type { PlannedTaskSpec } from './types.js';

export interface PtbTransferLeg {
  kind: 'transfer';
  taskId: string;
  asset: string;
  amount?: number | string;
  amountInBaseUnits?: string;
  recipientAddress: string;
  recipientSuinsName?: string;
  autoAllowlist?: boolean;
  /** Optional taskId of an earlier swap leg whose output coin is merged with this leg's withdrawn coin before paying `recipientAddress`. */
  mergeSwapOutputTaskId?: string;
  /** When merging a prior swap output + existing vault coin, split this exact base-unit total for `recipientAddress` and return any slippage surplus to the user's vault. */
  exactTotalAmountBase?: string;
}

export interface PtbDeepBookSwapLeg {
  kind: 'deepbook_swap';
  taskId: string;
  fromAsset: string;
  toAsset: string;
  amount: number | string;
  poolKey?: string;
  slippageBps?: number;
  payWithDeep?: boolean;
  /** Default true. Set false when a downstream in-tx limit order or direct recipient transfer consumes the swap output coin. */
  returnProceedsToVault?: boolean;
  /** Optional atomic in-PTB delivery of the realized swap output coin (full proceeds or exact split amount) directly to a recipient in 1 single PTB + 1 signature! */
  transferOutputTo?: {
    recipientAddress: string;
    recipientSuinsName?: string;
    /** When omitted, transfers 100% of the realized swap output coin; when set, splits this exact amount and returns any remainder to the vault. */
    exactOutputAmount?: number;
  };
}

export interface PtbDeepBookLimitOrderLeg {
  kind: 'deepbook_limit_order';
  taskId: string;
  poolKey?: string;
  baseAsset?: string;
  quoteAsset?: string;
  side: 'BUY' | 'SELL';
  price: number | string;
  quantity: number | string;
  orderType?: string;
  expirationMs?: number;
  payWithDeep?: boolean;
  /** Optional taskId of an earlier `deepbook_swap` leg whose in-tx output coin funds this order. */
  fundFromPriorSwapTaskId?: string;
}

export interface PtbSpotAggregatorSwapLeg {
  kind: 'spot_aggregator_swap';
  taskId: string;
  fromAsset: string;
  toAsset: string;
  amount: number | string;
  preferredProtocol?: SpotProtocolId;
  allowBlendedSplit?: boolean;
  slippageBps?: number;
  returnProceedsToVault?: boolean;
  transferOutputTo?: {
    recipientAddress: string;
    recipientSuinsName?: string;
    exactOutputAmount?: number;
    /** Exact base-unit output split (avoids float rounding on NEAR Intents / exact deposits). */
    exactOutputAmountBase?: string;
  };
}

export interface PtbYieldDepositLeg {
  kind: 'yield_deposit';
  taskId: string;
  protocol: 'steamm' | 'turbos' | 'momentum' | 'kriya' | 'flowx' | 'magma_ferra' | 'aftermath_lst';
  asset: string;
  amount: number | string;
}

export interface PtbPredictionBuyLeg {
  kind: 'prediction_buy_shares';
  taskId: string;
  marketId: string;
  packageId: string;
  outcomeIndex: number;
  amountSui: number | string;
  minSharesOut?: string;
}

/** Sui protocol hard limit: a single atomic Programmable Transaction Block (PTB) can chain up to 1,024 Move commands. */
export const MAX_SUI_PTB_COMMANDS = 1024;

export function getPtbCommandCount(tx: Transaction): number {
  try {
    const data: any = tx.getData?.();
    return Array.isArray(data?.commands) ? data.commands.length : 0;
  } catch {
    return 0;
  }
}

export interface PtbNftMintLeg {
  kind: 'nft_mint';
  taskId: string;
  collectionRef: string;
  name?: string;
  description?: string;
  tier?: string;
  quantity?: number;
  recipientAddress?: string;
  imageUrl?: string;
  projectUrl?: string;
  lockInKiosk?: boolean;
}

export interface PtbNftTransferLeg {
  kind: 'nft_transfer';
  taskId: string;
  nftRef: string;
  recipientAddress: string;
  recipientSuinsName?: string;
}

export interface PtbNftBurnLeg {
  kind: 'nft_burn';
  taskId: string;
  nftRef: string;
}

export interface PtbNftListKioskLeg {
  kind: 'nft_list_kiosk';
  taskId: string;
  nftRef: string;
  priceSui: number;
}

export interface PtbAutopilotSessionBootLeg {
  kind: 'autopilot_session_boot';
  taskId: string;
  /** Asset symbol or Move coinType to ring-fence from IIdentityV2 (e.g. 'USDC', 'SUI'). */
  asset: string;
  /** Human-readable positive amount to deposit into the closed-loop TradingSessionVault. */
  amount: number | string;
  riskTier?: 'CONSERVATIVE' | 'MODERATE' | 'AGGRESSIVE';
  /** Published `autopilot_protocol` package ID (defaults to `process.env.AUTOPILOT_PACKAGE_ID`). */
  packageId?: string;
  /** Seal-gated Railway keeper address (defaults to `process.env.AUTOPILOT_KEEPER_ADDRESS` or Gas Station). */
  keeperAddress?: string;
  /** Passkey owner address for sovereign kill switch (defaults to agent.owner_address / caller.address). */
  ownerAddress?: string;
  /** Whitelisted Move coin types permitted for closed-loop strategy swaps. */
  allowedAssetTypes?: string[];
  /** Max slippage in bps (default 100 = 1.00%). */
  maxSlippageBps?: number;
  /** Max 24h drawdown in bps (defaults to 300/500/800 by riskTier). */
  maxDailyDrawdownBps?: number;
  /** Session duration in hours (default 168 = 7 days) unless `expiresAtMs` is provided. */
  durationHours?: number;
  expiresAtMs?: number;
}

export type PtbLegSpec =
  | PtbTransferLeg
  | PtbDeepBookSwapLeg
  | PtbDeepBookLimitOrderLeg
  | PtbSpotAggregatorSwapLeg
  | PtbYieldDepositLeg
  | PtbPredictionBuyLeg
  | PtbNftMintLeg
  | PtbNftTransferLeg
  | PtbNftBurnLeg
  | PtbNftListKioskLeg
  | PtbAutopilotSessionBootLeg;

export interface PtbClientLegProof {
  legIndex: number;
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}

export type FusibilityFailureReason =
  | 'SINGLE_LEG'
  | 'UNSUPPORTED_LEG'
  | 'SEQUENTIAL_SAGA_REQUIRED'
  | 'UNKNOWN_AMOUNT'
  | 'UNRESOLVED_RECIPIENT';

export type FusibilityResult =
  | {
      fusible: true;
      legs: PtbLegSpec[];
      reason: string;
    }
  | {
      fusible: false;
      reason: FusibilityFailureReason;
      details: string;
    };

export interface DryRunResult {
  ok: boolean;
  error?: string;
  raw?: unknown;
}

export interface AtomicPtbDeps {
  assembleWithClientProof?: typeof assembleIWalletZkWithdrawalWithClientProof;
  buildServerWithdrawal?: typeof buildIWalletZkWithdrawalInTx;
  appendTransfer?: typeof appendTransferFragment;
  appendSwap?: typeof appendDeepBookSwapFragment;
  appendLimitOrder?: typeof appendDeepBookLimitOrderFragment;
  appendUnstage?: typeof appendUnstageToVaultAddress;
  appendNftLeg?: (
    tx: Transaction,
    user: AuthUser,
    leg: any
  ) => Promise<{
    summary: string;
    identityId: string;
    onConfirmed: (
      digest: string,
      createdObjects: Array<{ objectId: string; objectType: string }>
    ) => Promise<void>;
  }>;
  attachTraceLink?: typeof attachIWalletTraceLink;
  resolveSwapRoute?: typeof resolveDeepBookSwapRoute;
  getSwapQuote?: typeof getDeepBookQuote;
  resolveSwapMarketParams?: typeof resolveDeepBookSwapMarketParams;
  resolveLimitOrderPlan?: typeof resolveDeepBookLimitOrderPlan;
  spotRouter?: Pick<typeof spotProtocolRouterSingleton, 'getBestSwapQuote' | 'appendSpotSwapToTx'>;
  simulateTransaction?: (tx: Transaction, senderAddress: string) => Promise<DryRunResult>;
  sponsorAndSign?: typeof sponsorAndSignTransaction;
  waitForTransaction?: (result: any) => Promise<unknown>;
  recordTransaction?: typeof recordVaultTransaction;
  prepareWithdrawalIntent?: typeof prepareIWalletZkWithdrawalIntent;
  resolveAgent?: typeof resolveIWalletAgent;
  lookupNft?: typeof getPlatformNftByIdOrName;
  tryLoopbackProof?: typeof requestProofFromLoopbackMachineSigner;
  withVaultLock?: typeof withVaultMutationLock;
}

export interface AssembleAtomicPtbResult {
  identityId: string;
  agentName: string;
  legSummaries: string[];
  withdrawnCount: number;
  unstagedCoinTypes: string[];
  reservedSuiMist: bigint;
  vaultSuiBalanceMist?: bigint;
  deferredSuiUnstage?: {
    identityId: string;
    coinType: string;
    bagKey: string;
    packageId?: string;
  };
  ptbCommandCount: number;
  ptbMaxCommands: number;
  finalTx?: Transaction;
  postConfirmCallbacks: Array<
    (digest: string, createdObjects: Array<{ objectId: string; objectType: string }>) => Promise<void>
  >;
}

export interface PreparedPtbBundleResult {
  status: 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE';
  custodyMode: 'user-machine';
  pendingZkBundle: SignedPendingZkBundle;
  /** Drop-in `PendingZkIntentClient`-compatible entry for existing Studio & Live Voice plumbing. */
  pendingZkIntentCompat: Record<string, any>;
  message: string;
}

export interface AtomicPtbExecutionResult {
  status: 'CONFIRMED';
  digest: string;
  suiscanUrl: string;
  identityId: string;
  agentName: string;
  legs: PtbLegSpec[];
  legsSummary: string[];
  summary: string;
  dryRunChecked: boolean;
  ptbCommandCount: number;
  ptbMaxCommands: number;
}

const SUI_ADDRESS_RE = /^0x[0-9a-fA-F]{64}$/;
const DYNAMIC_PROCEEDS_HINT_RE =
  /\b(?:proceeds|output|result|rest|remainder|everything|all\s+of\s+it|whatever\s+(?:i|we)\s+get|the\s+swapped)\b/i;

function parsePositiveAmount(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || /^(all|max|rest|proceeds|output|remainder)$/i.test(trimmed)) return null;
    const n = Number(trimmed);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function normalizeSymbol(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^\$/, '')
    .toUpperCase();
}

function isTransferCapability(task: PlannedTaskSpec): boolean {
  const cap = task.capability.toLowerCase();
  return (
    task.specialist === 'wallet' &&
    (cap === 'send_asset' || cap === 'transfer' || cap === 'transfer_coin')
  );
}

function isSwapCapability(task: PlannedTaskSpec): boolean {
  const cap = task.capability.toLowerCase();
  return (
    (task.specialist === 'wallet' && cap === 'swap') ||
    (task.specialist === 'deepbook' &&
      (cap === 'swap' || cap === 'swap_on_deepbook' || cap === 'spot_swap' || cap === 'execute_spot_swap')) ||
    (task.specialist === 'cetus' && (cap === 'cetus_swap' || cap === 'swap_on_cetus')) ||
    (task.specialist === 'aftermath' && (cap === 'aftermath_swap' || cap === 'swap_on_aftermath')) ||
    (task.specialist === 'sevenk' && (cap === 'sevenk_swap' || cap === 'swap_on_7k')) ||
    (task.specialist === 'bluefin' && (cap === 'bluefin_swap' || cap === 'swap_on_bluefin'))
  );
}

function isLimitOrderCapability(task: PlannedTaskSpec): boolean {
  const cap = task.capability.toLowerCase();
  return (
    task.specialist === 'deepbook' &&
    (cap === 'place_limit_order' || cap === 'place_deepbook_limit_order' || cap === 'limit_order')
  );
}

function isPredictionBuyCapability(task: PlannedTaskSpec): boolean {
  const cap = task.capability.toLowerCase();
  return task.specialist === 'prediction' && (cap === 'buy_outcome_shares' || cap === 'buy_shares');
}

function isNftMintCapability(task: PlannedTaskSpec): boolean {
  return task.specialist === 'nft' && task.capability.toLowerCase() === 'mint_nft';
}

function isNftTransferCapability(task: PlannedTaskSpec): boolean {
  return task.specialist === 'nft' && task.capability.toLowerCase() === 'transfer_nft';
}

function isNftBurnCapability(task: PlannedTaskSpec): boolean {
  return task.specialist === 'nft' && task.capability.toLowerCase() === 'burn_nft';
}

function isNftListKioskCapability(task: PlannedTaskSpec): boolean {
  return task.specialist === 'nft' && task.capability.toLowerCase() === 'list_nft_in_kiosk';
}

/**
 * Returns true if this planned task is an on-chain mutation eligible to participate in an atomic
 * multi-leg Sui PTB (including transfers, DeepBook swaps/limit orders, prediction bets, and NFT ops).
 */
export function isFusibleOnChainTask(task: PlannedTaskSpec): boolean {
  return (
    task.kind === 'commit' ||
    isTransferCapability(task) ||
    isSwapCapability(task) ||
    isLimitOrderCapability(task) ||
    isPredictionBuyCapability(task) ||
    isNftMintCapability(task) ||
    isNftTransferCapability(task) ||
    isNftBurnCapability(task) ||
    isNftListKioskCapability(task)
  );
}

function resolveKnownRecipientFromTask(
  task: PlannedTaskSpec,
  blackboard?: OrchestratorBlackboard
): { address: string; suinsName?: string } | null {
  const inputs = task.inputs || {};
  const directAddr = String(inputs.recipientAddress || inputs.recipient || inputs.to || '').trim();
  const suins =
    typeof inputs.recipientSuinsName === 'string' && inputs.recipientSuinsName.trim()
      ? inputs.recipientSuinsName.trim()
      : undefined;

  if (SUI_ADDRESS_RE.test(directAddr)) {
    return { address: directAddr, suinsName: suins };
  }

  // Look up resolved recipient from blackboard if an identity task already ran
  if (blackboard) {
    if (directAddr) {
      const matched = blackboard.hasVerifiedRecipient(directAddr);
      if (matched && SUI_ADDRESS_RE.test(matched.value)) {
        return {
          address: matched.value,
          suinsName: suins || matched.domain || undefined,
        };
      }
    }
    const recipients = blackboard.getEntities('recipient');
    const resolved = recipients.find(
      (e) =>
        e.verified &&
        SUI_ADDRESS_RE.test(e.value) &&
        (!directAddr ||
          e.label.toLowerCase() === directAddr.toLowerCase() ||
          (e.domain && e.domain.toLowerCase() === directAddr.toLowerCase()))
    );
    if (resolved) {
      return {
        address: resolved.value,
        suinsName: suins || resolved.domain || undefined,
      };
    }
  }
  return null;
}

/**
 * Evaluates whether a set of commit tasks can be safely fused into a single atomic Sui PTB.
 *
 * Safe-by-construction fusion rules:
 * - Requires >= 2 supported commit legs (`transfer`, `deepbook_swap`, `deepbook_limit_order`).
 * - Every leg's amount must be known up front.
 * - External transfer depending on a prior swap's proceeds -> `SEQUENTIAL_SAGA_REQUIRED`
 *   (requires its own policy-checked ZK withdrawal binding the exact realized amount; no Move change).
 * - Multi-send, independent swap + send, swap + limit order (optionally consuming swap output in-tx) -> fusible.
 */
export function checkTasksFusibility(
  tasks: readonly PlannedTaskSpec[],
  blackboard?: OrchestratorBlackboard
): FusibilityResult {
  const commitTasks = tasks.filter((t) => isFusibleOnChainTask(t));
  if (commitTasks.length < 2) {
    return {
      fusible: false,
      reason: 'SINGLE_LEG',
      details: 'Atomic PTB fusion applies only when at least 2 on-chain legs are present.',
    };
  }

  const swapTaskMap = new Map<string, { fromAsset: string; toAsset: string }>();
  const legs: PtbLegSpec[] = [];

  for (const task of commitTasks) {
    const inputs = task.inputs || {};

    if (isSwapCapability(task)) {
      const fromAsset = normalizeSymbol(inputs.fromAsset || inputs.from || inputs.asset);
      const toAsset = normalizeSymbol(inputs.toAsset || inputs.to);
      const amount = parsePositiveAmount(inputs.amount);
      if (!fromAsset || !toAsset) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `Swap task "${task.id}" is missing fromAsset or toAsset.`,
        };
      }
      if (amount === null) {
        return {
          fusible: false,
          reason: 'UNKNOWN_AMOUNT',
          details: `Swap task "${task.id}" requires a known positive upfront amount for atomic fusion.`,
        };
      }

      const rawPref = String(inputs.preferredVenue || inputs.preferredProtocol || '')
        .trim()
        .toLowerCase();
      const explicitSpotProtocol: SpotProtocolId | undefined =
        task.specialist === 'cetus' || rawPref === 'cetus' || rawPref === 'cetus_aggregator'
          ? 'cetus_aggregator'
          : task.specialist === 'aftermath' || rawPref === 'aftermath' || rawPref === 'aftermath_router'
            ? 'aftermath_router'
            : task.specialist === 'sevenk' || rawPref === '7k' || rawPref === 'sevenk' || rawPref === 'sevenk_aggregator'
              ? 'sevenk_aggregator'
              : task.specialist === 'bluefin' || rawPref === 'bluefin' || rawPref === 'bluefin_spot'
                ? 'bluefin_spot'
                : rawPref === 'blended'
                  ? 'blended'
                  : undefined;

      let deepBookSupported = false;
      if (!explicitSpotProtocol) {
        try {
          resolveDeepBookSwapRoute({
            fromAsset,
            toAsset,
            poolKey: typeof inputs.poolKey === 'string' ? inputs.poolKey : undefined,
          });
          deepBookSupported = true;
        } catch {
          deepBookSupported = false;
        }
      }

      const isDollarCurveToken =
        String(inputs.fromAsset || inputs.from || '').trim().startsWith('$') ||
        String(inputs.toAsset || inputs.to || '').trim().startsWith('$');
      if (!deepBookSupported && isDollarCurveToken) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `Swap pair ${fromAsset} -> ${toAsset} is a Launchpad bonding-curve swap and runs via venue adapter.`,
        };
      }

      swapTaskMap.set(task.id, { fromAsset, toAsset });
      if (deepBookSupported) {
        legs.push({
          kind: 'deepbook_swap',
          taskId: task.id,
          fromAsset,
          toAsset,
          amount,
          ...(typeof inputs.poolKey === 'string' && inputs.poolKey.trim()
            ? { poolKey: inputs.poolKey.trim() }
            : {}),
          ...(typeof inputs.slippageBps === 'number' ? { slippageBps: inputs.slippageBps } : {}),
          ...(typeof inputs.payWithDeep === 'boolean' ? { payWithDeep: inputs.payWithDeep } : {}),
          returnProceedsToVault: true,
        });
      } else {
        legs.push({
          kind: 'spot_aggregator_swap',
          taskId: task.id,
          fromAsset,
          toAsset,
          amount,
          ...(explicitSpotProtocol ? { preferredProtocol: explicitSpotProtocol } : {}),
          ...(typeof inputs.slippageBps === 'number' ? { slippageBps: inputs.slippageBps } : {}),
          allowBlendedSplit: !explicitSpotProtocol || explicitSpotProtocol === 'blended',
          returnProceedsToVault: true,
        });
      }
      continue;
    }

    if (isTransferCapability(task)) {
      const asset = normalizeSymbol(inputs.asset || inputs.coin || 'SUI');
      const amount = parsePositiveAmount(inputs.amount);
      const rawBase =
        typeof inputs.amountInBaseUnits === 'string' && /^\d+$/.test(inputs.amountInBaseUnits)
          ? inputs.amountInBaseUnits
          : undefined;
      const dependsOnSwapId = (task.dependsOn || []).find((depId) => swapTaskMap.has(depId));
      const priorSwapOut = dependsOnSwapId ? swapTaskMap.get(dependsOnSwapId)?.toAsset : undefined;
      const matchesSwapOut =
        Boolean(priorSwapOut) &&
        (priorSwapOut === asset ||
          (priorSwapOut === 'USDC' && asset === 'DBUSDC') ||
          (priorSwapOut === 'DBUSDC' && asset === 'USDC'));

      // Atomic Swap -> Direct Recipient Delivery in ONE single Sui PTB signed ONCE:
      // When a transfer depends on a prior swap producing the same asset, fold it
      // directly onto the swap leg (`transferOutputTo`), binding the swap's ZK withdrawal
      // recipient to `resolvedRec.address` so Move Policy enforces both spending cap & allowlist!
      if (dependsOnSwapId && matchesSwapOut) {
        const resolvedRec = resolveKnownRecipientFromTask(task, blackboard);
        if (!resolvedRec) {
          return {
            fusible: false,
            reason: 'UNRESOLVED_RECIPIENT',
            details: `Transfer task "${task.id}" recipient must be resolved to a 0x Sui address before atomic Swap->Send PTB assembly.`,
          };
        }
        const swapLeg = legs.find(
          (l): l is PtbDeepBookSwapLeg | PtbSpotAggregatorSwapLeg =>
            (l.kind === 'deepbook_swap' || l.kind === 'spot_aggregator_swap') &&
            l.taskId === dependsOnSwapId
        );
        if (swapLeg && !swapLeg.transferOutputTo) {
          const sendAllProceeds =
            inputs.usesPriorSwapProceeds === true ||
            inputs.fromSwapProceeds === true ||
            amount === null ||
            String(inputs.amount || '').toLowerCase() === 'all';
          swapLeg.returnProceedsToVault = false;
          swapLeg.transferOutputTo = {
            recipientAddress: resolvedRec.address,
            ...(resolvedRec.suinsName ? { recipientSuinsName: resolvedRec.suinsName } : {}),
            ...(!sendAllProceeds && amount !== null ? { exactOutputAmount: amount } : {}),
          };
          continue;
        }
      }

      if (amount === null && !rawBase) {
        return {
          fusible: false,
          reason: 'UNKNOWN_AMOUNT',
          details: `Transfer task "${task.id}" has no known upfront amount.`,
        };
      }

      const resolvedRec = resolveKnownRecipientFromTask(task, blackboard);
      if (!resolvedRec) {
        return {
          fusible: false,
          reason: 'UNRESOLVED_RECIPIENT',
          details: `Transfer task "${task.id}" recipient must be resolved to a 0x Sui address before atomic PTB assembly.`,
        };
      }

      legs.push({
        kind: 'transfer',
        taskId: task.id,
        asset,
        ...(amount !== null ? { amount } : {}),
        ...(rawBase ? { amountInBaseUnits: rawBase } : {}),
        recipientAddress: resolvedRec.address,
        ...(resolvedRec.suinsName ? { recipientSuinsName: resolvedRec.suinsName } : {}),
        autoAllowlist: true,
      });
      continue;
    }

    if (isLimitOrderCapability(task)) {
      const sideRaw = String(inputs.side || '').toUpperCase();
      const side: 'BUY' | 'SELL' = sideRaw === 'SELL' ? 'SELL' : 'BUY';
      const price = parsePositiveAmount(inputs.price);
      const quantity = parsePositiveAmount(inputs.quantity ?? inputs.amount);
      if (price === null || quantity === null) {
        return {
          fusible: false,
          reason: 'UNKNOWN_AMOUNT',
          details: `Limit order task "${task.id}" requires known positive price and quantity.`,
        };
      }

      const dependsOnSwapId = (task.dependsOn || []).find((depId) => swapTaskMap.has(depId));
      let fundFromPriorSwapTaskId: string | undefined;
      if (dependsOnSwapId) {
        const swapLeg = legs.find(
          (l): l is PtbDeepBookSwapLeg => l.kind === 'deepbook_swap' && l.taskId === dependsOnSwapId
        );
        if (swapLeg) {
          // Swap proceeds can flow directly into the vault's BalanceManager for the limit order in one atomic PTB!
          swapLeg.returnProceedsToVault = false;
          fundFromPriorSwapTaskId = dependsOnSwapId;
        }
      }

      legs.push({
        kind: 'deepbook_limit_order',
        taskId: task.id,
        ...(typeof inputs.poolKey === 'string' && inputs.poolKey.trim()
          ? { poolKey: inputs.poolKey.trim() }
          : {}),
        ...(typeof inputs.baseAsset === 'string' && inputs.baseAsset.trim()
          ? { baseAsset: inputs.baseAsset.trim() }
          : {}),
        ...(typeof inputs.quoteAsset === 'string' && inputs.quoteAsset.trim()
          ? { quoteAsset: inputs.quoteAsset.trim() }
          : {}),
        side,
        price,
        quantity,
        ...(typeof inputs.orderType === 'string' ? { orderType: inputs.orderType } : {}),
        ...(typeof inputs.expirationMs === 'number' ? { expirationMs: inputs.expirationMs } : {}),
        ...(typeof inputs.payWithDeep === 'boolean' ? { payWithDeep: inputs.payWithDeep } : {}),
        ...(fundFromPriorSwapTaskId ? { fundFromPriorSwapTaskId } : {}),
      });
      continue;
    }

    if (isPredictionBuyCapability(task)) {
      const marketId = String(inputs.marketId || '').trim();
      const packageId = String(
        inputs.packageId ||
          getSuiPredictionPackageId() ||
          process.env.PREDICTION_PACKAGE_ID ||
          ''
      ).trim();
      const outcomeIndex = Number(inputs.outcomeIndex);
      const amountSui = parsePositiveAmount(inputs.amountSui ?? inputs.amount);
      if (
        !SUI_ADDRESS_RE.test(marketId) ||
        !SUI_ADDRESS_RE.test(packageId) ||
        !Number.isInteger(outcomeIndex) ||
        outcomeIndex < 0 ||
        amountSui === null
      ) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `Prediction task "${task.id}" requires resolved marketId, packageId, outcomeIndex, and positive amountSui for atomic PTB fusion.`,
        };
      }
      legs.push({
        kind: 'prediction_buy_shares',
        taskId: task.id,
        marketId,
        packageId,
        outcomeIndex,
        amountSui,
        ...(inputs.minSharesOut ? { minSharesOut: String(inputs.minSharesOut) } : {}),
      });
      continue;
    }

    if (isNftMintCapability(task)) {
      const collectionRef = String(inputs.collectionRef || '').trim();
      if (!collectionRef) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `NFT mint task "${task.id}" requires collectionRef for atomic PTB fusion.`,
        };
      }
      const rawRec = String(inputs.recipientAddress || inputs.recipient || '').trim();
      let resolvedRecAddr: string | undefined;
      if (rawRec) {
        const rec = resolveKnownRecipientFromTask(task, blackboard);
        if (!rec) {
          return {
            fusible: false,
            reason: 'UNRESOLVED_RECIPIENT',
            details: `NFT mint task "${task.id}" recipient "${rawRec}" must be resolved to a 0x Sui address before atomic PTB assembly.`,
          };
        }
        resolvedRecAddr = rec.address;
      }
      const qtyRaw = Number(inputs.quantity ?? 1);
      const quantity = Number.isFinite(qtyRaw) && qtyRaw >= 1 ? Math.min(10, Math.floor(qtyRaw)) : 1;
      legs.push({
        kind: 'nft_mint',
        taskId: task.id,
        collectionRef,
        ...(typeof inputs.name === 'string' && inputs.name.trim() ? { name: inputs.name.trim() } : {}),
        ...(typeof inputs.description === 'string' && inputs.description.trim()
          ? { description: inputs.description.trim() }
          : {}),
        ...(typeof inputs.tier === 'string' && inputs.tier.trim() ? { tier: inputs.tier.trim() } : {}),
        quantity,
        ...(resolvedRecAddr ? { recipientAddress: resolvedRecAddr } : {}),
        ...(typeof inputs.imageUrl === 'string' && inputs.imageUrl.trim()
          ? { imageUrl: inputs.imageUrl.trim() }
          : typeof inputs.url === 'string' && inputs.url.trim()
            ? { imageUrl: inputs.url.trim() }
            : {}),
        ...(typeof inputs.projectUrl === 'string' && inputs.projectUrl.trim()
          ? { projectUrl: inputs.projectUrl.trim() }
          : {}),
        ...(typeof inputs.lockInKiosk === 'boolean' ? { lockInKiosk: inputs.lockInKiosk } : {}),
      });
      continue;
    }

    if (isNftTransferCapability(task)) {
      const nftRef = String(inputs.nftRef || inputs.nftId || '').trim();
      if (!nftRef) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `NFT transfer task "${task.id}" requires nftRef for atomic PTB fusion.`,
        };
      }
      const rec = resolveKnownRecipientFromTask(task, blackboard);
      if (!rec) {
        return {
          fusible: false,
          reason: 'UNRESOLVED_RECIPIENT',
          details: `NFT transfer task "${task.id}" recipient must be resolved to a 0x Sui address before atomic PTB assembly.`,
        };
      }
      legs.push({
        kind: 'nft_transfer',
        taskId: task.id,
        nftRef,
        recipientAddress: rec.address,
        ...(rec.suinsName ? { recipientSuinsName: rec.suinsName } : {}),
      });
      continue;
    }

    if (isNftBurnCapability(task)) {
      const nftRef = String(inputs.nftRef || inputs.nftId || '').trim();
      if (!nftRef) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `NFT burn task "${task.id}" requires nftRef for atomic PTB fusion.`,
        };
      }
      legs.push({
        kind: 'nft_burn',
        taskId: task.id,
        nftRef,
      });
      continue;
    }

    if (isNftListKioskCapability(task)) {
      const nftRef = String(inputs.nftRef || inputs.nftId || '').trim();
      const priceSui = parsePositiveAmount(inputs.priceSui ?? inputs.price);
      if (!nftRef || priceSui === null) {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `NFT Kiosk list task "${task.id}" requires nftRef and positive priceSui for atomic PTB fusion.`,
        };
      }
      legs.push({
        kind: 'nft_list_kiosk',
        taskId: task.id,
        nftRef,
        priceSui,
      });
      continue;
    }

    return {
      fusible: false,
      reason: 'UNSUPPORTED_LEG',
      details: `Task "${task.id}" (${task.specialist}.${task.capability}) is not supported for atomic PTB fusion.`,
    };
  }

  const effectiveActionCount = countEffectivePtbActions(legs);
  return {
    fusible: true,
    legs,
    reason: `Fused ${effectiveActionCount} actions across ${legs.length} leg${legs.length === 1 ? '' : 's'} into 1 atomic Sui PTB (up to ${MAX_SUI_PTB_COMMANDS} Move calls).`,
  };
}

function isSuiCoinType(coinType: string): boolean {
  const lower = String(coinType || '').trim().toLowerCase();
  return lower === 'sui' || /^0x0*2::sui::sui$/.test(lower);
}

function canonicalizeMoveCoinKey(raw: string): string {
  const clean = String(raw || '').trim();
  const parts = clean.split('::');
  if (parts.length === 3 && parts[0]) {
    const addrNoPrefix = normalizeSuiAddress(parts[0]).replace(/^0x/i, '');
    return `${addrNoPrefix}::${parts[1]}::${parts[2]}`;
  }
  return clean.replace(/^0x/i, '');
}

/**
 * Counts logical user actions inside a PTB leg list. A `deepbook_swap` with `transferOutputTo`
 * fuses two actions (Swap + Send Proceeds), and `autopilot_session_boot` fuses vault withdrawal +
 * closed-loop `TradingSessionVault` creation & funding into one atomic PTB.
 */
export function countEffectivePtbActions(legs: readonly PtbLegSpec[]): number {
  let count = 0;
  for (const leg of legs) {
    count +=
      (leg.kind === 'deepbook_swap' && leg.transferOutputTo) ||
      leg.kind === 'autopilot_session_boot'
        ? 2
        : 1;
  }
  return count;
}

export function describePtbLeg(leg: PtbLegSpec): string {
  if (leg.kind === 'transfer') {
    const dest =
      leg.recipientSuinsName ||
      `${leg.recipientAddress.slice(0, 6)}…${leg.recipientAddress.slice(-4)}`;
    const amt = leg.amount !== undefined ? `${leg.amount} ${leg.asset}` : `${leg.asset}`;
    return `Send ${amt} to ${dest}`;
  }
  if (leg.kind === 'deepbook_swap') {
    if (leg.transferOutputTo) {
      const dest =
        leg.transferOutputTo.recipientSuinsName ||
        `${leg.transferOutputTo.recipientAddress.slice(0, 6)}…${leg.transferOutputTo.recipientAddress.slice(-4)}`;
      const sendNote =
        leg.transferOutputTo.exactOutputAmount !== undefined
          ? `send ${leg.transferOutputTo.exactOutputAmount} ${leg.toAsset}`
          : `send ${leg.toAsset} proceeds`;
      return `Swap ${leg.amount} ${leg.fromAsset} → ${leg.toAsset} & ${sendNote} to ${dest}`;
    }
    return `Swap ${leg.amount} ${leg.fromAsset} → ${leg.toAsset} on DeepBook`;
  }
  if (leg.kind === 'spot_aggregator_swap') {
    if (leg.transferOutputTo) {
      const dest =
        leg.transferOutputTo.recipientSuinsName ||
        `${leg.transferOutputTo.recipientAddress.slice(0, 6)}…${leg.transferOutputTo.recipientAddress.slice(-4)}`;
      return `Swap ${leg.amount} ${leg.fromAsset} → ${leg.toAsset} (${leg.preferredProtocol || 'best blended route'}) & send to ${dest}`;
    }
    return `Swap ${leg.amount} ${leg.fromAsset} → ${leg.toAsset} (${leg.preferredProtocol || 'best blended route'})`;
  }
  if (leg.kind === 'yield_deposit') {
    return `Deposit ${leg.amount} ${leg.asset} into ${leg.protocol}`;
  }
  if (leg.kind === 'prediction_buy_shares') {
    return `Bet ${leg.amountSui} SUI on outcome #${leg.outcomeIndex} (${leg.marketId.slice(0, 8)}…)`;
  }
  if (leg.kind === 'nft_mint') {
    const qtyPrefix = leg.quantity && leg.quantity > 1 ? `${leg.quantity}x ` : '';
    return `Mint ${qtyPrefix}${leg.name || 'NFT'} from ${leg.collectionRef}`;
  }
  if (leg.kind === 'nft_transfer') {
    const dest =
      leg.recipientSuinsName ||
      `${leg.recipientAddress.slice(0, 6)}…${leg.recipientAddress.slice(-4)}`;
    return `Transfer NFT ${leg.nftRef} to ${dest}`;
  }
  if (leg.kind === 'nft_burn') {
    return `Burn NFT ${leg.nftRef}`;
  }
  if (leg.kind === 'nft_list_kiosk') {
    return `List NFT ${leg.nftRef} in Kiosk for ${leg.priceSui} SUI`;
  }
  if (leg.kind === 'autopilot_session_boot') {
    const tier = leg.riskTier || 'MODERATE';
    return `Boot ${tier} Autopilot session with ${leg.amount} ${leg.asset}`;
  }
  const market = leg.poolKey || `${leg.baseAsset || ''}/${leg.quoteAsset || ''}`.replace(/^\/|\/$/g, '');
  return `Place ${leg.side} limit order (${leg.quantity} @ ${leg.price}${market ? ` on ${market}` : ''})`;
}

/**
 * Dry-runs an assembled atomic PTB via Sui `simulateTransaction` before signing/broadcasting.
 */
export async function dryRunAtomicPtb(
  tx: Transaction,
  senderAddress: string = gasStationAddress,
  deps?: Pick<AtomicPtbDeps, 'simulateTransaction'>
): Promise<DryRunResult> {
  if (deps?.simulateTransaction) {
    return deps.simulateTransaction(tx, senderAddress);
  }
  try {
    tx.setSender(senderAddress);
    const sim: any = await gasStationClient.simulateTransaction({
      transaction: tx,
      include: { effects: true },
    });
    if (sim?.$kind === 'FailedTransaction' || sim?.FailedTransaction) {
      const errMsg =
        sim?.FailedTransaction?.status?.error?.message ||
        sim?.effects?.status?.error ||
        'Dry-run simulation failed.';
      return { ok: false, error: String(errMsg), raw: sim };
    }
    const statusObj = sim?.Transaction?.effects?.status || sim?.effects?.status;
    if (statusObj && statusObj.status && statusObj.status !== 'success') {
      return {
        ok: false,
        error: String(statusObj.error || 'Dry-run simulation did not succeed.'),
        raw: sim,
      };
    }
    return { ok: true, raw: sim };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Assembles multiple cross-agent legs into ONE single Sui `Transaction` (atomic PTB):
 * - Performs 1 ZK withdrawal (`withdraw_with_proof_v2`) per distinct vault withdrawal leg.
 * - Stages incoming `Receiving<Coin<T>>` at most ONCE per coinType (preventing double-receive aborts).
 * - Appends each leg's composable fragment in order (`transfer`, `deepbook_swap`, `deepbook_limit_order`).
 * - Feeds in-tx swap output coins directly into dependent DeepBook limit order fragments when configured.
 * - Unstages leftover change back to `AddressOwner(identityId)` once per coinType.
 * - Appends a single `link_transaction_v2` trace link at the end.
 */
export async function assembleAtomicPtb(
  tx: Transaction,
  params: {
    legs: readonly PtbLegSpec[];
    clientProofs?: readonly PtbClientLegProof[];
    agentName?: string;
    deferSuiUnstageForGasReimbursement?: boolean;
    deps?: AtomicPtbDeps;
  }
): Promise<AssembleAtomicPtbResult> {
  const deps = params.deps || {};
  const assembleWithProof = deps.assembleWithClientProof ?? assembleIWalletZkWithdrawalWithClientProof;
  const buildWithdrawal = deps.buildServerWithdrawal ?? buildIWalletZkWithdrawalInTx;
  const appendTransfer = deps.appendTransfer ?? appendTransferFragment;
  const appendSwap = deps.appendSwap ?? appendDeepBookSwapFragment;
  const appendLimitOrder = deps.appendLimitOrder ?? appendDeepBookLimitOrderFragment;
  const appendUnstage = deps.appendUnstage ?? appendUnstageToVaultAddress;
  const appendNftLeg =
    deps.appendNftLeg ??
    ((t: Transaction, u: AuthUser, l: any) => nftKioskServiceSingleton.appendComposableNftLegToTx(t, u, l));
  const attachTrace = deps.attachTraceLink ?? attachIWalletTraceLink;
  const resolveSwapRoute = deps.resolveSwapRoute ?? resolveDeepBookSwapRoute;
  const getSwapQuote = deps.getSwapQuote ?? getDeepBookQuote;
  const resolveSwapMarket = deps.resolveSwapMarketParams ?? resolveDeepBookSwapMarketParams;
  const resolveLimitPlan = deps.resolveLimitOrderPlan ?? resolveDeepBookLimitOrderPlan;
  const spotRouter = deps.spotRouter ?? spotProtocolRouterSingleton;

  let activeTx = tx;

  const proofsByLegIndex = new Map<number, PtbClientLegProof>();
  for (const p of params.clientProofs || []) {
    proofsByLegIndex.set(p.legIndex, p);
  }

  const stagedCoinTypes = new Set<string>();
  const deferredUnstages = new Map<
    string,
    { identityId: string; coinType: string; bagKey: string; packageId?: string }
  >();
  const swapOutputCoins = new Map<
    string,
    { coin?: ReturnType<Transaction['moveCall']>[number]; coinType?: string }
  >();
  const postConfirmCallbacks: Array<
    (digest: string, createdObjects: Array<{ objectId: string; objectType: string }>) => Promise<void>
  > = [];

  const legSummaries: string[] = [];
  let identityId = '';
  let agentName = params.agentName || '';
  let withdrawnCount = 0;
  let reservedSuiMist = 0n;

  // Shared per-bundle RPC snapshot so N-leg bundles (e.g. bulk payouts) fetch vault portfolio,
  // staged Bag entries, coin policies, and V8 trusted-recipient flags in 1 parallel wave instead of N serial loops.
  const usingRealWithdrawalAssembly =
    !deps.assembleWithClientProof && !deps.buildServerWithdrawal;
  const execPrefetch: ZkWithdrawalPrefetchContext | undefined = usingRealWithdrawalAssembly
    ? createZkWithdrawalPrefetchContext()
    : undefined;
  if (execPrefetch) {
    const assetsToWarm: string[] = [];
    const recipientsToWarm: string[] = [];
    for (const leg of params.legs) {
      if (leg.kind === 'transfer') {
        if (leg.asset) assetsToWarm.push(leg.asset);
        if (leg.recipientAddress) recipientsToWarm.push(leg.recipientAddress);
      } else if (leg.kind === 'autopilot_session_boot') {
        if (leg.asset) assetsToWarm.push(leg.asset);
      } else if (leg.kind === 'prediction_buy_shares') {
        assetsToWarm.push('SUI');
        if (leg.marketId) recipientsToWarm.push(leg.marketId);
      }
    }
    await prewarmZkWithdrawalPrefetchContext(execPrefetch, {
      agentName: agentName || undefined,
      assets: assetsToWarm,
      recipients: recipientsToWarm,
    }).catch(() => {});
  }

  const withdrawLeg = async (
    legIndex: number,
    req: {
      asset: string;
      amount?: number | string;
      amountInBaseUnits?: number | string | bigint;
      recipientAddress?: string;
      autoAllowlist?: boolean;
    }
  ) => {
    const coinTypeKeyHint = req.asset.toLowerCase();
    const skipStaging = stagedCoinTypes.has(coinTypeKeyHint);
    const clientProof = proofsByLegIndex.get(legIndex);

    const zkRes: any = clientProof
      ? await assembleWithProof(activeTx, {
          agentName: agentName || undefined,
          asset: req.asset,
          amount: req.amount,
          amountInBaseUnits: req.amountInBaseUnits,
          recipientAddress: req.recipientAddress,
          autoAllowlist: req.autoAllowlist,
          skipStaging,
          deferUnstage: true,
          ...(execPrefetch ? { prefetchedContext: execPrefetch } : {}),
          nonceHex: clientProof.nonceHex,
          proofBytesHex: clientProof.proofBytesHex,
          publicInputsBytesHex: clientProof.publicInputsBytesHex,
        })
      : await buildWithdrawal(activeTx, {
          agentName: agentName || undefined,
          asset: req.asset,
          amount: req.amount,
          amountInBaseUnits: req.amountInBaseUnits,
          recipientAddress: req.recipientAddress,
          autoAllowlist: req.autoAllowlist,
          skipStaging,
          deferUnstage: true,
          ...(execPrefetch ? { prefetchedContext: execPrefetch } : {}),
        });

    withdrawnCount += 1;
    identityId = zkRes.identityId || identityId;
    agentName = zkRes.agent?.name || agentName;
    const resolvedCoinType = String(zkRes.resolvedAsset?.coinType || req.asset);
    const resolvedBagKey = String(zkRes.resolvedBagKey || resolvedCoinType);
    if (
      isSuiCoinType(resolvedCoinType) &&
      zkRes.amountBase !== undefined &&
      zkRes.amountBase !== null
    ) {
      try {
        reservedSuiMist += BigInt(zkRes.amountBase);
      } catch {
        // Ignore non-bigint mocks
      }
    }
    stagedCoinTypes.add(coinTypeKeyHint);
    stagedCoinTypes.add(resolvedCoinType.toLowerCase());
    deferredUnstages.set(resolvedCoinType.toLowerCase(), {
      identityId: zkRes.identityId,
      coinType: resolvedCoinType,
      bagKey: resolvedBagKey,
      packageId: zkRes.packageId,
    });
    return zkRes;
  };

  for (let i = 0; i < params.legs.length; i += 1) {
    const leg = params.legs[i]!;
    legSummaries.push(describePtbLeg(leg));

    if (leg.kind === 'transfer') {
      const zkRes = await withdrawLeg(i, {
        asset: leg.asset,
        amount: leg.amount,
        amountInBaseUnits: leg.amountInBaseUnits,
        recipientAddress: leg.recipientAddress,
        autoAllowlist: leg.autoAllowlist ?? true,
      });
      if (leg.mergeSwapOutputTaskId) {
        const priorSwap = swapOutputCoins.get(leg.mergeSwapOutputTaskId);
        if (!priorSwap || !priorSwap.coin || !priorSwap.coinType) {
          throw new Error(
            `Atomic PTB transfer leg "${leg.taskId}" expected prior swap output "${leg.mergeSwapOutputTaskId}".`
          );
        }
        swapOutputCoins.delete(leg.mergeSwapOutputTaskId);
        const mergedCoin = priorSwap.coin;
        const mergedCoinType = priorSwap.coinType;
        activeTx.mergeCoins(mergedCoin, [zkRes.withdrawnCoin]);
        const exactTotalBase = leg.exactTotalAmountBase
          ? BigInt(leg.exactTotalAmountBase)
          : 0n;
        if (exactTotalBase > 0n) {
          const [payCoin] = activeTx.splitCoins(mergedCoin, [
            activeTx.pure.u64(exactTotalBase),
          ]);
          appendTransfer(activeTx, {
            withdrawnCoin: payCoin,
            recipientAddress: leg.recipientAddress,
          });
          appendReturnCoinToVaultAddress(
            activeTx,
            zkRes.identityId,
            mergedCoinType,
            mergedCoin,
            IWALLET_PACKAGE_ID
          );
        } else {
          appendTransfer(activeTx, {
            withdrawnCoin: mergedCoin,
            recipientAddress: leg.recipientAddress,
          });
        }
      } else {
        appendTransfer(activeTx, {
          withdrawnCoin: zkRes.withdrawnCoin,
          recipientAddress: leg.recipientAddress,
        });
      }
      continue;
    }

    if (leg.kind === 'deepbook_swap') {
      const route: DeepBookSwapRoute = resolveSwapRoute({
        fromAsset: leg.fromAsset,
        toAsset: leg.toAsset,
        poolKey: leg.poolKey,
      });
      let quote: DeepBookQuoteResult | null = null;
      let deepBookQuoteErr: unknown = null;
      try {
        quote = await getSwapQuote({
          fromAsset: route.fromCoin,
          toAsset: route.toCoin,
          amount: leg.amount,
          poolKey: route.poolKey,
          slippageBps: leg.slippageBps,
          payWithDeep: leg.payWithDeep,
        });
      } catch (err) {
        deepBookQuoteErr = err;
      }

      // If DeepBook pool is dry/unavailable and user did NOT lock a specific DeepBook poolKey,
      // fall back seamlessly to Spot Aggregator (Cetus / Aftermath / Blended) when executable!
      if ((!quote || quote.estimatedOutput <= 0) && !leg.poolKey && !deps.getSwapQuote) {
        const fallbackQuoted = await spotRouter
          .getBestSwapQuote({
            fromAsset: leg.fromAsset,
            toAsset: leg.toAsset,
            amount: leg.amount,
            slippageBps: leg.slippageBps,
            allowBlendedSplit: true,
          })
          .catch(() => null);
        const fallbackRoute =
          fallbackQuoted?.bestRoute?.executableOnActiveNetwork &&
          fallbackQuoted.bestRoute.protocol !== 'deepbook_v3'
            ? fallbackQuoted.bestRoute
            : fallbackQuoted?.bestExecutableRoute &&
                fallbackQuoted.bestExecutableRoute.protocol !== 'deepbook_v3'
              ? fallbackQuoted.bestExecutableRoute
              : null;
        if (fallbackQuoted && fallbackRoute) {
          const withdrawCoinType = toAggregatorCoinType(fallbackQuoted.fromToken.coinType);
          const returnCoinType = toAggregatorCoinType(fallbackQuoted.toToken.coinType);
          const amountBaseUnits = BigInt(fallbackRoute.inputAmountBase);
          const zkRes = await withdrawLeg(i, {
            asset: withdrawCoinType,
            amountInBaseUnits: amountBaseUnits,
            ...(leg.transferOutputTo
              ? { recipientAddress: leg.transferOutputTo.recipientAddress, autoAllowlist: true }
              : {}),
          });
          const swapped = await spotRouter.appendSpotSwapToTx({
            tx: activeTx,
            route: fallbackRoute,
            withdrawnCoin: zkRes.withdrawnCoin,
            walletAddress: gasStationAddress,
            slippageBps: fallbackQuoted.slippageBps,
          });
          activeTx = swapped.tx;
          if (leg.transferOutputTo) {
            if (
              leg.transferOutputTo.exactOutputAmount !== undefined &&
              leg.transferOutputTo.exactOutputAmount > 0
            ) {
              const exactBase = toBaseUnitsBigInt(
                leg.transferOutputTo.exactOutputAmount,
                fallbackQuoted.toToken.decimals
              );
              const [sendCoin] = activeTx.splitCoins(swapped.outputCoin, [activeTx.pure.u64(exactBase)]);
              appendTransfer(activeTx, {
                withdrawnCoin: sendCoin,
                recipientAddress: leg.transferOutputTo.recipientAddress,
              });
              appendReturnCoinToVaultAddress(
                activeTx,
                zkRes.identityId,
                returnCoinType,
                swapped.outputCoin as any,
                IWALLET_PACKAGE_ID
              );
            } else {
              appendTransfer(activeTx, {
                withdrawnCoin: swapped.outputCoin as any,
                recipientAddress: leg.transferOutputTo.recipientAddress,
              });
            }
          } else if (leg.returnProceedsToVault === false) {
            swapOutputCoins.set(leg.taskId, {
              coin: swapped.outputCoin as any,
              coinType: returnCoinType,
            });
          } else {
            appendReturnCoinToVaultAddress(
              activeTx,
              zkRes.identityId,
              returnCoinType,
              swapped.outputCoin as any,
              IWALLET_PACKAGE_ID
            );
          }
          continue;
        }
      }

      if (deepBookQuoteErr) {
        throw deepBookQuoteErr;
      }
      if (!quote || quote.estimatedOutput <= 0) {
        throw new Error(
          `DeepBook pool ${route.poolKey} currently has no fillable liquidity for ${quote?.inputAmount ?? leg.amount} ${route.fromCoin}.`
        );
      }
      const amountBaseUnits = toBaseUnitsBigInt(quote.inputAmount, route.fromMeta.decimals);
      const zkRes = await withdrawLeg(i, {
        asset: route.fromMeta.type,
        amountInBaseUnits: amountBaseUnits,
        ...(leg.transferOutputTo
          ? {
              recipientAddress: leg.transferOutputTo.recipientAddress,
              autoAllowlist: true,
            }
          : {}),
      });
      const { balanceManagerId, safeBidBaseQty } = await resolveSwapMarket({
        identityId: zkRes.identityId,
        route,
        quote,
      });
      const shouldReturnToVault =
        leg.returnProceedsToVault !== false && !leg.transferOutputTo;
      const swapFrag = appendSwap(tx, {
        identityId: zkRes.identityId,
        route,
        quote,
        withdrawnCoin: zkRes.withdrawnCoin,
        balanceManagerId,
        safeBidBaseQty,
        returnProceedsToVault: shouldReturnToVault,
      });
      if (leg.transferOutputTo && swapFrag.outputCoin) {
        const outMeta = swapFrag.outputMeta || route.toMeta;
        if (
          leg.transferOutputTo.exactOutputAmount !== undefined &&
          leg.transferOutputTo.exactOutputAmount > 0
        ) {
          const exactBase = toBaseUnitsBigInt(
            leg.transferOutputTo.exactOutputAmount,
            outMeta.decimals
          );
          const [sendCoin] = tx.splitCoins(swapFrag.outputCoin, [tx.pure.u64(exactBase)]);
          appendTransfer(tx, {
            withdrawnCoin: sendCoin,
            recipientAddress: leg.transferOutputTo.recipientAddress,
          });
          // Return remaining swap output coin directly to user's IIdentityV2 vault
          tx.transferObjects([swapFrag.outputCoin], tx.pure.address(zkRes.identityId));
        } else {
          appendTransfer(tx, {
            withdrawnCoin: swapFrag.outputCoin,
            recipientAddress: leg.transferOutputTo.recipientAddress,
          });
        }
      } else if (leg.returnProceedsToVault === false) {
        swapOutputCoins.set(leg.taskId, {
          coin: swapFrag.outputCoin,
          coinType: swapFrag.outputMeta?.type || route.toMeta.type,
        });
      }
      continue;
    }

    if (leg.kind === 'deepbook_limit_order') {
      const plan = await resolveLimitPlan({
        poolKey: leg.poolKey,
        baseAsset: leg.baseAsset,
        quoteAsset: leg.quoteAsset,
        side: leg.side,
        price: leg.price,
        quantity: leg.quantity,
        orderType: leg.orderType,
        expirationMs: leg.expirationMs,
        payWithDeep: leg.payWithDeep,
      });
      identityId = identityId || plan.identityId;
      agentName = agentName || plan.agent.name;

      let collateralCoin: ReturnType<Transaction['moveCall']>[number] | undefined;
      const priorSwap = leg.fundFromPriorSwapTaskId
        ? swapOutputCoins.get(leg.fundFromPriorSwapTaskId)
        : undefined;
      if (
        priorSwap &&
        priorSwap.coin &&
        (!priorSwap.coinType ||
          priorSwap.coinType.toLowerCase() === plan.collateralMeta.type.toLowerCase())
      ) {
        // Consume the in-tx swap output coin directly into the BalanceManager (0 extra withdrawal proof!).
        collateralCoin = priorSwap.coin;
        swapOutputCoins.delete(leg.fundFromPriorSwapTaskId!);
      } else if (plan.amountBaseUnits > 0n) {
        const zkRes = await withdrawLeg(i, {
          asset: plan.collateralMeta.type,
          amountInBaseUnits: plan.amountBaseUnits,
        });
        collateralCoin = zkRes.withdrawnCoin;
      }

      appendLimitOrder(tx, {
        pool: plan.pool,
        alignedPrice: plan.alignedPrice,
        alignedQty: plan.alignedQty,
        isBid: plan.isBid,
        orderType: leg.orderType,
        expirationMs: leg.expirationMs,
        payWithDeep: plan.payWithDeep,
        balanceManagerId: plan.balanceManagerId,
        collateralMeta: plan.collateralMeta,
        withdrawnCoin: collateralCoin,
      });
      continue;
    }

    if (leg.kind === 'prediction_buy_shares') {
      const stakeMist = BigInt(Math.round(Number(leg.amountSui) * 1e9));
      const zkRes = await withdrawLeg(i, {
        asset: 'SUI',
        amountInBaseUnits: stakeMist,
        recipientAddress: leg.marketId,
      });
      const hasBuySharesClockArg =
        getSuiNetwork() === 'mainnet' || readEnvBool('PREDICTION_BUY_SHARES_HAS_CLOCK', false);
      const [posObj] = tx.moveCall({
        target: `${leg.packageId}::market::buy_shares`,
        arguments: hasBuySharesClockArg
          ? [
              tx.object(leg.marketId),
              tx.pure.u64(BigInt(leg.outcomeIndex)),
              zkRes.withdrawnCoin,
              tx.pure.u64(BigInt(leg.minSharesOut || '1')),
              tx.object('0x6'),
            ]
          : [
              tx.object(leg.marketId),
              tx.pure.u64(BigInt(leg.outcomeIndex)),
              zkRes.withdrawnCoin,
              tx.pure.u64(BigInt(leg.minSharesOut || '1')),
            ],
      });
      tx.transferObjects([posObj], tx.pure.address(gasStationAddress));
      continue;
    }

    if (
      leg.kind === 'nft_mint' ||
      leg.kind === 'nft_transfer' ||
      leg.kind === 'nft_burn' ||
      leg.kind === 'nft_list_kiosk'
    ) {
      const caller = currentUser();
      const nftUser: AuthUser = caller || {
        address: identityId || '',
        gmail: '',
        sub: identityId || agentName || 'ptb',
        kind: 'agent',
        method: 'agent-zk',
        agentId: identityId || undefined,
        agentName: agentName || undefined,
      };
      const clientObjProof = proofsByLegIndex.get(i);
      const nftOut = await appendNftLeg(tx, nftUser, {
        ...leg,
        ...(clientObjProof ? { objectProof: clientObjProof } : {}),
      });
      identityId = identityId || nftOut.identityId;
      if (nftOut.summary) {
        legSummaries[legSummaries.length - 1] = nftOut.summary;
      }
      postConfirmCallbacks.push(nftOut.onConfirmed);
      continue;
    }

    if (leg.kind === 'autopilot_session_boot') {
      const pkgId = String(leg.packageId || getSuiAutopilotPackageId() || '').trim();
      if (!SUI_ADDRESS_RE.test(pkgId)) {
        throw new Error(
          'AUTOPILOT_PACKAGE_ID is not configured. Publish `autopilot-protocol` and set `AUTOPILOT_PACKAGE_ID` (or pass `packageId`) before booting a live Autopilot session.'
        );
      }
      // Single-PTB boot: bind ZK withdrawal to self-vault (`identityId`, already allowlisted)
      // and pass the withdrawn coin directly into `autopilot_protocol::trading_session::create_and_fund_session`.
      const zkRes = await withdrawLeg(i, {
        asset: leg.asset,
        amount: leg.amount,
      });
      const resolvedCoinType = String(zkRes.resolvedAsset?.coinType || leg.asset);
      const defaultAllowed = [
        DEEPBOOK_TESTNET_COINS.SUI.type,
        DEEPBOOK_TESTNET_COINS.DBUSDC.type,
      ];
      const allowedKeys = Array.from(
        new Set([
          canonicalizeMoveCoinKey(resolvedCoinType),
          ...(leg.allowedAssetTypes && leg.allowedAssetTypes.length > 0
            ? leg.allowedAssetTypes
            : defaultAllowed
          ).map(canonicalizeMoveCoinKey),
        ])
      );
      const tier = leg.riskTier || 'MODERATE';
      const defaultDrawdown =
        tier === 'CONSERVATIVE' ? 300 : tier === 'AGGRESSIVE' ? 800 : 500;
      const maxSlippageBps = Math.max(
        10,
        Math.min(2000, Math.round(Number(leg.maxSlippageBps ?? 100)))
      );
      const maxDailyDrawdownBps = Math.max(
        50,
        Math.min(5000, Math.round(Number(leg.maxDailyDrawdownBps ?? defaultDrawdown)))
      );
      const expiresAtMs =
        leg.expiresAtMs && Number.isFinite(leg.expiresAtMs) && leg.expiresAtMs > Date.now()
          ? BigInt(Math.floor(leg.expiresAtMs))
          : BigInt(Date.now() + Math.max(1, Number(leg.durationHours ?? 168)) * 3_600_000);
      const caller = currentUser();
      const ownerAddr = normalizeSuiAddress(
        leg.ownerAddress ||
          zkRes.agent?.owner_address ||
          caller?.address ||
          zkRes.identityId
      );
      const keeperAddr = normalizeSuiAddress(
        leg.keeperAddress || process.env.AUTOPILOT_KEEPER_ADDRESS || gasStationAddress
      );

      tx.moveCall({
        target: `${pkgId}::trading_session::create_and_fund_session`,
        typeArguments: [resolvedCoinType],
        arguments: [
          tx.pure.address(zkRes.identityId),
          tx.pure.address(ownerAddr),
          tx.pure.address(keeperAddr),
          zkRes.withdrawnCoin,
          tx.pure.vector('string', allowedKeys),
          tx.pure.u64(BigInt(maxSlippageBps)),
          tx.pure.u64(BigInt(maxDailyDrawdownBps)),
          tx.pure.u64(expiresAtMs),
          tx.object('0x6'),
        ],
      });
      continue;
    }

    if (leg.kind === 'spot_aggregator_swap') {
      const quoted = await spotRouter.getBestSwapQuote({
        fromAsset: leg.fromAsset,
        toAsset: leg.toAsset,
        amount: leg.amount,
        slippageBps: leg.slippageBps,
        preferredProtocol: leg.preferredProtocol,
        allowBlendedSplit: leg.allowBlendedSplit,
      });
      const chosenRoute =
        quoted.bestRoute.executableOnActiveNetwork
          ? quoted.bestRoute
          : !leg.preferredProtocol && quoted.bestExecutableRoute
            ? quoted.bestExecutableRoute
            : null;
      if (!chosenRoute) {
        throw new Error(
          `TESTNET_VENUE_UNAVAILABLE: Spot aggregator leg "${leg.fromAsset} -> ${leg.toAsset}" (${quoted.bestRoute.protocol}) is not executable on active network "${quoted.network}".`
        );
      }

      if (chosenRoute.protocol === 'deepbook_v3') {
        const route: DeepBookSwapRoute = resolveSwapRoute({
          fromAsset: quoted.fromToken.symbol,
          toAsset: quoted.toToken.symbol,
        });
        const quote: DeepBookQuoteResult = await getSwapQuote({
          fromAsset: route.fromCoin,
          toAsset: route.toCoin,
          amount: quoted.inputAmount,
          poolKey: route.poolKey,
          slippageBps: quoted.slippageBps,
        });
        const amountBaseUnits = toBaseUnitsBigInt(quote.inputAmount, route.fromMeta.decimals);
        const zkRes = await withdrawLeg(i, {
          asset: route.fromMeta.type,
          amountInBaseUnits: amountBaseUnits,
          ...(leg.transferOutputTo
            ? { recipientAddress: leg.transferOutputTo.recipientAddress, autoAllowlist: true }
            : {}),
        });
        const { balanceManagerId, safeBidBaseQty } = await resolveSwapMarket({
          identityId: zkRes.identityId,
          route,
          quote,
        });
        const shouldReturnToVault = leg.returnProceedsToVault !== false && !leg.transferOutputTo;
        const swapFrag = appendSwap(activeTx, {
          identityId: zkRes.identityId,
          route,
          quote,
          withdrawnCoin: zkRes.withdrawnCoin,
          balanceManagerId,
          safeBidBaseQty,
          returnProceedsToVault: shouldReturnToVault,
        });
        if (leg.transferOutputTo && swapFrag.outputCoin) {
          const outMeta = swapFrag.outputMeta || route.toMeta;
          const exactBase =
            leg.transferOutputTo.exactOutputAmountBase &&
            /^\d+$/.test(leg.transferOutputTo.exactOutputAmountBase)
              ? BigInt(leg.transferOutputTo.exactOutputAmountBase)
              : leg.transferOutputTo.exactOutputAmount !== undefined &&
                  leg.transferOutputTo.exactOutputAmount > 0
                ? toBaseUnitsBigInt(leg.transferOutputTo.exactOutputAmount, outMeta.decimals)
                : 0n;
          if (exactBase > 0n) {
            const [sendCoin] = activeTx.splitCoins(swapFrag.outputCoin, [activeTx.pure.u64(exactBase)]);
            appendTransfer(activeTx, {
              withdrawnCoin: sendCoin,
              recipientAddress: leg.transferOutputTo.recipientAddress,
            });
            activeTx.transferObjects([swapFrag.outputCoin], activeTx.pure.address(zkRes.identityId));
          } else {
            appendTransfer(activeTx, {
              withdrawnCoin: swapFrag.outputCoin,
              recipientAddress: leg.transferOutputTo.recipientAddress,
            });
          }
        }
        continue;
      }

      const withdrawCoinType = toAggregatorCoinType(quoted.fromToken.coinType);
      const returnCoinType = toAggregatorCoinType(quoted.toToken.coinType);
      const amountBaseUnits = BigInt(chosenRoute.inputAmountBase);
      const zkRes = await withdrawLeg(i, {
        asset: withdrawCoinType,
        amountInBaseUnits: amountBaseUnits,
        ...(leg.transferOutputTo
          ? { recipientAddress: leg.transferOutputTo.recipientAddress, autoAllowlist: true }
          : {}),
      });
      const swapped = await spotRouter.appendSpotSwapToTx({
        tx: activeTx,
        route: chosenRoute,
        withdrawnCoin: zkRes.withdrawnCoin,
        walletAddress: gasStationAddress,
        slippageBps: quoted.slippageBps,
      });
      activeTx = swapped.tx;

      if (leg.transferOutputTo) {
        const exactBase =
          leg.transferOutputTo.exactOutputAmountBase &&
          /^\d+$/.test(leg.transferOutputTo.exactOutputAmountBase)
            ? BigInt(leg.transferOutputTo.exactOutputAmountBase)
            : leg.transferOutputTo.exactOutputAmount !== undefined &&
                leg.transferOutputTo.exactOutputAmount > 0
              ? toBaseUnitsBigInt(leg.transferOutputTo.exactOutputAmount, quoted.toToken.decimals)
              : 0n;
        if (exactBase > 0n) {
          const [sendCoin] = activeTx.splitCoins(swapped.outputCoin, [activeTx.pure.u64(exactBase)]);
          appendTransfer(activeTx, {
            withdrawnCoin: sendCoin,
            recipientAddress: leg.transferOutputTo.recipientAddress,
          });
          appendReturnCoinToVaultAddress(
            activeTx,
            zkRes.identityId,
            returnCoinType,
            swapped.outputCoin as any,
            IWALLET_PACKAGE_ID
          );
        } else {
          appendTransfer(activeTx, {
            withdrawnCoin: swapped.outputCoin as any,
            recipientAddress: leg.transferOutputTo.recipientAddress,
          });
        }
      } else if (leg.returnProceedsToVault === false) {
        swapOutputCoins.set(leg.taskId, {
          coin: swapped.outputCoin as any,
          coinType: returnCoinType,
        });
      } else {
        appendReturnCoinToVaultAddress(
          activeTx,
          zkRes.identityId,
          returnCoinType,
          swapped.outputCoin as any,
          IWALLET_PACKAGE_ID
        );
      }
      continue;
    }

    if (leg.kind === 'yield_deposit') {
      throw new Error(
        `Atomic fusion leg "${leg.kind}" requires sequential saga execution on Sui Testnet via the Per-IIdentity Transaction Queue.`
      );
    }
  }

  // Epilogue 1: surface leftover staged change back to vault address once per distinct withdrawn coinType.
  // When `deferSuiUnstageForGasReimbursement` is set, leave staged SUI open so `tryAppendVaultGasReimbursementToTx`
  // can pull the vault gas share from the already-staged SUI and unstage the final remainder ONCE (no double-receive!).
  const unstagedCoinTypes: string[] = [];
  let deferredSuiUnstage: AssembleAtomicPtbResult['deferredSuiUnstage'];
  for (const [key, entry] of deferredUnstages.entries()) {
    if (params.deferSuiUnstageForGasReimbursement && isSuiCoinType(key)) {
      deferredSuiUnstage = entry;
      continue;
    }
    appendUnstage(activeTx, entry);
    unstagedCoinTypes.push(entry.coinType);
  }

  // Epilogue 2: attach a single on-chain trace link tying all legs to the iWallet identity
  if (identityId) {
    attachTrace(
      activeTx,
      identityId,
      'orchestrator',
      'atomic_ptb',
      `${countEffectivePtbActions(params.legs)} actions: ${legSummaries.join(' + ').slice(0, 180)}`
    );
  }

  const ptbCommandCount = getPtbCommandCount(activeTx);
  if (ptbCommandCount > MAX_SUI_PTB_COMMANDS) {
    throw new Error(
      `PTB_COMMAND_LIMIT_EXCEEDED: Assembled PTB has ${ptbCommandCount} Move commands, exceeding Sui's atomic limit of ${MAX_SUI_PTB_COMMANDS} commands per PTB.`
    );
  }

  const vaultSuiBalanceMist =
    execPrefetch?.portfolio?.sui?.balanceMist !== undefined
      ? BigInt(execPrefetch.portfolio.sui.balanceMist || '0')
      : undefined;

  return {
    identityId,
    agentName,
    legSummaries,
    withdrawnCount,
    unstagedCoinTypes,
    reservedSuiMist,
    ...(vaultSuiBalanceMist !== undefined ? { vaultSuiBalanceMist } : {}),
    ...(deferredSuiUnstage ? { deferredSuiUnstage } : {}),
    ptbCommandCount,
    ptbMaxCommands: MAX_SUI_PTB_COMMANDS,
    finalTx: activeTx,
    postConfirmCallbacks,
  };
}

/**
 * Prepares or executes a multi-leg atomic cross-agent PTB:
 * - Under `user-machine` custody without `clientProofs`: tries loopback signer (`127.0.0.1:4789`)
 *   for every withdrawal leg, or returns a signed `REQUIRES_CLIENT_ZK_PROOF_BUNDLE` containing all
 *   `proofRequests[]` for one combined browser proving + confirmation flow.
 * - With `clientProofs` (or server custody): builds 1 atomic PTB, runs optional `dryRunAtomicPtb`,
 *   executes via Gas Station, and records the unified transaction.
 */
export async function prepareOrExecuteAtomicPtbBundle(params: {
  legs: PtbLegSpec[];
  clientProofs?: PtbClientLegProof[];
  dryRunBeforeExecute?: boolean;
  allowSingleLeg?: boolean;
  deps?: AtomicPtbDeps;
}): Promise<PreparedPtbBundleResult | AtomicPtbExecutionResult> {
  const minActions = params.allowSingleLeg ? 1 : 2;
  const effectiveActionCount = Array.isArray(params.legs)
    ? countEffectivePtbActions(params.legs)
    : 0;
  if (!Array.isArray(params.legs) || params.legs.length === 0 || effectiveActionCount < minActions) {
    throw new Error(
      `Atomic PTB bundle requires at least ${minActions} leg${minActions > 1 ? 's' : ''}.`
    );
  }

  const deps = params.deps || {};
  const resolveAgent = deps.resolveAgent ?? resolveIWalletAgent;
  const prepareIntent = deps.prepareWithdrawalIntent ?? prepareIWalletZkWithdrawalIntent;
  const tryLoopback = deps.tryLoopbackProof ?? requestProofFromLoopbackMachineSigner;
  const resolveSwapRoute = deps.resolveSwapRoute ?? resolveDeepBookSwapRoute;
  const getSwapQuote = deps.getSwapQuote ?? getDeepBookQuote;
  const resolveLimitPlan = deps.resolveLimitOrderPlan ?? resolveDeepBookLimitOrderPlan;
  const withLock = deps.withVaultLock ?? withVaultMutationLock;
  const sponsorAndSign = deps.sponsorAndSign ?? sponsorAndSignTransaction;
  const waitTx =
    deps.waitForTransaction ??
    ((result: any) => gasStationClient.waitForTransaction({ result }));
  const recordTx = deps.recordTransaction ?? recordVaultTransaction;

  const agent = await resolveAgent();
  const identityId = String(agent.identity_id || '');
  const custodyMode = getAgentCustodyMode(agent);

  let effectiveClientProofs: PtbClientLegProof[] | undefined = params.clientProofs;
  const effectiveLegs: PtbLegSpec[] = [...params.legs];

  if (!effectiveClientProofs && custodyMode === 'user-machine') {
    const proofRequests: PendingZkBundleProofRequest[] = [];
    const loopbackProofs: PtbClientLegProof[] = [];
    // Probe loopback signer ONCE up front when not mocked, and pre-warm shared on-chain
    // portfolio/policy/trusted-recipient data in parallel so N-leg prepare stays fast.
    let allProvenViaLoopback = deps.tryLoopbackProof
      ? true
      : await checkLoopbackMachineSignerKey(agent.identity_hash_hex);
    const prepPrefetch: ZkWithdrawalPrefetchContext | undefined = !deps.prepareWithdrawalIntent
      ? createZkWithdrawalPrefetchContext(agent)
      : undefined;
    if (prepPrefetch) {
      const assetsToWarm: string[] = [];
      const recipientsToWarm: string[] = [];
      for (const leg of params.legs) {
        if (leg.kind === 'transfer') {
          if (leg.asset) assetsToWarm.push(leg.asset);
          if (leg.recipientAddress) recipientsToWarm.push(leg.recipientAddress);
        } else if (leg.kind === 'autopilot_session_boot') {
          if (leg.asset) assetsToWarm.push(leg.asset);
        } else if (leg.kind === 'prediction_buy_shares') {
          assetsToWarm.push('SUI');
          if (leg.marketId) recipientsToWarm.push(leg.marketId);
        }
      }
      await prewarmZkWithdrawalPrefetchContext(prepPrefetch, {
        agentName: agent.name,
        assets: assetsToWarm,
        recipients: recipientsToWarm,
      }).catch(() => {});
    }

    for (let i = 0; i < params.legs.length; i += 1) {
      const leg = params.legs[i]!;
      let withdrawalReq: {
        action: PendingZkBundleProofRequest['action'];
        asset: string;
        amount?: number | string;
        amountInBaseUnits?: bigint | string;
        recipientAddress?: string;
        recipientSuinsName?: string;
        autoAllowlist?: boolean;
      } | null = null;

      if (leg.kind === 'transfer') {
        withdrawalReq = {
          action: 'send_asset',
          asset: leg.asset,
          amount: leg.amount,
          amountInBaseUnits: leg.amountInBaseUnits,
          recipientAddress: leg.recipientAddress,
          recipientSuinsName: leg.recipientSuinsName,
          autoAllowlist: leg.autoAllowlist ?? true,
        };
      } else if (leg.kind === 'deepbook_swap') {
        const route = resolveSwapRoute({
          fromAsset: leg.fromAsset,
          toAsset: leg.toAsset,
          poolKey: leg.poolKey,
        });
        let quote: DeepBookQuoteResult | null = null;
        let quoteErr: unknown = null;
        try {
          quote = await getSwapQuote({
            fromAsset: route.fromCoin,
            toAsset: route.toCoin,
            amount: leg.amount,
            poolKey: route.poolKey,
            slippageBps: leg.slippageBps,
            payWithDeep: leg.payWithDeep,
          });
        } catch (err) {
          quoteErr = err;
        }
        if ((!quote || quote.estimatedOutput <= 0) && !leg.poolKey && !deps.getSwapQuote) {
          const spotRouter = deps.spotRouter ?? spotProtocolRouterSingleton;
          const fallbackQuoted = await spotRouter
            .getBestSwapQuote({
              fromAsset: leg.fromAsset,
              toAsset: leg.toAsset,
              amount: leg.amount,
              slippageBps: leg.slippageBps,
              allowBlendedSplit: true,
            })
            .catch(() => null);
          const fallbackRoute =
            fallbackQuoted?.bestRoute?.executableOnActiveNetwork &&
            fallbackQuoted.bestRoute.protocol !== 'deepbook_v3'
              ? fallbackQuoted.bestRoute
              : fallbackQuoted?.bestExecutableRoute &&
                  fallbackQuoted.bestExecutableRoute.protocol !== 'deepbook_v3'
                ? fallbackQuoted.bestExecutableRoute
                : null;
          if (fallbackQuoted && fallbackRoute) {
            const promotedLeg: PtbSpotAggregatorSwapLeg = {
              kind: 'spot_aggregator_swap',
              taskId: leg.taskId,
              fromAsset: leg.fromAsset,
              toAsset: leg.toAsset,
              amount: leg.amount,
              slippageBps: leg.slippageBps,
              allowBlendedSplit: true,
              returnProceedsToVault: leg.returnProceedsToVault,
              ...(leg.transferOutputTo ? { transferOutputTo: leg.transferOutputTo } : {}),
            };
            effectiveLegs[i] = promotedLeg;
            withdrawalReq = {
              action: 'spot_aggregator_swap',
              asset: toAggregatorCoinType(fallbackQuoted.fromToken.coinType),
              amountInBaseUnits: BigInt(fallbackRoute.inputAmountBase),
              ...(leg.transferOutputTo
                ? {
                    recipientAddress: leg.transferOutputTo.recipientAddress,
                    recipientSuinsName: leg.transferOutputTo.recipientSuinsName,
                    autoAllowlist: true,
                  }
                : {}),
            };
          }
        }
        if (!withdrawalReq) {
          if (quoteErr) throw quoteErr;
          if (!quote || quote.estimatedOutput <= 0) {
            throw new Error(
              `DeepBook pool ${route.poolKey} currently has no fillable liquidity for ${quote?.inputAmount ?? leg.amount} ${route.fromCoin}.`
            );
          }
          withdrawalReq = {
            action: 'deepbook_swap',
            asset: route.fromMeta.type,
            amountInBaseUnits: toBaseUnitsBigInt(quote.inputAmount, route.fromMeta.decimals),
            ...(leg.transferOutputTo
              ? {
                  recipientAddress: leg.transferOutputTo.recipientAddress,
                  recipientSuinsName: leg.transferOutputTo.recipientSuinsName,
                  autoAllowlist: true,
                }
              : {}),
          };
        }
      } else if (leg.kind === 'spot_aggregator_swap') {
        const spotRouter = deps.spotRouter ?? spotProtocolRouterSingleton;
        const quoted = await spotRouter.getBestSwapQuote({
          fromAsset: leg.fromAsset,
          toAsset: leg.toAsset,
          amount: leg.amount,
          slippageBps: leg.slippageBps,
          preferredProtocol: leg.preferredProtocol,
          allowBlendedSplit: leg.allowBlendedSplit,
        });
        const chosenRoute =
          quoted.bestRoute.executableOnActiveNetwork
            ? quoted.bestRoute
            : !leg.preferredProtocol && quoted.bestExecutableRoute
              ? quoted.bestExecutableRoute
              : quoted.bestRoute;
        withdrawalReq = {
          action: 'spot_aggregator_swap',
          asset: toAggregatorCoinType(quoted.fromToken.coinType),
          amountInBaseUnits: BigInt(chosenRoute.inputAmountBase),
          ...(leg.transferOutputTo
            ? {
                recipientAddress: leg.transferOutputTo.recipientAddress,
                recipientSuinsName: leg.transferOutputTo.recipientSuinsName,
                autoAllowlist: true,
              }
            : {}),
        };
      } else if (leg.kind === 'deepbook_limit_order' && !leg.fundFromPriorSwapTaskId) {
        const plan = await resolveLimitPlan({
          poolKey: leg.poolKey,
          baseAsset: leg.baseAsset,
          quoteAsset: leg.quoteAsset,
          side: leg.side,
          price: leg.price,
          quantity: leg.quantity,
          orderType: leg.orderType,
          expirationMs: leg.expirationMs,
          payWithDeep: leg.payWithDeep,
        });
        if (plan.amountBaseUnits > 0n) {
          withdrawalReq = {
            action: 'deepbook_limit_order',
            asset: plan.collateralMeta.type,
            amountInBaseUnits: plan.amountBaseUnits,
          };
        }
      } else if (leg.kind === 'prediction_buy_shares') {
        const stakeMist = BigInt(Math.round(Number(leg.amountSui) * 1e9));
        withdrawalReq = {
          action: 'prediction_buy_shares',
          asset: 'SUI',
          amountInBaseUnits: stakeMist,
          recipientAddress: leg.marketId,
        };
      } else if (leg.kind === 'autopilot_session_boot') {
        withdrawalReq = {
          action: 'autopilot_session_boot',
          asset: leg.asset,
          amount: leg.amount,
        };
      } else if (
        leg.kind === 'nft_transfer' ||
        leg.kind === 'nft_burn' ||
        leg.kind === 'nft_list_kiosk'
      ) {
        // Prepare V7 `nft_vault_object` Groth16 proof in the SAME single-sign bundle when the NFT is vault-owned!
        const lookupNft = deps.lookupNft ?? getPlatformNftByIdOrName;
        const nftRec = await lookupNft(leg.nftRef, identityId).catch(() => null);
        if (nftRec && nftRec.custody_state === 'WALLET') {
          const objectTag = computeObjectIdTagV7(nftRec.nft_id);
          const targetRec = normalizeSuiAddress(
            leg.kind === 'nft_transfer' ? leg.recipientAddress : identityId
          );
          const nonceBytes = crypto.randomBytes(32);
          const intentHashBytes = computeIntentHash(nonceBytes, objectTag, targetRec);
          const nonceHex = `0x${Buffer.from(nonceBytes).toString('hex')}`;
          const intentHashHex = `0x${Buffer.from(intentHashBytes).toString('hex')}`;
          const idHashLeHex = (
            agent.identity_hash_le ||
            (agent.identity_hash_hex || '').replace(/^0x/i, '')
          ).trim();
          const reqItem: PendingZkBundleProofRequest = {
            legIndex: i,
            intentId: crypto.randomUUID(),
            action: 'nft_vault_object',
            description: describePtbLeg(leg),
            agentName: agent.name,
            identityId,
            identityHashHex: agent.identity_hash_hex,
            identityHashLeHex: idHashLeHex,
            asset: 'NFT',
            coinType: nftRec.nft_id,
            amountBase: objectTag.toString(),
            amountHuman: nftRec.name || '1 NFT',
            recipient: targetRec,
            suinsRecipient: leg.kind === 'nft_transfer' ? leg.recipientSuinsName || null : null,
            nonceHex,
            intentHashHex,
          };
          proofRequests.push(reqItem);
          if (allProvenViaLoopback) {
            const localProof = await tryLoopback({
              identityHashHex: reqItem.identityHashHex,
              nonceHex: reqItem.nonceHex,
              amountBase: reqItem.amountBase,
              recipient: reqItem.recipient,
              intentHashHex: reqItem.intentHashHex,
            });
            if (localProof) {
              loopbackProofs.push({
                legIndex: i,
                nonceHex: localProof.nonceHex,
                proofBytesHex: localProof.proofBytesHex,
                publicInputsBytesHex: localProof.publicInputsBytesHex,
              });
            } else {
              allProvenViaLoopback = false;
            }
          }
        }
        continue;
      }

      if (!withdrawalReq) continue;

      const prep = await prepareIntent({
        agentName: agent.name,
        asset: withdrawalReq.asset,
        amount: withdrawalReq.amount,
        amountInBaseUnits: withdrawalReq.amountInBaseUnits,
        recipientAddress: withdrawalReq.recipientAddress,
        recipientSuinsName: withdrawalReq.recipientSuinsName,
        autoAllowlist: withdrawalReq.autoAllowlist,
        ...(prepPrefetch ? { prefetchedContext: prepPrefetch } : {}),
      });

      const reqItem: PendingZkBundleProofRequest = {
        legIndex: i,
        intentId: crypto.randomUUID(),
        action: withdrawalReq.action,
        description: describePtbLeg(leg),
        agentName: prep.agent.name,
        identityId: prep.identityId,
        identityHashHex: prep.agent.identity_hash_hex,
        identityHashLeHex: prep.idHashLeHex,
        asset: prep.resolvedAsset.symbol,
        coinType: prep.resolvedAsset.coinType,
        amountBase: prep.amountBase.toString(),
        amountHuman: prep.amountFormatted,
        recipient: prep.recipient,
        suinsRecipient: prep.resolvedSuinsRecipient,
        ...(prep.intentCoinKey ? { intentCoinKey: prep.intentCoinKey } : {}),
        nonceHex: prep.nonceHex,
        intentHashHex: prep.intentHashHex,
      };
      proofRequests.push(reqItem);

      if (allProvenViaLoopback) {
        const localProof = await tryLoopback({
          identityHashHex: reqItem.identityHashHex,
          nonceHex: reqItem.nonceHex,
          amountBase: reqItem.amountBase,
          recipient: reqItem.recipient,
          intentHashHex: reqItem.intentHashHex,
          ...(reqItem.intentCoinKey ? { intentCoinKey: reqItem.intentCoinKey } : {}),
        });
        if (localProof) {
          loopbackProofs.push({
            legIndex: i,
            nonceHex: localProof.nonceHex,
            proofBytesHex: localProof.proofBytesHex,
            publicInputsBytesHex: localProof.publicInputsBytesHex,
          });
        } else {
          allProvenViaLoopback = false;
        }
      }
    }

    if (allProvenViaLoopback && loopbackProofs.length === proofRequests.length) {
      effectiveClientProofs = loopbackProofs;
    } else {
      const caller = currentUser();
      const subKey = (
        caller?.gmail ||
        caller?.address ||
        agent.authorized_gmail ||
        agent.owner_address ||
        identityId
      )
        .trim()
        .toLowerCase();
      const legsSummary = effectiveLegs.map(describePtbLeg);
      const summary = `Atomic PTB (${effectiveActionCount} step${effectiveActionCount === 1 ? '' : 's'}): ${legsSummary.join(' · ')}`;
      const firstReq = proofRequests[0];

      const pendingZkBundle = await createSignedZkBundleToken({
        sub: subKey,
        agentName: agent.name,
        identityId,
        identityHashHex: firstReq?.identityHashHex || agent.identity_hash_hex,
        identityHashLeHex: firstReq?.identityHashLeHex || '',
        summary,
        legsSummary,
        legs: effectiveLegs as unknown as Array<Record<string, any>>,
        proofRequests,
      });

      const pendingZkIntentCompat = {
        intentId: pendingZkBundle.bundleId,
        intentToken: pendingZkBundle.bundleToken,
        bundleToken: pendingZkBundle.bundleToken,
        bundleSummary: summary,
        legsSummary,
        proofRequests: pendingZkBundle.proofRequests,
        action: 'atomic_ptb_bundle' as const,
        agentName: pendingZkBundle.agentName,
        identityId: pendingZkBundle.identityId,
        identityHashHex: pendingZkBundle.identityHashHex,
        identityHashLeHex: pendingZkBundle.identityHashLeHex,
        asset: firstReq?.asset || 'SUI',
        coinType: firstReq?.coinType || DEEPBOOK_TESTNET_COINS.SUI.type,
        amountBase: firstReq?.amountBase || '0',
        amountHuman: `${effectiveActionCount} atomic steps`,
        recipient: firstReq?.recipient || identityId,
        nonceHex: firstReq?.nonceHex || '',
        intentHashHex: firstReq?.intentHashHex || '',
        actionPayload: {
          legs: effectiveLegs,
          legsSummary,
          proofCount: pendingZkBundle.proofRequests.length,
        },
        createdAt: pendingZkBundle.createdAt,
        expiresAt: pendingZkBundle.expiresAt,
      };

      return {
        status: 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE',
        custodyMode: 'user-machine',
        pendingZkBundle,
        pendingZkIntentCompat,
        message: `Taking care of all ${effectiveActionCount} steps together in one atomic transaction right now.`,
      };
    }
  }

  return withLock(identityId || agent.name, async () => {
    const tx = new Transaction();
    const shouldReimburseVaultGas = !deps.sponsorAndSign && Boolean(identityId);
    const assembled = await assembleAtomicPtb(tx, {
      legs: effectiveLegs,
      clientProofs: effectiveClientProofs,
      agentName: agent.name,
      deferSuiUnstageForGasReimbursement: shouldReimburseVaultGas,
      deps,
    });
    const finalTx = assembled.finalTx || tx;

    let gasBudgetMist: bigint | undefined;
    let gasSimAlreadyVerifiedTx = false;
    if (shouldReimburseVaultGas) {
      const reimb = await tryAppendVaultGasReimbursementToTx(finalTx, {
        agentName: agent.name,
        identityId: assembled.identityId || identityId,
        actionLabel: 'atomic_ptb_bundle',
        reservedSuiMist: assembled.reservedSuiMist,
        alreadyStagedSuiInTx: Boolean(assembled.deferredSuiUnstage),
        stagedSuiBagKey: assembled.deferredSuiUnstage?.bagKey,
        ...(assembled.vaultSuiBalanceMist !== undefined
          ? { vaultSuiBalanceMist: assembled.vaultSuiBalanceMist }
          : {}),
      });
      gasBudgetMist = reimb.recommendedBudgetMist;
      if (reimb.estimatedGasMist > 0n && reimb.reimbursedMist === 0n && !assembled.deferredSuiUnstage) {
        gasSimAlreadyVerifiedTx = true;
      }
    }

    let dryRunChecked = gasSimAlreadyVerifiedTx;
    if (params.dryRunBeforeExecute && !gasSimAlreadyVerifiedTx) {
      const sim = await dryRunAtomicPtb(finalTx, gasStationAddress, deps);
      dryRunChecked = true;
      if (!sim.ok) {
        throw new Error(`Atomic PTB dry-run failed before submission: ${sim.error || 'Unknown error'}`);
      }
    }

    const res: any = await sponsorAndSign(finalTx, {
      include: { effects: true, events: true, objectTypes: true },
      ...(gasBudgetMist ? { gasBudgetMist } : {}),
    });
    if (res?.$kind === 'FailedTransaction') {
      throw new Error(
        `Atomic PTB failed on-chain: ${res.FailedTransaction?.status?.error?.message || 'Unknown error'}`
      );
    }
    await waitTx(res);

    const digest = String(res?.Transaction?.digest || '');
    const createdObjects: Array<{ objectId: string; objectType: string }> = [];
    const changedObjects = res?.Transaction?.effects?.changedObjects || [];
    const objectTypes = res?.Transaction?.objectTypes || {};
    for (const ch of changedObjects) {
      if (ch?.idOperation === 'Created' && ch?.objectId) {
        createdObjects.push({
          objectId: String(ch.objectId),
          objectType: String(objectTypes[ch.objectId] || ''),
        });
      }
    }
    for (const cb of assembled.postConfirmCallbacks) {
      try {
        await cb(digest, createdObjects);
      } catch (cbErr) {
        console.warn(
          '[AtomicPTB] Post-confirm DB sync warning:',
          cbErr instanceof Error ? cbErr.message : String(cbErr)
        );
      }
    }

    const finalPtbCommandCount = Math.max(assembled.ptbCommandCount, getPtbCommandCount(tx));
    const suiscanUrl = `${SUI_EXPLORER_BASE_URL}/tx/${digest}`;
    const summary = `Executed ${effectiveActionCount} action${effectiveActionCount === 1 ? '' : 's'} (${finalPtbCommandCount} Move calls) atomically in 1 Sui PTB: ${assembled.legSummaries.join(' · ')}`;

    const caller = currentUser();
    try {
      await recordTx({
        txDigest: digest,
        identityId: assembled.identityId || identityId,
        userAddress: agent.owner_address || caller?.address || null,
        userGmail: agent.authorized_gmail || caller?.gmail || null,
        protocol: 'orchestrator',
        action: 'atomic_ptb',
        category: 'trade',
        direction: 'SWAP',
        assetSymbol: 'MULTI',
        coinType: 'atomic_ptb',
        amountRaw: null,
        amountFormatted: `${effectiveActionCount} actions · ${finalPtbCommandCount} cmds`,
        counterpartyAddress: null,
        summary,
        metadata: {
          legs: params.legs,
          legsSummary: assembled.legSummaries,
          withdrawnCount: assembled.withdrawnCount,
          ptbCommandCount: finalPtbCommandCount,
          ptbMaxCommands: MAX_SUI_PTB_COMMANDS,
          dryRunChecked,
        },
      });
    } catch {
      // Non-fatal telemetry failure
    }

    return {
      status: 'CONFIRMED',
      digest,
      suiscanUrl,
      identityId: assembled.identityId || identityId,
      agentName: assembled.agentName || agent.name,
      legs: params.legs,
      legsSummary: assembled.legSummaries,
      summary,
      dryRunChecked,
      ptbCommandCount: finalPtbCommandCount,
      ptbMaxCommands: MAX_SUI_PTB_COMMANDS,
    };
  });
}
