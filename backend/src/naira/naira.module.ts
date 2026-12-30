import { Module, Optional } from '@nestjs/common';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { LinqOfframpService, linqOfframpServiceSingleton } from './linq-offramp.service.js';
import { LinqOnrampService, linqOnrampServiceSingleton } from './linq-onramp.service.js';
import { NairaController } from './naira.controller.js';

@Module({
  controllers: [NairaController],
  providers: [
    {
      provide: LinqOnrampService,
      useFactory: (vaultGateway?: VaultEventsGateway) => {
        linqOnrampServiceSingleton.attachVaultGateway(vaultGateway);
        return linqOnrampServiceSingleton;
      },
      inject: [{ token: VaultEventsGateway, optional: true }],
    },
    {
      provide: LinqOfframpService,
      useFactory: (vaultGateway?: VaultEventsGateway) => {
        linqOfframpServiceSingleton.attachVaultGateway(vaultGateway);
        return linqOfframpServiceSingleton;
      },
      inject: [{ token: VaultEventsGateway, optional: true }],
    },
  ],
  exports: [LinqOnrampService, LinqOfframpService],
})
export class NairaModule {
  constructor(@Optional() vaultGateway?: VaultEventsGateway) {
    linqOnrampServiceSingleton.attachVaultGateway(vaultGateway);
    linqOfframpServiceSingleton.attachVaultGateway(vaultGateway);
  }
}
