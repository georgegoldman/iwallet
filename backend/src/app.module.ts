import { Module } from '@nestjs/common';
import { AccountModule } from './account/account.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AgentModule } from './agent/agent.module.js';
import { AutopilotModule } from './autopilot/autopilot.module.js';
import { BillsModule } from './bills/bills.module.js';
import { CardanoModule } from './cardano/cardano.module.js';
import { ChatDagModule } from './chat-dag/chat-dag.module.js';
import { EvmModule } from './evm/evm.module.js';
import { IWalletModule } from './iwallet/iwallet.module.js';
import { LiveVoiceModule } from './live-voice/live-voice.module.js';
import { MarketResearchModule } from './market-research/market-research.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { MemoryModule } from './memory/memory.module.js';
import { NairaModule } from './naira/naira.module.js';
import { NearIntentsModule } from './near-intents/near-intents.module.js';
import { NftModule } from './nft/nft.module.js';
import { OrchestratorModule } from './orchestrator/orchestrator.module.js';
import { PayModule } from './pay/pay.module.js';
import { PolicyModule } from './policy/policy.module.js';
import { PlatformFeeModule } from './fees/platform-fee.module.js';
import { PredictionModule } from './prediction/prediction.module.js';
import { CoinGeckoModule } from './coingecko/coingecko.module.js';
import { StellarModule } from './stellar/stellar.module.js';
import { SuiGuardModule } from './sui-guard/sui-guard.module.js';
import { StatusModule } from './status/status.module.js';
import { UiModule } from './ui/ui.module.js';
import { UserDataModule } from './user-data/user-data.module.js';
import { VaultWorkerModule } from './vault-worker/vault-worker.module.js';
import { VtuModule } from './vtu/vtu.module.js';

@Module({
  imports: [
    AuthModule,
    AccountModule,
    McpModule,
    MemoryModule,
    NairaModule,
    NearIntentsModule,
    NftModule,
    AgentModule,
    AutopilotModule,
    BillsModule,
    CardanoModule,
    EvmModule,
    OrchestratorModule,
    PayModule,
    LiveVoiceModule,
    MarketResearchModule,
    VaultWorkerModule,
    ChatDagModule,
    StatusModule,
    IWalletModule,
    PolicyModule,
    PlatformFeeModule,
    PredictionModule,
    CoinGeckoModule,
    StellarModule,
    SuiGuardModule,
    UserDataModule,
    UiModule,
    VtuModule,
  ],
})
export class AppModule {}
