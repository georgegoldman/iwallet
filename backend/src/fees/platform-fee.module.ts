import { Module } from '@nestjs/common';
import { PlatformFeeController } from './platform-fee.controller.js';

@Module({
  controllers: [PlatformFeeController],
})
export class PlatformFeeModule {}
