import { Controller, Get, Query } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { gasStationAddress as suiSponsorAddress } from '../gas-station/gas-station.service.js';
import {
  buildPlatformFeeReceipt,
  getPlatformFeeLedgerSummary,
  type PlatformFeeChain,
  type PlatformFeeServiceKind,
} from './platform-fee.js';

@Public()
@Controller('api/platform/fees')
export class PlatformFeeController {
  @Get()
  getScheduleAndRevenue() {
    return getPlatformFeeLedgerSummary({
      suiFallbackTreasury: suiSponsorAddress,
    });
  }

  @Get('quote')
  quoteFee(
    @Query('amount') amountRaw?: string,
    @Query('chain') chainRaw?: string,
    @Query('asset') assetRaw?: string,
    @Query('decimals') decimalsRaw?: string,
    @Query('service') serviceRaw?: string,
    @Query('notionalUsd') notionalUsdRaw?: string
  ) {
    const amount = Number(amountRaw || 0);
    const chainClean = String(chainRaw || 'sui').trim().toLowerCase();
    const chain: PlatformFeeChain =
      chainClean === 'stellar' ||
      chainClean === 'polygon' ||
      chainClean === 'cardano' ||
      chainClean === 'hyperliquid'
        ? chainClean
        : 'sui';
    const defaultAsset =
      chain === 'stellar'
        ? 'XLM'
        : chain === 'cardano'
          ? 'ADA'
          : chain === 'polygon' || chain === 'hyperliquid'
            ? 'USDC'
            : 'SUI';
    const asset = String(assetRaw || defaultAsset).trim().toUpperCase();
    const defaultDecimals =
      asset === 'USDC' || asset === 'USDT' ? 6 : chain === 'stellar' || asset === 'XLM' ? 7 : 9;
    const decimals = Math.max(0, Math.min(18, Number(decimalsRaw || defaultDecimals)));
    const service =
      (String(serviceRaw || 'spot_swap').trim() as PlatformFeeServiceKind) || 'spot_swap';

    const parsedNotional =
      notionalUsdRaw !== undefined && String(notionalUsdRaw).trim() !== ''
        ? Number(notionalUsdRaw)
        : NaN;
    const notionalUsd =
      Number.isFinite(parsedNotional) && parsedNotional > 0 ? parsedNotional : undefined;

    return {
      ok: true,
      quote: buildPlatformFeeReceipt({
        chain,
        service,
        asset,
        decimals,
        grossAmount: Number.isFinite(amount) && amount > 0 ? amount : 0,
        notionalUsd,
        treasuryAddress: chain === 'sui' ? suiSponsorAddress : undefined,
        collectedOnChain: false,
      }),
    };
  }
}
