import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { MarketResearchModule } from '../market-research/market-research.module.js';
import { OrchestratorService } from './orchestrator.service.js';

@Module({
  imports: [AgentModule, MarketResearchModule],
  providers: [OrchestratorService],
  exports: [OrchestratorService],
})
export class OrchestratorModule {}
