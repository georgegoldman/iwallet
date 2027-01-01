import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { Transaction } from '@mysten/sui/transactions';
import { verifyPersonalMessageSignature, verifyTransactionSignature } from '@mysten/sui/verify';
import { client } from '../index.js';
import { getBackendHmacSecret } from '../auth/hmac-secret.js';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import {
  DEFAULT_GAS_BUDGET_MIST,
  buildUserSponsoredTransaction,
  gasStationAddress,
  sponsorAndSignTransaction,
  submitUserSponsoredTransaction,
} from '../gas-station/gas-station.service.js';
import {
  deleteProtocolObjectKeys,
  getLatestIWalletAgentForUser,
  getProtocolObjectId,
  recordAssetTransfer,
  recordVaultTransaction,
  saveIWalletUserAgentToDb,
  saveProtocolObjectId,
  unlinkDeletedIWalletAgentInDb,
  updateIWalletAgentBudgetInDb,
  updateIWalletAgentIdentityHashInDb,
  updateIWalletAgentUsernameInDb,
  type IWalletUserAgentRecord,
} from '../db.js';
import {
  generatePoseidonIdentity,
  isSealEnabled,
  sealDecryptCredentials,
  sealEncryptCredentials,
} from '../zk/index.js';
import {
  sb as sbLifecycle,
  must as mustLifecycle,
  nowIso as nowIsoLifecycle,
} from '../supabase.js';
import { saveUserRecordToDb as saveUserRecordForLifecycle } from '../user_data.js';
import {
  appendReturnCoinToVaultAddress,
  clearLocalAgentSealedCredentials,
  isCleanVaultAbi,
} from '../iwallet_zk.js';
import { spotProtocolRouterSingleton } from '../router/spot-router.service.js';
import { toAggregatorCoinType } from '../router/spot-venues.js';
import {
  planSuiVaultShortfallTopUp,
  type SuiAtomicTopUpPlan,
  type SuiVaultHoldingCandidate,
} from '../router/sui-ptb-auto-topup.service.js';
import { SUI_EXPLORER_BASE_URL } from '../utils/constants.js';
import {
  appendSuiPlatformFeeSplit,
  resolveAssetNotionalUsd,
  resolveTokenUnitPriceUsdLive,
  type PlatformFeeServiceKind,
} from '../fees/platform-fee.js';
import {
  clearUserRecordAgentFieldsInDb,
  getUserRecordByAddressOrEmail,
  isAgentCallNameAvailable,
  normalizeUnifiedNameLabel,
  saveUserRecordToDb,
  updateUserRecordUsernameInDb,
  type UserRecord,
} from '../user_data.js';
import {
  ACTIVE_USDC_TYPE,
  IWALLET_PACKAGE_ID,
  PLATFORM_SUINS_PARENT_DOMAIN,
  SUI_COIN_TYPE,
  appendStageAssetCalls,
  attachIWalletTraceLink,
  canonicalCoinTypeKey,
  collectIncomingAssetSources,
  ensurePlatformParentSuiNS,
  fetchOnChainIWalletForAddress,
  findOwnedSubdomainWrapperId,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  inspectSuiNSRecordOnChainStrict,
  isIWalletV4PackageConfigured,
  isPasskeyManagedCustodyMode,
  isTrustedRecipientOnChain,
  isVerifiedPasskeyBinding,
  listAllCoinPoliciesOnChain,
  listAllOwnerIncomingBalances,
  listStagedBalanceBagEntries,
  listTrustedRecipientsOnChain,
  newSuinsTransaction,
  readCoinPolicyOnChain,
  readStagedBalanceMist,
  removeLocalIWalletAgent,
  resolveIWalletCoinType,
  resolveSuiNSName,
  saveIWalletAgent,
} from '../iwallet_zk.js';
import {
  resolveTransferRecipient,
  shortSuiAddress,
} from '../suins_match.js';
import { tokenRegistryServiceSingleton } from '../wallet/token-registry.service.js';

const ACCOUNT_ISSUER = 'iwallet-account-lifecycle';
const ACCOUNT_AUDIENCE = 'iwallet-passkey-owner';
const CHALLENGE_TTL_SECONDS = 5 * 60;
const SWEEP_GAS_BUDGET_MIST = 100_000_000n; // 0.1 SUI sponsored ceiling for multi-coin sweep
const POLICY_BUDGET_MIN_SUI = 0.01;
const POLICY_BUDGET_MAX_SUI = 100_000;
const POLICY_BUDGET_MAX_TOKEN = 1_000_000_000;
const DEFAULT_POLICY_EXPIRATION_DAYS = 30;
const U64_MAX = 18_446_744_073_709_551_615n;

const redeemedJtis = new Map<string, number>();

function pruneRedeemedJtis() {
  const now = Date.now();
  for (const [jti, exp] of redeemedJtis) {
    if (exp < now) redeemedJtis.delete(jti);
  }
  if (redeemedJtis.size > 5000) redeemedJtis.clear();
}

export type AccountPasskeyAction = 'rename_username' | 'delete_agent' | 'migrate_to_aes';

export interface VerifiedOwnedAccountContext {
  user: AuthUser;
  agentRow: IWalletUserAgentRecord | undefined;
  userRec: UserRecord | null;
  onChain: NonNullable<Awaited<ReturnType<typeof fetchOnChainIWalletForAddress>>>;
  identityId: string;
  passkeyOwner: string;
  currentSuins: string | null;
  prefs: Record<string, any>;
}

/**
 * Resolves the authenticated Google caller's non-custodial Passkey-owned `IIdentityV2`
 * and verifies on-chain `IIdentityV2.owner === passkeyOwner` and `custodyMode === 'user-machine'`.
 */
export async function requireVerifiedOwnedAccount(): Promise<VerifiedOwnedAccountContext> {
  const user = requireUser();
  const [agentRow, userRec] = await Promise.all([
    (user.gmail ? getLatestIWalletAgentForUser(user.gmail) : Promise.resolve(undefined)).then(
      (r) => r || (user.address ? getLatestIWalletAgentForUser(user.address) : undefined)
    ),
    (user.gmail ? getUserRecordByAddressOrEmail(user.gmail) : Promise.resolve(null)).then(
      (r) => r || (user.address ? getUserRecordByAddressOrEmail(user.address) : null)
    ),
  ]);

  let prefs: Record<string, any> = {};
  if (userRec?.preferences_json) {
    try {
      prefs = JSON.parse(userRec.preferences_json);
    } catch {
      prefs = {};
    }
  }

  const candidateIds = Array.from(
    new Set(
      [agentRow?.identity_id, userRec?.iwallet_identity_id].filter(
        (id): id is string => Boolean(id && id.trim().startsWith('0x'))
      )
    )
  );

  for (const candidateId of candidateIds) {
    const onChain = await fetchOnChainIWalletForAddress(candidateId, undefined, {
      requireSpendCredentials: false,
    }).catch(() => null);
    if (!onChain?.identityId) continue;
    const passkeyOwner = (onChain.owner || '').trim().toLowerCase();
    const custodyMode = getAgentCustodyMode(onChain.storedAgent);
    const passkeyOk =
      passkeyOwner !== gasStationAddress.toLowerCase() &&
      isVerifiedPasskeyBinding({
        passkeyAddress: passkeyOwner,
        passkeyPublicKey: prefs.passkeyPublicKey,
        passkeyCredentialId: prefs.passkeyCredentialId,
      });
    if (!passkeyOk || !isPasskeyManagedCustodyMode(custodyMode)) continue;

    const rawSuins = agentRow?.suins_name || userRec?.iwallet_suins_name || null;
    const suffix = `.${PLATFORM_SUINS_PARENT_DOMAIN}`;
    const currentSuins =
      rawSuins && rawSuins.toLowerCase().endsWith(suffix) ? rawSuins.toLowerCase() : null;

    return {
      user,
      agentRow,
      userRec,
      onChain,
      identityId: onChain.identityId.toLowerCase(),
      passkeyOwner,
      currentSuins,
      prefs,
    };
  }

  throw new Error(
    'No verified Passkey-owned Agent IIdentityV2 vault is currently active on this account.'
  );
}

/**
 * Issues a single-use, 5-minute WebAuthn Passkey personal-message challenge bound to
 * the caller's verified `IIdentityV2` object ID, Passkey owner address, and action.
 */
export async function issueAccountPasskeyChallenge(params: {
  action: AccountPasskeyAction;
  targetLabel?: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const secret = await getBackendHmacSecret();
  const jti = crypto.randomUUID();
  const nonce = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_SECONDS * 1000).toISOString();
  const targetClean = (params.targetLabel || ctx.currentSuins || 'release').trim();

  const challengeMessage = [
    'iWallet Passkey Authorization',
    `Action: ${params.action.toUpperCase()}`,
    `Identity: ${ctx.identityId}`,
    `Owner: ${ctx.passkeyOwner}`,
    `Target: ${targetClean}`,
    `Nonce: ${nonce}`,
    `Expires: ${expiresAt}`,
  ].join('\n');

  const challengeToken = await new SignJWT({
    purpose: 'account_passkey_auth',
    action: params.action,
    identityId: ctx.identityId,
    passkeyOwner: ctx.passkeyOwner,
    targetClean,
    challengeMessage,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ACCOUNT_ISSUER)
    .setAudience(ACCOUNT_AUDIENCE)
    .setSubject(ctx.user.sub)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${CHALLENGE_TTL_SECONDS}s`)
    .sign(secret);

  return {
    action: params.action,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    challengeToken,
    challengeMessage,
    expiresAt,
  };
}

async function verifyAndConsumePasskeyChallenge(params: {
  challengeToken: string;
  passkeySignature: string;
  expectedAction: AccountPasskeyAction;
  ctx: VerifiedOwnedAccountContext;
  consume?: boolean;
}) {
  const secret = await getBackendHmacSecret();
  let verifiedJwt: Awaited<ReturnType<typeof jwtVerify>>;
  try {
    verifiedJwt = await jwtVerify(params.challengeToken, secret, {
      issuer: ACCOUNT_ISSUER,
      audience: ACCOUNT_AUDIENCE,
    });
  } catch (err) {
    throw new Error(
      `Passkey authorization challenge expired or invalid (${err instanceof Error ? err.message : 'invalid'}). Please try again.`
    );
  }

  const p = verifiedJwt.payload as Record<string, any>;
  const jti = String(p.jti || '');
  if (!jti || redeemedJtis.has(jti)) {
    throw new Error('This Passkey authorization challenge was already used. Request a fresh prompt.');
  }
  if (
    p.purpose !== 'account_passkey_auth' ||
    p.action !== params.expectedAction ||
    String(p.sub || '') !== params.ctx.user.sub ||
    String(p.identityId || '').toLowerCase() !== params.ctx.identityId ||
    String(p.passkeyOwner || '').toLowerCase() !== params.ctx.passkeyOwner
  ) {
    throw new Error('Passkey authorization challenge does not match this account or action.');
  }

  const messageBytes = new TextEncoder().encode(String(p.challengeMessage || ''));
  try {
    await verifyPersonalMessageSignature(messageBytes, params.passkeySignature, {
      address: params.ctx.passkeyOwner,
    });
  } catch (err) {
    throw new Error(
      `PASSKEY_AUTH_FAILED: WebAuthn signature did not match IIdentityV2.owner (${params.ctx.passkeyOwner}). ${err instanceof Error ? err.message : ''}`.trim()
    );
  }

  if (params.consume !== false) {
    pruneRedeemedJtis();
    redeemedJtis.set(jti, Number(p.exp || 0) * 1000 || Date.now() + CHALLENGE_TTL_SECONDS * 1000);
  }
  return { jti, targetClean: String(p.targetClean || '') };
}

export interface VaultNonZeroHolding {
  coinType: string;
  bagKey: string;
  symbol: string;
  name: string;
  decimals: number;
  stagedRaw: string;
  receivingRaw: string;
  addressBalanceRaw: string;
  totalRaw: string;
  formattedBalance: string;
  receivingCoins: Array<{ objectId: string; version: string; digest: string; balance: string }>;
}

/**
 * Inspects live Sui Testnet state inside `IIdentityV2` (staged_balances Bag + incoming Transfer-to-Object coins + Address Balances)
 * and returns every coin/token holding with a non-zero balance.
 */
export async function getLiveVaultNonZeroHoldings(
  identityId: string,
  stagedBagId?: string,
  stagedBagSize: number = -1
): Promise<VaultNonZeroHolding[]> {
  const [portfolio, bagEntries, incomingBals] = await Promise.all([
    getIWalletVaultPortfolio(identityId),
    stagedBagId && stagedBagSize !== 0 ? listStagedBalanceBagEntries(stagedBagId) : Promise.resolve([]),
    listAllOwnerIncomingBalances(identityId),
  ]);
  const incomingBalMap = new Map(incomingBals.map((b) => [b.canonicalKey, b]));

  const coinGroups = new Map<
    string,
    { meta: Awaited<ReturnType<typeof resolveIWalletCoinType>>; bagKeys: Set<string> }
  >();

  const registerCoin = async (rawCoinType: string, explicitBagKey?: string) => {
    const cleanType = rawCoinType.trim();
    if (!cleanType) return;
    const meta = await resolveIWalletCoinType(cleanType);
    const groupKey = canonicalCoinTypeKey(meta.coinType);
    let group = coinGroups.get(groupKey);
    if (!group) {
      group = { meta, bagKeys: new Set<string>() };
      coinGroups.set(groupKey, group);
    }
    group.bagKeys.add((explicitBagKey || meta.coinType).trim());
  };

  await registerCoin(SUI_COIN_TYPE, SUI_COIN_TYPE);
  if (portfolio.usdc?.coinType) {
    await registerCoin(portfolio.usdc.coinType, portfolio.usdc.coinType);
  }
  for (const tok of portfolio.tokens || []) {
    if (tok.coinType) await registerCoin(tok.coinType, tok.coinType);
  }
  for (const entry of bagEntries) {
    await registerCoin(entry.coinType, entry.bagKey);
  }
  for (const b of incomingBals) {
    if (b.totalBalance > 0n) {
      await registerCoin(b.coinType, b.coinType);
    }
  }

  const holdings: VaultNonZeroHolding[] = [];
  const cleanAbi = isCleanVaultAbi();
  for (const { meta, bagKeys } of coinGroups.values()) {
    // On Mainnet clean vault ABI (`iwallet::vault`), Move enforces a single canonical Bag key per Coin<T>
    // (`std::type_name::with_defining_ids<T>()`), so querying multiple key aliases would double-count the same balance.
    const keyList = cleanAbi
      ? [meta.coinType]
      : (() => {
          const list = Array.from(bagKeys);
          if (!list.includes(meta.coinType)) list.push(meta.coinType);
          return list;
        })();

    const [incomingSrc, stagedResults] = await Promise.all([
      collectIncomingAssetSources(identityId, meta.coinType, incomingBalMap),
      Promise.all(
        keyList.map(async (bagKey) => ({
          bagKey,
          stagedMist: await readStagedBalanceMist(identityId, meta.coinType, IWALLET_PACKAGE_ID, bagKey),
        }))
      ),
    ]);

    const firstNonZeroIdx = stagedResults.findIndex((r) => r.stagedMist > 0n);
    const canonicalIdx = stagedResults.findIndex((r) => r.bagKey === meta.coinType);
    const attachIdx = firstNonZeroIdx >= 0 ? firstNonZeroIdx : canonicalIdx >= 0 ? canonicalIdx : 0;

    for (let i = 0; i < stagedResults.length; i++) {
      const { bagKey, stagedMist } = stagedResults[i];
      const isAttached = i === attachIdx;
      const entryReceivingCoins = isAttached ? incomingSrc.coinObjects : [];
      const entryAddressBal = isAttached ? incomingSrc.addressBalanceMist : 0n;
      const entryReceivingMist = isAttached ? incomingSrc.totalIncomingMist : 0n;
      const totalMist = stagedMist + entryReceivingMist;
      if (totalMist <= 0n) continue;

      const div = Math.pow(10, meta.decimals);
      const human = Number(totalMist) / div;
      holdings.push({
        coinType: meta.coinType,
        bagKey,
        symbol: meta.symbol,
        name: meta.name,
        decimals: meta.decimals,
        stagedRaw: stagedMist.toString(),
        receivingRaw: entryReceivingMist.toString(),
        addressBalanceRaw: entryAddressBal.toString(),
        totalRaw: totalMist.toString(),
        formattedBalance: `${human.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        })} ${meta.symbol}`,
        receivingCoins: entryReceivingCoins,
      });
    }
  }

  return holdings;
}

async function resolveSweepDestination(rawDestination: string, identityId: string): Promise<string> {
  const input = (rawDestination || '').trim();
  if (!input) {
    throw new Error('Enter a destination Sui address (`0x...` or `.sui`) to move assets before deleting.');
  }
  let resolved = input;
  if (!/^0x[0-9a-fA-F]{64}$/.test(input)) {
    const lowerInput = input.toLowerCase();
    const suiRes = await resolveSuiNSName(input, {
      allowExternalSuiFallback:
        lowerInput.endsWith('.sui') && !lowerInput.endsWith(`.${PLATFORM_SUINS_PARENT_DOMAIN}`),
    });
    if (!suiRes.found || !suiRes.targetAddress) {
      throw new Error(`Could not resolve destination SuiNS name "${input}" on Sui Testnet.`);
    }
    resolved = suiRes.targetAddress;
  }
  const clean = resolved.trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(clean) || /^0x0+$/.test(clean)) {
    throw new Error('Invalid destination Sui address.');
  }
  if (clean === identityId.toLowerCase()) {
    throw new Error('Destination address cannot be the same Agent IIdentityV2 vault being deleted.');
  }
  return clean;
}

async function signSponsoredTxTicket(params: {
  purpose: string;
  ctx: VerifiedOwnedAccountContext;
  txBytes: Uint8Array;
  extraPayload?: Record<string, unknown>;
}): Promise<string> {
  const txSha256 = crypto.createHash('sha256').update(params.txBytes).digest('hex');
  const secret = await getBackendHmacSecret();
  return new SignJWT({
    purpose: params.purpose,
    identityId: params.ctx.identityId,
    passkeyOwner: params.ctx.passkeyOwner,
    txSha256,
    ...(params.extraPayload || {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ACCOUNT_ISSUER)
    .setAudience(ACCOUNT_AUDIENCE)
    .setSubject(params.ctx.user.sub)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${CHALLENGE_TTL_SECONDS}s`)
    .sign(secret);
}

async function verifyAndRedeemSponsoredTxTicket(params: {
  ticket: string;
  txBytesBase64: string;
  passkeySignature: string;
  expectedPurpose: string;
  label: string;
  ctx: VerifiedOwnedAccountContext;
}): Promise<{ payload: Record<string, any>; txBytes: Buffer }> {
  const secret = await getBackendHmacSecret();
  let verified: Awaited<ReturnType<typeof jwtVerify>>;
  try {
    verified = await jwtVerify(params.ticket, secret, {
      issuer: ACCOUNT_ISSUER,
      audience: ACCOUNT_AUDIENCE,
    });
  } catch {
    throw new Error(`${params.label} ticket expired or invalid. Please try again.`);
  }

  const p = verified.payload as Record<string, any>;
  const jti = String(p.jti || '');
  if (!jti || redeemedJtis.has(jti)) {
    throw new Error(`This ${params.label.toLowerCase()} transaction was already submitted.`);
  }
  if (
    p.purpose !== params.expectedPurpose ||
    String(p.sub || '') !== params.ctx.user.sub ||
    String(p.identityId || '').toLowerCase() !== params.ctx.identityId ||
    String(p.passkeyOwner || '').toLowerCase() !== params.ctx.passkeyOwner
  ) {
    throw new Error(`${params.label} ticket does not match your authenticated Passkey-owned vault.`);
  }

  const txBytes = Buffer.from(params.txBytesBase64, 'base64');
  const actualSha = crypto.createHash('sha256').update(txBytes).digest('hex');
  if (actualSha !== String(p.txSha256 || '')) {
    throw new Error(`${params.label} transaction bytes integrity mismatch.`);
  }

  try {
    await verifyTransactionSignature(txBytes, params.passkeySignature, {
      address: params.ctx.passkeyOwner,
    });
  } catch (err) {
    throw new Error(
      `PASSKEY_TX_AUTH_FAILED: Transaction signature did not match IIdentityV2.owner (${params.ctx.passkeyOwner}). ${err instanceof Error ? err.message : ''}`.trim()
    );
  }

  pruneRedeemedJtis();
  redeemedJtis.set(jti, Number(p.exp || 0) * 1000 || Date.now() + CHALLENGE_TTL_SECONDS * 1000);
  return { payload: p, txBytes };
}

/**
 * Validates and converts a human-readable coin budget amount into raw `u64` base units.
 */
export function parsePolicyBudgetAmountToRaw(
  rawAmount: number | string,
  decimals: number = 9,
  symbol: string = 'SUI'
): {
  budgetCapHuman: number;
  budgetCapRaw: bigint;
} {
  const safeDecimals = Math.max(0, Math.min(18, Math.trunc(decimals)));
  const isSui = symbol.toUpperCase() === 'SUI';
  const minVal = POLICY_BUDGET_MIN_SUI;
  const maxVal = isSui ? POLICY_BUDGET_MAX_SUI : POLICY_BUDGET_MAX_TOKEN;

  const str = String(rawAmount ?? '').trim().replace(/,/g, '');
  const num = Number(str);
  if (!str || !Number.isFinite(num) || num < minVal || num > maxVal) {
    throw new Error(
      `INVALID_POLICY_BUDGET: ${symbol} budget cap must be between ${minVal} and ${maxVal.toLocaleString('en-US')} ${symbol}.`
    );
  }

  // Exact string -> BigInt scaling avoids float rounding errors on large memecoin caps (e.g. 10^18).
  const fixedStr = num.toFixed(safeDecimals);
  const [wholePart = '0', fracPart = ''] = fixedStr.split('.');
  const paddedFrac = (fracPart + '0'.repeat(safeDecimals)).slice(0, safeDecimals);
  const budgetCapRaw =
    BigInt(wholePart || '0') * 10n ** BigInt(safeDecimals) + BigInt(paddedFrac || '0');

  if (budgetCapRaw <= 0n || budgetCapRaw > U64_MAX) {
    throw new Error(`INVALID_POLICY_BUDGET: ${symbol} budget cap exceeds valid u64 range.`);
  }

  return {
    budgetCapHuman: Number(fixedStr),
    budgetCapRaw,
  };
}

/**
 * Validates and converts a human-readable SUI budget cap into MIST (`u64`).
 */
export function parsePolicyBudgetSuiToMist(rawSui: number | string): {
  budgetCapSui: number;
  budgetCapMist: bigint;
} {
  const parsed = parsePolicyBudgetAmountToRaw(rawSui, 9, 'SUI');
  return {
    budgetCapSui: parsed.budgetCapHuman,
    budgetCapMist: parsed.budgetCapRaw,
  };
}

/**
 * Resolves any token ticker (`SUI`, `USDC`, `LOFI`, `DEEP`, `WAL`, `$GOLDMAN`, etc.) or Move
 * `Coin<T>` type tag to canonical Move type metadata for policy budget updates, checking:
 * 1. Core/launchpad resolver (`resolveIWalletCoinType`)
 * 2. User's own on-chain vault holdings (`getIWalletVaultPortfolio` / staged bag)
 * 3. Canonical & long-tail Sui token registry (`tokenRegistryServiceSingleton`)
 */
export async function resolvePolicyCoinMetadata(
  assetOrCoinType: string,
  opts?: { identityId?: string; stagedBagId?: string | null }
): Promise<{
  symbol: string;
  name: string;
  coinType: string;
  decimals: number;
  vaultBalanceHuman: number | null;
}> {
  const rawInput = String(assetOrCoinType || 'SUI').trim();
  const cleanQuery = rawInput.replace(/^\$/, '').trim() || 'SUI';
  const normSym = cleanQuery.toUpperCase();

  let resolved: { symbol: string; name: string; coinType: string; decimals: number } | null = null;
  let vaultBalanceHuman: number | null = null;

  // 1. Check built-in/launchpad/Move-type resolver first
  const direct = await resolveIWalletCoinType(cleanQuery).catch(() => null);
  if (direct && direct.coinType.includes('::')) {
    resolved = direct;
  }

  // 2. Check user's live vault portfolio (catches custom/held tokens & fetches live vault balance)
  if (opts?.identityId) {
    try {
      const portfolio = await getIWalletVaultPortfolio(opts.identityId).catch(() => null);
      if (portfolio) {
        const allHeld: Array<{ coinType: string; symbol: string; name?: string; decimals: number; numericBalance: number }> = [
          {
            coinType: SUI_COIN_TYPE,
            symbol: 'SUI',
            name: 'Sui Network',
            decimals: 9,
            numericBalance: Number(
              (portfolio.sui as any)?.totalAvailableSui ??
                (portfolio.sui as any)?.balanceSui ??
                0
            ),
          },
          ...(Array.isArray(portfolio.tokens)
            ? portfolio.tokens.map((t: any) => ({
                coinType: String(t.coinType || ''),
                symbol: String(t.symbol || '').toUpperCase(),
                name: String(t.name || t.symbol || ''),
                decimals: Number(t.decimals ?? 9),
                numericBalance: Number(t.numericBalance ?? t.balance ?? 0),
              }))
            : []),
        ];

        const matchedHeld = allHeld.find((item) => {
          if (resolved && item.coinType.includes('::')) {
            return canonicalCoinTypeKey(item.coinType) === canonicalCoinTypeKey(resolved.coinType);
          }
          if (cleanQuery.includes('::') && item.coinType.includes('::')) {
            return canonicalCoinTypeKey(item.coinType) === canonicalCoinTypeKey(cleanQuery);
          }
          return item.symbol.toUpperCase() === normSym;
        });

        if (matchedHeld) {
          if (Number.isFinite(matchedHeld.numericBalance)) {
            vaultBalanceHuman = matchedHeld.numericBalance;
          }
          if (!resolved && matchedHeld.coinType.includes('::')) {
            resolved = {
              symbol: matchedHeld.symbol || normSym,
              name: matchedHeld.name || matchedHeld.symbol || normSym,
              coinType: matchedHeld.coinType,
              decimals: Number.isFinite(matchedHeld.decimals) ? matchedHeld.decimals : 9,
            };
          }
        }
      }
    } catch {
      // Non-fatal; continue to registry
    }
  }

  // 3. Canonical Sui ecosystem + verified lists + long-tail DexScreener token registry (e.g. LOFI, BLUE, CETUS, NAVX, BLUB)
  if (!resolved) {
    const regMeta = await tokenRegistryServiceSingleton
      .resolveTokenMetadata(cleanQuery)
      .catch(() => null);
    if (regMeta && regMeta.coinType.includes('::')) {
      resolved = {
        symbol: regMeta.symbol,
        name: regMeta.name,
        coinType: regMeta.coinType,
        decimals: regMeta.decimals,
      };
    }
  }

  if (!resolved || !resolved.coinType.includes('::')) {
    throw new Error(
      `TOKEN_NOT_FOUND: Could not resolve Sui token "${rawInput}". Specify a token symbol (like SUI, USDC, LOFI, DEEP, WAL) or full Move coin type.`
    );
  }

  // If we still don't have vaultBalanceHuman, try reading the exact staged balance bag entry
  if (vaultBalanceHuman === null && opts?.stagedBagId) {
    try {
      const stagedMist = await readStagedBalanceMist(opts.stagedBagId, resolved.coinType);
      if (stagedMist !== null && stagedMist >= 0n) {
        vaultBalanceHuman = Number(stagedMist) / Math.pow(10, resolved.decimals);
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    ...resolved,
    vaultBalanceHuman,
  };
}

/**
 * Computes a clean, user-friendly suggested spending budget cap when the user asks to
 * adjust/set a token's cap without naming an exact number or after hitting EXCEEDS_POLICY_BUDGET.
 */
export function computeSmartSuggestedPolicyCap(params: {
  symbol: string;
  currentCapHuman?: number;
  amountSpentHuman?: number;
  requestedAmountHuman?: number | null;
  vaultBalanceHuman?: number | null;
  hasDedicatedPolicy?: boolean;
}): number {
  const sym = String(params.symbol || 'SUI').trim().toUpperCase();
  const isSui = sym === 'SUI';
  const isStable = sym === 'USDC' || sym === 'DBUSDC' || sym === 'USDT' || sym === 'DEEP';
  const maxVal = isSui ? POLICY_BUDGET_MAX_SUI : POLICY_BUDGET_MAX_TOKEN;

  const roundNice = (v: number): number => {
    if (!Number.isFinite(v) || v <= 0) return isSui ? 1 : isStable ? 25 : 100;
    if (v <= 0.1) return Number(Math.max(POLICY_BUDGET_MIN_SUI, Math.ceil(v * 100) / 100).toFixed(2));
    if (v < 1) return Number((Math.ceil(v * 10) / 10).toFixed(2));
    if (v < 10) return Math.ceil(v);
    if (v < 100) return Math.ceil(v / 5) * 5;
    if (v < 1_000) return Math.ceil(v / 25) * 25;
    if (v < 10_000) return Math.ceil(v / 100) * 100;
    if (v < 100_000) return Math.ceil(v / 1_000) * 1_000;
    return Math.ceil(v / 10_000) * 10_000;
  };

  const req = Number(params.requestedAmountHuman ?? 0);
  const current = Number(params.currentCapHuman ?? 0);
  const vault = Number(params.vaultBalanceHuman ?? 0);
  const spent = Number(params.amountSpentHuman ?? 0);

  let candidate: number;
  if (Number.isFinite(req) && req > 0) {
    // Remember set_policy / set_coin_policy resets amount_spent to 0, so a cap >= req immediately
    // covers the blocked action. Add slight breathing room or use the clean rounded figure.
    candidate = Math.max(req, roundNice(req));
    // Avoid unchanged cap error if current cap already equals candidate with 0 spent
    if (
      params.hasDedicatedPolicy !== false &&
      current > 0 &&
      Math.abs(candidate - current) < 1e-6 &&
      spent <= 0
    ) {
      candidate = roundNice(current * 2);
    }
  } else if (Number.isFinite(vault) && vault > 0) {
    const base = Math.max(vault, current > 0 ? current * 2 : 0);
    candidate = roundNice(base);
  } else if (params.hasDedicatedPolicy && current > 0) {
    candidate = roundNice(current * 2);
  } else {
    candidate = isSui ? 5 : isStable ? 100 : 1000;
  }

  return Math.max(POLICY_BUDGET_MIN_SUI, Math.min(maxVal, Number(candidate.toFixed(4))));
}

/**
 * Reads the authenticated user's live on-chain master SUI policy and all dedicated per-coin policies,
 * optionally focused on a specific asset ticker / Move type.
 */
export async function getIWalletPolicyBudgetOverview(assetOrCoinType?: string) {
  const ctx = await requireVerifiedOwnedAccount();
  const coinPolicies = await listAllCoinPoliciesOnChain(ctx.identityId).catch(() => []);
  let requestedAsset: {
    symbol: string;
    name: string;
    coinType: string;
    decimals: number;
    isSui: boolean;
    hasDedicatedPolicy: boolean;
    budgetCapHuman: number;
    amountSpentHuman: number;
    remainingHuman: number;
    isExpired: boolean;
    vaultBalanceHuman: number | null;
  } | null = null;

  if (assetOrCoinType && String(assetOrCoinType).trim()) {
    const meta = await resolvePolicyCoinMetadata(assetOrCoinType, {
      identityId: ctx.identityId,
      stagedBagId: ctx.onChain.stagedBagId,
    });
    const isSui = canonicalCoinTypeKey(meta.coinType) === canonicalCoinTypeKey(SUI_COIN_TYPE);
    if (isSui) {
      const p = ctx.onChain.activePolicy;
      requestedAsset = {
        symbol: meta.symbol,
        name: meta.name,
        coinType: meta.coinType,
        decimals: meta.decimals,
        isSui: true,
        hasDedicatedPolicy: Boolean(p),
        budgetCapHuman: Number(p?.budgetCapSui ?? 0),
        amountSpentHuman: Number(p?.amountSpentSui ?? 0),
        remainingHuman: p ? Number(BigInt(p.remainingMist || '0')) / 1e9 : 0,
        isExpired: Boolean(p?.isExpired),
        vaultBalanceHuman: meta.vaultBalanceHuman,
      };
    } else {
      const existing =
        coinPolicies.find(
          (cp) => canonicalCoinTypeKey(cp.coinType) === canonicalCoinTypeKey(meta.coinType)
        ) || (await readCoinPolicyOnChain(ctx.identityId, meta.coinType).catch(() => null));
      requestedAsset = {
        symbol: meta.symbol,
        name: meta.name,
        coinType: meta.coinType,
        decimals: meta.decimals,
        isSui: false,
        hasDedicatedPolicy: Boolean(existing),
        budgetCapHuman: Number(existing?.budgetCapHuman ?? 0),
        amountSpentHuman: Number(existing?.amountSpentHuman ?? 0),
        remainingHuman: Number(existing?.remainingHuman ?? 0),
        isExpired: Boolean(existing?.isExpired),
        vaultBalanceHuman: meta.vaultBalanceHuman,
      };
    }
  }

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    activePolicy: ctx.onChain.activePolicy || null,
    coinPolicies,
    requestedAsset,
  };
}

/**
 * Prepares a Gas-Station-sponsored PTB updating either SUI (`prototype::set_policy_v2` / `vault::set_policy`) or
 * a dedicated per-coin limit (`prototype::set_coin_policy_v3<T>` / `vault::set_coin_policy<T>`), signed by the Passkey owner.
 */
export async function prepareIWalletPolicyBudgetUpdate(params: {
  budgetCapSui?: number | string;
  budgetCapAmount?: number | string;
  coinType?: string;
  symbol?: string;
  expirationDays?: number;
  allowDecrease?: boolean;
  requestedAmount?: number | string;
  vaultWide?: boolean;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const targetCoinInput = params.vaultWide
    ? ACTIVE_USDC_TYPE
    : params.coinType || params.symbol || 'SUI';
  const coinMeta = await resolvePolicyCoinMetadata(targetCoinInput, {
    identityId: ctx.identityId,
    stagedBagId: ctx.onChain.stagedBagId,
  });
  const isSui = canonicalCoinTypeKey(coinMeta.coinType) === canonicalCoinTypeKey(SUI_COIN_TYPE);
  const isVaultWideUsdc =
    Boolean(params.vaultWide) ||
    canonicalCoinTypeKey(coinMeta.coinType) === canonicalCoinTypeKey(ACTIVE_USDC_TYPE);
  const allowDecrease = Boolean(params.allowDecrease);
  const requestedAmountNum =
    params.requestedAmount !== undefined && String(params.requestedAmount).trim() !== ''
      ? Number(String(params.requestedAmount).replace(/,/g, ''))
      : null;

  const days = Math.max(1, Math.min(365, Number(params.expirationDays || DEFAULT_POLICY_EXPIRATION_DAYS)));
  const expirationMs = BigInt(Date.now() + days * 86_400_000);
  const tx = new Transaction();

  let previousBudgetCapRaw = 0n;
  let previousAmountSpentRaw = 0n;
  let previousBudgetCapHuman = 0;
  let previousAmountSpentHuman = 0;
  let hasDedicatedPolicy = isSui;
  let budgetCapHuman = 0;
  let budgetCapRaw = 0n;
  const syncedTokenSymbols: string[] = [];
  let selfVaultTrustedAdded = false;

  if (isSui) {
    const onChainPolicy = ctx.onChain.activePolicy;
    previousBudgetCapRaw = BigInt(onChainPolicy?.budgetCapMist || '0');
    previousAmountSpentRaw = BigInt(onChainPolicy?.amountSpentMist || '0');
    previousBudgetCapHuman = Number(onChainPolicy?.budgetCapSui ?? 0);
    previousAmountSpentHuman = Number(onChainPolicy?.amountSpentSui ?? 0);
    hasDedicatedPolicy = Boolean(onChainPolicy);
    const isExpired = Boolean(onChainPolicy?.isExpired);

    const rawInput =
      params.budgetCapAmount ??
      params.budgetCapSui ??
      computeSmartSuggestedPolicyCap({
        symbol: coinMeta.symbol,
        currentCapHuman: previousBudgetCapHuman,
        amountSpentHuman: previousAmountSpentHuman,
        requestedAmountHuman: requestedAmountNum,
        vaultBalanceHuman: coinMeta.vaultBalanceHuman,
        hasDedicatedPolicy,
      });
    const parsed = parsePolicyBudgetAmountToRaw(rawInput, coinMeta.decimals, coinMeta.symbol);
    budgetCapHuman = parsed.budgetCapHuman;
    budgetCapRaw = parsed.budgetCapRaw;

    if (!allowDecrease && onChainPolicy && !isExpired && budgetCapRaw < previousBudgetCapRaw) {
      throw new Error(
        `BUDGET_DECREASE_NOT_ALLOWED: Set the spending budget bar to at least ${onChainPolicy.budgetCapSui} SUI to increase your spending limit.`
      );
    }
    if (
      onChainPolicy &&
      !isExpired &&
      budgetCapRaw === previousBudgetCapRaw &&
      previousAmountSpentRaw === 0n
    ) {
      throw new Error(
        `BUDGET_UNCHANGED: Your on-chain spending budget cap is already ${onChainPolicy.budgetCapSui} SUI. Choose a different limit to update it.`
      );
    }

    const allowRecipients = Array.isArray(onChainPolicy?.allowRecipients)
      ? onChainPolicy.allowRecipients
      : [];

    if (isCleanVaultAbi()) {
      tx.moveCall({
        target: `${IWALLET_PACKAGE_ID}::vault::set_policy`,
        arguments: [
          tx.object(ctx.identityId),
          tx.pure.u64(budgetCapRaw),
          tx.pure.u64(budgetCapRaw),
          tx.pure.vector('address', allowRecipients),
          tx.pure.u64(expirationMs),
        ],
      });
    } else {
      tx.moveCall({
        target: `${IWALLET_PACKAGE_ID}::prototype::set_policy_v2`,
        arguments: [
          tx.object(ctx.identityId),
          tx.pure.u64(budgetCapRaw),
          tx.pure.vector('address', allowRecipients),
          tx.pure.u64(expirationMs),
        ],
      });
    }
  } else {
    if (!ctx.onChain.activePolicy) {
      throw new Error(
        'MASTER_POLICY_MISSING: Your iWallet vault has no active master policy. Set a SUI Spending Budget first.'
      );
    }
    const existingCoinPolicy = await readCoinPolicyOnChain(ctx.identityId, coinMeta.coinType);
    previousBudgetCapRaw = BigInt(existingCoinPolicy?.budgetCapRaw || '0');
    previousAmountSpentRaw = BigInt(existingCoinPolicy?.amountSpentRaw || '0');
    previousBudgetCapHuman = Number(existingCoinPolicy?.budgetCapHuman ?? 0);
    previousAmountSpentHuman = Number(existingCoinPolicy?.amountSpentHuman ?? 0);
    hasDedicatedPolicy = Boolean(existingCoinPolicy);
    const isCoinExpired = Boolean(existingCoinPolicy?.isExpired);

    const selfVaultAlreadyTrusted = isVaultWideUsdc
      ? await isTrustedRecipientOnChain(ctx.identityId, ctx.identityId).catch(() => false)
      : true;

    const rawInput =
      params.budgetCapAmount ??
      params.budgetCapSui ??
      computeSmartSuggestedPolicyCap({
        symbol: coinMeta.symbol,
        currentCapHuman: previousBudgetCapHuman,
        amountSpentHuman: previousAmountSpentHuman,
        requestedAmountHuman: requestedAmountNum,
        vaultBalanceHuman: coinMeta.vaultBalanceHuman,
        hasDedicatedPolicy,
      });
    const parsed = parsePolicyBudgetAmountToRaw(rawInput, coinMeta.decimals, coinMeta.symbol);
    budgetCapHuman = parsed.budgetCapHuman;
    budgetCapRaw = parsed.budgetCapRaw;

    if (!allowDecrease && existingCoinPolicy && !isCoinExpired && budgetCapRaw < previousBudgetCapRaw) {
      throw new Error(
        `BUDGET_DECREASE_NOT_ALLOWED: Set the ${coinMeta.symbol} budget bar to at least ${existingCoinPolicy.budgetCapHuman} ${coinMeta.symbol} to increase your ${coinMeta.symbol} limit.`
      );
    }
    // Allow re-signing the same USDC cap if self-vault all-token trust is not yet activated on-chain
    if (
      existingCoinPolicy &&
      !isCoinExpired &&
      budgetCapRaw === previousBudgetCapRaw &&
      previousAmountSpentRaw === 0n &&
      (!isVaultWideUsdc || selfVaultAlreadyTrusted)
    ) {
      throw new Error(
        `BUDGET_UNCHANGED: Your on-chain ${coinMeta.symbol} spending budget cap is already ${existingCoinPolicy.budgetCapHuman} ${coinMeta.symbol}. Choose a different limit to update it.`
      );
    }

    if (isCleanVaultAbi()) {
      tx.moveCall({
        target: `${IWALLET_PACKAGE_ID}::vault::set_coin_policy`,
        typeArguments: [coinMeta.coinType],
        arguments: [
          tx.object(ctx.identityId),
          tx.pure.u64(budgetCapRaw),
          tx.pure.u64(budgetCapRaw),
          tx.pure.u64(expirationMs),
        ],
      });
    } else {
      tx.moveCall({
        target: `${IWALLET_PACKAGE_ID}::prototype::set_coin_policy_v3`,
        typeArguments: [coinMeta.coinType],
        arguments: [
          tx.object(ctx.identityId),
          tx.pure.u64(budgetCapRaw),
          tx.pure.u64(expirationMs),
        ],
      });
    }
    syncedTokenSymbols.push(coinMeta.symbol);

    // Unified Vault-Wide USDC Cap (ZERO Move upgrade required):
    // 1. Add vault's own address (`identityId`) to `trusted_recipients` so ALL token swaps/DeFi
    //    execute on-chain without raw-MIST mismatches while backend strictly asserts live
    //    `txUsdValue <= usdcCap` per transaction.
    // 2. Sync SUI master policy + every currently held vault token's per-coin cap to the live USD
    //    equivalent of `budgetCapHuman` inside the SAME 1-tap Passkey PTB so direct sends of BTC,
    //    LOFI, SUI, DEEP, WAL, etc. up to `$budgetCapHuman` also pass on-chain immediately.
    if (isVaultWideUsdc) {
      if (!selfVaultAlreadyTrusted) {
        if (isCleanVaultAbi()) {
          tx.moveCall({
            target: `${IWALLET_PACKAGE_ID}::vault::add_trusted_recipient`,
            arguments: [
              tx.object(ctx.identityId),
              tx.pure.address(ctx.identityId),
              tx.pure.u64(expirationMs),
            ],
          });
        } else {
          tx.moveCall({
            target: `${IWALLET_PACKAGE_ID}::prototype::add_trusted_recipient_v8`,
            arguments: [
              tx.object(ctx.identityId),
              tx.pure.address(ctx.identityId),
              tx.pure.u64(expirationMs),
            ],
          });
        }
        selfVaultTrustedAdded = true;
      }

      // Best-effort sync of SUI + held non-USDC vault tokens inside the same PTB
      try {
        const [portfolio, suiPriceUsd] = await Promise.all([
          getIWalletVaultPortfolio(ctx.identityId).catch(() => null),
          resolveTokenUnitPriceUsdLive({ symbol: 'SUI', coinType: SUI_COIN_TYPE }).catch(() => null),
        ]);

        if (suiPriceUsd && suiPriceUsd > 0) {
          const suiEquivHuman = Math.min(
            POLICY_BUDGET_MAX_SUI,
            Math.max(POLICY_BUDGET_MIN_SUI, Number((budgetCapHuman / suiPriceUsd).toFixed(4)))
          );
          const suiParsed = parsePolicyBudgetAmountToRaw(suiEquivHuman, 9, 'SUI');
          const allowRecipients = Array.isArray(ctx.onChain.activePolicy?.allowRecipients)
            ? ctx.onChain.activePolicy!.allowRecipients
            : [];
          if (isCleanVaultAbi()) {
            tx.moveCall({
              target: `${IWALLET_PACKAGE_ID}::vault::set_policy`,
              arguments: [
                tx.object(ctx.identityId),
                tx.pure.u64(suiParsed.budgetCapRaw),
                tx.pure.u64(suiParsed.budgetCapRaw),
                tx.pure.vector('address', allowRecipients),
                tx.pure.u64(expirationMs),
              ],
            });
          } else {
            tx.moveCall({
              target: `${IWALLET_PACKAGE_ID}::prototype::set_policy_v2`,
              arguments: [
                tx.object(ctx.identityId),
                tx.pure.u64(suiParsed.budgetCapRaw),
                tx.pure.vector('address', allowRecipients),
                tx.pure.u64(expirationMs),
              ],
            });
          }
          syncedTokenSymbols.push('SUI');
        }

        const heldOthers = (portfolio?.tokens || [])
          .filter((t: any) => {
            const ct = String(t?.coinType || '').trim();
            if (!ct || !ct.includes('::')) return false;
            const ck = canonicalCoinTypeKey(ct);
            return (
              ck !== canonicalCoinTypeKey(SUI_COIN_TYPE) &&
              ck !== canonicalCoinTypeKey(ACTIVE_USDC_TYPE)
            );
          })
          .slice(0, 10);

        if (heldOthers.length > 0) {
          const pricedOthers = await Promise.all(
            heldOthers.map(async (tok: any) => {
              const sym = String(tok.symbol || '').trim().toUpperCase();
              const ct = String(tok.coinType || '').trim();
              const dec = Number(tok.decimals ?? 9);
              const px = await resolveTokenUnitPriceUsdLive({ symbol: sym, coinType: ct }).catch(
                () => null
              );
              return { sym, ct, dec, px };
            })
          );
          for (const item of pricedOthers) {
            if (!item.px || item.px <= 0) continue;
            try {
              const decScale = Math.pow(10, Math.max(0, Math.min(18, item.dec)));
              const maxU64Human = Math.max(1, Math.floor((Number(U64_MAX) * 0.5) / decScale));
              const equivHuman = Math.min(
                POLICY_BUDGET_MAX_TOKEN,
                maxU64Human,
                Math.max(POLICY_BUDGET_MIN_SUI, Number((budgetCapHuman / item.px).toFixed(4)))
              );
              const tokParsed = parsePolicyBudgetAmountToRaw(equivHuman, item.dec, item.sym);
              if (isCleanVaultAbi()) {
                tx.moveCall({
                  target: `${IWALLET_PACKAGE_ID}::vault::set_coin_policy`,
                  typeArguments: [item.ct],
                  arguments: [
                    tx.object(ctx.identityId),
                    tx.pure.u64(tokParsed.budgetCapRaw),
                    tx.pure.u64(tokParsed.budgetCapRaw),
                    tx.pure.u64(expirationMs),
                  ],
                });
              } else {
                tx.moveCall({
                  target: `${IWALLET_PACKAGE_ID}::prototype::set_coin_policy_v3`,
                  typeArguments: [item.ct],
                  arguments: [
                    tx.object(ctx.identityId),
                    tx.pure.u64(tokParsed.budgetCapRaw),
                    tx.pure.u64(expirationMs),
                  ],
                });
              }
              if (item.sym && !syncedTokenSymbols.includes(item.sym)) {
                syncedTokenSymbols.push(item.sym);
              }
            } catch {
              // Skip coin if conversion exceeds u64 bounds
            }
          }
        }
      } catch {
        // Non-fatal: primary USDC cap + self-vault trust are already included in PTB
      }
    }
  }

  const gasBudget =
    isVaultWideUsdc && syncedTokenSymbols.length > 2 ? 80_000_000n : DEFAULT_GAS_BUDGET_MIST;
  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, gasBudget);
  const policyTicket = await signSponsoredTxTicket({
    purpose: 'account_policy_budget',
    ctx,
    txBytes,
    extraPayload: {
      coinType: coinMeta.coinType,
      symbol: coinMeta.symbol,
      decimals: coinMeta.decimals,
      isSui,
      isVaultWideUsdc,
      syncedTokenSymbols,
      budgetCapRaw: budgetCapRaw.toString(),
      budgetCapHuman,
      budgetCapMist: budgetCapRaw.toString(),
      budgetCapSui: budgetCapHuman,
      expirationMs: Number(expirationMs),
    },
  });

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    coinType: coinMeta.coinType,
    symbol: coinMeta.symbol,
    decimals: coinMeta.decimals,
    isSui,
    isVaultWideUsdc,
    syncedTokenSymbols,
    selfVaultTrustedAdded,
    budgetCapRaw: budgetCapRaw.toString(),
    budgetCapHuman,
    budgetCapMist: budgetCapRaw.toString(),
    budgetCapSui: budgetCapHuman,
    previousBudgetCapRaw: previousBudgetCapRaw.toString(),
    previousAmountSpentRaw: previousAmountSpentRaw.toString(),
    previousBudgetCapHuman,
    previousAmountSpentHuman,
    previousBudgetCapMist: previousBudgetCapRaw.toString(),
    previousAmountSpentMist: previousAmountSpentRaw.toString(),
    hasDedicatedPolicy,
    vaultBalanceHuman: coinMeta.vaultBalanceHuman,
    requestedAmountHuman:
      requestedAmountNum !== null && Number.isFinite(requestedAmountNum) && requestedAmountNum > 0
        ? requestedAmountNum
        : null,
    allowDecrease,
    expirationMs: Number(expirationMs),
    policyTicket,
    txBytesBase64: Buffer.from(txBytes).toString('base64'),
  };
}

/**
 * Verifies the user's Passkey transaction signature over the prepared budget PTB,
 * co-signs with the Gas Station, executes on Sui Testnet, and returns the updated policies.
 */
export async function executeIWalletPolicyBudgetUpdate(params: {
  policyTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const { payload: p, txBytes } = await verifyAndRedeemSponsoredTxTicket({
    ticket: params.policyTicket,
    txBytesBase64: params.txBytesBase64,
    passkeySignature: params.passkeySignature,
    expectedPurpose: 'account_policy_budget',
    label: 'Policy budget',
    ctx,
  });

  const res = await submitUserSponsoredTransaction(txBytes, params.passkeySignature);
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Spending policy update failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  const digest = res.Transaction.digest;

  const isSui = p.isSui !== false;
  const isVaultWideUsdc = Boolean(p.isVaultWideUsdc);
  const syncedTokenSymbols = Array.isArray(p.syncedTokenSymbols)
    ? (p.syncedTokenSymbols as string[])
    : [];
  const coinType = String(p.coinType || SUI_COIN_TYPE);
  const symbol = String(p.symbol || 'SUI');
  const decimals = Number(p.decimals ?? 9);
  const budgetCapRaw = String(p.budgetCapRaw || p.budgetCapMist || '0');
  const budgetCapHuman = Number(
    p.budgetCapHuman ?? p.budgetCapSui ?? Number(budgetCapRaw) / Math.pow(10, decimals)
  );

  if (isSui) {
    await Promise.allSettled([
      updateIWalletAgentBudgetInDb({ identityId: ctx.identityId, budgetCapMist: budgetCapRaw }),
      saveUserRecordToDb({
        userAddress: ctx.passkeyOwner,
        gmailEmail: ctx.user.gmail || null,
        maxBudgetSui: String(budgetCapHuman),
        gasStationTxDigest: digest,
      }),
    ]);
  }

  const [fresh, coinPolicies, updatedCoinPolicy] = await Promise.all([
    fetchOnChainIWalletForAddress(ctx.identityId).catch(() => null),
    listAllCoinPoliciesOnChain(ctx.identityId).catch(() => []),
    isSui ? Promise.resolve(null) : readCoinPolicyOnChain(ctx.identityId, coinType).catch(() => null),
  ]);

  await recordVaultTransaction({
    txDigest: digest,
    identityId: ctx.identityId,
    userAddress: ctx.passkeyOwner,
    userGmail: ctx.user.gmail || null,
    protocol: 'policy',
    action: 'update_policy',
    category: 'policy',
    direction: 'SELF',
    assetSymbol: symbol,
    coinType,
    amountRaw: budgetCapRaw,
    amountFormatted: `${budgetCapHuman} ${symbol}`,
    summary: isVaultWideUsdc
      ? `Updated Vault-Wide USDC spending cap to ${budgetCapHuman} USDC (applies to all tokens in vault)`
      : `Updated ${symbol} spending budget cap to ${budgetCapHuman} ${symbol}`,
    metadata: { isSui, isVaultWideUsdc, syncedTokenSymbols, expirationMs: Number(p.expirationMs || 0) },
  });

  return {
    digest,
    suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    coinType,
    symbol,
    decimals,
    isSui,
    isVaultWideUsdc,
    syncedTokenSymbols,
    budgetCapRaw,
    budgetCapHuman,
    budgetCapMist: budgetCapRaw,
    budgetCapSui: budgetCapHuman,
    coinPolicy: updatedCoinPolicy,
    coinPolicies,
    activePolicy: fresh?.activePolicy || {
      budgetCapMist: isSui ? budgetCapRaw : String(ctx.onChain.activePolicy?.budgetCapMist || '0'),
      budgetCapSui: isSui ? budgetCapHuman : Number(ctx.onChain.activePolicy?.budgetCapSui || 0),
      amountSpentMist: isSui ? '0' : String(ctx.onChain.activePolicy?.amountSpentMist || '0'),
      amountSpentSui: isSui ? 0 : Number(ctx.onChain.activePolicy?.amountSpentSui || 0),
      remainingMist: isSui ? budgetCapRaw : String(ctx.onChain.activePolicy?.remainingMist || '0'),
      allowRecipients: ctx.onChain.activePolicy?.allowRecipients || [],
      expirationMs: Number(p.expirationMs || ctx.onChain.activePolicy?.expirationMs || 0),
      isExpired: false,
    },
  };
}

/**
 * Prepares a Gas-Station-sponsored PTB calling `prototype::add_trusted_recipient_v8` or
 * `prototype::remove_trusted_recipient_v8`, signed by the Passkey owner.
 *
 * Once a recipient is on the V8 on-chain Trusted Allowlist, future sends to that recipient
 * bypass the agent spending budget cap and require ZERO Passkey validation (Groth16 ZK proof only).
 */
export async function prepareIWalletTrustedRecipientUpdate(params: {
  action: 'add' | 'remove';
  recipient: string;
  expirationDays?: number;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const action: 'add' | 'remove' = params.action === 'remove' ? 'remove' : 'add';
  const rawInput = String(params.recipient || '').trim();
  if (!rawInput) {
    throw new Error(
      'Enter a Sui address (0x...), @username, .iwallet.sui, or .sui domain to update your Trusted Allowlist.'
    );
  }

  let recipientAddress = '';
  let recipientDisplay = rawInput;
  let recipientDomain: string | null = null;
  const lowerRaw = rawInput.toLowerCase();

  if (
    lowerRaw === 'gas_station' ||
    lowerRaw === 'gas station' ||
    lowerRaw === 'gasstation' ||
    lowerRaw === 'platform_gas_station' ||
    lowerRaw === gasStationAddress.toLowerCase()
  ) {
    recipientAddress = gasStationAddress.toLowerCase();
    recipientDisplay = `Gas Station (${shortSuiAddress(recipientAddress)})`;
  } else {
    const resolved = await resolveTransferRecipient(rawInput, {
      selfVaultId: ctx.identityId,
    });
    if (resolved.status === 'invalid_address') {
      throw new Error(resolved.message);
    }
    if (resolved.status === 'not_found') {
      throw new Error(
        `Could not resolve "${rawInput}" on Sui Testnet. Double-check the username or paste a valid 0x... Sui address.`
      );
    }
    if (resolved.status === 'platform_fuzzy') {
      const best = resolved.suggestions[0];
      throw new Error(
        `"${rawInput}" was not found on-chain. Did you mean @${best.label} (${best.name})?`
      );
    }
    recipientAddress = resolved.targetAddress.trim().toLowerCase();
    recipientDomain =
      resolved.status === 'platform_exact' || resolved.status === 'external_suins'
        ? resolved.domain
        : null;
    recipientDisplay = resolved.displayLabel || recipientDomain || shortSuiAddress(recipientAddress);
  }

  if (!/^0x[0-9a-f]{64}$/.test(recipientAddress) || /^0x0+$/.test(recipientAddress)) {
    throw new Error('Invalid recipient Sui address for Trusted Allowlist.');
  }

  const expirationDays =
    params.expirationDays !== undefined && Number.isFinite(Number(params.expirationDays))
      ? Math.max(0, Math.min(3650, Math.floor(Number(params.expirationDays))))
      : 0;
  const expirationMs =
    action === 'add' && expirationDays > 0
      ? BigInt(Date.now() + expirationDays * 86_400_000)
      : 0n;

  const tx = new Transaction();
  if (action === 'add') {
    tx.moveCall({
      target: isCleanVaultAbi()
        ? `${IWALLET_PACKAGE_ID}::vault::add_trusted_recipient`
        : `${IWALLET_PACKAGE_ID}::prototype::add_trusted_recipient_v8`,
      arguments: [
        tx.object(ctx.identityId),
        tx.pure.address(recipientAddress),
        tx.pure.u64(expirationMs),
      ],
    });
  } else {
    tx.moveCall({
      target: isCleanVaultAbi()
        ? `${IWALLET_PACKAGE_ID}::vault::remove_trusted_recipient`
        : `${IWALLET_PACKAGE_ID}::prototype::remove_trusted_recipient_v8`,
      arguments: [tx.object(ctx.identityId), tx.pure.address(recipientAddress)],
    });
  }

  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, DEFAULT_GAS_BUDGET_MIST);
  const trustTicket = await signSponsoredTxTicket({
    purpose: 'account_trusted_recipient',
    ctx,
    txBytes,
    extraPayload: {
      action,
      recipientAddress,
      recipientDisplay,
      recipientDomain,
      expirationMs: Number(expirationMs),
    },
  });

  return {
    action,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    recipientAddress,
    shortAddress: shortSuiAddress(recipientAddress),
    recipientDisplay,
    recipientDomain,
    isGasStation: recipientAddress === gasStationAddress.toLowerCase(),
    expirationMs: Number(expirationMs),
    trustTicket,
    txBytesBase64: Buffer.from(txBytes).toString('base64'),
  };
}

/**
 * Verifies the Passkey owner's signature over a prepared V8 Trusted Allowlist PTB,
 * co-signs with Gas Station, executes on Sui Testnet, and returns the fresh on-chain list.
 */
export async function executeIWalletTrustedRecipientUpdate(params: {
  trustTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const { payload: p, txBytes } = await verifyAndRedeemSponsoredTxTicket({
    ticket: params.trustTicket,
    txBytesBase64: params.txBytesBase64,
    passkeySignature: params.passkeySignature,
    expectedPurpose: 'account_trusted_recipient',
    label: 'Trusted allowlist',
    ctx,
  });

  const res = await submitUserSponsoredTransaction(txBytes, params.passkeySignature);
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Trusted allowlist update failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  const digest = res.Transaction.digest;

  const action: 'add' | 'remove' = p.action === 'remove' ? 'remove' : 'add';
  const recipientAddress = String(p.recipientAddress || '').trim().toLowerCase();
  const recipientDisplay = String(p.recipientDisplay || shortSuiAddress(recipientAddress));
  const recipientDomain = p.recipientDomain ? String(p.recipientDomain) : null;
  const expirationMs = Number(p.expirationMs || 0);

  const trustedRecipients = await listTrustedRecipientsOnChain(ctx.identityId).catch(() => []);

  await recordVaultTransaction({
    txDigest: digest,
    identityId: ctx.identityId,
    userAddress: ctx.passkeyOwner,
    userGmail: ctx.user.gmail || null,
    protocol: 'policy',
    action: action === 'add' ? 'add_trusted_recipient' : 'remove_trusted_recipient',
    category: 'policy',
    direction: 'SELF',
    counterpartyAddress: recipientAddress,
    counterpartyHandle: recipientDomain,
    summary:
      action === 'add'
        ? `Added ${recipientDisplay} to Trusted Allowlist (no Passkey needed for future sends)`
        : `Removed ${recipientDisplay} from Trusted Allowlist`,
    metadata: { action, recipientAddress, expirationMs },
  });

  return {
    action,
    digest,
    suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    recipientAddress,
    shortAddress: shortSuiAddress(recipientAddress),
    recipientDisplay,
    recipientDomain,
    expirationMs,
    trustedRecipients,
  };
}

/**
 * Prepares a Gas-Station-sponsored PTB that sweeps ALL staged + incoming assets inside
 * `IIdentityV2` to `destinationAddress`, requiring the Passkey owner's signature (`tx.sender == owner`).
 */
export async function prepareIWalletOwnerSweep(params: { destinationAddress: string }) {
  const ctx = await requireVerifiedOwnedAccount();
  const destination = await resolveSweepDestination(params.destinationAddress, ctx.identityId);
  const holdings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    ctx.onChain.stagedBagId,
    ctx.onChain.stagedBagSize
  );

  if (holdings.length === 0) {
    return {
      empty: true,
      identityId: ctx.identityId,
      destinationAddress: destination,
      assets: [] as VaultNonZeroHolding[],
      sweepTicket: null as string | null,
      txBytesBase64: null as string | null,
    };
  }

  const tx = new Transaction();
  const coinsToTransfer: any[] = [];

  for (const h of holdings) {
    appendStageAssetCalls(tx, {
      identityId: ctx.identityId,
      coinType: h.coinType,
      bagKey: h.bagKey,
      coinObjects: h.receivingCoins,
      addressBalanceMist: BigInt(h.addressBalanceRaw || '0'),
    });

    const [withdrawnCoin] = tx.moveCall(
      isCleanVaultAbi()
        ? {
            target: `${IWALLET_PACKAGE_ID}::vault::owner_withdraw`,
            typeArguments: [h.coinType],
            arguments: [tx.object(ctx.identityId), tx.pure.u64(BigInt(h.totalRaw))],
          }
        : {
            target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
            typeArguments: [h.coinType],
            arguments: [
              tx.object(ctx.identityId),
              tx.pure.u64(BigInt(h.totalRaw)),
              tx.pure.string(h.bagKey),
            ],
          }
    );
    coinsToTransfer.push(withdrawnCoin);
  }

  tx.transferObjects(coinsToTransfer, tx.pure.address(destination));

  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, SWEEP_GAS_BUDGET_MIST);
  const sweepTicket = await signSponsoredTxTicket({
    purpose: 'account_owner_sweep',
    ctx,
    txBytes,
    extraPayload: {
      destinationAddress: destination,
      assetsSummary: holdings.map((h) => ({
        symbol: h.symbol,
        coinType: h.coinType,
        totalRaw: h.totalRaw,
        formattedBalance: h.formattedBalance,
      })),
    },
  });

  return {
    empty: false,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    destinationAddress: destination,
    assets: holdings,
    sweepTicket,
    txBytesBase64: Buffer.from(txBytes).toString('base64'),
  };
}

/**
 * Verifies the user's Passkey transaction signature over `txBytesBase64` (`IIdentityV2.owner`),
 * co-signs with the Gas Station, submits on Sui Testnet, and returns post-sweep vault holdings.
 */
export async function executeIWalletOwnerSweep(params: {
  sweepTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const { payload: p, txBytes } = await verifyAndRedeemSponsoredTxTicket({
    ticket: params.sweepTicket,
    txBytesBase64: params.txBytesBase64,
    passkeySignature: params.passkeySignature,
    expectedPurpose: 'account_owner_sweep',
    label: 'Asset sweep',
    ctx,
  });

  const res = await submitUserSponsoredTransaction(txBytes, params.passkeySignature);
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Asset sweep transaction failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  const digest = res.Transaction.digest;
  const destination = String(p.destinationAddress || '');

  const assets = Array.isArray(p.assetsSummary) ? p.assetsSummary : [];
  for (const a of assets) {
    const sym = String(a.symbol || 'SUI');
    const cType = String(a.coinType || SUI_COIN_TYPE);
    const fmt = String(a.formattedBalance || '0');
    const raw = String(a.totalRaw || '0');
    await recordAssetTransfer({
      direction: 'SEND',
      assetSymbol: sym,
      coinType: cType,
      amountFormatted: fmt,
      amountRaw: raw,
      senderAddress: ctx.identityId,
      recipientAddress: destination,
      txDigest: digest,
      policyObjectId: ctx.identityId,
    }).catch(() => {});
    await recordVaultTransaction({
      txDigest: digest,
      identityId: ctx.identityId,
      userAddress: ctx.passkeyOwner,
      userGmail: ctx.user.gmail || null,
      protocol: 'iwallet',
      action: assets.length > 1 ? `owner_sweep_${sym.toLowerCase()}` : 'owner_sweep',
      category: 'transfer',
      direction: 'OUT',
      assetSymbol: sym,
      coinType: cType,
      amountRaw: raw,
      amountFormatted: fmt,
      counterpartyAddress: destination,
      summary: `Swept ${fmt} to ${destination.slice(0, 10)}...`,
      metadata: { destinationAddress: destination },
    });
  }

  const fresh = await fetchOnChainIWalletForAddress(ctx.identityId).catch(() => null);
  const remainingHoldings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    fresh?.stagedBagId || ctx.onChain.stagedBagId,
    fresh ? fresh.stagedBagSize : ctx.onChain.stagedBagSize
  );

  return {
    digest,
    suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
    destinationAddress: destination,
    movedAssets: assets,
    remainingHoldings,
  };
}

function formatHumanCoinAmount(raw: bigint, decimals: number, symbol: string): string {
  const safeDecimals = Math.max(0, Math.min(18, Math.trunc(decimals)));
  const human = Number(raw) / Math.pow(10, safeDecimals);
  const formatted = human.toLocaleString('en-US', {
    minimumFractionDigits: human > 0 && human < 0.01 ? 4 : 2,
    maximumFractionDigits: Math.min(6, safeDecimals),
  });
  return `${formatted} ${symbol}`;
}

export function parseDirectSendAmountToRaw(params: {
  amount?: number | string;
  amountRaw?: string;
  sendAll?: boolean;
  decimals: number;
  symbol: string;
  totalAvailableRaw: bigint;
}): bigint {
  const { amount, amountRaw, sendAll, decimals, symbol, totalAvailableRaw } = params;
  if (totalAvailableRaw <= 0n) {
    throw new Error(`INSUFFICIENT_IWALLET_BALANCE: Your iWallet holds 0 ${symbol}.`);
  }

  const amountStr = amount !== undefined && amount !== null ? String(amount).trim() : '';
  if (sendAll || /^(?:all|max)$/i.test(amountStr)) {
    return totalAvailableRaw;
  }

  let requestedRaw: bigint;
  if (amountRaw !== undefined && String(amountRaw).trim() !== '') {
    try {
      requestedRaw = BigInt(String(amountRaw).trim());
    } catch {
      throw new Error(`INVALID_SEND_AMOUNT: Invalid raw amount "${amountRaw}" for ${symbol}.`);
    }
  } else {
    const clean = amountStr.replace(/,/g, '');
    const num = Number(clean);
    if (!clean || !Number.isFinite(num) || num <= 0) {
      throw new Error(`INVALID_SEND_AMOUNT: Enter a valid positive ${symbol} amount (or "ALL").`);
    }
    const safeDecimals = Math.max(0, Math.min(18, Math.trunc(decimals)));
    const fixedStr = num.toFixed(safeDecimals);
    const [wholePart = '0', fracPart = ''] = fixedStr.split('.');
    const paddedFrac = (fracPart + '0'.repeat(safeDecimals)).slice(0, safeDecimals);
    requestedRaw =
      BigInt(wholePart || '0') * 10n ** BigInt(safeDecimals) + BigInt(paddedFrac || '0');
  }

  if (requestedRaw <= 0n || requestedRaw > U64_MAX) {
    throw new Error(`INVALID_SEND_AMOUNT: ${symbol} amount must be greater than 0.`);
  }
  if (requestedRaw > totalAvailableRaw) {
    throw new Error(
      `INSUFFICIENT_IWALLET_BALANCE: Requested ${formatHumanCoinAmount(
        requestedRaw,
        decimals,
        symbol
      )} exceeds your vault's available ${formatHumanCoinAmount(
        totalAvailableRaw,
        decimals,
        symbol
      )}.`
    );
  }
  return requestedRaw;
}

export interface ResolvedDirectSendTarget {
  targetAddress: string;
  displayLabel: string;
  resolvedDomain: string | null;
  recipientType: 'platform_suins' | 'platform_vault_address' | 'external_suins' | 'external_address';
  isExternal: boolean;
  isIWalletVault: boolean;
  shortAddress: string;
}

export async function resolveDirectSendRecipient(
  rawRecipient: string,
  identityId: string
): Promise<ResolvedDirectSendTarget> {
  const input = String(rawRecipient || '').trim();
  if (!input) {
    throw new Error(
      'INVALID_RECIPIENT_ADDRESS: Enter a recipient @username, .iwallet.sui, external .sui domain, or 0x... Sui address.'
    );
  }

  const res = await resolveTransferRecipient(input, { selfVaultId: identityId });
  if (res.status === 'platform_exact') {
    return {
      targetAddress: res.targetAddress,
      displayLabel: res.displayLabel,
      resolvedDomain: res.domain,
      recipientType: 'platform_suins',
      isExternal: false,
      isIWalletVault: res.isIWalletVault,
      shortAddress: res.shortAddress,
    };
  }
  if (res.status === 'external_suins') {
    return {
      targetAddress: res.targetAddress,
      displayLabel: res.displayLabel,
      resolvedDomain: res.domain,
      recipientType: 'external_suins',
      isExternal: res.isExternal,
      isIWalletVault: res.isIWalletVault,
      shortAddress: res.shortAddress,
    };
  }
  if (res.status === 'address') {
    return {
      targetAddress: res.targetAddress,
      displayLabel: res.displayLabel,
      resolvedDomain: null,
      recipientType: res.recipientType,
      isExternal: res.isExternal,
      isIWalletVault: res.isIWalletVault,
      shortAddress: res.shortAddress,
    };
  }
  if (res.status === 'invalid_address') {
    throw new Error(`INVALID_RECIPIENT_ADDRESS: ${res.message}`);
  }
  if (res.status === 'platform_fuzzy') {
    const top = res.suggestions[0];
    throw new Error(
      `AMBIGUOUS_RECIPIENT: "${input}" was not found exactly on-chain. Did you mean @${top.label} (${top.name})?`
    );
  }
  if (res.reason === 'external_suins_not_found') {
    throw new Error(
      `EXTERNAL_SUINS_NOT_FOUND: External SuiNS domain "${res.candidateDomain}" is not registered on Sui Testnet.`
    );
  }
  throw new Error(
    `SUBDOMAIN_NOT_FOUND: Platform user "@${res.label || input}" (${res.candidateDomain}) is not registered on-chain on iWallet yet.`
  );
}

/**
 * Prepares a Gas-Station-sponsored PTB calling `prototype::owner_withdraw_v2<T>` to send any
 * chosen asset and amount (partial or MAX, bypassing AI agent spending limits) to ANY verified
 * on-platform or off-platform recipient while keeping the user's Agent & `.iwallet.sui` active.
 */
export async function prepareIWalletOwnerDirectSend(params: {
  recipientAddress: string;
  asset?: string;
  amount?: number | string;
  amountRaw?: string;
  sendAll?: boolean;
  /** Optional funding token symbol/coinType (e.g. "LOFI" or "USDC") to swap atomically into `asset` in the SAME Passkey PTB when `asset` balance is short. */
  autoTopUpFromAsset?: string;
  platformFeeService?: PlatformFeeServiceKind;
  platformFeePctOverride?: number;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const resolved = await resolveDirectSendRecipient(params.recipientAddress, ctx.identityId);
  const coinMeta = await resolveIWalletCoinType(params.asset || 'SUI');
  const targetCanon = canonicalCoinTypeKey(coinMeta.coinType);

  const holdings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    ctx.onChain.stagedBagId,
    ctx.onChain.stagedBagSize
  );
  const matchingHoldings = holdings.filter((h) => canonicalCoinTypeKey(h.coinType) === targetCanon);
  const totalAvailableRaw = matchingHoldings.reduce((acc, h) => acc + BigInt(h.totalRaw || '0'), 0n);

  // Parse requestedRaw upfront so we can detect shortfall and assemble an atomic single-PTB
  // swap+pay using LOFI/USDC/other liquid vault holdings when `totalAvailableRaw < requestedRaw`.
  let requestedRaw: bigint;
  let atomicTopUpPlan: SuiAtomicTopUpPlan | null = null;
  try {
    requestedRaw = parseDirectSendAmountToRaw({
      amount: params.amount,
      amountRaw: params.amountRaw,
      sendAll: params.sendAll,
      decimals: coinMeta.decimals,
      symbol: coinMeta.symbol,
      totalAvailableRaw,
    });
  } catch (parseErr) {
    const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
    if (!/INSUFFICIENT_IWALLET_BALANCE/i.test(parseMsg) || params.sendAll) {
      throw parseErr;
    }
    // Re-parse requested amount without balance ceiling to inspect shortfall against other vault tokens
    const rawFallback = parseDirectSendAmountToRaw({
      amount: params.amount,
      amountRaw: params.amountRaw,
      sendAll: false,
      decimals: coinMeta.decimals,
      symbol: coinMeta.symbol,
      totalAvailableRaw: U64_MAX,
    });
    const vaultCandidates: SuiVaultHoldingCandidate[] = holdings.map((h) => ({
      symbol: h.symbol,
      coinType: h.coinType,
      decimals: h.decimals,
      balanceRaw: BigInt(h.totalRaw || '0'),
      balanceHuman: Number(BigInt(h.totalRaw || '0')) / 10 ** h.decimals,
    }));
    const planned = await planSuiVaultShortfallTopUp({
      targetSymbol: coinMeta.symbol,
      targetCoinType: coinMeta.coinType,
      targetDecimals: coinMeta.decimals,
      requiredTargetRaw: rawFallback,
      existingTargetRaw: totalAvailableRaw,
      vaultHoldings: vaultCandidates,
      preferredFundingAsset: params.autoTopUpFromAsset || null,
      preferShortfallMerge: totalAvailableRaw > 0n,
    }).catch(() => null);
    if (!planned) {
      throw parseErr;
    }
    requestedRaw = rawFallback;
    atomicTopUpPlan = planned;
  }

  let tx = new Transaction();
  let primarySendCoin: any;
  let directSendFeeReceipt: any;
  let remainingRaw = totalAvailableRaw >= requestedRaw ? totalAvailableRaw - requestedRaw : 0n;

  if (atomicTopUpPlan) {
    // ONE ATOMIC SPONSORED PASSKEY PTB:
    // 1. owner_withdraw_v2<FundingToken> (e.g. LOFI or USDC)
    // 2. Spot Aggregator swap -> Coin<Target> (e.g. SUI)
    // 3. Optional owner_withdraw_v2<Target> (existing 0.197 SUI) + mergeCoins
    // 4. splitCoins(exact requestedRaw) -> transferObjects(recipient) + return surplus dust to vault!
    const fundingCanon = canonicalCoinTypeKey(atomicTopUpPlan.fundingCoinType);
    const fundingHoldings = holdings.filter((h) => canonicalCoinTypeKey(h.coinType) === fundingCanon);
    const fundingRawNeeded = BigInt(atomicTopUpPlan.fundingAmountBaseUnits);
    const fundingWithdrawn: any[] = [];
    let remFund = fundingRawNeeded;

    for (const h of fundingHoldings) {
      if (remFund <= 0n) break;
      const slotTotal = BigInt(h.totalRaw || '0');
      if (slotTotal <= 0n) continue;
      const sliceAmt = slotTotal >= remFund ? remFund : slotTotal;
      appendStageAssetCalls(tx, {
        identityId: ctx.identityId,
        coinType: h.coinType,
        bagKey: h.bagKey,
        coinObjects: h.receivingCoins,
        addressBalanceMist: BigInt(h.addressBalanceRaw || '0'),
      });
      const [c] = tx.moveCall(
        isCleanVaultAbi()
          ? {
              target: `${IWALLET_PACKAGE_ID}::vault::owner_withdraw`,
              typeArguments: [h.coinType],
              arguments: [tx.object(ctx.identityId), tx.pure.u64(sliceAmt)],
            }
          : {
              target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
              typeArguments: [h.coinType],
              arguments: [
                tx.object(ctx.identityId),
                tx.pure.u64(sliceAmt),
                tx.pure.string(h.bagKey),
              ],
            }
      );
      fundingWithdrawn.push(c);
      remFund -= sliceAmt;
    }

    if (remFund > 0n || fundingWithdrawn.length === 0) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Could not assemble ${atomicTopUpPlan.fundingAmountUi} ${atomicTopUpPlan.fundingSymbol} to cover ${coinMeta.symbol} shortfall.`
      );
    }

    const fundingCoin = fundingWithdrawn[0]!;
    if (fundingWithdrawn.length > 1) {
      tx.mergeCoins(fundingCoin, fundingWithdrawn.slice(1));
    }

    const liveSpotQuote = await spotProtocolRouterSingleton.getBestSwapQuote({
      fromAsset: atomicTopUpPlan.fundingCoinType,
      toAsset: atomicTopUpPlan.targetCoinType,
      amount: atomicTopUpPlan.fundingAmountUi,
      slippageBps: atomicTopUpPlan.slippageBps,
      allowBlendedSplit: true,
    });
    const bestRoute = liveSpotQuote.bestRoute?.executableOnActiveNetwork
      ? liveSpotQuote.bestRoute
      : liveSpotQuote.bestExecutableRoute;
    if (!bestRoute) {
      throw new Error(
        `Could not find an executable Sui DEX route to convert ${atomicTopUpPlan.fundingSymbol} -> ${coinMeta.symbol}.`
      );
    }

    const swapNotionalUsd = await resolveAssetNotionalUsd({
      symbol: coinMeta.symbol,
      amount: Number(requestedRaw) / 10 ** coinMeta.decimals,
    }).catch(() => undefined);

    const swapped = await spotProtocolRouterSingleton.appendSpotSwapToTx({
      tx,
      route: bestRoute,
      withdrawnCoin: fundingCoin,
      walletAddress: gasStationAddress,
      slippageBps: atomicTopUpPlan.slippageBps,
      grossInputBase: fundingRawNeeded,
      inputSymbol: atomicTopUpPlan.fundingSymbol,
      inputDecimals: atomicTopUpPlan.fundingDecimals,
      notionalUsd: swapNotionalUsd,
    });
    tx = swapped.tx;
    directSendFeeReceipt = swapped.platformFee;

    const existingUseRaw = BigInt(atomicTopUpPlan.existingTargetUsedBaseUnits || '0');
    if (existingUseRaw > 0n) {
      let remExisting = existingUseRaw;
      const existingCoins: any[] = [];
      for (const h of matchingHoldings) {
        if (remExisting <= 0n) break;
        const slotTotal = BigInt(h.totalRaw || '0');
        if (slotTotal <= 0n) continue;
        const sliceAmt = slotTotal >= remExisting ? remExisting : slotTotal;
        appendStageAssetCalls(tx, {
          identityId: ctx.identityId,
          coinType: h.coinType,
          bagKey: h.bagKey,
          coinObjects: h.receivingCoins,
          addressBalanceMist: BigInt(h.addressBalanceRaw || '0'),
        });
        const [ec] = tx.moveCall(
          isCleanVaultAbi()
            ? {
                target: `${IWALLET_PACKAGE_ID}::vault::owner_withdraw`,
                typeArguments: [h.coinType],
                arguments: [tx.object(ctx.identityId), tx.pure.u64(sliceAmt)],
              }
            : {
                target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
                typeArguments: [h.coinType],
                arguments: [
                  tx.object(ctx.identityId),
                  tx.pure.u64(sliceAmt),
                  tx.pure.string(h.bagKey),
                ],
              }
        );
        existingCoins.push(ec);
        remExisting -= sliceAmt;
      }
      if (existingCoins.length > 0) {
        tx.mergeCoins(swapped.outputCoin as any, existingCoins);
      }
      remainingRaw = totalAvailableRaw > existingUseRaw ? totalAvailableRaw - existingUseRaw : 0n;
    } else {
      remainingRaw = totalAvailableRaw;
    }

    const [exactPayCoin] = tx.splitCoins(swapped.outputCoin as any, [tx.pure.u64(requestedRaw)]);
    primarySendCoin = exactPayCoin;
    tx.transferObjects([primarySendCoin], tx.pure.address(resolved.targetAddress));
    appendReturnCoinToVaultAddress(
      tx,
      ctx.identityId,
      toAggregatorCoinType(coinMeta.coinType),
      swapped.outputCoin as any,
      IWALLET_PACKAGE_ID
    );
  } else {
    const withdrawnCoins: any[] = [];
    let remainingToWithdraw = requestedRaw;

    for (const h of matchingHoldings) {
      if (remainingToWithdraw <= 0n) break;
      const slotTotal = BigInt(h.totalRaw || '0');
      if (slotTotal <= 0n) continue;
      const sliceAmt = slotTotal >= remainingToWithdraw ? remainingToWithdraw : slotTotal;

      appendStageAssetCalls(tx, {
        identityId: ctx.identityId,
        coinType: h.coinType,
        bagKey: h.bagKey,
        coinObjects: h.receivingCoins,
        addressBalanceMist: BigInt(h.addressBalanceRaw || '0'),
      });

      const [withdrawnCoin] = tx.moveCall(
        isCleanVaultAbi()
          ? {
              target: `${IWALLET_PACKAGE_ID}::vault::owner_withdraw`,
              typeArguments: [h.coinType],
              arguments: [tx.object(ctx.identityId), tx.pure.u64(sliceAmt)],
            }
          : {
              target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
              typeArguments: [h.coinType],
              arguments: [
                tx.object(ctx.identityId),
                tx.pure.u64(sliceAmt),
                tx.pure.string(h.bagKey),
              ],
            }
      );
      withdrawnCoins.push(withdrawnCoin);
      remainingToWithdraw -= sliceAmt;
    }

    if (remainingToWithdraw > 0n || withdrawnCoins.length === 0) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Could not assemble ${formatHumanCoinAmount(
          requestedRaw,
          coinMeta.decimals,
          coinMeta.symbol
        )} from live vault holdings.`
      );
    }

    primarySendCoin = withdrawnCoins[0]!;
    if (withdrawnCoins.length > 1) {
      tx.mergeCoins(primarySendCoin, withdrawnCoins.slice(1));
    }
    const directSendNotionalUsd = await resolveAssetNotionalUsd({
      symbol: coinMeta.symbol,
      amount: Number(requestedRaw) / 10 ** coinMeta.decimals,
    });
    const directSendFee = appendSuiPlatformFeeSplit(tx, {
      coin: primarySendCoin,
      grossRaw: requestedRaw,
      notionalUsd: directSendNotionalUsd,
      fallbackTreasuryAddress: gasStationAddress,
      skipIfRecipientMatches: resolved.targetAddress,
      assetSymbol: coinMeta.symbol,
      decimals: coinMeta.decimals,
      service: params.platformFeeService ?? 'transfer',
      ...(params.platformFeePctOverride !== undefined
        ? { feePctOverride: params.platformFeePctOverride }
        : {}),
      reference: resolved.resolvedDomain || resolved.targetAddress,
    });
    directSendFeeReceipt = directSendFee.receipt;
    tx.transferObjects([primarySendCoin], tx.pure.address(resolved.targetAddress));
  }

  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, SWEEP_GAS_BUDGET_MIST);
  const amountFormatted = formatHumanCoinAmount(requestedRaw, coinMeta.decimals, coinMeta.symbol);
  const remainingFormatted = formatHumanCoinAmount(remainingRaw, coinMeta.decimals, coinMeta.symbol);

  const sendTicket = await signSponsoredTxTicket({
    purpose: 'account_owner_direct_send',
    ctx,
    txBytes,
    extraPayload: {
      recipientAddress: resolved.targetAddress,
      recipientDisplay: resolved.displayLabel,
      recipientDomain: resolved.resolvedDomain,
      recipientType: resolved.recipientType,
      isExternal: resolved.isExternal,
      shortAddress: resolved.shortAddress,
      coinType: coinMeta.coinType,
      symbol: coinMeta.symbol,
      decimals: coinMeta.decimals,
      amountRaw: requestedRaw.toString(),
      amountFormatted,
      remainingRaw: remainingRaw.toString(),
      remainingFormatted,
      ...(atomicTopUpPlan ? { atomicTopUp: atomicTopUpPlan } : {}),
    },
  });

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    recipientAddress: resolved.targetAddress,
    recipientDisplay: resolved.displayLabel,
    recipientDomain: resolved.resolvedDomain,
    recipientType: resolved.recipientType,
    isExternal: resolved.isExternal,
    shortAddress: resolved.shortAddress,
    coinType: coinMeta.coinType,
    symbol: coinMeta.symbol,
    decimals: coinMeta.decimals,
    amountRaw: requestedRaw.toString(),
    amountFormatted,
    remainingRaw: remainingRaw.toString(),
    remainingFormatted,
    ...(atomicTopUpPlan ? { atomicTopUp: atomicTopUpPlan } : {}),
    platformFee: directSendFeeReceipt,
    sendTicket,
    txBytesBase64: Buffer.from(txBytes).toString('base64'),
  };
}

export interface BulkOwnerSendRecipientInput {
  recipientAddress: string;
  recipientDisplay?: string;
  recipientDomain?: string | null;
  recipientType?: string;
  isExternal?: boolean;
  shortAddress?: string;
  asset?: string;
  amount?: number | string;
  amountRaw?: string;
  note?: string;
}

export interface ResolvedBulkOwnerSendItem {
  recipientAddress: string;
  recipientDisplay: string;
  recipientDomain: string | null;
  recipientType: string;
  isExternal: boolean;
  shortAddress: string;
  coinType: string;
  symbol: string;
  decimals: number;
  amountRaw: string;
  amountFormatted: string;
  note?: string;
}

const MAX_BULK_PASSKEY_RECIPIENTS = 150;

/**
 * Prepares a single Gas-Station-sponsored atomic Sui PTB calling `prototype::owner_withdraw_v2<T>`
 * once per coin type, splitting coins, and transferring to ALL recipients in ONE atomic transaction
 * (1 Passkey tap, zero agent spending cap, supports mixed assets like SUI + USDC).
 */
export async function prepareIWalletOwnerBulkSend(params: {
  items: BulkOwnerSendRecipientInput[];
}) {
  const rawItems = Array.isArray(params.items) ? params.items : [];
  if (rawItems.length === 0) {
    throw new Error('BULK_EMPTY: Provide at least one recipient and amount for bulk payment.');
  }
  if (rawItems.length > MAX_BULK_PASSKEY_RECIPIENTS) {
    throw new Error(
      `BULK_LIMIT_EXCEEDED: At most ${MAX_BULK_PASSKEY_RECIPIENTS} recipients can be settled in one atomic Passkey PTB (got ${rawItems.length}).`
    );
  }

  const ctx = await requireVerifiedOwnedAccount();
  const holdings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    ctx.onChain.stagedBagId,
    ctx.onChain.stagedBagSize
  );

  // Resolve all recipients and token metadata up front (strict all-or-nothing validation)
  const resolvedItems: ResolvedBulkOwnerSendItem[] = [];
  const coinMetaCache = new Map<string, Awaited<ReturnType<typeof resolveIWalletCoinType>>>();

  for (const item of rawItems) {
    const target = await resolveDirectSendRecipient(item.recipientAddress, ctx.identityId);
    const assetKey = String(item.asset || 'SUI').trim() || 'SUI';
    let coinMeta = coinMetaCache.get(assetKey.toLowerCase());
    if (!coinMeta) {
      coinMeta = await resolveIWalletCoinType(assetKey);
      coinMetaCache.set(assetKey.toLowerCase(), coinMeta);
    }

    const canonKey = canonicalCoinTypeKey(coinMeta.coinType);
    const matchingHoldings = holdings.filter((h) => canonicalCoinTypeKey(h.coinType) === canonKey);
    const totalAvailableRaw = matchingHoldings.reduce((acc, h) => acc + BigInt(h.totalRaw || '0'), 0n);

    const amountRawBig = parseDirectSendAmountToRaw({
      amount: item.amount,
      amountRaw: item.amountRaw,
      sendAll: false,
      decimals: coinMeta.decimals,
      symbol: coinMeta.symbol,
      totalAvailableRaw,
    });

    resolvedItems.push({
      recipientAddress: target.targetAddress,
      recipientDisplay: item.recipientDisplay || target.displayLabel,
      recipientDomain: item.recipientDomain ?? target.resolvedDomain,
      recipientType: item.recipientType || target.recipientType,
      isExternal: typeof item.isExternal === 'boolean' ? item.isExternal : target.isExternal,
      shortAddress: item.shortAddress || target.shortAddress,
      coinType: coinMeta.coinType,
      symbol: coinMeta.symbol,
      decimals: coinMeta.decimals,
      amountRaw: amountRawBig.toString(),
      amountFormatted: formatHumanCoinAmount(amountRawBig, coinMeta.decimals, coinMeta.symbol),
      ...(item.note ? { note: item.note } : {}),
    });
  }

  // Group by canonical coinType to withdraw exact total ONCE per asset
  const groups = new Map<
    string,
    {
      coinType: string;
      symbol: string;
      decimals: number;
      totalRaw: bigint;
      items: ResolvedBulkOwnerSendItem[];
    }
  >();

  for (const item of resolvedItems) {
    const canonKey = canonicalCoinTypeKey(item.coinType);
    const existing = groups.get(canonKey);
    if (existing) {
      existing.totalRaw += BigInt(item.amountRaw);
      existing.items.push(item);
    } else {
      groups.set(canonKey, {
        coinType: item.coinType,
        symbol: item.symbol,
        decimals: item.decimals,
        totalRaw: BigInt(item.amountRaw),
        items: [item],
      });
    }
  }

  const tx = new Transaction();
  const totalsByAsset: Array<{
    coinType: string;
    symbol: string;
    decimals: number;
    totalRaw: string;
    totalFormatted: string;
    recipientCount: number;
  }> = [];

  for (const [canonKey, group] of groups.entries()) {
    const matchingHoldings = holdings.filter((h) => canonicalCoinTypeKey(h.coinType) === canonKey);
    const totalAvailableRaw = matchingHoldings.reduce((acc, h) => acc + BigInt(h.totalRaw || '0'), 0n);
    if (group.totalRaw > totalAvailableRaw) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Bulk payout requires ${formatHumanCoinAmount(
          group.totalRaw,
          group.decimals,
          group.symbol
        )} across ${group.items.length} recipient${group.items.length === 1 ? '' : 's'}, but vault only holds ${formatHumanCoinAmount(
          totalAvailableRaw,
          group.decimals,
          group.symbol
        )}.`
      );
    }

    const withdrawnCoins: any[] = [];
    let remainingToWithdraw = group.totalRaw;
    for (const h of matchingHoldings) {
      if (remainingToWithdraw <= 0n) break;
      const slotTotal = BigInt(h.totalRaw || '0');
      if (slotTotal <= 0n) continue;
      const sliceAmt = slotTotal >= remainingToWithdraw ? remainingToWithdraw : slotTotal;

      appendStageAssetCalls(tx, {
        identityId: ctx.identityId,
        coinType: h.coinType,
        bagKey: h.bagKey,
        coinObjects: h.receivingCoins,
        addressBalanceMist: BigInt(h.addressBalanceRaw || '0'),
      });

      const [withdrawnCoin] = tx.moveCall(
        isCleanVaultAbi()
          ? {
              target: `${IWALLET_PACKAGE_ID}::vault::owner_withdraw`,
              typeArguments: [h.coinType],
              arguments: [tx.object(ctx.identityId), tx.pure.u64(sliceAmt)],
            }
          : {
              target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
              typeArguments: [h.coinType],
              arguments: [
                tx.object(ctx.identityId),
                tx.pure.u64(sliceAmt),
                tx.pure.string(h.bagKey),
              ],
            }
      );
      withdrawnCoins.push(withdrawnCoin);

      // Keep leftover balance inside `staged_balances` so auto-staging never emits false deposit alerts.

      remainingToWithdraw -= sliceAmt;
    }

    if (remainingToWithdraw > 0n || withdrawnCoins.length === 0) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Could not assemble ${formatHumanCoinAmount(
          group.totalRaw,
          group.decimals,
          group.symbol
        )} from live vault holdings.`
      );
    }

    const primaryCoin = withdrawnCoins[0]!;
    if (withdrawnCoins.length > 1) {
      tx.mergeCoins(primaryCoin, withdrawnCoins.slice(1));
    }

    const groupUnitPriceUsd = await resolveAssetNotionalUsd({
      symbol: group.symbol,
      amount: 1,
    });
    for (let i = 0; i < group.items.length; i += 1) {
      const targetItem = group.items[i]!;
      const isLast = i === group.items.length - 1;
      const itemRaw = BigInt(targetItem.amountRaw);
      const itemNotionalUsd =
        groupUnitPriceUsd !== null
          ? Number(((Number(itemRaw) / 10 ** group.decimals) * groupUnitPriceUsd).toFixed(6))
          : null;
      if (isLast) {
        appendSuiPlatformFeeSplit(tx, {
          coin: primaryCoin,
          grossRaw: itemRaw,
          notionalUsd: itemNotionalUsd,
          fallbackTreasuryAddress: gasStationAddress,
          skipIfRecipientMatches: targetItem.recipientAddress,
          assetSymbol: group.symbol,
          decimals: group.decimals,
          service: 'bulk_payout',
          reference: targetItem.recipientDomain || targetItem.recipientAddress,
        });
        tx.transferObjects([primaryCoin], tx.pure.address(targetItem.recipientAddress));
      } else {
        const [splitCoin] = tx.splitCoins(primaryCoin, [tx.pure.u64(itemRaw)]);
        appendSuiPlatformFeeSplit(tx, {
          coin: splitCoin,
          grossRaw: itemRaw,
          notionalUsd: itemNotionalUsd,
          fallbackTreasuryAddress: gasStationAddress,
          skipIfRecipientMatches: targetItem.recipientAddress,
          assetSymbol: group.symbol,
          decimals: group.decimals,
          service: 'bulk_payout',
          reference: targetItem.recipientDomain || targetItem.recipientAddress,
        });
        tx.transferObjects([splitCoin], tx.pure.address(targetItem.recipientAddress));
      }
    }

    totalsByAsset.push({
      coinType: group.coinType,
      symbol: group.symbol,
      decimals: group.decimals,
      totalRaw: group.totalRaw.toString(),
      totalFormatted: formatHumanCoinAmount(group.totalRaw, group.decimals, group.symbol),
      recipientCount: group.items.length,
    });
  }

  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, SWEEP_GAS_BUDGET_MIST);
  const combinedAmountFormatted = totalsByAsset.map((t) => t.totalFormatted).join(' + ');
  const previewNames = resolvedItems
    .slice(0, 3)
    .map((r) => r.recipientDomain || r.recipientDisplay || r.shortAddress)
    .join(', ');
  const moreSuffix = resolvedItems.length > 3 ? ` +${resolvedItems.length - 3} more` : '';
  const recipientDisplay = `${resolvedItems.length} recipients (${previewNames}${moreSuffix})`;
  const primaryTotal = totalsByAsset[0]!;
  const hasExternal = resolvedItems.some((r) => r.isExternal);

  const sendTicket = await signSponsoredTxTicket({
    purpose: 'account_owner_direct_send',
    ctx,
    txBytes,
    extraPayload: {
      isBulk: true,
      recipientCount: resolvedItems.length,
      bulkRecipients: resolvedItems,
      totalsByAsset,
      recipientAddress: resolvedItems[0]!.recipientAddress,
      recipientDisplay,
      recipientDomain: null,
      recipientType: hasExternal ? 'bulk_mixed' : 'bulk_platform',
      isExternal: hasExternal,
      shortAddress: `${resolvedItems.length} recipients`,
      coinType: primaryTotal.coinType,
      symbol: totalsByAsset.length === 1 ? primaryTotal.symbol : 'MULTI',
      decimals: primaryTotal.decimals,
      amountRaw: primaryTotal.totalRaw,
      amountFormatted: combinedAmountFormatted,
      remainingRaw: '0',
      remainingFormatted: '',
    },
  });

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    isBulk: true as const,
    recipientCount: resolvedItems.length,
    bulkRecipients: resolvedItems,
    totalsByAsset,
    recipientAddress: resolvedItems[0]!.recipientAddress,
    recipientDisplay,
    recipientDomain: null,
    recipientType: hasExternal ? 'bulk_mixed' : 'bulk_platform',
    isExternal: hasExternal,
    shortAddress: `${resolvedItems.length} recipients`,
    coinType: primaryTotal.coinType,
    symbol: totalsByAsset.length === 1 ? primaryTotal.symbol : 'MULTI',
    decimals: primaryTotal.decimals,
    amountRaw: primaryTotal.totalRaw,
    amountFormatted: combinedAmountFormatted,
    remainingRaw: '0',
    remainingFormatted: '',
    sendTicket,
    txBytesBase64: Buffer.from(txBytes).toString('base64'),
  };
}

/**
 * Verifies the user's Passkey transaction signature over a prepared direct send PTB
 * (`owner_withdraw_v2`, single or bulk), co-signs with Gas Station, submits on Sui Testnet, and records history.
 */
export async function executeIWalletOwnerDirectSend(params: {
  sendTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const { payload: p, txBytes } = await verifyAndRedeemSponsoredTxTicket({
    ticket: params.sendTicket,
    txBytesBase64: params.txBytesBase64,
    passkeySignature: params.passkeySignature,
    expectedPurpose: 'account_owner_direct_send',
    label: 'Passkey direct send',
    ctx,
  });

  const res = await submitUserSponsoredTransaction(txBytes, params.passkeySignature);
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Passkey direct send failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  const digest = res.Transaction.digest;

  const isBulk = Boolean(p.isBulk && Array.isArray(p.bulkRecipients) && p.bulkRecipients.length > 0);
  const bulkRecipients: ResolvedBulkOwnerSendItem[] = isBulk ? p.bulkRecipients : [];
  const totalsByAsset = isBulk && Array.isArray(p.totalsByAsset) ? p.totalsByAsset : [];

  const recipientAddress = String(p.recipientAddress || '');
  const recipientDisplay = String(p.recipientDisplay || shortSuiAddress(recipientAddress));
  const recipientDomain = p.recipientDomain ? String(p.recipientDomain) : null;
  const recipientType = String(p.recipientType || 'external_address');
  const isExternal = Boolean(p.isExternal);
  const coinType = String(p.coinType || SUI_COIN_TYPE);
  const symbol = String(p.symbol || 'SUI');
  const amountRaw = String(p.amountRaw || '0');
  const amountFormatted = String(p.amountFormatted || `0 ${symbol}`);

  if (isBulk) {
    for (const item of bulkRecipients) {
      await recordAssetTransfer({
        direction: 'SEND',
        assetSymbol: item.symbol,
        coinType: item.coinType,
        amountFormatted: item.amountFormatted,
        amountRaw: item.amountRaw,
        senderAddress: ctx.identityId,
        recipientAddress: item.recipientAddress,
        txDigest: digest,
        policyObjectId: ctx.identityId,
      }).catch(() => {});
    }

    await recordVaultTransaction({
      txDigest: digest,
      identityId: ctx.identityId,
      userAddress: ctx.passkeyOwner,
      userGmail: ctx.user.gmail || null,
      protocol: 'payroll',
      action: 'owner_bulk_send',
      category: 'transfer',
      direction: 'OUT',
      assetSymbol: symbol,
      coinType,
      amountRaw,
      amountFormatted,
      counterpartyAddress: null,
      counterpartyHandle: `${bulkRecipients.length} recipients`,
      summary: `Bulk paid ${amountFormatted} to ${bulkRecipients.length} recipients in 1 atomic Passkey PTB`,
      metadata: {
        isBulk: true,
        recipientCount: bulkRecipients.length,
        bulkRecipients,
        totalsByAsset,
        authorization: 'passkey_owner_withdraw_v2',
      },
    });
  } else {
    await recordAssetTransfer({
      direction: 'SEND',
      assetSymbol: symbol,
      coinType,
      amountFormatted,
      amountRaw,
      senderAddress: ctx.identityId,
      recipientAddress,
      txDigest: digest,
      policyObjectId: ctx.identityId,
    }).catch(() => {});

    await recordVaultTransaction({
      txDigest: digest,
      identityId: ctx.identityId,
      userAddress: ctx.passkeyOwner,
      userGmail: ctx.user.gmail || null,
      protocol: 'iwallet',
      action: 'owner_direct_send',
      category: 'transfer',
      direction: 'OUT',
      assetSymbol: symbol,
      coinType,
      amountRaw,
      amountFormatted,
      counterpartyAddress: recipientAddress,
      counterpartyHandle: recipientDomain || recipientDisplay,
      summary: `Sent ${amountFormatted} to ${recipientDomain || shortSuiAddress(recipientAddress)} via Passkey Direct Send`,
      metadata: {
        recipientAddress,
        recipientDomain,
        recipientType,
        isExternal,
        authorization: 'passkey_owner_withdraw_v2',
      },
    });
  }

  const fresh = await fetchOnChainIWalletForAddress(ctx.identityId).catch(() => null);
  const remainingHoldings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    fresh?.stagedBagId || ctx.onChain.stagedBagId,
    fresh ? fresh.stagedBagSize : ctx.onChain.stagedBagSize
  );

  return {
    digest,
    suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
    isBulk,
    bulkRecipients,
    totalsByAsset,
    recipientAddress,
    recipientDisplay,
    recipientDomain,
    recipientType,
    isExternal,
    coinType,
    symbol,
    amountRaw,
    amountFormatted,
    remainingHoldings,
  };
}

/**
 * Adds a SuiNS subdomain removal operation (leaf remove or owned-wrapper target clear) to `tx`.
 * Throws explicitly if the subdomain is an external unexpired Node NFT not controlled by Gas Station.
 */
async function appendSubdomainRemovalToTx(params: {
  tx: Transaction;
  subDomain: string;
  parentNftId: string;
  expectedTargetId: string;
}): Promise<boolean> {
  const state = await inspectSuiNSRecordOnChainStrict(params.subDomain);
  if (state.status === 'rpc_error') {
    throw new Error(`Could not inspect "${params.subDomain}" on Sui Testnet: ${state.error || 'RPC error'}`);
  }
  if (state.status === 'not_found') return false;

  const ZERO_SUI_ADDRESS = '0x' + '0'.repeat(64);
  const ownedWrapperId = await findOwnedSubdomainWrapperId(params.subDomain).catch(() => null);
  const suinsTx = newSuinsTransaction(params.tx);
  const targetLower = (state.targetAddress || '').trim().toLowerCase();
  const isSameVaultTarget =
    !targetLower ||
    targetLower === ZERO_SUI_ADDRESS ||
    targetLower === params.expectedTargetId.toLowerCase();
  const isLeaf = !state.nftId || !state.isUnexpiredNodeNft;

  if (ownedWrapperId) {
    suinsTx.setTargetAddress({ nft: ownedWrapperId, address: undefined, isSubname: true });
    return true;
  }
  if (!isLeaf) {
    throw new Error(
      `"${params.subDomain}" is an independent SubDomainRegistration NFT (${state.nftId}) not owned by the platform Gas Station and cannot be removed on-chain.`
    );
  }
  if (!isSameVaultTarget) {
    throw new Error(`"${params.subDomain}" points to another address (${state.targetAddress}) on Sui Testnet.`);
  }
  suinsTx.removeLeafSubName({ parentNft: params.parentNftId, name: params.subDomain });
  return true;
}

/**
 * Atomically renames a user's unified Agent & iWallet `.iwallet.sui` leaf subdomain and
 * updates Supabase + session metadata after verifying their Passkey challenge signature.
 */
export async function renameIWalletUsernameForUser(params: {
  newName: string;
  agentPronunciation?: string;
  challengeToken: string;
  passkeySignature: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  await verifyAndConsumePasskeyChallenge({
    challengeToken: params.challengeToken,
    passkeySignature: params.passkeySignature,
    expectedAction: 'rename_username',
    ctx,
  });

  const { cleanName, label } = normalizeUnifiedNameLabel(
    params.newName,
    PLATFORM_SUINS_PARENT_DOMAIN
  );
  if (!cleanName || label.length < 3) {
    throw new Error(
      'Please enter a unique name with at least 3 letters or numbers (e.g. Chinedu, Kairo, Zuri).'
    );
  }
  const cleanPronunciation = (params.agentPronunciation || cleanName).trim();
  const newSubDomain = `${label}.${PLATFORM_SUINS_PARENT_DOMAIN}`;

  const avail = await isAgentCallNameAvailable(cleanName, ctx.passkeyOwner, ctx.user.gmail);
  if (!avail.available) {
    throw new Error(avail.reason || `"${newSubDomain}" is not available.`);
  }

  let txDigest = '';
  const oldSubDomain = ctx.currentSuins;
  if (!oldSubDomain || oldSubDomain !== newSubDomain) {
    const parentInfo = await ensurePlatformParentSuiNS();
    const newChainState = await inspectSuiNSRecordOnChainStrict(newSubDomain);
    if (newChainState.status === 'rpc_error') {
      throw new Error(`Could not verify "${newSubDomain}" on Sui Testnet. Please retry.`);
    }

    const tx = new Transaction();
    if (oldSubDomain && oldSubDomain !== newSubDomain) {
      await appendSubdomainRemovalToTx({
        tx,
        subDomain: oldSubDomain,
        parentNftId: parentInfo.parentNftId,
        expectedTargetId: ctx.identityId,
      });
    }

    const suinsTx = newSuinsTransaction(tx);
    if (newChainState.status === 'found') {
      const ownedNewWrapper = await findOwnedSubdomainWrapperId(newSubDomain).catch(() => null);
      if (ownedNewWrapper) {
        suinsTx.setTargetAddress({ nft: ownedNewWrapper, address: ctx.identityId, isSubname: true });
      } else {
        await appendSubdomainRemovalToTx({
          tx,
          subDomain: newSubDomain,
          parentNftId: parentInfo.parentNftId,
          expectedTargetId: ctx.identityId,
        });
        suinsTx.createLeafSubName({
          parentNft: parentInfo.parentNftId,
          name: newSubDomain,
          targetAddress: ctx.identityId,
        });
      }
    } else {
      suinsTx.createLeafSubName({
        parentNft: parentInfo.parentNftId,
        name: newSubDomain,
        targetAddress: ctx.identityId,
      });
    }

    attachIWalletTraceLink(tx, ctx.identityId, 'suins', 'rename_username', newSubDomain);

    const res = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
    });
    if (res.$kind === 'FailedTransaction') {
      throw new Error(
        `SuiNS rename transaction failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
      );
    }
    await client.waitForTransaction({ result: res });
    txDigest = res.Transaction.digest;
  }

  const agentInternalName = ctx.agentRow?.agent_name || ctx.onChain.name;
  await deleteProtocolObjectKeys([
    `iwallet_suins_nft_${agentInternalName}`,
    `iwallet_suins_tx_${agentInternalName}`,
  ]).catch(() => {});
  if (txDigest) {
    await saveProtocolObjectId(
      `iwallet_suins_tx_${agentInternalName}`,
      txDigest,
      `SuiNS rename tx for ${newSubDomain}`
    ).catch(() => {});
  }

  const verifiedNewSub = await resolveSuiNSName(newSubDomain).catch(() => null);
  if (
    !verifiedNewSub?.found ||
    !verifiedNewSub.targetAddress ||
    verifiedNewSub.targetAddress.toLowerCase() !== ctx.identityId.toLowerCase()
  ) {
    throw new Error(
      `SUINS_ONCHAIN_VERIFICATION_FAILED: "${newSubDomain}" was not confirmed on-chain pointing to IIdentityV2 (${ctx.identityId}).`
    );
  }

  await updateIWalletAgentUsernameInDb({
    identityId: ctx.identityId,
    suinsName: newSubDomain,
    agentCallName: cleanName,
    agentPronunciation: cleanPronunciation,
    txDigest: txDigest || undefined,
  });
  await updateUserRecordUsernameInDb({
    userAddress: ctx.passkeyOwner,
    iwalletSuinsName: newSubDomain,
    agentCallName: cleanName,
    agentPronunciation: cleanPronunciation,
    gasStationTxDigest: txDigest || undefined,
  });

  const { invalidatePlatformUsersCache } = await import('../suins_match.js');
  invalidatePlatformUsersCache();

  if (ctx.onChain.storedAgent) {
    saveIWalletAgent({
      ...ctx.onChain.storedAgent,
      suins_name: newSubDomain,
      suins_subname: newSubDomain,
      suins_nft_id: undefined,
    });
  }

  if (txDigest) {
    await recordVaultTransaction({
      txDigest,
      identityId: ctx.identityId,
      userAddress: ctx.passkeyOwner,
      userGmail: ctx.user.gmail || null,
      protocol: 'suins',
      action: 'rename_username',
      category: 'identity',
      direction: 'SELF',
      counterpartyHandle: newSubDomain,
      summary: `Renamed iWallet handle from ${oldSubDomain || 'none'} to ${newSubDomain}`,
      metadata: { oldSuinsName: oldSubDomain, newSuinsName: newSubDomain, agentCallName: cleanName },
    });
  }

  const previousDigest =
    txDigest ||
    (await getProtocolObjectId(`iwallet_suins_tx_${agentInternalName}`, '').catch(() => '')) ||
    '';

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    oldSuinsName: oldSubDomain,
    iwalletSuinsName: newSubDomain,
    agentCallName: cleanName,
    agentPronunciation: cleanPronunciation,
    digest: txDigest || previousDigest || '',
    suiscanTxUrl: txDigest ? `${SUI_EXPLORER_BASE_URL}/tx/${txDigest}` : null,
  };
}

/**
 * Deletes the user's Agent account (`IIdentityV2` DB link + `.iwallet.sui` leaf subdomain)
 * ONLY after verifying WebAuthn Passkey signature AND confirming 0 remaining assets on-chain.
 */
export async function deleteIWalletAgentForUser(params: {
  challengeToken: string;
  passkeySignature: string;
  resetPasskeyAlso?: boolean;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const challenge = await verifyAndConsumePasskeyChallenge({
    challengeToken: params.challengeToken,
    passkeySignature: params.passkeySignature,
    expectedAction: 'delete_agent',
    ctx,
    consume: false,
  });

  // Strict on-chain safety invariant: refuse deletion if ANY SUI, USDC, or custom token remains
  const remainingHoldings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    ctx.onChain.stagedBagId,
    ctx.onChain.stagedBagSize
  );
  if (remainingHoldings.length > 0) {
    const summary = remainingHoldings.map((h) => h.formattedBalance).join(', ');
    throw new Error(
      `VAULT_NOT_EMPTY: Move all remaining assets (${summary}) to your destination address with Passkey before deleting this agent.`
    );
  }

  // Consume single-use challenge once zero-asset check passed
  pruneRedeemedJtis();
  redeemedJtis.set(challenge.jti, Date.now() + CHALLENGE_TTL_SECONDS * 1000);

  let txDigest = '';
  const tx = new Transaction();
  if (ctx.currentSuins) {
    const parentInfo = await ensurePlatformParentSuiNS();
    await appendSubdomainRemovalToTx({
      tx,
      subDomain: ctx.currentSuins,
      parentNftId: parentInfo.parentNftId,
      expectedTargetId: ctx.identityId,
    });
  }
  attachIWalletTraceLink(
    tx,
    ctx.identityId,
    'suins',
    'delete_agent',
    ctx.currentSuins || ctx.identityId
  );
  const res = await sponsorAndSignTransaction(tx, {
    include: { effects: true, objectTypes: true },
  });
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Agent deletion trace/SuiNS transaction failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  txDigest = res.Transaction.digest;

  const agentInternalName = ctx.agentRow?.agent_name || ctx.onChain.name;
  await deleteProtocolObjectKeys([
    `iwallet_suins_nft_${agentInternalName}`,
    `iwallet_suins_tx_${agentInternalName}`,
    `active_iwallet_agent_${ctx.passkeyOwner}`,
    ctx.user.gmail ? `active_iwallet_agent_${ctx.user.gmail}` : '',
  ]).catch(() => {});

  await unlinkDeletedIWalletAgentInDb({
    identityId: ctx.identityId,
    userAddress: ctx.passkeyOwner,
  });
  await clearUserRecordAgentFieldsInDb({
    userAddress: ctx.passkeyOwner,
    gmail: ctx.user.gmail,
    clearPasskeyPreferences: Boolean(params.resetPasskeyAlso),
  });

  removeLocalIWalletAgent(ctx.identityId);
  removeLocalIWalletAgent(agentInternalName);
  if (ctx.onChain.storedAgent?.name && ctx.onChain.storedAgent.name !== agentInternalName) {
    removeLocalIWalletAgent(ctx.onChain.storedAgent.name);
  }

  const { invalidatePlatformUsersCache } = await import('../suins_match.js');
  invalidatePlatformUsersCache();

  if (txDigest) {
    await recordVaultTransaction({
      txDigest,
      identityId: ctx.identityId,
      userAddress: ctx.passkeyOwner,
      userGmail: ctx.user.gmail || null,
      protocol: 'iwallet',
      action: 'delete_agent',
      category: 'account',
      direction: 'SELF',
      counterpartyHandle: ctx.currentSuins,
      summary: `Deleted Agent iWallet (${ctx.currentSuins || ctx.identityId.slice(0, 10)})`,
      metadata: { releasedSuinsName: ctx.currentSuins, resetPasskeyAlso: Boolean(params.resetPasskeyAlso) },
    });
  }

  return {
    deletedIdentityId: ctx.identityId,
    releasedSuinsName: ctx.currentSuins,
    passkeyAddress: ctx.passkeyOwner,
    passkeyUnlinked: Boolean(params.resetPasskeyAlso),
    digest: txDigest,
    suiscanTxUrl: txDigest ? `${SUI_EXPLORER_BASE_URL}/tx/${txDigest}` : null,
  };
}

/**
 * Threshold-encrypts an existing account's Poseidon spend credential via Mysten Seal
 * after verifying that `Poseidon(Poseidon(zk_secret, salt))` matches the live on-chain `IIdentityV2.identityHashHex`.
 * Keeps Passkey ownership (`IIdentityV2.owner`) and spending guardrails strictly enforced on-chain
 * while enabling autonomous MCP Groth16 proving under the hood (`custodyMode = 'agent-seal'`).
 */
export async function delegateIWalletSecretToSeal(params: {
  zkSecret: string;
  salt: string;
}) {
  if (!isSealEnabled()) {
    throw new Error(
      'SEAL_NOT_CONFIGURED: Mysten Seal is not configured (missing SEAL_POLICY_PACKAGE_ID / SEAL_POLICY_OBJECT_ID).'
    );
  }
  const cleanSecret = String(params.zkSecret || '').trim();
  const cleanSalt = String(params.salt || '').trim();
  if (!cleanSecret || !cleanSalt) {
    throw new Error('Missing Poseidon zkSecret or salt to delegate to Mysten Seal.');
  }

  const ctx = await requireVerifiedOwnedAccount();
  const derived = await generatePoseidonIdentity(cleanSecret, cleanSalt);
  const expectedHashHex = (ctx.onChain.identityHashHex || '').trim().toLowerCase();
  if (!expectedHashHex || derived.identityHashHex.toLowerCase() !== expectedHashHex) {
    throw new Error(
      `SEAL_COMMITMENT_MISMATCH: Provided Poseidon credential (${derived.identityHashHex.slice(
        0,
        10
      )}...) does not match your on-chain IIdentityV2 vault commitment (${expectedHashHex.slice(0, 10)}...).`
    );
  }

  const sealed = await sealEncryptCredentials({
    zk_secret: derived.zk_secret,
    salt: derived.salt,
    w: derived.w,
  });

  const agentInternalName = ctx.agentRow?.agent_name || ctx.onChain.name;
  await saveIWalletUserAgentToDb({
    userAddress: ctx.passkeyOwner,
    agentName: agentInternalName,
    identityId: ctx.identityId,
    identityHashHex: expectedHashHex,
    identityHashDec: derived.identityHashDec,
    identityHashLe: expectedHashHex.replace(/^0x/i, ''),
    budgetCapMist: ctx.onChain.activePolicy?.budgetCapMist || ctx.agentRow?.budget_cap_mist || '500000000',
    suinsName: ctx.currentSuins,
    authorizedGmail: ctx.user.gmail || ctx.agentRow?.authorized_gmail || null,
    sealedCredentialsJson: JSON.stringify(sealed),
  });

  const nextPrefs = {
    ...ctx.prefs,
    custodyMode: 'agent-seal',
  };
  await saveUserRecordToDb({
    userAddress: ctx.passkeyOwner,
    gmailEmail: ctx.user.gmail || null,
    preferencesJson: JSON.stringify(nextPrefs),
  });

  if (ctx.onChain.storedAgent) {
    saveIWalletAgent({
      ...ctx.onChain.storedAgent,
      sealed_credentials: sealed,
      custody_mode: 'agent-seal',
    });
  }

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    iwalletAgentName: agentInternalName,
    iwalletSuinsName: ctx.currentSuins,
    custodyMode: 'agent-seal' as const,
    requiresClientZkProof: false,
  };
}

function normalizeHexWithPrefix(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
}

/**
 * Passkey-authenticated migration from legacy `agent-seal` custody to device-only
 * `user-machine` AES-256-GCM custody. Optionally performs one final Seal decrypt so the
 * client can re-encrypt locally before wiping `sealed_credentials_json` on the server.
 */
export async function migrateVaultOffSealToAes(params: {
  challengeToken: string;
  passkeySignature: string;
  requestOneTimeExport?: boolean;
}): Promise<{
  custodyMode: 'user-machine';
  requiresClientZkProof: true;
  identityId: string;
  passkeyAddress: string;
  agentName: string | null;
  agentCallName: string | null;
  wipedServerSealBlob: boolean;
  oneTimeExport: {
    zk_secret: string;
    salt: string;
    w: string;
    identityId: string;
    identityHashHex: string | null;
    passkeyAddress: string;
  } | null;
}> {
  const ctx = await requireVerifiedOwnedAccount();
  await verifyAndConsumePasskeyChallenge({
    challengeToken: params.challengeToken,
    passkeySignature: params.passkeySignature,
    expectedAction: 'migrate_to_aes',
    ctx,
    consume: true,
  });

  const rawSealedJson = ctx.agentRow?.sealed_credentials_json || null;
  const hadSealedBlob = Boolean(rawSealedJson && rawSealedJson.trim());
  let oneTimeExport: {
    zk_secret: string;
    salt: string;
    w: string;
    identityId: string;
    identityHashHex: string | null;
    passkeyAddress: string;
  } | null = null;

  if (params.requestOneTimeExport && rawSealedJson) {
    let parsedBlob: any = null;
    try {
      parsedBlob = JSON.parse(rawSealedJson);
    } catch {
      parsedBlob = null;
    }
    if (
      parsedBlob &&
      parsedBlob.ciphertext &&
      parsedBlob.id_hex &&
      parsedBlob.package_id &&
      parsedBlob.policy_object_id
    ) {
      const decrypted = (await sealDecryptCredentials(parsedBlob)) as {
        zk_secret?: string;
        salt?: string;
        w?: string;
      };
      if (decrypted?.zk_secret && decrypted?.salt && decrypted?.w) {
        const identityHashHex =
          (ctx.agentRow as any)?.identity_hash_hex ||
          (ctx.onChain as any)?.identityHashHex ||
          null;
        oneTimeExport = {
          zk_secret: String(decrypted.zk_secret),
          salt: String(decrypted.salt),
          w: String(decrypted.w),
          identityId: ctx.identityId,
          identityHashHex: identityHashHex ? normalizeHexWithPrefix(identityHashHex) : null,
          passkeyAddress: ctx.passkeyOwner,
        };
      }
    }
  }

  mustLifecycle(
    await sbLifecycle
      .from('iwallet_user_agents')
      .update({
        sealed_credentials_json: null,
      })
      .ilike('identity_id', ctx.identityId)
      .select('id'),
    'migrateVaultOffSealToAes wipe sealed_credentials_json'
  );

  clearLocalAgentSealedCredentials(ctx.identityId);
  if (ctx.agentRow?.agent_name) {
    clearLocalAgentSealedCredentials(ctx.agentRow.agent_name);
  }

  await saveUserRecordForLifecycle({
    userAddress: ctx.passkeyOwner,
    gmailEmail: ctx.user.gmail || null,
    iwalletIdentityId: ctx.identityId,
    preferencesJson: JSON.stringify({ custodyMode: 'user-machine' }),
  });

  return {
    custodyMode: 'user-machine',
    requiresClientZkProof: true,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    agentName: ctx.agentRow?.agent_name || null,
    agentCallName: ctx.userRec?.agent_call_name || ctx.agentRow?.agent_call_name || null,
    wipedServerSealBlob: hadSealedBlob,
    oneTimeExport,
  };
}

function parseValidatedNewIdentityCommitment(params: {
  identityHashHex?: string;
  identityHashLeHex?: string;
  identityHashDec?: string;
}): {
  identityHashHex: string;
  identityHashLeHex: string;
  identityHashDec: string;
  identityHashBytes: Buffer;
} {
  const rawLe = String(params.identityHashLeHex || params.identityHashHex || '')
    .trim()
    .replace(/^0x/i, '')
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(rawLe)) {
    throw new Error(
      'INVALID_IDENTITY_HASH: New ZK commitment must be a 32-byte (64-char hex) Poseidon hash.'
    );
  }
  const identityHashBytes = Buffer.from(rawLe, 'hex');
  const identityHashHex = `0x${rawLe}`;
  if (params.identityHashHex) {
    const providedHex = normalizeHexWithPrefix(params.identityHashHex);
    if (providedHex !== identityHashHex) {
      throw new Error('INVALID_IDENTITY_HASH: identityHashHex does not match identityHashLeHex.');
    }
  }

  let derivedDec = 0n;
  for (let i = identityHashBytes.length - 1; i >= 0; i--) {
    derivedDec = (derivedDec << 8n) | BigInt(identityHashBytes[i]!);
  }
  if (derivedDec === 0n) {
    throw new Error('INVALID_IDENTITY_HASH: New ZK commitment cannot be all zeros.');
  }

  if (params.identityHashDec !== undefined && String(params.identityHashDec).trim()) {
    let providedDec: bigint;
    try {
      providedDec = BigInt(String(params.identityHashDec).trim());
    } catch {
      throw new Error('INVALID_IDENTITY_HASH: identityHashDec must be a valid decimal integer.');
    }
    if (providedDec !== derivedDec) {
      throw new Error(
        'INVALID_IDENTITY_HASH: identityHashDec does not match little-endian identityHashLeHex.'
      );
    }
  }

  return {
    identityHashHex,
    identityHashLeHex: rawLe,
    identityHashDec: derivedDec.toString(),
    identityHashBytes,
  };
}

/**
 * Prepares a Gas-Station-sponsored PTB calling `prototype::rotate_identity_hash_v6` so the
 * Passkey owner can reset/rotate their vault's ZK identity commitment in place without creating
 * a new vault or losing balances / SuiNS handle.
 */
export async function prepareIWalletZkKeyReset(params: {
  identityHashHex?: string;
  identityHashLeHex?: string;
  identityHashDec?: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const commitment = parseValidatedNewIdentityCommitment(params);
  const oldIdentityHashHex = normalizeHexWithPrefix(
    ctx.onChain.identityHashHex || ctx.agentRow?.identity_hash_hex || ''
  );
  if (oldIdentityHashHex === commitment.identityHashHex) {
    throw new Error(
      'IDENTITY_HASH_UNCHANGED: Generated ZK key matches the vault commitment already on-chain.'
    );
  }

  const tx = new Transaction();
  tx.moveCall({
    target: isCleanVaultAbi()
      ? `${IWALLET_PACKAGE_ID}::vault::rotate_identity_hash`
      : `${IWALLET_PACKAGE_ID}::prototype::rotate_identity_hash_v6`,
    arguments: [
      tx.object(ctx.identityId),
      tx.pure.vector('u8', Array.from(commitment.identityHashBytes)),
    ],
  });

  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, DEFAULT_GAS_BUDGET_MIST);
  const resetTicket = await signSponsoredTxTicket({
    purpose: 'account_zk_key_reset',
    ctx,
    txBytes,
    extraPayload: {
      oldIdentityHashHex,
      newIdentityHashHex: commitment.identityHashHex,
      newIdentityHashLeHex: commitment.identityHashLeHex,
      newIdentityHashDec: commitment.identityHashDec,
    },
  });

  return {
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    oldIdentityHashHex,
    newIdentityHashHex: commitment.identityHashHex,
    newIdentityHashLeHex: commitment.identityHashLeHex,
    newIdentityHashDec: commitment.identityHashDec,
    resetTicket,
    txBytesBase64: Buffer.from(txBytes).toString('base64'),
  };
}

/**
 * Verifies the Passkey owner's signature over the prepared `rotate_identity_hash_v6` PTB,
 * co-signs with the Gas Station, submits on Sui Testnet, and updates DB + local cache to the
 * new public commitment (zero ZK secrets ever touch the backend).
 */
export async function executeIWalletZkKeyReset(params: {
  resetTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
}) {
  const ctx = await requireVerifiedOwnedAccount();
  const { payload: p, txBytes } = await verifyAndRedeemSponsoredTxTicket({
    ticket: params.resetTicket,
    txBytesBase64: params.txBytesBase64,
    passkeySignature: params.passkeySignature,
    expectedPurpose: 'account_zk_key_reset',
    label: 'ZK key reset',
    ctx,
  });

  const res = await submitUserSponsoredTransaction(txBytes, params.passkeySignature);
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `ZK key reset failed on-chain: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  const digest = res.Transaction.digest;

  const newIdentityHashHex = normalizeHexWithPrefix(String(p.newIdentityHashHex || ''));
  const newIdentityHashLeHex = String(p.newIdentityHashLeHex || newIdentityHashHex.replace(/^0x/i, ''))
    .trim()
    .toLowerCase();
  const newIdentityHashDec = String(p.newIdentityHashDec || '').trim();
  const oldIdentityHashHex = String(p.oldIdentityHashHex || '').trim().toLowerCase();

  await Promise.all([
    updateIWalletAgentIdentityHashInDb({
      identityId: ctx.identityId,
      identityHashHex: newIdentityHashHex,
      identityHashDec: newIdentityHashDec,
      identityHashLe: newIdentityHashLeHex,
      txDigest: digest,
    }),
    saveUserRecordToDb({
      userAddress: ctx.passkeyOwner,
      gmailEmail: ctx.user.gmail || null,
      iwalletIdentityId: ctx.identityId,
      gasStationTxDigest: digest,
      preferencesJson: JSON.stringify({
        ...ctx.prefs,
        custodyMode: 'user-machine',
      }),
    }),
  ]);

  clearLocalAgentSealedCredentials(ctx.identityId);
  if (ctx.agentRow?.agent_name) {
    clearLocalAgentSealedCredentials(ctx.agentRow.agent_name);
  }
  if (ctx.onChain.storedAgent) {
    const { sealed_credentials: _removedSeal, ...restStored } = ctx.onChain.storedAgent;
    saveIWalletAgent({
      ...restStored,
      identity_hash: newIdentityHashDec,
      identity_hash_hex: newIdentityHashHex,
      identity_hash_le: newIdentityHashLeHex,
      custody_mode: 'user-machine',
      updated_at: nowIsoLifecycle(),
    });
  }

  await recordVaultTransaction({
    txDigest: digest,
    identityId: ctx.identityId,
    userAddress: ctx.passkeyOwner,
    userGmail: ctx.user.gmail || null,
    protocol: 'policy',
    action: 'reset_zk_key',
    category: 'account',
    direction: 'SELF',
    summary: `Rotated ZK signing commitment on IIdentityV2`,
    metadata: { oldIdentityHashHex, newIdentityHashHex },
  });

  return {
    digest,
    suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
    identityId: ctx.identityId,
    passkeyAddress: ctx.passkeyOwner,
    oldIdentityHashHex,
    identityHashHex: newIdentityHashHex,
    identityHashLeHex: newIdentityHashLeHex,
    identityHashDec: newIdentityHashDec,
    custodyMode: 'user-machine' as const,
    requiresClientZkProof: true,
  };
}

/**
 * Gas-Station-sponsored PTB calling Move v4 `prototype::unstage_to_vault_address_v6<T>` for
 * every non-zero entry in `IIdentityV2.staged_balances` (including legacy split keys like
 * `0x2::sui::SUI` + `0x0000...0002::sui::SUI`), surfacing all existing vault balances directly
 * onto `AddressOwner(identityId)` so they appear natively on Suiscan Account & Balance Changes.
 * 100% non-custodial: coins stay exclusively owned by `IIdentityV2`.
 */
export async function unstageIWalletStagedBalancesToVaultAddress() {
  const ctx = await requireVerifiedOwnedAccount();
  const bagId = ctx.onChain.stagedBagId;
  const bagSize = ctx.onChain.stagedBagSize;
  const suiscanAccountUrl = `${SUI_EXPLORER_BASE_URL}/account/${ctx.identityId}`;

  if (!bagId || bagSize <= 0) {
    return {
      alreadyClear: true,
      identityId: ctx.identityId,
      suiscanAccountUrl,
      unstagedAssets: [] as Array<{ bagKey: string; coinType: string; symbol: string; rawAmount: string }>,
    };
  }

  const entries = await listStagedBalanceBagEntries(bagId);
  const nonZeroEntries: Array<{
    bagKey: string;
    coinType: string;
    symbol: string;
    rawAmount: string;
  }> = [];

  for (const entry of entries) {
    const rawBal = await readStagedBalanceMist(
      ctx.identityId,
      entry.coinType,
      IWALLET_PACKAGE_ID,
      entry.bagKey
    ).catch(() => 0n);
    if (rawBal > 0n) {
      const meta = await resolveIWalletCoinType(entry.coinType).catch(() => ({
        symbol: entry.coinType.split('::').pop() || 'COIN',
        coinType: entry.coinType,
      }));
      nonZeroEntries.push({
        bagKey: entry.bagKey,
        coinType: entry.coinType,
        symbol: meta.symbol,
        rawAmount: rawBal.toString(),
      });
    }
  }

  if (nonZeroEntries.length === 0) {
    return {
      alreadyClear: true,
      identityId: ctx.identityId,
      suiscanAccountUrl,
      unstagedAssets: [],
    };
  }

  if (!isIWalletV4PackageConfigured()) {
    throw new Error(
      'MOVE_V4_UPGRADE_REQUIRED: Surfacing legacy staged_balances onto your IIdentityV2 Suiscan address requires publishing the staged Move v4 upgrade (prototype::unstage_to_vault_address_v6). All new swaps and trades already settle directly to your vault address.'
    );
  }

  const tx = new Transaction();
  for (const item of nonZeroEntries) {
    tx.moveCall(
      isCleanVaultAbi()
        ? {
            target: `${IWALLET_PACKAGE_ID}::vault::unstage_to_vault_address`,
            typeArguments: [item.coinType],
            arguments: [tx.object(ctx.identityId)],
          }
        : {
            target: `${IWALLET_PACKAGE_ID}::prototype::unstage_to_vault_address_v6`,
            typeArguments: [item.coinType],
            arguments: [tx.object(ctx.identityId), tx.pure.string(item.bagKey)],
          }
    );
  }
  attachIWalletTraceLink(
    tx,
    ctx.identityId,
    'iwallet',
    'unstage_to_vault_address',
    nonZeroEntries.map((a) => a.symbol).join(',')
  );

  const res = await sponsorAndSignTransaction(tx, {
    include: { effects: true, events: true },
  });
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Failed to surface vault balances on Suiscan: ${res.FailedTransaction.status.error?.message || 'Unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });

  await recordVaultTransaction({
    txDigest: res.Transaction.digest,
    identityId: ctx.identityId,
    userAddress: ctx.passkeyOwner,
    userGmail: ctx.user.gmail || null,
    protocol: 'iwallet',
    action: 'unstage',
    category: 'account',
    direction: 'SELF',
    assetSymbol: nonZeroEntries[0]?.symbol || null,
    coinType: nonZeroEntries[0]?.coinType || null,
    amountRaw: nonZeroEntries[0]?.rawAmount || null,
    summary: `Unstaged ${nonZeroEntries.length} staged_balances slot(s) to vault address`,
    metadata: { unstagedAssets: nonZeroEntries },
  });

  return {
    alreadyClear: false,
    digest: res.Transaction.digest,
    suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${res.Transaction.digest}`,
    suiscanAccountUrl,
    identityId: ctx.identityId,
    unstagedAssets: nonZeroEntries,
  };
}
