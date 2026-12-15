import { Module } from '@nestjs/common';
import { PredictionIntelController } from './prediction.controller.js';
import {
  PredictionIntelService,
  predictionIntelServiceSingleton,
} from './prediction-intel.service.js';

@Module({
  controllers: [PredictionIntelController],
  providers: [{ provide: PredictionIntelService, useValue: predictionIntelServiceSingleton }],
  exports: [PredictionIntelService],
})
export class PredictionModule {}
