import { Body, Controller, HttpCode, HttpException, Optional, Post } from '@nestjs/common';
import { getAgentPortfolio } from '../index.js';
import { saveProtocolObjectId } from '../db.js';
import { getAuthPrincipalKey, requireUser } from '../auth/user-context.js';
import { getOwnedIWalletAgentsForUser } from '../iwallet_zk.js';
import {
  executePendingZkBundleOnServer,
  executePendingZkIntentOnServer,
} from '../zk/zk-executor.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { describeZkActionConversationalNoun } from '../agent/user-error-sanitizer.js';
import { ChatEventStreamService } from '../chat-dag/chat-event-stream.service.js';
import { resolveCanonicalRoomKey } from '../chat-dag/chat-dag.extractor.js';
import { settlementBus } from '../orchestrator/settlement-bus.js';

/**
 * IWalletController (`src/iwallet/iwallet.controller.ts`).
 */
@Controller('api')
export class IWalletController {
  constructor(@Optional() private readonly chatEventStream?: ChatEventStreamService) {}

  /**
   * Executes a pending ZK spend intent (`send_asset`, `launch_and_tunnel`, `buy_from_curve`, `sell_to_curve`)
   * or a multi-proof atomic PTB bundle using ONLY BN254 Groth16 proofs generated locally on the user's machine.
   */
  @Post('zk/execute-intent')
  @HttpCode(200)
  async executeZkIntent(@Body() body: Record<string, any>) {
    if (body && typeof body.bundleToken === 'string' && Array.isArray(body.proofs)) {
      return this.executeZkBundle(body);
    }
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

      const summaryText =
        receipt?.title ||
        `Completed your ${describeZkActionConversationalNoun({ action: execRes.action, actionPayload: execRes.toolArgs })}.`;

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
            summaryText,
            receipt,
          });
        }
      }

      const principalKey = getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || '';
      if (principalKey) {
        settlementBus.emit({
          kind: 'zk_intent',
          status: 'done',
          principalKey,
          userAddress: user.address || undefined,
          gmail: user.gmail || undefined,
          intentId: execRes.intentId,
          action: execRes.action,
          digest:
            typeof (execRes.result as any)?.digest === 'string'
              ? String((execRes.result as any).digest)
              : undefined,
          summary: summaryText,
          receipt: receipt || undefined,
          timestamp: Date.now(),
        });
      }

      return {
        ok: true,
        action: execRes.action,
        result: execRes.result,
        receipt,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        const user = requireUser();
        const principalKey = getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || '';
        if (principalKey) {
          settlementBus.emit({
            kind: 'zk_intent',
            status: 'failed',
            principalKey,
            userAddress: user.address || undefined,
            gmail: user.gmail || undefined,
            action: 'zk_intent',
            summary: message,
            errorMessage: message,
            timestamp: Date.now(),
          });
        }
      } catch {
        // Ignore if unauthenticated
      }
      if (err instanceof HttpException) throw err;
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }

  /**
   * Executes a multi-leg atomic cross-agent Sui PTB bundle (`REQUIRES_CLIENT_ZK_PROOF_BUNDLE`)
   * using a list of BN254 Groth16 proofs generated locally on the user's device.
   */
  @Post('zk/execute-bundle')
  @HttpCode(200)
  async executeZkBundle(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const { bundleToken, proofs } = body ?? {};
      if (!bundleToken || !Array.isArray(proofs)) {
        throw new Error('Missing required fields: bundleToken and proofs[].');
      }

      const execRes = await executePendingZkBundleOnServer({
        bundleToken: String(bundleToken),
        proofs,
      });

      const receipt = buildReceiptFromStep({
        tool: execRes.toolName,
        args: execRes.toolArgs,
        result: JSON.stringify(execRes.result),
      });

      const summaryText =
        receipt?.title ||
        execRes.result?.summary ||
        'All set — completed your multi-step request.';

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
            intentId: execRes.bundleId,
            action: execRes.action,
            summaryText,
            receipt,
          });
        }
      }

      const principalKey = getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || '';
      if (principalKey) {
        settlementBus.emit({
          kind: 'zk_intent',
          status: 'done',
          principalKey,
          userAddress: user.address || undefined,
          gmail: user.gmail || undefined,
          intentId: execRes.bundleId,
          action: execRes.action,
          digest:
            typeof execRes.result?.digest === 'string'
              ? String(execRes.result.digest)
              : undefined,
          summary: summaryText,
          receipt: receipt || undefined,
          timestamp: Date.now(),
        });
      }

      return {
        ok: true,
        action: execRes.action,
        bundleId: execRes.bundleId,
        result: execRes.result,
        receipt,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        const user = requireUser();
        const principalKey = getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || '';
        if (principalKey) {
          settlementBus.emit({
            kind: 'zk_intent',
            status: 'failed',
            principalKey,
            userAddress: user.address || undefined,
            gmail: user.gmail || undefined,
            action: 'atomic_ptb_bundle',
            summary: message,
            errorMessage: message,
            timestamp: Date.now(),
          });
        }
      } catch {
        // Ignore if unauthenticated
      }
      if (err instanceof HttpException) throw err;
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
