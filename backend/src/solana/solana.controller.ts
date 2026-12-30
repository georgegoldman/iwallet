import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import {
  getSolanaCluster,
  normalizeSolanaCluster,
  type SolanaClusterId,
} from '../utils/constants.js';
import { Public } from '../auth/auth.guard.js';
import { currentUser, getAuthPrincipalKey } from '../auth/user-context.js';
import {
  bindSolanaVaultForAuthenticatedUser,
  lookupCrossChainBindingForUser,
} from '../cross-chain/cross-chain-directory.js';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaAgentService } from './solana-agent.service.js';
import { SolanaAlertBriefService } from './solana-alert-brief.service.js';
import {
  SquadsTreasuryService,
  type SquadsTreasuryPolicy,
} from './squads-treasury.service.js';
import {
  SolanaGuardService,
  type GuardPolicy,
  type PoolScoutRules,
} from './solana-guard.service.js';
import {
  SolanaPtbService,
  type SolanaPtbLegInput,
} from './solana-ptb.service.js';
import { IWalletCoinGeckoPriceGuardPlugin } from './solana-agent-kit-plugin.js';
import {
  SolanaVaultService,
  bindSolanaOwnerForUser,
  deriveSolanaVaultPdas,
} from './solana-vault.service.js';

function assertValidSolanaAddress(value: string | undefined, fieldName: string): string {
  const clean = String(value || '').trim();
  if (!clean || clean.startsWith('0x') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) {
    throw new BadRequestException(`${fieldName} must be a valid base58 Solana address (not a 0x address)`);
  }
  try {
    return new PublicKey(clean).toBase58();
  } catch {
    throw new BadRequestException(`${fieldName} is not a valid Solana public key`);
  }
}

@Public()
@Controller('api/solana')
export class SolanaController {
  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService,
    private readonly vault: SolanaVaultService,
    private readonly agent: SolanaAgentService,
    private readonly alertBriefs: SolanaAlertBriefService,
    private readonly squadsTreasury: SquadsTreasuryService,
    private readonly ptb: SolanaPtbService
  ) {}

  @Get('status')
  async getStatus(
    @Query('cluster') cluster?: string,
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    return this.vault.getRailStatus(cluster || clusterHeader);
  }

  @Get('vault/:owner')
  async getVault(
    @Param('owner') owner: string,
    @Query('cluster') cluster?: string,
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanOwner = assertValidSolanaAddress(owner, 'owner');
    try {
      return await this.vault.getVaultByOwner(cleanOwner, cluster || clusterHeader);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('SOLANA_VAULT_PROGRAM_ID')) {
        throw new ServiceUnavailableException(msg);
      }
      throw new ServiceUnavailableException(
        `Solana vault lookup temporarily unavailable: ${msg}`
      );
    }
  }

  @Post('vault/build-init')
  async buildInitVault(
    @Body()
    body: {
      ownerAddress: string;
      identityHashHex: string;
      maxTxSol: number;
      dailyCapSol: number;
      initialDepositSol?: number;
      sponsored?: boolean;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    if (!body?.ownerAddress || !body?.identityHashHex) {
      throw new BadRequestException('ownerAddress and identityHashHex are required');
    }
    return this.vault.buildInitVaultTransaction({
      ownerAddress: body.ownerAddress,
      identityHashHex: body.identityHashHex,
      maxTxSol: Number(body.maxTxSol || 0.02),
      dailyCapSol: Number(body.dailyCapSol || 0.1),
      initialDepositSol: body.initialDepositSol !== undefined ? Number(body.initialDepositSol) : undefined,
      sponsored: body.sponsored !== false,
      cluster: body.cluster || clusterHeader,
    });
  }

  @Post('vault/build-policy')
  async buildUpdatePolicy(
    @Body()
    body: {
      ownerAddress: string;
      maxTxSol: number;
      dailyCapSol: number;
      paused: boolean;
      sponsored?: boolean;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    if (!body?.ownerAddress) throw new BadRequestException('ownerAddress is required');
    return this.vault.buildUpdatePolicyTransaction({
      ownerAddress: body.ownerAddress,
      maxTxSol: Number(body.maxTxSol),
      dailyCapSol: Number(body.dailyCapSol),
      paused: Boolean(body.paused),
      sponsored: body.sponsored !== false,
      cluster: body.cluster || clusterHeader,
    });
  }

  @Post('vault/build-owner-withdraw')
  async buildOwnerWithdraw(
    @Body()
    body: {
      ownerAddress: string;
      recipientAddress: string;
      amountSol: number;
      sponsored?: boolean;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    if (!body?.ownerAddress || !body?.recipientAddress) {
      throw new BadRequestException('ownerAddress and recipientAddress are required');
    }
    return this.vault.buildOwnerWithdrawTransaction({
      ownerAddress: body.ownerAddress,
      recipientAddress: body.recipientAddress,
      amountSol: Number(body.amountSol),
      sponsored: body.sponsored !== false,
      cluster: body.cluster || clusterHeader,
    });
  }

  @Post('vault/bind-session')
  async bindSessionOwner(
    @Body()
    body: { ownerAddress: string; userKeys?: string[]; cluster?: string; forceReplace?: boolean },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanOwner = String(body?.ownerAddress || '').trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanOwner)) {
      throw new BadRequestException('Valid base58 ownerAddress is required');
    }
    const resolvedCluster = normalizeSolanaCluster(
      body?.cluster || clusterHeader,
      getSolanaCluster()
    );
    const authedUser = currentUser();
    if (authedUser) {
      const principal = getAuthPrincipalKey(authedUser);
      const ownKeys = [
        authedUser.gmail,
        authedUser.address,
        authedUser.agentId,
        authedUser.sub,
        principal,
      ].filter(Boolean);

      if (!body?.forceReplace) {
        const existing = await lookupCrossChainBindingForUser({
          chain: 'solana',
          network: resolvedCluster,
          keys: ownKeys,
        }).catch(() => null);
        if (existing?.owner_address && existing.owner_address !== cleanOwner) {
          const [existingVault, incomingVault] = await Promise.all([
            this.vault
              .getVaultByOwner(existing.owner_address, resolvedCluster, { requireFreshChain: true })
              .catch(() => null),
            this.vault
              .getVaultByOwner(cleanOwner, resolvedCluster, { requireFreshChain: true })
              .catch(() => null),
          ]);
          const existingHasFunds = Boolean(
            existingVault?.tokens?.some((t) => Number(t.amount || 0) > 0)
          );
          const incomingHasFunds = Boolean(
            incomingVault?.tokens?.some((t) => Number(t.amount || 0) > 0)
          );
          const existingActive = Boolean(existingVault?.exists || existingHasFunds);
          const incomingActive = Boolean(incomingVault?.exists || incomingHasFunds);
          if (existingActive || !incomingActive) {
            bindSolanaOwnerForUser(ownKeys, existing.owner_address);
            return {
              ok: true,
              preservedExistingBinding: true,
              needsKeyImport: true,
              ownerAddress: existing.owner_address,
              vaultAddress: existing.vault_address,
              vaultPda: existing.vault_pda,
              localDeviceOwnerAddress: cleanOwner,
              cluster: existing.network,
            };
          }
        }
      }

      bindSolanaOwnerForUser(ownKeys, cleanOwner);
      const binding = await bindSolanaVaultForAuthenticatedUser({
        ownerAddress: cleanOwner,
        cluster: resolvedCluster,
        user: authedUser,
      }).catch(() => null);
      return {
        ok: true,
        preservedExistingBinding: false,
        needsKeyImport: false,
        ownerAddress: cleanOwner,
        vaultAddress: binding?.vault_address || null,
        vaultPda: binding?.vault_pda || null,
        cluster: binding?.network || null,
      };
    }
    // Unauthenticated callers can never write to durable D1 cross_chain_vault_bindings.
    bindSolanaOwnerForUser(Array.isArray(body?.userKeys) ? body.userKeys : [], cleanOwner);
    return { ok: true, ownerAddress: cleanOwner };
  }

  @Post('vault/relay-sponsored')
  async relaySponsoredOwnerTx(
    @Body() body: { transactionBase64: string; cluster?: string },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    if (!body?.transactionBase64) {
      throw new BadRequestException('transactionBase64 is required');
    }
    return this.vault.relaySponsoredOwnerTransaction(
      body.transactionBase64,
      body.cluster || clusterHeader
    );
  }

  @Post('vault/execute-zk-withdraw')
  async executeZkWithdraw(
    @Body()
    body: {
      ownerAddress: string;
      recipientAddress: string;
      amountLamports: string;
      nonceHex: string;
      proofAHex: string;
      proofBHex: string;
      proofCHex: string;
      targetTokenGuard?: string;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    if (
      !body?.ownerAddress ||
      !body?.recipientAddress ||
      !body?.amountLamports ||
      !body?.nonceHex ||
      !body?.proofAHex ||
      !body?.proofBHex ||
      !body?.proofCHex
    ) {
      throw new BadRequestException(
        'ownerAddress, recipientAddress, amountLamports, nonceHex, proofAHex, proofBHex, and proofCHex are required'
      );
    }

    // Optional CoinGecko pre-flight token guard check before relaying proof on-chain
    if (body.targetTokenGuard) {
      const dd = await this.guard.runTokenDueDiligence(body.targetTokenGuard);
      if (dd.verdict === 'BLOCK') {
        throw new BadRequestException({
          error: 'COINGECKO_GUARD_BLOCKED',
          verdict: dd.verdict,
          flags: dd.flags,
          summary: dd.summary,
          citations: dd.citations,
        });
      }
    }

    return this.vault.relayWithdrawWithProof({
      ownerAddress: body.ownerAddress,
      recipientAddress: body.recipientAddress,
      amountLamports: BigInt(body.amountLamports),
      nonceHex: body.nonceHex,
      proofAHex: body.proofAHex,
      proofBHex: body.proofBHex,
      proofCHex: body.proofCHex,
      cluster: body.cluster || clusterHeader,
    });
  }

  @Post('vault/build-spl-policy')
  async buildSetSplPolicy(
    @Body()
    body: {
      ownerAddress: string;
      mintAddress: string;
      maxTxUi: number;
      dailyCapUi: number;
      decimals?: number;
      paused?: boolean;
      sponsored?: boolean;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const ownerAddress = assertValidSolanaAddress(body?.ownerAddress, 'ownerAddress');
    const mintAddress = assertValidSolanaAddress(body?.mintAddress, 'mintAddress');
    const maxTxUi = Number(body?.maxTxUi);
    const dailyCapUi = Number(body?.dailyCapUi);
    if (!Number.isFinite(maxTxUi) || maxTxUi <= 0 || !Number.isFinite(dailyCapUi) || dailyCapUi <= 0) {
      throw new BadRequestException('maxTxUi and dailyCapUi must be positive numbers');
    }
    try {
      return await this.vault.buildSetSplPolicyTransaction({
        ownerAddress,
        mintAddress,
        maxTxUi,
        dailyCapUi,
        decimals: typeof body?.decimals === 'number' ? body.decimals : undefined,
        paused: Boolean(body?.paused),
        sponsored: body?.sponsored !== false,
        cluster: body?.cluster || clusterHeader,
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Failed to build Solana SPL policy update');
    }
  }

  @Post('vault/build-owner-withdraw-spl')
  async buildOwnerWithdrawSpl(
    @Body()
    body: {
      ownerAddress: string;
      mintAddress: string;
      recipientAddress: string;
      amountUi: number;
      decimals?: number;
      sponsored?: boolean;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const ownerAddress = assertValidSolanaAddress(body?.ownerAddress, 'ownerAddress');
    const mintAddress = assertValidSolanaAddress(body?.mintAddress, 'mintAddress');
    const recipientAddress = assertValidSolanaAddress(body?.recipientAddress, 'recipientAddress');
    const amountUi = Number(body?.amountUi);
    if (!Number.isFinite(amountUi) || amountUi <= 0) {
      throw new BadRequestException('amountUi must be a positive number');
    }
    try {
      return await this.vault.buildOwnerWithdrawSplTransaction({
        ownerAddress,
        mintAddress,
        recipientAddress,
        amountUi,
        decimals: typeof body?.decimals === 'number' ? body.decimals : undefined,
        sponsored: body?.sponsored !== false,
        cluster: body?.cluster || clusterHeader,
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Failed to build owner SPL withdrawal');
    }
  }

  @Post('vault/execute-zk-withdraw-spl')
  async executeZkWithdrawSpl(
    @Body()
    body: {
      ownerAddress: string;
      mintAddress: string;
      recipientAddress: string;
      amountBaseUnits: string;
      decimals?: number;
      nonceHex: string;
      proofAHex: string;
      proofBHex: string;
      proofCHex: string;
      targetTokenGuard?: string;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const ownerAddress = assertValidSolanaAddress(body?.ownerAddress, 'ownerAddress');
    const mintAddress = assertValidSolanaAddress(body?.mintAddress, 'mintAddress');
    const recipientAddress = assertValidSolanaAddress(body?.recipientAddress, 'recipientAddress');
    if (
      !body?.amountBaseUnits ||
      !body?.nonceHex ||
      !body?.proofAHex ||
      !body?.proofBHex ||
      !body?.proofCHex
    ) {
      throw new BadRequestException(
        'ownerAddress, mintAddress, recipientAddress, amountBaseUnits, nonceHex, proofAHex, proofBHex, and proofCHex are required'
      );
    }

    let amountBaseUnits: bigint;
    try {
      amountBaseUnits = BigInt(body.amountBaseUnits);
    } catch {
      throw new BadRequestException('amountBaseUnits must be a valid integer string');
    }
    if (amountBaseUnits <= 0n) {
      throw new BadRequestException('amountBaseUnits must be greater than 0');
    }

    if (body.targetTokenGuard) {
      const dd = await this.guard.runTokenDueDiligence(body.targetTokenGuard);
      if (dd.verdict === 'BLOCK') {
        throw new BadRequestException({
          error: 'COINGECKO_GUARD_BLOCKED',
          verdict: dd.verdict,
          flags: dd.flags,
          summary: dd.summary,
          citations: dd.citations,
        });
      }
    }

    try {
      return await this.vault.relayWithdrawSplWithProof({
        ownerAddress,
        mintAddress,
        recipientAddress,
        amountBaseUnits,
        decimals: typeof body?.decimals === 'number' ? body.decimals : undefined,
        nonceHex: body.nonceHex,
        proofAHex: body.proofAHex,
        proofBHex: body.proofBHex,
        proofCHex: body.proofCHex,
        cluster: body.cluster || clusterHeader,
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Zero-fee Solana SPL ZK withdrawal failed');
    }
  }

  @Post('coingecko/due-diligence')
  async dueDiligence(@Body() body: { token: string; policy?: Partial<GuardPolicy> }) {
    const token = String(body?.token || '').trim();
    if (!token) throw new BadRequestException('token symbol or Solana mint is required');
    try {
      return await this.guard.runTokenDueDiligence(token, body.policy);
    } catch (err: any) {
      throw new BadRequestException(err?.message || `Could not audit Solana token "${token}"`);
    }
  }

  @Post('coingecko/price-check')
  async priceCheck(
    @Body()
    body: {
      inputToken: string;
      outputToken: string;
      amountIn: number;
      quotedOutputAmount?: number;
      simulatedBadQuotePct?: number;
      policy?: Partial<GuardPolicy>;
    }
  ) {
    const inputToken = String(body?.inputToken || '').trim();
    const outputToken = String(body?.outputToken || '').trim();
    const amountIn = Number(body?.amountIn);
    if (!inputToken || !outputToken || !Number.isFinite(amountIn) || amountIn <= 0) {
      throw new BadRequestException('inputToken, outputToken, and positive amountIn are required');
    }
    try {
      return await this.guard.checkAgentTradePriceSanity({
        ...body,
        inputToken,
        outputToken,
        amountIn,
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Price-sanity check failed');
    }
  }

  @Get('price-guard/policy')
  getPriceGuardPolicy() {
    const policy = this.guard.getSavedGuardPolicy();
    return {
      ok: true,
      policy,
      maxDeviationPct: Number((policy.maxPriceDeviationBps / 100).toFixed(2)),
      recentChecks: this.guard.getRecentPriceChecks(),
      plugin: {
        name: IWalletCoinGeckoPriceGuardPlugin.name,
        version: IWalletCoinGeckoPriceGuardPlugin.version,
        actions: IWalletCoinGeckoPriceGuardPlugin.actions.map((a) => a.name),
      },
      attribution: 'Price sanity benchmark powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  @Post('price-guard/policy')
  updatePriceGuardPolicy(
    @Body()
    body: Partial<GuardPolicy> & {
      maxDeviationPct?: number;
    }
  ) {
    try {
      const policy = this.guard.updateSavedGuardPolicy(body || {});
      return {
        ok: true,
        policy,
        maxDeviationPct: Number((policy.maxPriceDeviationBps / 100).toFixed(2)),
      };
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Invalid Price Guard policy');
    }
  }

  @Post('swap/guarded')
  async executeGuardedSwap(
    @Body()
    body: {
      inputToken: string;
      outputToken: string;
      amountIn: number;
      userPublicKey?: string;
      quotedOutputAmount?: number;
      simulatedBadQuotePct?: number;
      maxDeviationPct?: number;
      policy?: Partial<GuardPolicy>;
      execute?: boolean;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const inputToken = String(body?.inputToken || '').trim();
    const outputToken = String(body?.outputToken || '').trim();
    const amountIn = Number(body?.amountIn);
    if (!inputToken || !outputToken || !Number.isFinite(amountIn) || amountIn <= 0) {
      throw new BadRequestException('inputToken, outputToken, and positive amountIn are required');
    }
    try {
      const cluster = this.vault.getCluster(body?.cluster || clusterHeader);
      const relayer = this.vault.getRelayerKeypair(cluster);
      const policyPatch: Partial<GuardPolicy> = {
        ...(body.policy || {}),
        ...(typeof body.maxDeviationPct === 'number' && body.maxDeviationPct > 0
          ? { maxPriceDeviationBps: Math.round(body.maxDeviationPct * 100) }
          : {}),
      };
      return await this.guard.executeGuardedSolanaSwap({
        inputToken,
        outputToken,
        amountIn,
        userPublicKey: body.userPublicKey || relayer?.publicKey.toBase58(),
        quotedOutputAmount: body.quotedOutputAmount,
        simulatedBadQuotePct: body.simulatedBadQuotePct,
        policy: Object.keys(policyPatch).length > 0 ? policyPatch : undefined,
        cluster,
        execute: body.execute !== false,
        connection: this.vault.getConnection(cluster),
        signerKeypair: relayer,
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Guarded Solana swap failed');
    }
  }

  @Post('coingecko/why-moved')
  async whyMoved(@Body() body: { token: string }) {
    const token = String(body?.token || '').trim();
    if (!token) throw new BadRequestException('token is required');
    try {
      return await this.guard.explainTokenMove(token);
    } catch (err: any) {
      throw new BadRequestException(err?.message || `Could not explain move for "${token}"`);
    }
  }

  @Get('coingecko/pool-scout')
  async poolScout(
    @Query('minReserveUsd') minReserveUsd?: string,
    @Query('minVolume24hUsd') minVolume24hUsd?: string,
    @Query('onlyNew') onlyNew?: string,
    @Query('dropActiveMintAuthority') dropActiveMintAuthority?: string,
    @Query('dropActiveFreezeAuthority') dropActiveFreezeAuthority?: string,
    @Query('checkRecentTrades') checkRecentTrades?: string
  ) {
    return this.guard.scoutNewSolanaPools({
      minReserveUsd: minReserveUsd ? Number(minReserveUsd) : undefined,
      minVolume24hUsd: minVolume24hUsd ? Number(minVolume24hUsd) : undefined,
      onlyNew: onlyNew === 'true' || onlyNew === '1',
      ...(dropActiveMintAuthority !== undefined
        ? { dropActiveMintAuthority: dropActiveMintAuthority !== 'false' && dropActiveMintAuthority !== '0' }
        : {}),
      ...(dropActiveFreezeAuthority !== undefined
        ? { dropActiveFreezeAuthority: dropActiveFreezeAuthority !== 'false' && dropActiveFreezeAuthority !== '0' }
        : {}),
      ...(checkRecentTrades !== undefined
        ? { checkRecentTrades: checkRecentTrades !== 'false' && checkRecentTrades !== '0' }
        : {}),
    });
  }

  @Get('scout/config')
  getScoutAlertConfig() {
    return { ok: true, config: this.alertBriefs.getPublicConfig() };
  }

  @Post('scout/config')
  updateScoutAlertConfig(
    @Body()
    body: Partial<{
      rules: Partial<PoolScoutRules>;
      watchlistTokens: string[];
      addWatchlistTokens: string[];
      removeWatchlistTokens: string[];
      clearWatchlist: boolean;
      spikeAlertThresholdPct: number;
      dailyBriefEnabled: boolean;
      dailyBriefIntervalMinutes: number;
      spikeMonitorEnabled: boolean;
      spikeCheckIntervalMinutes: number;
      discordWebhookUrl: string;
      telegramBotToken: string;
      telegramChatId: string;
      clearDiscordWebhook: boolean;
      clearTelegramConfig: boolean;
    }>
  ) {
    try {
      const config = this.alertBriefs.updateConfig(body || {});
      return { ok: true, config };
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Invalid scout/alert configuration');
    }
  }

  @Post('scout/run-brief')
  async runScoutBrief(
    @Body()
    body?: {
      ruleOverrides?: Partial<PoolScoutRules>;
      deliver?: boolean;
      source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
    }
  ) {
    try {
      return await this.alertBriefs.runDailyScoutBrief({
        ruleOverrides: body?.ruleOverrides,
        postToChannels: Boolean(body?.deliver),
        source: body?.source || 'solana_manual',
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Pool scout brief execution failed');
    }
  }

  @Post('alerts/check-spikes')
  async checkSpikes(
    @Body()
    body?: {
      thresholdPct?: number;
      watchlist?: string[];
      forceToken?: string;
      deliver?: boolean;
      source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
    }
  ) {
    try {
      return await this.alertBriefs.checkWatchlistSpikes({
        thresholdPct: body?.thresholdPct,
        watchlist: body?.watchlist,
        forceToken: body?.forceToken,
        postToChannels: Boolean(body?.deliver),
        source: body?.source || 'solana_manual',
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Watchlist spike check failed');
    }
  }

  @Get('alerts/feed')
  getAlertFeed() {
    const config = this.alertBriefs.getPublicConfig();
    const treasuryPolicy = this.squadsTreasury.getPolicy();
    return {
      ok: true,
      feed: this.alertBriefs.getFeed(),
      config,
      latestScoutReport: this.alertBriefs.getLatestScoutReport(),
      watchers: {
        poolScoutEnabled: config.dailyBriefEnabled,
        spikeMonitorEnabled: config.spikeMonitorEnabled,
        treasuryWatcherEnabled: treasuryPolicy.watcherEnabled,
        treasuryTargetAddress: treasuryPolicy.targetAddress,
        watchlistTokens: config.watchlistTokens,
        anyActive:
          config.dailyBriefEnabled ||
          config.spikeMonitorEnabled ||
          treasuryPolicy.watcherEnabled,
      },
    };
  }

  @Get('watchers/status')
  getWatchersStatus() {
    const config = this.alertBriefs.getPublicConfig();
    const treasuryPolicy = this.squadsTreasury.getPolicy();
    return {
      ok: true,
      poolScoutEnabled: config.dailyBriefEnabled,
      spikeMonitorEnabled: config.spikeMonitorEnabled,
      treasuryWatcherEnabled: treasuryPolicy.watcherEnabled,
      treasuryTargetAddress: treasuryPolicy.targetAddress,
      watchlistTokens: config.watchlistTokens,
      hasDiscordWebhook: config.hasDiscordWebhook,
      hasTelegramConfig: config.hasTelegramConfig,
      anyActive:
        config.dailyBriefEnabled ||
        config.spikeMonitorEnabled ||
        treasuryPolicy.watcherEnabled,
    };
  }

  @Post('watchers/watchlist/add')
  addWatchlistTokens(@Body() body: { tokens?: string[]; token?: string }) {
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException('Provide at least one token symbol or Solana mint address to add.');
    }
    return this.alertBriefs.addWatchlistItems(list);
  }

  @Post('watchers/watchlist/remove')
  removeWatchlistTokens(@Body() body: { tokens?: string[]; token?: string }) {
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException('Provide at least one token symbol or Solana mint address to remove.');
    }
    return this.alertBriefs.removeWatchlistItems(list);
  }

  @Post('watchers/toggle')
  toggleWatchers(
    @Body()
    body: {
      enabled?: boolean;
      poolScoutEnabled?: boolean;
      spikeMonitorEnabled?: boolean;
      treasuryWatcherEnabled?: boolean;
    }
  ) {
    const hasGlobal = typeof body?.enabled === 'boolean';
    const nextPoolScout =
      typeof body?.poolScoutEnabled === 'boolean'
        ? body.poolScoutEnabled
        : hasGlobal
          ? body.enabled
          : undefined;
    const nextSpike =
      typeof body?.spikeMonitorEnabled === 'boolean'
        ? body.spikeMonitorEnabled
        : hasGlobal
          ? body.enabled
          : undefined;
    const nextTreasury =
      typeof body?.treasuryWatcherEnabled === 'boolean'
        ? body.treasuryWatcherEnabled
        : hasGlobal
          ? body.enabled
          : undefined;

    if (nextPoolScout !== undefined || nextSpike !== undefined) {
      this.alertBriefs.updateConfig({
        ...(nextPoolScout !== undefined ? { dailyBriefEnabled: nextPoolScout } : {}),
        ...(nextSpike !== undefined ? { spikeMonitorEnabled: nextSpike } : {}),
      });
    }
    if (nextTreasury !== undefined) {
      this.squadsTreasury.updatePolicy({ watcherEnabled: nextTreasury });
    }

    const config = this.alertBriefs.getPublicConfig();
    const treasuryPolicy = this.squadsTreasury.getPolicy();
    const anyActive =
      config.dailyBriefEnabled ||
      config.spikeMonitorEnabled ||
      treasuryPolicy.watcherEnabled;

    return {
      ok: true,
      poolScoutEnabled: config.dailyBriefEnabled,
      spikeMonitorEnabled: config.spikeMonitorEnabled,
      treasuryWatcherEnabled: treasuryPolicy.watcherEnabled,
      anyActive,
      message: anyActive
        ? `Watchers updated: Pool Scout (${config.dailyBriefEnabled ? 'On' : 'Paused'}), Watchlist Spikes (${config.spikeMonitorEnabled ? 'On' : 'Paused'}), Squads Treasury (${treasuryPolicy.watcherEnabled ? 'On' : 'Paused'}).`
        : 'All background Solana watchers (Pool Scout, Watchlist Spike Monitor, and Squads Treasury Watcher) are now stopped.',
    };
  }

  @Get('squads/status')
  getSquadsTreasuryStatus() {
    return {
      ok: true,
      ...this.squadsTreasury.getStatusSnapshot(),
      guidedPolicyReply: this.squadsTreasury.buildGuidedPolicyReply(),
    };
  }

  @Post('squads/policy')
  updateSquadsTreasuryPolicy(@Body() body: Partial<SquadsTreasuryPolicy>) {
    try {
      const policy = this.squadsTreasury.updatePolicy(body || {});
      return {
        ok: true,
        policy,
        guidedPolicyReply: this.squadsTreasury.buildGuidedPolicyReply(),
      };
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Invalid Squads treasury policy');
    }
  }

  @Post('squads/draft-rebalance')
  async draftSquadsRebalance(
    @Body()
    body?: {
      targetAddress?: string;
      cluster?: SolanaClusterId;
      vaultIndex?: number;
      creatorAddress?: string;
      rebalanceUsd?: number;
      forceDraft?: boolean;
      notify?: boolean;
      source?: 'solana_bg_cron' | 'solana_ai_agent' | 'solana_manual';
    }
  ) {
    if (body?.targetAddress) {
      assertValidSolanaAddress(body.targetAddress, 'targetAddress');
    }
    if (body?.creatorAddress) {
      assertValidSolanaAddress(body.creatorAddress, 'creatorAddress');
    }
    try {
      return await this.squadsTreasury.auditAndDraftRebalanceProposal({
        targetAddress: body?.targetAddress,
        cluster: body?.cluster,
        vaultIndex: typeof body?.vaultIndex === 'number' ? body.vaultIndex : undefined,
        creatorAddress: body?.creatorAddress,
        rebalanceUsd: typeof body?.rebalanceUsd === 'number' ? body.rebalanceUsd : undefined,
        forceDraft: body?.forceDraft !== false,
        notify: Boolean(body?.notify),
        source: body?.source || 'solana_manual',
      });
    } catch (err: any) {
      throw new BadRequestException(err?.message || 'Squads V4 rebalance proposal drafting failed');
    }
  }

  @Get('treasury/:address')
  async auditTreasury(
    @Param('address') address: string,
    @Query('cluster') cluster?: string,
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanAddr = assertValidSolanaAddress(address, 'address');
    const resolvedCluster = normalizeSolanaCluster(
      cluster || clusterHeader,
      this.vault.getCluster()
    );
    return this.guard.auditSolanaTreasury(cleanAddr, resolvedCluster);
  }

  @Post('agent/chat')
  async chat(
    @Body()
    body: {
      message: string;
      ownerAddress?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    }
  ) {
    if (!body?.message?.trim()) {
      throw new BadRequestException('message is required');
    }
    return this.agent.runTurn({
      message: body.message.trim(),
      ownerAddress: body.ownerAddress?.trim() || undefined,
      history: body.history,
    });
  }

  /**
   * Solana Actions / Blinks spec endpoint: allows funding any iWallet Solana ZK Vault
   * Treasury PDA directly from any Blink-compatible wallet or client, with live CoinGecko
   * USD valuation displayed in the action metadata.
   */
  @Get('actions/fund-vault')
  @Header('X-Action-Version', '2.1.3')
  @Header('X-Blockchain-Ids', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1')
  async getFundVaultBlink(
    @Query('owner') owner?: string,
    @Query('cluster') cluster?: string
  ) {
    const resolvedCluster = this.vault.getCluster(cluster);
    const programId = this.vault.getProgramId(resolvedCluster);
    const solPrice = await this.coingecko
      .getSimplePrices(['solana'], ['usd'])
      .then((r) => Number(r.data?.solana?.usd ?? 0))
      .catch(() => 0);
    const validOwner = owner ? assertValidSolanaAddress(owner, 'owner') : null;
    const treasuryAddr =
      programId && validOwner
        ? deriveSolanaVaultPdas(programId, new PublicKey(validOwner)).treasuryPda.toBase58()
        : null;

    return {
      type: 'action',
      icon: 'https://iwalletfi.vercel.app/favicon.ico',
      title: 'Fund iWallet Solana ZK Vault',
      description: `Deposit ${resolvedCluster} SOL into a non-custodial BN254 Groth16 spend-policy Treasury PDA${
        treasuryAddr ? ` (${treasuryAddr.slice(0, 8)}...)` : ''
      }. Live SOL price via CoinGecko API: $${solPrice ? solPrice.toFixed(2) : 'N/A'}.`,
      label: 'Deposit 0.1 SOL',
      links: {
        actions: [
          {
            label: `Deposit 0.1 SOL (~$${(0.1 * solPrice).toFixed(2)})`,
            href: `/api/solana/actions/fund-vault?owner=${encodeURIComponent(owner || '')}&cluster=${encodeURIComponent(resolvedCluster)}&amount=0.1`,
          },
          {
            label: `Deposit 0.25 SOL (~$${(0.25 * solPrice).toFixed(2)})`,
            href: `/api/solana/actions/fund-vault?owner=${encodeURIComponent(owner || '')}&cluster=${encodeURIComponent(resolvedCluster)}&amount=0.25`,
          },
        ],
      },
    };
  }

  @Post('actions/fund-vault')
  @Header('X-Action-Version', '2.1.3')
  @Header('X-Blockchain-Ids', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1')
  async postFundVaultBlink(
    @Query('owner') owner: string,
    @Query('amount') amountStr: string,
    @Query('cluster') cluster: string | undefined,
    @Body() body: { account: string }
  ) {
    const resolvedCluster = this.vault.getCluster(cluster);
    const programId = this.vault.getProgramId(resolvedCluster);
    if (!programId) {
      throw new BadRequestException(
        `SOLANA_VAULT_PROGRAM_ID is not configured for Solana ${resolvedCluster}`
      );
    }
    if (!owner || !body?.account) {
      throw new BadRequestException('owner query param and body.account are required');
    }
    const amountSol = Math.max(0.001, Number(amountStr || 0.1));
    const payer = new PublicKey(body.account);
    const { treasuryPda } = deriveSolanaVaultPdas(programId, new PublicKey(owner));

    const connection = this.vault.getConnection(resolvedCluster);
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer,
        toPubkey: treasuryPda,
        lamports: Math.round(amountSol * LAMPORTS_PER_SOL),
      })
    );
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer;

    return {
      transaction: tx.serialize({ requireAllSignatures: false }).toString('base64'),
      message: `Deposit ${amountSol} SOL into iWallet ZK Vault Treasury ${treasuryPda.toBase58()}`,
    };
  }

  /**
   * Inspect an authority's on-chain Pinocchio PTB Router PolicyConfig PDA.
   */
  @Get('ptb/policy/:authority')
  async inspectPtbPolicy(
    @Param('authority') authority: string,
    @Query('cluster') cluster?: string,
    @Query('routerProgramId') routerProgramId?: string,
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanAuthority = assertValidSolanaAddress(authority, 'authority');
    const cleanRouter = routerProgramId
      ? assertValidSolanaAddress(routerProgramId, 'routerProgramId')
      : undefined;
    const resolvedCluster = normalizeSolanaCluster(
      cluster || clusterHeader,
      getSolanaCluster()
    );
    return this.ptb.inspectPolicy({
      authority: cleanAuthority,
      cluster: resolvedCluster,
      routerProgramId: cleanRouter,
    });
  }

  /**
   * Build an unsigned InitPolicy or UpdatePolicy transaction for the Solana PTB Router.
   */
  @Post('ptb/policy/build')
  async buildPtbPolicy(
    @Body()
    body: {
      action: 'init' | 'update';
      authority: string;
      maxSpendCap: string | number;
      paused?: boolean;
      whitelistedPrograms?: string[];
      cluster?: string;
      routerProgramId?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanAuthority = assertValidSolanaAddress(body?.authority, 'authority');
    if (body?.action !== 'init' && body?.action !== 'update') {
      throw new BadRequestException('action must be "init" or "update"');
    }
    if (body?.maxSpendCap === undefined || body?.maxSpendCap === null) {
      throw new BadRequestException('maxSpendCap is required');
    }
    const cleanWhitelist = Array.isArray(body.whitelistedPrograms)
      ? body.whitelistedPrograms.map((p, i) =>
          assertValidSolanaAddress(p, `whitelistedPrograms[${i}]`)
        )
      : undefined;
    const resolvedCluster = normalizeSolanaCluster(
      body.cluster || clusterHeader,
      getSolanaCluster()
    );
    return this.ptb.buildPolicyTransaction({
      action: body.action,
      authority: cleanAuthority,
      maxSpendCap: body.maxSpendCap,
      paused: Boolean(body.paused),
      whitelistedPrograms: cleanWhitelist,
      cluster: resolvedCluster,
      routerProgramId: body.routerProgramId
        ? assertValidSolanaAddress(body.routerProgramId, 'routerProgramId')
        : undefined,
    });
  }

  /**
   * Commits a Passkey-approved, authority-signed Solana PTB Policy transaction on-chain.
   */
  @Post('ptb/policy/commit')
  async commitPtbPolicy(
    @Body()
    body: {
      policyTicket: string;
      passkeySignature: string;
      signedTransactionBase64: string;
    }
  ) {
    if (!body?.policyTicket || !body?.passkeySignature || !body?.signedTransactionBase64) {
      throw new BadRequestException(
        'policyTicket, passkeySignature, and signedTransactionBase64 are required'
      );
    }
    try {
      return await this.ptb.commitPasskeyApprovedPolicy({
        policyTicket: body.policyTicket,
        passkeySignature: body.passkeySignature,
        signedTransactionBase64: body.signedTransactionBase64,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Build, CoinGecko-guard, simulate, optimize (ceil(CU * 1.1) + dynamic priority fee),
   * and serialize an atomic multi-step Solana PTB (V1 4KB or V0 + ALT fallback).
   */
  @Post('ptb/build-simulate')
  async buildAndSimulatePtb(
    @Body()
    body: {
      authority: string;
      payer?: string;
      cluster?: string;
      routerProgramId?: string;
      preferV1?: boolean;
      cuBufferMultiplier?: number;
      priorityFeePercentile?: number;
      legs: SolanaPtbLegInput[];
      guardPolicy?: Partial<GuardPolicy>;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanAuthority = assertValidSolanaAddress(body?.authority, 'authority');
    const cleanPayer = body?.payer ? assertValidSolanaAddress(body.payer, 'payer') : undefined;
    if (!Array.isArray(body?.legs) || body.legs.length === 0) {
      throw new BadRequestException('legs must be a non-empty array of Solana PTB steps');
    }
    const resolvedCluster = normalizeSolanaCluster(
      body.cluster || clusterHeader,
      getSolanaCluster()
    );
    try {
      return await this.ptb.buildAndSimulatePtb({
        authority: cleanAuthority,
        payer: cleanPayer,
        cluster: resolvedCluster,
        routerProgramId: body.routerProgramId
          ? assertValidSolanaAddress(body.routerProgramId, 'routerProgramId')
          : undefined,
        preferV1: body.preferV1,
        cuBufferMultiplier: body.cuBufferMultiplier,
        priorityFeePercentile: body.priorityFeePercentile,
        legs: body.legs,
        guardPolicy: body.guardPolicy,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  // ===========================================================================
  // $0-Deployment Solana Mainnet Endpoints (Zero Custom Contracts Required)
  // ===========================================================================

  @Get('zero-deploy/status')
  async getZeroDeployStatus(
    @Query('owner') owner?: string,
    @Query('cluster') cluster?: string,
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanOwner = owner ? assertValidSolanaAddress(owner, 'owner') : undefined;
    return this.vault.getZeroDeployStatus({
      ownerAddress: cleanOwner,
      cluster: cluster || clusterHeader || 'mainnet-beta',
    });
  }

  @Get('zero-deploy/my-account')
  async getMyZeroDeployAccount(
    @Query('cluster') cluster?: string,
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const resolvedCluster = normalizeSolanaCluster(
      cluster || clusterHeader,
      'mainnet-beta'
    );
    const user = currentUser();
    if (!user) {
      return {
        ok: true,
        bound: false,
        deploymentMode: 'zero_deploy_mainnet',
        deploymentCostUsd: 0,
        cluster: resolvedCluster,
        address: null,
        portfolio: null,
      };
    }

    const keys = [
      user.gmail,
      user.address,
      user.agentId,
      user.sub,
      getAuthPrincipalKey(),
    ].filter(Boolean) as string[];

    const binding =
      keys.length > 0
        ? await lookupCrossChainBindingForUser({
            chain: 'solana',
            network: resolvedCluster,
            keys,
          }).catch(() => null)
        : null;

    const boundAddress = binding?.owner_address || binding?.vault_address || null;
    if (!boundAddress) {
      return {
        ok: true,
        bound: false,
        deploymentMode: 'zero_deploy_mainnet',
        deploymentCostUsd: 0,
        cluster: resolvedCluster,
        address: null,
        portfolio: null,
      };
    }

    const status = await this.vault
      .getZeroDeployStatus({
        ownerAddress: boundAddress,
        cluster: resolvedCluster,
      })
      .catch(() => null);

    return {
      ok: true,
      bound: true,
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      cluster: resolvedCluster,
      address: boundAddress,
      handle: binding?.handle || null,
      domain: binding?.suins_name || null,
      preDeployedInfrastructure: status?.preDeployedInfrastructure ?? null,
      portfolio: status?.portfolio ?? null,
    };
  }

  @Post('zero-deploy/bind')
  async bindZeroDeployAccount(
    @Body()
    body: {
      ownerAddress: string;
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanOwner = assertValidSolanaAddress(body?.ownerAddress, 'ownerAddress');
    const resolvedCluster = normalizeSolanaCluster(
      body?.cluster || clusterHeader,
      'mainnet-beta'
    );
    const user = currentUser();
    const keys = [
      user?.gmail,
      user?.address,
      user?.agentId,
      user?.sub,
      getAuthPrincipalKey(),
    ].filter(Boolean) as string[];

    if (keys.length > 0) {
      bindSolanaOwnerForUser(keys, cleanOwner);
    }

    const binding = user
      ? await bindSolanaVaultForAuthenticatedUser({
          user,
          ownerAddress: cleanOwner,
          cluster: resolvedCluster,
        })
      : null;

    return {
      ok: true,
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      cluster: resolvedCluster,
      ownerAddress: cleanOwner,
      vaultAddress: binding?.vault_address || cleanOwner,
      boundInDirectory: Boolean(binding),
      handle: binding?.handle || null,
      domain: binding?.suins_name || null,
    };
  }

  @Post('zero-deploy/prepare-transfer')
  async prepareZeroDeployTransfer(
    @Body()
    body: {
      fromAddress: string;
      recipient: string;
      amount: number;
      asset?: 'SOL' | 'USDC' | 'USDT';
      cluster?: string;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    const cleanFrom = assertValidSolanaAddress(body?.fromAddress, 'fromAddress');
    if (!body?.recipient || typeof body.recipient !== 'string') {
      throw new BadRequestException('recipient (@username or base58 Solana address) is required');
    }
    try {
      return await this.vault.prepareZeroDeployTransfer({
        fromAddress: cleanFrom,
        recipient: body.recipient,
        amount: Number(body.amount),
        asset: body.asset || 'SOL',
        cluster: body.cluster || clusterHeader || 'mainnet-beta',
        user: currentUser(),
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('zero-deploy/broadcast')
  async broadcastZeroDeployTransfer(
    @Body()
    body: {
      signedTxBase64: string;
      cluster?: string;
      platformFee?: any;
    },
    @Headers('x-solana-cluster') clusterHeader?: string
  ) {
    if (!body?.signedTxBase64) {
      throw new BadRequestException('signedTxBase64 is required');
    }
    try {
      return await this.vault.broadcastZeroDeployTransaction({
        signedTxBase64: body.signedTxBase64,
        cluster: body.cluster || clusterHeader || 'mainnet-beta',
        platformFee: body.platformFee ?? null,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
