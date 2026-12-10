import { Module } from '@nestjs/common';
import { AutopilotController } from './autopilot.controller.js';
import { AutopilotService } from './autopilot.service.js';

@Module({
  controllers: [AutopilotController],
  providers: [AutopilotService],
  exports: [AutopilotService],
})
export class AutopilotModule {}
