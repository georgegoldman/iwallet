import { Module } from '@nestjs/common';
import { VtuController } from './vtu.controller.js';

@Module({
  controllers: [VtuController],
})
export class VtuModule {}
