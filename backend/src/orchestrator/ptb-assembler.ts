import crypto from 'node:crypto';
import { Transaction } from '@mysten/sui/transactions';
import { currentUser } from '../auth/user-context.js';
import { recordVaultTransaction } from '../db.js';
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
  appendTransferFragment,
  appendUnstageToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  prepareIWalletZkWithdrawalIntent,
  requestProofFromLoopbackMachineSigner,
  resolveIWalletAgent,
  tryAppendVaultGasReimbursementToTx,
  withVaultMutationLock,
} from '../iwallet_zk.js';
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
  /** Default true. Set false when a downstream in-tx limit order consumes the swap output coin directly. */
  returnProceedsToVault?: boolean;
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
  preferredProtocol?: 'deepbook_v3' | 'cetus_aggregator' | 'aftermath_router' | 'flowx';
  slippageBps?: number;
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

export type PtbLegSpec =
  | PtbTransferLeg
  | PtbDeepBookSwapLeg
  | PtbDeepBookLimitOrderLeg
  | PtbSpotAggregatorSwapLeg
  | PtbYieldDepositLeg
  | PtbPredictionBuyLeg;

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
  attachTraceLink?: typeof attachIWalletTraceLink;
  resolveSwapRoute?: typeof resolveDeepBookSwapRoute;
  getSwapQuote?: typeof getDeepBookQuote;
  resolveSwapMarketParams?: typeof resolveDeepBookSwapMarketParams;
  resolveLimitOrderPlan?: typeof resolveDeepBookLimitOrderPlan;
  simulateTransaction?: (tx: Transaction, senderAddress: string) => Promise<DryRunResult>;
  sponsorAndSign?: typeof sponsorAndSignTransaction;
  waitForTransaction?: (result: any) => Promise<unknown>;
  recordTransaction?: typeof recordVaultTransaction;
  prepareWithdrawalIntent?: typeof prepareIWalletZkWithdrawalIntent;
  resolveAgent?: typeof resolveIWalletAgent;
  tryLoopbackProof?: typeof requestProofFromLoopbackMachineSigner;
  withVaultLock?: typeof withVaultMutationLock;
}

export interface AssembleAtomicPtbResult {
  identityId: string;
  agentName: string;
  legSummaries: string[];
  withdrawnCount: number;
  unstagedCoinTypes: string[];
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
    (task.specialist === 'deepbook' && (cap === 'swap' || cap === 'swap_on_deepbook'))
  );
}

function isLimitOrderCapability(task: PlannedTaskSpec): boolean {
  const cap = task.capability.toLowerCase();
  return (
    task.specialist === 'deepbook' &&
    (cap === 'place_limit_order' || cap === 'place_deepbook_limit_order' || cap === 'limit_order')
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
  const commitTasks = tasks.filter((t) => t.kind === 'commit');
  if (commitTasks.length < 2) {
    return {
      fusible: false,
      reason: 'SINGLE_LEG',
      details: 'Atomic PTB fusion applies only when at least 2 commit legs are present.',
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
      // Verify DeepBook supports this pair before attempting PTB fusion (bonding-curve swaps run via venue adapter)
      try {
        resolveDeepBookSwapRoute({
          fromAsset,
          toAsset,
          poolKey: typeof inputs.poolKey === 'string' ? inputs.poolKey : undefined,
        });
      } catch {
        return {
          fusible: false,
          reason: 'UNSUPPORTED_LEG',
          details: `Swap pair ${fromAsset} -> ${toAsset} is not a direct DeepBook PTB leg.`,
        };
      }
      if (amount === null) {
        return {
          fusible: false,
          reason: 'UNKNOWN_AMOUNT',
          details: `Swap task "${task.id}" requires a known positive upfront amount for atomic fusion.`,
        };
      }

      swapTaskMap.set(task.id, { fromAsset, toAsset });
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

      // Crucial safety rule: an external transfer depending on a prior swap's unknown/proceeds output
      // MUST run as a sequential saga so its outgoing ZK proof binds the exact realized amount.
      if (
        dependsOnSwapId &&
        (inputs.usesPriorSwapProceeds === true ||
          (amount === null && !rawBase) ||
          DYNAMIC_PROCEEDS_HINT_RE.test(task.goal) ||
          (swapTaskMap.get(dependsOnSwapId)?.toAsset === asset &&
            (inputs.fromSwapProceeds === true ||
              String(inputs.amount || '').toLowerCase() === 'all')))
      ) {
        return {
          fusible: false,
          reason: 'SEQUENTIAL_SAGA_REQUIRED',
          details:
            'External transfer depends on swap proceeds; executing as a fast sequential saga so the outgoing ZK proof binds the realized amount.',
        };
      }

      // Also catch external transfer of the exact swapped output asset when explicitly chained on a swap task
      if (dependsOnSwapId && swapTaskMap.get(dependsOnSwapId)?.toAsset === asset) {
        return {
          fusible: false,
          reason: 'SEQUENTIAL_SAGA_REQUIRED',
          details: `Transfer of ${asset} chained after swap "${dependsOnSwapId}" runs sequentially so proceeds settle before the outgoing ZK withdrawal.`,
        };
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

    return {
      fusible: false,
      reason: 'UNSUPPORTED_LEG',
      details: `Task "${task.id}" (${task.specialist}.${task.capability}) is not supported for atomic PTB fusion.`,
    };
  }

  return {
    fusible: true,
    legs,
    reason: `Fused ${legs.length} commit legs into 1 atomic Sui PTB.`,
  };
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
    return `Swap ${leg.amount} ${leg.fromAsset} → ${leg.toAsset} on DeepBook`;
  }
  if (leg.kind === 'spot_aggregator_swap') {
    return `Swap ${leg.amount} ${leg.fromAsset} → ${leg.toAsset} (${leg.preferredProtocol || 'best aggregator'})`;
  }
  if (leg.kind === 'yield_deposit') {
    return `Deposit ${leg.amount} ${leg.asset} into ${leg.protocol}`;
  }
  if (leg.kind === 'prediction_buy_shares') {
    return `Bet ${leg.amountSui} SUI on outcome #${leg.outcomeIndex} (${leg.marketId.slice(0, 8)}…)`;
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
  const attachTrace = deps.attachTraceLink ?? attachIWalletTraceLink;
  const resolveSwapRoute = deps.resolveSwapRoute ?? resolveDeepBookSwapRoute;
  const getSwapQuote = deps.getSwapQuote ?? getDeepBookQuote;
  const resolveSwapMarket = deps.resolveSwapMarketParams ?? resolveDeepBookSwapMarketParams;
  const resolveLimitPlan = deps.resolveLimitOrderPlan ?? resolveDeepBookLimitOrderPlan;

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

  const legSummaries: string[] = [];
  let identityId = '';
  let agentName = params.agentName || '';
  let withdrawnCount = 0;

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
      ? await assembleWithProof(tx, {
          agentName: agentName || undefined,
          asset: req.asset,
          amount: req.amount,
          amountInBaseUnits: req.amountInBaseUnits,
          recipientAddress: req.recipientAddress,
          autoAllowlist: req.autoAllowlist,
          skipStaging,
          deferUnstage: true,
          nonceHex: clientProof.nonceHex,
          proofBytesHex: clientProof.proofBytesHex,
          publicInputsBytesHex: clientProof.publicInputsBytesHex,
        })
      : await buildWithdrawal(tx, {
          agentName: agentName || undefined,
          asset: req.asset,
          amount: req.amount,
          amountInBaseUnits: req.amountInBaseUnits,
          recipientAddress: req.recipientAddress,
          autoAllowlist: req.autoAllowlist,
          skipStaging,
          deferUnstage: true,
        });

    withdrawnCount += 1;
    identityId = zkRes.identityId || identityId;
    agentName = zkRes.agent?.name || agentName;
    const resolvedCoinType = String(zkRes.resolvedAsset?.coinType || req.asset);
    const resolvedBagKey = String(zkRes.resolvedBagKey || resolvedCoinType);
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
      appendTransfer(tx, {
        withdrawnCoin: zkRes.withdrawnCoin,
        recipientAddress: leg.recipientAddress,
      });
      continue;
    }

    if (leg.kind === 'deepbook_swap') {
      const route: DeepBookSwapRoute = resolveSwapRoute({
        fromAsset: leg.fromAsset,
        toAsset: leg.toAsset,
        poolKey: leg.poolKey,
      });
      const quote: DeepBookQuoteResult = await getSwapQuote({
        fromAsset: route.fromCoin,
        toAsset: route.toCoin,
        amount: leg.amount,
        poolKey: route.poolKey,
        slippageBps: leg.slippageBps,
        payWithDeep: leg.payWithDeep,
      });
      if (quote.estimatedOutput <= 0) {
        throw new Error(
          `DeepBook pool ${route.poolKey} currently has no fillable liquidity for ${quote.inputAmount} ${route.fromCoin}.`
        );
      }
      const amountBaseUnits = toBaseUnitsBigInt(quote.inputAmount, route.fromMeta.decimals);
      const zkRes = await withdrawLeg(i, {
        asset: route.fromMeta.type,
        amountInBaseUnits: amountBaseUnits,
      });
      const { balanceManagerId, safeBidBaseQty } = await resolveSwapMarket({
        identityId: zkRes.identityId,
        route,
        quote,
      });
      const swapFrag = appendSwap(tx, {
        identityId: zkRes.identityId,
        route,
        quote,
        withdrawnCoin: zkRes.withdrawnCoin,
        balanceManagerId,
        safeBidBaseQty,
        returnProceedsToVault: leg.returnProceedsToVault !== false,
      });
      if (leg.returnProceedsToVault === false) {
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
      const [posObj] = tx.moveCall({
        target: `${leg.packageId}::market::buy_shares`,
        arguments: [
          tx.object(leg.marketId),
          tx.pure.u64(BigInt(leg.outcomeIndex)),
          zkRes.withdrawnCoin,
          tx.pure.u64(BigInt(leg.minSharesOut || '1')),
        ],
      });
      tx.transferObjects([posObj], tx.pure.address(gasStationAddress));
      continue;
    }

    if (leg.kind === 'spot_aggregator_swap' || leg.kind === 'yield_deposit') {
      throw new Error(
        `Atomic fusion leg "${leg.kind}" requires sequential saga execution on Sui Testnet via the Per-IIdentity Transaction Queue.`
      );
    }
  }

  // Epilogue 1: surface leftover staged change back to vault address once per distinct withdrawn coinType
  const unstagedCoinTypes: string[] = [];
  for (const entry of deferredUnstages.values()) {
    appendUnstage(tx, entry);
    unstagedCoinTypes.push(entry.coinType);
  }

  // Epilogue 2: attach a single on-chain trace link tying all legs to the iWallet identity
  if (identityId) {
    attachTrace(
      tx,
      identityId,
      'orchestrator',
      'atomic_ptb',
      `${params.legs.length} legs: ${legSummaries.join(' + ').slice(0, 180)}`
    );
  }

  return {
    identityId,
    agentName,
    legSummaries,
    withdrawnCount,
    unstagedCoinTypes,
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
  deps?: AtomicPtbDeps;
}): Promise<PreparedPtbBundleResult | AtomicPtbExecutionResult> {
  if (!Array.isArray(params.legs) || params.legs.length < 2) {
    throw new Error('Atomic PTB bundle requires at least 2 legs.');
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

  if (!effectiveClientProofs && custodyMode === 'user-machine') {
    const proofRequests: PendingZkBundleProofRequest[] = [];
    const loopbackProofs: PtbClientLegProof[] = [];
    let allProvenViaLoopback = true;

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
        const quote = await getSwapQuote({
          fromAsset: route.fromCoin,
          toAsset: route.toCoin,
          amount: leg.amount,
          poolKey: route.poolKey,
          slippageBps: leg.slippageBps,
          payWithDeep: leg.payWithDeep,
        });
        withdrawalReq = {
          action: 'deepbook_swap',
          asset: route.fromMeta.type,
          amountInBaseUnits: toBaseUnitsBigInt(quote.inputAmount, route.fromMeta.decimals),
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
      const legsSummary = params.legs.map(describePtbLeg);
      const summary = `Atomic PTB (${params.legs.length} steps): ${legsSummary.join(' · ')}`;
      const firstReq = proofRequests[0];

      const pendingZkBundle = await createSignedZkBundleToken({
        sub: subKey,
        agentName: agent.name,
        identityId,
        identityHashHex: firstReq?.identityHashHex || agent.identity_hash_hex,
        identityHashLeHex: firstReq?.identityHashLeHex || '',
        summary,
        legsSummary,
        legs: params.legs as unknown as Array<Record<string, any>>,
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
        amountHuman: `${params.legs.length} atomic steps`,
        recipient: firstReq?.recipient || identityId,
        nonceHex: firstReq?.nonceHex || '',
        intentHashHex: firstReq?.intentHashHex || '',
        actionPayload: {
          legs: params.legs,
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
        message: `Taking care of all ${params.legs.length} steps together right now.`,
      };
    }
  }

  return withLock(identityId || agent.name, async () => {
    const tx = new Transaction();
    const assembled = await assembleAtomicPtb(tx, {
      legs: params.legs,
      clientProofs: effectiveClientProofs,
      agentName: agent.name,
      deps,
    });

    let dryRunChecked = false;
    if (params.dryRunBeforeExecute) {
      const sim = await dryRunAtomicPtb(tx, gasStationAddress, deps);
      dryRunChecked = true;
      if (!sim.ok) {
        throw new Error(`Atomic PTB dry-run failed before submission: ${sim.error || 'Unknown error'}`);
      }
    }

    let gasBudgetMist: bigint | undefined;
    if (!deps.sponsorAndSign && identityId) {
      const reimb = await tryAppendVaultGasReimbursementToTx(tx, {
        agentName: agent.name,
        identityId,
        actionLabel: 'atomic_ptb_bundle',
      });
      gasBudgetMist = reimb.recommendedBudgetMist;
    }

    const res: any = await sponsorAndSign(tx, {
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
    const suiscanUrl = `https://suiscan.xyz/testnet/tx/${digest}`;
    const summary = `Executed ${params.legs.length} actions atomically in 1 Sui PTB: ${assembled.legSummaries.join(' · ')}`;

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
        amountFormatted: `${params.legs.length} legs`,
        counterpartyAddress: null,
        summary,
        metadata: {
          legs: params.legs,
          legsSummary: assembled.legSummaries,
          withdrawnCount: assembled.withdrawnCount,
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
    };
  });
}
