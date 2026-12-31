import { Module } from '@nestjs/common';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';

@Module({
  providers: [CoinGeckoAnalystService],
  exports: [CoinGeckoAnalystService],
})
export class CoinGeckoModule {}
