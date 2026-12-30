import { Module } from '@nestjs/common';
import { EvmController } from './evm.controller.js';
import { EvmRailService } from './evm-rail.service.js';

@Module({
  controllers: [EvmController],
  providers: [EvmRailService],
  exports: [EvmRailService],
})
export class EvmModule {}
