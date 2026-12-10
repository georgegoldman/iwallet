import { Controller, Get, HttpException, Query } from '@nestjs/common';
import { requireExecutionContext } from '../auth/user-context.js';
import { sanitizeUserFacingReply } from '../agent/user-error-sanitizer.js';
import { AutopilotService } from './autopilot.service.js';
import type { AutopilotRiskTier } from './autopilot.types.js';

/**
 * Strictly Read-Only Autopilot Status Controller.
 * All Autopilot mutations (start, scan, pause-to-yield, resume, recall) execute strictly
 * through Layer 4 MCP tools & `/api/a2ui/action` (Zero-Mutating-REST invariant).
 */
@Controller('api/autopilot')
export class AutopilotController {
  constructor(private readonly autopilot: AutopilotService) {}

  @Get('status')
  async getStatus(
    @Query('capitalUsd') capitalUsdRaw?: string,
    @Query('dailyTargetUsd') dailyTargetUsdRaw?: string,
    @Query('riskTier') riskTierRaw?: string,
    @Query('fresh') freshRaw?: string
  ) {
    try {
      const ctx = requireExecutionContext();
      const proposedCapitalUsd = capitalUsdRaw ? Number(capitalUsdRaw) : undefined;
      const dailyTargetUsd = dailyTargetUsdRaw ? Number(dailyTargetUsdRaw) : undefined;
      const cleanTier = String(riskTierRaw || '').trim().toUpperCase();
      const riskTier: AutopilotRiskTier | undefined =
        cleanTier === 'CONSERVATIVE' || cleanTier === 'MODERATE' || cleanTier === 'AGGRESSIVE'
          ? (cleanTier as AutopilotRiskTier)
          : undefined;
      const snapshot = await this.autopilot.getCockpitOrProposal(ctx.user, {
        ...(Number.isFinite(proposedCapitalUsd) && (proposedCapitalUsd as number) >= 10
          ? { proposedCapitalUsd }
          : {}),
        ...(Number.isFinite(dailyTargetUsd) && (dailyTargetUsd as number) >= 0.5
          ? { dailyTargetUsd }
          : {}),
        ...(riskTier ? { riskTier } : {}),
        fresh: freshRaw === '1' || freshRaw === 'true',
      });
      return { ok: true, cockpit: snapshot };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpException(
        {
          ok: false,
          error: sanitizeUserFacingReply(msg) || 'Unable to load Autopilot status right now.',
        },
        500
      );
    }
  }
}
