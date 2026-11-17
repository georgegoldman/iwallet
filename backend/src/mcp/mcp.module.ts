import { Global, Module } from '@nestjs/common';
import { McpService } from './mcp.service.js';

@Global()
@Module({
  providers: [McpService],
  exports: [McpService],
})
export class McpModule {}
