import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { StatusController } from './status.controller.js';

@Module({
  imports: [AgentModule],
  controllers: [StatusController],
})
export class StatusModule {}
