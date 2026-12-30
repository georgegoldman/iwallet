import { Module } from '@nestjs/common';
import { CardanoController } from './cardano.controller.js';
import { CardanoRailService } from './cardano-rail.service.js';

@Module({
  controllers: [CardanoController],
  providers: [CardanoRailService],
  exports: [CardanoRailService],
})
export class CardanoModule {}
