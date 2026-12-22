import { Module, Optional, type OnModuleInit } from '@nestjs/common';
import { SolanaModule } from '../solana/solana.module.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import {
  StellarAlertBriefService,
  stellarAlertBriefServiceSingleton,
} from './stellar-alert-brief.service.js';
import { StellarController } from './stellar.controller.js';
import { StellarVaultService } from './stellar-vault.service.js';

@Module({
  imports: [SolanaModule],
  controllers: [StellarController],
  providers: [
    StellarVaultService,
    { provide: StellarAlertBriefService, useValue: stellarAlertBriefServiceSingleton },
  ],
  exports: [StellarVaultService, StellarAlertBriefService],
})
export class StellarModule implements OnModuleInit {
  constructor(@Optional() private readonly gateway?: VaultEventsGateway) {}

  onModuleInit(): void {
    stellarAlertBriefServiceSingleton.attachGateway(this.gateway);
    stellarAlertBriefServiceSingleton.startBackgroundScheduler();
  }
}
