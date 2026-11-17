import { Body, Controller, Get, HttpCode, HttpException, Post } from '@nestjs/common';
import { fetchActivePolicyFromChain } from '../index.js';
import { requireUser } from '../auth/user-context.js';
import { AgentService } from '../agent/agent.service.js';

@Controller('api')
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  // 4. Direct Launch Form Submission Endpoint (`/api/launch`) -> OpenRouter Agent / MCP Server
  @Post('launch')
  @HttpCode(200)
  async launch(@Body() body: Record<string, any>) {
    try {
      const {
        tokenSymbol,
        tokenName,
        tokenDesc,
        logoUrl,
        fundingAmountSui = 0.1,
        policyObjectId: _ignoredPolicyId,
      } = body ?? {};

      // Identity is the verified Google user of this request; userAddress/policy in the body are ignored
      const user = requireUser();

      const onChainPolicy = await fetchActivePolicyFromChain(user.address);
      const activePolicy = onChainPolicy?.policyObjectId;
      if (!activePolicy) {
        throw new HttpException(
          {
            error:
              'No active AgentPolicy found on-chain for your connected wallet. Connect Slush Wallet and sign the Risk Policy first.',
          },
          400
        );
      }

      const launchPrompt = `Launch a new coin with symbol "${tokenSymbol || 'PEPE'}", name "${tokenName || 'Pepe Coin'}", description "${tokenDesc || 'Launched via iWallet Agentic Commerce'}", logo URL "${logoUrl || 'https://example.com/logo.png'}", and fundingAmountSui ${Number(fundingAmountSui) || 0.1} using launch_and_tunnel against my synced policyObjectId ${activePolicy}.`;
      console.log(`\n🚀 [Launch Form Submitted]: ${launchPrompt}`);
      const result = await this.agent.runAgentTurn(launchPrompt);

      return result;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ error: message }, 500);
    }
  }

  // Voice / Chat command endpoint
  @Post('chat')
  @HttpCode(200)
  async chat(@Body() body: Record<string, any>) {
    try {
      const { message } = body ?? {};
      if (!message || !String(message).trim()) {
        throw new HttpException({ error: 'Message is required' }, 400);
      }
      console.log(`\n🎙️ [Voice/Web User]: ${message}`);
      const result = await this.agent.runAgentTurn(String(message), false);
      console.log(`🤖 [Agent]: ${result.reply}\n`);

      return result;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error handling /api/chat:', err);
      throw new HttpException({ error: message }, 500);
    }
  }
}
