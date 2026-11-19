import { Module } from '@nestjs/common';
import { McpModule } from '../mcp/mcp.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { AgentController } from './agent.controller.js';
import { AgentService } from './agent.service.js';

@Module({
  imports: [McpModule, MemoryModule],
  controllers: [AgentController],
  providers: [AgentService],
  exports: [AgentService],
})
export class AgentModule {}
