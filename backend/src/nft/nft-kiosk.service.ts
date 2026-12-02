import { Injectable } from '@nestjs/common';
import { Transaction } from '@mysten/sui/transactions';
import type { AuthUser } from '../auth/user-context.js';
import {
  computeVaultGasShareMist,
  estimateSponsoredGasBudgetMist,
  GAS_SPONSOR_ALLOWANCE_MIST,
  gasStationAddress,
  gasStationClient,
  sponsorAndSignTransaction,
  ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST,
} from '../gas-station/gas-station.service.js';
import {
  appendReturnCoinToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  prepareZkIntentForAction,
  resolveIWalletAgent,
  SUI_COIN_TYPE,
  tryProveIntentViaLocalMachineSigner,
  withVaultMutationLock,
} from '../iwallet_zk.js';
import { resolvePlatformRecipient } from '../suins_match.js';
import { fetchRealtimeSuiPrice } from '../price/sui-price.js';
import type { ClientProofSubmission } from '../zk/zk-executor.js';
import {
  checkSuiCliAvailability,
  compileNftTemplateContract,
  renderNftContractFromTemplate,
  type NftTemplateCompileRequest,
} from './nft-template-compiler.js';
import {
  getNftTemplateDescriptor,
  listNftTemplateDescriptors,
  type NftCustomFieldSpec,
  type NftDeploymentMode,
  type NftTemplateKind,
} from './nft-template-registry.js';
import {
  buildDiceBearUrl,
  buildNftArtStudioPayload,
  getDiceBearPalette,
  getDiceBearStyle,
  normalizeDiceBearStyle,
  recommendDiceBearStylesForTemplate,
  sanitizeSeed,
  type DiceBearCategoryId,
  type DiceBearFormat,
  type NftArtworkSpec,
} from './dicebear-catalog.js';
import {
  getNftCollectionByIdOrName,
  getPlatformNftByIdOrName,
  getProtocolObjectId,
  getUserKioskByKioskIdFromDb,
  getUserKioskFromDb,
  listMarketplaceListingsFromDb,
  listNftCollectionsFromDb,
  listNftMarketplaceActivity,
  listUserNftsFromDb,
  recordNftMarketplaceActivity,
  recordVaultTransaction,
  saveNftCollectionToDb,
  saveUserKioskToDb,
  updateNftCollectionInDb,
  updatePlatformNftInDb,
  upsertPlatformNftInDb,
  type NftAccessoryMeta,
  type NftCollectionRecord,
  type NftCustodyState,
  type PlatformNftRecord,
  type UserKioskRecord,
} from '../db.js';

export const MIST_PER_SUI = 1_000_000_000n;
export const MAX_ROYALTY_BPS = 2500;
export const MAX_BATCH_MINT = 10;
export const MIN_PUBLISH_GAS_MIST = 110_000_000n; // 0.11 SUI realistic minimum for 3-module Move 2024 NFT package publish
export const IDEAL_PUBLISH_GAS_MIST = 150_000_000n; // 0.15 SUI preferred headroom
export const PUBLISH_GAS_HEADROOM_MIST = 5_000_000n; // 0.005 SUI safety buffer for Kiosk + boot tx

export function computeAdaptivePublishGasBudget(
  availableMist: bigint
):
  | { ok: true; gasBudgetMist: bigint }
  | { ok: false; availableMist: bigint; minRequiredMist: bigint } {
  if (availableMist < MIN_PUBLISH_GAS_MIST) {
    return {
      ok: false,
      availableMist,
      minRequiredMist: MIN_PUBLISH_GAS_MIST,
    };
  }
  if (availableMist >= IDEAL_PUBLISH_GAS_MIST) {
    return { ok: true, gasBudgetMist: IDEAL_PUBLISH_GAS_MIST };
  }
  const adapted = availableMist - PUBLISH_GAS_HEADROOM_MIST;
  return {
    ok: true,
    gasBudgetMist: adapted >= MIN_PUBLISH_GAS_MIST ? adapted : MIN_PUBLISH_GAS_MIST,
  };
}

export interface NftProtocolConfig {
  packageId: string;
  transferPolicyId: string;
  nftType: string;
}

export function suiToMist(suiAmount: number | string | undefined | null): bigint {
  const n = Number(suiAmount ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0n;
  return BigInt(Math.round(n * 1_000_000_000));
}

export function mistToSuiNumber(mist: string | bigint | number | undefined | null): number {
  try {
    const raw = BigInt(mist ?? 0);
    return Number((Number(raw) / 1_000_000_000).toFixed(6));
  } catch {
    return 0;
  }
}

export function computeRoyaltyMist(salePriceMist: bigint, royaltyBps: number): bigint {
  const clampedBps = BigInt(Math.max(0, Math.min(MAX_ROYALTY_BPS, Math.round(royaltyBps || 0))));
  if (salePriceMist <= 0n || clampedBps <= 0n) return 0n;
  return (salePriceMist * clampedBps + 9_999n) / 10_000n;
}

export function normalizeAttributesMap(
  raw?: Record<string, unknown> | Array<{ key: string; value: string }> | null
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const k = String(item?.key || '').trim();
      const v = String(item?.value ?? '').trim();
      if (k) out[k.slice(0, 64)] = v.slice(0, 160);
    }
    return out;
  }
  for (const [kRaw, vRaw] of Object.entries(raw)) {
    const k = String(kRaw || '').trim();
    if (!k) continue;
    const v = String(vRaw ?? '').trim();
    out[k.slice(0, 64)] = v.slice(0, 160);
  }
  return out;
}

export function assertCollectionOwnership(
  collection: NftCollectionRecord,
  identityId: string,
  user: AuthUser
): void {
  const callerIds = new Set(
    [identityId, user.address, user.agentId, user.gmail]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase())
  );
  const owned =
    callerIds.has(collection.creator_identity_id.toLowerCase()) ||
    callerIds.has(collection.creator_address.toLowerCase()) ||
    (Boolean(collection.creator_gmail) && callerIds.has(collection.creator_gmail!.toLowerCase()));
  if (!owned) {
    throw new Error(
      `Forbidden: you do not own collection "${collection.name}" (${collection.collection_id}).`
    );
  }
}

export function assertNftOwnership(
  nft: PlatformNftRecord,
  identityId: string,
  user: AuthUser
): void {
  const callerIds = new Set(
    [identityId, user.address, user.agentId, user.gmail]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase())
  );
  const owned =
    callerIds.has(nft.owner_identity_id.toLowerCase()) ||
    callerIds.has(nft.owner_address.toLowerCase()) ||
    (Boolean(nft.owner_gmail) && callerIds.has(nft.owner_gmail!.toLowerCase()));
  if (!owned) {
    throw new Error(`Forbidden: you do not own NFT "${nft.name}" (${nft.nft_id}).`);
  }
}

export interface LaunchCollectionInput {
  name: string;
  symbol?: string;
  description?: string;
  imageUrl?: string;
  bannerUrl?: string;
  dicebearStyle?: string;
  dicebearSeedPrefix?: string;
  dicebearBackground?: string;
  dicebearPaletteId?: string;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  customImageUrls?: string[];
  templateKind?: NftTemplateKind;
  deploymentMode?: NftDeploymentMode;
  moduleName?: string;
  structName?: string;
  transferable?: boolean;
  customFields?: NftCustomFieldSpec[];
  customEvents?: string[];
  templateConfig?: Record<string, unknown>;
  maxSupply?: number;
  mintPriceSui?: number;
  royaltyPct?: number;
  royaltyBps?: number;
  lockInKioskDefault?: boolean;
  mutableMetadata?: boolean;
}

export interface PreviewContractInput extends NftTemplateCompileRequest {
  compile?: boolean;
}

export interface ExecuteNftActionInput {
  nftRef: string;
  action:
    | 'check_in_ticket'
    | 'redeem_ticket'
    | 'update_seat'
    | 'renew_pass'
    | 'upgrade_tier'
    | 'award_points'
    | 'set_pass_active'
    | 'level_up'
    | 'grant_xp'
    | 'update_combat_stats'
    | 'revoke_credential'
    | 'update_custom_fields'
    | 'emit_custom_event';
  params?: Record<string, any>;
}

export interface CollectionAbi {
  packageId: string;
  moduleName: string;
  structName: string;
  nftType: string;
  transferPolicyId: string;
  transferable: boolean;
  templateKind: NftTemplateKind;
  customFields: NftCustomFieldSpec[];
  deploymentMode: NftDeploymentMode;
}

export function resolveCollectionAbi(coll: NftCollectionRecord): CollectionAbi {
  const parts = String(coll.nft_type || '').split('::');
  const moduleName = (coll.module_name || parts[1] || 'collection').trim();
  const structName = (coll.struct_name || parts[2] || 'IWalletNft').trim();
  const packageId = (coll.package_id || parts[0] || '').trim();
  const nftType = coll.nft_type || `${packageId}::${moduleName}::${structName}`;
  const manifest = coll.contract_manifest_json || {};
  const templateKind = (coll.template_kind || manifest.templateKind || 'collectible_pfp') as NftTemplateKind;
  const transferable =
    coll.transferable !== undefined
      ? Boolean(coll.transferable)
      : manifest.transferable !== undefined
        ? Boolean(manifest.transferable)
        : templateKind !== 'soulbound_badge';
  return {
    packageId,
    moduleName,
    structName,
    nftType,
    transferPolicyId: coll.transfer_policy_id || '',
    transferable,
    templateKind,
    customFields: Array.isArray(manifest.customFields) ? manifest.customFields : [],
    deploymentMode: (coll.deployment_mode || 'shared_fast') as NftDeploymentMode,
  };
}

export interface UpdateCollectionInput {
  collectionRef: string;
  description?: string;
  imageUrl?: string;
  bannerUrl?: string;
  maxSupply?: number;
  mintPriceSui?: number;
  royaltyPct?: number;
  royaltyBps?: number;
  lockInKioskDefault?: boolean;
  mintPaused?: boolean;
}

export interface MintNftInput {
  collectionRef?: string;
  name?: string;
  description?: string;
  imageUrl?: string;
  dicebearStyle?: string;
  dicebearSeedPrefix?: string;
  dicebearBackground?: string;
  dicebearPaletteId?: string;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  customImageUrls?: string[];
  projectUrl?: string;
  tier?: string;
  attributes?: Record<string, unknown> | Array<{ key: string; value: string }>;
  customState?: Record<string, unknown>;
  quantity?: number;
  lockInKiosk?: boolean;
  placeInKiosk?: boolean;
  recipientAddress?: string;
}

export interface ManageKioskCustodyInput {
  nftRef: string;
  action: 'place' | 'lock' | 'take';
  recipientAddress?: string;
  nftType?: string;
}

export interface ManipulateNftInput {
  nftRef: string;
  name?: string;
  description?: string;
  imageUrl?: string;
  dicebearStyle?: string;
  dicebearSeed?: string;
  dicebearBackground?: string;
  dicebearPaletteId?: string;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  tier?: string;
  setAttributes?: Record<string, unknown> | Array<{ key: string; value: string }>;
  removeAttributes?: string[];
  attachAccessory?: {
    slot: string;
    name: string;
    imageUrl?: string;
    bonus?: string;
  };
  detachAccessorySlot?: string;
  freezeMetadata?: boolean;
}

export interface ListNftInput {
  nftRef: string;
  priceSui: number;
  exclusiveBuyer?: string;
}

export interface WithdrawProfitsInput {
  scope?: 'kiosk' | 'collection' | 'all';
  collectionRef?: string;
  amountSui?: number;
}

export interface VaultGasShareExecutionMeta {
  vaultGasShareMist: bigint;
  vaultGasShareSui: number;
  sponsoredGasMist: bigint;
  sponsoredGasSui: number;
  estimatedGasMist: bigint;
}

export interface VaultGasProofContext {
  proof: ClientProofSubmission;
  /** Exact MIST amount proven on device (prevents EIntentMismatch from minor simulation jitter). */
  lockedVaultGasShareMist?: bigint;
}

type SponsoredExecutionOutcome =
  | {
      status: 'executed';
      digest: string;
      createdObjects: Array<{ objectId: string; objectType: string }>;
      gasMeta: VaultGasShareExecutionMeta;
    }
  | {
      status: 'REQUIRES_CLIENT_ZK_PROOF';
      custodyMode: 'user-machine';
      pendingZkIntent: any;
      message: string;
    };

function gasShareFields(gasMeta?: VaultGasShareExecutionMeta): Record<string, any> {
  if (!gasMeta || gasMeta.vaultGasShareMist <= 0n) return {};
  return {
    vaultGasShareMist: gasMeta.vaultGasShareMist.toString(),
    vaultGasShareSui: gasMeta.vaultGasShareSui,
    sponsoredGasMist: gasMeta.sponsoredGasMist.toString(),
    sponsoredGasSui: gasMeta.sponsoredGasSui,
  };
}

export interface NftKioskRuntimeDeps {
  resolveProtocolConfig?: () => Promise<NftProtocolConfig>;
  resolveUserVault?: (user: AuthUser) => Promise<{
    identityId: string;
    agentName: string;
    ownerAddress: string;
    gmail: string | null;
    suiBalanceMist: bigint;
  }>;
  executeTx?: (
    tx: Transaction,
    opts?: { gasBudgetMist?: bigint }
  ) => Promise<{
    digest: string;
    createdObjects: Array<{ objectId: string; objectType: string }>;
  }>;
  estimateGasMist?: (tx: Transaction) => Promise<{
    estimatedMist: bigint;
    budgetMist: bigint;
    availableMist: bigint;
  }>;
  appendVaultGasShare?: (
    tx: Transaction,
    params: {
      vault: { identityId: string; agentName: string; suiBalanceMist: bigint };
      vaultShareMist: bigint;
      recipientAddress: string;
      gasProof?: ClientProofSubmission;
      alreadyStagedSuiInTx?: boolean;
      resumePayload?: Record<string, any>;
    }
  ) => Promise<
    | { ok: true }
    | {
        status: 'REQUIRES_CLIENT_ZK_PROOF';
        custodyMode: 'user-machine';
        pendingZkIntent: any;
        message: string;
      }
  >;
  readKioskProfitsMist?: (kioskId: string) => Promise<bigint>;
  readCollectionRoyaltyMist?: (collectionId: string) => Promise<bigint>;
  resolveRecipient?: (target: string) => Promise<{ address: string; label: string; isExternal: boolean }>;
  fetchSuiPriceUsd?: () => Promise<number>;
}

function defaultParseObjectFieldBigInt(objJson: any, fieldPath: string[]): bigint {
  let cur = objJson;
  for (const key of fieldPath) {
    if (cur && typeof cur === 'object' && key in cur) {
      cur = cur[key];
    } else {
      return 0n;
    }
  }
  if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'bigint') {
    try {
      return BigInt(cur);
    } catch {
      return 0n;
    }
  }
  if (cur && typeof cur === 'object' && 'value' in cur) {
    try {
      return BigInt((cur as any).value);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

@Injectable()
export class NftKioskService {
  private readonly deps: NftKioskRuntimeDeps;

  constructor(deps: NftKioskRuntimeDeps = {}) {
    this.deps = deps;
  }

  async resolveProtocolConfig(): Promise<NftProtocolConfig> {
    if (this.deps.resolveProtocolConfig) {
      return this.deps.resolveProtocolConfig();
    }
    const [dbPkg, dbPolicy] = await Promise.all([
      getProtocolObjectId('nft_protocol_package_id', ''),
      getProtocolObjectId('nft_transfer_policy_id', ''),
    ]);
    const packageId = (process.env.NFT_PROTOCOL_PACKAGE_ID || dbPkg || '').trim();
    const transferPolicyId = (process.env.NFT_TRANSFER_POLICY_ID || dbPolicy || '').trim();
    if (!packageId || !transferPolicyId) {
      throw new Error(
        'NFT_PROTOCOL_NOT_DEPLOYED: nft_protocol Move package is not published on Sui Testnet yet. Fund the Gas Station wallet with Testnet SUI and run `pnpm --dir backend run publish:nft-protocol`, or set NFT_PROTOCOL_PACKAGE_ID and NFT_TRANSFER_POLICY_ID in backend/.env.'
      );
    }
    return {
      packageId,
      transferPolicyId,
      nftType: `${packageId}::collection::IWalletNft`,
    };
  }

  async resolveUserVault(user: AuthUser) {
    if (this.deps.resolveUserVault) {
      return this.deps.resolveUserVault(user);
    }
    const portfolio = await getIWalletVaultPortfolio();
    if (!portfolio.hasIWallet || !portfolio.identityId) {
      throw new Error(
        'No provisioned iWallet (IIdentityV2) found for your account. Complete iWallet onboarding first.'
      );
    }
    return {
      identityId: portfolio.identityId,
      agentName: portfolio.agentName || 'iWallet',
      ownerAddress: user.address || portfolio.identityId,
      gmail: user.gmail || null,
      suiBalanceMist: BigInt(portfolio.sui.balanceMist || '0'),
    };
  }

  /**
   * Executes a sponsored NFT/Kiosk PTB under the platform fee rule:
   * - Gas Station sponsors up to `GAS_SPONSOR_ALLOWANCE_MIST` (0.05 SUI) per action.
   * - If measured gas exceeds 0.05 SUI, withdraws the remainder (`E + overhead - 0.05 SUI`)
   *   from the user's `IIdentityV2` vault to `gasStationAddress` INSIDE the same atomic PTB.
   * - Uses local machine signer automatically when available, or returns `REQUIRES_CLIENT_ZK_PROOF`
   *   (`action: 'nft_gas_share'`) for device-proved pause/resume.
   */
  private async executeWithVaultGasShare(
    user: AuthUser,
    tx: Transaction,
    opts: {
      vault: {
        identityId: string;
        agentName: string;
        ownerAddress: string;
        gmail: string | null;
        suiBalanceMist: bigint;
      };
      action: string;
      resumePayload?: Record<string, any>;
      gasProofCtx?: VaultGasProofContext;
      alreadyStagedSuiInTx?: boolean;
      gasBudgetMist?: bigint;
    }
  ): Promise<SponsoredExecutionOutcome> {
    const zeroMeta: VaultGasShareExecutionMeta = {
      vaultGasShareMist: 0n,
      vaultGasShareSui: 0,
      sponsoredGasMist: 0n,
      sponsoredGasSui: 0,
      estimatedGasMist: 0n,
    };

    // Fast path for unit tests that inject only `executeTx` without a gas estimator
    if (this.deps.executeTx && !this.deps.estimateGasMist) {
      const exec = await this.deps.executeTx(tx, { gasBudgetMist: opts.gasBudgetMist });
      return { status: 'executed', ...exec, gasMeta: zeroMeta };
    }

    let estimate: { estimatedMist: bigint; budgetMist: bigint; availableMist: bigint } | null = null;
    try {
      estimate = this.deps.estimateGasMist
        ? await this.deps.estimateGasMist(tx)
        : await estimateSponsoredGasBudgetMist(tx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/GAS_STATION_LOW_SUI/i.test(msg)) {
        console.warn(`[NftKioskService] ${msg}`);
        throw err;
      }
      // Simulation failed for a Move abort or transient RPC issue; execute with default budget so
      // the real on-chain error surfaces cleanly in server diagnostics.
      console.warn(`[NftKioskService] Gas estimation skipped (${opts.action}): ${msg}`);
    }

    if (!estimate) {
      const exec = await this.executeSponsoredTx(tx, {
        gasBudgetMist: opts.gasBudgetMist,
        skipEstimate: true,
      });
      return { status: 'executed', ...exec, gasMeta: zeroMeta };
    }

    const share = computeVaultGasShareMist({ estimatedMist: estimate.estimatedMist });

    // Action fits within the 0.05 SUI Gas Station allowance -> completely free for the user's vault!
    if (share.vaultShareMist <= 0n) {
      const finalBudget =
        opts.gasBudgetMist && opts.gasBudgetMist > estimate.budgetMist
          ? opts.gasBudgetMist
          : estimate.budgetMist;
      console.log(
        `[NftKioskService] Gas (${opts.action}): ~${mistToSuiNumber(estimate.estimatedMist)} SUI <= ${mistToSuiNumber(
          GAS_SPONSOR_ALLOWANCE_MIST
        )} SUI allowance (100% Gas Station sponsored, budget ${mistToSuiNumber(finalBudget)} SUI)`
      );
      const exec = await this.executeSponsoredTx(tx, {
        gasBudgetMist: finalBudget,
        skipEstimate: true,
      });
      return {
        status: 'executed',
        ...exec,
        gasMeta: {
          vaultGasShareMist: 0n,
          vaultGasShareSui: 0,
          sponsoredGasMist: share.sponsoredMist,
          sponsoredGasSui: mistToSuiNumber(share.sponsoredMist),
          estimatedGasMist: estimate.estimatedMist,
        },
      };
    }

    // Action exceeds 0.05 SUI -> user's iWallet vault reimburses the difference inside the SAME PTB.
    // On device-proved resume, honor the exact proven MIST amount (within sanity bounds) to avoid
    // EIntentMismatch from minor gas fluctuation between pause and resume.
    let vaultShareMist = share.vaultShareMist;
    if (
      opts.gasProofCtx?.lockedVaultGasShareMist &&
      opts.gasProofCtx.lockedVaultGasShareMist > 0n
    ) {
      const locked = opts.gasProofCtx.lockedVaultGasShareMist;
      const diff = locked > share.vaultShareMist ? locked - share.vaultShareMist : share.vaultShareMist - locked;
      if (diff <= 50_000_000n) {
        vaultShareMist = locked;
      }
    }

    if (opts.vault.suiBalanceMist < vaultShareMist) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Your iWallet needs ${mistToSuiNumber(
          vaultShareMist
        )} SUI to cover network fees for this action, but your vault holds ${mistToSuiNumber(
          opts.vault.suiBalanceMist
        )} SUI.`
      );
    }

    if (this.deps.appendVaultGasShare) {
      const appended = await this.deps.appendVaultGasShare(tx, {
        vault: opts.vault,
        vaultShareMist,
        recipientAddress: gasStationAddress,
        gasProof: opts.gasProofCtx?.proof,
        alreadyStagedSuiInTx: opts.alreadyStagedSuiInTx,
        resumePayload: opts.resumePayload,
      });
      if ('status' in appended && appended.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return appended;
      }
    } else {
      const agent = await resolveIWalletAgent(opts.vault.agentName);
      const custodyMode = getAgentCustodyMode(agent);
      let effectiveGasProof = opts.gasProofCtx?.proof;

      if (!effectiveGasProof && custodyMode === 'user-machine') {
        const localProof = await tryProveIntentViaLocalMachineSigner({
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: vaultShareMist,
          recipientAddress: gasStationAddress,
        });
        if (localProof) {
          effectiveGasProof = localProof;
        } else {
          return prepareZkIntentForAction({
            action: 'nft_gas_share',
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: vaultShareMist,
            recipientAddress: gasStationAddress,
            actionPayload: {
              ...(opts.resumePayload || {}),
              vaultGasShareMist: vaultShareMist.toString(),
            },
          });
        }
      }

      const zkRes = effectiveGasProof
        ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: vaultShareMist,
            recipientAddress: gasStationAddress,
            skipStaging: Boolean(opts.alreadyStagedSuiInTx),
            ...effectiveGasProof,
          })
        : await buildIWalletZkWithdrawalInTx(tx, {
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: vaultShareMist,
            recipientAddress: gasStationAddress,
            skipStaging: Boolean(opts.alreadyStagedSuiInTx),
          });
      tx.transferObjects([zkRes.withdrawnCoin], tx.pure.address(gasStationAddress));
    }

    // Re-measure the combined PTB (action + vault gas-share withdrawal) so the gas cap is exact
    let combinedBudget = estimate.budgetMist + ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST * 2n;
    if (!this.deps.executeTx && !this.deps.estimateGasMist) {
      try {
        const combinedEst = await estimateSponsoredGasBudgetMist(tx);
        if (combinedEst.budgetMist > combinedBudget) {
          combinedBudget = combinedEst.budgetMist;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/GAS_STATION_LOW_SUI/i.test(msg)) throw err;
        // Fall back to bumped budget if combined simulation fails transiently
      }
    }
    if (estimate.availableMist > 0n && combinedBudget > estimate.availableMist) {
      combinedBudget = estimate.availableMist;
    }

    console.log(
      `[NftKioskService] Gas (${opts.action}): ~${mistToSuiNumber(estimate.estimatedMist)} SUI -> vault pays ${mistToSuiNumber(
        vaultShareMist
      )} SUI, Gas Station sponsors ${mistToSuiNumber(share.sponsoredMist)} SUI (budget ${mistToSuiNumber(
        combinedBudget
      )} SUI)`
    );

    const exec = await this.executeSponsoredTx(tx, {
      gasBudgetMist: combinedBudget,
      skipEstimate: true,
    });

    await recordVaultTransaction({
      txDigest: exec.digest,
      identityId: opts.vault.identityId,
      userAddress: user.address || null,
      userGmail: user.gmail || null,
      protocol: 'gas',
      action: 'nft_gas_share',
      category: 'nft',
      direction: 'OUT',
      assetSymbol: 'SUI',
      coinType: SUI_COIN_TYPE,
      amountRaw: vaultShareMist,
      amountFormatted: `${mistToSuiNumber(vaultShareMist)} SUI`,
      counterpartyAddress: gasStationAddress,
      summary: `Covered ${mistToSuiNumber(vaultShareMist)} SUI network fee above ${mistToSuiNumber(
        share.sponsoredMist
      )} SUI sponsored allowance (${opts.action})`,
      metadata: {
        parentAction: opts.action,
        estimatedGasMist: estimate.estimatedMist.toString(),
        sponsoredGasMist: share.sponsoredMist.toString(),
        vaultGasShareMist: vaultShareMist.toString(),
      },
    }).catch(() => {});

    return {
      status: 'executed',
      ...exec,
      gasMeta: {
        vaultGasShareMist: vaultShareMist,
        vaultGasShareSui: mistToSuiNumber(vaultShareMist),
        sponsoredGasMist: share.sponsoredMist,
        sponsoredGasSui: mistToSuiNumber(share.sponsoredMist),
        estimatedGasMist: estimate.estimatedMist,
      },
    };
  }

  private async executeSponsoredTx(
    tx: Transaction,
    opts?: { gasBudgetMist?: bigint; skipEstimate?: boolean }
  ): Promise<{
    digest: string;
    createdObjects: Array<{ objectId: string; objectType: string }>;
  }> {
    if (this.deps.executeTx) {
      return this.deps.executeTx(tx, opts);
    }

    // Measure the real gas cost with a free simulation instead of guessing a fixed budget
    // (e.g. a 3-module Move package publish costs ~1.1 SUI on Testnet, far above 0.15 SUI).
    let gasBudgetMist = opts?.gasBudgetMist;
    if (!opts?.skipEstimate) {
      try {
        const estimate = await estimateSponsoredGasBudgetMist(tx);
        if (!gasBudgetMist || estimate.budgetMist > gasBudgetMist) {
          gasBudgetMist = estimate.budgetMist;
        }
        console.log(
          `[NftKioskService] Gas estimate: ~${mistToSuiNumber(estimate.estimatedMist)} SUI -> budget ${mistToSuiNumber(
            gasBudgetMist
          )} SUI (sponsor holds ${mistToSuiNumber(estimate.availableMist)} SUI)`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/GAS_STATION_LOW_SUI/i.test(msg)) {
          console.warn(`[NftKioskService] ${msg}`);
          throw err;
        }
        // Simulation failed for another reason (e.g. Move abort): execute with the default budget
        // so the real on-chain error surfaces in diagnostics.
        console.warn(`[NftKioskService] Gas estimation skipped: ${msg}`);
      }
    }

    const res = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
      ...(gasBudgetMist ? { gasBudgetMist } : {}),
    });
    if (res.$kind === 'FailedTransaction') {
      throw new Error(
        `Sui transaction failed: ${res.FailedTransaction.status.error?.message || 'Unknown Move abort'}`
      );
    }
    await gasStationClient.waitForTransaction({ result: res });
    const createdObjects: Array<{ objectId: string; objectType: string }> = [];
    for (const ch of res.Transaction.effects.changedObjects) {
      if (ch.idOperation === 'Created') {
        createdObjects.push({
          objectId: ch.objectId,
          objectType: res.Transaction.objectTypes[ch.objectId] || '',
        });
      }
    }
    return { digest: res.Transaction.digest, createdObjects };
  }

  private async readKioskProfitsMist(kioskId: string): Promise<bigint> {
    if (this.deps.readKioskProfitsMist) {
      return this.deps.readKioskProfitsMist(kioskId);
    }
    try {
      const obj = await gasStationClient.getObject({
        objectId: kioskId,
        include: { json: true },
      });
      const json = (obj as any)?.object?.json;
      return defaultParseObjectFieldBigInt(json, ['profits']);
    } catch {
      return 0n;
    }
  }

  private async readCollectionRoyaltyMist(collectionId: string): Promise<bigint> {
    if (this.deps.readCollectionRoyaltyMist) {
      return this.deps.readCollectionRoyaltyMist(collectionId);
    }
    try {
      const obj = await gasStationClient.getObject({
        objectId: collectionId,
        include: { json: true },
      });
      const json = (obj as any)?.object?.json;
      return defaultParseObjectFieldBigInt(json, ['royalty_balance']);
    } catch {
      return 0n;
    }
  }

  private async resolveRecipientAddress(
    rawRecipient: string
  ): Promise<{ address: string; label: string; isExternal: boolean }> {
    if (this.deps.resolveRecipient) {
      return this.deps.resolveRecipient(rawRecipient);
    }
    const clean = rawRecipient.trim();
    if (/^0x[0-9a-fA-F]{16,64}$/.test(clean)) {
      return { address: clean.toLowerCase(), label: clean, isExternal: true };
    }
    const resolved = await resolvePlatformRecipient(clean);
    if (resolved.status !== 'exact_onchain' || !resolved.targetAddress) {
      const candidate = 'candidateDomain' in resolved ? resolved.candidateDomain : clean;
      throw new Error(
        `Recipient "${candidate || clean}" could not be verified on Sui Testnet.`
      );
    }
    const isExternal = !String(resolved.domain || '')
      .toLowerCase()
      .endsWith('.iwallet.sui');
    return {
      address: resolved.targetAddress.toLowerCase(),
      label: resolved.domain || resolved.label || resolved.targetAddress,
      isExternal,
    };
  }

  private async getSuiUsdPrice(): Promise<number> {
    if (this.deps.fetchSuiPriceUsd) return this.deps.fetchSuiPriceUsd();
    try {
      const q = await fetchRealtimeSuiPrice({ currency: 'USD' });
      return Number(q?.priceUsd || q?.price || 0);
    } catch {
      return 0;
    }
  }

  /**
   * Auto-provisions a dedicated shared Sui `0x2::kiosk::Kiosk` + `KioskOwnerCap`
   * bound 1:1 to the user's `IIdentityV2` vault (mirroring DeepBook BalanceManager).
   */
  async ensureUserKiosk(user: AuthUser): Promise<{
    kiosk: UserKioskRecord;
    createdNow: boolean;
  }> {
    const vault = await this.resolveUserVault(user);
    const existing = await getUserKioskFromDb(vault.identityId);
    if (existing) {
      return { kiosk: existing, createdNow: false };
    }

    return withVaultMutationLock(`kiosk_init:${vault.identityId.toLowerCase()}`, async () => {
      const recheck = await getUserKioskFromDb(vault.identityId);
      if (recheck) {
        return { kiosk: recheck, createdNow: false };
      }

      const tx = new Transaction();
      const [kioskObj, kioskCap] = tx.moveCall({
        target: '0x2::kiosk::new',
        arguments: [],
      });
      tx.moveCall({
        target: '0x2::kiosk::set_owner_custom',
        arguments: [kioskObj, kioskCap, tx.pure.address(vault.identityId)],
      });
      tx.moveCall({
        target: '0x2::transfer::public_share_object',
        typeArguments: ['0x2::kiosk::Kiosk'],
        arguments: [kioskObj],
      });
      tx.transferObjects([kioskCap], tx.pure.address(gasStationAddress));
      attachIWalletTraceLink(tx, vault.identityId, 'nft', 'create_kiosk', vault.agentName);

      const execRes = await this.executeSponsoredTx(tx);
      const kioskCreated = execRes.createdObjects.find((o) =>
        o.objectType.includes('::kiosk::Kiosk') && !o.objectType.includes('KioskOwnerCap')
      );
      const capCreated = execRes.createdObjects.find((o) =>
        o.objectType.includes('::kiosk::KioskOwnerCap')
      );
      if (!kioskCreated || !capCreated) {
        throw new Error('Kiosk creation succeeded on-chain but Kiosk / KioskOwnerCap IDs were not found.');
      }

      const saved = await saveUserKioskToDb({
        identityId: vault.identityId,
        ownerAddress: vault.ownerAddress,
        userGmail: vault.gmail,
        kioskId: kioskCreated.objectId,
        kioskCapId: capCreated.objectId,
        txDigest: execRes.digest,
      });

      await Promise.all([
        recordVaultTransaction({
          txDigest: execRes.digest,
          identityId: vault.identityId,
          userAddress: user.address || null,
          userGmail: user.gmail || null,
          protocol: 'nft',
          action: 'create_kiosk',
          category: 'nft',
          direction: 'SELF',
          summary: `Created personal Sui Kiosk (${kioskCreated.objectId.slice(0, 10)}...)`,
          metadata: { kioskId: kioskCreated.objectId, kioskCapId: capCreated.objectId },
        }),
        recordNftMarketplaceActivity({
          eventKind: 'KIOSK_CREATED',
          kioskId: kioskCreated.objectId,
          actorIdentityId: vault.identityId,
          summary: `Created personal Sui Kiosk`,
          txDigest: execRes.digest,
        }),
      ]);

      return { kiosk: saved, createdNow: true };
    });
  }

  /**
   * 0a. Lists all 6 built-in generic Move 2024 NFT contract templates & live compiler readiness.
   */
  async listTemplates() {
    const cli = await checkSuiCliAvailability();
    return {
      suiCliAvailable: cli.available,
      suiCliVersion: cli.version,
      defaultDeploymentMode: (cli.available ? 'dedicated_contract' : 'shared_fast') as NftDeploymentMode,
      templates: listNftTemplateDescriptors(),
    };
  }

  /**
   * 0b. Renders (and optionally dry-run compiles) a bespoke Move 2024 NFT contract before publishing.
   */
  async previewContract(input: PreviewContractInput) {
    const rendered = renderNftContractFromTemplate(input);
    const cli = await checkSuiCliAvailability();
    let compileResult: {
      compiled: boolean;
      moduleCount: number;
      dependencyCount: number;
      compileDurationMs: number;
      cacheHit: boolean;
      error?: string;
    } = {
      compiled: false,
      moduleCount: 0,
      dependencyCount: 0,
      compileDurationMs: 0,
      cacheHit: false,
    };

    if (input.compile !== false) {
      if (!cli.available) {
        compileResult.error = 'Sui CLI unavailable in current environment; shared_fast fallback will be used.';
      } else {
        const compiled = await compileNftTemplateContract(input);
        compileResult = {
          compiled: true,
          moduleCount: compiled.modules.length,
          dependencyCount: compiled.dependencies.length,
          compileDurationMs: compiled.compileDurationMs,
          cacheHit: compiled.cacheHit,
        };
      }
    }

    return {
      status: 'previewed',
      suiCliAvailable: cli.available,
      templateKind: rendered.templateKind,
      packageName: rendered.packageName,
      moduleName: rendered.moduleName,
      structName: rendered.structName,
      transferable: rendered.transferable,
      moveTypePreview: `0x<PUBLISHED_PACKAGE>::${rendered.moduleName}::${rendered.structName}`,
      sourceSha256: rendered.sourceSha256,
      manifest: rendered.manifest,
      compilation: compileResult,
      mainMoveSource: rendered.mainMoveSource,
      hasRoyaltyRule: Boolean(rendered.royaltyRuleSource),
      hasKioskLockRule: Boolean(rendered.kioskLockRuleSource),
    };
  }

  /**
   * 0.5. Interactive DiceBear v11.x Artwork Studio Catalog (7 curated categories, 69 verified styles, 22 animated SVG styles)
   * + template-matched agent recommendations + custom collection upload readiness.
   */
  browseArtStyles(input?: {
    templateKind?: NftTemplateKind;
    categoryId?: DiceBearCategoryId | 'recommended' | 'animated';
    style?: string;
    collectionName?: string;
    seedPrefix?: string;
    quantity?: number;
    mode?: 'dicebear' | 'upload';
    format?: DiceBearFormat;
    animated?: boolean;
    paletteId?: string;
  }) {
    const studio = buildNftArtStudioPayload(input);
    return {
      status: 'art_studio_ready',
      ...studio,
      categorySummary: studio.categories.map((c) => ({
        id: c.id,
        name: c.name,
        styleCount: c.styleCount,
        animatedCount: c.animatedCount,
        styles: c.styles.map((s) => s.slug),
      })),
    };
  }

  /**
   * 1. Single-PTB Hybrid Template-First NFT Contract & Collection Launch:
   * - `dedicated_contract` (default when sui CLI available): compiles & publishes a bespoke Move 2024
   *   package (`0xPKG::<module>::<Struct>`) whose `iw_launch::init` atomically creates Publisher,
   *   TransferPolicy<T>, royalty_rule, kiosk_lock_rule, NftCollection, and CollectionAdminCap —
   *   fused with Kiosk creation (if needed) and vault gas-share reimbursement into ONE atomic PTB.
   *   Display V2 (`0xd`) registers automatically inside the first mint's PTB.
   * - `shared_fast` (explicitly requested or fallback if sui CLI unavailable): launches on shared
   *   `nft-protocol` fused with Kiosk creation (if needed) in ONE PTB.
   */
  async launchCollection(
    user: AuthUser,
    input: LaunchCollectionInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const cleanName = String(input.name || '').trim();
    if (!cleanName) {
      throw new Error('Collection name is required.');
    }
    const descriptor = getNftTemplateDescriptor(input.templateKind || 'collectible_pfp');
    const templateKind = descriptor.kind;
    const transferable =
      templateKind === 'soulbound_badge'
        ? false
        : input.transferable !== undefined
          ? Boolean(input.transferable)
          : descriptor.defaultTransferable;

    const cleanSymbol = (
      String(input.symbol || '')
        .trim()
        .replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase() ||
      cleanName
        .replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase()
        .slice(0, 6) ||
      'NFT'
    ).slice(0, 12);

    const royaltyBps = !transferable
      ? 0
      : input.royaltyBps !== undefined
        ? Math.round(Number(input.royaltyBps))
        : input.royaltyPct !== undefined
          ? Math.round(Number(input.royaltyPct) * 100)
          : descriptor.defaultRoyaltyBps;
    if (!Number.isFinite(royaltyBps) || royaltyBps < 0 || royaltyBps > MAX_ROYALTY_BPS) {
      throw new Error(`Royalty must be between 0% and ${MAX_ROYALTY_BPS / 100}% (0–${MAX_ROYALTY_BPS} bps).`);
    }

    const maxSupply = Math.max(0, Math.floor(Number(input.maxSupply ?? 0)));
    const mintPriceMist = suiToMist(input.mintPriceSui ?? 0);
    const lockInKioskDefault = !transferable
      ? false
      : input.lockInKioskDefault !== undefined
        ? Boolean(input.lockInKioskDefault)
        : descriptor.defaultLockInKiosk;
    const mutableMetadata =
      input.mutableMetadata !== undefined
        ? Boolean(input.mutableMetadata)
        : descriptor.defaultMutableMetadata;
    const description = (input.description || `${cleanName} (${descriptor.title}) on Sui iWallet`).trim();

    const cleanedCustomUrls = Array.isArray(input.customImageUrls)
      ? input.customImageUrls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
      : [];
    const requestedDicebearStyle = normalizeDiceBearStyle(input.dicebearStyle);
    const defaultRecommendedStyle = recommendDiceBearStylesForTemplate(templateKind)[0] || 'adventurer';
    const resolvedDicebearStyle = requestedDicebearStyle || defaultRecommendedStyle;
    const styleDescriptor = getDiceBearStyle(resolvedDicebearStyle);
    const palette = getDiceBearPalette(input.dicebearPaletteId || styleDescriptor?.defaultPaletteId);
    const resolvedFormat: DiceBearFormat = input.dicebearFormat === 'png' ? 'png' : 'svg';
    const resolvedSeedPrefix = sanitizeSeed(input.dicebearSeedPrefix || cleanName, cleanSymbol.toLowerCase());
    const resolvedBackground = (input.dicebearBackground || palette.backgroundColor).trim();

    let artworkSpec: NftArtworkSpec;
    let imageUrl: string;
    if (cleanedCustomUrls.length > 0) {
      imageUrl = (input.imageUrl || cleanedCustomUrls[0]!).trim();
      artworkSpec = {
        source: 'uploaded',
        customImageUrls: cleanedCustomUrls,
      };
    } else if (input.imageUrl?.trim() && !requestedDicebearStyle) {
      imageUrl = input.imageUrl.trim();
      artworkSpec = {
        source: 'external',
      };
    } else {
      const resolvedAnimated = input.dicebearAnimated !== false;
      imageUrl = buildDiceBearUrl({
        style: resolvedDicebearStyle,
        seed: `${resolvedSeedPrefix}-cover`,
        format: resolvedFormat,
        animated: resolvedAnimated,
        backgroundColor: resolvedBackground,
        backgroundFill: palette.backgroundFill,
      });
      artworkSpec = {
        source: 'dicebear',
        dicebearVersion: '11.x',
        dicebearStyle: resolvedDicebearStyle,
        dicebearCategory: styleDescriptor?.categoryId,
        dicebearFormat: resolvedFormat,
        dicebearAnimated: resolvedAnimated,
        dicebearSeedPrefix: resolvedSeedPrefix,
        dicebearBackground: resolvedBackground,
        dicebearBackgroundFill: palette.backgroundFill,
      };
    }
    const bannerUrl = (input.bannerUrl || '').trim();

    const [vault, cliCheck] = await Promise.all([
      this.resolveUserVault(user),
      checkSuiCliAvailability(),
    ]);

    const wantsDedicated =
      input.deploymentMode === 'dedicated_contract' ||
      (input.deploymentMode !== 'shared_fast' &&
        !this.deps.executeTx &&
        cliCheck.available);

    const readTotalGasStationBalanceMist = async (): Promise<bigint> => {
      try {
        const [coinsRes, balRes] = await Promise.all([
          gasStationClient.listCoins({
            owner: gasStationAddress,
            coinType: SUI_COIN_TYPE,
          }),
          gasStationClient.getBalance({
            owner: gasStationAddress,
            coinType: SUI_COIN_TYPE,
          }),
        ]);
        const sortedCoins = [...(coinsRes.objects || [])].sort((a, b) => {
          const balA = BigInt(a.balance || '0');
          const balB = BigInt(b.balance || '0');
          return balB > balA ? 1 : balB < balA ? -1 : 0;
        });
        // Matches gas-station multi-coin payment pooling (up to 5 coins)
        const pooledTop5 = sortedCoins
          .slice(0, 5)
          .reduce((acc, c) => acc + BigInt(c.balance || '0'), 0n);
        // `getBalance` also includes the Sui address balance (e.g. faucet deposits), which the
        // Gas Station can spend for gas via the address-balance fallback in selectGasCoinInMist.
        const totalBalance = BigInt(balRes.balance?.balance || '0');
        return totalBalance > pooledTop5 ? totalBalance : pooledTop5;
      } catch {
        return IDEAL_PUBLISH_GAS_MIST;
      }
    };

    // Pre-flight Gas Station SUI check BEFORE creating Kiosk or compiling Move bytecode
    if (wantsDedicated && !this.deps.executeTx) {
      const preflightMist = await readTotalGasStationBalanceMist();
      const preflightBudget = computeAdaptivePublishGasBudget(preflightMist);
      if (!preflightBudget.ok) {
        console.warn(
          `[NftKioskService] GAS_STATION_LOW_SUI: Testnet Gas Station (${gasStationAddress}) holds ${mistToSuiNumber(
            preflightMist
          )} SUI, below ${mistToSuiNumber(
            MIN_PUBLISH_GAS_MIST
          )} SUI needed for dedicated Move 2024 NFT package publish. Top up at https://faucet.sui.io.`
        );
        throw new Error(
          `GAS_STATION_LOW_SUI: Testnet Gas Station holds ${mistToSuiNumber(
            preflightMist
          )} SUI, below ${mistToSuiNumber(MIN_PUBLISH_GAS_MIST)} SUI minimum for Move publish.`
        );
      }
    }

    const existingKiosk = await getUserKioskFromDb(vault.identityId);
    const needsKioskInPtb = !existingKiosk;

    const appendCreateKioskCalls = (tx: Transaction) => {
      const [kioskObj, kioskCap] = tx.moveCall({
        target: '0x2::kiosk::new',
        arguments: [],
      });
      tx.moveCall({
        target: '0x2::kiosk::set_owner_custom',
        arguments: [kioskObj, kioskCap, tx.pure.address(vault.identityId)],
      });
      tx.moveCall({
        target: '0x2::transfer::public_share_object',
        typeArguments: ['0x2::kiosk::Kiosk'],
        arguments: [kioskObj],
      });
      tx.transferObjects([kioskCap], tx.pure.address(gasStationAddress));
    };

    let packageId = '';
    let moduleName = 'collection';
    let structName = 'IWalletNft';
    let nftType = '';
    let transferPolicyId = '';
    let publisherId: string | null = null;
    let policyCapId: string | null = null;
    let upgradeCapId: string | null = null;
    let deploymentMode: NftDeploymentMode = 'shared_fast';
    let contractManifest: Record<string, any> = {
      schemaVersion: '2.0',
      templateKind,
      transferable,
      customFields: [...descriptor.builtInFields, ...(input.customFields || [])],
      supportedActions: descriptor.supportedActions.map((a) => a.action),
      emittedEvents: descriptor.emittedEvents,
      templateConfig: input.templateConfig || {},
      artworkSpec,
    };
    let createdCollectionId = '';
    let createdAdminCapId = '';
    let execDigest = '';
    let execGasMeta: VaultGasShareExecutionMeta | undefined;
    let resolvedKiosk: UserKioskRecord | null = existingKiosk;

    if (wantsDedicated) {
      deploymentMode = 'dedicated_contract';
      const compiled = await compileNftTemplateContract({
        name: cleanName,
        symbol: cleanSymbol,
        templateKind,
        moduleName: input.moduleName,
        structName: input.structName,
        transferable,
        customFields: input.customFields,
        customEvents: input.customEvents,
        templateConfig: input.templateConfig,
        launchConfig: {
          creator: vault.identityId,
          name: cleanName,
          symbol: cleanSymbol,
          description,
          imageUrl,
          bannerUrl,
          maxSupply,
          mintPriceMist,
          royaltyBps,
          lockInKioskDefault,
          mutableMetadata,
        },
      });

      moduleName = compiled.moduleName;
      structName = compiled.structName;
      contractManifest = {
        ...compiled.manifest,
        templateConfig: input.templateConfig || {},
        artworkSpec,
        // Registered automatically inside the first mint's PTB (DisplayRegistry `0xd` cannot be accessed inside `init`)
        displayV2Registered: false,
      };

      // ONE SINGLE ATOMIC PTB: Kiosk (if needed) + Publish (iw_launch::init sets up TransferPolicy,
      // royalty_rule, kiosk_lock_rule & NftCollection) + Vault gas-share withdrawal (> 0.05 SUI).
      const launchTx = new Transaction();
      if (needsKioskInPtb) {
        appendCreateKioskCalls(launchTx);
      }
      const [upgradeCap] = launchTx.publish({
        modules: compiled.modules,
        dependencies: compiled.dependencies,
      });
      launchTx.transferObjects([upgradeCap], launchTx.pure.address(gasStationAddress));
      attachIWalletTraceLink(
        launchTx,
        vault.identityId,
        'nft',
        'launch_nft_collection',
        `${cleanSymbol}:${templateKind}`
      );

      const launchRes = await withVaultMutationLock(
        vault.identityId,
        () =>
          this.executeWithVaultGasShare(user, launchTx, {
            vault,
            action: 'launch_nft_collection',
            resumePayload: { method: 'launchCollection', input },
            gasProofCtx,
          }),
        'launch_nft_collection_single_ptb'
      );

      if (launchRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return launchRes;
      }
      execGasMeta = launchRes.gasMeta;

      const publishedPkg = launchRes.createdObjects.find(
        (o) => o.objectType === 'package' || o.objectType === ''
      );
      const publisherObj = launchRes.createdObjects.find((o) =>
        o.objectType.includes('::package::Publisher')
      );
      const policyObj = launchRes.createdObjects.find(
        (o) =>
          o.objectType.includes('::transfer_policy::TransferPolicy<') &&
          !o.objectType.includes('TransferPolicyCap')
      );
      const policyCapObj = launchRes.createdObjects.find((o) =>
        o.objectType.includes('::transfer_policy::TransferPolicyCap<')
      );
      const upgradeCapObj = launchRes.createdObjects.find((o) =>
        o.objectType.includes('::package::UpgradeCap')
      );
      const createdCollection = launchRes.createdObjects.find((o) =>
        o.objectType.includes(`::${moduleName}::NftCollection`)
      );
      const createdAdminCap = launchRes.createdObjects.find((o) =>
        o.objectType.includes(`::${moduleName}::CollectionAdminCap`)
      );

      if (!publishedPkg || !publisherObj || !createdCollection || !createdAdminCap) {
        throw new Error(
          'Dedicated NFT contract launch succeeded on-chain but Package/Publisher/NftCollection IDs were not found.'
        );
      }

      if (needsKioskInPtb) {
        const kioskCreated = launchRes.createdObjects.find(
          (o) => o.objectType.includes('::kiosk::Kiosk') && !o.objectType.includes('KioskOwnerCap')
        );
        const capCreated = launchRes.createdObjects.find((o) =>
          o.objectType.includes('::kiosk::KioskOwnerCap')
        );
        if (kioskCreated && capCreated) {
          resolvedKiosk = await saveUserKioskToDb({
            identityId: vault.identityId,
            ownerAddress: vault.ownerAddress,
            userGmail: vault.gmail,
            kioskId: kioskCreated.objectId,
            kioskCapId: capCreated.objectId,
            txDigest: launchRes.digest,
          });
        }
      }

      packageId = publishedPkg.objectId;
      publisherId = publisherObj.objectId;
      transferPolicyId = policyObj?.objectId || '';
      policyCapId = policyCapObj?.objectId || null;
      upgradeCapId = upgradeCapObj?.objectId || null;
      nftType = `${packageId}::${moduleName}::${structName}`;
      createdCollectionId = createdCollection.objectId;
      createdAdminCapId = createdAdminCap.objectId;
      execDigest = launchRes.digest;
    } else {
      // Shared Fast Mode (pre-published nft-protocol fallback), also fused with Kiosk creation in ONE PTB
      const proto = await this.resolveProtocolConfig();
      packageId = proto.packageId;
      moduleName = 'collection';
      structName = 'IWalletNft';
      nftType = proto.nftType;
      transferPolicyId = proto.transferPolicyId;

      const tx = new Transaction();
      if (needsKioskInPtb) {
        appendCreateKioskCalls(tx);
      }
      const [adminCap] = tx.moveCall({
        target: `${proto.packageId}::collection::create_collection`,
        arguments: [
          tx.pure.address(vault.identityId),
          tx.pure.string(cleanName),
          tx.pure.string(cleanSymbol),
          tx.pure.string(description),
          tx.pure.string(imageUrl),
          tx.pure.string(bannerUrl),
          tx.pure.u64(BigInt(maxSupply)),
          tx.pure.u64(mintPriceMist),
          tx.pure.u16(royaltyBps),
          tx.pure.bool(lockInKioskDefault),
          tx.pure.bool(mutableMetadata),
        ],
      });
      tx.transferObjects([adminCap], tx.pure.address(gasStationAddress));
      attachIWalletTraceLink(tx, vault.identityId, 'nft', 'launch_nft_collection', cleanSymbol);

      const execRes = await withVaultMutationLock(
        vault.identityId,
        () =>
          this.executeWithVaultGasShare(user, tx, {
            vault,
            action: 'launch_nft_collection',
            resumePayload: { method: 'launchCollection', input },
            gasProofCtx,
          }),
        'launch_nft_collection_shared'
      );
      if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return execRes;
      }
      execGasMeta = execRes.gasMeta;

      if (needsKioskInPtb) {
        const kioskCreated = execRes.createdObjects.find(
          (o) => o.objectType.includes('::kiosk::Kiosk') && !o.objectType.includes('KioskOwnerCap')
        );
        const capCreated = execRes.createdObjects.find((o) =>
          o.objectType.includes('::kiosk::KioskOwnerCap')
        );
        if (kioskCreated && capCreated) {
          resolvedKiosk = await saveUserKioskToDb({
            identityId: vault.identityId,
            ownerAddress: vault.ownerAddress,
            userGmail: vault.gmail,
            kioskId: kioskCreated.objectId,
            kioskCapId: capCreated.objectId,
            txDigest: execRes.digest,
          });
        }
      }

      const createdCollection = execRes.createdObjects.find((o) =>
        o.objectType.includes('::collection::NftCollection')
      );
      const createdAdminCap = execRes.createdObjects.find((o) =>
        o.objectType.includes('::collection::CollectionAdminCap')
      );
      if (!createdCollection || !createdAdminCap) {
        throw new Error('Collection created on-chain but NftCollection / CollectionAdminCap IDs were not found.');
      }
      createdCollectionId = createdCollection.objectId;
      createdAdminCapId = createdAdminCap.objectId;
      execDigest = execRes.digest;
    }

    const kioskIdForRecord = resolvedKiosk?.kiosk_id || '';

    const saved = await saveNftCollectionToDb({
      collectionId: createdCollectionId,
      adminCapId: createdAdminCapId,
      packageId,
      nftType,
      transferPolicyId,
      creatorIdentityId: vault.identityId,
      creatorAddress: vault.ownerAddress,
      creatorGmail: vault.gmail,
      name: cleanName,
      symbol: cleanSymbol,
      description,
      imageUrl,
      bannerUrl,
      maxSupply,
      mintedCount: 0,
      mintPriceMist: mintPriceMist.toString(),
      royaltyBps,
      lockInKioskDefault,
      mutableMetadata,
      mintPaused: false,
      templateKind,
      deploymentMode,
      moduleName,
      structName,
      publisherId,
      policyCapId,
      upgradeCapId,
      transferable,
      contractManifest,
      txDigest: execDigest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execDigest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'launch_nft_collection',
        category: 'nft',
        direction: 'SELF',
        summary: `Launched ${descriptor.title} contract "${cleanName}" ($${cleanSymbol}, ${deploymentMode === 'dedicated_contract' ? `dedicated ${moduleName}::${structName}` : 'shared fast'}, ${(royaltyBps / 100).toFixed(2)}% royalty)`,
        metadata: {
          collectionId: saved.collection_id,
          packageId,
          nftType,
          templateKind,
          deploymentMode,
          transferable,
          symbol: cleanSymbol,
          royaltyBps,
          maxSupply,
          lockInKioskDefault,
        },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'COLLECTION_LAUNCHED',
        collectionId: saved.collection_id,
        kioskId: kioskIdForRecord || undefined,
        actorIdentityId: vault.identityId,
        summary: `Launched ${descriptor.title} "${cleanName}" ($${cleanSymbol})`,
        txDigest: execDigest,
        metadata: { templateKind, deploymentMode, nftType, royaltyBps, maxSupply, lockInKioskDefault },
      }),
    ]);

    return {
      status: 'launched' as const,
      singlePtb: true,
      templateKind,
      deploymentMode,
      packageId,
      nftType,
      transferable,
      collection: saved,
      kioskId: kioskIdForRecord,
      digest: execDigest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execDigest}`,
      collectionUrl: `https://suiscan.xyz/testnet/object/${saved.collection_id}`,
      ...gasShareFields(execGasMeta),
    };
  }

  /**
   * 2. Update collection configuration (price, max supply, royalty bps, lock default, pause/resume).
   */
  async updateCollection(
    user: AuthUser,
    input: UpdateCollectionInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const coll = await getNftCollectionByIdOrName(input.collectionRef, vault.identityId);
    if (!coll) {
      throw new Error(`NFT collection "${input.collectionRef}" was not found.`);
    }
    assertCollectionOwnership(coll, vault.identityId, user);

    const nextDesc = input.description !== undefined ? input.description.trim() : coll.description;
    const nextImg = input.imageUrl !== undefined ? input.imageUrl.trim() : coll.image_url;
    const nextBanner = input.bannerUrl !== undefined ? input.bannerUrl.trim() : coll.banner_url;
    const nextMaxSupply =
      input.maxSupply !== undefined ? Math.max(0, Math.floor(Number(input.maxSupply))) : coll.max_supply;
    const nextMintPriceMist =
      input.mintPriceSui !== undefined ? suiToMist(input.mintPriceSui) : BigInt(coll.mint_price_mist || '0');
    const nextRoyaltyBps =
      input.royaltyBps !== undefined
        ? Math.round(Number(input.royaltyBps))
        : input.royaltyPct !== undefined
          ? Math.round(Number(input.royaltyPct) * 100)
          : coll.royalty_bps;
    if (nextRoyaltyBps < 0 || nextRoyaltyBps > MAX_ROYALTY_BPS) {
      throw new Error(`Royalty must be between 0% and ${MAX_ROYALTY_BPS / 100}%.`);
    }
    if (nextMaxSupply !== 0 && nextMaxSupply < coll.minted_count) {
      throw new Error(
        `maxSupply (${nextMaxSupply}) cannot be less than already minted count (${coll.minted_count}).`
      );
    }
    const nextLockDefault =
      input.lockInKioskDefault !== undefined ? Boolean(input.lockInKioskDefault) : coll.lock_in_kiosk_default;
    const nextPaused = input.mintPaused !== undefined ? Boolean(input.mintPaused) : coll.mint_paused;

    const abi = resolveCollectionAbi(coll);
    const tx = new Transaction();
    tx.moveCall({
      target: `${abi.packageId}::${abi.moduleName}::update_collection`,
      arguments: [
        tx.object(coll.collection_id),
        tx.object(coll.admin_cap_id),
        tx.pure.string(nextDesc),
        tx.pure.string(nextImg),
        tx.pure.string(nextBanner),
        tx.pure.u64(BigInt(nextMaxSupply)),
        tx.pure.u64(nextMintPriceMist),
        tx.pure.u16(nextRoyaltyBps),
        tx.pure.bool(nextLockDefault),
        tx.pure.bool(nextPaused),
      ],
    });
    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'update_nft_collection', coll.symbol);

    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'update_nft_collection',
      resumePayload: { method: 'updateCollection', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }
    const updated = await updateNftCollectionInDb(coll.collection_id, {
      description: nextDesc,
      image_url: nextImg,
      banner_url: nextBanner,
      max_supply: nextMaxSupply,
      mint_price_mist: nextMintPriceMist.toString(),
      royalty_bps: nextRoyaltyBps,
      lock_in_kiosk_default: nextLockDefault,
      mint_paused: nextPaused,
      tx_digest: execRes.digest,
    });

    await recordVaultTransaction({
      txDigest: execRes.digest,
      identityId: vault.identityId,
      userAddress: user.address || null,
      userGmail: user.gmail || null,
      protocol: 'nft',
      action: 'update_nft_collection',
      category: 'nft',
      direction: 'SELF',
      summary: `Updated collection "${coll.name}" (${(nextRoyaltyBps / 100).toFixed(2)}% royalty, ${nextPaused ? 'paused' : 'live'})`,
      metadata: { collectionId: coll.collection_id, royaltyBps: nextRoyaltyBps, mintPaused: nextPaused },
    });

    return {
      status: 'updated',
      collection: updated || coll,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
      ...gasShareFields(execRes.gasMeta),
    };
  }

  /**
   * 3. Mint 1..10 real on-chain `IWalletNft` objects into a collection (auto-creating a default
   * Genesis collection for the user if none is specified), optionally placing/locking straight into
   * the user's Sui Kiosk atomically in the same PTB, or minting to a recipient `@username` / address.
   * Automatically registers Sui Display V2 (`0xd`) on the first mint of a single-PTB dedicated collection.
   */
  async mintNft(
    user: AuthUser,
    input: MintNftInput,
    clientProof?: ClientProofSubmission,
    gasProofCtx?: VaultGasProofContext
  ) {
    const qty = Math.max(1, Math.min(MAX_BATCH_MINT, Math.floor(Number(input.quantity ?? 1))));
    const vault = await this.resolveUserVault(user);
    const kioskRes = await this.ensureUserKiosk(user);

    let coll: NftCollectionRecord | null = null;
    if (input.collectionRef?.trim()) {
      coll = await getNftCollectionByIdOrName(input.collectionRef.trim(), vault.identityId);
      if (!coll) {
        throw new Error(
          `NFT collection "${input.collectionRef}" was not found. Launch a collection first with launch_nft_collection.`
        );
      }
    } else {
      const owned = await listNftCollectionsFromDb({ creatorIdentityId: vault.identityId, limit: 1 });
      if (owned.length > 0) {
        coll = owned[0]!;
      } else {
        const autoLaunch = await this.launchCollection(user, {
          name: `${vault.agentName} Genesis`,
          symbol: 'GEN',
          description: `Personal NFT collection launched by ${vault.agentName} on Sui iWallet`,
          imageUrl: input.imageUrl,
          dicebearStyle: input.dicebearStyle,
          dicebearSeedPrefix: input.dicebearSeedPrefix || vault.agentName,
          dicebearBackground: input.dicebearBackground,
          dicebearPaletteId: input.dicebearPaletteId,
          dicebearFormat: input.dicebearFormat,
          dicebearAnimated: input.dicebearAnimated,
          customImageUrls: input.customImageUrls,
          royaltyBps: 500,
          lockInKioskDefault: input.lockInKiosk !== false,
        });
        if (!('collection' in autoLaunch)) {
          return autoLaunch;
        }
        coll = autoLaunch.collection;
      }
    }

    if (coll.max_supply > 0 && coll.minted_count + qty > coll.max_supply) {
      throw new Error(
        `Collection "${coll.name}" only has ${Math.max(0, coll.max_supply - coll.minted_count)} remaining out of ${coll.max_supply}.`
      );
    }

    const isCreator =
      coll.creator_identity_id.toLowerCase() === vault.identityId.toLowerCase() ||
      coll.creator_address.toLowerCase() === vault.ownerAddress.toLowerCase();

    const mintPriceMist = BigInt(coll.mint_price_mist || '0');
    const totalPaymentMist = !isCreator ? mintPriceMist * BigInt(qty) : 0n;

    if (!isCreator && coll.mint_paused) {
      throw new Error(`Public minting for "${coll.name}" is currently paused by its creator.`);
    }

    // Paid public mint withdraws SUI from the minter's IIdentityV2 via Groth16 ZK proof
    let effectiveProof = clientProof;
    if (totalPaymentMist > 0n) {
      if (vault.suiBalanceMist < totalPaymentMist) {
        throw new Error(
          `INSUFFICIENT_IWALLET_BALANCE: Minting ${qty}x from "${coll.name}" requires ${mistToSuiNumber(totalPaymentMist)} SUI, but your vault holds ${mistToSuiNumber(vault.suiBalanceMist)} SUI.`
        );
      }
      if (!effectiveProof) {
        const agent = await resolveIWalletAgent(vault.agentName);
        if (getAgentCustodyMode(agent) === 'user-machine') {
          const localProof = await tryProveIntentViaLocalMachineSigner({
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: totalPaymentMist,
            recipientAddress: coll.collection_id,
          });
          if (localProof) {
            effectiveProof = localProof;
          } else {
            return prepareZkIntentForAction({
              action: 'mint_paid_nft',
              agentName: agent.name,
              asset: 'SUI',
              amountInBaseUnits: totalPaymentMist,
              recipientAddress: coll.collection_id,
              actionPayload: {
                collectionId: coll.collection_id,
                input,
              },
            });
          }
        }
      }
    }

    const attrs = normalizeAttributesMap(input.attributes);
    const attrKeys = Object.keys(attrs);
    const attrValues = attrKeys.map((k) => attrs[k]!);
    const baseName = (input.name || `${coll.name} #${coll.minted_count + 1}`).trim();
    const desc = (input.description || coll.description || `${coll.name} collectible`).trim();
    const projUrl = (input.projectUrl || 'https://iwallet.sui').trim();
    const tier = (input.tier || 'Standard').trim();

    let recipientAddr: string | null = null;
    let recipientLabel: string | null = null;
    if (input.recipientAddress?.trim()) {
      const resolved = await this.resolveRecipientAddress(input.recipientAddress.trim());
      recipientAddr = resolved.address;
      recipientLabel = resolved.label;
    }

    const abi = resolveCollectionAbi(coll);
    const collArtSpec = (coll.contract_manifest_json?.artworkSpec || {}) as Partial<NftArtworkSpec>;
    const inputCustomUrls = Array.isArray(input.customImageUrls)
      ? input.customImageUrls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
      : [];
    const collCustomUrls = Array.isArray(collArtSpec.customImageUrls)
      ? collArtSpec.customImageUrls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
      : [];
    const effectiveCustomUrls = inputCustomUrls.length > 0 ? inputCustomUrls : collCustomUrls;
    const explicitDicebearStyle = normalizeDiceBearStyle(input.dicebearStyle);
    const inheritedDicebearStyle = normalizeDiceBearStyle(collArtSpec.dicebearStyle);
    const resolvedDicebearStyle =
      explicitDicebearStyle ||
      inheritedDicebearStyle ||
      recommendDiceBearStylesForTemplate(abi.templateKind)[0] ||
      'adventurer';
    const resolvedFormat: DiceBearFormat =
      input.dicebearFormat === 'png'
        ? 'png'
        : input.dicebearFormat === 'svg'
          ? 'svg'
          : collArtSpec.dicebearFormat === 'png'
            ? 'png'
            : 'svg';
    const styleDesc = getDiceBearStyle(resolvedDicebearStyle);
    const resolvedPalette = getDiceBearPalette(input.dicebearPaletteId || styleDesc?.defaultPaletteId);
    const resolvedBg = (
      input.dicebearBackground ||
      collArtSpec.dicebearBackground ||
      resolvedPalette.backgroundColor
    ).trim();
    const resolvedBgFill = collArtSpec.dicebearBackgroundFill || resolvedPalette.backgroundFill;
    const resolvedAnimated =
      input.dicebearAnimated !== undefined
        ? Boolean(input.dicebearAnimated)
        : collArtSpec.dicebearAnimated !== undefined
          ? Boolean(collArtSpec.dicebearAnimated)
          : true;
    const resolvedSeedPrefix = sanitizeSeed(
      input.dicebearSeedPrefix || collArtSpec.dicebearSeedPrefix || input.name || coll.name,
      coll.symbol.toLowerCase()
    );

    const resolveEditionImageUrl = (batchIdx: number, editionNum: number): string => {
      if (effectiveCustomUrls.length > 0) {
        const pickIdx =
          inputCustomUrls.length > 0
            ? batchIdx % inputCustomUrls.length
            : (editionNum - 1) % effectiveCustomUrls.length;
        return effectiveCustomUrls[pickIdx]!;
      }
      if (input.imageUrl?.trim() && !explicitDicebearStyle) {
        return input.imageUrl.trim();
      }
      return buildDiceBearUrl({
        style: resolvedDicebearStyle,
        seed: `${resolvedSeedPrefix}-ed-${editionNum}`,
        format: resolvedFormat,
        animated: resolvedAnimated,
        backgroundColor: resolvedBg,
        backgroundFill: resolvedBgFill,
      });
    };

    const shouldLockInKiosk =
      abi.transferable &&
      !recipientAddr &&
      (input.lockInKiosk !== undefined ? Boolean(input.lockInKiosk) : coll.lock_in_kiosk_default);
    const shouldPlaceInKiosk =
      abi.transferable && !recipientAddr && !shouldLockInKiosk && input.placeInKiosk !== false;

    const tx = new Transaction();
    // Register Sui Display V2 (`0xd`) inside the first mint's PTB for single-PTB dedicated launches
    const needsDisplayV2Registration = Boolean(
      abi.deploymentMode === 'dedicated_contract' &&
        coll.publisher_id &&
        coll.contract_manifest_json?.displayV2Registered === false
    );
    if (needsDisplayV2Registration && coll.publisher_id) {
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::setup_display_v2`,
        arguments: [tx.object('0xd'), tx.object(coll.publisher_id)],
      });
    }

    let paymentSourceCoin: any = null;
    if (totalPaymentMist > 0n) {
      const zkRes = effectiveProof
        ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
            asset: 'SUI',
            amountInBaseUnits: totalPaymentMist,
            recipientAddress: coll.collection_id,
            ...effectiveProof,
          })
        : await buildIWalletZkWithdrawalInTx(tx, {
            asset: 'SUI',
            amountInBaseUnits: totalPaymentMist,
            recipientAddress: coll.collection_id,
          });
      paymentSourceCoin = zkRes.withdrawnCoin;
    }

    const mintedNames: string[] = [];
    const mintedImageUrls: string[] = [];
    for (let i = 0; i < qty; i += 1) {
      const editionNum = coll.minted_count + i + 1;
      const itemName = qty === 1 ? baseName : `${baseName} #${editionNum}`;
      const editionImgUrl = resolveEditionImageUrl(i, editionNum);
      mintedNames.push(itemName);
      mintedImageUrls.push(editionImgUrl);

      if (!abi.transferable && abi.deploymentMode === 'dedicated_contract') {
        tx.moveCall({
          target: `${abi.packageId}::${abi.moduleName}::mint_soulbound_to`,
          arguments: [
            tx.object(coll.collection_id),
            tx.object(coll.admin_cap_id),
            tx.pure.address(recipientAddr || vault.identityId),
            tx.pure.string(itemName),
            tx.pure.string(desc),
            tx.pure.string(editionImgUrl),
            tx.pure.string(projUrl),
            tx.pure.string(tier),
            tx.pure.vector('string', attrKeys),
            tx.pure.vector('string', attrValues),
          ],
        });
        continue;
      }

      let nftArg: any;
      if (isCreator) {
        [nftArg] = tx.moveCall({
          target: `${abi.packageId}::${abi.moduleName}::mint_nft`,
          arguments: [
            tx.object(coll.collection_id),
            tx.object(coll.admin_cap_id),
            tx.pure.string(itemName),
            tx.pure.string(desc),
            tx.pure.string(editionImgUrl),
            tx.pure.string(projUrl),
            tx.pure.string(tier),
            tx.pure.vector('string', attrKeys),
            tx.pure.vector('string', attrValues),
          ],
        });
      } else {
        const payCoin =
          mintPriceMist > 0n && paymentSourceCoin
            ? tx.splitCoins(paymentSourceCoin, [tx.pure.u64(mintPriceMist)])[0]
            : tx.moveCall({
                target: '0x2::coin::zero',
                typeArguments: [SUI_COIN_TYPE],
                arguments: [],
              });
        [nftArg] = tx.moveCall({
          target: `${abi.packageId}::${abi.moduleName}::mint_public`,
          arguments: [
            tx.object(coll.collection_id),
            tx.pure.string(itemName),
            tx.pure.string(desc),
            tx.pure.string(editionImgUrl),
            tx.pure.string(projUrl),
            tx.pure.string(tier),
            tx.pure.vector('string', attrKeys),
            tx.pure.vector('string', attrValues),
            payCoin,
          ],
        });
      }

      if (shouldLockInKiosk) {
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [abi.nftType],
          arguments: [
            tx.object(kioskRes.kiosk.kiosk_id),
            tx.object(kioskRes.kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            nftArg,
          ],
        });
      } else if (shouldPlaceInKiosk) {
        tx.moveCall({
          target: '0x2::kiosk::place',
          typeArguments: [abi.nftType],
          arguments: [
            tx.object(kioskRes.kiosk.kiosk_id),
            tx.object(kioskRes.kiosk.kiosk_cap_id),
            nftArg,
          ],
        });
      } else {
        tx.transferObjects([nftArg], tx.pure.address(recipientAddr || gasStationAddress));
      }
    }

    if (paymentSourceCoin) {
      appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, paymentSourceCoin);
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'mint_nft', `${coll.symbol}x${qty}`);
    const execRes = await withVaultMutationLock(
      vault.identityId,
      () =>
        this.executeWithVaultGasShare(user, tx, {
          vault,
          action: 'mint_nft',
          resumePayload: { method: 'mintNft', input },
          gasProofCtx,
          alreadyStagedSuiInTx: totalPaymentMist > 0n,
        }),
      'mint_nft'
    );
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const createdNfts = execRes.createdObjects.filter(
      (o) =>
        o.objectType === abi.nftType ||
        o.objectType.endsWith(`::${abi.moduleName}::${abi.structName}`) ||
        o.objectType.includes('::collection::IWalletNft')
    );

    const custodyState: NftCustodyState = shouldLockInKiosk
      ? 'KIOSK_LOCKED'
      : shouldPlaceInKiosk
        ? 'KIOSK_PLACED'
        : 'WALLET';

    const initialCustomState: Record<string, any> = {
      ...(coll.contract_manifest_json?.templateConfig || {}),
      ...(input.customState || {}),
    };

    const savedNfts: PlatformNftRecord[] = [];
    for (let i = 0; i < createdNfts.length; i += 1) {
      const obj = createdNfts[i]!;
      const edition = coll.minted_count + i + 1;
      const saved = await upsertPlatformNftInDb({
        nftId: obj.objectId,
        collectionId: coll.collection_id,
        nftType: abi.nftType,
        ownerIdentityId: recipientAddr || vault.identityId,
        ownerAddress: recipientAddr || vault.ownerAddress,
        ownerGmail: recipientAddr ? null : vault.gmail,
        kioskId: shouldLockInKiosk || shouldPlaceInKiosk ? kioskRes.kiosk.kiosk_id : null,
        custodyState,
        name: mintedNames[i] || `${coll.name} #${edition}`,
        description: desc,
        imageUrl: mintedImageUrls[i] || resolveEditionImageUrl(i, edition),
        projectUrl: projUrl,
        tier,
        edition,
        attributes: attrs,
        accessories: [],
        metadataFrozen: !coll.mutable_metadata,
        templateKind: abi.templateKind,
        customState: initialCustomState,
        lastTxDigest: execRes.digest,
      });
      savedNfts.push(saved);
    }

    await updateNftCollectionInDb(coll.collection_id, {
      minted_count: coll.minted_count + createdNfts.length,
      ...(needsDisplayV2Registration
        ? {
            contract_manifest_json: {
              ...(coll.contract_manifest_json || {}),
              displayV2Registered: true,
            },
          }
        : {}),
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'mint_nft',
        category: 'nft',
        direction: totalPaymentMist > 0n ? 'OUT' : 'SELF',
        ...(totalPaymentMist > 0n
          ? {
              assetSymbol: 'SUI',
              coinType: SUI_COIN_TYPE,
              amountRaw: totalPaymentMist,
              amountFormatted: `${mistToSuiNumber(totalPaymentMist)} SUI`,
            }
          : {}),
        counterpartyAddress: recipientAddr || kioskRes.kiosk.kiosk_id,
        summary: `Minted ${savedNfts.length}x "${baseName}" (${custodyState === 'KIOSK_LOCKED' ? 'locked in Kiosk' : custodyState === 'KIOSK_PLACED' ? 'placed in Kiosk' : recipientLabel ? `sent to ${recipientLabel}` : 'in vault'})`,
        metadata: {
          collectionId: coll.collection_id,
          nftIds: savedNfts.map((n) => n.nft_id),
          custodyState,
        },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'MINT',
        nftId: savedNfts[0]?.nft_id || null,
        collectionId: coll.collection_id,
        kioskId: shouldLockInKiosk || shouldPlaceInKiosk ? kioskRes.kiosk.kiosk_id : null,
        actorIdentityId: vault.identityId,
        priceMist: totalPaymentMist > 0n ? totalPaymentMist.toString() : null,
        summary: `Minted ${savedNfts.length}x ${baseName} in ${coll.name}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'minted',
      collection: {
        collectionId: coll.collection_id,
        name: coll.name,
        symbol: coll.symbol,
        royaltyBps: coll.royalty_bps,
      },
      custodyState,
      kioskId: shouldLockInKiosk || shouldPlaceInKiosk ? kioskRes.kiosk.kiosk_id : null,
      recipient: recipientLabel || vault.agentName,
      mintedCount: savedNfts.length,
      nfts: savedNfts,
      nftId: savedNfts[0]?.nft_id || null,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
      ...(needsDisplayV2Registration ? { displayV2RegisteredNow: true } : {}),
      ...gasShareFields(execRes.gasMeta),
    };
  }

  /**
   * 4. Inspect user's personal Kiosk (with live SUI profits), owned NFTs, and launched collections
   * (with live on-chain royalty balances).
   */
  async getPortfolio(user: AuthUser) {
    const vault = await this.resolveUserVault(user);
    const [kiosk, nfts, collections, suiPriceUsd] = await Promise.all([
      getUserKioskFromDb(vault.identityId),
      listUserNftsFromDb(vault.identityId, { limit: 80 }),
      listNftCollectionsFromDb({ creatorIdentityId: vault.identityId, limit: 40 }),
      this.getSuiUsdPrice(),
    ]);

    const kioskProfitsMist = kiosk ? await this.readKioskProfitsMist(kiosk.kiosk_id) : 0n;
    const collectionsWithBalances = await Promise.all(
      collections.map(async (c) => {
        const royaltyMist = await this.readCollectionRoyaltyMist(c.collection_id);
        return {
          ...c,
          mintPriceSui: mistToSuiNumber(c.mint_price_mist),
          royaltyPct: Number((c.royalty_bps / 100).toFixed(2)),
          royaltyBalanceMist: royaltyMist.toString(),
          royaltyBalanceSui: mistToSuiNumber(royaltyMist),
        };
      })
    );

    const enrichedNfts = nfts.map((n) => ({
      ...n,
      listedPriceSui: n.listed_price_mist ? mistToSuiNumber(n.listed_price_mist) : null,
      listedPriceUsd:
        n.listed_price_mist && suiPriceUsd > 0
          ? Number((mistToSuiNumber(n.listed_price_mist) * suiPriceUsd).toFixed(2))
          : null,
    }));

    return {
      identityId: vault.identityId,
      agentName: vault.agentName,
      suiPriceUsd,
      kiosk: kiosk
        ? {
            kioskId: kiosk.kiosk_id,
            kioskCapId: kiosk.kiosk_cap_id,
            profitsMist: kioskProfitsMist.toString(),
            profitsSui: mistToSuiNumber(kioskProfitsMist),
            profitsUsd:
              suiPriceUsd > 0 ? Number((mistToSuiNumber(kioskProfitsMist) * suiPriceUsd).toFixed(2)) : 0,
            suiscanUrl: `https://suiscan.xyz/testnet/object/${kiosk.kiosk_id}`,
          }
        : null,
      counts: {
        totalNfts: enrichedNfts.length,
        locked: enrichedNfts.filter((n) => n.custody_state === 'KIOSK_LOCKED').length,
        placed: enrichedNfts.filter((n) => n.custody_state === 'KIOSK_PLACED').length,
        listed: enrichedNfts.filter(
          (n) => n.custody_state === 'LISTED' || n.custody_state === 'EXCLUSIVE_LISTED'
        ).length,
        wallet: enrichedNfts.filter((n) => n.custody_state === 'WALLET').length,
        collections: collectionsWithBalances.length,
      },
      nfts: enrichedNfts,
      collections: collectionsWithBalances,
    };
  }

  /**
   * 5. Browse active platform Kiosk listings, launched collections, and recent activity.
   */
  async browseMarketplace(opts?: { collectionRef?: string; search?: string; limit?: number }) {
    let collectionId: string | undefined;
    if (opts?.collectionRef?.trim()) {
      const found = await getNftCollectionByIdOrName(opts.collectionRef.trim());
      collectionId = found?.collection_id;
    }

    const [listings, collections, activity, suiPriceUsd] = await Promise.all([
      listMarketplaceListingsFromDb({
        collectionId,
        search: opts?.search,
        limit: opts?.limit ?? 50,
      }),
      listNftCollectionsFromDb({ limit: 40 }),
      listNftMarketplaceActivity(25),
      this.getSuiUsdPrice(),
    ]);

    const collMap = new Map(collections.map((c) => [c.collection_id.toLowerCase(), c]));

    const enrichedListings = listings.map((n) => {
      const c = n.collection_id ? collMap.get(n.collection_id.toLowerCase()) : null;
      const priceMist = BigInt(n.listed_price_mist || '0');
      const royaltyBps = c?.royalty_bps ?? 0;
      const royaltyMist = computeRoyaltyMist(priceMist, royaltyBps);
      const totalMist = priceMist + royaltyMist;
      return {
        ...n,
        collectionName: c?.name || 'Sui NFT',
        collectionSymbol: c?.symbol || 'NFT',
        royaltyBps,
        royaltyPct: Number((royaltyBps / 100).toFixed(2)),
        lockEnforced: c?.lock_in_kiosk_default ?? false,
        priceSui: mistToSuiNumber(priceMist),
        royaltySui: mistToSuiNumber(royaltyMist),
        totalCostSui: mistToSuiNumber(totalMist),
        priceUsd: suiPriceUsd > 0 ? Number((mistToSuiNumber(priceMist) * suiPriceUsd).toFixed(2)) : 0,
      };
    });

    return {
      suiPriceUsd,
      listingsCount: enrichedListings.length,
      collectionsCount: collections.length,
      listings: enrichedListings,
      collections: collections.map((c) => ({
        ...c,
        mintPriceSui: mistToSuiNumber(c.mint_price_mist),
        royaltyPct: Number((c.royalty_bps / 100).toFixed(2)),
      })),
      recentActivity: activity,
    };
  }

  /**
   * 6. Kiosk custody transitions: `place` in Kiosk, `lock` permanently under TransferPolicy,
   * or `take` an unlocked NFT out of Kiosk to wallet / recipient.
   */
  async manageKioskCustody(
    user: AuthUser,
    input: ManageKioskCustodyInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(input.nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has already been burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is currently listed for sale. Delist it first.`);
    }
    const parentColl = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (parentColl && !resolveCollectionAbi(parentColl).transferable) {
      throw new Error(
        `SOULBOUND_NON_TRANSFERABLE: "${nft.name}" is a non-transferable soulbound credential and cannot be placed or locked in a Sui Kiosk.`
      );
    }

    const kioskRes = await this.ensureUserKiosk(user);
    const kiosk = kioskRes.kiosk;
    const effectiveType = input.nftType?.trim() || nft.nft_type;

    const tx = new Transaction();
    let nextState: NftCustodyState = nft.custody_state;
    let nextKioskId: string | null = nft.kiosk_id;
    let actionLabel = `kiosk_${input.action}`;

    if (input.action === 'place') {
      if (nft.custody_state === 'KIOSK_PLACED') {
        return { status: 'already_placed', nft, kioskId: kiosk.kiosk_id };
      }
      if (nft.custody_state === 'KIOSK_LOCKED') {
        throw new Error(`NFT "${nft.name}" is already locked in your Kiosk.`);
      }
      tx.moveCall({
        target: '0x2::kiosk::place',
        typeArguments: [effectiveType],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.object(nft.nft_id),
        ],
      });
      nextState = 'KIOSK_PLACED';
      nextKioskId = kiosk.kiosk_id;
    } else if (input.action === 'lock') {
      if (nft.custody_state === 'KIOSK_LOCKED') {
        return { status: 'already_locked', nft, kioskId: kiosk.kiosk_id };
      }
      const proto = await this.resolveProtocolConfig();
      const coll = nft.collection_id
        ? await getNftCollectionByIdOrName(nft.collection_id)
        : null;
      const policyId = coll?.transfer_policy_id || proto.transferPolicyId;

      if (nft.custody_state === 'KIOSK_PLACED') {
        // Atomic 1-PTB upgrade from placed -> locked: take out and lock back in!
        const [taken] = tx.moveCall({
          target: '0x2::kiosk::take',
          typeArguments: [effectiveType],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.pure.id(nft.nft_id),
          ],
        });
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [effectiveType],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(policyId),
            taken,
          ],
        });
      } else {
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [effectiveType],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(policyId),
            tx.object(nft.nft_id),
          ],
        });
      }
      nextState = 'KIOSK_LOCKED';
      nextKioskId = kiosk.kiosk_id;
    } else if (input.action === 'take') {
      if (nft.custody_state === 'KIOSK_LOCKED') {
        throw new Error(
          `NFT "${nft.name}" is locked in Kiosk under its TransferPolicy and cannot be taken out directly. You can still manipulate its traits or list it for sale.`
        );
      }
      if (nft.custody_state !== 'KIOSK_PLACED') {
        throw new Error(`NFT "${nft.name}" is not currently placed in a Kiosk.`);
      }
      let targetAddr = gasStationAddress;
      if (input.recipientAddress?.trim()) {
        const res = await this.resolveRecipientAddress(input.recipientAddress.trim());
        targetAddr = res.address;
      }
      const [taken] = tx.moveCall({
        target: '0x2::kiosk::take',
        typeArguments: [effectiveType],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
      tx.transferObjects([taken], tx.pure.address(targetAddr));
      nextState = 'WALLET';
      nextKioskId = null;
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', actionLabel, nft.name);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'lock_or_place_nft_in_kiosk',
      resumePayload: { method: 'manageKioskCustody', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      custody_state: nextState,
      kiosk_id: nextKioskId,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: actionLabel,
        category: 'nft',
        direction: 'SELF',
        summary: `${input.action === 'lock' ? 'Locked' : input.action === 'place' ? 'Placed' : 'Withdrew'} NFT "${nft.name}" ${input.action === 'take' ? 'from Kiosk' : 'in personal Sui Kiosk'}`,
        metadata: { nftId: nft.nft_id, kioskId: kiosk.kiosk_id, custodyState: nextState },
      }),
      recordNftMarketplaceActivity({
        eventKind: input.action === 'lock' ? 'KIOSK_LOCK' : input.action === 'place' ? 'KIOSK_PLACE' : 'KIOSK_TAKE',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kiosk.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `${input.action === 'lock' ? 'Locked' : input.action === 'place' ? 'Placed' : 'Took'} "${nft.name}"`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: nextState === 'KIOSK_LOCKED' ? 'locked' : nextState === 'KIOSK_PLACED' ? 'placed' : 'taken',
      nft: updated || nft,
      kioskId: kiosk.kiosk_id,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 7. On-chain NFT manipulation — seamlessly works BOTH on unlocked wallet NFTs AND in-place
   * on Kiosk-placed / Kiosk-locked NFTs via `0x2::kiosk::borrow_mut<IWalletNft>`!
   */
  async manipulateNft(
    user: AuthUser,
    input: ManipulateNftInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(input.nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has been burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(
        `NFT "${nft.name}" is currently listed in your Kiosk. Delist it before manipulating metadata or traits.`
      );
    }
    if (!nft.collection_id) {
      throw new Error(`NFT "${nft.name}" is an external NFT without an iWallet nft-protocol collection.`);
    }
    const coll = await getNftCollectionByIdOrName(nft.collection_id);
    if (!coll) {
      throw new Error(`Parent collection (${nft.collection_id}) was not found.`);
    }
    const abi = resolveCollectionAbi(coll);

    const normalizedMutDicebearStyle = normalizeDiceBearStyle(input.dicebearStyle);
    const resolvedMutImageUrl =
      input.imageUrl !== undefined
        ? input.imageUrl.trim()
        : normalizedMutDicebearStyle
          ? buildDiceBearUrl({
              style: normalizedMutDicebearStyle,
              seed: sanitizeSeed(input.dicebearSeed || `${nft.name}-ed-${nft.edition}`),
              format: input.dicebearFormat === 'png' ? 'png' : 'svg',
              animated: input.dicebearAnimated !== false,
              backgroundColor:
                input.dicebearBackground ||
                getDiceBearPalette(
                  input.dicebearPaletteId || getDiceBearStyle(normalizedMutDicebearStyle)?.defaultPaletteId
                ).backgroundColor,
              backgroundFill: getDiceBearPalette(
                input.dicebearPaletteId || getDiceBearStyle(normalizedMutDicebearStyle)?.defaultPaletteId
              ).backgroundFill,
            })
          : undefined;

    const wantsMutation =
      input.name !== undefined ||
      input.description !== undefined ||
      resolvedMutImageUrl !== undefined ||
      input.tier !== undefined ||
      (input.setAttributes && Object.keys(normalizeAttributesMap(input.setAttributes)).length > 0) ||
      (Array.isArray(input.removeAttributes) && input.removeAttributes.length > 0) ||
      Boolean(input.attachAccessory) ||
      Boolean(input.detachAccessorySlot);

    if (!wantsMutation && !input.freezeMetadata) {
      throw new Error(
        'Provide at least one manipulation: name, description, imageUrl, dicebearStyle, tier, setAttributes, removeAttributes, attachAccessory, detachAccessorySlot, or freezeMetadata.'
      );
    }
    if (wantsMutation && (nft.metadata_frozen || !coll.mutable_metadata)) {
      throw new Error(`NFT "${nft.name}" metadata is permanently frozen and cannot be mutated.`);
    }

    const tx = new Transaction();
    let nftMutArg: any;
    let inKiosk = false;
    let kioskRecord: UserKioskRecord | null = null;

    if (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'KIOSK_PLACED') {
      inKiosk = true;
      kioskRecord = (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kioskRecord) {
        throw new Error('Could not resolve KioskOwnerCap for this Kiosk-held NFT.');
      }
      // Borrow &mut IWalletNft directly in-place inside Kiosk (works even for LOCKED NFTs!)
      [nftMutArg] = tx.moveCall({
        target: '0x2::kiosk::borrow_mut',
        typeArguments: [coll.nft_type],
        arguments: [
          tx.object(kioskRecord.kiosk_id),
          tx.object(kioskRecord.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else {
      nftMutArg = tx.object(nft.nft_id);
    }

    const changes: string[] = [];
    const nextName = input.name !== undefined ? input.name.trim() : nft.name;
    const nextDesc = input.description !== undefined ? input.description.trim() : nft.description;
    const nextImg = resolvedMutImageUrl !== undefined ? resolvedMutImageUrl : nft.image_url;
    const nextTier = input.tier !== undefined ? input.tier.trim() : nft.tier;

    if (
      input.name !== undefined ||
      input.description !== undefined ||
      resolvedMutImageUrl !== undefined ||
      input.tier !== undefined
    ) {
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::mutate_metadata`,
        arguments: [
          nftMutArg,
          tx.object(coll.collection_id),
          tx.pure.string(nextName),
          tx.pure.string(nextDesc),
          tx.pure.string(nextImg),
          tx.pure.string(nextTier),
        ],
      });
      changes.push(`updated metadata (${nextName}, tier: ${nextTier})`);
    }

    const nextAttrs: Record<string, string> = { ...(nft.attributes_json || {}) };
    const attrsToSet = normalizeAttributesMap(input.setAttributes);
    for (const [k, v] of Object.entries(attrsToSet)) {
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::set_attribute`,
        arguments: [
          nftMutArg,
          tx.object(coll.collection_id),
          tx.pure.string(k),
          tx.pure.string(v),
        ],
      });
      nextAttrs[k] = v;
      changes.push(`set ${k}=${v}`);
    }

    if (Array.isArray(input.removeAttributes)) {
      for (const rawKey of input.removeAttributes) {
        const k = String(rawKey || '').trim();
        if (!k) continue;
        tx.moveCall({
          target: `${abi.packageId}::${abi.moduleName}::remove_attribute`,
          arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string(k)],
        });
        delete nextAttrs[k];
        changes.push(`removed trait "${k}"`);
      }
    }

    let nextAccessories: NftAccessoryMeta[] = Array.isArray(nft.accessories_json)
      ? [...nft.accessories_json]
      : [];

    if (input.attachAccessory?.slot && input.attachAccessory?.name) {
      const slot = input.attachAccessory.slot.trim();
      const accName = input.attachAccessory.name.trim();
      const accImg = (input.attachAccessory.imageUrl || '').trim();
      const accBonus = (input.attachAccessory.bonus || '').trim();
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::attach_accessory`,
        arguments: [
          nftMutArg,
          tx.object(coll.collection_id),
          tx.pure.string(slot),
          tx.pure.string(accName),
          tx.pure.string(accImg),
          tx.pure.string(accBonus),
        ],
      });
      nextAccessories = [
        ...nextAccessories.filter((a) => a.slot.toLowerCase() !== slot.toLowerCase()),
        { slot, name: accName, imageUrl: accImg, bonus: accBonus, attachedAt: new Date().toISOString() },
      ];
      changes.push(`attached "${accName}" to slot "${slot}"`);
    }

    if (input.detachAccessorySlot?.trim()) {
      const slot = input.detachAccessorySlot.trim();
      const [detached] = tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::detach_accessory`,
        arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string(slot)],
      });
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::burn_accessory`,
        arguments: [detached],
      });
      nextAccessories = nextAccessories.filter((a) => a.slot.toLowerCase() !== slot.toLowerCase());
      changes.push(`detached accessory from slot "${slot}"`);
    }

    let nextFrozen = nft.metadata_frozen;
    if (input.freezeMetadata) {
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::freeze_metadata`,
        arguments: [nftMutArg],
      });
      nextFrozen = true;
      changes.push('permanently froze metadata');
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'manipulate_nft', nextName);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'manipulate_nft',
      resumePayload: { method: 'manipulateNft', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      name: nextName,
      description: nextDesc,
      image_url: nextImg,
      tier: nextTier,
      attributes_json: nextAttrs,
      accessories_json: nextAccessories,
      metadata_frozen: nextFrozen,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'manipulate_nft',
        category: 'nft',
        direction: 'SELF',
        summary: `Manipulated NFT "${nextName}"${inKiosk ? ' (in-place inside Kiosk)' : ''}: ${changes.join(', ')}`,
        metadata: { nftId: nft.nft_id, changes, inKiosk, metadataFrozen: nextFrozen },
      }),
      recordNftMarketplaceActivity({
        eventKind: input.freezeMetadata ? 'METADATA_FROZEN' : 'NFT_MANIPULATED',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kioskRecord?.kiosk_id || nft.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `Updated "${nextName}": ${changes.join(', ')}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'manipulated',
      inKiosk,
      changes,
      nft: updated || nft,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 7b. Execute a contract-specific or custom Move lifecycle action on any owned NFT
   * (works standalone AND in-place inside a locked Sui Kiosk via `0x2::kiosk::borrow_mut<T>`).
   */
  async executeNftAction(
    user: AuthUser,
    input: ExecuteNftActionInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(input.nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (!coll) {
      throw new Error(`Parent collection for NFT "${nft.name}" was not found.`);
    }
    const abi = resolveCollectionAbi(coll);
    const params = input.params || {};

    const adminActions = new Set([
      'check_in_ticket',
      'redeem_ticket',
      'update_seat',
      'renew_pass',
      'upgrade_tier',
      'award_points',
      'set_pass_active',
      'revoke_credential',
    ]);
    if (adminActions.has(input.action)) {
      assertCollectionOwnership(coll, vault.identityId, user);
    } else {
      assertNftOwnership(nft, vault.identityId, user);
    }

    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has already been burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is listed in Kiosk. Delist it before running "${input.action}".`);
    }

    const tx = new Transaction();
    let nftMutArg: any;
    let inKiosk = false;
    if (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'KIOSK_PLACED') {
      inKiosk = true;
      const kioskRecord =
        (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kioskRecord) {
        throw new Error('Could not resolve KioskOwnerCap for this Kiosk-held NFT.');
      }
      [nftMutArg] = tx.moveCall({
        target: '0x2::kiosk::borrow_mut',
        typeArguments: [abi.nftType],
        arguments: [
          tx.object(kioskRecord.kiosk_id),
          tx.object(kioskRecord.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else {
      nftMutArg = tx.object(nft.nft_id);
    }

    const nextState: Record<string, any> = { ...(nft.custom_state_json || {}) };
    const nextAttrs: Record<string, string> = { ...(nft.attributes_json || {}) };
    let summaryDetail = '';
    const isDedicated = abi.deploymentMode === 'dedicated_contract';
    const nowMs = BigInt(Math.floor(Number(params.timestampMs || Date.now())));

    const setAttrFallback = (k: string, v: string) => {
      tx.moveCall({
        target: `${abi.packageId}::${abi.moduleName}::set_attribute`,
        arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string(k), tx.pure.string(v)],
      });
      nextAttrs[k] = v;
    };

    switch (input.action) {
      case 'check_in_ticket': {
        if (isDedicated && abi.templateKind === 'event_ticket') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::check_in_ticket`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.u64(nowMs)],
          });
        } else {
          setAttrFallback('checked_in', 'true');
        }
        nextState.checked_in = true;
        nextState.checked_in_at_ms = Number(nowMs);
        summaryDetail = 'checked in event ticket';
        break;
      }
      case 'redeem_ticket': {
        if (isDedicated && abi.templateKind === 'event_ticket') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::redeem_ticket`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.u64(nowMs)],
          });
        } else {
          setAttrFallback('redeemed_at_ms', String(nowMs));
        }
        nextState.checked_in = true;
        nextState.redeemed_at_ms = Number(nowMs);
        summaryDetail = 'redeemed event ticket';
        break;
      }
      case 'update_seat': {
        const sec = String(params.seatSection || params.seat_section || 'VIP').trim();
        const num = String(params.seatNumber || params.seat_number || '1').trim();
        if (isDedicated && abi.templateKind === 'event_ticket') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::update_seat`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.string(sec),
              tx.pure.string(num),
            ],
          });
        } else {
          setAttrFallback('seat_section', sec);
          setAttrFallback('seat_number', num);
        }
        nextState.seat_section = sec;
        nextState.seat_number = num;
        summaryDetail = `updated seat to ${sec}-${num}`;
        break;
      }
      case 'renew_pass': {
        const expMs = BigInt(
          Math.floor(Number(params.newExpiresAtMs || params.expiresAtMs || Date.now() + 30 * 86_400_000))
        );
        if (isDedicated && abi.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::renew_pass`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.u64(expMs)],
          });
        } else {
          setAttrFallback('expires_at_ms', String(expMs));
        }
        nextState.expires_at_ms = Number(expMs);
        nextState.active = true;
        summaryDetail = `renewed pass until ${new Date(Number(expMs)).toISOString()}`;
        break;
      }
      case 'upgrade_tier': {
        const newTier = String(params.newTier || params.tier || 'VIP').trim();
        const newPerks = String(params.newPerks || params.perks || `${newTier} Perks`).trim();
        if (isDedicated && abi.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::upgrade_tier`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.string(newTier),
              tx.pure.string(newPerks),
            ],
          });
        } else {
          setAttrFallback('membership_tier', newTier);
          setAttrFallback('perks', newPerks);
        }
        nextState.membership_tier = newTier;
        nextState.perks = newPerks;
        summaryDetail = `upgraded membership tier to ${newTier}`;
        break;
      }
      case 'award_points': {
        const delta = Math.max(1, Math.floor(Number(params.pointsDelta || params.points || 10)));
        if (isDedicated && abi.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::award_points`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.u64(BigInt(delta)),
            ],
          });
        } else {
          setAttrFallback('points', String(Number(nextState.points || 0) + delta));
        }
        nextState.points = Number(nextState.points || 0) + delta;
        summaryDetail = `awarded +${delta} points (total ${nextState.points})`;
        break;
      }
      case 'set_pass_active': {
        const active = params.active !== false;
        if (isDedicated && abi.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::set_pass_active`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.bool(active)],
          });
        } else {
          setAttrFallback('active', String(active));
        }
        nextState.active = active;
        summaryDetail = active ? 'activated membership pass' : 'suspended membership pass';
        break;
      }
      case 'level_up': {
        const levelsGained = Math.max(1, Math.floor(Number(params.levelsGained || 1)));
        const powerGain = Math.max(0, Math.floor(Number(params.powerGain ?? 15)));
        if (isDedicated && abi.templateKind === 'gaming_asset') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::level_up`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.pure.u64(BigInt(levelsGained)),
              tx.pure.u64(BigInt(powerGain)),
            ],
          });
        } else {
          setAttrFallback('level', String(Number(nextState.level || 1) + levelsGained));
          setAttrFallback('power', String(Number(nextState.power || 100) + powerGain));
        }
        nextState.level = Number(nextState.level || 1) + levelsGained;
        nextState.power = Number(nextState.power || 100) + powerGain;
        summaryDetail = `leveled up to Lv.${nextState.level} (power ${nextState.power})`;
        break;
      }
      case 'grant_xp': {
        const xp = Math.max(1, Math.floor(Number(params.xpAmount || params.xp || 50)));
        if (isDedicated && abi.templateKind === 'gaming_asset') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::grant_xp`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.u64(BigInt(xp))],
          });
        } else {
          setAttrFallback('xp', String(Number(nextState.xp || 0) + xp));
        }
        nextState.xp = Number(nextState.xp || 0) + xp;
        summaryDetail = `granted +${xp} XP (total ${nextState.xp})`;
        break;
      }
      case 'update_combat_stats': {
        const power = Math.max(0, Math.floor(Number(params.power ?? nextState.power ?? 100)));
        const rarity = String(params.rarity || nextState.rarity || 'Rare').trim();
        const className = String(params.className || params.class_name || nextState.class_name || 'Adventurer').trim();
        if (isDedicated && abi.templateKind === 'gaming_asset') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::update_combat_stats`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.pure.u64(BigInt(power)),
              tx.pure.string(rarity),
              tx.pure.string(className),
            ],
          });
        } else {
          setAttrFallback('power', String(power));
          setAttrFallback('rarity', rarity);
          setAttrFallback('class_name', className);
        }
        nextState.power = power;
        nextState.rarity = rarity;
        nextState.class_name = className;
        summaryDetail = `updated combat stats (power ${power}, ${rarity} ${className})`;
        break;
      }
      case 'revoke_credential': {
        const reason = String(params.reason || 'Revoked by issuer').trim();
        if (isDedicated && abi.templateKind === 'soulbound_badge') {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::revoke_credential`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.string(reason)],
          });
        } else {
          setAttrFallback('revoked', 'true');
          setAttrFallback('issuer_note', reason);
        }
        nextState.revoked = true;
        nextState.issuer_note = reason;
        summaryDetail = `revoked credential (${reason})`;
        break;
      }
      case 'update_custom_fields': {
        const fields = (params.fields && typeof params.fields === 'object' ? params.fields : params) as Record<
          string,
          any
        >;
        const entries = Object.entries(fields).filter(([k]) => Boolean(k));
        if (entries.length === 0) {
          throw new Error('Provide at least one field in params.fields to update.');
        }
        for (const [k, rawVal] of entries) {
          const cfSpec = abi.customFields.find((f) => f.name === k && f.mutable !== false);
          if (isDedicated && cfSpec && (abi.templateKind === 'custom' || abi.templateKind === 'collectible_pfp')) {
            const arg =
              cfSpec.type === 'u64'
                ? tx.pure.u64(BigInt(Math.max(0, Math.floor(Number(rawVal || 0)))))
                : cfSpec.type === 'bool'
                  ? tx.pure.bool(rawVal === true || rawVal === 'true')
                  : cfSpec.type === 'address'
                    ? tx.pure.address(String(rawVal || '0x0'))
                    : tx.pure.string(String(rawVal ?? ''));
            tx.moveCall({
              target: `${abi.packageId}::${abi.moduleName}::set_field_${k}`,
              arguments: [nftMutArg, tx.object(coll.collection_id), arg],
            });
          } else {
            setAttrFallback(k, String(rawVal ?? ''));
          }
          nextState[k] = rawVal;
        }
        summaryDetail = `updated custom fields: ${entries.map(([k, v]) => `${k}=${v}`).join(', ')}`;
        break;
      }
      case 'emit_custom_event': {
        const eventKind = String(params.eventKind || params.event_kind || 'CUSTOM_EVENT').trim();
        const payload =
          typeof params.payload === 'string' ? params.payload : JSON.stringify(params.payload ?? {});
        if (isDedicated) {
          tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::emit_custom_event`,
            arguments: [nftMutArg, tx.pure.string(eventKind), tx.pure.string(payload)],
          });
        } else {
          setAttrFallback(`event:${eventKind}`, payload.slice(0, 140));
        }
        summaryDetail = `emitted on-chain event "${eventKind}"`;
        break;
      }
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', input.action, nft.name);
    const execRes = await withVaultMutationLock(
      vault.identityId,
      () =>
        this.executeWithVaultGasShare(user, tx, {
          vault,
          action: 'execute_nft_action',
          resumePayload: { method: 'executeNftAction', input },
          gasProofCtx,
        }),
      `nft_action:${input.action}`
    );
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      attributes_json: nextAttrs,
      custom_state_json: nextState,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: input.action,
        category: 'nft',
        direction: 'SELF',
        summary: `${nft.name}: ${summaryDetail}${inKiosk ? ' (in-place inside Kiosk)' : ''}`,
        metadata: { nftId: nft.nft_id, action: input.action, inKiosk, customState: nextState },
      }),
      recordNftMarketplaceActivity({
        eventKind: input.action.toUpperCase(),
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: nft.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `${nft.name}: ${summaryDetail}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'action_executed',
      action: input.action,
      inKiosk,
      summary: summaryDetail,
      customState: nextState,
      nft: updated || nft,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 8. List (or atomically reprice) an NFT in the user's Kiosk at a fixed SUI price,
   * or create an exclusive `PurchaseCap` listing reserved for a specific buyer.
   */
  async listNftInKiosk(
    user: AuthUser,
    input: ListNftInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const priceMist = suiToMist(input.priceSui);
    if (priceMist <= 0n) {
      throw new Error('Listing price must be greater than 0 SUI.');
    }

    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(input.nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has been burned.`);
    }

    const kioskRes = await this.ensureUserKiosk(user);
    const kiosk = kioskRes.kiosk;
    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (coll && !resolveCollectionAbi(coll).transferable) {
      throw new Error(
        `SOULBOUND_NON_TRANSFERABLE: "${nft.name}" is a non-transferable soulbound credential and cannot be listed for sale in a Sui Kiosk.`
      );
    }

    let exclusiveBuyerAddr: string | null = null;
    let exclusiveBuyerLabel: string | null = null;
    if (input.exclusiveBuyer?.trim()) {
      const res = await this.resolveRecipientAddress(input.exclusiveBuyer.trim());
      exclusiveBuyerAddr = res.address;
      exclusiveBuyerLabel = res.label;
    }

    const tx = new Transaction();

    // Auto-place/lock into Kiosk if currently held outside Kiosk
    if (nft.custody_state === 'WALLET') {
      if (coll?.lock_in_kiosk_default) {
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            tx.object(nft.nft_id),
          ],
        });
      } else {
        tx.moveCall({
          target: '0x2::kiosk::place',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(nft.nft_id),
          ],
        });
      }
    } else if (nft.custody_state === 'LISTED') {
      // Atomic reprice: delist then re-list in 1 PTB
      tx.moveCall({
        target: '0x2::kiosk::delist',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else if (nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(
        `NFT "${nft.name}" is currently reserved under an exclusive PurchaseCap listing. Wait for it to be consumed or returned.`
      );
    }

    if (exclusiveBuyerAddr) {
      const [purchaseCap] = tx.moveCall({
        target: '0x2::kiosk::list_with_purchase_cap',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
          tx.pure.u64(priceMist),
        ],
      });
      tx.transferObjects([purchaseCap], tx.pure.address(exclusiveBuyerAddr));
    } else {
      tx.moveCall({
        target: '0x2::kiosk::list',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
          tx.pure.u64(priceMist),
        ],
      });
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'list_nft_in_kiosk', `${nft.name}@${input.priceSui}SUI`);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'list_nft_in_kiosk',
      resumePayload: { method: 'listNftInKiosk', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const purchaseCapCreated = exclusiveBuyerAddr
      ? execRes.createdObjects.find((o) => o.objectType.includes('::kiosk::PurchaseCap<'))
      : undefined;

    const nextCustody: NftCustodyState = exclusiveBuyerAddr ? 'EXCLUSIVE_LISTED' : 'LISTED';
    const updated = await updatePlatformNftInDb(nft.nft_id, {
      kiosk_id: kiosk.kiosk_id,
      custody_state: nextCustody,
      listed_price_mist: priceMist.toString(),
      purchase_cap_id: purchaseCapCreated?.objectId || null,
      reserved_buyer_address: exclusiveBuyerAddr,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'list_nft_in_kiosk',
        category: 'nft',
        direction: 'SELF',
        assetSymbol: 'SUI',
        amountRaw: priceMist,
        amountFormatted: `${mistToSuiNumber(priceMist)} SUI`,
        summary: exclusiveBuyerLabel
          ? `Exclusively listed "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI reserved for ${exclusiveBuyerLabel}`
          : `Listed "${nft.name}" in Sui Kiosk for ${mistToSuiNumber(priceMist)} SUI`,
        metadata: { nftId: nft.nft_id, kioskId: kiosk.kiosk_id, priceMist: priceMist.toString() },
      }),
      recordNftMarketplaceActivity({
        eventKind: exclusiveBuyerAddr ? 'EXCLUSIVE_LIST' : 'LIST',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kiosk.kiosk_id,
        actorIdentityId: vault.identityId,
        priceMist: priceMist.toString(),
        summary: `Listed "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: exclusiveBuyerAddr ? 'exclusive_listed' : 'listed',
      nft: updated || nft,
      kioskId: kiosk.kiosk_id,
      priceSui: mistToSuiNumber(priceMist),
      exclusiveBuyer: exclusiveBuyerLabel,
      purchaseCapId: purchaseCapCreated?.objectId || null,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 9. Delist an NFT from the user's Kiosk.
   */
  async delistNftFromKiosk(
    user: AuthUser,
    nftRef: string,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state !== 'LISTED') {
      throw new Error(`NFT "${nft.name}" is not currently publicly listed in your Kiosk.`);
    }

    const kiosk =
      (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
      (await getUserKioskFromDb(vault.identityId));
    if (!kiosk) {
      throw new Error('Could not resolve personal Kiosk for this NFT.');
    }

    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    const restoredState: NftCustodyState = coll?.lock_in_kiosk_default ? 'KIOSK_LOCKED' : 'KIOSK_PLACED';

    const tx = new Transaction();
    tx.moveCall({
      target: '0x2::kiosk::delist',
      typeArguments: [nft.nft_type],
      arguments: [
        tx.object(kiosk.kiosk_id),
        tx.object(kiosk.kiosk_cap_id),
        tx.pure.id(nft.nft_id),
      ],
    });
    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'delist_nft_from_kiosk', nft.name);

    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'delist_nft_from_kiosk',
      resumePayload: { method: 'delistNftFromKiosk', input: { nftRef } },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }
    const updated = await updatePlatformNftInDb(nft.nft_id, {
      custody_state: restoredState,
      listed_price_mist: null,
      purchase_cap_id: null,
      reserved_buyer_address: null,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'delist_nft_from_kiosk',
        category: 'nft',
        direction: 'SELF',
        summary: `Delisted "${nft.name}" from Sui Kiosk`,
        metadata: { nftId: nft.nft_id, kioskId: kiosk.kiosk_id },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'DELIST',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kiosk.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `Delisted "${nft.name}"`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'delisted',
      nft: updated || nft,
      kioskId: kiosk.kiosk_id,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 10. Purchase a listed NFT from a Kiosk using SUI withdrawn from the buyer's `IIdentityV2`
   * via BN254 Groth16 ZK proof, atomically paying price + creator royalty and placing/locking
   * the NFT straight into the buyer's Kiosk under `TransferPolicy::confirm_request`.
   */
  async prepareOrExecuteKioskPurchase(
    user: AuthUser,
    nftRef: string,
    clientProof?: ClientProofSubmission
  ) {
    const buyerVault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(nftRef);
    if (!nft) {
      throw new Error(`Listed NFT "${nftRef}" was not found on the marketplace.`);
    }
    if (nft.custody_state !== 'LISTED' || !nft.kiosk_id || !nft.listed_price_mist) {
      throw new Error(`NFT "${nft.name}" is not currently listed for public purchase.`);
    }
    if (nft.owner_identity_id.toLowerCase() === buyerVault.identityId.toLowerCase()) {
      throw new Error(`You already own "${nft.name}". Delist it instead of buying from yourself.`);
    }

    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    const priceMist = BigInt(nft.listed_price_mist);
    const royaltyBps = coll?.royalty_bps ?? 0;
    const royaltyMist = computeRoyaltyMist(priceMist, royaltyBps);
    const totalMist = priceMist + royaltyMist;

    if (buyerVault.suiBalanceMist < totalMist) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Buying "${nft.name}" requires ${mistToSuiNumber(totalMist)} SUI (${mistToSuiNumber(priceMist)} SUI + ${mistToSuiNumber(royaltyMist)} SUI royalty), but your vault holds ${mistToSuiNumber(buyerVault.suiBalanceMist)} SUI.`
      );
    }

    let effectiveProof = clientProof;
    if (!effectiveProof && !this.deps.executeTx) {
      const agent = await resolveIWalletAgent(buyerVault.agentName);
      if (getAgentCustodyMode(agent) === 'user-machine') {
        const localProof = await tryProveIntentViaLocalMachineSigner({
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: totalMist,
          recipientAddress: nft.kiosk_id,
        });
        if (localProof) {
          effectiveProof = localProof;
        } else {
          return prepareZkIntentForAction({
            action: 'purchase_kiosk_nft',
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: totalMist,
            recipientAddress: nft.kiosk_id,
            actionPayload: {
              nftId: nft.nft_id,
              sellerKioskId: nft.kiosk_id,
              priceMist: priceMist.toString(),
              royaltyMist: royaltyMist.toString(),
              totalMist: totalMist.toString(),
            },
          });
        }
      }
    }

    return this.finalizeKioskPurchase(user, nft, coll, priceMist, royaltyMist, effectiveProof);
  }

  async finalizeKioskPurchase(
    user: AuthUser,
    nft: PlatformNftRecord,
    coll: NftCollectionRecord | null,
    priceMist: bigint,
    royaltyMist: bigint,
    clientProof?: ClientProofSubmission
  ) {
    const buyerVault = await this.resolveUserVault(user);
    const buyerKioskRes = await this.ensureUserKiosk(user);
    const buyerKiosk = buyerKioskRes.kiosk;
    const totalMist = priceMist + royaltyMist;
    const sellerIdentityId = nft.owner_identity_id;
    const sellerKioskId = nft.kiosk_id!;

    return withVaultMutationLock(buyerVault.identityId, async () => {
      const tx = new Transaction();
      let fundingCoin: any;

      if (this.deps.executeTx) {
        [fundingCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(totalMist)]);
      } else {
        const zkRes = clientProof
          ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
              asset: 'SUI',
              amountInBaseUnits: totalMist,
              recipientAddress: sellerKioskId,
              ...clientProof,
            })
          : await buildIWalletZkWithdrawalInTx(tx, {
              asset: 'SUI',
              amountInBaseUnits: totalMist,
              recipientAddress: sellerKioskId,
            });
        fundingCoin = zkRes.withdrawnCoin;
      }

      const [priceCoin] = tx.splitCoins(fundingCoin, [tx.pure.u64(priceMist)]);
      const royaltyCoin = fundingCoin;

      const [purchasedItem, transferRequest] = tx.moveCall({
        target: '0x2::kiosk::purchase',
        typeArguments: [nft.nft_type],
        arguments: [tx.object(sellerKioskId), tx.pure.id(nft.nft_id), priceCoin],
      });

      const lockAfterBuy = coll ? coll.lock_in_kiosk_default : false;

      if (coll) {
        tx.moveCall({
          target: `${coll.package_id}::royalty_rule::pay`,
          arguments: [
            purchasedItem,
            transferRequest,
            tx.object(coll.collection_id),
            royaltyCoin,
          ],
        });

        if (lockAfterBuy) {
          tx.moveCall({
            target: '0x2::kiosk::lock',
            typeArguments: [nft.nft_type],
            arguments: [
              tx.object(buyerKiosk.kiosk_id),
              tx.object(buyerKiosk.kiosk_cap_id),
              tx.object(coll.transfer_policy_id),
              purchasedItem,
            ],
          });
        } else {
          tx.moveCall({
            target: '0x2::kiosk::place',
            typeArguments: [nft.nft_type],
            arguments: [
              tx.object(buyerKiosk.kiosk_id),
              tx.object(buyerKiosk.kiosk_cap_id),
              purchasedItem,
            ],
          });
        }

        tx.moveCall({
          target: `${coll.package_id}::kiosk_lock_rule::prove`,
          arguments: [
            transferRequest,
            tx.object(coll.collection_id),
            tx.object(buyerKiosk.kiosk_id),
            tx.object(buyerKiosk.kiosk_cap_id),
          ],
        });

        tx.moveCall({
          target: '0x2::transfer_policy::confirm_request',
          typeArguments: [nft.nft_type],
          arguments: [tx.object(coll.transfer_policy_id), transferRequest],
        });
      } else {
        // Generic external NFT without custom rules
        const proto = await this.resolveProtocolConfig();
        appendReturnCoinToVaultAddress(tx, buyerVault.identityId, SUI_COIN_TYPE, royaltyCoin);
        tx.moveCall({
          target: '0x2::kiosk::place',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(buyerKiosk.kiosk_id),
            tx.object(buyerKiosk.kiosk_cap_id),
            purchasedItem,
          ],
        });
        tx.moveCall({
          target: '0x2::transfer_policy::confirm_request',
          typeArguments: [nft.nft_type],
          arguments: [tx.object(proto.transferPolicyId), transferRequest],
        });
      }

      attachIWalletTraceLink(tx, buyerVault.identityId, 'nft', 'purchase_kiosk_nft', nft.name);
      const execRes = await this.executeWithVaultGasShare(user, tx, {
        vault: buyerVault,
        action: 'purchase_kiosk_nft',
        resumePayload: {
          method: 'purchaseNftFromKiosk',
          input: { nftRef: nft.nft_id },
        },
        alreadyStagedSuiInTx: true,
      });
      if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return execRes;
      }

      const nextCustody: NftCustodyState = lockAfterBuy ? 'KIOSK_LOCKED' : 'KIOSK_PLACED';
      const updated = await updatePlatformNftInDb(nft.nft_id, {
        owner_identity_id: buyerVault.identityId,
        owner_address: buyerVault.ownerAddress,
        owner_gmail: buyerVault.gmail,
        kiosk_id: buyerKiosk.kiosk_id,
        custody_state: nextCustody,
        listed_price_mist: null,
        purchase_cap_id: null,
        reserved_buyer_address: null,
        last_tx_digest: execRes.digest,
      });

      await Promise.all([
        recordVaultTransaction({
          txDigest: execRes.digest,
          identityId: buyerVault.identityId,
          userAddress: user.address || null,
          userGmail: user.gmail || null,
          protocol: 'nft',
          action: 'purchase_kiosk_nft',
          category: 'nft',
          direction: 'OUT',
          assetSymbol: 'SUI',
          coinType: SUI_COIN_TYPE,
          amountRaw: totalMist,
          amountFormatted: `${mistToSuiNumber(totalMist)} SUI`,
          counterpartyAddress: sellerIdentityId,
          summary: `Purchased NFT "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI (+ ${mistToSuiNumber(royaltyMist)} SUI royalty)`,
          metadata: {
            nftId: nft.nft_id,
            sellerKioskId,
            buyerKioskId: buyerKiosk.kiosk_id,
            priceMist: priceMist.toString(),
            royaltyMist: royaltyMist.toString(),
          },
        }),
        recordNftMarketplaceActivity({
          eventKind: 'SALE',
          nftId: nft.nft_id,
          collectionId: nft.collection_id,
          kioskId: sellerKioskId,
          actorIdentityId: buyerVault.identityId,
          counterpartyIdentityId: sellerIdentityId,
          priceMist: priceMist.toString(),
          royaltyMist: royaltyMist.toString(),
          summary: `Purchased "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI`,
          txDigest: execRes.digest,
        }),
      ]);

      return {
        status: 'purchased',
        nft: updated || nft,
        buyerKioskId: buyerKiosk.kiosk_id,
        custodyState: nextCustody,
        priceSui: mistToSuiNumber(priceMist),
        royaltySui: mistToSuiNumber(royaltyMist),
        totalPaidSui: mistToSuiNumber(totalMist),
        digest: execRes.digest,
        suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
      };
    });
  }

  /**
   * 11. Withdraw Kiosk sales profits and/or Collection royalties directly into the owner's `IIdentityV2` vault!
   */
  async withdrawProfits(
    user: AuthUser,
    input: WithdrawProfitsInput = {},
    gasProofCtx?: VaultGasProofContext
  ) {
    const scope = input.scope || (input.collectionRef ? 'collection' : 'all');
    const vault = await this.resolveUserVault(user);
    const amountMistOpt = input.amountSui ? suiToMist(input.amountSui) : 0n;

    const tx = new Transaction();
    let totalWithdrawnMist = 0n;
    const sources: string[] = [];

    if (scope === 'kiosk' || scope === 'all') {
      const kiosk = await getUserKioskFromDb(vault.identityId);
      if (kiosk) {
        const availMist = await this.readKioskProfitsMist(kiosk.kiosk_id);
        const takeMist = amountMistOpt > 0n ? (amountMistOpt < availMist ? amountMistOpt : availMist) : availMist;
        if (takeMist > 0n) {
          const [withdrawnCoin] = tx.moveCall({
            target: '0x2::kiosk::withdraw',
            arguments: [
              tx.object(kiosk.kiosk_id),
              tx.object(kiosk.kiosk_cap_id),
              tx.pure.option('u64', takeMist),
            ],
          });
          appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, withdrawnCoin);
          totalWithdrawnMist += takeMist;
          sources.push(`Kiosk profits (${mistToSuiNumber(takeMist)} SUI)`);
        }
      }
    }

    if (scope === 'collection' || scope === 'all') {
      const targetCollections = input.collectionRef?.trim()
        ? [await getNftCollectionByIdOrName(input.collectionRef.trim(), vault.identityId)].filter(
            (c): c is NftCollectionRecord => Boolean(c)
          )
        : await listNftCollectionsFromDb({ creatorIdentityId: vault.identityId, limit: 20 });

      for (const coll of targetCollections) {
        assertCollectionOwnership(coll, vault.identityId, user);
        const abi = resolveCollectionAbi(coll);
        const availMist = await this.readCollectionRoyaltyMist(coll.collection_id);
        const takeMist = amountMistOpt > 0n ? (amountMistOpt < availMist ? amountMistOpt : availMist) : availMist;
        if (takeMist > 0n) {
          const [royaltyCoin] = tx.moveCall({
            target: `${abi.packageId}::${abi.moduleName}::withdraw_collection_proceeds`,
            arguments: [
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.u64(takeMist),
            ],
          });
          appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, royaltyCoin);
          totalWithdrawnMist += takeMist;
          sources.push(`${coll.name} royalties (${mistToSuiNumber(takeMist)} SUI)`);
        }
      }
    }

    if (totalWithdrawnMist === 0n) {
      return {
        status: 'nothing_to_withdraw',
        withdrawnSui: 0,
        sources: [],
        message: 'No withdrawable SUI profits or creator royalties are currently available.',
      };
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'withdraw_kiosk_profits', `${mistToSuiNumber(totalWithdrawnMist)}SUI`);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'withdraw_kiosk_profits',
      resumePayload: { method: 'withdrawProfits', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'withdraw_kiosk_profits',
        category: 'nft',
        direction: 'IN',
        assetSymbol: 'SUI',
        coinType: SUI_COIN_TYPE,
        amountRaw: totalWithdrawnMist,
        amountFormatted: `${mistToSuiNumber(totalWithdrawnMist)} SUI`,
        summary: `Withdrew ${mistToSuiNumber(totalWithdrawnMist)} SUI (${sources.join(' + ')}) into iWallet vault`,
        metadata: { sources, totalWithdrawnMist: totalWithdrawnMist.toString() },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'PROFIT_WITHDRAWAL',
        actorIdentityId: vault.identityId,
        priceMist: totalWithdrawnMist.toString(),
        summary: `Withdrew ${mistToSuiNumber(totalWithdrawnMist)} SUI into vault`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'withdrawn',
      withdrawnMist: totalWithdrawnMist.toString(),
      withdrawnSui: mistToSuiNumber(totalWithdrawnMist),
      sources,
      depositedToIdentityId: vault.identityId,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 12. Transfer an unlocked NFT (auto-taking from Kiosk if placed) to `@username`, `.iwallet.sui`, or `0x...`.
   */
  async transferNft(
    user: AuthUser,
    nftRef: string,
    recipientAddress: string,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'KIOSK_LOCKED') {
      throw new Error(
        `NFT "${nft.name}" is locked in Kiosk under its TransferPolicy and cannot be transferred directly. List it via Kiosk (or make an exclusive PurchaseCap listing) instead.`
      );
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is currently listed. Delist it before transferring.`);
    }
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has been burned.`);
    }
    const parentColl = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (parentColl && !resolveCollectionAbi(parentColl).transferable) {
      throw new Error(
        `SOULBOUND_NON_TRANSFERABLE: "${nft.name}" is a non-transferable soulbound credential and cannot be transferred.`
      );
    }

    const recipient = await this.resolveRecipientAddress(recipientAddress);
    const tx = new Transaction();

    if (nft.custody_state === 'KIOSK_PLACED') {
      const kiosk =
        (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kiosk) throw new Error('Could not resolve KioskOwnerCap for placed NFT.');
      const [taken] = tx.moveCall({
        target: '0x2::kiosk::take',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
      tx.transferObjects([taken], tx.pure.address(recipient.address));
    } else {
      tx.transferObjects([tx.object(nft.nft_id)], tx.pure.address(recipient.address));
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'transfer_nft', `${nft.name}->${recipient.label}`);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'transfer_nft',
      resumePayload: { method: 'transferNft', input: { nftRef, recipientAddress } },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      owner_identity_id: recipient.address,
      owner_address: recipient.address,
      owner_gmail: null,
      kiosk_id: null,
      custody_state: 'WALLET',
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'transfer_nft',
        category: 'nft',
        direction: 'OUT',
        counterpartyAddress: recipient.address,
        counterpartyHandle: recipient.label,
        summary: `Transferred NFT "${nft.name}" to ${recipient.label}`,
        metadata: { nftId: nft.nft_id, recipient: recipient.address },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'TRANSFER',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        actorIdentityId: vault.identityId,
        counterpartyIdentityId: recipient.address,
        summary: `Transferred "${nft.name}" to ${recipient.label}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'transferred',
      nft: updated || nft,
      recipientAddress: recipient.address,
      recipientLabel: recipient.label,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }

  /**
   * 13. Permanently burn an unlocked `IWalletNft` (auto-taking from Kiosk if placed).
   */
  async burnNft(
    user: AuthUser,
    nftRef: string,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'KIOSK_LOCKED') {
      throw new Error(`NFT "${nft.name}" is locked in Kiosk and cannot be burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is currently listed. Delist it before burning.`);
    }
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" is already burned.`);
    }

    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    const abi = coll ? resolveCollectionAbi(coll) : null;
    const pkgId = abi?.packageId || (await this.resolveProtocolConfig()).packageId;
    const modName = abi?.moduleName || 'collection';

    const tx = new Transaction();
    let nftArg: any;
    if (nft.custody_state === 'KIOSK_PLACED') {
      const kiosk =
        (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kiosk) throw new Error('Could not resolve KioskOwnerCap for placed NFT.');
      [nftArg] = tx.moveCall({
        target: '0x2::kiosk::take',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else {
      nftArg = tx.object(nft.nft_id);
    }

    tx.moveCall({
      target: `${pkgId}::${modName}::burn_nft`,
      arguments: [nftArg],
    });
    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'burn_nft', nft.name);

    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'burn_nft',
      resumePayload: { method: 'burnNft', input: { nftRef } },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }
    const updated = await updatePlatformNftInDb(nft.nft_id, {
      kiosk_id: null,
      custody_state: 'BURNED',
      listed_price_mist: null,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'burn_nft',
        category: 'nft',
        direction: 'SELF',
        summary: `Permanently burned NFT "${nft.name}"`,
        metadata: { nftId: nft.nft_id },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'BURN',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        actorIdentityId: vault.identityId,
        summary: `Burned "${nft.name}"`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'burned',
      nft: updated || nft,
      digest: execRes.digest,
      suiscanUrl: `https://suiscan.xyz/testnet/tx/${execRes.digest}`,
    };
  }
}

export const nftKioskServiceSingleton = new NftKioskService();
