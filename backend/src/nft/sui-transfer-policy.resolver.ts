import { Transaction } from '@mysten/sui/transactions';
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { gasStationClient } from '../gas-station/gas-station.service.js';
import { unwrapProtobufOrJsonValue } from '../vault-worker/vault-event-listener.service.js';

const SUI_FRAMEWORK_PKG_PADDED =
  '0x0000000000000000000000000000000000000000000000000000000000000002';

export type SupportedTransferPolicyRuleKind =
  | 'royalty_rule'
  | 'kiosk_lock_rule'
  | 'floor_price_rule'
  | 'personal_kiosk_rule';

export interface ResolvedTransferPolicyRule {
  rawType: string;
  packageId: string;
  moduleName: string;
  structName: string;
  kind: SupportedTransferPolicyRuleKind | 'unsupported';
  /** For `royalty_rule`: basis points (e.g. `500` = 5%). */
  amountBp?: number;
  /** For `royalty_rule`: minimum royalty floor in MIST. */
  minAmountMist?: bigint;
  /** For `floor_price_rule`: minimum allowed sale price in MIST. */
  floorPriceMist?: bigint;
  /** True when the rule config has custom iWallet signature (`royalty_rule::pay(item, req, collection, coin)`). */
  isLegacyIWalletRule?: boolean;
}

export interface ResolvedExternalTransferPolicy {
  policyId: string;
  nftType: string;
  rules: ResolvedTransferPolicyRule[];
  royaltyRule: ResolvedTransferPolicyRule | null;
  kioskLockRule: ResolvedTransferPolicyRule | null;
  floorPriceRule: ResolvedTransferPolicyRule | null;
  personalKioskRule: ResolvedTransferPolicyRule | null;
  royaltyBps: number;
  minRoyaltyMist: bigint;
  floorPriceMist: bigint;
  requiresKioskLock: boolean;
  requiresPersonalKiosk: boolean;
  unsupportedRules: string[];
  supportedForAutoSettlement: boolean;
  resolvedAtMs: number;
}

export interface TransferPolicyResolverDeps {
  grpcClient?: SuiGrpcClient;
  findPolicyIdByEvent?: (nftType: string) => Promise<string | null>;
  getObjectJson?: (objectId: string) => Promise<Record<string, any> | null>;
  listDynamicFields?: (
    parentId: string
  ) => Promise<Array<{ fieldId: string; valueType?: string; nameType?: string }>>;
  getObjectsJson?: (
    objectIds: string[]
  ) => Promise<Array<{ objectId: string; type?: string; json?: Record<string, any> }>>;
}

const POLICY_CACHE_TTL_MS = 120_000;
const policyCache = new Map<string, ResolvedExternalTransferPolicy>();

/**
 * Normalizes a Move type tag (ensures leading `0x` on top-level address and canonical whitespace).
 */
export function normalizeMoveTypeTag(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^[0-9a-fA-F]{1,64}::/.test(clean) && !clean.startsWith('0x')) {
    return `0x${clean}`;
  }
  return clean;
}

/**
 * Parses a Move rule type string such as
 * `434b5bd8...::royalty_rule::Rule` or `0x434b5bd8...::kiosk_lock_rule::Rule`.
 */
export function parseTransferPolicyRuleType(rawRuleType: string): {
  rawType: string;
  packageId: string;
  moduleName: string;
  structName: string;
  kind: SupportedTransferPolicyRuleKind | 'unsupported';
} {
  const normalized = normalizeMoveTypeTag(rawRuleType);
  const base = normalized.split('<')[0] || normalized;
  const parts = base.split('::');
  const packageId = parts[0] || '';
  const moduleName = (parts[1] || '').toLowerCase();
  const structName = parts[2] || '';

  let kind: SupportedTransferPolicyRuleKind | 'unsupported' = 'unsupported';
  if (
    moduleName === 'royalty_rule' ||
    moduleName === 'royalty_policy' ||
    moduleName === 'royalties'
  ) {
    kind = 'royalty_rule';
  } else if (moduleName === 'kiosk_lock_rule' || moduleName === 'lock_rule') {
    kind = 'kiosk_lock_rule';
  } else if (moduleName === 'floor_price_rule') {
    kind = 'floor_price_rule';
  } else if (moduleName === 'personal_kiosk_rule') {
    kind = 'personal_kiosk_rule';
  }

  return {
    rawType: normalized,
    packageId,
    moduleName: parts[1] || '',
    structName,
    kind,
  };
}

function parseBigIntSafe(raw: unknown): bigint {
  if (typeof raw === 'bigint') return raw >= 0n ? raw : 0n;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return BigInt(Math.floor(raw));
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return BigInt(raw.trim());
  }
  return 0n;
}

/**
 * Computes the exact MIST royalty required by a Mysten standard `royalty_rule::Config`
 * (`max(min_amount, ceil(price * amount_bp / 10_000))`).
 */
export function computeExternalPolicyRoyaltyMist(
  salePriceMist: bigint,
  policy: Pick<ResolvedExternalTransferPolicy, 'royaltyRule' | 'royaltyBps' | 'minRoyaltyMist'>
): bigint {
  if (!policy.royaltyRule || salePriceMist <= 0n) return 0n;
  const bp = BigInt(Math.max(0, Math.min(10_000, Math.floor(policy.royaltyBps || 0))));
  const proportional = bp > 0n ? (salePriceMist * bp + 9_999n) / 10_000n : 0n;
  const minAmt = policy.minRoyaltyMist > 0n ? policy.minRoyaltyMist : 0n;
  return proportional >= minAmt ? proportional : minAmt;
}

async function discoverTransferPolicyIdViaEvents(
  nftType: string,
  client: SuiGrpcClient
): Promise<string | null> {
  const cleanType = normalizeMoveTypeTag(nftType);
  if (!cleanType.includes('::')) return null;

  const targetEvent = `${SUI_FRAMEWORK_PKG_PADDED}::transfer_policy::TransferPolicyCreated<${cleanType}>`;
  // Scan from checkpoint 0 or tip - 80M; Sui fullnode indexes eventType filters directly.
  const call = client.ledgerService.listEvents(
    {
      readMask: { paths: ['event_type', 'json', 'checkpoint'] },
      filter: {
        terms: [
          {
            literals: [
              {
                negated: false,
                predicate: {
                  oneofKind: 'eventType' as const,
                  eventType: { eventType: targetEvent },
                },
              },
            ],
          },
        ],
      },
      options: { limit: 10, ordering: 1 }, // newest first
    },
    { abort: AbortSignal.timeout(6_000) }
  );

  for await (const frame of call.responses) {
    if (!frame.event) continue;
    const jsonObj = (unwrapProtobufOrJsonValue(frame.event.json) || {}) as Record<string, any>;
    const id = String(jsonObj.id || '').trim();
    if (/^0x[0-9a-fA-F]{16,}$/.test(id)) {
      return id;
    }
  }
  return null;
}

/**
 * Inspects a specific `TransferPolicy<T>` object and its dynamic-field rule configs on Sui.
 */
export async function inspectTransferPolicyObject(
  policyId: string,
  nftType: string,
  deps?: TransferPolicyResolverDeps
): Promise<ResolvedExternalTransferPolicy> {
  const client = deps?.grpcClient || gasStationClient;
  const cleanPolicyId = policyId.trim().toLowerCase();
  const cleanNftType = normalizeMoveTypeTag(nftType);

  const policyJson = deps?.getObjectJson
    ? await deps.getObjectJson(cleanPolicyId)
    : ((
        await client
          .getObject({ objectId: cleanPolicyId, include: { json: true } })
          .catch(() => null)
      )?.object?.json as Record<string, any> | null);

  if (!policyJson || typeof policyJson !== 'object') {
    throw new Error(`TransferPolicy object "${cleanPolicyId}" could not be loaded on-chain.`);
  }

  const rawRuleContents: string[] = Array.isArray(policyJson.rules?.contents)
    ? policyJson.rules.contents.map((r: unknown) => String(r || '').trim()).filter(Boolean)
    : Array.isArray(policyJson.rules)
      ? policyJson.rules.map((r: unknown) => String(r || '').trim()).filter(Boolean)
      : [];

  const parsedRules: ResolvedTransferPolicyRule[] = rawRuleContents.map((raw) => {
    const p = parseTransferPolicyRuleType(raw);
    return { ...p };
  });

  // Load dynamic field Config structs on the TransferPolicy when rules exist
  if (parsedRules.length > 0) {
    const rawDfs = deps?.listDynamicFields
      ? await deps.listDynamicFields(cleanPolicyId)
      : (
          ((await (client as any).listDynamicFields?.({ parentId: cleanPolicyId }).catch(() => null))
            ?.dynamicFields || []) as Array<Record<string, any>>
        ).map((d) => ({
          fieldId: String(d.fieldId || ''),
          valueType: typeof d.valueType === 'string' ? d.valueType : undefined,
          nameType:
            typeof d.nameType === 'string'
              ? d.nameType
              : typeof d.name?.type === 'string'
                ? d.name.type
                : undefined,
        }));

    const dfMetaById = new Map<string, { fieldId: string; valueType?: string; nameType?: string }>();
    for (const d of rawDfs) {
      if (d.fieldId) dfMetaById.set(d.fieldId.toLowerCase(), d);
    }

    const fieldIds = rawDfs.map((d) => d.fieldId).filter(Boolean).slice(0, 20);
    if (fieldIds.length > 0) {
      const dfObjs = deps?.getObjectsJson
        ? await deps.getObjectsJson(fieldIds)
        : (
            (
              await client
                .getObjects({ objectIds: fieldIds, include: { json: true } })
                .catch(() => null)
            )?.objects || []
          )
            .filter((o: any) => o && !(o instanceof Error) && 'objectId' in o)
            .map((o: any) => ({
              objectId: String(o.objectId || ''),
              type: String(o.type || ''),
              json: (o.json || {}) as Record<string, any>,
            }));

      for (const dfObj of dfObjs) {
        const dfMeta = dfMetaById.get(String(dfObj.objectId || '').toLowerCase());
        const dfTypeLower = `${dfObj.type || ''} ${dfMeta?.nameType || ''} ${dfMeta?.valueType || ''}`.toLowerCase();
        const val = (dfObj.json?.value || {}) as Record<string, any>;
        for (const rule of parsedRules) {
          const ruleNeedle = `${rule.packageId.replace(/^0x/, '').toLowerCase()}::${rule.moduleName.toLowerCase()}::`;
          if (!dfTypeLower.includes(ruleNeedle)) continue;

          if (rule.kind === 'royalty_rule') {
            if ('amount_bp' in val || 'min_amount' in val || 'bps' in val) {
              rule.amountBp = Number(val.amount_bp ?? val.bps ?? 0) || 0;
              rule.minAmountMist = parseBigIntSafe(val.min_amount ?? 0);
            } else if ('dummy_field' in val && Object.keys(val).length === 1) {
              // Empty witness Config (`struct Config has drop {}`) is used by iWallet's custom collection rule
              rule.isLegacyIWalletRule = true;
            }
          } else if (rule.kind === 'floor_price_rule') {
            rule.floorPriceMist = parseBigIntSafe(val.floor_price ?? val.min_price ?? 0);
          }
        }
      }
    }
  }

  const royaltyRule = parsedRules.find((r) => r.kind === 'royalty_rule') || null;
  const kioskLockRule = parsedRules.find((r) => r.kind === 'kiosk_lock_rule') || null;
  const floorPriceRule = parsedRules.find((r) => r.kind === 'floor_price_rule') || null;
  const personalKioskRule = parsedRules.find((r) => r.kind === 'personal_kiosk_rule') || null;

  const unsupportedRules = parsedRules
    .filter((r) => r.kind === 'unsupported' || r.isLegacyIWalletRule)
    .map((r) => r.rawType);

  // `personal_kiosk_rule` requires buyer's Kiosk to hold a PersonalKioskCap extension;
  // unless we know the buyer kiosk is a PersonalKiosk, surface unsupported clearly if present.
  if (personalKioskRule) {
    unsupportedRules.push(personalKioskRule.rawType);
  }

  const resolved: ResolvedExternalTransferPolicy = {
    policyId: cleanPolicyId,
    nftType: cleanNftType,
    rules: parsedRules,
    royaltyRule,
    kioskLockRule,
    floorPriceRule,
    personalKioskRule,
    royaltyBps: royaltyRule?.amountBp ?? 0,
    minRoyaltyMist: royaltyRule?.minAmountMist ?? 0n,
    floorPriceMist: floorPriceRule?.floorPriceMist ?? 0n,
    requiresKioskLock: Boolean(kioskLockRule),
    requiresPersonalKiosk: Boolean(personalKioskRule),
    unsupportedRules,
    supportedForAutoSettlement: unsupportedRules.length === 0,
    resolvedAtMs: Date.now(),
  };

  return resolved;
}

/**
 * Dynamically discovers & inspects the active on-chain `0x2::transfer_policy::TransferPolicy<T>`
 * for ANY external Sui NFT type `T` on the active network (cached for 2 minutes).
 */
export async function resolveExternalTransferPolicy(
  nftType: string,
  opts?: {
    explicitPolicyId?: string | null;
    bypassCache?: boolean;
    deps?: TransferPolicyResolverDeps;
  }
): Promise<ResolvedExternalTransferPolicy | null> {
  const cleanNftType = normalizeMoveTypeTag(nftType);
  if (!cleanNftType || !cleanNftType.includes('::')) return null;

  const cacheKey = `${cleanNftType.toLowerCase()}::${String(opts?.explicitPolicyId || '').toLowerCase()}`;
  if (!opts?.bypassCache && !opts?.deps) {
    const hit = policyCache.get(cacheKey);
    if (hit && Date.now() - hit.resolvedAtMs < POLICY_CACHE_TTL_MS) {
      return hit;
    }
  }

  const client = opts?.deps?.grpcClient || gasStationClient;
  const policyId =
    opts?.explicitPolicyId?.trim() ||
    (opts?.deps?.findPolicyIdByEvent
      ? await opts.deps.findPolicyIdByEvent(cleanNftType)
      : await discoverTransferPolicyIdViaEvents(cleanNftType, client).catch(() => null));

  if (!policyId) return null;

  const resolved = await inspectTransferPolicyObject(policyId, cleanNftType, opts?.deps);
  if (!opts?.deps) {
    policyCache.set(cacheKey, resolved);
  }
  return resolved;
}

export function clearTransferPolicyCache(): void {
  policyCache.clear();
}

/**
 * Appends universal native PTB commands to settle ANY standard Sui `TransferPolicy<T>`
 * (`royalty_rule::pay`, `kiosk::lock` + `kiosk_lock_rule::prove`, `floor_price_rule::prove`,
 * and `0x2::transfer_policy::confirm_request<T>`).
 *
 * Returns `{ lockedInKiosk: boolean }` so the caller knows whether `purchasedItem` was already
 * locked into `buyerKioskId` (if `false`, caller may place it in Kiosk or return to V7 vault).
 */
export function appendUniversalTransferPolicySettlement(
  tx: Transaction,
  params: {
    policy: ResolvedExternalTransferPolicy;
    nftType: string;
    purchasedItem: any;
    transferRequest: any;
    salePriceMist: bigint;
    royaltyCoin?: any;
    buyerKioskId?: string;
    buyerKioskCapId?: string;
  }
): { lockedInKiosk: boolean; royaltyPaidMist: bigint } {
  const { policy, nftType, purchasedItem, transferRequest, salePriceMist } = params;

  if (!policy.supportedForAutoSettlement) {
    throw new Error(
      `UNSUPPORTED_TRANSFER_POLICY_RULES: Collection "${nftType}" requires custom TransferPolicy rules that cannot be auto-settled safely (${policy.unsupportedRules.join(', ')}).`
    );
  }

  if (policy.floorPriceRule && policy.floorPriceMist > 0n && salePriceMist < policy.floorPriceMist) {
    throw new Error(
      `FLOOR_PRICE_RULE_VIOLATION: Listing price (${salePriceMist} MIST) is below the collection's on-chain floor_price_rule minimum (${policy.floorPriceMist} MIST).`
    );
  }

  let royaltyPaidMist = 0n;
  if (policy.royaltyRule) {
    royaltyPaidMist = computeExternalPolicyRoyaltyMist(salePriceMist, policy);
    const payCoin =
      royaltyPaidMist > 0n && params.royaltyCoin
        ? params.royaltyCoin
        : tx.moveCall({
            target: '0x2::coin::zero',
            typeArguments: ['0x2::sui::SUI'],
            arguments: [],
          });
    tx.moveCall({
      target: `${policy.royaltyRule.packageId}::${policy.royaltyRule.moduleName}::pay`,
      typeArguments: [nftType],
      arguments: [tx.object(policy.policyId), transferRequest, payCoin],
    });
  }

  let lockedInKiosk = false;
  if (policy.kioskLockRule) {
    if (!params.buyerKioskId || !params.buyerKioskCapId) {
      throw new Error(
        `Collection "${nftType}" enforces kiosk_lock_rule — buyer Kiosk & KioskOwnerCap are required.`
      );
    }
    tx.moveCall({
      target: '0x2::kiosk::lock',
      typeArguments: [nftType],
      arguments: [
        tx.object(params.buyerKioskId),
        tx.object(params.buyerKioskCapId),
        tx.object(policy.policyId),
        purchasedItem,
      ],
    });
    tx.moveCall({
      target: `${policy.kioskLockRule.packageId}::${policy.kioskLockRule.moduleName}::prove`,
      typeArguments: [nftType],
      arguments: [transferRequest, tx.object(params.buyerKioskId)],
    });
    lockedInKiosk = true;
  }

  if (policy.floorPriceRule) {
    tx.moveCall({
      target: `${policy.floorPriceRule.packageId}::${policy.floorPriceRule.moduleName}::prove`,
      typeArguments: [nftType],
      arguments: [tx.object(policy.policyId), transferRequest],
    });
  }

  tx.moveCall({
    target: '0x2::transfer_policy::confirm_request',
    typeArguments: [nftType],
    arguments: [tx.object(policy.policyId), transferRequest],
  });

  return { lockedInKiosk, royaltyPaidMist };
}
