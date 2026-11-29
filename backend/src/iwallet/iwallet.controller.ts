import { Body, Controller, HttpCode, HttpException, Optional, Post } from '@nestjs/common';
import { getAgentPortfolio } from '../index.js';
import { saveProtocolObjectId } from '../db.js';
import { requireUser } from '../auth/user-context.js';
import { getOwnedIWalletAgentsForUser } from '../iwallet_zk.js';
import { executePendingZkIntentOnServer } from '../zk/zk-executor.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { ChatEventStreamService } from '../chat-dag/chat-event-stream.service.js';
import { resolveCanonicalRoomKey } from '../chat-dag/chat-dag.extractor.js';

/**
 * IWalletController (`src/iwallet/iwallet.controller.ts`).
 */
@Controller('api')
export class IWalletController {
  constructor(@Optional() private readonly chatEventStream?: ChatEventStreamService) {}

  /**
   * Executes a pending ZK spend intent (`send_asset`, `launch_and_tunnel`, `buy_from_curve`, `sell_to_curve`)
   * using ONLY a BN254 Groth16 proof generated locally on the user's machine.
   */
  @Post('zk/execute-intent')
  @HttpCode(200)
  async executeZkIntent(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const { intentToken, nonceHex, proofBytesHex, publicInputsBytesHex } = body ?? {};
      if (!intentToken || !nonceHex || !proofBytesHex || !publicInputsBytesHex) {
        throw new Error(
          'Missing required client Groth16 proof fields: intentToken, nonceHex, proofBytesHex, publicInputsBytesHex.'
        );
      }

      const execRes = await executePendingZkIntentOnServer({
        intentToken: String(intentToken),
        nonceHex: String(nonceHex),
        proofBytesHex: String(proofBytesHex),
        publicInputsBytesHex: String(publicInputsBytesHex),
      });

      const receipt = buildReceiptFromStep({
        tool: execRes.toolName,
        args: execRes.toolArgs,
        result: JSON.stringify(execRes.result),
      });

      if (receipt && this.chatEventStream) {
        const roomKey = resolveCanonicalRoomKey({
          userAddress: user.address,
          gmail: user.gmail,
          vaultId: user.agentId,
        });
        if (roomKey) {
          this.chatEventStream.emit({
            type: 'ZK_RECEIPT_CONFIRMED',
            roomKey,
            userAddress: user.address || null,
            userGmail: user.gmail || null,
            vaultId: user.agentId || null,
            intentId: execRes.intentId,
            action: execRes.action,
            summaryText: receipt.title || `Executed ${execRes.action.replace(/_/g, ' ')} via Groth16 ZK proof.`,
            receipt,
          });
        }
      }

      return {
        ok: true,
        action: execRes.action,
        result: execRes.result,
        receipt,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  // Switch Active Bot iWallet Account (`POST /api/select-iwallet-agent`)
  @Post('select-iwallet-agent')
  @HttpCode(200)
  async selectIWalletAgent(@Body() body: Record<string, any>) {
    try {
      const { agentName } = body ?? {};
      if (!agentName) throw new Error('Missing agentName');
      const user = requireUser();
      const wanted = String(agentName).trim();
      const ownerKey = (user.address || user.gmail || '').toLowerCase();
      const owned = await getOwnedIWalletAgentsForUser(ownerKey);
      if (!owned.some((a) => a.name.toLowerCase() === wanted.toLowerCase())) {
        throw new HttpException(
          { ok: false, error: 'That iWallet does not belong to your account.' },
          403
        );
      }
      await saveProtocolObjectId(
        `active_iwallet_agent_${ownerKey}`,
        wanted,
        `Active user-selected iWallet bot account for ${ownerKey}`
      );
      const portfolio = await getAgentPortfolio(String(agentName).trim());
      return { ok: true, portfolio };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }
}
