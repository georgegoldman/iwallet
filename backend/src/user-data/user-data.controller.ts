import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpException,
  OnModuleInit,
  Optional,
  Post,
  Query,
} from '@nestjs/common';
import { client as suiClient, getAgentPortfolio } from '../index.js';
import { Public } from '../auth/auth.guard.js';
import { currentUser, requireUser } from '../auth/user-context.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { ChatEventStreamService } from '../chat-dag/chat-event-stream.service.js';
import { SupabaseChatDagStore } from '../chat-dag/chat-dag.store.js';
import { resolveCanonicalRoomKey } from '../chat-dag/chat-dag.extractor.js';
import {
  getLatestPolicyFromDb,
  getRecentAssetTransfers,
  getIWalletAgentsForUser,
  getTransactionTimestampsByDigests,
} from '../db.js';
import {
  enrichPersistedChatMessages,
  extractDirectMessageTimestampMs,
  extractMessageTxDigests,
  hasAnyUndatedMessages,
} from './message-timestamps.js';
import {
  getUserAgentVoiceIdentity,
  getUserChainNetworksFromDb,
  getUserRecordByAddressOrEmail,
  isAgentCallNameAvailable,
  isSupabaseChatMessagesWriteEnabled,
  normalizeUserChainNetworks,
  saveUserAgentVoiceIdentity,
  saveUserChainNetworksToDb,
  saveUserRecordToDb,
  verifyUserSuinsOnChain,
} from '../user_data.js';
import {
  normalizeUserVoicePersona,
  normalizeUserVoiceSettings,
} from '../live-voice/voice-persona.js';
import {
  SUI_NETWORK,
  getAllSolanaEnvironmentConfigs,
  getAllStellarEnvironmentConfigs,
  getAllSuiEnvironmentConfigs,
  getSolanaCluster,
  getSolanaEnvironmentConfig,
  getSolanaExplorerClusterQuery,
  getSolanaRpcUrl,
  getStellarEnvironmentConfig,
  getStellarExplorerBaseUrl,
  getStellarNetwork,
  getStellarRpcUrl,
  getSuiEnvironmentConfig,
  getSuiExplorerBaseUrl,
  getSuiRpcUrl,
  type SolanaClusterId,
  type StellarNetworkId,
  type SuiNetworkId,
} from '../utils/constants.js';
import { isSupabaseChatDagEnabled } from '../chat-dag/chat-dag.controller.js';
import { PLATFORM_SUINS_PARENT_DOMAIN, isVerifiedPasskeyBinding } from '../iwallet_zk.js';
import { listOnChainPlatformUsers } from '../suins_match.js';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim());
const nz = (v: string): string | null => (v ? v : null);
const jsonString = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
};
const parseJson = (s: string | null | undefined, fallback: unknown): unknown => {
  if (!s || !s.trim() || s === '{}' || s === 'null') return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};

// Immutable Sui on-chain checkpoint timestamps cached by tx digest (bounded LRU)
const onChainDigestTimestampCache = new Map<string, number>();
const MAX_CACHED_DIGEST_TIMESTAMPS = 500;
const MAX_RPC_DIGEST_LOOKUPS_PER_REQ = 15;

async function resolveOnChainDigestTimestamps(
  digests: ReadonlyArray<string>,
  existingMap: Map<string, number>
): Promise<void> {
  const missing: string[] = [];
  for (const raw of digests) {
    const d = String(raw || '').trim();
    if (!d || existingMap.has(d)) continue;
    const cached = onChainDigestTimestampCache.get(d);
    if (cached !== undefined) {
      existingMap.set(d, cached);
      continue;
    }
    if (!missing.includes(d)) missing.push(d);
    if (missing.length >= MAX_RPC_DIGEST_LOOKUPS_PER_REQ) break;
  }

  if (missing.length === 0) return;

  await Promise.all(
    missing.map(async (digest) => {
      try {
        const res = await Promise.race([
          suiClient.getTransaction({ digest }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
        ]);
        const txObj =
          res && typeof res === 'object'
            ? (res as any).Transaction || (res as any).FailedTransaction
            : null;
        const rawTs = txObj?.timestampMs;
        const parsedMs =
          typeof rawTs === 'number'
            ? rawTs
            : typeof rawTs === 'string' && /^\d+$/.test(rawTs)
              ? Number(rawTs)
              : NaN;
        if (Number.isFinite(parsedMs) && parsedMs > 0) {
          existingMap.set(digest, parsedMs);
          if (onChainDigestTimestampCache.size >= MAX_CACHED_DIGEST_TIMESTAMPS) {
            const oldestKey = onChainDigestTimestampCache.keys().next().value;
            if (oldestKey) onChainDigestTimestampCache.delete(oldestKey);
          }
          onChainDigestTimestampCache.set(digest, parsedMs);
        }
      } catch {
        // Non-fatal: skip digests unavailable on current RPC node
      }
    })
  );
}

/**
 * Off-chain user state routes: /api/user-records, /api/agent-voice-identity, /api/balances.
 */
@Controller('api')
export class UserDataController implements OnModuleInit {
  constructor(
    @Optional() private readonly vaultGateway?: VaultEventsGateway,
    @Optional() private readonly chatEventStream?: ChatEventStreamService,
    @Optional() private readonly chatDagStore?: SupabaseChatDagStore
  ) {}

  onModuleInit(): void {
    // Non-blocking warm-up so typing `@` in the composer opens instantaneously.
    void listOnChainPlatformUsers().catch((err) => {
      console.warn(
        '[UserDataController] platform user cache pre-warm skipped:',
        err instanceof Error ? err.message : String(err)
      );
    });
  }

  @Get('user-records')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getUserRecords(@Query() _query: Record<string, string | undefined>) {
    // Always the authenticated caller's own records (query params are ignored)
    const user = requireUser();
    const userAddress = user.address;
    const gmail = user.gmail;

    const record =
      (userAddress ? await getUserRecordByAddressOrEmail(userAddress) : null) ||
      (user.agentId ? await getUserRecordByAddressOrEmail(user.agentId) : null) ||
      (gmail ? await getUserRecordByAddressOrEmail(gmail) : null);
    const lookupAddr = userAddress || record?.user_address || user.agentId || '';

    const voice = await getUserAgentVoiceIdentity(lookupAddr, gmail);
    const parsedMessagesRaw = parseJson(record?.chat_messages_json, []);
    let messages: Array<Record<string, any>> = Array.isArray(parsedMessagesRaw)
      ? (parsedMessagesRaw as Array<Record<string, any>>)
      : [];

    if (messages.length > 0 && hasAnyUndatedMessages(messages)) {
      try {
        const roomKey = resolveCanonicalRoomKey({
          userAddress: lookupAddr,
          gmail,
          vaultId: record?.iwallet_identity_id || user.agentId,
        });
        const undatedDigests: string[] = [];
        for (const m of messages) {
          if (m && typeof m === 'object' && extractDirectMessageTimestampMs(m) === null) {
            for (const d of extractMessageTxDigests(m)) {
              if (!undatedDigests.includes(d)) undatedDigests.push(d);
            }
          }
        }

        const [dagNodes, txTimestampsByDigest] = await Promise.all([
          roomKey && this.chatDagStore && isSupabaseChatDagEnabled()
            ? this.chatDagStore.listRoomTimestampHints(roomKey, 500).catch(() => [])
            : Promise.resolve([]),
          undatedDigests.length > 0
            ? getTransactionTimestampsByDigests(undatedDigests).catch(() => new Map<string, number>())
            : Promise.resolve(new Map<string, number>()),
        ]);

        if (undatedDigests.length > 0) {
          await resolveOnChainDigestTimestamps(undatedDigests, txTimestampsByDigest);
        }

        const enriched = enrichPersistedChatMessages(messages, {
          dagNodes,
          txTimestampsByDigest,
        });
        messages = enriched.messages;

        if (enriched.enrichedCount > 0 && record?.user_address && isSupabaseChatMessagesWriteEnabled()) {
          // Persist recovered `createdAtMs` asynchronously only when Supabase chat writes are explicitly enabled
          void saveUserRecordToDb({
            userAddress: record.user_address,
            gmailEmail: record.gmail_email || nz(gmail),
            chatMessagesJson: JSON.stringify(messages),
          }).catch(() => {
            // Non-fatal background persistence
          });
        }
      } catch (err) {
        console.warn(
          '[UserDataController] legacy message timestamp enrichment skipped:',
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const canonicalRoomKey = resolveCanonicalRoomKey({
      userAddress: record?.user_address || lookupAddr,
      gmail: gmail || record?.gmail_email,
      vaultId: record?.iwallet_identity_id || user.agentId,
    });

    const parsedPreferences = parseJson(record?.preferences_json, {}) as Record<string, any>;
    return {
      ok: true,
      userAddress: lookupAddr,
      canonicalRoomKey: canonicalRoomKey || null,
      userRecord: record,
      agentCallName: voice.callName || null,
      agentPronunciation: voice.pronunciation || null,
      agents: lookupAddr ? await getIWalletAgentsForUser(lookupAddr) : [],
      latestPolicyId: await getLatestPolicyFromDb(lookupAddr),
      recentTransfers: await getRecentAssetTransfers(10, lookupAddr),
      messages,
      latestReceipt: parseJson(record?.latest_receipt_json, null),
      preferences: parsedPreferences,
      voicePersona: normalizeUserVoicePersona(parsedPreferences?.voicePersona || null),
      voiceSettings: normalizeUserVoiceSettings(parsedPreferences?.voiceSettings || null),
      chainNetworks: normalizeUserChainNetworks(parsedPreferences?.chainNetworks || null),
    };
  }

  @Get('chain-networks')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getChainNetworks() {
    const user = requireUser();
    const rawNetworks = await getUserChainNetworksFromDb(
      user.address,
      user.gmail,
      user.agentId
    );
    const suiEnvs = getAllSuiEnvironmentConfigs();
    const solanaEnvs = getAllSolanaEnvironmentConfigs();
    const stellarEnvs = getAllStellarEnvironmentConfigs();
    const chainNetworks = {
      sui: suiEnvs[rawNetworks.sui]?.configured ? rawNetworks.sui : SUI_NETWORK,
      solana: solanaEnvs[rawNetworks.solana]?.configured ? rawNetworks.solana : getSolanaCluster(),
      stellar: stellarEnvs[rawNetworks.stellar]?.configured
        ? rawNetworks.stellar
        : getStellarNetwork(),
    };
    return {
      ok: true,
      chainNetworks,
      serverDefaults: {
        sui: SUI_NETWORK,
        solana: getSolanaCluster(),
        stellar: getStellarNetwork(),
      },
      deployments: {
        sui: suiEnvs,
        solana: solanaEnvs,
        stellar: stellarEnvs,
      },
      endpoints: {
        sui: {
          devnet: { rpcUrl: getSuiRpcUrl('devnet'), explorerUrl: getSuiExplorerBaseUrl('devnet') },
          testnet: { rpcUrl: getSuiRpcUrl('testnet'), explorerUrl: getSuiExplorerBaseUrl('testnet') },
          mainnet: { rpcUrl: getSuiRpcUrl('mainnet'), explorerUrl: getSuiExplorerBaseUrl('mainnet') },
        },
        solana: {
          devnet: {
            rpcUrl: getSolanaRpcUrl('devnet'),
            explorerUrl: `https://explorer.solana.com${getSolanaExplorerClusterQuery('devnet')}`,
          },
          testnet: {
            rpcUrl: getSolanaRpcUrl('testnet'),
            explorerUrl: `https://explorer.solana.com${getSolanaExplorerClusterQuery('testnet')}`,
          },
          'mainnet-beta': {
            rpcUrl: getSolanaRpcUrl('mainnet-beta'),
            explorerUrl: 'https://explorer.solana.com',
          },
        },
        stellar: {
          testnet: {
            rpcUrl: getStellarRpcUrl('testnet'),
            explorerUrl: getStellarExplorerBaseUrl('testnet'),
          },
          mainnet: {
            rpcUrl: getStellarRpcUrl('mainnet'),
            explorerUrl: getStellarExplorerBaseUrl('mainnet'),
          },
        },
      },
    };
  }

  @Post('chain-networks')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async saveChainNetworks(
    @Body() body: { sui?: SuiNetworkId; solana?: SolanaClusterId; stellar?: StellarNetworkId }
  ) {
    try {
      const user = requireUser();
      if (body?.sui) {
        const targetSui = getSuiEnvironmentConfig(body.sui);
        if (!targetSui.configured) {
          const label =
            body.sui === 'mainnet' ? 'Mainnet' : body.sui === 'devnet' ? 'Devnet' : 'Testnet';
          return {
            ok: false,
            unavailable: true,
            error: `Sui ${label} is not available yet. Stay tuned — we'll notify you as soon as Sui ${label} launches.`,
          };
        }
      }
      if (body?.solana) {
        const targetSol = getSolanaEnvironmentConfig(body.solana);
        if (!targetSol.configured) {
          const label =
            body.solana === 'mainnet-beta'
              ? 'Mainnet'
              : body.solana === 'testnet'
                ? 'Testnet'
                : 'Devnet';
          return {
            ok: false,
            unavailable: true,
            error: `Solana ${label} is not available yet. Stay tuned — we'll notify you as soon as Solana ${label} launches.`,
          };
        }
      }
      if (body?.stellar) {
        const targetStellar = getStellarEnvironmentConfig(body.stellar);
        if (!targetStellar.configured) {
          const label = body.stellar === 'mainnet' ? 'Mainnet' : 'Testnet';
          return {
            ok: false,
            unavailable: true,
            error: `Stellar ${label} is not available yet. Stay tuned — we'll notify you as soon as Stellar ${label} launches.`,
          };
        }
      }
      const chainNetworks = await saveUserChainNetworksToDb(
        user.address,
        user.gmail,
        body || {},
        user.agentId
      );
      const activeSuiEnv = getSuiEnvironmentConfig(chainNetworks.sui);
      const activeSolanaEnv = getSolanaEnvironmentConfig(chainNetworks.solana);
      const activeStellarEnv = getStellarEnvironmentConfig(chainNetworks.stellar);
      return {
        ok: true,
        chainNetworks,
        deployments: {
          sui: getAllSuiEnvironmentConfigs(),
          solana: getAllSolanaEnvironmentConfigs(),
          stellar: getAllStellarEnvironmentConfigs(),
        },
        activeEndpoints: {
          sui: {
            network: chainNetworks.sui,
            rpcUrl: activeSuiEnv.rpcUrl,
            explorerUrl: activeSuiEnv.explorerBaseUrl,
            packageId: activeSuiEnv.iwalletPackageId,
            configured: activeSuiEnv.configured,
            missingEnvKeys: activeSuiEnv.missingEnvKeys,
          },
          solana: {
            cluster: chainNetworks.solana,
            rpcUrl: activeSolanaEnv.rpcUrl,
            explorerUrl: activeSolanaEnv.explorerBaseUrl,
            vaultProgramId: activeSolanaEnv.vaultProgramId,
            ptbRouterProgramId: activeSolanaEnv.ptbRouterProgramId,
            configured: activeSolanaEnv.configured,
            missingEnvKeys: activeSolanaEnv.missingEnvKeys,
          },
          stellar: {
            network: chainNetworks.stellar,
            rpcUrl: activeStellarEnv.rpcUrl,
            explorerUrl: activeStellarEnv.explorerBaseUrl,
            factoryContractId: activeStellarEnv.factoryContractId,
            vaultWasmHash: activeStellarEnv.vaultWasmHash,
            configured: activeStellarEnv.configured,
            missingEnvKeys: activeStellarEnv.missingEnvKeys,
          },
        },
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('user-records')
  @HttpCode(200)
  async saveUserRecords(
    @Body() body: Record<string, any>,
    @Headers('x-session-id') originSessionIdHeader?: string
  ) {
    try {
      // Records are only ever written for the authenticated caller (body identity fields are ignored)
      const user = requireUser();
      const gmail = user.gmail;
      const existingRec =
        (user.address ? await getUserRecordByAddressOrEmail(user.address) : null) ||
        (user.agentId ? await getUserRecordByAddressOrEmail(user.agentId) : null) ||
        (gmail ? await getUserRecordByAddressOrEmail(gmail) : null);
      const userAddress =
        existingRec?.user_address ||
        user.address ||
        user.agentId ||
        (gmail ? `gmail:${gmail.toLowerCase()}` : '');
      if (!userAddress) {
        throw new HttpException(
          {
            ok: false,
            error: 'Sign in with Google first before persisting user records.',
          },
          400
        );
      }

      const requestedSuins = str(body.iwalletSuinsName);
      const agentCallName = str(body.agentCallName);
      const agentPronunciation = str(body.agentPronunciation) || agentCallName;

      // Strictly block storing any username/SuiNS name unless verified on-chain for this user
      let verifiedSuinsName: string | null = null;
      let verifiedCallName: string | null = null;
      const usernameCandidate = requestedSuins || agentCallName;
      if (usernameCandidate) {
        const onChainCheck = await verifyUserSuinsOnChain(usernameCandidate, userAddress, gmail).catch(
          () => ({ verified: false, subDomain: '', targetAddress: null, reason: '' })
        );
        if (onChainCheck.verified) {
          verifiedSuinsName = onChainCheck.subDomain;
          verifiedCallName = agentCallName || null;
        }
      }

      const existingPrefs = parseJson(existingRec?.preferences_json, {}) as Record<string, any>;
      const bodyPrefs = parseJson(jsonString(body.preferences), {}) as Record<string, any>;
      const mergedPrefs = { ...existingPrefs, ...bodyPrefs };
      const hasVerifiedPasskey = isVerifiedPasskeyBinding({
        passkeyAddress: userAddress,
        passkeyPublicKey: mergedPrefs.passkeyPublicKey,
        passkeyCredentialId: mergedPrefs.passkeyCredentialId,
      });
      const requestedAuthMode = str(body.authMode);
      const safeAuthMode =
        requestedAuthMode === 'google-passkey' && !hasVerifiedPasskey
          ? null
          : nz(requestedAuthMode);

      const persistChatToSupabase = isSupabaseChatMessagesWriteEnabled();

      await saveUserRecordToDb({
        userAddress,
        gmailEmail: nz(gmail),
        authMode: safeAuthMode,
        iwalletAgentName: nz(str(body.iwalletAgentName)),
        iwalletIdentityId: nz(str(body.iwalletIdentityId)),
        iwalletSuinsName: verifiedSuinsName,
        agentCallName: verifiedCallName,
        agentPronunciation: verifiedCallName ? nz(agentPronunciation) : null,
        activePolicyId: nz(str(body.activePolicyId)),
        maxBudgetSui: nz(str(body.maxBudgetSui)),
        gasStationTxDigest: nz(str(body.gasStationTxDigest)),
        chatMessagesJson: persistChatToSupabase ? nz(jsonString(body.messages)) : null,
        latestReceiptJson: body.latestReceipt ? nz(jsonString(body.latestReceipt)) : null,
        clearLatestReceipt: 'latestReceipt' in body && body.latestReceipt === null,
        // Pass ONLY `bodyPrefs` so `saveUserRecordToDb` performs lock-protected deep-merge against the latest DB row!
        preferencesJson:
          Object.keys(bodyPrefs).length > 0 ? JSON.stringify(bodyPrefs) : null,
      });

      if (verifiedCallName) {
        try {
          await saveUserAgentVoiceIdentity(
            userAddress,
            gmail,
            verifiedCallName,
            agentPronunciation
          );
        } catch {
          // already persisted via the user record above
        }
      }

      const updatedRecord = await getUserRecordByAddressOrEmail(userAddress);

      // Broadcast real-time conversation directory updates (new threads, titles, pins, deletions)
      // to all other open devices belonging to the same authenticated user.
      const hasConvPrefUpdate =
        Array.isArray(bodyPrefs.chatConversations) || Array.isArray(bodyPrefs.deletedConversationIds);
      if (hasConvPrefUpdate) {
        const updatedPrefs = parseJson(updatedRecord?.preferences_json, {}) as Record<string, any>;
        const prevConvSig = JSON.stringify({
          c: existingPrefs.chatConversations || [],
          d: existingPrefs.deletedConversationIds || [],
        });
        const nextConvSig = JSON.stringify({
          c: updatedPrefs.chatConversations || [],
          d: updatedPrefs.deletedConversationIds || [],
        });
        if (prevConvSig !== nextConvSig) {
          this.vaultGateway?.notifyUserChatUpdated({
            gmail: gmail || updatedRecord?.gmail_email || null,
            address: updatedRecord?.user_address || userAddress,
            identityId:
              str(body.iwalletIdentityId) ||
              updatedRecord?.iwallet_identity_id ||
              existingRec?.iwallet_identity_id ||
              user.agentId,
            source: 'conversations_sync',
            originSessionId: nz(str(originSessionIdHeader)),
          });
        }
      }

      if (persistChatToSupabase && Array.isArray(body.messages) && body.messages.length > 0) {
        const prevMessagesRaw = existingRec?.chat_messages_json || '';
        const nextMessagesRaw = updatedRecord?.chat_messages_json || '';
        const messagesChanged = prevMessagesRaw !== nextMessagesRaw;

        if (messagesChanged) {
          // Only ingest genuinely new messages into the Chat DAG stream (instead of re-ingesting
          // all 600 historical rows on every client sync save).
          const prevParsed = parseJson(prevMessagesRaw, []);
          const nextParsed = parseJson(nextMessagesRaw, []);
          const prevIds = new Set<string>();
          const prevSigs = new Map<string, number>();
          if (Array.isArray(prevParsed)) {
            for (const m of prevParsed) {
              if (!m || typeof m !== 'object') continue;
              const id = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : '';
              if (id) prevIds.add(id);
              const sig = `${String(m.role || '').toLowerCase()}::${String(m.text || '').trim()}`;
              prevSigs.set(sig, (prevSigs.get(sig) ?? 0) + 1);
            }
          }
          const deltaMessages: Array<Record<string, any>> = [];
          if (Array.isArray(nextParsed)) {
            for (const m of nextParsed) {
              if (!m || typeof m !== 'object') continue;
              const id = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : '';
              if (id && prevIds.has(id)) continue;
              const sig = `${String(m.role || '').toLowerCase()}::${String(m.text || '').trim()}`;
              const rem = prevSigs.get(sig) ?? 0;
              if (!id && rem > 0) {
                prevSigs.set(sig, rem - 1);
                continue;
              }
              deltaMessages.push(m);
            }
          }

          const roomKey = resolveCanonicalRoomKey({
            userAddress,
            gmail,
            vaultId: str(body.iwalletIdentityId) || existingRec?.iwallet_identity_id || user.agentId,
          });
          if (roomKey && this.chatEventStream && deltaMessages.length > 0) {
            this.chatEventStream.emit({
              type: 'CLIENT_MESSAGES_SYNCED',
              roomKey,
              userAddress,
              userGmail: nz(gmail),
              vaultId:
                str(body.iwalletIdentityId) || existingRec?.iwallet_identity_id || user.agentId || null,
              source: 'client_sync',
              messages: deltaMessages,
            });
          }
          const originSessionId = nz(str(originSessionIdHeader));
          this.vaultGateway?.notifyUserChatUpdated({
            gmail,
            address: userAddress,
            identityId:
              str(body.iwalletIdentityId) || existingRec?.iwallet_identity_id || user.agentId,
            source: 'client_sync',
            originSessionId,
          });
        }
      }

      return { ok: true, userRecord: updatedRecord };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Get('agent-voice-identity')
  async getAgentVoiceIdentity(@Query() query: Record<string, string | undefined>) {
    const checkName = str(query.checkName);
    const user = requireUser();
    const address = user.address;
    const gmail = user.gmail;

    if (checkName) {
      const result = await isAgentCallNameAvailable(checkName, address, gmail);
      return {
        ok: true,
        checkName,
        available: result.available,
        reason: result.reason,
        verifiedOnChain: result.verifiedOnChain,
        existingTargetAddress: result.existingTargetAddress || null,
        existingNftId: result.existingNftId || null,
        suinsExplorerUrl: result.suinsExplorerUrl || null,
      };
    }
    const voice = await getUserAgentVoiceIdentity(address, gmail);
    return {
      ok: true,
      address,
      gmail,
      agentCallName: voice.callName || null,
      agentPronunciation: voice.pronunciation || null,
    };
  }

  @Post('agent-voice-identity')
  @HttpCode(200)
  async saveAgentVoiceIdentity(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const userAddress = user.address;
      const gmail = user.gmail;
      const callName = str(body.agentCallName);
      const pronunciation = str(body.agentPronunciation) || callName;
      await saveUserAgentVoiceIdentity(userAddress, gmail, callName, pronunciation);
      return {
        ok: true,
        userAddress,
        gmail,
        agentCallName: callName,
        agentPronunciation: pronunciation,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Public()
  @Get('platform-users')
  async getPlatformUsers(@Query('q') q?: string) {
    const caller = currentUser();
    const users = await listOnChainPlatformUsers({
      query: q,
      callerAddress: caller?.address,
      callerAgentId: caller?.agentId,
      includeAliases: Boolean(caller),
    });
    return {
      ok: true,
      parentDomain: PLATFORM_SUINS_PARENT_DOMAIN,
      users,
    };
  }

  @Get('balances')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getBalances() {
    const user = requireUser();
    const portfolio = await getAgentPortfolio(user.agentId || user.address || user.gmail);
    return {
      ok: true,
      address: portfolio.identityId || user.address,
      identityId: portfolio.identityId,
      suinsName: portfolio.suinsName,
      sui: portfolio.sui,
      usdc: portfolio.usdc,
      tokens: portfolio.tokens,
    };
  }
}
