import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { IWalletController } from './iwallet.controller.js';

@Module({
  imports: [AgentModule],
  controllers: [IWalletController],
})
export class IWalletModule {}
