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
    @Query('service') serviceRaw?: string
  ) {
    const amount = Number(amountRaw || 0);
    const chainClean = String(chainRaw || 'sui').trim().toLowerCase();
    const chain: PlatformFeeChain =
      chainClean === 'solana' || chainClean === 'polygon' || chainClean === 'hyperliquid'
        ? chainClean
        : 'sui';
    const asset = String(assetRaw || (chain === 'solana' ? 'SOL' : 'SUI')).trim().toUpperCase();
    const decimals = Math.max(0, Math.min(18, Number(decimalsRaw || (asset === 'USDC' ? 6 : 9))));
    const service = (String(serviceRaw || 'spot_swap').trim() as PlatformFeeServiceKind) || 'spot_swap';

    return {
      ok: true,
      quote: buildPlatformFeeReceipt({
        chain,
        service,
        asset,
        decimals,
        grossAmount: Number.isFinite(amount) && amount > 0 ? amount : 0,
        treasuryAddress: chain === 'sui' ? suiSponsorAddress : undefined,
        collectedOnChain: false,
      }),
    };
  }
}
