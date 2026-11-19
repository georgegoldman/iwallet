import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { LiveVoiceController } from './live-voice.controller.js';
import { LiveVoiceService } from './live-voice.service.js';

@Module({
  imports: [AgentModule],
  controllers: [LiveVoiceController],
  providers: [LiveVoiceService],
  exports: [LiveVoiceService],
})
export class LiveVoiceModule {}
