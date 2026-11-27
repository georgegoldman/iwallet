import { Module } from '@nestjs/common';
import { MemoryModule } from '../memory/memory.module.js';
import { MarketResearchController } from './market-research.controller.js';
import { MarketResearchAgentService } from './market-research.service.js';

@Module({
  imports: [MemoryModule],
  controllers: [MarketResearchController],
  providers: [MarketResearchAgentService],
  exports: [MarketResearchAgentService],
})
export class MarketResearchModule {}
