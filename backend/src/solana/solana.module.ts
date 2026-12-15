import { Module } from '@nestjs/common';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaAgentService } from './solana-agent.service.js';
import { SolanaAlertBriefService } from './solana-alert-brief.service.js';
import { SolanaController } from './solana.controller.js';
import { SolanaGuardService } from './solana-guard.service.js';
import { SolanaPtbService } from './solana-ptb.service.js';
import { SolanaVaultService } from './solana-vault.service.js';
import { SquadsTreasuryService } from './squads-treasury.service.js';

@Module({
  controllers: [SolanaController],
  providers: [
    CoinGeckoAnalystService,
    SolanaGuardService,
    SolanaPtbService,
    SolanaVaultService,
    SolanaAgentService,
    SolanaAlertBriefService,
    SquadsTreasuryService,
  ],
  exports: [
    CoinGeckoAnalystService,
    SolanaGuardService,
    SolanaPtbService,
    SolanaVaultService,
    SolanaAgentService,
    SolanaAlertBriefService,
    SquadsTreasuryService,
  ],
})
export class SolanaModule {}
