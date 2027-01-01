import { BadRequestException, Controller, Get, Header, Query } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import {
  PredictionIntelService,
  type PredictionChainVenue,
} from './prediction-intel.service.js';
import { evaluatePerpRiskGuardrails } from '../router/perps-router.service.js';
import { getPolymarketPlatformFeeBps, getPolymarketPlatformFeePct } from '../utils/constants.js';

@Public()
@Controller('api/markets')
export class PredictionIntelController {
  constructor(private readonly intel: PredictionIntelService) {}

  @Get('marquee')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  async getMarquee() {
    return this.intel.getLiveMarketMarqueeFeed();
  }

  @Get('predictions/fee-config')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  getPolymarketFeeConfig() {
    return {
      ok: true,
      venue: 'polymarket',
      feeBps: getPolymarketPlatformFeeBps(),
      feePct: getPolymarketPlatformFeePct(),
    };
  }

  @Get('predictions')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  async listPredictions(
    @Query('q') q?: string,
    @Query('category') category?: string,
    @Query('venue') venue?: string,
    @Query('sortBy') sortBy?: string,
    @Query('limit') limitRaw?: string
  ) {
    const cleanVenue: 'all' | PredictionChainVenue =
      venue === 'sui' || venue === 'stellar' || venue === 'polymarket' ? venue : 'all';
    const cleanSort =
      sortBy === 'volume24h' ||
      sortBy === 'volume' ||
      sortBy === 'liquidity' ||
      sortBy === 'ending_soon' ||
      sortBy === 'momentum'
        ? sortBy
        : 'grade';
    const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : 12;
    return this.intel.listGradedPredictionMarkets({
      search: q,
      category,
      venue: cleanVenue,
      sortBy: cleanSort,
      limit,
    });
  }

  @Get('predictions/analyze')
  async analyzePrediction(@Query('ref') ref?: string) {
    if (!ref || !ref.trim()) {
      throw new BadRequestException('ref query parameter is required');
    }
    const result = await this.intel.analyzePredictionMarket(ref);
    if (!result) {
      return { ok: false, error: `No active prediction market matched "${ref}".` };
    }
    return result;
  }

  @Get('predictions/history')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  async getPredictionHistory(
    @Query('tokenIds') tokenIdsRaw?: string,
    @Query('labels') labelsRaw?: string,
    @Query('interval') intervalRaw?: string,
    @Query('fallbackYesPct') fallbackYesPctRaw?: string,
    @Query('fallbackChange24hPct') fallbackChangeRaw?: string,
    @Query('includeNoComplement') includeNoRaw?: string
  ) {
    const tokenIds = String(tokenIdsRaw || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const labels = String(labelsRaw || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const interval =
      intervalRaw === '1h' ||
      intervalRaw === '6h' ||
      intervalRaw === '1d' ||
      intervalRaw === '1w' ||
      intervalRaw === '1m' ||
      intervalRaw === 'max'
        ? intervalRaw
        : '1d';
    const fallbackYesPct =
      fallbackYesPctRaw !== undefined && Number.isFinite(Number(fallbackYesPctRaw))
        ? Number(fallbackYesPctRaw)
        : undefined;
    const fallbackChange24hPct =
      fallbackChangeRaw !== undefined && Number.isFinite(Number(fallbackChangeRaw))
        ? Number(fallbackChangeRaw)
        : null;
    const includeNoComplement = includeNoRaw !== 'false';
    return this.intel.getPredictionOddsHistory({
      tokenIds,
      labels,
      interval,
      fallbackYesPct,
      fallbackChange24hPct,
      includeNoComplement,
    });
  }

  @Get('perps')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  async listPerps(
    @Query('symbol') symbol?: string,
    @Query('chain') chain?: string,
    @Query('limit') limitRaw?: string
  ) {
    const cleanChain =
      chain === 'sui' || chain === 'stellar' || chain === 'hyperliquid' ? chain : 'all';
    const limit = limitRaw && Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : 12;
    const markets = await this.intel.getLiveMultiChainPerps({
      symbol,
      chain: cleanChain,
      limit,
    });
    return {
      ok: true,
      chain: cleanChain,
      count: markets.length,
      markets,
      asOf: new Date().toISOString(),
    };
  }

  @Get('perps/simulate-risk')
  simulatePerpRisk(
    @Query('side') sideRaw?: string,
    @Query('collateralUsd') collateralRaw?: string,
    @Query('leverage') leverageRaw?: string,
    @Query('entryPriceUsd') entryRaw?: string
  ) {
    const side = String(sideRaw || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
    const collateralUsd = Number(collateralRaw || 50);
    const leverage = Number(leverageRaw || 3);
    const entryPriceUsd = Number(entryRaw || 1.85);
    return {
      ok: true,
      side,
      collateralUsd,
      leverage,
      entryPriceUsd,
      risk: evaluatePerpRiskGuardrails({
        side,
        collateralUsd,
        leverage,
        entryPriceUsd,
      }),
    };
  }
}
