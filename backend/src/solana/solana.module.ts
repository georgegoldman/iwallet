import { Module } from '@nestjs/common';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaAgentService } from './solana-agent.service.js';
import { SolanaController } from './solana.controller.js';
import { SolanaGuardService } from './solana-guard.service.js';
import { SolanaVaultService } from './solana-vault.service.js';

@Module({
  controllers: [SolanaController],
  providers: [
    CoinGeckoAnalystService,
    SolanaGuardService,
    SolanaVaultService,
    SolanaAgentService,
  ],
  exports: [
    CoinGeckoAnalystService,
    SolanaGuardService,
    SolanaVaultService,
    SolanaAgentService,
  ],
})
export class SolanaModule {}
