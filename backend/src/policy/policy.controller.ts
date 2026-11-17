import { Body, Controller, HttpCode, HttpException, Post } from '@nestjs/common';
import { agentKeypair, client as suiClient, verifyAgentPolicyOwnership } from '../index.js';
import { requireUser } from '../auth/user-context.js';
import { TransactionDataBuilder } from '@mysten/sui/transactions';
import { savePolicyToDb } from '../db.js';
import { AgentService } from '../agent/agent.service.js';

@Controller('api')
export class PolicyController {
  constructor(private readonly agent: AgentService) {}

  // 3. Sync Policy ID to Backend / SQLite Database (`/api/sync-policy` or `/api/set-seal`)
  @Post(['sync-policy', 'set-seal'])
  @HttpCode(200)
  async syncPolicy(@Body() body: Record<string, any>) {
    try {
      const {
        policyObjectId,
        digest,
        bytes,
        signature,
        sponsorSignature,
        sponsored = false,
        maxExposureMist = '500000000',
      } = body ?? {};

      const user = requireUser();
      let resolvedPolicyId = policyObjectId ? String(policyObjectId).trim() : '';
      let finalDigest = digest ? String(digest).trim() : '';

      if (bytes && signature) {
        const txBytes = new Uint8Array(Buffer.from(String(bytes), 'base64'));
        const txData = TransactionDataBuilder.fromBytes(txBytes);
        const sender = String(txData.sender || '').toLowerCase();
        if (!user.address || sender !== user.address.toLowerCase()) {
          throw new HttpException(
            { ok: false, error: 'Transaction sender must match your authenticated address.' },
            403
          );
        }
        const signatures: string[] = [String(signature)];
        if (sponsorSignature) {
          signatures.push(String(sponsorSignature));
        } else if (sponsored) {
          const relayerSigned = await agentKeypair.signTransaction(txBytes);
          signatures.push(relayerSigned.signature);
        }

        const execRes = await suiClient.executeTransaction({
          transaction: txBytes,
          signatures,
          include: {
            effects: true,
            objectTypes: true,
          },
        });

        if (execRes.$kind === 'FailedTransaction') {
          throw new Error(
            `Policy transaction failed: ${execRes.FailedTransaction.status.error?.message || 'Execution error'}`
          );
        }

        await suiClient.waitForTransaction({ result: execRes });
        finalDigest = execRes.Transaction.digest;

        if (execRes.Transaction.effects?.changedObjects && execRes.Transaction.objectTypes) {
          for (const change of execRes.Transaction.effects.changedObjects) {
            const objType = execRes.Transaction.objectTypes[change.objectId];
            if (
              change.idOperation === 'Created' &&
              objType?.includes('::agent_policy::AgentPolicy')
            ) {
              resolvedPolicyId = change.objectId;
              break;
            }
          }
        }
      }

      if (!resolvedPolicyId && finalDigest) {
        const cleanDigest = finalDigest;
        try {
          await suiClient.waitForTransaction({ digest: cleanDigest });
          const txRes = await suiClient.getTransaction({
            digest: cleanDigest,
            include: { effects: true, objectTypes: true },
          });
          if (txRes.Transaction?.effects?.changedObjects && txRes.Transaction?.objectTypes) {
            for (const change of txRes.Transaction.effects.changedObjects) {
              const objType = txRes.Transaction.objectTypes[change.objectId];
              if (
                change.idOperation === 'Created' &&
                objType?.includes('::agent_policy::AgentPolicy')
              ) {
                resolvedPolicyId = change.objectId;
                break;
              }
            }
          }
        } catch (e) {
          console.warn('gRPC getTransaction warning:', e);
        }
      }

      if (!resolvedPolicyId) {
        throw new Error('Could not resolve AgentPolicy Object ID from transaction.');
      }

      // Only register a policy that the authenticated caller created on-chain
      if (!(await verifyAgentPolicyOwnership(resolvedPolicyId, user.address))) {
        throw new HttpException(
          { ok: false, error: 'That AgentPolicy was not created by your account.' },
          403
        );
      }
      await savePolicyToDb(user.address, resolvedPolicyId, String(maxExposureMist), finalDigest);

      console.log(
        `🛡️ [DB Synced] AgentPolicy saved for ${user.address}: ${resolvedPolicyId} (digest: ${finalDigest})`
      );
      return {
        ok: true,
        policyObjectId: resolvedPolicyId,
        digest: finalDigest,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpException({ ok: false, error: message }, 400);
    }
  }
}
