import { Controller, Get, Header, HttpException, Optional, Query } from '@nestjs/common';
import { AllowAgent, Public } from '../auth/auth.guard.js';
import { currentUser, requireUser } from '../auth/user-context.js';
import {
  LAUNCHPAD_PACKAGE_ID,
  agentKeypair,
  agentAddress,
  client as suiClient,
  getAgentPortfolio,
  fetchOnChainIWalletForAddress,
  deriveDefaultBotNameForUser,
  fetchActivePolicyFromChain,
} from '../index.js';
import {
  PLATFORM_SUINS_PARENT_DOMAIN,
  SUI_COIN_TYPE,
  collectIncomingAssetSources,
  getAgentCustodyMode,
  isPasskeyManagedCustodyMode,
  isVerifiedPasskeyBinding,
  listStagedBalanceBagEntries,
  readCanonicalStagedBalanceMist,
  resolveSuiNSName,
} from '../iwallet_zk.js';
import {
  getLatestPolicyFromDb,
  getLatestLaunchedToken,
  getAllLaunchedTokens,
  getAllProtocolObjects,
  getTradesForTunnel,
} from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  IWALLET_VAULT_ABI,
  SUI_ACTIVE_USDC_TYPE,
  SUI_EXPLORER_BASE_URL,
  SUI_NETWORK,
} from '../utils/constants.js';
import { PORT } from '../config.js';
import { AgentService } from '../agent/agent.service.js';
import { fetchRealtimeSuiPrice } from '../price/sui-price.js';
import {
  analyzeSuiMarket,
  inspectSuiTrades,
  monitorSuiMarket,
  type AnalysisTimeframe,
  type SuiMarketMonitorCategory,
} from '../market/sui-market-intel.js';
import {
  analyzeSuiNft,
  inspectSuiNftTrades,
  monitorSuiNfts,
} from '../market/sui-nft-intel.js';
import {
  buildOnChainEChartsLineSpec,
  type EChartsLineMetric,
  type EChartsLineVariant,
} from '../market/sui-echarts-line.js';
import { VaultEventListenerService } from '../vault-worker/vault-event-listener.service.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { buildBackendReleaseTelemetry } from './release-telemetry.js';

@Controller('api')
export class StatusController {
  constructor(
    private readonly agent: AgentService,
    @Optional() private readonly vaultListener?: VaultEventListenerService,
    @Optional() private readonly vaultGateway?: VaultEventsGateway
  ) {}

  @Public()
  @Get('app-version')
  appVersion() {
    const telemetry = buildBackendReleaseTelemetry(this.agent.tools);
    return {
      ok: true,
      ...telemetry,
      backendBootId: telemetry.buildId,
    };
  }

  @Get('status')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async status() {
    // Everything here is scoped to the authenticated caller (no ?address / ?gmail / "last user" state)
    const user = requireUser();
    const connectedAddr = user.address;
    const connectedGmail = user.gmail;
    const effectiveAddr = user.agentId || connectedAddr || connectedGmail;
    const userRec =
      (connectedGmail ? await getUserRecordByAddressOrEmail(connectedGmail) : null) ||
      (connectedAddr ? await getUserRecordByAddressOrEmail(connectedAddr) : null);
    const [userIWallet, onChainPolicy] = await Promise.all([
      effectiveAddr ? fetchOnChainIWalletForAddress(effectiveAddr) : Promise.resolve(null),
      connectedAddr ? fetchActivePolicyFromChain(connectedAddr) : Promise.resolve(null),
    ]);
    const addrPolicyId = userIWallet?.identityId || onChainPolicy?.policyObjectId || null;
    let prefs: Record<string, any> = {};
    if (userRec?.preferences_json) {
      try {
        prefs = JSON.parse(userRec.preferences_json);
      } catch {
        prefs = {};
      }
    }
    const custodyMode = getAgentCustodyMode(userIWallet?.storedAgent);
    const passkeyVerified = Boolean(
      userIWallet?.identityId &&
        isPasskeyManagedCustodyMode(custodyMode) &&
        isVerifiedPasskeyBinding({
          passkeyAddress: userIWallet.owner,
          passkeyPublicKey: prefs.passkeyPublicKey,
          passkeyCredentialId: prefs.passkeyCredentialId,
        })
    );

    let agentSuiBalance = 0;
    let agentFormattedSui = '0.00';
    let iwalletSuinsName: string | null = passkeyVerified
      ? userIWallet?.storedAgent?.suins_name || userRec?.iwallet_suins_name || null
      : null;
    let iwalletSuinsSubname: string | null = passkeyVerified
      ? userIWallet?.storedAgent?.suins_subname || iwalletSuinsName
      : null;
    let iwalletSuinsNftId: string | null = passkeyVerified
      ? userIWallet?.storedAgent?.suins_nft_id || null
      : null;
    let iwalletSuinsExplorerUrl = '';
    let authorizedGmail: string | null =
      userIWallet?.storedAgent?.authorized_gmail ||
      userRec?.gmail_email ||
      connectedGmail ||
      null;
    if (passkeyVerified && userIWallet?.identityId) {
      try {
        const portfolio = await getAgentPortfolio(userIWallet.identityId);
        agentSuiBalance = Number(portfolio.sui?.balanceSui || 0);
        agentFormattedSui = agentSuiBalance.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        });
        if (portfolio.suinsName) iwalletSuinsName = portfolio.suinsName;
        if (portfolio.suinsSubname) iwalletSuinsSubname = portfolio.suinsSubname;
        if (portfolio.suinsNftId) iwalletSuinsNftId = portfolio.suinsNftId;
        if (portfolio.suinsExplorerUrl) iwalletSuinsExplorerUrl = portfolio.suinsExplorerUrl;
        if (portfolio.authorizedGmail) authorizedGmail = portfolio.authorizedGmail;
      } catch {
        // ignore
      }
      if (iwalletSuinsName) {
        const resolved = await resolveSuiNSName(iwalletSuinsName).catch(() => null);
        if (
          !resolved?.found ||
          !resolved.isIWalletVault ||
          resolved.targetAddress?.toLowerCase() !== userIWallet.identityId.toLowerCase()
        ) {
          iwalletSuinsName = null;
          iwalletSuinsSubname = null;
          iwalletSuinsNftId = null;
          iwalletSuinsExplorerUrl = '';
        }
      }
    }
    return {
      authArchitecture:
        custodyMode === 'agent-seal'
          ? 'Google OAuth + Passkey Owner (Guardrails) + Mysten Seal Autonomous MCP -> IIdentityV2'
          : 'Google OAuth + Passkey Owner + User-Machine Poseidon ZK -> IIdentityV2',
      custodyMode: passkeyVerified ? custodyMode : 'user-machine',
      requiresClientZkProof: passkeyVerified ? custodyMode === 'user-machine' : true,
      agentAddress: passkeyVerified && userIWallet?.identityId ? userIWallet.identityId : agentAddress,
      passkeyOwnerAddress: passkeyVerified ? userIWallet?.owner || connectedAddr || null : null,
      owner: passkeyVerified ? userIWallet?.owner || null : null,
      relayerAddress: agentAddress,
      gasStationSponsorAddress: agentAddress,
      agentSuiBalance,
      agentFormattedSui,
      agentPubKeyBytes: Array.from(agentKeypair.getPublicKey().toRawBytes()),
      suiNetwork: SUI_NETWORK,
      suiExplorerBaseUrl: SUI_EXPLORER_BASE_URL,
      iwalletVaultAbi: IWALLET_VAULT_ABI,
      usdcCoinType: SUI_ACTIVE_USDC_TYPE,
      launchpadPackageId: LAUNCHPAD_PACKAGE_ID,
      policyObjectId: passkeyVerified ? addrPolicyId : null,
      hasIWallet: passkeyVerified,
      onChainVerified: passkeyVerified,
      iwalletAgentName: passkeyVerified ? userIWallet?.name || null : null,
      iwalletSuinsName,
      iwalletSuinsSubname,
      iwalletSuinsNftId,
      iwalletSuinsExplorerUrl,
      suinsParentDomain: PLATFORM_SUINS_PARENT_DOMAIN,
      iwalletIdentityId: passkeyVerified ? userIWallet?.identityId || null : null,
      iwalletObjectType: passkeyVerified ? userIWallet?.objectType || null : null,
      iwalletIdentityHashHex: passkeyVerified ? userIWallet?.identityHashHex || null : null,
      activePolicy: passkeyVerified ? userIWallet?.activePolicy || null : null,
      authorizedGmail,
      fundingRuleNote:
        passkeyVerified && userIWallet?.identityId
          ? `Send SUI, USDC, or tokens directly to ${iwalletSuinsName || userIWallet.identityId} from your Slush wallet or any Sui wallet.`
          : null,
      suggestedIWalletName: connectedAddr ? deriveDefaultBotNameForUser(connectedAddr) : null,
      protocolObjects: await getAllProtocolObjects(),
      launchedTokens: passkeyVerified && effectiveAddr ? (await getAllLaunchedTokens(effectiveAddr)) : [],
      tools: this.agent.tools.map((t) => ({ name: t.name, description: t.description })),
      vaultEventWorker: this.vaultListener
        ? {
            ...this.vaultListener.getWorkerStatus(),
            connectedWsClients: this.vaultGateway?.getConnectedClientCount() ?? 0,
          }
        : null,
    };
  }

  // Real-time SUI market price & fiat conversion endpoint (`/api/sui-price`)
  @Public()
  @Get('sui-price')
  async suiPrice(@Query() query: Record<string, string | undefined>) {
    try {
      const currency = (query.currency ?? 'USD').trim();
      const suiAmountRaw = query.suiAmount !== undefined ? Number(query.suiAmount) : undefined;
      const fiatAmountRaw = query.fiatAmount !== undefined ? Number(query.fiatAmount) : undefined;
      const fresh = query.fresh === 'true' || query.fresh === '1';

      const quote = await fetchRealtimeSuiPrice({
        currency,
        suiAmount:
          suiAmountRaw !== undefined && Number.isFinite(suiAmountRaw) && suiAmountRaw > 0
            ? suiAmountRaw
            : undefined,
        fiatAmount:
          fiatAmountRaw !== undefined && Number.isFinite(fiatAmountRaw) && fiatAmountRaw > 0
            ? fiatAmountRaw
            : undefined,
        fresh,
      });
      return { ok: true, ...quote };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 502);
    }
  }

  // Sui Ecosystem Market Monitor (`/api/sui-market/overview`)
  @Public()
  @Get('sui-market/overview')
  async suiMarketOverview(@Query() query: Record<string, string | undefined>) {
    try {
      const category = (query.category || 'overview').trim() as SuiMarketMonitorCategory;
      const limit = query.limit ? Number(query.limit) : 12;
      const currency = (query.currency || 'USD').trim();
      const fresh = query.fresh === 'true' || query.fresh === '1';
      const data = await monitorSuiMarket({ category, limit, currency, fresh });
      return { ok: true, ...data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 502);
    }
  }

  // Sui Token / DEX Quantitative Technical Analysis (`/api/sui-market/analyze`)
  @Public()
  @Get('sui-market/analyze')
  async suiMarketAnalyze(@Query() query: Record<string, string | undefined>) {
    try {
      const asset = (query.asset || 'SUI').trim();
      const timeframe = ((query.timeframe || '1h').trim() as AnalysisTimeframe) || '1h';
      const tradeSizeUsd = query.tradeSizeUsd ? Number(query.tradeSizeUsd) : undefined;
      const fresh = query.fresh === 'true' || query.fresh === '1';
      const data = await analyzeSuiMarket({ asset, timeframe, tradeSizeUsd, fresh });
      return { ok: true, ...data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  // Sui Executed Swap & Whale Order-Flow Tape (`/api/sui-market/trades`)
  @Public()
  @Get('sui-market/trades')
  async suiMarketTrades(@Query() query: Record<string, string | undefined>) {
    try {
      const asset = (query.asset || 'SUI').trim();
      const side = ((query.side || 'ALL').trim().toUpperCase() as 'ALL' | 'BUY' | 'SELL') || 'ALL';
      const minUsdValue = query.minUsdValue ? Number(query.minUsdValue) : undefined;
      const traderAddress = query.traderAddress?.trim();
      const limit = query.limit ? Number(query.limit) : 20;
      const source = (query.source || 'auto').trim() as 'auto' | 'dex' | 'bonding_curve';
      const data = await inspectSuiTrades({
        asset,
        side,
        minUsdValue,
        traderAddress,
        limit,
        source,
      });
      return { ok: true, ...data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 502);
    }
  }

  // Apache ECharts On-Chain Candlestick & Line Chart Spec (`/api/sui-market/line-chart` & `/api/sui-market/chart`)
  @Public()
  @Get(['sui-market/line-chart', 'sui-market/chart'])
  async suiMarketLineChart(@Query() query: Record<string, string | undefined>) {
    try {
      const caller = currentUser();
      const metric = ((query.metric || 'token_price').trim() as EChartsLineMetric) || 'token_price';
      const asset = (query.asset || 'SUI').trim();
      const compareAssets = query.compareAssets
        ? query.compareAssets
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const collection = query.collection?.trim();
      const vaultTarget = query.vaultTarget?.trim();
      const timeframe = ((query.timeframe || '1h').trim() as AnalysisTimeframe) || '1h';
      const rawVariant = query.variant?.trim();
      const variant = rawVariant ? (rawVariant as EChartsLineVariant) : undefined;
      const includeIndicators = query.includeIndicators !== 'false';
      const limit = query.limit ? Number(query.limit) : 48;

      const spec = await buildOnChainEChartsLineSpec({
        metric,
        asset,
        compareAssets,
        collection,
        vaultTarget,
        callerAddress: caller?.address,
        callerVaultId: caller?.agentId || null,
        timeframe,
        variant,
        includeIndicators,
        limit,
      });
      return { ok: true, ...spec };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  // Sui NFT Market Monitor (`/api/sui-nft/overview`)
  @Public()
  @Get('sui-nft/overview')
  async suiNftOverview(@Query() query: Record<string, string | undefined>) {
    try {
      const sortBy =
        ((query.sortBy || 'volume').trim() as 'volume' | 'floor_asc' | 'floor_desc' | 'activity') ||
        'volume';
      const paidOnly = query.paidOnly === 'true' || query.paidOnly === '1';
      const limit = query.limit ? Number(query.limit) : 12;
      const data = await monitorSuiNfts({ sortBy, paidOnly, limit });
      return { ok: true, ...data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 502);
    }
  }

  // Sui NFT Collection / Item / Wallet Portfolio Analyzer (`/api/sui-nft/analyze`)
  @Public()
  @Get('sui-nft/analyze')
  async suiNftAnalyze(@Query() query: Record<string, string | undefined>) {
    try {
      const target = query.target?.trim();
      const walletAddress = query.walletAddress?.trim();
      const data = await analyzeSuiNft({ target, walletAddress });
      return { ok: true, ...data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  // Sui NFT Kiosk Sales, Listings & Sweep Tape (`/api/sui-nft/trades`)
  @Public()
  @Get('sui-nft/trades')
  async suiNftTrades(@Query() query: Record<string, string | undefined>) {
    try {
      const collection = query.collection?.trim();
      const eventKind =
        ((query.eventKind || 'ALL').trim().toUpperCase() as 'ALL' | 'SALE' | 'LIST' | 'DELIST') ||
        'ALL';
      const paidOnly = query.paidOnly === undefined ? true : query.paidOnly !== 'false';
      const minSuiPrice = query.minSuiPrice ? Number(query.minSuiPrice) : undefined;
      const limit = query.limit ? Number(query.limit) : 15;
      const data = await inspectSuiNftTrades({
        collection,
        eventKind,
        paidOnly,
        minSuiPrice,
        limit,
      });
      return { ok: true, ...data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 502);
    }
  }

  // Wallet Balance endpoint over Sui gRPC (strictly verifies & queries on-chain IIdentityV2 when mapped)
  @Public()
  @Get(['wallet-balance', 'balance'])
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async walletBalance(@Query() query: Record<string, string | undefined>) {
    const address = (query.address ?? null)?.trim();
    if (!address) {
      throw new HttpException({ error: 'Missing address query parameter' }, 400);
    }
    try {
      const iwallet = await fetchOnChainIWalletForAddress(address).catch(() => null);
      if (iwallet?.identityId) {
        const identityId = iwallet.identityId;
        const bagEntriesPromise =
          iwallet.stagedBagId && iwallet.stagedBagSize > 0
            ? listStagedBalanceBagEntries(iwallet.stagedBagId)
            : Promise.resolve([]);
        const [bagEntries, incomingSrc] = await Promise.all([
          bagEntriesPromise,
          collectIncomingAssetSources(identityId, SUI_COIN_TYPE),
        ]);
        const resolvedBagSnapshot =
          iwallet.stagedBagSize > 0 && bagEntries.length === 0 ? undefined : bagEntries;
        const stagedRes =
          iwallet.stagedBagSize === 0
            ? { totalStagedMist: 0n }
            : await readCanonicalStagedBalanceMist(
                identityId,
                SUI_COIN_TYPE,
                undefined,
                resolvedBagSnapshot
              );
        const stagedMist = stagedRes.totalStagedMist;
        const receivingMist = incomingSrc.totalIncomingMist;

        if (receivingMist > 0n) {
          this.vaultListener?.nudgeVaultStaging(identityId, 'wallet_balance_api');
        }

        const totalMist = stagedMist + receivingMist;
        const sui = Number(totalMist) / 1_000_000_000;
        return {
          address: identityId,
          identityId,
          owner: iwallet.owner,
          onChainVerified: true,
          objectType: iwallet.objectType,
          agentName: iwallet.name,
          identityHashHex: iwallet.identityHashHex,
          activePolicy: iwallet.activePolicy,
          mist: totalMist.toString(),
          stagedMist: stagedMist.toString(),
          receivingMist: receivingMist.toString(),
          sui,
          formattedSui: sui.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 6,
          }),
        };
      }

      const balRes = await suiClient.getBalance({ owner: address });
      const totalMist = BigInt(balRes.balance?.balance || '0');
      const sui = Number(totalMist) / 1_000_000_000;
      return {
        address,
        onChainVerified: false,
        objectType: null,
        agentName: null,
        identityHashHex: null,
        activePolicy: null,
        mist: totalMist.toString(),
        sui,
        formattedSui: sui.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        }),
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ error: message }, 500);
    }
  }

  // Agent Wallet Portfolio & Receive Assets Endpoint (`/api/agent-portfolio`)
  @AllowAgent()
  @Get('agent-portfolio')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async agentPortfolio(@Query() query: Record<string, string | undefined>) {
    try {
      // Only the caller's own vault is ever returned (getAgentPortfolio ignores foreign names/addresses)
      const caller = requireUser();
      // Agent sessions can only see their own vault; users can pick among their own
      const agentName =
        caller.kind === 'agent' ? caller.agentId : (query.agentName ?? null)?.trim();
      const portfolio = await getAgentPortfolio(
        agentName || caller.agentId || caller.address || caller.gmail
      );
      if (
        portfolio?.hasIWallet &&
        portfolio.identityId &&
        (BigInt(portfolio.sui?.receivingMist || '0') > 0n ||
          BigInt(portfolio.usdc?.receivingRaw || '0') > 0n ||
          (portfolio.tokens || []).some((t) => BigInt(t.receivingRaw || '0') > 0n))
      ) {
        this.vaultListener?.nudgeVaultStaging(portfolio.identityId, 'agent_portfolio_api');
      }
      return { ok: true, ...portfolio };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 500);
    }
  }

  // Multi-Agent Live Token Market & Bonding Curve Telemetry Feed (`/api/tokens`) — public market data
  @Public()
  @Get('tokens')
  async tokens(@Query() query: Record<string, string | undefined>) {
    try {
      const symbolFilter = (query.symbol ?? null)?.trim();
      const addressFilter = (query.address ?? null)?.trim();
      const showAll = (query.all ?? null) === 'true';

      const rawTokens = symbolFilter
        ? [await getLatestLaunchedToken(symbolFilter, showAll ? undefined : addressFilter)].filter(
            Boolean
          )
        : showAll
          ? (await getAllLaunchedTokens())
          : addressFilter && addressFilter.startsWith('0x')
            ? (await getAllLaunchedTokens(addressFilter))
            : [];

      const enriched = await Promise.all(
        rawTokens.map(async (tok) => {
          if (!tok) return null;
          let reserveSuiMist = '100000000';
          let reserveTokensRaw = '1000000000000000';
          let isGraduated = tok.status === 'GRADUATED_VAULT' || tok.status === 'CETUS_LIVE';

          const trades = tok.tunnel_object_id ? (await getTradesForTunnel(tok.tunnel_object_id)) : [];
          const lastTrade = trades[trades.length - 1];
          if (lastTrade) {
            reserveSuiMist = lastTrade.reserve_sui_mist;
            reserveTokensRaw = lastTrade.reserve_token_raw;
          }

          if (tok.tunnel_object_id && tok.status === 'ACTIVE_TUNNEL') {
            try {
              const obj = await suiClient.getObject({
                objectId: tok.tunnel_object_id,
                include: { json: true },
              });
              const fields = (obj.object?.json as Record<string, any>) || {};
              if (fields.locked_sui !== undefined) {
                reserveSuiMist = String(fields.locked_sui?.value ?? fields.locked_sui);
              }
              if (fields.locked_tokens !== undefined) {
                reserveTokensRaw = String(fields.locked_tokens?.value ?? fields.locked_tokens);
              }
              if (fields.is_graduated !== undefined) {
                isGraduated = Boolean(fields.is_graduated);
              }
            } catch {
              // fallback to trade history if object was deleted/closed
            }
          }

          const reserveSui = Number(reserveSuiMist) / 1_000_000_000;
          const reserveTokens = Math.max(1e-9, Number(reserveTokensRaw) / 1_000_000_000);
          const spotPriceSui = reserveSui / reserveTokens;
          const marketCapSui = spotPriceSui * 1_000_000;
          const graduationProgressPct = Math.min(100, (reserveSui / 500) * 100);

          return {
            ...tok,
            reserveSui,
            reserveSuiMist,
            reserveTokens,
            reserveTokensRaw,
            spotPriceSui,
            marketCapSui,
            graduationTargetSui: 500,
            graduationProgressPct: Number(graduationProgressPct.toFixed(4)),
            isGraduated,
            trades,
            agentTradeSpec: {
              endpoint: `http://localhost:${PORT}/api/trade`,
              mcpServer: 'npx tsx src/mcp_server.ts',
              buyTool: {
                name: 'buy_from_curve',
                arguments: {
                  tokenSymbol: tok.token_symbol,
                  tunnelObjectId: tok.tunnel_object_id,
                  coinType: tok.coin_type,
                  suiAmountMist: '50000000',
                },
              },
              sellTool: {
                name: 'sell_to_curve',
                arguments: {
                  tokenSymbol: tok.token_symbol,
                  tunnelObjectId: tok.tunnel_object_id,
                  coinType: tok.coin_type,
                },
              },
            },
          };
        })
      );

      return {
        ok: true,
        agentAddress,
        launchpadPackageId: LAUNCHPAD_PACKAGE_ID,
        policyObjectId: currentUser() ? (await getLatestPolicyFromDb(currentUser()!.address)) || null : null,
        tokens: enriched.filter(Boolean),
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 500);
    }
  }
}
