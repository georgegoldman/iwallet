import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { VaultWorkerModule } from '../vault-worker/vault-worker.module.js';
import { BillsController } from './bills.controller.js';
import { BillsService } from './bills.service.js';

@Module({
  imports: [AuthModule, VaultWorkerModule],
  controllers: [BillsController],
  providers: [BillsService],
  exports: [BillsService],
})
export class BillsModule {}
