import { Module, Optional, type OnModuleInit } from '@nestjs/common';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import {
  SuiAlertBriefService,
  suiAlertBriefServiceSingleton,
} from './sui-alert-brief.service.js';
import { SuiGuardController } from './sui-guard.controller.js';
import {
  SuiGuardService,
  suiGuardServiceSingleton,
} from './sui-guard.service.js';
import {
  SuiMultisigTreasuryService,
  suiMultisigTreasuryServiceSingleton,
} from './sui-multisig-treasury.service.js';

@Module({
  controllers: [SuiGuardController],
  providers: [
    { provide: SuiGuardService, useValue: suiGuardServiceSingleton },
    { provide: SuiAlertBriefService, useValue: suiAlertBriefServiceSingleton },
    { provide: SuiMultisigTreasuryService, useValue: suiMultisigTreasuryServiceSingleton },
  ],
  exports: [SuiGuardService, SuiAlertBriefService, SuiMultisigTreasuryService],
})
export class SuiGuardModule implements OnModuleInit {
  constructor(@Optional() private readonly gateway?: VaultEventsGateway) {}

  onModuleInit(): void {
    suiAlertBriefServiceSingleton.attachGateway(this.gateway);
    suiAlertBriefServiceSingleton.startBackgroundScheduler();
  }
}
