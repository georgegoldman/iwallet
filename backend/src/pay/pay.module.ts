import { Module } from '@nestjs/common';
import { CardanoModule } from '../cardano/cardano.module.js';
import { EvmModule } from '../evm/evm.module.js';
import { NairaModule } from '../naira/naira.module.js';
import { NearIntentsModule } from '../near-intents/near-intents.module.js';
import { SolanaModule } from '../solana/solana.module.js';
import { PayController } from './pay.controller.js';
import { PayInvoiceService } from './pay-invoice.service.js';

@Module({
  imports: [CardanoModule, EvmModule, SolanaModule, NairaModule, NearIntentsModule],
  controllers: [PayController],
  providers: [PayInvoiceService],
  exports: [PayInvoiceService],
})
export class PayModule {}
