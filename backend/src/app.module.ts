import { Module } from '@nestjs/common';
import { AccountModule } from './account/account.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AgentModule } from './agent/agent.module.js';
import { IWalletModule } from './iwallet/iwallet.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { PolicyModule } from './policy/policy.module.js';
import { StatusModule } from './status/status.module.js';
import { UiModule } from './ui/ui.module.js';
import { UserDataModule } from './user-data/user-data.module.js';

@Module({
  imports: [
    AuthModule,
    AccountModule,
    McpModule,
    AgentModule,
    StatusModule,
    IWalletModule,
    PolicyModule,
    UserDataModule,
    UiModule,
  ],
})
export class AppModule {}
