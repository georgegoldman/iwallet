import { Module } from '@nestjs/common';
import { NearIntentsController } from './near-intents.controller.js';
import { NearIntentsService, nearIntentsServiceSingleton } from './near-intents.service.js';

@Module({
  controllers: [NearIntentsController],
  providers: [
    {
      provide: NearIntentsService,
      useValue: nearIntentsServiceSingleton,
    },
  ],
  exports: [NearIntentsService],
})
export class NearIntentsModule {}
