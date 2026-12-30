import { Module } from '@nestjs/common';
import { NairaModule } from '../naira/naira.module.js';
import { PayModule } from '../pay/pay.module.js';
import { AccountController } from './account.controller.js';

@Module({
  imports: [NairaModule, PayModule],
  controllers: [AccountController],
})
export class AccountModule {}
