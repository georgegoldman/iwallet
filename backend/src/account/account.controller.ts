import crypto from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpException,
  Optional,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { SuiJsonRpcClient } from '@mysten/sui/jsonRpc';
import { Transaction } from '@mysten/sui/transactions';
import { verifyPersonalMessageSignature } from '@mysten/sui/verify';
import { sb } from '../supabase.js';
import {
  SUI_EXPLORER_BASE_URL,
  SUI_NETWORK,
  getPolymarketPlatformFeePct,
  getSuiEnvironmentConfig,
  getSuiExplorerBaseUrl,
  getSuiRpcUrl,
  normalizeSuiNetwork,
} from '../utils/constants.js';
import {
  client as suiClient,
  fetchOnChainIWalletForAddress,
  findIWalletAgentStrict,
  onboardGooglePasskeyUser,
  resolveSuiNSName,
} from '../index.js';
import { fetchIWalletOnChainHistory, shortCoinSymbol } from './onchain-history.js';
import {
  extractSpokenLabel,
  invalidatePlatformUsersCache,
  resolveTransferRecipient,
  shortSuiAddress,
} from '../suins_match.js';
import {
  executeTransferCoin,
  resolveContactAliasFromMemoryDb,
} from '../mcp/tools/transfer-coin.tool.js';
import { getLiveVaultBalancesFast, resolveIWalletCoinType } from '../iwallet_zk.js';
import { prepareOrExecuteAtomicPtbBundle } from '../orchestrator/ptb-assembler.js';
import {
  buildAtomicTopUpPtbLegs,
  extractVaultHoldingsFromLiveBalance,
  planSuiVaultShortfallTopUp,
  type SuiAtomicTopUpPlan,
} from '../router/sui-ptb-auto-topup.service.js';
import { resolveCrossChainRecipient } from '../cross-chain/cross-chain-directory.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import {
  getLatestIWalletAgentForUser,
  getProtocolObjectId,
  listVaultTransactionsFromDb,
  recordVaultTransaction,
  type VaultTransactionCategory,
  type VaultTransactionDirection,
  type VaultTransactionProtocol,
} from '../db.js';
import {
  getReservedSuinsSubnameForUser,
  getUserAgentVoiceIdentity,
  getUserRecordByAddressOrEmail,
  saveBulkPayoutDraftToDb,
  saveUserAgentVoiceIdentity,
  saveUserRecordToDb,
} from '../user_data.js';
import {
  IWALLET_PACKAGE_ID,
  PLATFORM_SUINS_PARENT_DOMAIN,
  appendStageAssetCalls,
  autoMigrateReservedTestnetUserToMainnet,
  collectIncomingAssetSources,
  getAgentCustodyMode,
  isCleanVaultAbi,
  isPasskeyManagedCustodyMode,
  isVerifiedPasskeyBinding,
  listAllCoinPoliciesOnChain,
  listTrustedRecipientsOnChain,
} from '../iwallet_zk.js';
import { canonicalMoveCoinKey, computeIntentHash } from '../zk/index.js';
import {
  delegateIWalletSecretToSeal,
  deleteIWalletAgentForUser,
  executeIWalletOwnerDirectSend,
  executeIWalletOwnerSweep,
  executeIWalletPolicyBudgetUpdate,
  executeIWalletTrustedRecipientUpdate,
  executeIWalletZkKeyReset,
  getLiveVaultNonZeroHoldings,
  issueAccountPasskeyChallenge,
  migrateVaultOffSealToAes,
  prepareIWalletOwnerDirectSend,
  prepareIWalletOwnerSweep,
  prepareIWalletPolicyBudgetUpdate,
  prepareIWalletTrustedRecipientUpdate,
  prepareIWalletZkKeyReset,
  renameIWalletUsernameForUser,
  requireVerifiedOwnedAccount,
  unstageIWalletStagedBalancesToVaultAddress,
  type AccountPasskeyAction,
} from './account-lifecycle.js';
import { AuthService, USER_SESSION_SECONDS } from '../auth/auth.service.js';
import { buildSessionCookieHeader, isSecureRequest } from '../auth/auth.controller.js';
import { dispatchNewAccountWelcomeEmail } from '../auth/email-delivery.service.js';
import { currentUser, getAuthPrincipalKey, requireUser } from '../auth/user-context.js';
import {
  buildUserSponsoredTransaction,
  gasStationAddress,
  sponsorAndSignTransaction,
  submitUserSponsoredTransaction,
} from '../gas-station/gas-station.service.js';
import { bindUnassignedMemoriesToOnboardedAgent } from '../memory/memory.store.js';
import { type ExecutionReceipt } from '../agent/receipts.js';
import { settlementBus } from '../orchestrator/settlement-bus.js';
import { spotProtocolRouterSingleton } from '../router/spot-router.service.js';
import { LinqOnrampService, deriveLinqCustomerRef } from '../naira/linq-onramp.service.js';
import { LinqOfframpService, classifyOfframpStatus } from '../naira/linq-offramp.service.js';
import { PayInvoiceService, normalizePayUsername } from '../pay/pay-invoice.service.js';
import { triggerAutoStageVaultIncoming } from '../vault-worker/auto-stage-bus.js';

@Controller('api')
export class AccountController {
  constructor(
    private readonly auth: AuthService,
    @Optional() private readonly payInvoices?: PayInvoiceService,
    @Optional() private readonly linqOnramp?: LinqOnrampService,
    @Optional() private readonly linqOfframp?: LinqOfframpService
  ) {}

  /**
   * Returns the authenticated Google user's non-custodial Passkey owner address and
   * on-chain verified Agent `IIdentityV2` object (plus `.iwallet.sui` subdomain), if onboarded.
   */
  @Get('user-account')
  async userAccount(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ) {
    try {
      const user = requireUser();
      let [agentRow, userRec] = await Promise.all([
        (user.gmail ? getLatestIWalletAgentForUser(user.gmail) : Promise.resolve(undefined)).then(
          (r) => r || (user.address ? getLatestIWalletAgentForUser(user.address) : undefined)
        ),
        (user.gmail ? getUserRecordByAddressOrEmail(user.gmail) : Promise.resolve(null)).then(
          (r) => r || (user.address ? getUserRecordByAddressOrEmail(user.address) : null)
        ),
      ]);

      let migratedFromTestnet = false;
      if (
        SUI_NETWORK === 'mainnet' &&
        user.gmail &&
        !agentRow?.identity_id &&
        !userRec?.iwallet_identity_id
      ) {
        const migrated = await autoMigrateReservedTestnetUserToMainnet({
          gmail: user.gmail,
        }).catch((err) => {
          console.warn('[account] Reserved Mainnet auto-migration failed:', err);
          return null;
        });
        if (migrated?.identityId) {
          migratedFromTestnet = true;
          this.auth.invalidateUserResolutionCache(user.gmail);
          [agentRow, userRec] = await Promise.all([
            getLatestIWalletAgentForUser(user.gmail).then(
              (r) => r || getLatestIWalletAgentForUser(migrated.passkeyAddress)
            ),
            getUserRecordByAddressOrEmail(user.gmail).then(
              (r) => r || getUserRecordByAddressOrEmail(migrated.passkeyAddress)
            ),
          ]);
        }
      }

      const candidateIds = Array.from(
        new Set(
          [agentRow?.identity_id, userRec?.iwallet_identity_id].filter(
            (id): id is string => Boolean(id && id.trim().startsWith('0x'))
          )
        )
      );

      const rawSuinsName = agentRow?.suins_name || userRec?.iwallet_suins_name || null;
      const suinsSuffix = `.${PLATFORM_SUINS_PARENT_DOMAIN}`;
      const candidateSuins =
        rawSuinsName && rawSuinsName.toLowerCase().endsWith(suinsSuffix) ? rawSuinsName : null;

      let prefs: Record<string, any> = {};
      if (userRec?.preferences_json) {
        try {
          prefs = JSON.parse(userRec.preferences_json);
        } catch {
          prefs = {};
        }
      }

      let hadOnChainRpcError = false;
      for (const candidateId of candidateIds) {
        let onChain: Awaited<ReturnType<typeof fetchOnChainIWalletForAddress>> | null = null;
        try {
          onChain = await fetchOnChainIWalletForAddress(candidateId);
        } catch {
          hadOnChainRpcError = true;
          continue;
        }
        if (!onChain) {
          // Distinguish confirmed on-chain non-existence from transient Sui RPC/network errors
          try {
            const probe = await suiClient.getObject({ objectId: candidateId });
            if (probe?.object?.objectId) {
              // Object still exists on-chain despite fetchOnChainIWalletForAddress returning null
              hadOnChainRpcError = true;
            }
          } catch (probeErr) {
            const errMsg = (
              probeErr instanceof Error ? probeErr.message : String(probeErr || '')
            ).toLowerCase();
            const isConfirmedMissing =
              errMsg.includes('not found') ||
              errMsg.includes('notexists') ||
              errMsg.includes('deleted') ||
              errMsg.includes('does not exist');
            if (!isConfirmedMissing) {
              hadOnChainRpcError = true;
            }
          }
          continue;
        }
        if (onChain && onChain.identityId) {
          const onChainOwner = (onChain.owner || '').trim().toLowerCase();
          const custodyMode = getAgentCustodyMode(onChain.storedAgent);
          const passkeyOk =
            onChainOwner !== gasStationAddress.toLowerCase() &&
            isVerifiedPasskeyBinding({
              passkeyAddress: onChainOwner,
              passkeyPublicKey: prefs.passkeyPublicKey,
              passkeyCredentialId: prefs.passkeyCredentialId,
            });
          if (!passkeyOk || !isPasskeyManagedCustodyMode(custodyMode)) {
            continue;
          }
          const passkeyAddress = onChainOwner;
          const voice = await getUserAgentVoiceIdentity(onChain.identityId, user.gmail).catch(
            () => ({ callName: '', pronunciation: '' })
          );

          let validSuins = candidateSuins;
          let suinsVerifiedOnChain = false;
          let suinsNftId: string | null =
            prefs.suinsNftId ||
            onChain.storedAgent?.suins_nft_id ||
            (await getProtocolObjectId(`iwallet_suins_nft_${onChain.name}`, '').catch(() => '')) ||
            null;

          if (candidateSuins) {
            const resolved = await resolveSuiNSName(candidateSuins).catch(() => null);
            if (
              resolved?.found &&
              resolved.isIWalletVault &&
              resolved.targetAddress?.toLowerCase() === onChain.identityId.toLowerCase()
            ) {
              suinsVerifiedOnChain = true;
              if (resolved.nftId && resolved.nftId.startsWith('0x') && !suinsNftId) {
                suinsNftId = resolved.nftId;
              }
            } else {
              // Stale or misbound SuiNS mapping (e.g. pointing to user address rather than IIdentityV2)
              validSuins = null;
            }
          }

          const effectiveGmail =
            user.gmail || agentRow?.authorized_gmail || userRec?.gmail_email || '';
          const needsSessionRefresh =
            !user.address ||
            user.address.toLowerCase() !== passkeyAddress ||
            (user.agentId || '').toLowerCase() !== onChain.identityId.toLowerCase();
          const refreshedSession = needsSessionRefresh
            ? await this.auth.issueSessionForUser({
                gmail: effectiveGmail,
                sub: user.sub,
                name: user.name,
                picture: user.picture,
                address: passkeyAddress,
                agentId: onChain.identityId.toLowerCase(),
                agentName: onChain.name,
                kind: 'user',
                method: user.method === 'email' ? 'email' : 'google',
              })
            : undefined;
          if (refreshedSession?.token) {
            res.setHeader(
              'Set-Cookie',
              buildSessionCookieHeader(
                refreshedSession.token,
                USER_SESSION_SECONDS,
                isSecureRequest(req)
              )
            );
          }

          return {
            ok: true,
            exists: true,
            onChainVerified: true,
            ...(migratedFromTestnet ? { migratedFromTestnet: true } : {}),
            ...(refreshedSession ? { session: refreshedSession } : {}),
            account: {
              gmail: effectiveGmail,
              name: user.name || null,
              picture: user.picture || null,
              passkeyAddress,
              owner: onChain.owner,
              ownerMatchesPasskey: true,
              custodyMode,
              requiresClientZkProof: custodyMode === 'user-machine',
              passkeyPublicKey: prefs.passkeyPublicKey,
              passkeyCredentialId: prefs.passkeyCredentialId,
              iwalletAgentName: onChain.name,
              iwalletIdentityId: onChain.identityId,
              iwalletObjectType: onChain.objectType,
              iwalletIdentityHashHex: onChain.identityHashHex,
              iwalletSuinsName: validSuins,
              iwalletSuinsParentDomain: PLATFORM_SUINS_PARENT_DOMAIN,
              suinsVerifiedOnChain,
              iwalletSuinsNftId: suinsNftId || null,
              suinsExplorerUrl: suinsNftId
                ? `${SUI_EXPLORER_BASE_URL}/object/${suinsNftId}`
                : null,
              activePolicy: onChain.activePolicy,
              onChainVerified: true,
              agentCallName: voice.callName || agentRow?.agent_call_name || userRec?.agent_call_name || null,
              agentPronunciation:
                voice.pronunciation || agentRow?.agent_pronunciation || userRec?.agent_pronunciation || null,
              hasLocalZkCustody: true,
              hasSealedSecret: Boolean(agentRow?.sealed_credentials_json),
              gasStationTxDigest: agentRow?.tx_digest || userRec?.gas_station_tx_digest || null,
            },
          };
        }
      }

      if (hadOnChainRpcError && candidateIds.length > 0) {
        return {
          ok: true,
          exists: true,
          onChainVerified: false,
          verificationUnavailable: true,
          passkeyAddress:
            (userRec?.user_address?.startsWith('0x') ? userRec.user_address : user.address) || null,
        };
      }

      const reservedRow =
        SUI_NETWORK === 'mainnet'
          ? await getReservedSuinsSubnameForUser({
              gmail: user.gmail,
              userAddress: user.address,
              includeClaimed: false,
            }).catch(() => null)
          : null;

      let legacyMainnetVault: {
        vaultId: string;
        ownerAddress: string;
        suinsName: string;
        holdings: Array<{
          symbol: string;
          coinType: string;
          formattedBalance: string;
          rawAmount: string;
        }>;
      } | null = null;
      if (reservedRow?.subname) {
        const fullDom = `${reservedRow.subname}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
        const resolved = await resolveSuiNSName(fullDom).catch(() => null);
        if (resolved?.found && resolved.targetAddress && /^0x[0-9a-fA-F]{16,}$/.test(resolved.targetAddress)) {
          const liveChain = await fetchOnChainIWalletForAddress(resolved.targetAddress, undefined, {
            requireSpendCredentials: false,
          }).catch(() => null);
          if (liveChain?.identityId && liveChain.owner) {
            const liveHoldings = await getLiveVaultNonZeroHoldings(
              liveChain.identityId,
              liveChain.stagedBagId,
              liveChain.stagedBagSize ?? -1
            ).catch(() => []);
            if (liveHoldings.length > 0) {
              legacyMainnetVault = {
                vaultId: liveChain.identityId,
                ownerAddress: liveChain.owner,
                suinsName: fullDom,
                holdings: liveHoldings.map((h) => ({
                  symbol: h.symbol,
                  coinType: h.coinType,
                  formattedBalance: h.formattedBalance,
                  rawAmount: h.totalRaw,
                })),
              };
            }
          }
        }
      }

      return {
        ok: true,
        exists: false,
        onChainVerified: false,
        passkeyAddress: null,
        ...(reservedRow
          ? {
              reservedSubname: {
                subname: reservedRow.subname,
                fullDomain: `${reservedRow.subname}.${PLATFORM_SUINS_PARENT_DOMAIN}`,
                callName: reservedRow.reserved_call_name || reservedRow.subname,
                pronunciation:
                  reservedRow.reserved_pronunciation ||
                  reservedRow.reserved_call_name ||
                  reservedRow.subname,
              },
            }
          : {}),
        ...(legacyMainnetVault ? { legacyMainnetVault } : {}),
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 500);
    }
  }

  /**
   * Onboarding Flow (`POST /api/onboard-user`):
   * Google OAuth -> Passkey Profile (`passkeyAddress` = owner) -> Create Agent `IIdentityV2`
   * via `create_iidentity_for_owner_v2` -> Assign `<name>.iwallet.sui` -> Seal-encrypt Groth16 secret.
   */
  @Post('onboard-user')
  @HttpCode(200)
  async onboardUser(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const {
        passkeyAddress,
        passkeyPublicKey,
        passkeyCredentialId,
        passkeyRpId,
        identityHashHex,
        identityHashDec,
        identityHashLeHex,
        vkBytesHex,
        sealMode,
        sealDelegation,
        forceNew,
        zkSecret,
        zk_secret,
        w,
        salt,
        suinsName,
        agentName,
        agentCallName,
        agentPronunciation,
        budgetCapSui = 0.5,
      } = body ?? {};

      const wantsSeal = sealMode === 'agent-seal' || Boolean(sealDelegation);
      if (!wantsSeal && (zkSecret || zk_secret || w || salt)) {
        throw new Error(
          'USER_MACHINE_SECRET_VIOLATION: Never send Poseidon secrets (zk_secret, salt, w) to the backend.'
        );
      }

      if (
        !isVerifiedPasskeyBinding({
          passkeyAddress: String(passkeyAddress || ''),
          passkeyPublicKey: passkeyPublicKey ? String(passkeyPublicKey) : '',
          passkeyCredentialId: passkeyCredentialId ? String(passkeyCredentialId) : '',
        })
      ) {
        throw new Error(
          'PASSKEY_VERIFICATION_REQUIRED: Create or recover a real WebAuthn Passkey profile before onboarding.'
        );
      }

      // Inspect existing user record before onboarding so we only send the welcome email once
      // when a brand-new account is created (never on repeated setups or re-links).
      const preExistingUserRec = await getUserRecordByAddressOrEmail(user.gmail).catch(() => null);
      let existingWelcomeEmailSentAt: string | null = null;
      if (preExistingUserRec?.preferences_json) {
        try {
          const parsedPrefs = JSON.parse(preExistingUserRec.preferences_json);
          if (typeof parsedPrefs?.welcomeEmailSentAt === 'string' && parsedPrefs.welcomeEmailSentAt) {
            existingWelcomeEmailSentAt = parsedPrefs.welcomeEmailSentAt;
          }
        } catch {
          // ignore malformed prefs
        }
      }

      const budgetCapMist = BigInt(Math.floor(Number(budgetCapSui || 0.5) * 1_000_000_000));
      const onboarded = await onboardGooglePasskeyUser({
        gmail: user.gmail,
        passkeyAddress: String(passkeyAddress || ''),
        passkeyPublicKey: String(passkeyPublicKey),
        passkeyCredentialId: String(passkeyCredentialId),
        passkeyRpId: passkeyRpId ? String(passkeyRpId).trim().toLowerCase() : undefined,
        identityHashHex: identityHashHex ? String(identityHashHex) : undefined,
        identityHashDec: identityHashDec ? String(identityHashDec) : undefined,
        identityHashLeHex: identityHashLeHex ? String(identityHashLeHex) : undefined,
        vkBytesHex: vkBytesHex ? String(vkBytesHex) : undefined,
        sealMode: sealMode === 'agent-seal' || sealMode === 'user-machine' ? sealMode : undefined,
        sealDelegation: sealDelegation || undefined,
        forceNew: Boolean(forceNew),
        suinsName: suinsName ? String(suinsName) : undefined,
        agentName: agentName ? String(agentName) : undefined,
        agentCallName: agentCallName ? String(agentCallName) : undefined,
        agentPronunciation: agentPronunciation ? String(agentPronunciation) : undefined,
        budgetCapMist,
      });

      const cleanCallName =
        (agentCallName ? String(agentCallName).trim() : '') ||
        String(onboarded.agentCallName || '').trim();
      const cleanPronunciation =
        (agentPronunciation ? String(agentPronunciation).trim() : '') ||
        String(onboarded.agentPronunciation || '').trim() ||
        cleanCallName;
      if (cleanCallName && !onboarded.agentCallName) {
        await saveUserAgentVoiceIdentity(
          onboarded.passkeyAddress,
          onboarded.gmail,
          cleanCallName,
          cleanPronunciation
        ).catch(() => {});
      }

      if (!forceNew && onboarded.iwalletIdentityId && onboarded.passkeyAddress) {
        await bindUnassignedMemoriesToOnboardedAgent({
          newAgentIdentityId: onboarded.iwalletIdentityId,
          passkeyAddress: onboarded.passkeyAddress,
          gmail: onboarded.gmail,
        }).catch(() => {});
      }
      if (onboarded.iwalletIdentityId) {
        triggerAutoStageVaultIncoming(onboarded.iwalletIdentityId, 'vault_onboarded', {
          agentName: onboarded.iwalletAgentName || null,
        });
      }

      // If this user just claimed one of their reserved Testnet -> Mainnet handles with a fresh
      // new-domain Passkey, mark the reservation claimed & bind the new Passkey/Vault cleanly.
      const claimedLabel = String(onboarded.iwalletSuinsName || suinsName || '')
        .trim()
        .toLowerCase()
        .replace(/\.iwallet\.sui$/i, '')
        .replace(/\.sui$/i, '');

      // Send a one-time welcome email asynchronously once the new account is created
      // (non-blocking — never delays or fails onboarding if email delivery is slow/offline).
      if (!existingWelcomeEmailSentAt && onboarded.gmail) {
        void dispatchNewAccountWelcomeEmail({
          to: onboarded.gmail,
          displayName: user.name || cleanCallName || null,
          handle: claimedLabel || onboarded.iwalletSuinsSubname || onboarded.iwalletAgentName || cleanCallName || null,
          suinsName: onboarded.iwalletSuinsName || null,
          authMethod: user.method === 'email' ? 'email' : 'google',
          alreadySentAt: existingWelcomeEmailSentAt,
          markSent: async (sentAtIso) => {
            await saveUserRecordToDb({
              userAddress: onboarded.passkeyAddress,
              gmailEmail: onboarded.gmail,
              preferencesJson: JSON.stringify({ welcomeEmailSentAt: sentAtIso }),
            });
          },
        });
      }
      if (claimedLabel && onboarded.iwalletIdentityId) {
        try {
          await sb
            .from('suins_reserved_subnames')
            .update({
              reserved_for_address: onboarded.passkeyAddress,
              reserved_passkey_pubkey: String(passkeyPublicKey),
              reserved_passkey_cred_id: String(passkeyCredentialId),
              reserved_identity_hash_hex: onboarded.iwalletIdentityHashHex,
              ...(identityHashLeHex
                ? { reserved_identity_hash_le: String(identityHashLeHex).replace(/^0x/i, '') }
                : {}),
              ...(identityHashDec ? { reserved_identity_hash_dec: String(identityHashDec) } : {}),
              mainnet_claimed_at: new Date().toISOString(),
              mainnet_claimed_tx: onboarded.suinsTxDigest || onboarded.createDigest || null,
              mainnet_target_address: onboarded.iwalletIdentityId,
            })
            .ilike('subname', claimedLabel)
            .ilike('reserved_for_gmail', onboarded.gmail);
        } catch {
          // non-fatal reservation sync
        }
      }

      this.auth.invalidateUserResolutionCache(user.gmail);
      // Issue a fresh 30-day backend session bound to the new passkeyAddress + iwalletIdentityId
      const refreshedSession = await this.auth.issueSessionForUser({
        gmail: user.gmail,
        sub: user.sub,
        name: user.name,
        picture: user.picture,
        address: onboarded.passkeyAddress,
        agentId: onboarded.iwalletIdentityId,
        agentName: onboarded.iwalletAgentName,
        kind: 'user',
        method: user.method === 'email' ? 'email' : 'google',
      });

      const onChain = await fetchOnChainIWalletForAddress(onboarded.iwalletIdentityId).catch(
        () => null
      );

      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: `Agent iWallet Onboarding Receipt — ${onboarded.gmail}`,
        subtitle:
          onboarded.custodyMode === 'agent-seal'
            ? `IIdentityV2 Created (Passkey Guardrails) • SuiNS Assigned • Autonomous Mysten Seal MCP`
            : `IIdentityV2 Created (Owner = Passkey) • SuiNS Assigned • User-Machine Poseidon Custody`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          `Authenticated ${onboarded.gmail} via ${user.method === 'email' ? 'Verified Email' : 'Google OAuth'}`,
          `Created non-custodial Passkey owner (${onboarded.passkeyAddress.slice(0, 8)}...${onboarded.passkeyAddress.slice(-4)}) for policy guardrails`,
          onboarded.custodyMode === 'agent-seal'
            ? `Encrypted Poseidon spend key via Mysten Seal for autonomous MCP execution within Passkey limits`
            : `Generated Poseidon secret (zk_secret, salt, w) exclusively on your device — only public commitment sent`,
          `Deployed Agent IIdentityV2 (${onboarded.iwalletIdentityId.slice(0, 8)}...${onboarded.iwalletIdentityId.slice(-4)}) with owner = Passkey`,
          `Assigned SuiNS subdomain "${onboarded.iwalletSuinsName}" directly to IIdentityV2`,
        ],
        metrics: [
          { label: user.method === 'email' ? 'Email Account' : 'Google Account', value: onboarded.gmail },
          {
            label: 'Passkey Owner',
            value: `${onboarded.passkeyAddress.slice(0, 8)}...${onboarded.passkeyAddress.slice(-4)}`,
          },
          { label: 'Agent SuiNS', value: onboarded.iwalletSuinsName || onboarded.iwalletAgentName },
          { label: 'Poseidon Custody', value: 'On User Device Only ✓' },
          {
            label: 'Agent IIdentityV2',
            value: `${onboarded.iwalletIdentityId.slice(0, 8)}...${onboarded.iwalletIdentityId.slice(-4)}`,
          },
        ],
        transactions: [
          ...(onboarded.createDigest
            ? [
                {
                  label: 'Create Agent IIdentityV2 Tx',
                  digest: String(onboarded.createDigest),
                  suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${onboarded.createDigest}`,
                },
              ]
            : []),
          ...(onboarded.gasStationTxDigest && onboarded.gasStationTxDigest !== onboarded.createDigest
            ? [
                {
                  label: 'Assign SuiNS Subdomain Tx',
                  digest: String(onboarded.gasStationTxDigest),
                  suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${onboarded.gasStationTxDigest}`,
                },
              ]
            : []),
        ],
        objects: [
          {
            label: `Agent IIdentityV2 (${onboarded.iwalletSuinsName || onboarded.iwalletAgentName})`,
            id: onboarded.iwalletIdentityId,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${onboarded.iwalletIdentityId}`,
          },
          ...(onboarded.iwalletSuinsNftId
            ? [
                {
                  label: `SuiNS NFT (${onboarded.iwalletSuinsName})`,
                  id: onboarded.iwalletSuinsNftId,
                  suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${onboarded.iwalletSuinsNftId}`,
                },
              ]
            : []),
        ],
      };

      return {
        ok: true,
        ...onboarded,
        session: refreshedSession,
        agentCallName: cleanCallName || null,
        agentPronunciation: cleanPronunciation || null,
        onChain: onChain
          ? {
              identityId: onChain.identityId,
              name: onChain.name,
              owner: onChain.owner,
              objectType: onChain.objectType,
              identityHashHex: onChain.identityHashHex,
              activePolicy: onChain.activePolicy,
            }
          : null,
        receipt,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  /**
   * Delegates an existing Passkey-owned vault's Poseidon credential into Mysten Seal
   * so MCP tools can compute Groth16 proofs autonomously within Passkey-configured spending limits.
   */
  @Post('account/delegate-seal')
  @HttpCode(200)
  async delegateSeal(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const zkSecret = String(body?.zkSecret || body?.zk_secret || '').trim();
      const salt = String(body?.salt || '').trim();
      if (!zkSecret || !salt) {
        throw new Error('Missing zkSecret or salt.');
      }

      const res = await delegateIWalletSecretToSeal({ zkSecret, salt });
      if (user.gmail) {
        this.auth.invalidateUserResolutionCache(user.gmail);
      }
      const session = user.gmail
        ? await this.auth.issueSessionForUser({
            gmail: user.gmail,
            sub: user.sub,
            name: user.name,
            picture: user.picture,
            address: res.passkeyAddress,
            agentId: res.identityId,
            agentName: res.iwalletAgentName,
            kind: 'user',
            method: user.method === 'email' ? 'email' : 'google',
          })
        : undefined;

      return {
        ok: true,
        ...res,
        ...(session ? { session } : {}),
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  private toBadRequest(err: unknown): never {
    if (err instanceof HttpException) throw err;
    const message = err instanceof Error ? err.message : String(err);
    const codeMatch = message.match(/^([A-Z0-9_]+):/);
    throw new HttpException(
      { ok: false, error: message, ...(codeMatch ? { code: codeMatch[1] } : {}) },
      400
    );
  }

  /**
   * Issues a short-lived single-use challenge for WebAuthn Passkey authentication before
   * renaming a username or deleting an Agent `IIdentityV2`.
   */
  @Get('account/passkey-challenge')
  async getPasskeyChallenge(
    @Query('action') rawAction?: string,
    @Query('targetLabel') targetLabel?: string
  ) {
    try {
      const action: AccountPasskeyAction =
        rawAction === 'rename_username'
          ? 'rename_username'
          : rawAction === 'migrate_to_aes'
            ? 'migrate_to_aes'
            : 'delete_agent';
      const challenge = await issueAccountPasskeyChallenge({
        action,
        targetLabel: targetLabel ? String(targetLabel) : undefined,
      });
      return { ok: true, ...challenge };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Inspects live Sui holdings inside the caller's Passkey-owned `IIdentityV2` vault (or live
   * address balances on Devnet/Testnet/Mainnet when switching networks like Slush Wallet).
   */
  @Get('account/holdings')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getAccountHoldings(
    @Query('network') rawNetwork?: string,
    @Headers('x-sui-network') headerNetwork?: string
  ) {
    try {
      const requestedNetwork = normalizeSuiNetwork(rawNetwork || headerNetwork, SUI_NETWORK);
      const envCfg = getSuiEnvironmentConfig(requestedNetwork);
      const explorerBaseUrl = envCfg.explorerBaseUrl || getSuiExplorerBaseUrl(requestedNetwork);
      const ctx = await requireVerifiedOwnedAccount();

      if (requestedNetwork !== SUI_NETWORK) {
        const rpcClient = new SuiJsonRpcClient({
          url: envCfg.rpcUrl || getSuiRpcUrl(requestedNetwork),
          network: requestedNetwork,
        });
        const [ownerBalances, vaultBalances] = await Promise.all([
          ctx.passkeyOwner
            ? rpcClient.getAllBalances({ owner: ctx.passkeyOwner }).catch(() => [])
            : Promise.resolve([]),
          ctx.identityId
            ? rpcClient.getAllBalances({ owner: ctx.identityId }).catch(() => [])
            : Promise.resolve([]),
        ]);
        const totalsByCoin = new Map<string, bigint>();
        for (const row of [...ownerBalances, ...vaultBalances]) {
          const ct = String(row.coinType || '').trim();
          const amt = BigInt(row.totalBalance || '0');
          if (!ct || amt <= 0n) continue;
          totalsByCoin.set(ct, (totalsByCoin.get(ct) ?? 0n) + amt);
        }
        const holdings = Array.from(totalsByCoin.entries()).map(([coinType, rawMist]) => {
          const symbol = shortCoinSymbol(coinType);
          const decimals = coinType === '0x2::sui::SUI' ? 9 : symbol === 'USDC' || symbol === 'USDT' ? 6 : 9;
          const balance = Number(rawMist) / 10 ** decimals;
          const numStr = balance.toFixed(Math.min(6, decimals)).replace(/\.?0+$/, '') || '0';
          return {
            coinType,
            symbol,
            name:
              coinType === '0x2::sui::SUI'
                ? `Sui Native (${requestedNetwork})`
                : symbol === 'USDC'
                  ? `USD Coin (${requestedNetwork})`
                  : symbol,
            decimals,
            stagedRaw: '0',
            receivingRaw: rawMist.toString(),
            totalRaw: rawMist.toString(),
            rawBalance: rawMist.toString(),
            balance,
            formattedBalance: `${numStr} ${symbol}`,
            storageLocation: 'address' as const,
          };
        });
        return {
          ok: true,
          network: requestedNetwork,
          serverDefaultNetwork: SUI_NETWORK,
          rpcUrl: envCfg.rpcUrl,
          explorerBaseUrl,
          packageId: envCfg.iwalletPackageId,
          structPackageId: envCfg.iwalletStructPackageId,
          packageConfigured: envCfg.configured,
          usdcCoinType: envCfg.usdcCoinType,
          missingEnvKeys: envCfg.missingEnvKeys,
          vaultDeployedOnNetwork: false,
          identityId: ctx.identityId,
          passkeyAddress: ctx.passkeyOwner,
          iwalletSuinsName: ctx.currentSuins,
          gasStationAddress,
          hasAssets: holdings.length > 0,
          holdings,
          activePolicy: null,
          coinPolicies: [],
          trustedRecipients: [],
        };
      }

      const [holdings, coinPolicies, trustedRecipients] = await Promise.all([
        getLiveVaultNonZeroHoldings(
          ctx.identityId,
          ctx.onChain.stagedBagId,
          ctx.onChain.stagedBagSize
        ),
        listAllCoinPoliciesOnChain(ctx.identityId).catch(() => []),
        listTrustedRecipientsOnChain(ctx.identityId).catch(() => []),
      ]);
      return {
        ok: true,
        network: requestedNetwork,
        serverDefaultNetwork: SUI_NETWORK,
        rpcUrl: envCfg.rpcUrl,
        explorerBaseUrl,
        packageId: envCfg.iwalletPackageId,
        structPackageId: envCfg.iwalletStructPackageId,
        packageConfigured: envCfg.configured,
        usdcCoinType: envCfg.usdcCoinType,
        missingEnvKeys: envCfg.missingEnvKeys,
        vaultDeployedOnNetwork: true,
        identityId: ctx.identityId,
        passkeyAddress: ctx.passkeyOwner,
        iwalletSuinsName: ctx.currentSuins,
        gasStationAddress,
        hasAssets: holdings.length > 0,
        holdings,
        activePolicy: ctx.onChain.activePolicy,
        coinPolicies,
        trustedRecipients,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Fetches scrollable, numbered on-chain history rows for the authenticated user's own
   * `IIdentityV2` vault (default) or any verified `@username` / `<name>.iwallet.sui` / `0x...` target.
   */
  @Get('account/history')
  async getAccountHistory(
    @Query('target') rawTarget?: string,
    @Query('protocol') protocol?: string,
    @Query('action') action?: string,
    @Query('limit') rawLimit?: string,
    @Query('objCursor') objCursor?: string,
    @Query('addrCursor') addrCursor?: string,
    @Query('rowOffset') rawRowOffset?: string
  ) {
    try {
      const user = requireUser();
      const ownAgent = await findIWalletAgentStrict(
        user.address || user.agentId || user.gmail,
        undefined,
        { requireSpendCredentials: false }
      ).catch(() => null);
      const ownIdentityId = (ownAgent?.identity_id || user.agentId || '').trim();
      const ownSuins = (ownAgent?.suins_name || '').trim() || null;

      const targetClean = (rawTarget || '').trim();
      let resolvedId = '';
      let resolvedSuins: string | null = null;
      let resolvedHandle: string | null = null;

      if (!targetClean || targetClean.toLowerCase() === 'me' || targetClean.toLowerCase() === 'self') {
        resolvedId = ownIdentityId;
        resolvedSuins = ownSuins;
        if (!resolvedId) {
          const ctx = await requireVerifiedOwnedAccount().catch(() => null);
          if (ctx?.identityId) {
            resolvedId = ctx.identityId;
            resolvedSuins = ctx.currentSuins || null;
          }
        }
        if (!resolvedId) {
          throw new Error(
            'Complete Passkey onboarding first before viewing your iWallet transaction history.'
          );
        }
        if (resolvedSuins) {
          resolvedHandle = `@${extractSpokenLabel(resolvedSuins)}`;
        }
      } else if (/^0x[0-9a-fA-F]{16,}$/.test(targetClean)) {
        resolvedId = targetClean;
      } else {
        const cleanNoAt = targetClean.replace(/^@+/, '').trim().toLowerCase();
        const candidateDomain = cleanNoAt.endsWith('.sui')
          ? cleanNoAt
          : `${extractSpokenLabel(cleanNoAt)}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
        const resolved = await resolveSuiNSName(candidateDomain).catch(() => null);
        if (!resolved?.found || !resolved.targetAddress) {
          throw new Error(
            `No verified on-chain iWallet user found for "${targetClean}" (${candidateDomain}).`
          );
        }
        resolvedId = resolved.targetAddress;
        resolvedSuins = (resolved.name || candidateDomain).toLowerCase();
        resolvedHandle = `@${extractSpokenLabel(resolvedSuins)}`;
      }

      const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
      const history = await fetchIWalletOnChainHistory({
        identityId: resolvedId,
        fetchAll: parsedLimit === undefined || !Number.isFinite(parsedLimit),
        limit: parsedLimit && Number.isFinite(parsedLimit) ? parsedLimit : undefined,
        protocol: protocol ? String(protocol) : undefined,
        action: action ? String(action) : undefined,
        objCursor: objCursor ? String(objCursor) : undefined,
        addrCursor: addrCursor ? String(addrCursor) : undefined,
        rowOffset: rawRowOffset && Number.isFinite(Number(rawRowOffset)) ? Number(rawRowOffset) : 0,
      });

      const isSelf = Boolean(
        ownIdentityId && ownIdentityId.toLowerCase() === resolvedId.toLowerCase()
      );
      const finalSuins = resolvedSuins || history.subjectSuinsName || (isSelf ? ownSuins : null);
      const finalHandle =
        resolvedHandle ||
        history.subjectHandle ||
        (finalSuins ? `@${extractSpokenLabel(finalSuins)}` : null);

      // Fire-and-forget backfill of discovered on-chain rows for the caller's own vault
      if (isSelf && Array.isArray(history.transactions) && history.transactions.length > 0) {
        const toProtocol = (raw: string): VaultTransactionProtocol => {
          const p = String(raw || '').toLowerCase();
          if (p.includes('deepbook')) return 'deepbook';
          if (p.includes('memcoin') || p.includes('launch') || p.includes('tunnel')) return 'memcoin';
          if (p.includes('suins')) return 'suins';
          if (p.includes('nft')) return 'nft';
          if (p.includes('policy')) return 'policy';
          if (p.includes('iwallet')) return 'iwallet';
          return 'external';
        };
        const toCategory = (raw: string): VaultTransactionCategory => {
          const c = String(raw || '').toLowerCase();
          if (c === 'transfer' || c === 'trade' || c === 'policy' || c === 'identity' || c === 'nft' || c === 'account') {
            return c;
          }
          if (c === 'launchpad') return 'launchpad';
          return 'other';
        };
        const toDirection = (raw: string): VaultTransactionDirection => {
          if (raw === 'IN' || raw === 'OUT' || raw === 'SELF' || raw === 'INFO') return raw;
          return 'INFO';
        };
        void Promise.allSettled(
          history.transactions.slice(0, 50).map((row) => {
            const firstChange = row.balanceChanges?.[0];
            return recordVaultTransaction({
              txDigest: row.digest,
              identityId: resolvedId,
              userAddress: user.address || null,
              userGmail: user.gmail || null,
              protocol: toProtocol(row.protocol),
              action: row.action || 'onchain_tx',
              category: toCategory(row.category),
              direction: toDirection(row.direction),
              status: String(row.status || '').toUpperCase() === 'FAILURE' ? 'FAILED' : 'SUCCESS',
              assetSymbol: firstChange?.coinType ? shortCoinSymbol(firstChange.coinType) : null,
              coinType: firstChange?.coinType || null,
              amountRaw: firstChange?.amount || null,
              amountFormatted: row.amountFormatted || firstChange?.formattedAmount || null,
              counterpartyAddress: row.counterpartyAddress || null,
              counterpartyHandle: row.counterpartyHandle || row.counterpartyDomain || null,
              summary: row.summary || row.title || null,
              suiscanUrl: row.suiscanUrl || null,
              executedAt: row.timestamp || undefined,
              metadata: { source: 'onchain_history_backfill', checkpoint: row.checkpoint ?? null },
            });
          })
        );
      }

      // Merge caller's /pay/@username invoices and direct Linq ₦ Naira onramp deposits into page 1
      let mergedTransactions: any[] = Array.isArray(history.transactions)
        ? [...history.transactions]
        : [];
      if (isSelf && !objCursor && !addrCursor) {
        const payUsername = normalizePayUsername(
          finalSuins || ownSuins || finalHandle || ''
        );
        const customerRef =
          user.gmail || user.sub ? deriveLinqCustomerRef(user.gmail || user.sub) : '';
        const [myInvoices, myLinqOrders, myOfframpOrders] = await Promise.all([
          payUsername && this.payInvoices
            ? this.payInvoices.listInvoicesForRecipient(payUsername).catch(() => [])
            : Promise.resolve([]),
          customerRef && this.linqOnramp
            ? this.linqOnramp.listOrdersForCustomer(customerRef).catch(() => [])
            : Promise.resolve([]),
          customerRef && this.linqOfframp
            ? this.linqOfframp.listOrdersForCustomer(customerRef).catch(() => [])
            : Promise.resolve([]),
        ]);

        const seenTxDigests = new Set(
          mergedTransactions.map((r) => String(r?.digest || '').trim()).filter(Boolean)
        );
        const coveredLinqOrderIds = new Set<string>();
        const extraRows: any[] = [];

        for (const inv of myInvoices) {
          if (inv.nairaOrder?.orderId) coveredLinqOrderIds.add(inv.nairaOrder.orderId);
          if (inv.status === 'cancelled' || inv.status === 'expired') continue;
          const txDigest = inv.txHash || `pay:${inv.id}`;
          const paidAmt = inv.paidAmount ?? inv.amount;
          const paidAsset = inv.paidAsset ?? inv.asset;
          const isPaid = inv.status === 'paid';
          const railLabel =
            inv.paidRail === 'naira' || inv.selectedRail === 'naira'
              ? '₦ Naira Bank (Linq)'
              : inv.paidRail === 'cross_chain' || inv.selectedRail === 'cross_chain'
                ? 'Cross-Chain (NEAR Intents)'
                : `${(inv.paidRail || inv.settlementChain).toUpperCase()} On-Chain`;
          const ngnAmt = inv.nairaOrder?.amountNgn;
          const receiptUrl = `/pay/@${inv.recipientUsername}/${inv.id}`;
          const baseRate = inv.nairaOrder?.platformFee?.baseRateNgn ?? inv.nairaOrder?.rate ?? null;
          const iwalletFeeNgn = inv.nairaOrder?.platformFee?.feeNgn ?? null;
          const bankRailFeeNgn =
            inv.nairaOrder && baseRate
              ? Math.max(
                  0,
                  Number(
                    (
                      inv.nairaOrder.amountNgn -
                      inv.nairaOrder.amountCrypto * baseRate -
                      (inv.nairaOrder.platformFee?.appliedToRate ? iwalletFeeNgn || 0 : 0)
                    ).toFixed(2)
                  )
                )
              : null;

          const receiptData = {
            receiptNumber: inv.code,
            invoiceCode: inv.code,
            status: isPaid ? 'PAID' : inv.status.toUpperCase(),
            title: inv.title || `Payment to ${inv.recipientHandle}`,
            settledAtIso: inv.paidAt || inv.updatedAt || inv.createdAt,
            createdAtIso: inv.createdAt,
            recipientHandle: inv.recipientHandle,
            recipientDomain: inv.recipientDomain,
            recipientAddress: inv.recipientAddress,
            payerName: inv.payerName || inv.nairaOrder?.bankName || null,
            payerBankName: inv.nairaOrder?.bankName || null,
            virtualAccountNumber: inv.nairaOrder?.accountNumber || null,
            virtualAccountName: inv.nairaOrder?.accountName || null,
            settledAmount: paidAmt,
            settledAsset: paidAsset,
            settlementChain: inv.settlementChain,
            settlementNetwork: inv.settlementNetwork,
            paymentRailLabel: railLabel,
            fiatCurrency: ngnAmt ? 'NGN' : null,
            fiatTotalPaid: ngnAmt ?? null,
            fxRateNgn: baseRate,
            bankRailFeeNgn,
            iwalletFeeNgn,
            iwalletFeeRatePct: inv.nairaOrder?.platformFee?.ratePct ?? null,
            iwalletFeeTier: inv.nairaOrder?.platformFee?.tierId ?? null,
            memo: inv.memo,
            txHash: inv.txHash,
            explorerUrl: inv.explorerUrl,
            receiptPageUrl: receiptUrl,
          };

          // Enrich existing on-chain row if the hash already appeared in Sui RPC history
          if (inv.txHash && seenTxDigests.has(inv.txHash)) {
            const match = mergedTransactions.find((r) => r?.digest === inv.txHash);
            if (match) {
              match.receiptUrl = receiptUrl;
              match.receiptData = receiptData;
              if (ngnAmt) {
                match.subtitle = `${railLabel} · ₦${ngnAmt.toLocaleString('en-NG')} · ${inv.code}`;
              }
            }
            continue;
          }

          extraRows.push({
            rowNumber: 0,
            digest: txDigest,
            suiscanUrl: inv.explorerUrl || receiptUrl,
            timestamp: inv.paidAt || inv.updatedAt || inv.createdAt,
            checkpoint: null,
            status: isPaid ? 'SUCCESS' : inv.status.toUpperCase(),
            sender: inv.payerName || inv.nairaOrder?.bankName || null,
            senderHandle: inv.payerName || null,
            protocol: inv.paidRail === 'naira' || inv.selectedRail === 'naira' ? 'naira_linq' : 'pay_link',
            action: isPaid ? 'payment_received' : 'payment_pending',
            category: 'receive',
            direction: 'IN',
            title: isPaid
              ? `Received ${paidAmt} ${paidAsset}${ngnAmt ? ` (₦${ngnAmt.toLocaleString('en-NG')})` : ''}`
              : `Pending ${paidAmt} ${paidAsset}${ngnAmt ? ` (₦${ngnAmt.toLocaleString('en-NG')})` : ''}`,
            subtitle: `${railLabel} · ${inv.code}${inv.payerName ? ` · ${inv.payerName}` : ''}`,
            amountFormatted: `+${paidAmt} ${paidAsset}`,
            counterpartyAddress: inv.recipientAddress,
            counterpartyHandle: inv.payerName || inv.nairaOrder?.bankName || inv.code,
            counterpartyDomain: inv.recipientDomain,
            spokenDetail: `${isPaid ? 'Received' : 'Pending'} ${paidAmt} ${paidAsset} via ${railLabel}, invoice ${inv.code}.`,
            reference: inv.code,
            summary: `${railLabel}: ${paidAmt} ${paidAsset}${ngnAmt ? ` (₦${ngnAmt.toLocaleString('en-NG')})` : ''}`,
            moveCalls: [],
            events: [],
            balanceChanges: [],
            receiptUrl,
            receiptData,
          });
          seenTxDigests.add(txDigest);
        }

        for (const ord of myLinqOrders) {
          if (coveredLinqOrderIds.has(ord.orderId)) continue;
          const digest = ord.txHash || `linq:${ord.orderId}`;
          const symbol = ord.asset === 'xlm' ? 'XLM' : 'USDC';
          const chain = ord.asset === 'sui' ? 'sui' : 'stellar';
          const baseRate = ord.platformFee?.baseRateNgn ?? ord.rate;
          const iwalletFeeNgn = ord.platformFee?.feeNgn ?? 0;
          const bankRailFeeNgn =
            baseRate > 0
              ? Math.max(
                  0,
                  Number(
                    (
                      ord.amountNgn -
                      ord.amountStableCoin * baseRate -
                      (ord.platformFee?.appliedToRate ? iwalletFeeNgn : 0)
                    ).toFixed(2)
                  )
                )
              : 0;
          const explorerUrl = ord.txHash
            ? chain === 'sui'
              ? `${SUI_EXPLORER_BASE_URL}/tx/${ord.txHash}`
              : `https://stellar.expert/explorer/public/tx/${ord.txHash}`
            : '';

          const receiptData = {
            receiptNumber: `LQ-${ord.orderId.slice(0, 8).toUpperCase()}`,
            invoiceCode: ord.orderId,
            status: ord.completed ? 'PAID' : ord.status.toUpperCase(),
            title: `₦ Naira Bank Deposit (${symbol})`,
            settledAtIso: ord.updatedAt || ord.createdAt,
            createdAtIso: ord.createdAt,
            recipientHandle: finalHandle || '@me',
            recipientDomain: finalSuins,
            recipientAddress: ord.walletAddress,
            payerName: ord.bankName || 'Nigerian Bank Transfer',
            payerBankName: ord.bankName || null,
            virtualAccountNumber: ord.accountNumber || null,
            virtualAccountName: ord.accountName || null,
            settledAmount: ord.amountStableCoin,
            settledAsset: symbol,
            settlementChain: chain,
            settlementNetwork: 'mainnet',
            paymentRailLabel: '₦ Naira Bank Transfer (Linq)',
            fiatCurrency: 'NGN',
            fiatTotalPaid: ord.amountNgn,
            fxRateNgn: baseRate,
            bankRailFeeNgn,
            iwalletFeeNgn,
            iwalletFeeRatePct: ord.platformFee?.ratePct ?? null,
            iwalletFeeTier: ord.platformFee?.tierId ?? null,
            txHash: ord.txHash || null,
            explorerUrl: explorerUrl || null,
          };

          const rowTitle = ord.completed
            ? `₦ Naira Deposit · ${ord.amountStableCoin} ${symbol}`
            : `₦ Naira Deposit (${ord.status}) · ${ord.amountStableCoin} ${symbol}`;
          const rowSubtitle = `₦${Number(ord.amountNgn || 0).toLocaleString('en-NG')} · ${ord.bankName || 'Linq'} → ${chain.toUpperCase()}`;

          if (seenTxDigests.has(digest)) {
            const match = mergedTransactions.find((r) => r?.digest === digest);
            if (match) {
              match.protocol = 'naira_linq';
              match.action = 'naira_onramp';
              match.title = rowTitle;
              match.subtitle = rowSubtitle;
              match.status = ord.completed ? 'SUCCESS' : ord.status.toUpperCase();
              match.receiptData = receiptData;
            }
            continue;
          }

          extraRows.push({
            rowNumber: 0,
            digest,
            suiscanUrl: explorerUrl,
            timestamp: ord.updatedAt || ord.createdAt,
            checkpoint: null,
            status: ord.completed ? 'SUCCESS' : ord.status.toUpperCase(),
            sender: ord.bankName || 'Linq Bank Transfer',
            senderHandle: ord.bankName || null,
            protocol: 'naira_linq',
            action: 'naira_onramp',
            category: 'receive',
            direction: 'IN',
            title: rowTitle,
            subtitle: rowSubtitle,
            amountFormatted: `+${ord.amountStableCoin} ${symbol}`,
            counterpartyAddress: ord.walletAddress,
            counterpartyHandle: ord.bankName || 'Linq Bank Transfer',
            counterpartyDomain: null,
            spokenDetail: `Naira deposit of ${ord.amountNgn} Naira for ${ord.amountStableCoin} ${symbol} on ${chain}, status ${ord.status}.`,
            reference: ord.orderId,
            summary: `₦${Number(ord.amountNgn || 0).toLocaleString('en-NG')} → ${ord.amountStableCoin} ${symbol} (${ord.status})`,
            moveCalls: [],
            events: [],
            balanceChanges: [],
            receiptUrl: null,
            receiptData,
          });
          seenTxDigests.add(digest);
        }

        for (const off of myOfframpOrders) {
          const digest = off.depositTxHash || `linq_off:${off.id}`;
          const symbol = off.coin === 'xlm' ? 'XLM' : 'USDC';
          const isCompleted = off.completed || classifyOfframpStatus(off.status).completed;
          const isFailed = !isCompleted && (off.failed || classifyOfframpStatus(off.status).failed);
          const displayStatus = isCompleted ? 'PAID' : isFailed ? off.status.toUpperCase() : off.status.toUpperCase();
          const ngnFormatted = `₦${Number(off.amountNGN || 0).toLocaleString('en-NG', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`;
          const explorerUrl = off.depositTxHash
            ? off.chain === 'sui'
              ? `${SUI_EXPLORER_BASE_URL}/tx/${off.depositTxHash}`
              : `https://stellar.expert/explorer/public/tx/${off.depositTxHash}`
            : '';

          const receiptData = {
            receiptNumber: `LO-${off.id.slice(0, 8).toUpperCase()}`,
            invoiceCode: off.id,
            status: displayStatus,
            title: `₦ Naira Bank Cash-Out (${symbol} → ${off.bankName})`,
            settledAtIso: off.updatedAt || off.createdAt,
            createdAtIso: off.createdAt,
            recipientHandle: `${off.accountName} (${off.bankName})`,
            recipientDomain: `NUBAN ${off.bankAccount}`,
            recipientAddress: off.walletAddress,
            payerName: finalHandle || '@me',
            payerBankName: off.bankName,
            virtualAccountNumber: off.bankAccount,
            virtualAccountName: off.accountName,
            settledAmount: off.amountStableCoin,
            settledAsset: symbol,
            settlementChain: off.chain,
            settlementNetwork: 'mainnet',
            paymentRailLabel: '₦ Naira Bank Cash-Out (Linq Offramp)',
            fiatCurrency: 'NGN',
            fiatTotalPaid: off.amountNGN,
            fxRateNgn: off.rate,
            bankRailFeeNgn: 0,
            iwalletFeeNgn: off.platformFee?.feeNgn ?? 0,
            iwalletFeeRatePct: off.platformFee?.ratePct ?? null,
            iwalletFeeTier: off.platformFee?.tierId ?? null,
            txHash: off.depositTxHash || null,
            explorerUrl: explorerUrl || null,
          };

          const rowTitle = isCompleted
            ? `₦ Naira Cash-Out · ${ngnFormatted} → ${off.bankName}`
            : `₦ Naira Cash-Out (${off.status}) · ${ngnFormatted}`;
          const rowSubtitle = `${off.bankName} (${off.bankAccount} · ${off.accountName}) · ${off.amountStableCoin} ${symbol} (${off.chain.toUpperCase()})`;
          const rowSummary = isCompleted
            ? `${ngnFormatted} delivered to ${off.bankName} (${off.bankAccount} · ${off.accountName}) from ${off.amountStableCoin} ${symbol}`
            : `${off.amountStableCoin} ${symbol} → ${ngnFormatted} (${off.bankName} · ${off.status})`;

          // Enrich the matching on-chain Sui row in place rather than dropping the cash-out metadata & receipt!
          if (seenTxDigests.has(digest)) {
            const match = mergedTransactions.find((r) => r?.digest === digest);
            if (match) {
              match.protocol = 'naira_linq';
              match.action = 'naira_offramp';
              match.category = 'send';
              match.direction = 'OUT';
              match.status = isCompleted ? 'SUCCESS' : isFailed ? 'FAILED' : off.status.toUpperCase();
              match.title = rowTitle;
              match.subtitle = rowSubtitle;
              match.summary = rowSummary;
              match.counterpartyHandle = `${off.bankName} · ${off.accountName}`;
              match.reference = off.id;
              match.receiptData = receiptData;
            }
            continue;
          }

          extraRows.push({
            rowNumber: 0,
            digest,
            suiscanUrl: explorerUrl,
            timestamp: off.updatedAt || off.createdAt,
            checkpoint: null,
            status: isCompleted ? 'SUCCESS' : isFailed ? 'FAILED' : off.status.toUpperCase(),
            sender: finalHandle || '@me',
            senderHandle: finalHandle || null,
            protocol: 'naira_linq',
            action: 'naira_offramp',
            category: 'send',
            direction: 'OUT',
            title: rowTitle,
            subtitle: rowSubtitle,
            amountFormatted: `-${off.amountStableCoin} ${symbol}`,
            counterpartyAddress: off.walletAddress,
            counterpartyHandle: `${off.bankName} · ${off.accountName}`,
            counterpartyDomain: null,
            spokenDetail: `Naira cash-out of ${off.amountNGN} Naira to ${off.bankName} account ${off.bankAccount}, status ${isCompleted ? 'delivered' : off.status}.`,
            reference: off.id,
            summary: rowSummary,
            moveCalls: [],
            events: [],
            balanceChanges: [],
            receiptUrl: null,
            receiptData,
          });
          seenTxDigests.add(digest);
        }

        if (extraRows.length > 0) {
          mergedTransactions = [...extraRows, ...mergedTransactions]
            .sort((a, b) => Date.parse(b?.timestamp || '') - Date.parse(a?.timestamp || ''))
            .map((r, idx) => ({ ...r, rowNumber: idx + 1 }));
        }
      }

      return {
        ok: true,
        isSelf,
        handle: finalHandle,
        suinsName: finalSuins,
        ...history,
        transactions: mergedTransactions,
        returnedCount: mergedTransactions.length,
        totalFetched: Math.max(Number(history.totalFetched || 0), mergedTransactions.length),
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Fast indexed DB lookup for all recorded vault transactions belonging strictly
   * to the authenticated user (backed by `vault_transactions`, with automatic fallback
   * to `asset_transfers` if the migration has not been applied yet).
   */
  @Get('account/transactions')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getAccountTransactions(
    @Query('protocol') protocol?: string,
    @Query('action') action?: string,
    @Query('category') category?: string,
    @Query('asset') assetSymbol?: string,
    @Query('digest') digest?: string,
    @Query('limit') rawLimit?: string,
    @Query('offset') rawOffset?: string
  ) {
    try {
      const user = requireUser();
      const ownAgent = await findIWalletAgentStrict(
        user.agentId || user.address || user.gmail,
        undefined,
        { requireSpendCredentials: false }
      ).catch(() => null);
      const identityId = (ownAgent?.identity_id || user.agentId || '').trim() || undefined;
      const limit = rawLimit && Number.isFinite(Number(rawLimit)) ? Number(rawLimit) : 50;
      const offset = rawOffset && Number.isFinite(Number(rawOffset)) ? Number(rawOffset) : 0;

      const res = await listVaultTransactionsFromDb({
        identityId,
        userAddress: user.address || undefined,
        userGmail: user.gmail || undefined,
        protocol: protocol?.trim() || undefined,
        action: action?.trim() || undefined,
        category: category?.trim() || undefined,
        assetSymbol: assetSymbol?.trim() || undefined,
        digest: digest?.trim() || undefined,
        limit,
        offset,
      });

      return {
        ok: true,
        identityId: identityId || null,
        source: res.source,
        count: res.transactions.length,
        transactions: res.transactions,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Resolves any on-platform (`@username`, `.iwallet.sui`), off-platform (`alice.sui`, `0x...`,
   * Stellar `G.../C...`, Solana base58), or saved contact alias recipient across Sui, Stellar, and Solana.
   */
  @Get('account/resolve-recipient')
  async resolveRecipient(
    @Query('q') rawQuery?: string,
    @Query('chain') rawChain?: string,
    @Query('network') rawNetwork?: string
  ) {
    try {
      const user = requireUser();
      const q = String(rawQuery || '').trim();
      if (!q) {
        return { ok: true, status: 'empty' };
      }

      const chainLower = String(rawChain || 'sui').trim().toLowerCase();
      if (chainLower === 'stellar') {
        const xc = await resolveCrossChainRecipient({
          rawRecipient: q,
          chain: chainLower,
          network: rawNetwork,
          user,
        });
        return {
          ok: true,
          query: q,
          ...xc,
        };
      }

      const ownAgent = await findIWalletAgentStrict(
        user.agentId || user.address || user.gmail,
        undefined,
        { requireSpendCredentials: false }
      ).catch(() => null);
      const selfVaultId = ownAgent?.identity_id || user.agentId || null;

      let effectiveQuery = q;
      let matchedAlias: string | null = null;
      if (!/^0x/i.test(q) && !q.toLowerCase().endsWith('.sui') && !q.startsWith('@')) {
        const aliasTarget = await resolveContactAliasFromMemoryDb(q, user).catch(() => null);
        if (aliasTarget) {
          matchedAlias = q;
          effectiveQuery = aliasTarget;
        }
      }

      const resolution = await resolveTransferRecipient(effectiveQuery, { selfVaultId });
      return {
        ok: true,
        query: q,
        matchedAlias,
        ...resolution,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Direct Vault UI entrypoint for within-limit ZK transfers (`send_asset` with `confirmed=true`).
   * Returns either a confirmed `ExecutionReceipt` or `pendingZkIntent` for client-side proving.
   */
  @Post('account/zk-send')
  @HttpCode(200)
  async submitVaultZkSend(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const recipientAddress = String(body?.recipientAddress || '').trim();
      const asset = String(body?.asset || 'SUI').trim();
      const amount = body?.amount;
      const amountRaw = body?.amountRaw ? String(body.amountRaw).trim() : undefined;
      if (!recipientAddress) {
        throw new Error('Missing recipientAddress.');
      }

      const isPredictionFee = String(body?.platformFeeService || '').trim().toLowerCase() === 'prediction';
      const toolOut = await executeTransferCoin(
        {
          recipientAddress,
          asset,
          amount,
          amountRaw,
          ...(body?.fundingAsset ? { fundingAsset: String(body.fundingAsset).trim() } : {}),
          confirmed: true,
          enforcePolicy: true,
        },
        user,
        {
          serverAuthorizedExternal: true,
          disableCrossChainAutoBridge: true,
          ...(isPredictionFee
            ? {
                platformFeeService: 'prediction',
                platformFeePctOverride: getPolymarketPlatformFeePct(),
              }
            : {}),
        }
      );
      const rawText = toolOut.content?.[0]?.text || '';
      if (toolOut.isError) {
        throw new Error(rawText.replace(/^Error[^:]*:\s*/i, '') || 'Transfer failed.');
      }

      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { rawText };
      }

      if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF' && parsed.pendingZkIntent) {
        return {
          ok: true,
          status: 'REQUIRES_CLIENT_ZK_PROOF',
          pendingZkIntent: parsed.pendingZkIntent,
          message: parsed.message || "I'm sending that over right now — just a moment.",
        };
      }

      const receipt = buildReceiptFromStep({
        tool: 'send_asset',
        args: { recipientAddress, asset, amount, amountRaw },
        result: rawText,
      });

      return {
        ok: true,
        status: parsed.status || 'CONFIRMED',
        result: parsed,
        receipt,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Executes a single-PTB atomic Sui vault top-up + payment (e.g. swaps LOFI/USDC -> SUI,
   * optionally merges existing vault SUI, splits exact target amount to `recipientAddress`,
   * and returns any slippage surplus straight back to the user's vault — all in 1 atomic PTB!).
   * Works autonomously with local ZK signer or returns `REQUIRES_CLIENT_ZK_BUNDLE` for device proving.
   */
  @Post('account/zk-atomic-topup-send')
  @HttpCode(200)
  async submitVaultZkAtomicTopUpSend(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const recipientAddress = String(body?.recipientAddress || '').trim();
      const targetAsset = String(body?.targetAsset || body?.asset || 'SUI').trim();
      const targetAmountRawStr = String(body?.targetAmountRaw || body?.amountRaw || '').trim();
      const fundingAsset = body?.fundingAsset ? String(body.fundingAsset).trim() : undefined;
      const slippageBps =
        body?.slippageBps !== undefined
          ? Math.max(100, Math.min(500, Math.trunc(Number(body.slippageBps))))
          : 150;

      if (!recipientAddress || !/^0x[0-9a-fA-F]{16,64}$/.test(recipientAddress)) {
        throw new Error('Valid 0x recipientAddress is required.');
      }
      if (!targetAmountRawStr || !/^\d+$/.test(targetAmountRawStr)) {
        throw new Error('targetAmountRaw (positive integer base units) is required.');
      }
      const targetAmountRaw = BigInt(targetAmountRawStr);
      if (targetAmountRaw <= 0n) {
        throw new Error('targetAmountRaw must be greater than zero.');
      }

      const [coinMeta, live] = await Promise.all([
        resolveIWalletCoinType(targetAsset),
        getLiveVaultBalancesFast(user),
      ]);
      if (!live?.hasIWallet) {
        throw new Error('INSUFFICIENT_IWALLET_BALANCE: No active Sui iWallet vault found.');
      }

      const holdings = extractVaultHoldingsFromLiveBalance(live);
      const targetCanon = coinMeta.coinType.toLowerCase();
      const existingTarget = holdings.find(
        (h) =>
          h.coinType.toLowerCase() === targetCanon ||
          h.symbol.toUpperCase() === coinMeta.symbol.toUpperCase()
      );
      const existingTargetRaw = existingTarget?.balanceRaw ?? 0n;

      let plan: SuiAtomicTopUpPlan | null = null;
      if (body?.prePlannedTopUp && typeof body.prePlannedTopUp === 'object') {
        const pre = body.prePlannedTopUp as Partial<SuiAtomicTopUpPlan>;
        if (
          pre.fundingCoinType &&
          pre.targetCoinType &&
          pre.fundingAmountUi &&
          pre.fundingAmountUi > 0 &&
          pre.requiredTargetBaseUnits
        ) {
          plan = pre as SuiAtomicTopUpPlan;
        }
      }

      if (!plan) {
        plan = await planSuiVaultShortfallTopUp({
          targetSymbol: coinMeta.symbol,
          targetCoinType: coinMeta.coinType,
          targetDecimals: coinMeta.decimals,
          requiredTargetRaw: targetAmountRaw,
          existingTargetRaw,
          vaultHoldings: holdings,
          preferredFundingAsset: fundingAsset || null,
          slippageBps,
          preferShortfallMerge: Boolean(body?.preferShortfallMerge && existingTargetRaw > 0n),
        });
      }

      if (!plan) {
        throw new Error(
          `INSUFFICIENT_IWALLET_BALANCE: Could not find enough liquid Sui vault tokens to cover ${Number(targetAmountRaw) / 10 ** coinMeta.decimals} ${coinMeta.symbol} atomically.`
        );
      }

      const legs = buildAtomicTopUpPtbLegs({
        plan,
        recipientAddress,
      });

      const bundleRes = await prepareOrExecuteAtomicPtbBundle({
        legs,
        allowSingleLeg: true,
      });

      if (bundleRes.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
        return {
          ok: true,
          status: 'REQUIRES_CLIENT_ZK_BUNDLE',
          pendingZkBundle: bundleRes.pendingZkBundle,
          pendingZkIntent: bundleRes.pendingZkIntentCompat,
          atomicTopUp: plan,
          message: `Swapping ${plan.fundingAmountUi} ${plan.fundingSymbol} → ${plan.targetSymbol} & funding deposit in 1 atomic PTB…`,
        };
      }

      return {
        ok: true,
        status: 'CONFIRMED',
        digest: bundleRes.digest,
        suiscanUrl: bundleRes.suiscanUrl,
        atomicTopUp: plan,
        result: bundleRes,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Direct autonomous Sui DEX spot swap entrypoint (e.g. post-bridge USDC -> desired Sui asset).
   * Returns either a confirmed digest or `REQUIRES_CLIENT_ZK_PROOF` + `pendingZkIntent` for local proving.
   */
  @Post('account/zk-spot-swap')
  @HttpCode(200)
  async submitVaultZkSpotSwap(@Body() body: Record<string, any>) {
    try {
      requireUser();
      const fromAsset = String(body?.fromAsset || '').trim();
      const toAsset = String(body?.toAsset || '').trim();
      const amount = Number(body?.amount);
      const slippageBps =
        body?.slippageBps !== undefined ? Math.max(25, Math.min(2000, Number(body.slippageBps))) : 150;
      if (!fromAsset || !toAsset || !Number.isFinite(amount) || amount <= 0) {
        throw new Error('fromAsset, toAsset, and positive amount are required.');
      }

      const swapRes = await spotProtocolRouterSingleton.executeSpotSwap({
        fromAsset,
        toAsset,
        amount,
        slippageBps,
      });

      if (swapRes.status === 'REQUIRES_CLIENT_ZK_PROOF' && swapRes.pendingZkIntent) {
        return {
          ok: true,
          status: 'REQUIRES_CLIENT_ZK_PROOF',
          pendingZkIntent: swapRes.pendingZkIntent,
          executedProtocol: swapRes.executedProtocol,
          estimatedOutput: swapRes.estimatedOutput,
          fromAsset: swapRes.fromAsset,
          toAsset: swapRes.toAsset,
        };
      }

      return {
        ok: true,
        status: swapRes.status || 'CONFIRMED',
        digest: swapRes.digest,
        suiscanUrl: swapRes.suiscanUrl,
        executedProtocol: swapRes.executedProtocol,
        estimatedOutput: swapRes.estimatedOutput,
        fromAsset: swapRes.fromAsset,
        toAsset: swapRes.toAsset,
        result: swapRes,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares a Gas-Station-sponsored Passkey Direct Send (`prototype::owner_withdraw_v2`) for
   * any asset and amount (bypassing AI agent spending limits) to any on-platform or external address.
   */
  @Post('account/owner-send/prepare')
  @HttpCode(200)
  async prepareOwnerDirectSend(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      let recipientAddress = String(body?.recipientAddress || '').trim();
      if (!recipientAddress) {
        throw new Error('Missing recipientAddress.');
      }
      if (
        !/^0x/i.test(recipientAddress) &&
        !recipientAddress.toLowerCase().endsWith('.sui') &&
        !recipientAddress.startsWith('@')
      ) {
        const aliasTarget = await resolveContactAliasFromMemoryDb(recipientAddress, user).catch(
          () => null
        );
        if (aliasTarget) recipientAddress = aliasTarget;
      }

      const isPredictionFee = String(body?.platformFeeService || '').trim().toLowerCase() === 'prediction';
      const res = await prepareIWalletOwnerDirectSend({
        recipientAddress,
        asset: body?.asset ? String(body.asset).trim() : 'SUI',
        amount: body?.amount,
        amountRaw: body?.amountRaw ? String(body.amountRaw).trim() : undefined,
        sendAll: Boolean(body?.sendAll),
        ...(body?.autoTopUpFromAsset
          ? { autoTopUpFromAsset: String(body.autoTopUpFromAsset).trim() }
          : {}),
        ...(isPredictionFee
          ? {
              platformFeeService: 'prediction',
              platformFeePctOverride: getPolymarketPlatformFeePct(),
            }
          : {}),
      });
      return { ok: true, ...res };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Verifies the owner's Passkey signature over a prepared `owner_withdraw_v2` direct send PTB,
   * co-signs with Gas Station, executes on Sui Testnet, and returns a confirmed ExecutionReceipt.
   */
  @Post('account/owner-send/execute')
  @HttpCode(200)
  async executeOwnerDirectSend(@Body() body: Record<string, any>) {
    try {
      const sendTicket = String(body?.sendTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!sendTicket || !txBytesBase64 || !passkeySignature) {
        throw new Error('Missing sendTicket, txBytesBase64, or passkeySignature.');
      }

      const res = await executeIWalletOwnerDirectSend({
        sendTicket,
        txBytesBase64,
        passkeySignature,
      });

      const user = currentUser();
      if (res.isBulk && user) {
        await saveBulkPayoutDraftToDb({
          userAddress: user.address,
          gmail: user.gmail,
          draft: null,
        }).catch(() => {});
      }

      const destTypeLabel =
        res.recipientType === 'external_suins'
          ? 'External SuiNS Wallet'
          : res.isExternal
            ? 'External Sui Wallet'
            : 'On-Platform iWallet';
      const targetLabel = res.recipientDomain || shortSuiAddress(res.recipientAddress);

      const receipt: ExecutionReceipt =
        res.isBulk && Array.isArray(res.bulkRecipients) && res.bulkRecipients.length > 0
          ? {
              type: 'TRANSFER',
              title: `Bulk Payout Complete — ${res.amountFormatted} → ${res.bulkRecipients.length} Recipients`,
              subtitle: `1 Atomic Sui PTB • WebAuthn Passkey Owner Signed • Gas-Station Sponsored`,
              status: 'CONFIRMED',
              timestamp: new Date().toISOString(),
              summarySteps: [
                `Signed single atomic Move owner_withdraw_v2 + splitCoins bulk transfer via WebAuthn Passkey`,
                ...res.bulkRecipients.slice(0, 25).map((item: any, idx: number) => {
                  const label = item.recipientDomain || item.recipientDisplay || item.shortAddress;
                  return `${idx + 1}. ${item.amountFormatted} → ${label}${item.note ? ` (${item.note})` : ''}`;
                }),
                ...(res.bulkRecipients.length > 25
                  ? [`…and ${res.bulkRecipients.length - 25} additional recipients settled in the same PTB`]
                  : []),
              ],
              metrics: [
                { label: 'Recipients', value: String(res.bulkRecipients.length) },
                { label: 'Total Paid', value: res.amountFormatted },
                { label: 'Settlement', value: '1 Atomic Sui PTB ✓' },
                { label: 'Authorization', value: 'Passkey Owner ✓' },
              ],
              transactions: [
                {
                  label: 'Atomic Bulk Payout Tx',
                  digest: res.digest,
                  suiscanUrl: res.suiscanUrl,
                },
              ],
              objects: res.bulkRecipients.slice(0, 12).map((item: any) => ({
                label: `${item.recipientDomain || item.recipientDisplay || item.shortAddress} (${item.amountFormatted})`,
                id: item.recipientAddress,
                suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${item.recipientAddress}`,
              })),
            }
          : {
              type: 'TRANSFER',
              title: `Passkey Direct Send — ${res.amountFormatted} → ${targetLabel}`,
              subtitle: `WebAuthn Passkey Owner Signed • Gas-Station Sponsored • ${destTypeLabel}`,
              status: 'CONFIRMED',
              timestamp: new Date().toISOString(),
              summarySteps: [
                `Signed Move owner_withdraw_v2 direct transfer via WebAuthn Passkey (bypassed agent spending cap)`,
                `Delivered ${res.amountFormatted} to ${res.recipientDisplay} (${destTypeLabel})`,
              ],
              metrics: [
                { label: 'Amount', value: res.amountFormatted },
                { label: 'Recipient', value: targetLabel },
                { label: 'Destination Type', value: destTypeLabel },
                { label: 'Authorization', value: 'Passkey Owner ✓' },
              ],
              transactions: [
                {
                  label: 'Passkey Direct Send Tx',
                  digest: res.digest,
                  suiscanUrl: res.suiscanUrl,
                },
              ],
              objects: [
                {
                  label: `${destTypeLabel} (${shortSuiAddress(res.recipientAddress)})`,
                  id: res.recipientAddress,
                  suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${res.recipientAddress}`,
                },
              ],
            };

      const principalKey = user
        ? getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || ''
        : '';
      if (principalKey) {
        settlementBus.emit({
          kind: 'passkey_owner_send',
          status: 'done',
          principalKey,
          userAddress: user?.address || undefined,
          gmail: user?.gmail || undefined,
          sendTicket,
          action: res.isBulk ? 'passkey_bulk_send' : 'passkey_direct_send',
          digest: res.digest,
          summary: res.isBulk
            ? `Bulk paid ${res.amountFormatted} to ${res.bulkRecipients.length} recipients in 1 atomic Passkey PTB.`
            : `Sent ${res.amountFormatted} to ${targetLabel} via Passkey Direct Send.`,
          receipt,
          timestamp: Date.now(),
        });
      }

      return { ok: true, ...res, receipt };
    } catch (err) {
      const user = currentUser();
      const principalKey = user
        ? getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || ''
        : '';
      if (principalKey) {
        const message = err instanceof Error ? err.message : String(err);
        settlementBus.emit({
          kind: 'passkey_owner_send',
          status: 'failed',
          principalKey,
          userAddress: user?.address || undefined,
          gmail: user?.gmail || undefined,
          sendTicket: typeof body?.sendTicket === 'string' ? body.sendTicket : undefined,
          action: 'passkey_direct_send',
          summary: message,
          errorMessage: message,
          timestamp: Date.now(),
        });
      }
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares a Gas-Station-sponsored PTB that sweeps ALL remaining assets out of `IIdentityV2`
   * to `destinationAddress`, requiring the Passkey owner's transaction signature (`owner_withdraw_v2`).
   */
  @Post('account/prepare-sweep')
  @HttpCode(200)
  async prepareSweep(@Body() body: Record<string, any>) {
    try {
      const destinationAddress = String(body?.destinationAddress || '').trim();
      const res = await prepareIWalletOwnerSweep({ destinationAddress });
      return { ok: true, ...res };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Verifies the user's Passkey transaction signature over `txBytesBase64` (`IIdentityV2.owner`),
   * co-signs with the Gas Station, and executes the sweep on Sui Testnet.
   */
  @Post('account/execute-sweep')
  @HttpCode(200)
  async executeSweep(@Body() body: Record<string, any>) {
    try {
      const sweepTicket = String(body?.sweepTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!sweepTicket || !txBytesBase64 || !passkeySignature) {
        throw new Error('Missing sweepTicket, txBytesBase64, or passkeySignature.');
      }
      const res = await executeIWalletOwnerSweep({
        sweepTicket,
        txBytesBase64,
        passkeySignature,
      });

      const receipt: ExecutionReceipt = {
        type: 'TRANSFER',
        title: `iWallet Asset Sweep Confirmed — ${res.destinationAddress.slice(0, 8)}...${res.destinationAddress.slice(-4)}`,
        subtitle: `Moved all Agent IIdentityV2 holdings via Passkey owner signature`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          `Signed Move owner_withdraw_v2 sweep transaction via WebAuthn Passkey`,
          `Moved ${res.movedAssets.map((a: any) => a.formattedBalance).join(', ')} to ${res.destinationAddress}`,
        ],
        metrics: [
          { label: 'Destination', value: `${res.destinationAddress.slice(0, 8)}...${res.destinationAddress.slice(-4)}` },
          { label: 'Assets Swept', value: String(res.movedAssets.length) },
          { label: 'Remaining Vault Balance', value: res.remainingHoldings.length === 0 ? '0.0000 ✓' : 'Non-zero' },
        ],
        transactions: [
          {
            label: 'Sweep Assets Tx',
            digest: res.digest,
            suiscanUrl: res.suiscanUrl,
          },
        ],
        objects: [
          {
            label: 'Destination Account',
            id: res.destinationAddress,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/account/${res.destinationAddress}`,
          },
        ],
      };

      return { ok: true, ...res, receipt };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares a Gas-Station-sponsored PTB calling `prototype::set_policy_v2` (SUI) or
   * `prototype::set_coin_policy_v3<T>` (USDC / DEEP / custom tokens), signed by the Passkey owner.
   */
  @Post('account/prepare-policy-budget')
  @HttpCode(200)
  async preparePolicyBudget(@Body() body: Record<string, any>) {
    try {
      const budgetCapSui = body?.budgetCapSui;
      const budgetCapAmount = body?.budgetCapAmount;
      const coinType = body?.coinType ? String(body.coinType).trim() : undefined;
      const symbol = body?.symbol ? String(body.symbol).trim() : undefined;
      const expirationDays = body?.expirationDays ? Number(body.expirationDays) : undefined;
      const allowDecrease = Boolean(body?.allowDecrease);
      const requestedAmount = body?.requestedAmount;
      const vaultWide = Boolean(body?.vaultWide);
      const res = await prepareIWalletPolicyBudgetUpdate({
        budgetCapSui,
        budgetCapAmount,
        coinType,
        symbol,
        expirationDays,
        allowDecrease,
        requestedAmount,
        vaultWide,
      });
      return { ok: true, ...res };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Verifies the Passkey owner's signature over the prepared budget PTB,
   * co-signs with the Gas Station, and executes on Sui Testnet.
   */
  @Post('account/execute-policy-budget')
  @HttpCode(200)
  async executePolicyBudget(@Body() body: Record<string, any>) {
    try {
      const policyTicket = String(body?.policyTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!policyTicket || !txBytesBase64 || !passkeySignature) {
        throw new Error('Missing policyTicket, txBytesBase64, or passkeySignature.');
      }

      const res = await executeIWalletPolicyBudgetUpdate({
        policyTicket,
        txBytesBase64,
        passkeySignature,
      });

      const coinSym = res.symbol || 'SUI';
      const isVaultUsdc = Boolean(res.isVaultWideUsdc);
      const capNum = Number(res.budgetCapHuman ?? res.budgetCapSui ?? 0);
      const capFormatted = capNum.toLocaleString('en-US', {
        minimumFractionDigits: capNum >= 100 ? 0 : 2,
        maximumFractionDigits: 4,
      });
      const fnLabel = res.isSui === false ? 'set_coin_policy' : 'set_policy';
      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: isVaultUsdc
          ? `Vault USDC Spending Cap Updated — ${capFormatted} USDC (All Tokens)`
          : `${coinSym} Spending Budget Updated — ${capFormatted} ${coinSym}`,
        subtitle: `Passkey Signed • Gas-Station Sponsored • ${fnLabel}`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          isVaultUsdc
            ? `Authorized ${capFormatted} USDC vault-wide per-transaction spending cap via Passkey owner`
            : `Authorized ${coinSym} spending cap (${capFormatted} ${coinSym}) via Passkey owner`,
          `Gas Station sponsored transaction gas and confirmed on-chain`,
          isVaultUsdc
            ? `Active across ALL tokens held in your vault by live USD value${
                Array.isArray(res.syncedTokenSymbols) && res.syncedTokenSymbols.length > 1
                  ? ` (synced: ${res.syncedTokenSymbols.join(', ')})`
                  : ''
              }`
            : res.isSui === false
              ? `Updated CoinPolicyCap<${coinSym}> on IIdentityV2 (${res.identityId.slice(0, 8)}...${res.identityId.slice(-4)})`
              : `Updated active_policy on IIdentityV2 (${res.identityId.slice(0, 8)}...${res.identityId.slice(-4)})`,
        ],
        metrics: [
          {
            label: isVaultUsdc ? 'Vault Spending Cap (All Tokens)' : `${coinSym} Budget Cap`,
            value: `${capFormatted} ${coinSym}`,
          },
          {
            label: isVaultUsdc ? 'Scope' : 'Remaining Allowance',
            value: isVaultUsdc ? 'Per-Tx USD Value (All Tokens)' : `${capFormatted} ${coinSym}`,
          },
          { label: 'Passkey Signer', value: `${res.passkeyAddress.slice(0, 8)}...${res.passkeyAddress.slice(-4)}` },
        ],
        transactions: [
          {
            label: `Update ${coinSym} Policy Tx`,
            digest: res.digest,
            suiscanUrl: res.suiscanUrl,
          },
        ],
        objects: [
          {
            label: 'Agent IIdentityV2',
            id: res.identityId,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${res.identityId}`,
          },
        ],
      };

      const user = currentUser();
      const principalKey = user
        ? getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || ''
        : '';
      if (principalKey) {
        settlementBus.emit({
          kind: 'passkey_policy_budget',
          status: 'done',
          principalKey,
          userAddress: user?.address || undefined,
          gmail: user?.gmail || undefined,
          policyTicket,
          action: 'update_policy_budget',
          digest: res.digest,
          summary: `Updated ${coinSym} spending budget cap to ${capFormatted} ${coinSym} on-chain.`,
          receipt,
          timestamp: Date.now(),
        });
      }

      return { ok: true, ...res, receipt };
    } catch (err) {
      const user = currentUser();
      const principalKey = user
        ? getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || ''
        : '';
      if (principalKey) {
        const message = err instanceof Error ? err.message : String(err);
        settlementBus.emit({
          kind: 'passkey_policy_budget',
          status: 'failed',
          principalKey,
          userAddress: user?.address || undefined,
          gmail: user?.gmail || undefined,
          policyTicket: typeof body?.policyTicket === 'string' ? body.policyTicket : undefined,
          action: 'update_policy_budget',
          summary: message,
          errorMessage: message,
          timestamp: Date.now(),
        });
      }
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares a Gas-Station-sponsored V8 PTB calling `prototype::add_trusted_recipient_v8`
   * or `prototype::remove_trusted_recipient_v8`, signed by the Passkey owner.
   */
  @Post('account/prepare-trusted-recipient')
  @HttpCode(200)
  async prepareTrustedRecipient(@Body() body: Record<string, any>) {
    try {
      const action: 'add' | 'remove' =
        String(body?.action || 'add').trim().toLowerCase() === 'remove' ? 'remove' : 'add';
      const recipient = String(body?.recipient || body?.recipientAddress || body?.address || '').trim();
      const expirationDays =
        body?.expirationDays !== undefined ? Number(body.expirationDays) : undefined;
      const res = await prepareIWalletTrustedRecipientUpdate({
        action,
        recipient,
        expirationDays,
      });
      return { ok: true, ...res };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Verifies the Passkey owner's signature over a prepared V8 Trusted Allowlist PTB,
   * co-signs with Gas Station, and executes on Sui Testnet.
   */
  @Post('account/execute-trusted-recipient')
  @HttpCode(200)
  async executeTrustedRecipient(@Body() body: Record<string, any>) {
    try {
      const trustTicket = String(body?.trustTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!trustTicket || !txBytesBase64 || !passkeySignature) {
        throw new Error('Missing trustTicket, txBytesBase64, or passkeySignature.');
      }

      const res = await executeIWalletTrustedRecipientUpdate({
        trustTicket,
        txBytesBase64,
        passkeySignature,
      });

      const isAdd = res.action === 'add';
      const fnLabel = isAdd
        ? 'prototype::add_trusted_recipient_v8'
        : 'prototype::remove_trusted_recipient_v8';
      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: isAdd
          ? `Trusted Allowlist Added — ${res.recipientDisplay}`
          : `Trusted Allowlist Removed — ${res.recipientDisplay}`,
        subtitle: `Passkey Signed • Gas-Station Sponsored • ${fnLabel}`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          isAdd
            ? `Added ${res.recipientDisplay} (${res.shortAddress}) to V8 cap-exempt Trusted Allowlist via Passkey owner`
            : `Removed ${res.recipientDisplay} (${res.shortAddress}) from V8 Trusted Allowlist via Passkey owner`,
          'Gas Station sponsored transaction gas and confirmed on Sui Testnet',
          isAdd
            ? 'Future transfers to this address execute autonomously via ZK proof with zero Passkey validation'
            : 'Future transfers to this address now follow your standard agent spending limit',
        ],
        metrics: [
          { label: 'Recipient', value: res.recipientDisplay },
          { label: 'Address', value: res.shortAddress },
          { label: 'Passkey Policy', value: isAdd ? 'Bypassed (ZK Proof Only)' : 'Standard Cap Enforced' },
        ],
        transactions: [
          {
            label: isAdd ? 'Add Trusted Recipient Tx' : 'Remove Trusted Recipient Tx',
            digest: res.digest,
            suiscanUrl: res.suiscanUrl,
          },
        ],
        objects: [
          {
            label: 'Agent IIdentityV2',
            id: res.identityId,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${res.identityId}`,
          },
        ],
      };

      return { ok: true, ...res, receipt };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Renames the user's unified Agent & `.iwallet.sui` leaf subdomain after verifying their
   * WebAuthn Passkey signature over a single-use challenge.
   */
  @Post('account/rename')
  @HttpCode(200)
  async renameAccountUsername(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const newName = String(body?.newName || body?.agentCallName || '').trim();
      const agentPronunciation = body?.agentPronunciation
        ? String(body.agentPronunciation).trim()
        : undefined;
      const challengeToken = String(body?.challengeToken || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!newName || !challengeToken || !passkeySignature) {
        throw new Error('Missing newName, challengeToken, or passkeySignature.');
      }

      const renamed = await renameIWalletUsernameForUser({
        newName,
        agentPronunciation,
        challengeToken,
        passkeySignature,
      });

      this.auth.invalidateUserResolutionCache(user.gmail);
      const refreshedSession = await this.auth.issueSessionForUser({
        gmail: user.gmail,
        sub: user.sub,
        name: user.name,
        picture: user.picture,
        address: renamed.passkeyAddress,
        agentId: renamed.identityId,
        agentName: renamed.agentCallName,
        kind: 'user',
        method: user.method === 'email' ? 'email' : 'google',
      });

      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: `iWallet Username Renamed — ${renamed.iwalletSuinsName}`,
        subtitle: `Passkey Authenticated • Atomic SuiNS Leaf Swap on Sui Testnet`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          `Authenticated Passkey owner (${renamed.passkeyAddress.slice(0, 8)}...${renamed.passkeyAddress.slice(-4)})`,
          ...(renamed.oldSuinsName && renamed.oldSuinsName !== renamed.iwalletSuinsName
            ? [`Removed old leaf subdomain "${renamed.oldSuinsName}"`]
            : []),
          `Registered "${renamed.iwalletSuinsName}" pointing directly to IIdentityV2 (${renamed.identityId.slice(0, 8)}...)`,
        ],
        metrics: [
          { label: 'New Handle', value: renamed.iwalletSuinsName },
          { label: 'Agent Name', value: renamed.agentCallName },
          { label: 'Vault Kept', value: `${renamed.identityId.slice(0, 8)}...${renamed.identityId.slice(-4)}` },
        ],
        transactions: renamed.digest
          ? [
              {
                label: 'Rename SuiNS Leaf Tx',
                digest: renamed.digest,
                suiscanUrl: renamed.suiscanTxUrl || `${SUI_EXPLORER_BASE_URL}/tx/${renamed.digest}`,
              },
            ]
          : [],
        objects: [
          {
            label: `Agent IIdentityV2 (${renamed.iwalletSuinsName})`,
            id: renamed.identityId,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${renamed.identityId}`,
          },
        ],
      };

      return { ok: true, ...renamed, session: refreshedSession, receipt };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Deletes the caller's current Agent `IIdentityV2` link & releases `.iwallet.sui` leaf subdomain
   * ONLY after WebAuthn Passkey authentication AND proving 0 remaining assets on-chain.
   */
  @Post('account/delete-agent')
  @HttpCode(200)
  async deleteAgentAccount(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const challengeToken = String(body?.challengeToken || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      const resetPasskeyAlso = Boolean(body?.resetPasskeyAlso);
      if (!challengeToken || !passkeySignature) {
        throw new Error('Missing challengeToken or passkeySignature.');
      }

      const deleted = await deleteIWalletAgentForUser({
        challengeToken,
        passkeySignature,
        resetPasskeyAlso,
      });

      this.auth.invalidateUserResolutionCache(user.gmail);
      const refreshedSession = await this.auth.issueSessionForUser({
        gmail: user.gmail,
        sub: user.sub,
        name: user.name,
        picture: user.picture,
        address: resetPasskeyAlso ? '' : deleted.passkeyAddress,
        kind: 'user',
        method: user.method === 'email' ? 'email' : 'google',
      });

      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: `Agent iWallet Deleted — ${deleted.releasedSuinsName || deleted.deletedIdentityId.slice(0, 8)}`,
        subtitle: `Zero-Balance Verified • Passkey Authenticated • Ready for New Agent`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          `Verified 0 remaining SUI, USDC, or token assets inside IIdentityV2`,
          `Authenticated deletion via WebAuthn Passkey owner`,
          ...(deleted.releasedSuinsName
            ? [`Released "${deleted.releasedSuinsName}" leaf subdomain on Sui Testnet`]
            : []),
          `Unlinked deleted Agent — create a fresh iWallet anytime to keep trading`,
        ],
        metrics: [
          { label: 'Released Handle', value: deleted.releasedSuinsName || 'None' },
          { label: 'Vault Unlinked', value: `${deleted.deletedIdentityId.slice(0, 8)}...${deleted.deletedIdentityId.slice(-4)}` },
        ],
        transactions: deleted.digest
          ? [
              {
                label: 'Release SuiNS Leaf Tx',
                digest: deleted.digest,
                suiscanUrl: deleted.suiscanTxUrl || `${SUI_EXPLORER_BASE_URL}/tx/${deleted.digest}`,
              },
            ]
          : [],
        objects: [
          {
            label: 'Unlinked Agent IIdentityV2',
            id: deleted.deletedIdentityId,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${deleted.deletedIdentityId}`,
          },
        ],
      };

      return { ok: true, ...deleted, session: refreshedSession, receipt };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Passkey-verified migration from Mysten Seal (`agent-seal`) to device-only AES-256-GCM
   * (`user-machine`). Optionally returns a one-time decrypted secret so the browser can
   * immediately encrypt it with the user's passphrase before wiping `sealed_credentials_json`.
   */
  @Post('account/migrate-to-aes')
  @HttpCode(200)
  async migrateToAes(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const challengeToken = String(body?.challengeToken || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      const requestOneTimeExport = Boolean(body?.requestOneTimeExport);
      if (!challengeToken || !passkeySignature) {
        throw new Error('Missing challengeToken or passkeySignature.');
      }

      const migrated = await migrateVaultOffSealToAes({
        challengeToken,
        passkeySignature,
        requestOneTimeExport,
      });

      this.auth.invalidateUserResolutionCache(user.gmail);
      const refreshedSession = await this.auth.issueSessionForUser({
        gmail: user.gmail,
        sub: user.sub,
        name: user.name,
        picture: user.picture,
        address: migrated.passkeyAddress,
        agentId: migrated.identityId,
        agentName: migrated.agentCallName || migrated.agentName || undefined,
        kind: 'user',
        method: user.method === 'email' ? 'email' : 'google',
      });

      return {
        ok: true,
        custodyMode: migrated.custodyMode,
        requiresClientZkProof: migrated.requiresClientZkProof,
        wipedServerSealBlob: migrated.wipedServerSealBlob,
        oneTimeExport: migrated.oneTimeExport,
        identityId: migrated.identityId,
        passkeyAddress: migrated.passkeyAddress,
        session: refreshedSession,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares a Passkey-signed, Gas-Station-sponsored PTB calling `prototype::rotate_identity_hash_v6`
   * to rotate the vault's on-chain ZK identity commitment in place (zero ZK secrets touch the server).
   */
  @Post('account/zk-key/reset/prepare')
  @HttpCode(200)
  async prepareZkKeyReset(@Body() body: Record<string, any>) {
    try {
      if (body?.zkSecret || body?.zk_secret || body?.salt || body?.w) {
        throw new Error(
          'USER_MACHINE_SECRET_VIOLATION: Never send Poseidon secrets (zk_secret, salt, w) to the backend.'
        );
      }
      const res = await prepareIWalletZkKeyReset({
        identityHashHex: body?.identityHashHex ? String(body.identityHashHex) : undefined,
        identityHashLeHex: body?.identityHashLeHex ? String(body.identityHashLeHex) : undefined,
        identityHashDec: body?.identityHashDec ? String(body.identityHashDec) : undefined,
      });
      return { ok: true, ...res };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Verifies the Passkey owner's signature over the prepared `rotate_identity_hash_v6` PTB,
   * co-signs with the Gas Station, submits on Sui Testnet, and returns a confirmed receipt.
   */
  @Post('account/zk-key/reset/execute')
  @HttpCode(200)
  async executeZkKeyReset(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const resetTicket = String(body?.resetTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!resetTicket || !txBytesBase64 || !passkeySignature) {
        throw new Error('Missing resetTicket, txBytesBase64, or passkeySignature.');
      }

      const res = await executeIWalletZkKeyReset({
        resetTicket,
        txBytesBase64,
        passkeySignature,
      });
      this.auth.invalidateUserResolutionCache(user.gmail);

      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: `ZK Signing Key Rotated On-Chain`,
        subtitle: `Passkey Signed • Gas-Station Sponsored • prototype::rotate_identity_hash_v6`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          `Verified Passkey owner signature (${res.passkeyAddress.slice(0, 8)}...${res.passkeyAddress.slice(-4)})`,
          `Rotated IIdentityV2.identity_hash in place on Sui Testnet`,
          `Preserved vault address, balances, spending caps, and .iwallet.sui handle; previous ZK key permanently revoked`,
        ],
        metrics: [
          { label: 'New Commitment', value: `${res.identityHashHex.slice(0, 10)}...${res.identityHashHex.slice(-6)}` },
          { label: 'Custody Mode', value: 'Device-Only (Zero Server Secret)' },
          { label: 'Vault Kept', value: `${res.identityId.slice(0, 8)}...${res.identityId.slice(-4)}` },
        ],
        transactions: [
          {
            label: 'Rotate ZK Identity Hash Tx',
            digest: res.digest,
            suiscanUrl: res.suiscanUrl,
          },
        ],
        objects: [
          {
            label: 'Agent IIdentityV2',
            id: res.identityId,
            suiscanUrl: `${SUI_EXPLORER_BASE_URL}/object/${res.identityId}`,
          },
        ],
      };

      return { ok: true, ...res, receipt };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Surfaces any legacy `IIdentityV2.staged_balances` Bag holdings directly onto
   * `AddressOwner(identityId)` via Move v4 `prototype::unstage_to_vault_address_v6`
   * so all balances and transactions appear natively on Suiscan Account.
   */
  @Post('account/unstage-vault')
  @HttpCode(200)
  async unstageVaultBalances() {
    try {
      const res = await unstageIWalletStagedBalancesToVaultAddress();
      return { ok: true, ...res };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  private getPasskeyRebindSecret(): string {
    return (
      process.env.SESSION_SECRET ||
      process.env.GOOGLE_CLIENT_SECRET ||
      process.env.SUI_PRIVATE_KEY ||
      'iwallet-passkey-rebind-secret'
    );
  }

  private signRebindTicket(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.getPasskeyRebindSecret())
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifyRebindTicket(ticket: string): Record<string, any> {
    const parts = String(ticket || '').split('.');
    if (parts.length !== 2) throw new Error('Invalid Passkey re-bind ticket format.');
    const [encoded, sig] = parts;
    const expected = crypto
      .createHmac('sha256', this.getPasskeyRebindSecret())
      .update(encoded!)
      .digest('base64url');
    const a = Buffer.from(sig || '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Passkey re-bind ticket signature is invalid.');
    }
    const parsed = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8'));
    if (!parsed?.exp || Date.now() > Number(parsed.exp)) {
      throw new Error('Passkey re-bind ticket expired. Start the recovery step again.');
    }
    return parsed;
  }

  /**
   * Inspects the authenticated Google user's existing Vault & Passkey binding so the UI can
   * guide them through email-verified Domain Passkey Recovery when switching domains.
   */
  @Get('account/passkey-rebind/status')
  async getPasskeyRebindStatus() {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to re-bind a Passkey for a new domain.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const userRec = await getUserRecordByAddressOrEmail(cleanGmail);
      const latestAgent = await getLatestIWalletAgentForUser(cleanGmail).catch(() => null);
      const reserved = await getReservedSuinsSubnameForUser({ gmail: cleanGmail }).catch(() => null);

      let prefs: Record<string, any> = {};
      if (userRec?.preferences_json) {
        try {
          prefs = JSON.parse(userRec.preferences_json);
        } catch {
          prefs = {};
        }
      }

      const oldVaultId =
        latestAgent?.identity_id ||
        userRec?.iwallet_identity_id ||
        user.agentId ||
        reserved?.mainnet_target_address ||
        null;
      const oldPasskeyAddress =
        latestAgent?.user_address ||
        userRec?.user_address ||
        user.address ||
        reserved?.reserved_for_address ||
        null;
      const suinsName =
        latestAgent?.suins_name ||
        userRec?.iwallet_suins_name ||
        (reserved?.subname ? `${reserved.subname}.${PLATFORM_SUINS_PARENT_DOMAIN}` : null);
      const agentCallName =
        latestAgent?.agent_call_name ||
        userRec?.agent_call_name ||
        reserved?.reserved_call_name ||
        (suinsName ? extractSpokenLabel(suinsName) : null);
      const agentPronunciation =
        latestAgent?.agent_pronunciation ||
        userRec?.agent_pronunciation ||
        reserved?.reserved_pronunciation ||
        agentCallName;

      let oldVaultHoldings: Array<{
        symbol: string;
        coinType: string;
        decimals: number;
        formattedBalance: string;
        rawAmount: string;
      }> = [];
      let oldIdentityHashHex: string | null = latestAgent?.identity_hash_hex || null;
      if (oldVaultId && /^0x[0-9a-fA-F]{16,}$/.test(oldVaultId)) {
        const oldChain = await fetchOnChainIWalletForAddress(oldVaultId, undefined, {
          requireSpendCredentials: false,
        }).catch(() => null);
        if (oldChain?.identityHashHex) {
          oldIdentityHashHex = oldChain.identityHashHex;
        }
        const live = await getLiveVaultNonZeroHoldings(
          oldVaultId,
          oldChain?.stagedBagId,
          oldChain?.stagedBagSize ?? -1
        ).catch(() => []);
        oldVaultHoldings = live.map((h) => ({
          symbol: h.symbol,
          coinType: h.coinType,
          decimals: h.decimals,
          formattedBalance: h.formattedBalance,
          rawAmount: h.totalRaw,
        }));
      }

      return {
        ok: true,
        gmail: cleanGmail,
        oldVaultId,
        oldIdentityHashHex,
        oldPasskeyAddress,
        suinsName,
        agentCallName,
        agentPronunciation,
        storedPasskeyRpId: typeof prefs.passkeyRpId === 'string' ? prefs.passkeyRpId : null,
        oldVaultHasFunds: oldVaultHoldings.length > 0,
        oldVaultHoldings,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Issues a short-lived challenge message that the user's NEW Passkey on the current domain
   * must sign to prove it works before migrating `<name>.iwallet.sui` to a new Vault.
   */
  @Post('account/passkey-rebind/challenge')
  @HttpCode(200)
  async issuePasskeyRebindChallenge(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to re-bind a Passkey for a new domain.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const newPasskeyAddress = String(body?.newPasskeyAddress || '').trim().toLowerCase();
      const newPasskeyPublicKey = String(body?.newPasskeyPublicKey || '').trim();
      const newPasskeyCredentialId = String(body?.newPasskeyCredentialId || '').trim();
      const newPasskeyRpId = String(body?.newPasskeyRpId || '').trim().toLowerCase() || 'unknown';

      if (
        !isVerifiedPasskeyBinding({
          passkeyAddress: newPasskeyAddress,
          passkeyPublicKey: newPasskeyPublicKey,
          passkeyCredentialId: newPasskeyCredentialId,
        })
      ) {
        throw new Error(
          'PASSKEY_VERIFICATION_REQUIRED: New Passkey public key does not match newPasskeyAddress.'
        );
      }

      const nonce = crypto.randomBytes(16).toString('hex');
      const exp = Date.now() + 5 * 60_000;
      const challengeMessage = [
        'iWallet Domain Passkey Recovery',
        `Google Account: ${cleanGmail}`,
        `Domain: ${newPasskeyRpId}`,
        `New Passkey Owner: ${newPasskeyAddress}`,
        `Nonce: ${nonce}`,
      ].join('\n');

      const rebindTicket = this.signRebindTicket({
        purpose: 'domain_passkey_rebind',
        gmail: cleanGmail,
        newPasskeyAddress,
        newPasskeyPublicKey,
        newPasskeyCredentialId,
        newPasskeyRpId,
        challengeMessage,
        nonce,
        exp,
      });

      return {
        ok: true,
        rebindTicket,
        challengeMessage,
        newPasskeyAddress,
        newPasskeyRpId,
        expiresAt: new Date(exp).toISOString(),
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Completes email-verified Domain Passkey Recovery (0 gas):
   * 1. Verifies the caller's Google session + HMAC rebindTicket + NEW Passkey signature.
   * 2. Checks old Vault balance (requiring explicit acknowledgment if > 0).
   * 3. Deploys a fresh Vault owned by the new-domain Passkey & re-points `<name>.iwallet.sui` on-chain.
   * 4. Updates D1 agent/user/reservation/cross-chain bindings & issues a fresh JWT session immediately.
   */
  @Post('account/passkey-rebind/complete')
  @HttpCode(200)
  async completePasskeyRebind(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Record<string, any>
  ) {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to complete Domain Passkey Recovery.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const rebindTicket = String(body?.rebindTicket || '').trim();
      const newPasskeySignature = String(body?.newPasskeySignature || '').trim();
      const identityHashHex = String(body?.identityHashHex || '').trim();
      const identityHashLeHex = String(body?.identityHashLeHex || identityHashHex).trim();
      const identityHashDec = body?.identityHashDec ? String(body.identityHashDec).trim() : undefined;
      const vkBytesHex = body?.vkBytesHex ? String(body.vkBytesHex).trim() : undefined;
      const acknowledgeOldVaultBalance = Boolean(body?.acknowledgeOldVaultBalance);

      if (!rebindTicket || !newPasskeySignature || !identityHashHex) {
        throw new Error('rebindTicket, newPasskeySignature, and identityHashHex are required.');
      }

      const ticket = this.verifyRebindTicket(rebindTicket);
      if (ticket.purpose !== 'domain_passkey_rebind' || ticket.gmail !== cleanGmail) {
        throw new Error('Passkey re-bind ticket does not belong to your signed-in Google account.');
      }

      // Cryptographically verify the NEW Passkey actually signed on the current domain
      try {
        await verifyPersonalMessageSignature(
          new TextEncoder().encode(String(ticket.challengeMessage)),
          newPasskeySignature,
          { address: String(ticket.newPasskeyAddress) }
        );
      } catch (err) {
        throw new Error(
          `NEW_PASSKEY_SIGNATURE_INVALID: Could not verify your new Passkey signature. ${err instanceof Error ? err.message : ''}`.trim()
        );
      }

      const userRec = await getUserRecordByAddressOrEmail(cleanGmail);
      const latestAgent = await getLatestIWalletAgentForUser(cleanGmail).catch(() => null);
      const reserved = await getReservedSuinsSubnameForUser({ gmail: cleanGmail }).catch(() => null);

      const oldVaultId =
        latestAgent?.identity_id ||
        userRec?.iwallet_identity_id ||
        user.agentId ||
        reserved?.mainnet_target_address ||
        null;
      const oldPasskeyAddress =
        latestAgent?.user_address ||
        userRec?.user_address ||
        user.address ||
        reserved?.reserved_for_address ||
        null;

      if (oldVaultId && /^0x[0-9a-fA-F]{16,}$/.test(oldVaultId)) {
        const oldChain = await fetchOnChainIWalletForAddress(oldVaultId, undefined, {
          requireSpendCredentials: false,
        }).catch(() => null);
        const liveHoldings = await getLiveVaultNonZeroHoldings(
          oldVaultId,
          oldChain?.stagedBagId,
          oldChain?.stagedBagSize ?? -1
        ).catch(() => []);
        if (liveHoldings.length > 0 && !acknowledgeOldVaultBalance) {
          const summary = liveHoldings
            .map((h) =>
              h.formattedBalance.toUpperCase().endsWith(` ${h.symbol.toUpperCase()}`)
                ? h.formattedBalance
                : `${h.formattedBalance} ${h.symbol}`
            )
            .join(', ');
          throw new Error(
            `OLD_VAULT_HAS_BALANCE: Your previous vault (${oldVaultId.slice(0, 8)}…) still holds ${summary}. Confirm acknowledgment to move your @username to a fresh Passkey vault on this domain (your old vault remains untouched on-chain).`
          );
        }
      }

      const existingSuins =
        latestAgent?.suins_name ||
        userRec?.iwallet_suins_name ||
        (reserved?.subname ? `${reserved.subname}.${PLATFORM_SUINS_PARENT_DOMAIN}` : null);
      const targetCallName =
        String(body?.agentCallName || '').trim() ||
        latestAgent?.agent_call_name ||
        userRec?.agent_call_name ||
        reserved?.reserved_call_name ||
        (existingSuins ? extractSpokenLabel(existingSuins) : cleanGmail.split('@')[0] || 'agent');
      const targetPronunciation =
        String(body?.agentPronunciation || '').trim() ||
        latestAgent?.agent_pronunciation ||
        userRec?.agent_pronunciation ||
        reserved?.reserved_pronunciation ||
        targetCallName;
      const targetSubLabel = existingSuins ? extractSpokenLabel(existingSuins) : targetCallName;

      const onboarded = await onboardGooglePasskeyUser({
        gmail: cleanGmail,
        passkeyAddress: String(ticket.newPasskeyAddress),
        passkeyPublicKey: String(ticket.newPasskeyPublicKey),
        passkeyCredentialId: String(ticket.newPasskeyCredentialId),
        passkeyRpId: String(ticket.newPasskeyRpId),
        identityHashHex,
        identityHashLeHex,
        identityHashDec,
        vkBytesHex,
        forceNew: true,
        allowVerifiedPasskeyRebind: true,
        rebindPreviousVaultId: oldVaultId || undefined,
        rebindPreviousOwnerAddress: oldPasskeyAddress || undefined,
        suinsName: targetSubLabel,
        agentCallName: targetCallName,
        agentPronunciation: targetPronunciation,
      });

      if (onboarded.iwalletIdentityId) {
        triggerAutoStageVaultIncoming(onboarded.iwalletIdentityId, 'vault_rebind_onboarded', {
          agentName: onboarded.iwalletAgentName || null,
        });
      }

      // Remove stale old-domain agent row from iwallet_user_agents so only the active vault appears
      if (oldVaultId && oldVaultId.toLowerCase() !== onboarded.iwalletIdentityId.toLowerCase()) {
        try {
          await sb
            .from('iwallet_user_agents')
            .delete()
            .ilike('identity_id', oldVaultId)
            .ilike('authorized_gmail', cleanGmail);
        } catch {
          // non-fatal cleanup
        }
      }

      // Sync reserved subname & cross-chain bindings to the new Passkey + new Vault ID
      if (targetSubLabel) {
        try {
          await sb
            .from('suins_reserved_subnames')
            .update({
              reserved_for_address: String(ticket.newPasskeyAddress),
              reserved_passkey_pubkey: String(ticket.newPasskeyPublicKey),
              reserved_passkey_cred_id: String(ticket.newPasskeyCredentialId),
              reserved_identity_hash_hex: onboarded.iwalletIdentityHashHex,
              reserved_identity_hash_le: identityHashLeHex.replace(/^0x/i, ''),
              ...(identityHashDec ? { reserved_identity_hash_dec: identityHashDec } : {}),
              mainnet_claimed_at: new Date().toISOString(),
              mainnet_claimed_tx: onboarded.suinsTxDigest || onboarded.createDigest || null,
              mainnet_target_address: onboarded.iwalletIdentityId,
            })
            .ilike('subname', targetSubLabel)
            .ilike('reserved_for_gmail', cleanGmail);
        } catch {
          // non-fatal sync
        }
      }

      try {
        await sb
          .from('cross_chain_vault_bindings')
          .update({
            sui_address: String(ticket.newPasskeyAddress),
            sui_vault_id: onboarded.iwalletIdentityId,
            updated_at: new Date().toISOString(),
          })
          .ilike('gmail_email', cleanGmail);
      } catch {
        // non-fatal sync
      }

      invalidatePlatformUsersCache();
      this.auth.invalidateUserResolutionCache(cleanGmail);

      const refreshedSession = await this.auth.issueSessionForUser({
        gmail: cleanGmail,
        sub: user.sub,
        name: user.name,
        picture: user.picture,
        address: String(ticket.newPasskeyAddress),
        agentId: onboarded.iwalletIdentityId,
        agentName: onboarded.iwalletAgentName,
        kind: 'user',
        method: user.method === 'email' ? 'email' : 'google',
      });
      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(refreshedSession.token, USER_SESSION_SECONDS, isSecureRequest(req))
      );

      return {
        ok: true,
        ...onboarded,
        passkeyPublicKey: String(ticket.newPasskeyPublicKey),
        passkeyCredentialId: String(ticket.newPasskeyCredentialId),
        previousVaultId: oldVaultId,
        previousPasskeyAddress: oldPasskeyAddress,
        passkeyRpId: String(ticket.newPasskeyRpId),
        session: refreshedSession,
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares an atomic 0-gas BN254 Groth16 ZK balance sweep out of the caller's existing Sui Vault
   * to any destination Sui address or `@username` (NO Passkey required — works across domain changes).
   */
  @Post('account/passkey-rebind/prepare-zk-sweep')
  @HttpCode(200)
  async preparePasskeyRebindZkSweep(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to prepare a ZK balance recovery sweep.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const rawDest = String(body?.destinationAddress || body?.recipient || '').trim();
      if (!rawDest) {
        throw new Error('Enter a destination Sui address (0x...) or @username to receive the swept balance.');
      }

      let destinationAddress = rawDest.toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(destinationAddress)) {
        const cleanedHandle = rawDest.replace(/^@/, '').trim().toLowerCase();
        const domain = cleanedHandle.includes('.')
          ? cleanedHandle
          : `${cleanedHandle}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
        const resolved = await resolveSuiNSName(domain).catch(() => null);
        if (resolved?.found && resolved.targetAddress && /^0x[0-9a-fA-F]{64}$/.test(resolved.targetAddress)) {
          destinationAddress = resolved.targetAddress.toLowerCase();
        } else {
          throw new Error(
            `Could not resolve destination "${rawDest}". Enter a valid 66-character Sui address (0x...) or active @username.`
          );
        }
      }

      const userRec = await getUserRecordByAddressOrEmail(cleanGmail);
      const latestAgent = await getLatestIWalletAgentForUser(cleanGmail).catch(() => null);
      const reserved = await getReservedSuinsSubnameForUser({
        gmail: cleanGmail,
        includeClaimed: true,
      }).catch(() => null);

      const allowedVaultIds = new Set(
        [
          latestAgent?.identity_id,
          userRec?.iwallet_identity_id,
          user.agentId,
          reserved?.mainnet_target_address,
        ]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter((v) => /^0x[0-9a-f]{16,}$/.test(v))
      );

      const requestedVaultId = String(body?.oldVaultId || '').trim().toLowerCase();
      const oldVaultId = requestedVaultId
        ? allowedVaultIds.has(requestedVaultId)
          ? requestedVaultId
          : (() => {
              throw new Error('Requested vault does not belong to your signed-in Google account.');
            })()
        : Array.from(allowedVaultIds)[0] || '';

      if (!oldVaultId) {
        throw new Error('No existing Sui vault was found for your Google account.');
      }
      if (oldVaultId === destinationAddress) {
        throw new Error('Destination address cannot be the same vault being swept.');
      }

      const oldChain = await fetchOnChainIWalletForAddress(oldVaultId, undefined, {
        requireSpendCredentials: false,
      });
      if (!oldChain?.identityId || !oldChain.identityHashHex) {
        throw new Error(`Could not inspect on-chain Vault ${oldVaultId} on Sui.`);
      }
      if (oldChain.activePolicy?.paused) {
        throw new Error(
          'This vault policy is currently paused on-chain. Unpause it with the original Passkey before running a ZK sweep.'
        );
      }

      const liveHoldings = await getLiveVaultNonZeroHoldings(
        oldVaultId,
        oldChain.stagedBagId,
        oldChain.stagedBagSize ?? -1
      );
      if (liveHoldings.length === 0) {
        throw new Error('No non-zero coin balances were found in this vault — nothing to sweep.');
      }

      const trustedRecipients = await listTrustedRecipientsOnChain(oldVaultId).catch(() => []);
      const gasStationIsTrusted = trustedRecipients.some(
        (t) =>
          (t.isGasStation ||
            String(t.recipient || '').toLowerCase() === gasStationAddress.toLowerCase()) &&
          !t.isExpired
      );
      const remainingPolicyRaw = BigInt(oldChain.activePolicy?.remainingMist || '0');
      const useCleanAbi = isCleanVaultAbi();

      const legs = liveHoldings.map((h) => {
        const amountBase = BigInt(h.totalRaw);
        const canDirect = amountBase <= remainingPolicyRaw;
        if (!canDirect && !gasStationIsTrusted) {
          throw new Error(
            `${h.formattedBalance} ${h.symbol} exceeds this vault's remaining ZK policy budget and Gas Station is not in the vault's Trusted Allowlist. Sweep using the original Passkey on its registered domain.`
          );
        }
        const proofRecipient = canDirect ? destinationAddress : gasStationAddress.toLowerCase();
        const nonce = crypto.randomBytes(32);
        const intentCoinKey = useCleanAbi ? canonicalMoveCoinKey(h.coinType) : null;
        const intentHashBytes = computeIntentHash(nonce, amountBase, proofRecipient, intentCoinKey);
        const nonceHex = '0x' + Buffer.from(nonce).toString('hex');
        const intentHashHex = '0x' + Buffer.from(intentHashBytes).toString('hex');
        return {
          coinType: h.coinType,
          bagKey: h.bagKey || h.coinType,
          symbol: h.symbol,
          decimals: h.decimals,
          formattedBalance: h.formattedBalance,
          amountBase: amountBase.toString(),
          proofRecipient,
          nonceHex,
          intentHashHex,
          intentCoinKey,
        };
      });

      const exp = Date.now() + 5 * 60_000;
      const zkSweepTicket = this.signRebindTicket({
        purpose: 'domain_passkey_zk_sweep',
        gmail: cleanGmail,
        oldVaultId,
        oldIdentityHashHex: oldChain.identityHashHex,
        destinationAddress,
        legs,
        exp,
      });

      return {
        ok: true,
        zkSweepTicket,
        oldVaultId,
        oldIdentityHashHex: oldChain.identityHashHex,
        destinationAddress,
        expiresAt: new Date(exp).toISOString(),
        legs: legs.map((l, idx) => ({
          intentToken: `${zkSweepTicket}#${idx}`,
          identityId: oldVaultId,
          identityHashHex: oldChain.identityHashHex,
          action: 'transfer_coin',
          asset: l.symbol,
          coinType: l.coinType,
          amountBase: l.amountBase,
          amountFormatted: l.formattedBalance.toUpperCase().endsWith(` ${l.symbol.toUpperCase()}`)
            ? l.formattedBalance
            : `${l.formattedBalance} ${l.symbol}`,
          recipient: l.proofRecipient,
          nonceHex: l.nonceHex,
          intentHashHex: l.intentHashHex,
          ...(l.intentCoinKey ? { intentCoinKey: l.intentCoinKey } : {}),
        })),
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Executes an atomic 0-gas BN254 Groth16 ZK balance sweep out of the caller's old Sui Vault
   * directly into `destinationAddress` in a single Gas-Station-sponsored PTB.
   */
  @Post('account/passkey-rebind/execute-zk-sweep')
  @HttpCode(200)
  async executePasskeyRebindZkSweep(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to execute a ZK balance recovery sweep.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const zkSweepTicket = String(body?.zkSweepTicket || '').trim();
      const proofs = Array.isArray(body?.proofs) ? body.proofs : [];
      if (!zkSweepTicket || proofs.length === 0) {
        throw new Error('zkSweepTicket and proofs are required.');
      }

      const ticket = this.verifyRebindTicket(zkSweepTicket);
      if (ticket.purpose !== 'domain_passkey_zk_sweep' || ticket.gmail !== cleanGmail) {
        throw new Error('ZK sweep ticket does not belong to your signed-in Google account.');
      }

      const oldVaultId = String(ticket.oldVaultId || '').trim();
      const destinationAddress = String(ticket.destinationAddress || '').trim();
      const legs: Array<{
        coinType: string;
        bagKey: string;
        symbol: string;
        decimals: number;
        formattedBalance: string;
        amountBase: string;
        proofRecipient: string;
        nonceHex: string;
        intentHashHex: string;
      }> = Array.isArray(ticket.legs) ? ticket.legs : [];

      if (legs.length === 0 || proofs.length !== legs.length) {
        throw new Error(`Expected ${legs.length} Groth16 proof(s), received ${proofs.length}.`);
      }

      const tx = new Transaction();
      const packageId = IWALLET_PACKAGE_ID;
      const useCleanAbi = isCleanVaultAbi();

      for (let i = 0; i < legs.length; i++) {
        const leg = legs[i]!;
        const proof = proofs[i] || {};
        const proofHex = String(proof.proofBytesHex || '').replace(/^0x/i, '').trim();
        const publicInputsHex = String(proof.publicInputsBytesHex || '').replace(/^0x/i, '').trim();
        const nonceHex = String(leg.nonceHex || '').replace(/^0x/i, '').trim();
        if (!proofHex || !publicInputsHex || !nonceHex) {
          throw new Error(`Missing proofBytesHex or publicInputsBytesHex for ${leg.symbol}.`);
        }

        // Stage any pending incoming Receiving<Coin<T>> or AddressBalance into staged_balances first
        try {
          const incomingSrc = await collectIncomingAssetSources(oldVaultId, leg.coinType);
          appendStageAssetCalls(tx, {
            identityId: oldVaultId,
            coinType: leg.coinType,
            bagKey: leg.bagKey,
            coinObjects: incomingSrc.coinObjects,
            addressBalanceMist: incomingSrc.addressBalanceMist,
            packageId,
          });
        } catch {
          // Funds already staged in staged_balances
        }

        const optSentCoin = tx.moveCall({
          target: '0x1::option::none',
          typeArguments: [`0x2::transfer::Receiving<0x2::coin::Coin<${leg.coinType}>>`],
        });

        const [withdrawnCoin] = tx.moveCall(
          useCleanAbi
            ? {
                target: `${packageId}::vault::withdraw_with_proof`,
                typeArguments: [leg.coinType],
                arguments: [
                  tx.object(oldVaultId),
                  tx.pure.vector('u8', Array.from(Buffer.from(proofHex, 'hex'))),
                  tx.pure.vector('u8', Array.from(Buffer.from(publicInputsHex, 'hex'))),
                  tx.pure.vector('u8', Array.from(Buffer.from(nonceHex, 'hex'))),
                  tx.pure.u64(BigInt(leg.amountBase)),
                  optSentCoin,
                  tx.pure.address(leg.proofRecipient),
                  tx.object('0x6'),
                ],
              }
            : {
                target: `${packageId}::prototype::withdraw_with_proof_v2`,
                typeArguments: [leg.coinType],
                arguments: [
                  tx.object(oldVaultId),
                  tx.pure.vector('u8', Array.from(Buffer.from(proofHex, 'hex'))),
                  tx.pure.vector('u8', Array.from(Buffer.from(publicInputsHex, 'hex'))),
                  tx.pure.vector('u8', Array.from(Buffer.from(nonceHex, 'hex'))),
                  tx.pure.u64(BigInt(leg.amountBase)),
                  optSentCoin,
                  tx.pure.address(leg.proofRecipient),
                  tx.pure.string(leg.bagKey),
                  tx.object('0x6'),
                ],
              }
        );

        tx.transferObjects([withdrawnCoin], tx.pure.address(destinationAddress));
      }

      const execRes = await sponsorAndSignTransaction(tx, {
        include: { effects: true },
      });
      if (execRes.$kind === 'FailedTransaction') {
        throw new Error(
          `ZK sweep transaction failed on-chain: ${execRes.FailedTransaction.status.error?.message || 'Unknown Move abort'}`
        );
      }
      await suiClient.waitForTransaction({ result: execRes });
      const digest = execRes.Transaction.digest;
      const suiscanUrl = `${SUI_EXPLORER_BASE_URL}/tx/${digest}`;

      return {
        ok: true,
        digest,
        suiscanUrl,
        oldVaultId,
        destinationAddress,
        sweptHoldings: legs.map((l) => ({
          symbol: l.symbol,
          coinType: l.coinType,
          formattedBalance: l.formattedBalance,
          amountBase: l.amountBase,
        })),
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Prepares a Gas-Station-sponsored `iwallet::vault::owner_withdraw` sweep out of the caller's
   * existing Mainnet Vault (resolved via `user_records` or their reserved `.iwallet.sui` leaf)
   * signed directly by the vault's on-chain Passkey owner — ZERO ZK key required!
   */
  @Post('account/passkey-rebind/prepare-owner-sweep')
  @HttpCode(200)
  async preparePasskeyRebindOwnerSweep(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to prepare a Passkey owner balance sweep.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const rawDest = String(body?.destinationAddress || body?.recipient || '').trim();
      if (!rawDest) {
        throw new Error('Enter a destination Sui address (0x...) or @username to receive the balance.');
      }

      let destinationAddress = rawDest.toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(destinationAddress)) {
        const cleanedHandle = rawDest.replace(/^@/, '').trim().toLowerCase();
        const domain = cleanedHandle.includes('.')
          ? cleanedHandle
          : `${cleanedHandle}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
        const resolved = await resolveSuiNSName(domain).catch(() => null);
        if (resolved?.found && resolved.targetAddress && /^0x[0-9a-fA-F]{64}$/.test(resolved.targetAddress)) {
          destinationAddress = resolved.targetAddress.toLowerCase();
        } else {
          throw new Error(
            `Could not resolve destination "${rawDest}". Enter a valid 66-character Sui address (0x...) or active @username.`
          );
        }
      }

      const userRec = await getUserRecordByAddressOrEmail(cleanGmail);
      const latestAgent = await getLatestIWalletAgentForUser(cleanGmail).catch(() => null);
      const reserved = await getReservedSuinsSubnameForUser({
        gmail: cleanGmail,
        includeClaimed: true,
      }).catch(() => null);

      const allowedVaultIds = new Set(
        [
          latestAgent?.identity_id,
          userRec?.iwallet_identity_id,
          user.agentId,
          reserved?.mainnet_target_address,
        ]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter((v) => /^0x[0-9a-f]{16,}$/.test(v))
      );

      if (reserved?.subname) {
        const subRes = await resolveSuiNSName(
          `${reserved.subname}.${PLATFORM_SUINS_PARENT_DOMAIN}`
        ).catch(() => null);
        if (subRes?.found && subRes.targetAddress && /^0x[0-9a-fA-F]{16,}$/.test(subRes.targetAddress)) {
          allowedVaultIds.add(subRes.targetAddress.toLowerCase());
        }
      }

      const requestedVaultId = String(body?.oldVaultId || '').trim().toLowerCase();
      const oldVaultId = requestedVaultId
        ? allowedVaultIds.has(requestedVaultId)
          ? requestedVaultId
          : (() => {
              throw new Error('Requested vault does not belong to your signed-in Google account.');
            })()
        : Array.from(allowedVaultIds)[0] || '';

      if (!oldVaultId) {
        throw new Error('No existing Sui vault was found for your Google account.');
      }
      if (oldVaultId === destinationAddress) {
        throw new Error('Destination address cannot be the same vault being swept.');
      }

      const oldChain = await fetchOnChainIWalletForAddress(oldVaultId, undefined, {
        requireSpendCredentials: false,
      });
      if (!oldChain?.identityId || !oldChain.owner) {
        throw new Error(`Could not inspect on-chain Vault ${oldVaultId} on Sui.`);
      }

      const holdings = await getLiveVaultNonZeroHoldings(
        oldVaultId,
        oldChain.stagedBagId,
        oldChain.stagedBagSize ?? -1
      );
      if (holdings.length === 0) {
        throw new Error('No non-zero coin balances were found in this vault — nothing to sweep.');
      }

      const tx = new Transaction();
      const coinsToTransfer: any[] = [];
      const useCleanAbi = isCleanVaultAbi();

      for (const h of holdings) {
        appendStageAssetCalls(tx, {
          identityId: oldVaultId,
          coinType: h.coinType,
          bagKey: h.bagKey,
          coinObjects: h.receivingCoins,
          addressBalanceMist: BigInt(h.addressBalanceRaw || '0'),
        });

        const [withdrawnCoin] = tx.moveCall(
          useCleanAbi
            ? {
                target: `${IWALLET_PACKAGE_ID}::vault::owner_withdraw`,
                typeArguments: [h.coinType],
                arguments: [tx.object(oldVaultId), tx.pure.u64(BigInt(h.totalRaw))],
              }
            : {
                target: `${IWALLET_PACKAGE_ID}::prototype::owner_withdraw_v2`,
                typeArguments: [h.coinType],
                arguments: [
                  tx.object(oldVaultId),
                  tx.pure.u64(BigInt(h.totalRaw)),
                  tx.pure.string(h.bagKey),
                ],
              }
        );
        coinsToTransfer.push(withdrawnCoin);
      }

      tx.transferObjects(coinsToTransfer, tx.pure.address(destinationAddress));

      const txBytes = await buildUserSponsoredTransaction(tx, oldChain.owner, 60_000_000n);
      const txBytesBase64 = Buffer.from(txBytes).toString('base64');
      const txHashHex = crypto.createHash('sha256').update(txBytes).digest('hex');
      const exp = Date.now() + 5 * 60_000;

      const ownerSweepTicket = this.signRebindTicket({
        purpose: 'domain_passkey_owner_sweep',
        gmail: cleanGmail,
        oldVaultId,
        ownerAddress: oldChain.owner,
        destinationAddress,
        txHashHex,
        holdings: holdings.map((h) => ({
          symbol: h.symbol,
          coinType: h.coinType,
          formattedBalance: h.formattedBalance,
          amountBase: h.totalRaw,
        })),
        exp,
      });

      return {
        ok: true,
        ownerSweepTicket,
        oldVaultId,
        ownerAddress: oldChain.owner,
        destinationAddress,
        txBytesBase64,
        expiresAt: new Date(exp).toISOString(),
        holdings: holdings.map((h) => ({
          symbol: h.symbol,
          coinType: h.coinType,
          formattedBalance: h.formattedBalance,
          amountBase: h.totalRaw,
        })),
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }

  /**
   * Co-signs a Passkey-owner-signed `owner_withdraw` sweep PTB with the Gas Station (0 gas)
   * and executes it on Sui Mainnet — works on whichever domain created the vault's Passkey.
   */
  @Post('account/passkey-rebind/execute-owner-sweep')
  @HttpCode(200)
  async executePasskeyRebindOwnerSweep(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      if (!user.gmail || (user.method !== 'google' && user.method !== 'email')) {
        throw new Error('Account sign-in is required to execute a Passkey owner balance sweep.');
      }
      const cleanGmail = user.gmail.trim().toLowerCase();
      const ownerSweepTicket = String(body?.ownerSweepTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!ownerSweepTicket || !txBytesBase64 || !passkeySignature) {
        throw new Error('ownerSweepTicket, txBytesBase64, and passkeySignature are required.');
      }

      const ticket = this.verifyRebindTicket(ownerSweepTicket);
      if (ticket.purpose !== 'domain_passkey_owner_sweep' || ticket.gmail !== cleanGmail) {
        throw new Error('Owner sweep ticket does not belong to your signed-in Google account.');
      }

      const txBytes = new Uint8Array(Buffer.from(txBytesBase64, 'base64'));
      const txHashHex = crypto.createHash('sha256').update(txBytes).digest('hex');
      if (txHashHex !== String(ticket.txHashHex || '')) {
        throw new Error('Transaction bytes do not match the prepared sweep ticket.');
      }

      const execRes = await submitUserSponsoredTransaction(txBytes, passkeySignature);
      if (execRes.$kind === 'FailedTransaction') {
        throw new Error(
          `Passkey owner sweep failed on-chain: ${execRes.FailedTransaction.status.error?.message || 'Unknown Move abort'}`
        );
      }
      await suiClient.waitForTransaction({ result: execRes });
      const digest = execRes.Transaction.digest;
      const suiscanUrl = `${SUI_EXPLORER_BASE_URL}/tx/${digest}`;

      return {
        ok: true,
        digest,
        suiscanUrl,
        oldVaultId: String(ticket.oldVaultId),
        destinationAddress: String(ticket.destinationAddress),
        sweptHoldings: Array.isArray(ticket.holdings) ? ticket.holdings : [],
      };
    } catch (err) {
      this.toBadRequest(err);
    }
  }
}
