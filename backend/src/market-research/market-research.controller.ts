import { Body, Controller, Get, HttpCode, HttpException, Post, Query } from '@nestjs/common';
import { AllowAgent, Public } from '../auth/auth.guard.js';
import { currentUser } from '../auth/user-context.js';
import type { AnalysisTimeframe } from '../market/sui-market-intel.js';
import { MarketResearchAgentService } from './market-research.service.js';

@Controller('api')
export class MarketResearchController {
  constructor(private readonly researchAgent: MarketResearchAgentService) {}

  /**
   * Authenticated specialist Market Research & Forecast Service Agent endpoint (`POST /api/market-research/predict`).
   * Accessible to signed-in human users and authenticated iWallet agents; passes caller identity
   * and optional chat history so Context Engineering adapts to user trading rules & continuity.
   */
  @AllowAgent()
  @Post('market-research/predict')
  @HttpCode(200)
  async predictPost(@Body() body: Record<string, any>) {
    try {
      const user = currentUser();
      const asset = body?.asset ? String(body.asset).trim() : undefined;
      const horizon = body?.horizon ? String(body.horizon).trim() : undefined;
      const timeframe = body?.timeframe
        ? (String(body.timeframe).trim() as AnalysisTimeframe)
        : undefined;
      const question = body?.question ? String(body.question).trim() : undefined;
      const history = Array.isArray(body?.history)
        ? body.history
            .filter(
              (m: any) =>
                m &&
                (m.role === 'user' || m.role === 'assistant') &&
                typeof m.content === 'string' &&
                m.content.trim().length > 0
            )
            .slice(-24)
            .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: String(m.content) }))
        : undefined;
      const includeChart = body?.includeChart !== false;
      const includeNewsResearch = body?.includeNewsResearch !== false;
      const includeLlmSynthesis = body?.includeLlmSynthesis !== false;
      const fresh = Boolean(body?.fresh);

      const report = await this.researchAgent.predictMarketOutlook({
        asset,
        horizon,
        timeframe,
        question,
        user,
        history,
        includeChart,
        includeNewsResearch,
        includeLlmSynthesis,
        fresh,
      });
      return { ok: true, ...report };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  /**
   * Public 60s-cached Market Terminal forecast endpoint (`GET /api/sui-market/forecast`).
   * Runs quantitative + macro modeling by default (plus cached LLM/search enrichment when enabled)
   * with in-flight deduplication to guard against unauthenticated polling spikes.
   */
  @Public()
  @Get('sui-market/forecast')
  async forecastGet(@Query() query: Record<string, string | undefined>) {
    try {
      const asset = (query.asset || 'SUI').trim();
      const horizon = (query.horizon || '7d').trim();
      const timeframe = query.timeframe
        ? (query.timeframe.trim() as AnalysisTimeframe)
        : undefined;
      const includeChart = query.includeChart === 'true' || query.includeChart === '1';
      const includeAi = query.includeAi === 'true' || query.includeAi === '1';

      const report = await this.researchAgent.predictMarketOutlook({
        asset,
        horizon,
        timeframe,
        includeChart,
        includeNewsResearch: includeAi,
        includeLlmSynthesis: includeAi,
      });
      return { ok: true, ...report };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }
}
