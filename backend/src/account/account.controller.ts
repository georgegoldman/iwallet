import { Body, Controller, Get, HttpCode, HttpException, Post } from '@nestjs/common';
import {
  fetchOnChainIWalletForAddress,
  onboardGooglePasskeyUser,
  resolveSuiNSName,
} from '../index.js';
import { getLatestIWalletAgentForUser, getProtocolObjectId } from '../db.js';
import {
  getUserAgentVoiceIdentity,
  getUserRecordByAddressOrEmail,
  saveUserAgentVoiceIdentity,
} from '../user_data.js';
import {
  PLATFORM_SUINS_PARENT_DOMAIN,
  getAgentCustodyMode,
  isVerifiedPasskeyBinding,
} from '../iwallet_zk.js';
import { AuthService } from '../auth/auth.service.js';
import { requireUser } from '../auth/user-context.js';
import { gasStationAddress } from '../gas-station/gas-station.service.js';
import { type ExecutionReceipt } from '../agent/receipts.js';

@Controller('api')
export class AccountController {
  constructor(private readonly auth: AuthService) {}

  /**
   * Returns the authenticated Google user's non-custodial Passkey owner address and
   * on-chain verified Agent `IIdentityV2` object (plus `.iwallet.sui` subdomain), if onboarded.
   */
  @Get('user-account')
  async userAccount() {
    try {
      const user = requireUser();
      const [agentRow, userRec] = await Promise.all([
        (user.gmail ? getLatestIWalletAgentForUser(user.gmail) : Promise.resolve(undefined)).then(
          (r) => r || (user.address ? getLatestIWalletAgentForUser(user.address) : undefined)
        ),
        (user.gmail ? getUserRecordByAddressOrEmail(user.gmail) : Promise.resolve(null)).then(
          (r) => r || (user.address ? getUserRecordByAddressOrEmail(user.address) : null)
        ),
      ]);

      const candidateIds = Array.from(
        new Set(
          [agentRow?.identity_id, userRec?.iwallet_identity_id, user.agentId].filter(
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

      for (const candidateId of candidateIds) {
        const onChain = await fetchOnChainIWalletForAddress(candidateId).catch(() => null);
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
          if (!passkeyOk || custodyMode !== 'user-machine') {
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

          return {
            ok: true,
            exists: true,
            onChainVerified: true,
            account: {
              gmail: user.gmail || agentRow?.authorized_gmail || userRec?.gmail_email || '',
              name: user.name || null,
              picture: user.picture || null,
              passkeyAddress,
              owner: onChain.owner,
              ownerMatchesPasskey: true,
              custodyMode,
              requiresClientZkProof: true,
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
                ? `https://suiscan.xyz/testnet/object/${suinsNftId}`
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

      return {
        ok: true,
        exists: false,
        onChainVerified: false,
        passkeyAddress: null,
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
        identityHashHex,
        identityHashDec,
        identityHashLeHex,
        vkBytesHex,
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

      if (zkSecret || zk_secret || w || salt) {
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

      const budgetCapMist = BigInt(Math.floor(Number(budgetCapSui || 0.5) * 1_000_000_000));
      const onboarded = await onboardGooglePasskeyUser({
        gmail: user.gmail,
        passkeyAddress: String(passkeyAddress || ''),
        passkeyPublicKey: String(passkeyPublicKey),
        passkeyCredentialId: String(passkeyCredentialId),
        identityHashHex: identityHashHex ? String(identityHashHex) : undefined,
        identityHashDec: identityHashDec ? String(identityHashDec) : undefined,
        identityHashLeHex: identityHashLeHex ? String(identityHashLeHex) : undefined,
        vkBytesHex: vkBytesHex ? String(vkBytesHex) : undefined,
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
        method: 'google',
      });

      const onChain = await fetchOnChainIWalletForAddress(onboarded.iwalletIdentityId).catch(
        () => null
      );

      const receipt: ExecutionReceipt = {
        type: 'POLICY',
        title: `Agent iWallet Onboarding Receipt — ${onboarded.gmail}`,
        subtitle: `IIdentityV2 Created (Owner = Passkey) • SuiNS Assigned • User-Machine Poseidon Custody`,
        status: 'CONFIRMED',
        timestamp: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        summarySteps: [
          `Authenticated ${onboarded.gmail} via Google OAuth`,
          `Created non-custodial Passkey owner (${onboarded.passkeyAddress.slice(0, 8)}...${onboarded.passkeyAddress.slice(-4)})`,
          `Generated Poseidon secret (zk_secret, salt, w) exclusively on your device — only public commitment sent`,
          `Deployed Agent IIdentityV2 (${onboarded.iwalletIdentityId.slice(0, 8)}...${onboarded.iwalletIdentityId.slice(-4)}) on Sui Testnet with owner = Passkey`,
          `Assigned SuiNS subdomain "${onboarded.iwalletSuinsName}" directly to IIdentityV2`,
        ],
        metrics: [
          { label: 'Google Account', value: onboarded.gmail },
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
                  suiscanUrl: `https://suiscan.xyz/testnet/tx/${onboarded.createDigest}`,
                },
              ]
            : []),
          ...(onboarded.gasStationTxDigest && onboarded.gasStationTxDigest !== onboarded.createDigest
            ? [
                {
                  label: 'Assign SuiNS Subdomain Tx',
                  digest: String(onboarded.gasStationTxDigest),
                  suiscanUrl: `https://suiscan.xyz/testnet/tx/${onboarded.gasStationTxDigest}`,
                },
              ]
            : []),
        ],
        objects: [
          {
            label: `Agent IIdentityV2 (${onboarded.iwalletSuinsName || onboarded.iwalletAgentName})`,
            id: onboarded.iwalletIdentityId,
            suiscanUrl: `https://suiscan.xyz/testnet/object/${onboarded.iwalletIdentityId}`,
          },
          ...(onboarded.iwalletSuinsNftId
            ? [
                {
                  label: `SuiNS NFT (${onboarded.iwalletSuinsName})`,
                  id: onboarded.iwalletSuinsNftId,
                  suiscanUrl: `https://suiscan.xyz/testnet/object/${onboarded.iwalletSuinsNftId}`,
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
}
