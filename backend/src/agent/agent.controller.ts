import { Body, Controller, Get, HttpCode, HttpException, Post } from '@nestjs/common';
import { fetchActivePolicyFromChain } from '../index.js';
import { requireUser } from '../auth/user-context.js';
import {
  AgentService,
  type ActiveHistoryContextPayload,
} from '../agent/agent.service.js';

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
      const { message, history, pendingConfirmation, activeHistoryContext } = body ?? {};
      if (!message || !String(message).trim()) {
        throw new HttpException({ error: 'Message is required' }, 400);
      }
      const cleanHistory = Array.isArray(history)
        ? history
            .filter(
              (m: any) =>
                m &&
                (m.role === 'user' || m.role === 'assistant') &&
                typeof m.content === 'string' &&
                m.content.trim().length > 0
            )
            .slice(-10)
            .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: String(m.content) }))
        : undefined;
      const cleanPendingConfirmation =
        pendingConfirmation && typeof pendingConfirmation === 'object' && pendingConfirmation.domain
          ? {
              handle: pendingConfirmation.handle ? String(pendingConfirmation.handle) : undefined,
              domain: String(pendingConfirmation.domain),
              spelledLetters: pendingConfirmation.spelledLetters
                ? String(pendingConfirmation.spelledLetters)
                : undefined,
              asset: pendingConfirmation.asset ? String(pendingConfirmation.asset) : undefined,
              amount: pendingConfirmation.amount ? String(pendingConfirmation.amount) : undefined,
            }
          : null;
      const cleanActiveHistoryContext: ActiveHistoryContextPayload | null =
        activeHistoryContext &&
        typeof activeHistoryContext === 'object' &&
        Array.isArray(activeHistoryContext.rows) &&
        activeHistoryContext.rows.length > 0
          ? {
              identityId: activeHistoryContext.identityId
                ? String(activeHistoryContext.identityId)
                : undefined,
              handle: activeHistoryContext.handle ? String(activeHistoryContext.handle) : null,
              suinsName: activeHistoryContext.suinsName
                ? String(activeHistoryContext.suinsName)
                : null,
              isSelf: Boolean(activeHistoryContext.isSelf),
              selectedRowNumber:
                typeof activeHistoryContext.selectedRowNumber === 'number'
                  ? activeHistoryContext.selectedRowNumber
                  : null,
              rows: activeHistoryContext.rows
                .slice(0, 50)
                .filter((r: any) => r && Number.isFinite(Number(r.rowNumber)) && r.title)
                .map((r: any) => ({
                  rowNumber: Number(r.rowNumber),
                  digest: String(r.digest || ''),
                  category: r.category ? String(r.category) : undefined,
                  title: String(r.title).slice(0, 140),
                  subtitle: r.subtitle ? String(r.subtitle).slice(0, 140) : undefined,
                  amountFormatted: r.amountFormatted ? String(r.amountFormatted) : null,
                  timestamp: r.timestamp ? String(r.timestamp) : null,
                  counterpartyHandle: r.counterpartyHandle ? String(r.counterpartyHandle) : null,
                })),
            }
          : null;
      console.log(`\n🎙️ [Voice/Web User]: ${message}`);
      const result = await this.agent.runAgentTurn(String(message), false, {
        history: cleanHistory,
        pendingConfirmation: cleanPendingConfirmation,
        activeHistoryContext: cleanActiveHistoryContext,
      });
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
