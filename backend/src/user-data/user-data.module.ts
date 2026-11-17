import { Module } from '@nestjs/common';
import { UserDataController } from './user-data.controller.js';

@Module({
  controllers: [UserDataController],
})
export class UserDataModule {}
