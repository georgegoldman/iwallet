import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { PolicyController } from './policy.controller.js';

@Module({
  imports: [AgentModule],
  controllers: [PolicyController],
})
export class PolicyModule {}
