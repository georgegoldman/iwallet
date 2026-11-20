import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { VaultEventListenerService } from './vault-event-listener.service.js';
import { VaultEventsGateway } from './vault-events.gateway.js';

@Global()
@Module({
  imports: [AuthModule],
  providers: [VaultEventListenerService, VaultEventsGateway],
  exports: [VaultEventListenerService, VaultEventsGateway],
})
export class VaultWorkerModule {}
