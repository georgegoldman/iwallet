import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { SuiAlertBriefService } from './sui-alert-brief.service.js';
import { SuiGuardService, type SuiPoolScoutRules } from './sui-guard.service.js';
import {
  SuiMultisigTreasuryService,
  type SuiMultisigTreasuryPolicy,
} from './sui-multisig-treasury.service.js';

@Public()
@Controller('api/sui/guard')
export class SuiGuardController {
  constructor(
    private readonly guard: SuiGuardService,
    private readonly alerts: SuiAlertBriefService,
    private readonly treasury: SuiMultisigTreasuryService
  ) {}

  @Get('alerts/feed')
  getAlertsFeed() {
    const config = this.alerts.getPublicConfig();
    const treasuryPolicy = this.treasury.getPolicy();
    return {
      ok: true,
      chain: 'sui',
      feed: this.alerts.getFeed(),
      config,
      latestScoutReport: this.alerts.getLatestScoutReport(),
      watchers: {
        poolScoutEnabled: config.dailyBriefEnabled,
        spikeMonitorEnabled: config.spikeMonitorEnabled,
        treasuryWatcherEnabled: treasuryPolicy.watcherEnabled,
        anyActive:
          config.dailyBriefEnabled ||
          config.spikeMonitorEnabled ||
          treasuryPolicy.watcherEnabled,
      },
    };
  }

  @Get('watchers/status')
  getWatchersStatus() {
    const config = this.alerts.getPublicConfig();
    const treasuryPolicy = this.treasury.getPolicy();
    return {
      ok: true,
      chain: 'sui',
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

    if (nextPool !== undefined || nextSpike !== undefined) {
      this.alerts.updateConfig({
        ...(nextPool !== undefined ? { dailyBriefEnabled: nextPool } : {}),
        ...(nextSpike !== undefined ? { spikeMonitorEnabled: nextSpike } : {}),
      });
    }
    if (nextTreasury !== undefined) {
      this.treasury.updatePolicy({ watcherEnabled: nextTreasury });
    }
    return this.getWatchersStatus();
  }

  @Post('watchers/watchlist/add')
  addWatchlistTokens(@Body() body: { tokens?: string[]; token?: string }) {
    const list = [
      ...(Array.isArray(body?.tokens) ? body.tokens : []),
      ...(typeof body?.token === 'string' && body.token.trim() ? [body.token] : []),
    ];
    if (list.length === 0) {
      throw new BadRequestException('Provide at least one Sui token symbol or Move coinType to watch.');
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
      throw new BadRequestException('Provide at least one Sui token symbol to remove.');
    }
    return this.alerts.removeWatchlistItems(list);
  }

  @Post('scout/config')
  updateScoutConfig(
    @Body()
    body: {
      rules?: Partial<SuiPoolScoutRules>;
      watchlistTokens?: string[];
      spikeAlertThresholdPct?: number;
      dailyBriefEnabled?: boolean;
      dailyBriefIntervalMinutes?: number;
      spikeMonitorEnabled?: boolean;
      spikeCheckIntervalMinutes?: number;
      discordWebhookUrl?: string;
      clearDiscordWebhook?: boolean;
      telegramBotToken?: string;
      telegramChatId?: string;
      clearTelegramConfig?: boolean;
    }
  ) {
    return {
      ok: true,
      chain: 'sui',
      config: this.alerts.updateConfig(body || {}),
    };
  }

  @Post('scout/run')
  async runScoutNow(@Body() body?: { rules?: Partial<SuiPoolScoutRules> }) {
    return this.alerts.runDailyBriefNow('sui_manual', body?.rules);
  }

  @Get('price-guard/config')
  getPriceGuardConfig() {
    return this.guard.getPriceGuardConfig();
  }

  @Post('price-guard/config')
  updatePriceGuardConfig(
    @Body() body: { maxSpreadPct?: number; maxDeviationBps?: number }
  ) {
    return this.guard.updatePriceGuardConfig(body || {});
  }

  @Get('due-diligence')
  async getDueDiligence(@Query('token') token: string) {
    if (!token || !token.trim()) {
      throw new BadRequestException('Missing ?token= query parameter (e.g. DEEP, CETUS, SUI, or Move coinType).');
    }
    return this.guard.auditSuiTokenDueDiligence(token.trim());
  }

  @Get('treasury/status')
  getTreasuryStatus() {
    return {
      ok: true,
      ...this.treasury.getStatus(),
    };
  }

  @Post('treasury/policy')
  updateTreasuryPolicy(@Body() body: Partial<SuiMultisigTreasuryPolicy>) {
    const policy = this.treasury.updatePolicy(body || {});
    return {
      ok: true,
      chain: 'sui',
      policy,
      multisig: this.treasury.deriveMultisigMetadata(policy),
    };
  }

  @Post('treasury/check')
  async checkTreasuryNow(@Body() body?: { address?: string }) {
    return this.treasury.checkTreasuryNow('sui_manual', body?.address);
  }

  @Post('treasury/draft-proposal')
  async draftProposal(
    @Body() body?: { sellSymbol?: string; rebalanceUsd?: number }
  ) {
    const draft = await this.treasury.draftRebalanceProposal({
      source: 'sui_manual',
      sellSymbol: body?.sellSymbol,
      rebalanceUsd: body?.rebalanceUsd,
    });
    return { ok: true, chain: 'sui', proposal: draft };
  }
}
