import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { MarketResearchModule } from '../market-research/market-research.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { LiveVoiceController } from './live-voice.controller.js';
import { LiveVoiceService } from './live-voice.service.js';

@Module({
  imports: [AgentModule, MarketResearchModule, OrchestratorModule],
  controllers: [LiveVoiceController],
  providers: [LiveVoiceService],
  exports: [LiveVoiceService],
})
export class LiveVoiceModule {}
