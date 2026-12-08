import crypto from 'node:crypto';
import { type AuthUser } from '../auth/user-context.js';
import {
  canonicalCoinTypeKey,
  fetchOnChainIWalletForAddress,
  findIWalletAgentStrict,
  listAllCoinPoliciesOnChain,
  listTrustedRecipientsOnChain,
  resolveIWalletCoinType,
  type OnChainCoinPolicy,
  type OnChainTrustedRecipient,
} from '../iwallet_zk.js';
import {
  getLiveVaultNonZeroHoldings,
  prepareIWalletOwnerBulkSend,
  type BulkOwnerSendRecipientInput,
} from '../account/account-lifecycle.js';
import {
  prepareOrExecuteAtomicPtbBundle,
  type PtbTransferLeg,
} from '../orchestrator/ptb-assembler.js';
import { recordAssetTransfer, recordVaultTransaction } from '../db.js';
import { getBulkPayoutDraftFromDb, saveBulkPayoutDraftToDb } from '../user_data.js';
import {
  resolveTransferRecipient,
  shortSuiAddress,
  type PlatformRecipientResolution,
  type SuiNSResolveResultLike,
} from '../suins_match.js';
import { resolveContactAliasFromMemoryDb } from '../mcp/tools/transfer-coin.tool.js';

export const MAX_ZK_ATOMIC_BULK_RECIPIENTS = 20;
export const MAX_TOTAL_BULK_RECIPIENTS = 150;

export interface BulkPayoutItemInput {
  recipient: string;
  amount?: number | string;
  amountRaw?: string;
  asset?: string;
  note?: string;
}

export interface ResolvedBulkPayoutItem {
  id: string;
  rawRecipient: string;
  recipientAddress: string;
  recipientDisplay: string;
  recipientDomain: string | null;
  recipientType:
    | 'platform_suins'
    | 'external_suins'
    | 'platform_vault_address'
    | 'platform_address'
    | 'external_address';
  isExternal: boolean;
  shortAddress: string;
  asset: string;
  coinType: string;
  decimals: number;
  amount: string;
  amountRaw: string;
  amountFormatted: string;
  isTrustedAllowlisted: boolean;
  note?: string;
}

export interface UnresolvedBulkPayoutItem {
  rawRecipient: string;
  asset: string;
  amount?: string;
  reason: 'platform_fuzzy' | 'not_found' | 'invalid_address' | 'invalid_amount';
  message: string;
  suggestions?: Array<{ label: string; name: string; address: string }>;
}

export interface BulkAssetTotal {
  coinType: string;
  symbol: string;
  decimals: number;
  totalRaw: string;
  totalFormatted: string;
  recipientCount: number;
  trustedRecipientCount: number;
  nonTrustedTotalRaw: string;
  nonTrustedTotalFormatted: string;
  availableRaw?: string;
  availableFormatted?: string;
  sufficientBalance?: boolean;
}

export interface BulkPayoutDraft {
  draftId: string;
  title?: string;
  items: ResolvedBulkPayoutItem[];
  updatedAt: string;
}

export interface BulkPolicyAssessment {
  canExecuteAutonomously: boolean;
  requiresPasskey: boolean;
  reason?: string;
  trustedCount: number;
  nonTrustedCount: number;
}

export interface BulkTransferDeps {
  findAgentFn?: typeof findIWalletAgentStrict;
  fetchOnChainIWalletFn?: typeof fetchOnChainIWalletForAddress;
  getLiveHoldingsFn?: typeof getLiveVaultNonZeroHoldings;
  listTrustedRecipientsFn?: typeof listTrustedRecipientsOnChain;
  listCoinPoliciesFn?: typeof listAllCoinPoliciesOnChain;
  resolveCoinTypeFn?: typeof resolveIWalletCoinType;
  resolveRecipientFn?: (raw: string) => Promise<PlatformRecipientResolution>;
  resolveExternalSuiNSFn?: (domain: string) => Promise<SuiNSResolveResultLike | null>;
  inspectAddressFn?: (address: string) => Promise<{
    address: string;
    isIWalletVault: boolean;
    agentName: string | null;
  }>;
  lookupContactAliasFn?: (raw: string, user: AuthUser) => Promise<string | null>;
  getDraftFn?: (user: AuthUser) => Promise<BulkPayoutDraft | null>;
  saveDraftFn?: (user: AuthUser, draft: BulkPayoutDraft | null) => Promise<void>;
  executeAtomicPtbFn?: typeof prepareOrExecuteAtomicPtbBundle;
  prepareOwnerBulkSendFn?: typeof prepareIWalletOwnerBulkSend;
  recordAssetTransferFn?: typeof recordAssetTransfer;
  recordVaultTxFn?: typeof recordVaultTransaction;
}

export function formatBaseUnitsHuman(raw: bigint, decimals: number, symbol: string): string {
  const safeDec = Math.max(0, Math.min(18, Math.floor(decimals)));
  if (safeDec === 0) return `${raw.toString()} ${symbol}`;
  const factor = 10n ** BigInt(safeDec);
  const whole = raw / factor;
  const frac = raw % factor;
  if (frac === 0n) return `${whole.toString()} ${symbol}`;
  const fracStr = frac.toString().padStart(safeDec, '0').replace(/0+$/, '');
  const trimmed = fracStr.length > 6 ? fracStr.slice(0, 6).replace(/0+$/, '') : fracStr;
  return trimmed ? `${whole.toString()}.${trimmed} ${symbol}` : `${whole.toString()} ${symbol}`;
}

export function parseDecimalAmountToBaseUnits(
  amount: number | string | undefined,
  amountRaw: string | undefined,
  decimals: number
): { raw: bigint; normalizedHuman: string } | null {
  if (amountRaw !== undefined && String(amountRaw).trim() !== '') {
    const cleanRaw = String(amountRaw).trim();
    if (!/^\d+$/.test(cleanRaw)) return null;
    const raw = BigInt(cleanRaw);
    if (raw <= 0n) return null;
    const factor = 10n ** BigInt(Math.max(0, decimals));
    const whole = raw / factor;
    const frac = raw % factor;
    const fracStr =
      decimals > 0 && frac > 0n ? frac.toString().padStart(decimals, '0').replace(/0+$/, '') : '';
    return {
      raw,
      normalizedHuman: fracStr ? `${whole.toString()}.${fracStr}` : whole.toString(),
    };
  }

  if (amount === undefined || amount === null) return null;
  const rawStr = String(amount).trim().replace(/,/g, '');
  if (!rawStr) return null;
  const match = rawStr.match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;

  const wholePart = match[1]!;
  const fracPart = match[2] || '';
  if (fracPart.length > decimals) {
    // Allow slightly more decimal places only if trailing digits are zeros; otherwise truncate safely
    const extra = fracPart.slice(decimals);
    if (!/^0*$/.test(extra)) {
      const kept = fracPart.slice(0, decimals);
      const padded = kept.padEnd(decimals, '0');
      const raw = BigInt(wholePart) * 10n ** BigInt(decimals) + BigInt(padded || '0');
      if (raw <= 0n) return null;
      return {
        raw,
        normalizedHuman: kept.replace(/0+$/, '') ? `${wholePart}.${kept.replace(/0+$/, '')}` : wholePart,
      };
    }
  }
  const paddedFrac = fracPart.slice(0, decimals).padEnd(decimals, '0');
  const raw = BigInt(wholePart) * 10n ** BigInt(decimals) + BigInt(paddedFrac || '0');
  if (raw <= 0n) return null;
  const cleanFrac = fracPart.slice(0, decimals).replace(/0+$/, '');
  return {
    raw,
    normalizedHuman: cleanFrac ? `${wholePart}.${cleanFrac}` : wholePart,
  };
}

/**
 * Splits `totalRaw` across `count` recipients in exact integer base units.
 * Any remainder (0..count-1 base units) is distributed +1 unit to the earliest recipients so
 * `sum(parts) === totalRaw` with zero rounding loss.
 */
export function splitBaseUnitsEqually(totalRaw: bigint, count: number): bigint[] {
  if (count <= 0) throw new Error('Split recipient count must be positive.');
  if (totalRaw <= 0n) throw new Error('Total split amount must be greater than 0.');
  const n = BigInt(count);
  const base = totalRaw / n;
  const rem = totalRaw % n;
  if (base <= 0n) {
    throw new Error('Total amount is too small to split across that many recipients.');
  }
  const parts: bigint[] = [];
  for (let i = 0; i < count; i += 1) {
    parts.push(BigInt(i) < rem ? base + 1n : base);
  }
  return parts;
}

function normalizeMatchToken(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '');
}

function itemMatchesSelector(item: ResolvedBulkPayoutItem, selector: string, idx1Based: number): boolean {
  const s = String(selector || '').trim();
  if (!s) return false;
  const indexMatch = s.match(/^#?(\d+)$/);
  if (indexMatch) {
    return Number(indexMatch[1]) === idx1Based;
  }
  const norm = normalizeMatchToken(s);
  if (!norm) return false;
  if (item.id.toLowerCase() === norm) return true;
  if (item.recipientAddress.toLowerCase() === norm) return true;
  if (item.recipientAddress.toLowerCase().startsWith(norm) && norm.length >= 6) return true;
  if (normalizeMatchToken(item.rawRecipient) === norm) return true;
  if (normalizeMatchToken(item.recipientDisplay) === norm) return true;
  if (item.recipientDomain) {
    const domLower = item.recipientDomain.toLowerCase();
    const domLabel = domLower.split('.')[0] || '';
    if (domLower === norm || domLabel === norm) return true;
  }
  return false;
}

export class BulkTransferService {
  private async readDraft(user: AuthUser, deps?: BulkTransferDeps): Promise<BulkPayoutDraft | null> {
    if (deps?.getDraftFn) return deps.getDraftFn(user);
    return getBulkPayoutDraftFromDb<BulkPayoutDraft>({
      userAddress: user.address,
      gmail: user.gmail,
    });
  }

  private async writeDraft(
    user: AuthUser,
    draft: BulkPayoutDraft | null,
    deps?: BulkTransferDeps
  ): Promise<void> {
    if (deps?.saveDraftFn) {
      await deps.saveDraftFn(user, draft);
      return;
    }
    await saveBulkPayoutDraftToDb({
      userAddress: user.address,
      gmail: user.gmail,
      draft,
    });
  }

  private async loadVaultContext(user: AuthUser, deps?: BulkTransferDeps) {
    const findAgent = deps?.findAgentFn ?? findIWalletAgentStrict;
    const fetchOnChain = deps?.fetchOnChainIWalletFn ?? fetchOnChainIWalletForAddress;
    const listTrusted = deps?.listTrustedRecipientsFn ?? listTrustedRecipientsOnChain;
    const listCoinPolicies = deps?.listCoinPoliciesFn ?? listAllCoinPoliciesOnChain;
    const getHoldings = deps?.getLiveHoldingsFn ?? getLiveVaultNonZeroHoldings;

    const agent = await findAgent(user.address || user.agentId || user.gmail);
    const identityId = agent?.identity_id || user.agentId || '';
    if (!identityId) {
      return {
        agent: null,
        identityId: '',
        onChain: null,
        trustedRecipients: [] as OnChainTrustedRecipient[],
        trustedSet: new Set<string>(),
        coinPolicies: [] as OnChainCoinPolicy[],
        holdings: [] as Awaited<ReturnType<typeof getLiveVaultNonZeroHoldings>>,
      };
    }

    const [onChain, trustedRecipients, coinPolicies] = await Promise.all([
      fetchOnChain(identityId).catch(() => null),
      listTrusted(identityId).catch(() => [] as OnChainTrustedRecipient[]),
      listCoinPolicies(identityId).catch(() => [] as OnChainCoinPolicy[]),
    ]);

    const holdings = onChain
      ? await getHoldings(identityId, onChain.stagedBagId, onChain.stagedBagSize).catch(() => [])
      : [];

    const trustedSet = new Set<string>(
      trustedRecipients
        .filter((t) => !t.isExpired)
        .map((t) => t.recipient.trim().toLowerCase())
    );
    trustedSet.add(identityId.trim().toLowerCase());

    return {
      agent,
      identityId,
      onChain,
      trustedRecipients,
      trustedSet,
      coinPolicies,
      holdings,
    };
  }

  private async resolveEntries(
    inputs: BulkPayoutItemInput[],
    user: AuthUser,
    selfVaultId: string | null,
    trustedSet: ReadonlySet<string>,
    deps?: BulkTransferDeps
  ): Promise<{
    resolved: ResolvedBulkPayoutItem[];
    unresolved: UnresolvedBulkPayoutItem[];
  }> {
    const resolveCoin = deps?.resolveCoinTypeFn ?? resolveIWalletCoinType;
    const lookupAlias =
      deps?.lookupContactAliasFn ??
      (deps?.resolveRecipientFn ? undefined : resolveContactAliasFromMemoryDb);
    const coinCache = new Map<string, Awaited<ReturnType<typeof resolveIWalletCoinType>>>();

    const getCoinMeta = async (assetRaw: string) => {
      const key = (assetRaw || 'SUI').trim() || 'SUI';
      const cached = coinCache.get(key.toLowerCase());
      if (cached) return cached;
      const meta = await resolveCoin(key);
      coinCache.set(key.toLowerCase(), meta);
      return meta;
    };

    const resolved: ResolvedBulkPayoutItem[] = [];
    const unresolved: UnresolvedBulkPayoutItem[] = [];

    for (const entry of inputs) {
      const rawRecipient = String(entry.recipient || '').trim();
      const assetStr = String(entry.asset || 'SUI').trim() || 'SUI';
      if (!rawRecipient) {
        unresolved.push({
          rawRecipient: '(empty)',
          asset: assetStr.toUpperCase(),
          amount: entry.amount !== undefined ? String(entry.amount) : undefined,
          reason: 'invalid_address',
          message: 'Recipient is empty.',
        });
        continue;
      }

      let coinMeta: Awaited<ReturnType<typeof resolveIWalletCoinType>>;
      try {
        coinMeta = await getCoinMeta(assetStr);
      } catch (err) {
        unresolved.push({
          rawRecipient,
          asset: assetStr.toUpperCase(),
          amount: entry.amount !== undefined ? String(entry.amount) : undefined,
          reason: 'invalid_amount',
          message: err instanceof Error ? err.message : `Unsupported asset "${assetStr}".`,
        });
        continue;
      }

      const parsedAmt = parseDecimalAmountToBaseUnits(entry.amount, entry.amountRaw, coinMeta.decimals);
      if (!parsedAmt) {
        unresolved.push({
          rawRecipient,
          asset: coinMeta.symbol,
          amount: entry.amount !== undefined ? String(entry.amount) : undefined,
          reason: 'invalid_amount',
          message: `Missing or non-positive ${coinMeta.symbol} amount for "${rawRecipient}".`,
        });
        continue;
      }

      const resolveOne = (candidate: string) =>
        resolveTransferRecipient(candidate, {
          selfVaultId,
          resolvePlatformFn: deps?.resolveRecipientFn,
          resolveExternalSuiNSFn: deps?.resolveExternalSuiNSFn,
          inspectAddressFn: deps?.inspectAddressFn,
        });

      let res = await resolveOne(rawRecipient);
      if (
        (res.status === 'not_found' || res.status === 'platform_fuzzy') &&
        lookupAlias &&
        !rawRecipient.startsWith('0x') &&
        !rawRecipient.toLowerCase().endsWith('.sui')
      ) {
        const aliasTarget = await lookupAlias(rawRecipient, user).catch(() => null);
        if (aliasTarget) {
          res = await resolveOne(aliasTarget);
        }
      }

      if (res.status === 'platform_exact') {
        const addrLower = res.targetAddress.toLowerCase();
        resolved.push({
          id: crypto.randomUUID().slice(0, 8),
          rawRecipient,
          recipientAddress: res.targetAddress,
          recipientDisplay: res.displayLabel,
          recipientDomain: res.domain,
          recipientType: 'platform_suins',
          isExternal: false,
          shortAddress: res.shortAddress,
          asset: coinMeta.symbol,
          coinType: coinMeta.coinType,
          decimals: coinMeta.decimals,
          amount: parsedAmt.normalizedHuman,
          amountRaw: parsedAmt.raw.toString(),
          amountFormatted: formatBaseUnitsHuman(parsedAmt.raw, coinMeta.decimals, coinMeta.symbol),
          isTrustedAllowlisted: trustedSet.has(addrLower),
          ...(entry.note ? { note: entry.note.trim() } : {}),
        });
      } else if (res.status === 'external_suins') {
        const addrLower = res.targetAddress.toLowerCase();
        resolved.push({
          id: crypto.randomUUID().slice(0, 8),
          rawRecipient,
          recipientAddress: res.targetAddress,
          recipientDisplay: res.displayLabel,
          recipientDomain: res.domain,
          recipientType: 'external_suins',
          isExternal: res.isExternal,
          shortAddress: res.shortAddress,
          asset: coinMeta.symbol,
          coinType: coinMeta.coinType,
          decimals: coinMeta.decimals,
          amount: parsedAmt.normalizedHuman,
          amountRaw: parsedAmt.raw.toString(),
          amountFormatted: formatBaseUnitsHuman(parsedAmt.raw, coinMeta.decimals, coinMeta.symbol),
          isTrustedAllowlisted: trustedSet.has(addrLower),
          ...(entry.note ? { note: entry.note.trim() } : {}),
        });
      } else if (res.status === 'address') {
        const addrLower = res.targetAddress.toLowerCase();
        resolved.push({
          id: crypto.randomUUID().slice(0, 8),
          rawRecipient,
          recipientAddress: res.targetAddress,
          recipientDisplay: res.displayLabel,
          recipientDomain: null,
          recipientType: res.recipientType,
          isExternal: res.isExternal,
          shortAddress: res.shortAddress,
          asset: coinMeta.symbol,
          coinType: coinMeta.coinType,
          decimals: coinMeta.decimals,
          amount: parsedAmt.normalizedHuman,
          amountRaw: parsedAmt.raw.toString(),
          amountFormatted: formatBaseUnitsHuman(parsedAmt.raw, coinMeta.decimals, coinMeta.symbol),
          isTrustedAllowlisted: trustedSet.has(addrLower),
          ...(entry.note ? { note: entry.note.trim() } : {}),
        });
      } else if (res.status === 'platform_fuzzy') {
        const top = res.suggestions[0];
        unresolved.push({
          rawRecipient,
          asset: coinMeta.symbol,
          amount: parsedAmt.normalizedHuman,
          reason: 'platform_fuzzy',
          message: top
            ? `"${rawRecipient}" was not found exactly. Did you mean @${top.label} (${top.name})?`
            : `"${rawRecipient}" was not found on-chain.`,
          suggestions: res.suggestions.slice(0, 3).map((s) => ({
            label: s.label,
            name: s.name,
            address: s.address || '',
          })),
        });
      } else if (res.status === 'invalid_address') {
        unresolved.push({
          rawRecipient,
          asset: coinMeta.symbol,
          amount: parsedAmt.normalizedHuman,
          reason: 'invalid_address',
          message: res.message,
        });
      } else {
        unresolved.push({
          rawRecipient,
          asset: coinMeta.symbol,
          amount: parsedAmt.normalizedHuman,
          reason: 'not_found',
          message:
            res.reason === 'external_suins_not_found'
              ? `External SuiNS domain "${res.candidateDomain}" is not registered on Sui Testnet.`
              : `Platform user "@${res.label || rawRecipient}" (${res.candidateDomain}) is not registered on iWallet yet.`,
        });
      }
    }

    return { resolved, unresolved };
  }

  private summarizeAndEvaluate(params: {
    items: ResolvedBulkPayoutItem[];
    holdings: Awaited<ReturnType<typeof getLiveVaultNonZeroHoldings>>;
    onChain: Awaited<ReturnType<typeof fetchOnChainIWalletForAddress>> | null;
    coinPolicies: OnChainCoinPolicy[];
    trustedSet: ReadonlySet<string>;
  }): {
    totalsByAsset: BulkAssetTotal[];
    insufficientAssets: BulkAssetTotal[];
    policyAssessment: BulkPolicyAssessment;
  } {
    const groups = new Map<
      string,
      {
        coinType: string;
        symbol: string;
        decimals: number;
        totalRaw: bigint;
        nonTrustedTotalRaw: bigint;
        recipientCount: number;
        trustedRecipientCount: number;
      }
    >();

    for (const item of params.items) {
      const isTrusted = params.trustedSet.has(item.recipientAddress.toLowerCase());
      item.isTrustedAllowlisted = isTrusted;
      const key = canonicalCoinTypeKey(item.coinType);
      const amt = BigInt(item.amountRaw);
      const prev = groups.get(key);
      if (prev) {
        prev.totalRaw += amt;
        if (!isTrusted) prev.nonTrustedTotalRaw += amt;
        prev.recipientCount += 1;
        if (isTrusted) prev.trustedRecipientCount += 1;
      } else {
        groups.set(key, {
          coinType: item.coinType,
          symbol: item.asset,
          decimals: item.decimals,
          totalRaw: amt,
          nonTrustedTotalRaw: isTrusted ? 0n : amt,
          recipientCount: 1,
          trustedRecipientCount: isTrusted ? 1 : 0,
        });
      }
    }

    const totalsByAsset: BulkAssetTotal[] = [];
    const insufficientAssets: BulkAssetTotal[] = [];

    for (const [canonKey, g] of groups.entries()) {
      const availRaw = params.holdings
        .filter((h) => canonicalCoinTypeKey(h.coinType) === canonKey)
        .reduce((acc, h) => acc + BigInt(h.totalRaw || '0'), 0n);
      const hasHoldingsInfo = params.onChain !== null;
      const sufficientBalance = hasHoldingsInfo ? availRaw >= g.totalRaw : undefined;
      const entry: BulkAssetTotal = {
        coinType: g.coinType,
        symbol: g.symbol,
        decimals: g.decimals,
        totalRaw: g.totalRaw.toString(),
        totalFormatted: formatBaseUnitsHuman(g.totalRaw, g.decimals, g.symbol),
        recipientCount: g.recipientCount,
        trustedRecipientCount: g.trustedRecipientCount,
        nonTrustedTotalRaw: g.nonTrustedTotalRaw.toString(),
        nonTrustedTotalFormatted: formatBaseUnitsHuman(g.nonTrustedTotalRaw, g.decimals, g.symbol),
        ...(hasHoldingsInfo
          ? {
              availableRaw: availRaw.toString(),
              availableFormatted: formatBaseUnitsHuman(availRaw, g.decimals, g.symbol),
              sufficientBalance,
            }
          : {}),
      };
      totalsByAsset.push(entry);
      if (sufficientBalance === false) {
        insufficientAssets.push(entry);
      }
    }

    const trustedCount = params.items.filter((i) => i.isTrustedAllowlisted).length;
    const nonTrustedCount = params.items.length - trustedCount;

    let requiresPasskey = false;
    let reason: string | undefined;

    if (params.items.length > MAX_ZK_ATOMIC_BULK_RECIPIENTS) {
      requiresPasskey = true;
      reason = `Batch has ${params.items.length} recipients (above the ${MAX_ZK_ATOMIC_BULK_RECIPIENTS}-leg ZK proof batch threshold); using 1-tap Passkey Direct Batch Send settles all ${params.items.length} recipients in a single atomic Sui PTB.`;
    } else if (params.onChain?.activePolicy) {
      const master = params.onChain.activePolicy;
      if (master.isExpired) {
        requiresPasskey = true;
        reason = 'Your agent spending policy has expired; Passkey Direct Batch Send can execute immediately.';
      } else if (nonTrustedCount > 0) {
        // Check legacy allow_recipients restriction for non-trusted recipients
        if (master.allowRecipients.length > 0) {
          const allowedSet = new Set(master.allowRecipients.map((a) => a.toLowerCase()));
          const blocked = params.items.find(
            (item) => !item.isTrustedAllowlisted && !allowedSet.has(item.recipientAddress.toLowerCase())
          );
          if (blocked) {
            requiresPasskey = true;
            reason = `Recipient ${blocked.recipientDomain || blocked.shortAddress} is not on the restricted policy allowlist.`;
          }
        }

        if (!requiresPasskey) {
          // Exact mirror of prototype.move::withdraw_with_proof_v2:
          // - Coins with a dedicated CoinPolicyCap consume that CoinPolicyCap's remaining budget.
          // - Coins without a dedicated CoinPolicyCap share the master active_policy remaining budget.
          const coinPolicyByCanon = new Map<string, OnChainCoinPolicy>();
          for (const cp of params.coinPolicies) {
            coinPolicyByCanon.set(canonicalCoinTypeKey(cp.coinType), cp);
          }

          let masterNonTrustedSum = 0n;
          const masterRemaining = BigInt(master.remainingMist || '0');

          for (const assetTotal of totalsByAsset) {
            const nonTrustedRaw = BigInt(assetTotal.nonTrustedTotalRaw);
            if (nonTrustedRaw <= 0n) continue;

            const dedicated = coinPolicyByCanon.get(canonicalCoinTypeKey(assetTotal.coinType));
            if (dedicated) {
              if (dedicated.isExpired) {
                requiresPasskey = true;
                reason = `Your ${assetTotal.symbol} agent spending policy has expired.`;
                break;
              }
              const rem = BigInt(dedicated.remainingRaw || '0');
              if (nonTrustedRaw > rem) {
                requiresPasskey = true;
                reason = `Non-trusted ${assetTotal.symbol} total (${assetTotal.nonTrustedTotalFormatted}) exceeds remaining ${assetTotal.symbol} agent cap (${formatBaseUnitsHuman(
                  rem,
                  assetTotal.decimals,
                  assetTotal.symbol
                )}).`;
                break;
              }
            } else {
              masterNonTrustedSum += nonTrustedRaw;
            }
          }

          if (!requiresPasskey && masterNonTrustedSum > masterRemaining) {
            requiresPasskey = true;
            reason = `Total non-trusted payout exceeds your remaining agent spending cap (${formatBaseUnitsHuman(
              masterRemaining,
              9,
              'SUI'
            )} remaining).`;
          }
        }
      }
    }

    return {
      totalsByAsset,
      insufficientAssets,
      policyAssessment: {
        canExecuteAutonomously: !requiresPasskey && insufficientAssets.length === 0,
        requiresPasskey,
        reason,
        trustedCount,
        nonTrustedCount,
      },
    };
  }

  /**
   * Conversational payout list management: add, set, update, remove, split_equal, view, or clear.
   * Persists the validated draft per user across turns & isolated MCP subprocesses.
   */
  async managePayoutList(
    params: {
      action: 'add' | 'set' | 'update' | 'remove' | 'split_equal' | 'view' | 'clear';
      title?: string;
      items?: BulkPayoutItemInput[];
      /** Used by `split_equal`: total human amount to split across `recipients` (or existing draft). */
      totalAmount?: number | string;
      /** Asset for `split_equal` (default 'SUI'). */
      asset?: string;
      /** Recipients for `split_equal` (optional — defaults to current draft recipients if omitted). */
      recipients?: string[];
      /** Selector for `update` or `remove` (e.g. "@david", "0x...", "#1"). */
      target?: string;
      /** Multiple selectors for `remove`. */
      targets?: string[];
      /** New amount for `update`. */
      newAmount?: number | string;
      /** New asset for `update`. */
      newAsset?: string;
      /** New note for `update`. */
      newNote?: string;
      /** If true when `action='add'`, merges amounts for duplicate (recipient, asset) pairs instead of replacing. */
      mergeDuplicates?: boolean;
    },
    user: AuthUser,
    deps?: BulkTransferDeps
  ) {
    if (params.action === 'clear') {
      await this.writeDraft(user, null, deps);
      return {
        status: 'DRAFT_CLEARED',
        action: 'clear',
        itemCount: 0,
        items: [] as ResolvedBulkPayoutItem[],
        totalsByAsset: [] as BulkAssetTotal[],
        message: 'Cleared your bulk payout list.',
      };
    }

    const vaultCtx = await this.loadVaultContext(user, deps);
    const existing = await this.readDraft(user, deps);
    let currentItems: ResolvedBulkPayoutItem[] = existing?.items ? [...existing.items] : [];
    let title = params.title || existing?.title;
    let unresolved: UnresolvedBulkPayoutItem[] = [];
    const removedLabels: string[] = [];

    if (params.action === 'set' || params.action === 'add') {
      const incoming = Array.isArray(params.items) ? params.items : [];
      if (incoming.length === 0) {
        return {
          status: 'INVALID_INPUT',
          action: params.action,
          message: 'Provide at least one recipient and amount to add to the bulk payout list.',
          itemCount: currentItems.length,
          items: currentItems,
        };
      }
      const { resolved, unresolved: bad } = await this.resolveEntries(
        incoming,
        user,
        vaultCtx.identityId || null,
        vaultCtx.trustedSet,
        deps
      );
      unresolved = bad;

      if (params.action === 'set') {
        currentItems = resolved;
      } else {
        for (const item of resolved) {
          const dupIdx = currentItems.findIndex(
            (existingItem) =>
              existingItem.recipientAddress.toLowerCase() === item.recipientAddress.toLowerCase() &&
              canonicalCoinTypeKey(existingItem.coinType) === canonicalCoinTypeKey(item.coinType)
          );
          if (dupIdx >= 0 && params.mergeDuplicates !== false) {
            const prev = currentItems[dupIdx]!;
            const combinedRaw = BigInt(prev.amountRaw) + BigInt(item.amountRaw);
            const parsed = parseDecimalAmountToBaseUnits(
              undefined,
              combinedRaw.toString(),
              item.decimals
            );
            currentItems[dupIdx] = {
              ...prev,
              amountRaw: combinedRaw.toString(),
              amount: parsed?.normalizedHuman || prev.amount,
              amountFormatted: formatBaseUnitsHuman(combinedRaw, item.decimals, item.asset),
              note: item.note || prev.note,
            };
          } else {
            currentItems.push(item);
          }
        }
      }
    } else if (params.action === 'split_equal') {
      const assetStr = String(params.asset || 'SUI').trim() || 'SUI';
      const resolveCoin = deps?.resolveCoinTypeFn ?? resolveIWalletCoinType;
      const coinMeta = await resolveCoin(assetStr);
      const parsedTotal = parseDecimalAmountToBaseUnits(params.totalAmount, undefined, coinMeta.decimals);
      if (!parsedTotal) {
        return {
          status: 'INVALID_INPUT',
          action: 'split_equal',
          message: `Specify a positive total ${coinMeta.symbol} amount to split equally.`,
        };
      }

      const targetRecipients =
        Array.isArray(params.recipients) && params.recipients.length > 0
          ? params.recipients
          : currentItems.map((i) => i.recipientDomain || i.recipientAddress);

      if (targetRecipients.length === 0) {
        return {
          status: 'INVALID_INPUT',
          action: 'split_equal',
          message: 'Specify the list of recipients to split the total amount across.',
        };
      }

      const shares = splitBaseUnitsEqually(parsedTotal.raw, targetRecipients.length);
      const splitInputs: BulkPayoutItemInput[] = targetRecipients.map((recipient, idx) => ({
        recipient,
        amountRaw: shares[idx]!.toString(),
        asset: coinMeta.coinType,
      }));
      const { resolved, unresolved: bad } = await this.resolveEntries(
        splitInputs,
        user,
        vaultCtx.identityId || null,
        vaultCtx.trustedSet,
        deps
      );
      unresolved = bad;
      if (bad.length === 0) {
        currentItems = resolved;
      } else {
        // Keep partial valid entries only if we didn't have a prior draft; otherwise report unresolved cleanly
        if (currentItems.length === 0) {
          currentItems = resolved;
        }
      }
    } else if (params.action === 'update') {
      const selector = String(params.target || params.items?.[0]?.recipient || '').trim();
      if (!selector) {
        return {
          status: 'INVALID_INPUT',
          action: 'update',
          message: 'Specify which recipient (by @username, address, or #index) to update.',
          itemCount: currentItems.length,
          items: currentItems,
        };
      }
      const matchIdx = currentItems.findIndex((item, idx) =>
        itemMatchesSelector(item, selector, idx + 1)
      );
      if (matchIdx < 0) {
        return {
          status: 'TARGET_NOT_FOUND',
          action: 'update',
          message: `Could not find "${selector}" in your current bulk payout list.`,
          itemCount: currentItems.length,
          items: currentItems,
        };
      }

      const targetItem = currentItems[matchIdx]!;
      const nextAssetStr = params.newAsset || params.items?.[0]?.asset || targetItem.asset;
      const resolveCoin = deps?.resolveCoinTypeFn ?? resolveIWalletCoinType;
      const coinMeta = await resolveCoin(nextAssetStr);
      const nextAmountVal = params.newAmount ?? params.items?.[0]?.amount ?? targetItem.amount;
      const parsed = parseDecimalAmountToBaseUnits(nextAmountVal, undefined, coinMeta.decimals);
      if (!parsed) {
        return {
          status: 'INVALID_INPUT',
          action: 'update',
          message: `Invalid updated amount "${String(nextAmountVal)}" for ${targetItem.recipientDisplay}.`,
        };
      }
      currentItems[matchIdx] = {
        ...targetItem,
        asset: coinMeta.symbol,
        coinType: coinMeta.coinType,
        decimals: coinMeta.decimals,
        amount: parsed.normalizedHuman,
        amountRaw: parsed.raw.toString(),
        amountFormatted: formatBaseUnitsHuman(parsed.raw, coinMeta.decimals, coinMeta.symbol),
        ...(params.newNote !== undefined ? { note: params.newNote.trim() || undefined } : {}),
      };
    } else if (params.action === 'remove') {
      const selectors = [
        ...(params.target ? [params.target] : []),
        ...(Array.isArray(params.targets) ? params.targets : []),
      ]
        .map((s) => String(s || '').trim())
        .filter(Boolean);

      if (selectors.length === 0) {
        return {
          status: 'INVALID_INPUT',
          action: 'remove',
          message: 'Specify which recipient(s) to remove from your bulk payout list.',
          itemCount: currentItems.length,
          items: currentItems,
        };
      }

      const kept: ResolvedBulkPayoutItem[] = [];
      currentItems.forEach((item, idx) => {
        const hit = selectors.some((sel) => itemMatchesSelector(item, sel, idx + 1));
        if (hit) {
          removedLabels.push(item.recipientDomain || item.recipientDisplay || item.shortAddress);
        } else {
          kept.push(item);
        }
      });
      currentItems = kept;
    }

    if (currentItems.length > MAX_TOTAL_BULK_RECIPIENTS) {
      return {
        status: 'BULK_LIMIT_EXCEEDED',
        action: params.action,
        message: `Bulk payout lists support up to ${MAX_TOTAL_BULK_RECIPIENTS} recipients per atomic transaction (currently ${currentItems.length}).`,
      };
    }

    if (params.action !== 'view') {
      if (currentItems.length > 0) {
        await this.writeDraft(
          user,
          {
            draftId: existing?.draftId || `bulk_${crypto.randomUUID().slice(0, 8)}`,
            ...(title ? { title } : {}),
            items: currentItems,
            updatedAt: new Date().toISOString(),
          },
          deps
        );
      } else if (params.action === 'remove') {
        await this.writeDraft(user, null, deps);
      }
    }

    const evalRes = this.summarizeAndEvaluate({
      items: currentItems,
      holdings: vaultCtx.holdings,
      onChain: vaultCtx.onChain,
      coinPolicies: vaultCtx.coinPolicies,
      trustedSet: vaultCtx.trustedSet,
    });

    return {
      status: unresolved.length > 0 ? 'DRAFT_UPDATED_WITH_ISSUES' : 'DRAFT_READY',
      action: params.action,
      title: title || null,
      itemCount: currentItems.length,
      items: currentItems.map((it, idx) => ({
        index: idx + 1,
        recipient: it.recipientDomain || it.recipientDisplay,
        recipientAddress: it.recipientAddress,
        shortAddress: it.shortAddress,
        isExternal: it.isExternal,
        asset: it.asset,
        amount: it.amount,
        amountFormatted: it.amountFormatted,
        isTrustedAllowlisted: it.isTrustedAllowlisted,
        ...(it.note ? { note: it.note } : {}),
      })),
      ...(removedLabels.length > 0 ? { removed: removedLabels } : {}),
      ...(unresolved.length > 0 ? { unresolvedItems: unresolved } : {}),
      totalsByAsset: evalRes.totalsByAsset,
      insufficientAssets: evalRes.insufficientAssets,
      policyAssessment: evalRes.policyAssessment,
    };
  }

  /**
   * Atomically executes a bulk payout (from inline items, an equal-split spec, or the user's active draft).
   * - Validates ALL recipients, amounts, balances, and cumulative caps BEFORE touching the chain.
   * - Within cap / V8 Trusted Allowlist -> executes ALL recipients in 1 atomic Sui PTB via ZK proof.
   * - Above cap for non-trusted recipients (or >20 recipients or forcePasskey=true) -> prepares 1-tap
   *   Passkey Direct Batch Send (1 atomic Sui PTB for all recipients).
   */
  async executeBulkTransfer(
    params: {
      items?: BulkPayoutItemInput[];
      /** Optional one-shot equal split: split `splitTotalAmount` of `splitAsset` equally across `splitRecipients`. */
      splitTotalAmount?: number | string;
      splitAsset?: string;
      splitRecipients?: string[];
      /** If true, skips autonomous ZK path and prepares 1-tap Passkey Direct Batch Send directly. */
      forcePasskey?: boolean;
      /** Clear saved conversational draft after execution (default true when using draft). */
      clearDraftAfter?: boolean;
    },
    user: AuthUser,
    deps?: BulkTransferDeps
  ) {
    const vaultCtx = await this.loadVaultContext(user, deps);
    if (!vaultCtx.identityId || !vaultCtx.agent) {
      throw new Error(
        `Authenticated user (${user.gmail || user.address}) does not have an active Agent iWallet (IIdentityV2) yet. Complete onboarding first.`
      );
    }

    let itemsToExecute: ResolvedBulkPayoutItem[] = [];
    let usedSavedDraft = false;

    const hasEqualSplit =
      params.splitTotalAmount !== undefined &&
      Array.isArray(params.splitRecipients) &&
      params.splitRecipients.length > 0;
    const hasInlineItems = Array.isArray(params.items) && params.items.length > 0;

    if (hasEqualSplit) {
      const resolveCoin = deps?.resolveCoinTypeFn ?? resolveIWalletCoinType;
      const coinMeta = await resolveCoin(String(params.splitAsset || 'SUI').trim() || 'SUI');
      const parsedTotal = parseDecimalAmountToBaseUnits(
        params.splitTotalAmount,
        undefined,
        coinMeta.decimals
      );
      if (!parsedTotal) {
        return {
          status: 'NEEDS_AMOUNT_CLARIFICATION',
          message: `Specify a positive total ${coinMeta.symbol} amount to split.`,
        };
      }
      const shares = splitBaseUnitsEqually(parsedTotal.raw, params.splitRecipients!.length);
      const splitInputs: BulkPayoutItemInput[] = params.splitRecipients!.map((recipient, idx) => ({
        recipient,
        amountRaw: shares[idx]!.toString(),
        asset: coinMeta.coinType,
      }));
      const { resolved, unresolved } = await this.resolveEntries(
        splitInputs,
        user,
        vaultCtx.identityId,
        vaultCtx.trustedSet,
        deps
      );
      if (unresolved.length > 0) {
        return {
          status: 'NEEDS_RECIPIENT_CLARIFICATION',
          completedOnChain: false,
          unresolvedItems: unresolved,
          validCount: resolved.length,
          message: `Nothing was sent yet — ${unresolved.length} recipient${unresolved.length === 1 ? '' : 's'} need clarification: ${unresolved.map((u) => u.message).join(' ')}`,
        };
      }
      itemsToExecute = resolved;
    } else if (hasInlineItems) {
      const { resolved, unresolved } = await this.resolveEntries(
        params.items!,
        user,
        vaultCtx.identityId,
        vaultCtx.trustedSet,
        deps
      );
      if (unresolved.length > 0) {
        return {
          status: 'NEEDS_RECIPIENT_CLARIFICATION',
          completedOnChain: false,
          unresolvedItems: unresolved,
          validCount: resolved.length,
          message: `Nothing was sent yet — ${unresolved.length} entry${unresolved.length === 1 ? '' : ' entries'} need clarification: ${unresolved.map((u) => u.message).join(' ')}`,
        };
      }
      itemsToExecute = resolved;
    } else {
      const saved = await this.readDraft(user, deps);
      if (!saved || !Array.isArray(saved.items) || saved.items.length === 0) {
        return {
          status: 'EMPTY_PAYOUT_LIST',
          completedOnChain: false,
          message:
            'Your bulk payout list is currently empty. Tell me who you want to pay and how much (for example: "@david 0.5 SUI, @johnson 0.2 SUI") and I will send it right away.',
        };
      }
      itemsToExecute = saved.items;
      usedSavedDraft = true;
    }

    if (itemsToExecute.length > MAX_TOTAL_BULK_RECIPIENTS) {
      throw new Error(
        `BULK_LIMIT_EXCEEDED: At most ${MAX_TOTAL_BULK_RECIPIENTS} recipients can be paid in one atomic transaction (got ${itemsToExecute.length}).`
      );
    }

    const evalRes = this.summarizeAndEvaluate({
      items: itemsToExecute,
      holdings: vaultCtx.holdings,
      onChain: vaultCtx.onChain,
      coinPolicies: vaultCtx.coinPolicies,
      trustedSet: vaultCtx.trustedSet,
    });

    if (evalRes.insufficientAssets.length > 0) {
      const details = evalRes.insufficientAssets
        .map(
          (a) =>
            `${a.symbol}: needs ${a.totalFormatted} across ${a.recipientCount} recipient${a.recipientCount === 1 ? '' : 's'}, vault holds ${a.availableFormatted || `0 ${a.symbol}`}`
        )
        .join('; ');
      throw new Error(`INSUFFICIENT_IWALLET_BALANCE: Nothing was sent. ${details}.`);
    }

    const shouldUsePasskey = Boolean(params.forcePasskey || evalRes.policyAssessment.requiresPasskey);
    if (shouldUsePasskey) {
      const prepareBulk = deps?.prepareOwnerBulkSendFn ?? prepareIWalletOwnerBulkSend;
      const bulkInputs: BulkOwnerSendRecipientInput[] = itemsToExecute.map((item) => ({
        recipientAddress: item.recipientAddress,
        recipientDisplay: item.recipientDisplay,
        recipientDomain: item.recipientDomain,
        recipientType: item.recipientType,
        isExternal: item.isExternal,
        shortAddress: item.shortAddress,
        asset: item.coinType,
        amountRaw: item.amountRaw,
        ...(item.note ? { note: item.note } : {}),
      }));
      const prepared = await prepareBulk({ items: bulkInputs });
      return {
        status: 'REQUIRES_PASSKEY_DIRECT_SEND',
        completedOnChain: false,
        isBulk: true,
        reason: evalRes.policyAssessment.reason || 'Passkey Direct Batch Send requested.',
        recipientCount: itemsToExecute.length,
        totalsByAsset: evalRes.totalsByAsset,
        pendingOwnerSend: prepared,
        instruction: `Do NOT claim the bulk payout is sent yet. Tell the user clearly that ${
          evalRes.policyAssessment.reason
            ? `${evalRes.policyAssessment.reason} `
            : ''
        }their single atomic Passkey batch payout of ${prepared.amountFormatted} to ${itemsToExecute.length} recipients is ready, and ask them to tap "Authorize with Passkey" on screen to execute all ${itemsToExecute.length} transfers in 1 transaction.`,
      };
    }

    // Autonomous Atomic ZK PTB execution (1 Sui PTB for all N recipients!)
    const legs: PtbTransferLeg[] = itemsToExecute.map((item, idx) => ({
      kind: 'transfer',
      taskId: `bulk_${idx + 1}`,
      asset: item.coinType,
      amountInBaseUnits: item.amountRaw,
      recipientAddress: item.recipientAddress,
      ...(item.recipientDomain ? { recipientSuinsName: item.recipientDomain } : {}),
      autoAllowlist: true,
    }));

    const executeBundle = deps?.executeAtomicPtbFn ?? prepareOrExecuteAtomicPtbBundle;
    const bundleRes = await executeBundle({
      legs,
      dryRunBeforeExecute: true,
      allowSingleLeg: true,
    });

    const combinedTotalStr = evalRes.totalsByAsset.map((t) => t.totalFormatted).join(' + ');

    if (bundleRes.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
      const bulkSummary = `Bulk payout of ${combinedTotalStr} to ${itemsToExecute.length} recipient${itemsToExecute.length === 1 ? '' : 's'} in 1 atomic Sui PTB`;
      return {
        status: 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE',
        custodyMode: bundleRes.custodyMode,
        isBulk: true,
        recipientCount: itemsToExecute.length,
        totalsByAsset: evalRes.totalsByAsset,
        items: itemsToExecute,
        pendingZkBundle: {
          ...bundleRes.pendingZkBundle,
          summary: bulkSummary,
        },
        pendingZkIntentCompat: {
          ...bundleRes.pendingZkIntentCompat,
          bundleSummary: bulkSummary,
          amountHuman: `${combinedTotalStr} (${itemsToExecute.length} recipients)`,
        },
        message: `Sending ${combinedTotalStr} to all ${itemsToExecute.length} recipients together in one atomic transaction right now.`,
      };
    }

    // Confirmed immediately (agent-seal or loopback local signer)!
    const recTransfer = deps?.recordAssetTransferFn ?? recordAssetTransfer;
    const recVaultTx = deps?.recordVaultTxFn ?? recordVaultTransaction;

    for (const item of itemsToExecute) {
      await recTransfer({
        direction: 'SEND',
        assetSymbol: item.asset,
        coinType: item.coinType,
        amountFormatted: item.amountFormatted,
        amountRaw: item.amountRaw,
        senderAddress: bundleRes.identityId || vaultCtx.identityId,
        recipientAddress: item.recipientAddress,
        txDigest: bundleRes.digest,
        policyObjectId: bundleRes.identityId || vaultCtx.identityId,
      }).catch(() => {});
    }

    await recVaultTx({
      txDigest: bundleRes.digest,
      identityId: bundleRes.identityId || vaultCtx.identityId,
      userAddress: vaultCtx.agent.owner_address || user.address || null,
      userGmail: vaultCtx.agent.authorized_gmail || user.gmail || null,
      protocol: 'payroll',
      action: 'bulk_transfer',
      category: 'transfer',
      direction: 'OUT',
      assetSymbol: evalRes.totalsByAsset.length === 1 ? evalRes.totalsByAsset[0]!.symbol : 'MULTI',
      coinType: evalRes.totalsByAsset.length === 1 ? evalRes.totalsByAsset[0]!.coinType : 'bulk_transfer',
      amountRaw: evalRes.totalsByAsset.length === 1 ? evalRes.totalsByAsset[0]!.totalRaw : null,
      amountFormatted: `${combinedTotalStr} (${itemsToExecute.length} recipients)`,
      counterpartyAddress: null,
      counterpartyHandle: `${itemsToExecute.length} recipients`,
      summary: `Bulk paid ${combinedTotalStr} to ${itemsToExecute.length} recipients in 1 atomic Sui PTB`,
      metadata: {
        isBulk: true,
        recipientCount: itemsToExecute.length,
        trustedCount: evalRes.policyAssessment.trustedCount,
        items: itemsToExecute,
        totalsByAsset: evalRes.totalsByAsset,
        ptbCommandCount: bundleRes.ptbCommandCount,
      },
    }).catch(() => {});

    if (usedSavedDraft && params.clearDraftAfter !== false) {
      await this.writeDraft(user, null, deps).catch(() => {});
    }

    return {
      status: 'CONFIRMED',
      isBulk: true,
      digest: bundleRes.digest,
      suiscanUrl: bundleRes.suiscanUrl,
      identityId: bundleRes.identityId || vaultCtx.identityId,
      agentName: bundleRes.agentName || vaultCtx.agent.name,
      recipientCount: itemsToExecute.length,
      trustedCount: evalRes.policyAssessment.trustedCount,
      totalFormatted: combinedTotalStr,
      totalsByAsset: evalRes.totalsByAsset,
      items: itemsToExecute,
      legsSummary: bundleRes.legsSummary,
      ptbCommandCount: bundleRes.ptbCommandCount,
      ptbMaxCommands: bundleRes.ptbMaxCommands,
      summary: `Bulk paid ${combinedTotalStr} across ${itemsToExecute.length} recipient${itemsToExecute.length === 1 ? '' : 's'} atomically in 1 Sui PTB.`,
    };
  }
}

export const bulkTransferServiceSingleton = new BulkTransferService();
