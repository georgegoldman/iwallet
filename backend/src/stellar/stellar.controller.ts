import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import {
  isValidStellarAccountId,
  isValidStellarContractId,
} from '../utils/constants.js';
import {
  StellarVaultService,
  bindStellarOwnerForUser,
} from './stellar-vault.service.js';
import {
  StellarAlertBriefService,
  type StellarPoolScoutRules,
} from './stellar-alert-brief.service.js';

function assertValidStellarAccount(value: string | undefined, fieldName: string): string {
  const clean = String(value || '').trim();
  if (!isValidStellarAccountId(clean)) {
    throw new BadRequestException(`${fieldName} must be a valid Stellar public key (G...)`);
  }
  return clean;
}

function assertValidStellarAddress(value: string | undefined, fieldName: string): string {
  const clean = String(value || '').trim();
  if (!isValidStellarAccountId(clean) && !isValidStellarContractId(clean)) {
    throw new BadRequestException(
      `${fieldName} must be a valid Stellar account (G...) or contract (C...) address`
    );
  }
  return clean;
}

@Public()
@Controller('api/stellar')
export class StellarController {
  constructor(
    private readonly vault: StellarVaultService,
    private readonly alerts: StellarAlertBriefService
  ) {}

  @Get('status')
  async getStatus(
    @Query('network') network?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    return this.vault.getRailStatus(network || networkHeader);
  }

  @Post('vault/bind-session')
  async bindSession(
    @Body() body: { ownerAddress: string; userKeys?: string[] }
  ) {
    const cleanOwner = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    bindStellarOwnerForUser(Array.isArray(body?.userKeys) ? body.userKeys : [], cleanOwner);
    return { ok: true, ownerAddress: cleanOwner };
  }

  @Get('vault/:owner')
  async getVault(
    @Param('owner') owner: string,
    @Query('network') network?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const cleanOwner = assertValidStellarAccount(owner, 'owner');
    try {
      return await this.vault.getVaultByOwner(cleanOwner, network || networkHeader);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ServiceUnavailableException(
        `Stellar vault lookup temporarily unavailable: ${msg}`
      );
    }
  }

  @Post('vault/build-init')
  async buildInitVault(
    @Body()
    body: {
      ownerAddress: string;
      identityHashHex: string;
      maxTxXlm?: number;
      dailyCapXlm?: number;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    if (!body?.identityHashHex) {
      throw new BadRequestException('identityHashHex is required');
    }
    try {
      return await this.vault.buildInitVaultTransaction({
        ownerAddress,
        identityHashHex: body.identityHashHex,
        maxTxXlm: Number(body.maxTxXlm ?? 5),
        dailyCapXlm: Number(body.dailyCapXlm ?? 20),
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-policy')
  async buildPolicy(
    @Body()
    body: {
      ownerAddress: string;
      maxTxXlm: number;
      dailyCapXlm: number;
      paused?: boolean;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    try {
      return await this.vault.buildUpdateVaultPolicyTransaction({
        ownerAddress,
        maxTxXlm: Number(body.maxTxXlm ?? 5),
        dailyCapXlm: Number(body.dailyCapXlm ?? 20),
        paused: Boolean(body.paused),
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-token-policy')
  async buildTokenPolicy(
    @Body()
    body: {
      ownerAddress: string;
      tokenContractId: string;
      decimals?: number;
      maxTxUi: number;
      dailyCapUi: number;
      paused?: boolean;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const tokenContractId = String(body?.tokenContractId || '').trim();
    if (!isValidStellarContractId(tokenContractId)) {
      throw new BadRequestException('tokenContractId must be a valid Stellar contract ID (C...)');
    }
    try {
      return await this.vault.buildSetTokenPolicyTransaction({
        ownerAddress,
        tokenContractId,
        decimals: Number.isInteger(body.decimals) ? Number(body.decimals) : 7,
        maxTxUi: Number(body.maxTxUi ?? 5),
        dailyCapUi: Number(body.dailyCapUi ?? 25),
        paused: Boolean(body.paused),
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/build-owner-withdraw')
  async buildOwnerWithdraw(
    @Body()
    body: {
      ownerAddress: string;
      tokenContractId: string;
      recipientAddress: string;
      amountBaseUnits: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const recipientAddress = assertValidStellarAddress(body?.recipientAddress, 'recipientAddress');
    const tokenContractId = String(body?.tokenContractId || '').trim();
    if (!isValidStellarContractId(tokenContractId)) {
      throw new BadRequestException('tokenContractId must be a valid Stellar contract ID (C...)');
    }
    let amountBaseUnits: bigint;
    try {
      amountBaseUnits = BigInt(body?.amountBaseUnits || '0');
    } catch {
      throw new BadRequestException('amountBaseUnits must be an integer string');
    }
    if (amountBaseUnits <= 0n) {
      throw new BadRequestException('amountBaseUnits must be positive');
    }
    try {
      return await this.vault.buildOwnerWithdrawTransaction({
        ownerAddress,
        tokenContractId,
        recipientAddress,
        amountBaseUnits,
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/relay-fee-bump')
  async relayFeeBump(
    @Body()
    body: {
      signedTransactionXdr: string;
      fundStarterDeposit?: boolean;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    if (!body?.signedTransactionXdr) {
      throw new BadRequestException('signedTransactionXdr is required');
    }
    try {
      return await this.vault.relayFeeBumpTransaction({
        signedTransactionXdr: body.signedTransactionXdr,
        fundStarterDeposit: body.fundStarterDeposit,
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('vault/execute-zk-withdraw')
  async executeZkWithdraw(
    @Body()
    body: {
      ownerAddress: string;
      tokenContractId?: string;
      recipientAddress: string;
      amountBaseUnits: string;
      decimals?: number;
      symbol?: string;
      nonceHex: string;
      proofAHex: string;
      proofBHex: string;
      proofCHex: string;
      network?: string;
    },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    const recipientAddress = assertValidStellarAddress(body?.recipientAddress, 'recipientAddress');
    let amountBaseUnits: bigint;
    try {
      amountBaseUnits = BigInt(body?.amountBaseUnits || '0');
    } catch {
      throw new BadRequestException('amountBaseUnits must be an integer string');
    }
    if (amountBaseUnits <= 0n) {
      throw new BadRequestException('amountBaseUnits must be positive');
    }
    if (!body?.nonceHex || !body?.proofAHex || !body?.proofBHex || !body?.proofCHex) {
      throw new BadRequestException('nonceHex, proofAHex, proofBHex, and proofCHex are required');
    }
    try {
      return await this.vault.executeZkWithdraw({
        ownerAddress,
        tokenContractId: body.tokenContractId,
        recipientAddress,
        amountBaseUnits,
        decimals: body.decimals,
        symbol: body.symbol,
        nonceHex: body.nonceHex,
        proofAHex: body.proofAHex,
        proofBHex: body.proofBHex,
        proofCHex: body.proofCHex,
        network: body.network || networkHeader,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Get('vault/:owner/history')
  async getVaultHistory(
    @Param('owner') owner: string,
    @Query('network') network?: string,
    @Query('limit') limit?: string,
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const cleanOwner = assertValidStellarAccount(owner, 'owner');
    return this.vault.getVaultHistory(cleanOwner, network || networkHeader, Number(limit || 10));
  }

  @Get('market')
  async getMarket(@Query('token') token?: string) {
    return this.vault.getStellarMarketOverview(token || 'XLM');
  }

  @Get('alerts/feed')
  getAlertsFeed() {
    const config = this.alerts.getPublicConfig();
    return {
      ok: true,
      chain: 'stellar',
      feed: this.alerts.getFeed(),
      config,
      latestScoutReport: this.alerts.getLatestScoutReport(),
      watchers: {
        poolScoutEnabled: config.dailyBriefEnabled,
        spikeMonitorEnabled: config.spikeMonitorEnabled,
        treasuryWatcherEnabled: config.treasuryWatcherEnabled,
        anyActive:
          config.dailyBriefEnabled ||
          config.spikeMonitorEnabled ||
          config.treasuryWatcherEnabled,
      },
    };
  }

  @Get('watchers/status')
  getWatchersStatus() {
    const config = this.alerts.getPublicConfig();
    return {
      ok: true,
      chain: 'stellar',
      poolScoutEnabled: config.dailyBriefEnabled,
      spikeMonitorEnabled: config.spikeMonitorEnabled,
      treasuryWatcherEnabled: config.treasuryWatcherEnabled,
      watchlistTokens: config.watchlistTokens,
      hasDiscordWebhook: config.hasDiscordWebhook,
      hasTelegramConfig: config.hasTelegramConfig,
      anyActive:
        config.dailyBriefEnabled ||
        config.spikeMonitorEnabled ||
        config.treasuryWatcherEnabled,
    };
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
    const nextPool =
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

    this.alerts.updateConfig({
      ...(nextPool !== undefined ? { dailyBriefEnabled: nextPool } : {}),
      ...(nextSpike !== undefined ? { spikeMonitorEnabled: nextSpike } : {}),
      ...(nextTreasury !== undefined ? { treasuryWatcherEnabled: nextTreasury } : {}),
    });
    return this.getWatchersStatus();
  }

  @Post('watchers/watchlist/add')
  addWatchlistTokens(@Body() body: { tokens?: string[]; token?: string }) {
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException(
        'Provide at least one Stellar token symbol (e.g. XLM, AQUA, SHX) or C... SAC contract.'
      );
    }
    return this.alerts.addWatchlistItems(list);
  }

  @Post('watchers/watchlist/remove')
  removeWatchlistTokens(@Body() body: { tokens?: string[]; token?: string }) {
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException('Provide at least one Stellar token symbol to remove.');
    }
    return this.alerts.removeWatchlistItems(list);
  }

  @Post('scout/config')
  updateScoutConfig(
    @Body()
    body: {
      rules?: Partial<StellarPoolScoutRules>;
      watchlistTokens?: string[];
      spikeAlertThresholdPct?: number;
      dailyBriefEnabled?: boolean;
      dailyBriefIntervalMinutes?: number;
      spikeMonitorEnabled?: boolean;
      spikeCheckIntervalMinutes?: number;
      treasuryWatcherEnabled?: boolean;
      discordWebhookUrl?: string;
      clearDiscordWebhook?: boolean;
      telegramBotToken?: string;
      telegramChatId?: string;
      clearTelegramConfig?: boolean;
    }
  ) {
    return {
      ok: true,
      chain: 'stellar',
      config: this.alerts.updateConfig(body || {}),
    };
  }

  @Post('scout/run')
  async runScoutNow(@Body() body?: { rules?: Partial<StellarPoolScoutRules> }) {
    return this.alerts.runDailyBriefNow('stellar_manual', body?.rules);
  }

  @Post('vault/faucet')
  async testnetFaucet(
    @Body() body: { ownerAddress: string; amountXlm?: number; network?: string },
    @Headers('x-stellar-network') networkHeader?: string
  ) {
    const reqNet = String(body?.network || networkHeader || 'testnet').toLowerCase();
    if (reqNet !== 'testnet') {
      throw new BadRequestException('Testnet XLM faucet is only available on Stellar Testnet.');
    }
    const ownerAddress = assertValidStellarAccount(body?.ownerAddress, 'ownerAddress');
    try {
      return await this.vault.fundTestnetVaultFaucet({
        ownerAddress,
        amountXlm: body?.amountXlm,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
