import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { Transaction } from '@mysten/sui/transactions';
import { verifyPersonalMessageSignature, verifyTransactionSignature } from '@mysten/sui/verify';
import { client } from '../index.js';
import { getBackendHmacSecret } from '../auth/hmac-secret.js';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import {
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
  saveProtocolObjectId,
  unlinkDeletedIWalletAgentInDb,
  updateIWalletAgentUsernameInDb,
  type IWalletUserAgentRecord,
} from '../db.js';
import {
  clearUserRecordAgentFieldsInDb,
  getUserRecordByAddressOrEmail,
  isAgentCallNameAvailable,
  normalizeUnifiedNameLabel,
  updateUserRecordUsernameInDb,
  type UserRecord,
} from '../user_data.js';
import {
  IWALLET_PACKAGE_ID,
  PLATFORM_SUINS_PARENT_DOMAIN,
  SUI_COIN_TYPE,
  attachIWalletTraceLink,
  ensurePlatformParentSuiNS,
  fetchOnChainIWalletForAddress,
  findOwnedSubdomainWrapperId,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  inspectSuiNSRecordOnChainStrict,
  isVerifiedPasskeyBinding,
  listAllOwnerIncomingBalances,
  listStagedBalanceBagEntries,
  newSuinsTransaction,
  readStagedBalanceMist,
  removeLocalIWalletAgent,
  resolveIWalletCoinType,
  resolveSuiNSName,
  saveIWalletAgent,
} from '../iwallet_zk.js';

const ACCOUNT_ISSUER = 'iwallet-account-lifecycle';
const ACCOUNT_AUDIENCE = 'iwallet-passkey-owner';
const CHALLENGE_TTL_SECONDS = 5 * 60;
const SWEEP_GAS_BUDGET_MIST = 100_000_000n; // 0.1 SUI sponsored ceiling for multi-coin sweep

const redeemedJtis = new Map<string, number>();

function pruneRedeemedJtis() {
  const now = Date.now();
  for (const [jti, exp] of redeemedJtis) {
    if (exp < now) redeemedJtis.delete(jti);
  }
  if (redeemedJtis.size > 5000) redeemedJtis.clear();
}

export type AccountPasskeyAction = 'rename_username' | 'delete_agent';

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
    const onChain = await fetchOnChainIWalletForAddress(candidateId).catch(() => null);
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
    if (!passkeyOk || custodyMode !== 'user-machine') continue;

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
  totalRaw: string;
  formattedBalance: string;
  receivingCoins: Array<{ objectId: string; version: string; digest: string; balance: string }>;
}

async function listAllIncomingCoins(ownerId: string, coinType: string) {
  const out: Array<{ objectId: string; version: string; digest: string; balance: string }> = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await client
      .listCoins({ owner: ownerId, coinType, cursor })
      .catch(() => ({ objects: [] as any[], hasNextPage: false, cursor: undefined }));
    for (const c of res.objects || []) {
      const bal = BigInt(c.balance || '0');
      if (bal > 0n && c.objectId && c.version && c.digest) {
        out.push({
          objectId: String(c.objectId),
          version: String(c.version),
          digest: String(c.digest),
          balance: bal.toString(),
        });
      }
    }
    if (!res.hasNextPage || !res.cursor) break;
    cursor = res.cursor;
  }
  return out;
}

/**
 * Inspects live Sui Testnet state inside `IIdentityV2` (staged_balances Bag + incoming Transfer-to-Object coins)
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

  const coinGroups = new Map<
    string,
    { meta: Awaited<ReturnType<typeof resolveIWalletCoinType>>; bagKeys: Set<string> }
  >();

  const registerCoin = async (rawCoinType: string, explicitBagKey?: string) => {
    const cleanType = rawCoinType.trim();
    if (!cleanType) return;
    const meta = await resolveIWalletCoinType(cleanType);
    const groupKey = meta.coinType.toLowerCase();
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
  for (const { meta, bagKeys } of coinGroups.values()) {
    const keyList = Array.from(bagKeys);
    if (!keyList.includes(meta.coinType)) keyList.push(meta.coinType);

    const [receivingCoins, stagedResults] = await Promise.all([
      listAllIncomingCoins(identityId, meta.coinType),
      Promise.all(
        keyList.map(async (bagKey) => ({
          bagKey,
          stagedMist: await readStagedBalanceMist(identityId, meta.coinType, IWALLET_PACKAGE_ID, bagKey),
        }))
      ),
    ]);

    const receivingMist = receivingCoins.reduce((sum, c) => sum + BigInt(c.balance), 0n);
    const firstNonZeroIdx = stagedResults.findIndex((r) => r.stagedMist > 0n);
    const canonicalIdx = stagedResults.findIndex((r) => r.bagKey === meta.coinType);
    const attachIdx = firstNonZeroIdx >= 0 ? firstNonZeroIdx : canonicalIdx >= 0 ? canonicalIdx : 0;

    for (let i = 0; i < stagedResults.length; i++) {
      const { bagKey, stagedMist } = stagedResults[i];
      const entryReceivingCoins = i === attachIdx ? receivingCoins : [];
      const entryReceivingMist = i === attachIdx ? receivingMist : 0n;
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
    const suiRes = await resolveSuiNSName(input);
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
    for (const c of h.receivingCoins) {
      tx.moveCall({
        target: `${IWALLET_PACKAGE_ID}::prototype::receive_coin_v2`,
        typeArguments: [h.coinType],
        arguments: [
          tx.object(ctx.identityId),
          tx.pure.string(h.bagKey),
          tx.receivingRef({ objectId: c.objectId, version: c.version, digest: c.digest }),
        ],
      });
    }

    const [withdrawnCoin] = tx.moveCall({
      target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
      typeArguments: [h.coinType],
      arguments: [
        tx.object(ctx.identityId),
        tx.pure.u64(BigInt(h.totalRaw)),
        tx.pure.string(h.bagKey),
      ],
    });
    coinsToTransfer.push(withdrawnCoin);
  }

  tx.transferObjects(coinsToTransfer, tx.pure.address(destination));

  const txBytes = await buildUserSponsoredTransaction(tx, ctx.passkeyOwner, SWEEP_GAS_BUDGET_MIST);
  const txSha256 = crypto.createHash('sha256').update(txBytes).digest('hex');
  const secret = await getBackendHmacSecret();
  const jti = crypto.randomUUID();

  const sweepTicket = await new SignJWT({
    purpose: 'account_owner_sweep',
    identityId: ctx.identityId,
    passkeyOwner: ctx.passkeyOwner,
    destinationAddress: destination,
    txSha256,
    assetsSummary: holdings.map((h) => ({
      symbol: h.symbol,
      coinType: h.coinType,
      totalRaw: h.totalRaw,
      formattedBalance: h.formattedBalance,
    })),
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
  const secret = await getBackendHmacSecret();

  let verified: Awaited<ReturnType<typeof jwtVerify>>;
  try {
    verified = await jwtVerify(params.sweepTicket, secret, {
      issuer: ACCOUNT_ISSUER,
      audience: ACCOUNT_AUDIENCE,
    });
  } catch {
    throw new Error('Asset sweep transaction ticket expired or invalid. Click Prepare Move Transaction again.');
  }

  const p = verified.payload as Record<string, any>;
  const jti = String(p.jti || '');
  if (!jti || redeemedJtis.has(jti)) {
    throw new Error('This asset sweep transaction was already submitted.');
  }
  if (
    p.purpose !== 'account_owner_sweep' ||
    String(p.sub || '') !== ctx.user.sub ||
    String(p.identityId || '').toLowerCase() !== ctx.identityId ||
    String(p.passkeyOwner || '').toLowerCase() !== ctx.passkeyOwner
  ) {
    throw new Error('Sweep ticket does not match your authenticated Passkey-owned vault.');
  }

  const txBytes = Buffer.from(params.txBytesBase64, 'base64');
  const actualSha = crypto.createHash('sha256').update(txBytes).digest('hex');
  if (actualSha !== String(p.txSha256 || '')) {
    throw new Error('Sweep transaction bytes integrity mismatch.');
  }

  try {
    await verifyTransactionSignature(txBytes, params.passkeySignature, {
      address: ctx.passkeyOwner,
    });
  } catch (err) {
    throw new Error(
      `PASSKEY_TX_AUTH_FAILED: Transaction signature did not match IIdentityV2.owner (${ctx.passkeyOwner}). ${err instanceof Error ? err.message : ''}`.trim()
    );
  }

  pruneRedeemedJtis();
  redeemedJtis.set(jti, Number(p.exp || 0) * 1000 || Date.now() + CHALLENGE_TTL_SECONDS * 1000);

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
    await recordAssetTransfer({
      direction: 'SEND',
      assetSymbol: String(a.symbol || 'SUI'),
      coinType: String(a.coinType || SUI_COIN_TYPE),
      amountFormatted: String(a.formattedBalance || '0'),
      amountRaw: String(a.totalRaw || '0'),
      senderAddress: ctx.identityId,
      recipientAddress: destination,
      txDigest: digest,
      policyObjectId: ctx.identityId,
    }).catch(() => {});
  }

  const fresh = await fetchOnChainIWalletForAddress(ctx.identityId).catch(() => null);
  const remainingHoldings = await getLiveVaultNonZeroHoldings(
    ctx.identityId,
    fresh?.stagedBagId || ctx.onChain.stagedBagId,
    fresh ? fresh.stagedBagSize : ctx.onChain.stagedBagSize
  );

  return {
    digest,
    suiscanUrl: `https://suiscan.xyz/testnet/tx/${digest}`,
    destinationAddress: destination,
    movedAssets: assets,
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

  if (ctx.onChain.storedAgent) {
    saveIWalletAgent({
      ...ctx.onChain.storedAgent,
      suins_name: newSubDomain,
      suins_subname: newSubDomain,
      suins_nft_id: undefined,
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
    suiscanTxUrl: txDigest ? `https://suiscan.xyz/testnet/tx/${txDigest}` : null,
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

  return {
    deletedIdentityId: ctx.identityId,
    releasedSuinsName: ctx.currentSuins,
    passkeyAddress: ctx.passkeyOwner,
    passkeyUnlinked: Boolean(params.resetPasskeyAlso),
    digest: txDigest,
    suiscanTxUrl: txDigest ? `https://suiscan.xyz/testnet/tx/${txDigest}` : null,
  };
}
