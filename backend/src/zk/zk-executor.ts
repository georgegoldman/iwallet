import { Transaction } from '@mysten/sui/transactions';
import { currentUser } from '../auth/user-context.js';
import {
  gasStationClient as client,
  gasStationKeypair as agentKeypair,
  gasStationAddress as agentAddress,
  sponsorAndSignTransaction,
} from '../gas-station/gas-station.service.js';
import {
  IWALLET_PACKAGE_ID,
  appendReturnCoinToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  prepareZkIntentForAction,
  resolveIWalletAgent,
  resolveIWalletCoinType,
  tryProveIntentViaLocalMachineSigner,
  withVaultMutationLock,
  withdrawWithIWalletZkProof,
} from '../iwallet_zk.js';
import {
  getProtocolObjectId,
  recordTokenTrade,
  saveLaunchedTokenToDb,
  updateTokenLastBoughtCoin,
} from '../db.js';
import { compileDynamicToken, resolveMemcoinPackageForObject } from '../index.js';
import {
  prepareOrExecuteDeepBookLimitOrder,
  prepareOrExecuteDeepBookSwap,
} from '../deepbook/deepbook.service.js';
import { markZkIntentRedeemed, verifySignedZkIntentToken } from './zk-intent.js';

export interface ClientProofSubmission {
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}

const DEFAULT_MEMCOIN_PACKAGE_ID = '0xda37b7d5ea23bc412c0035c0a794b1edce7ba7f3ff3cbdabe83f162a0172e160';

async function resolveLaunchpadPackageId(objectId?: string | null): Promise<string> {
  const activePkg =
    (process.env.LAUNCHPAD_PACKAGE_ID || '').trim() ||
    (await getProtocolObjectId('launchpad_package_id', DEFAULT_MEMCOIN_PACKAGE_ID));
  return objectId ? resolveMemcoinPackageForObject(objectId, activePkg) : activePkg;
}

export async function finalizeLaunchAndTunnelTx(params: {
  policyObjectId: string;
  tokenSymbol: string;
  tokenName: string;
  tokenDesc: string;
  logoUrl: string;
  suiFundingObjectId?: string;
  fundingAmount: bigint;
  treasuryCapId: string;
  coinType: string;
  publishDigest: string;
  clientProof?: ClientProofSubmission;
}) {
  const {
    policyObjectId,
    tokenSymbol,
    tokenName,
    suiFundingObjectId,
    fundingAmount,
    treasuryCapId,
    coinType,
    publishDigest,
    clientProof,
  } = params;

  const launchLockTarget = suiFundingObjectId
    ? ''
    : (await resolveIWalletAgent().catch(() => null))?.identity_id || policyObjectId;

  return withVaultMutationLock(launchLockTarget, async () => {
    const launchpadPackageId = await resolveLaunchpadPackageId();
    const tunnelTx = new Transaction();
    let fundingCoin: any;
    let effectiveIdentityId = policyObjectId;

    if (suiFundingObjectId) {
      fundingCoin = tunnelTx.splitCoins(suiFundingObjectId, [fundingAmount])[0];
    } else {
      const zkRes = clientProof
        ? await assembleIWalletZkWithdrawalWithClientProof(tunnelTx, {
            asset: 'SUI',
            amountInBaseUnits: fundingAmount,
            recipientAddress: policyObjectId,
            ...clientProof,
          })
        : await buildIWalletZkWithdrawalInTx(tunnelTx, {
            asset: 'SUI',
            amountInBaseUnits: fundingAmount,
            recipientAddress: policyObjectId,
          });
      fundingCoin = zkRes.withdrawnCoin;
      effectiveIdentityId = zkRes.identityId;
    }

    tunnelTx.moveCall({
      target: `${launchpadPackageId}::agent_tunnel::open_tunnel`,
      typeArguments: [coinType],
      arguments: [
        tunnelTx.pure.vector('u8', agentKeypair.getPublicKey().toRawBytes()),
        fundingCoin,
        tunnelTx.object(treasuryCapId),
      ],
    });

    const tunnelResult = await sponsorAndSignTransaction(tunnelTx, {
      include: { effects: true, objectTypes: true },
    });
    if (tunnelResult.$kind === 'FailedTransaction') {
      throw new Error(
        `Open tunnel transaction failed: ${tunnelResult.FailedTransaction.status.error?.message}`
      );
    }
    await client.waitForTransaction({ result: tunnelResult });

    let tunnelObjectId: string | null = null;
    for (const change of tunnelResult.Transaction.effects.changedObjects) {
      const objectType = tunnelResult.Transaction.objectTypes[change.objectId];
      if (
        change.idOperation === 'Created' &&
        objectType?.includes('::agent_tunnel::BondingCurveTunnel<')
      ) {
        tunnelObjectId = change.objectId;
      }
    }

    const creatorAddress = currentUser()?.address || effectiveIdentityId || agentAddress;
    await saveLaunchedTokenToDb({
      creatorAddress,
      tokenSymbol,
      tokenName,
      coinType,
      treasuryCapId,
      tunnelObjectId,
      policyObjectId: effectiveIdentityId,
      publishDigest,
      tunnelDigest: tunnelResult.Transaction.digest,
    });
    if (tunnelObjectId) {
      await recordTokenTrade({
        tunnelObjectId,
        tokenSymbol,
        side: 'SEED',
        suiAmountMist: fundingAmount,
        tokenAmountRaw: 1_000_000_000_000_000n,
        reserveSuiMist: fundingAmount,
        reserveTokenRaw: 1_000_000_000_000_000n,
        txDigest: tunnelResult.Transaction.digest,
        trader: effectiveIdentityId || agentAddress,
      });
    }

    return {
      publishDigest,
      tunnelDigest: tunnelResult.Transaction.digest,
      policyObjectId: effectiveIdentityId,
      identityId: effectiveIdentityId,
      treasuryCapId,
      coinType,
      tunnelObjectId,
      agentAddress: effectiveIdentityId,
    };
  });
}

export async function prepareOrExecuteLaunchAndTunnel(
  policyObjectId: string,
  tokenSymbol: string = 'PEPE',
  tokenName: string = 'Pepe Coin',
  tokenDesc: string = 'The most memeable coin on Sui',
  logoUrl: string = 'https://example.com/pepe.png',
  suiFundingObjectId?: string,
  fundingAmountSui: number = 0.1,
  clientProof?: ClientProofSubmission
) {
  const fundingAmount = BigInt(Math.floor((Number(fundingAmountSui) || 0.1) * 1_000_000_000));
  const preflightPortfolio = await getIWalletVaultPortfolio();
  if (!preflightPortfolio.hasIWallet || !preflightPortfolio.identityId) {
    throw new Error(
      'Connected wallet does not have an authorized iWallet (IIdentityV2) yet. Complete onboarding first.'
    );
  }
  const availableVaultMist = BigInt(preflightPortfolio.sui.balanceMist || '0');
  if (availableVaultMist < fundingAmount && !suiFundingObjectId) {
    const availHuman = (Number(availableVaultMist) / 1e9).toFixed(4).replace(/\.?0+$/, '');
    const reqHuman = (Number(fundingAmount) / 1e9).toFixed(4).replace(/\.?0+$/, '');
    throw new Error(
      `INSUFFICIENT_IWALLET_BALANCE: Your iWallet vault (${preflightPortfolio.agentName}: ${preflightPortfolio.identityId}) currently holds ${availHuman} SUI, which is not enough to seed ${reqHuman} SUI.`
    );
  }

  const { modules, dependencies } = compileDynamicToken(tokenSymbol, tokenName, tokenDesc, logoUrl);
  const publishTx = new Transaction();
  const [upgradeCap] = publishTx.publish({ modules, dependencies });
  publishTx.transferObjects([upgradeCap], '0x0');
  attachIWalletTraceLink(publishTx, preflightPortfolio.identityId, 'memcoin', 'publish_token', tokenSymbol);

  const publishResult = await sponsorAndSignTransaction(publishTx, {
    include: { effects: true, objectTypes: true },
  });
  if (publishResult.$kind === 'FailedTransaction') {
    throw new Error(`Publish transaction failed: ${publishResult.FailedTransaction.status.error?.message}`);
  }
  await client.waitForTransaction({ result: publishResult });

  let treasuryCapId: string | null = null;
  let coinType: string | null = null;
  for (const change of publishResult.Transaction.effects.changedObjects) {
    const objectType = publishResult.Transaction.objectTypes[change.objectId];
    if (change.idOperation === 'Created' && objectType?.includes('::coin::TreasuryCap<')) {
      treasuryCapId = change.objectId;
      const match = objectType.match(/<([^>]+)>/);
      if (match) coinType = match[1];
    }
  }
  if (!treasuryCapId || !coinType) throw new Error('Failed to extract TreasuryCap');

  const effectiveIdentityId = preflightPortfolio.identityId || policyObjectId;
  let effectiveClientProof = clientProof;
  if (!suiFundingObjectId && !effectiveClientProof) {
    const agent = await resolveIWalletAgent(preflightPortfolio.agentName || undefined);
    if (getAgentCustodyMode(agent) === 'user-machine') {
      const localMachineProof = await tryProveIntentViaLocalMachineSigner({
        agentName: agent.name,
        asset: 'SUI',
        amountInBaseUnits: fundingAmount,
        recipientAddress: preflightPortfolio.identityId,
      });
      if (localMachineProof) {
        effectiveClientProof = localMachineProof;
      } else {
        return prepareZkIntentForAction({
          action: 'launch_and_tunnel',
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: fundingAmount,
          recipientAddress: preflightPortfolio.identityId,
          actionPayload: {
            policyObjectId: effectiveIdentityId,
            tokenSymbol,
            tokenName,
            tokenDesc,
            logoUrl,
            fundingAmountMist: fundingAmount.toString(),
            treasuryCapId,
            coinType,
            publishDigest: publishResult.Transaction.digest,
          },
        });
      }
    }
  }

  return finalizeLaunchAndTunnelTx({
    policyObjectId: effectiveIdentityId,
    tokenSymbol,
    tokenName,
    tokenDesc,
    logoUrl,
    suiFundingObjectId,
    fundingAmount,
    treasuryCapId,
    coinType,
    publishDigest: publishResult.Transaction.digest,
    clientProof: effectiveClientProof,
  });
}

export async function prepareOrExecuteBuyFromCurve(
  policyObjectId: string,
  tunnelObjectId: string,
  coinType: string,
  suiAmountMist: string | number | bigint,
  suiPaymentObjectId?: string,
  clientProof?: ClientProofSubmission
) {
  const amountMist = BigInt(suiAmountMist);
  let effectiveBuyClientProof = clientProof;
  if (!suiPaymentObjectId && !effectiveBuyClientProof) {
    const agent = await resolveIWalletAgent();
    if (getAgentCustodyMode(agent) === 'user-machine') {
      const localMachineProof = await tryProveIntentViaLocalMachineSigner({
        agentName: agent.name,
        asset: 'SUI',
        amountInBaseUnits: amountMist,
      });
      if (localMachineProof) {
        effectiveBuyClientProof = localMachineProof;
      } else {
        return prepareZkIntentForAction({
          action: 'buy_from_curve',
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: amountMist,
          actionPayload: {
            policyObjectId,
            tunnelObjectId,
            coinType,
            suiAmountMist: amountMist.toString(),
          },
        });
      }
    }
  }

  const lockTarget = suiPaymentObjectId
    ? ''
    : (await resolveIWalletAgent().catch(() => null))?.identity_id || policyObjectId;

  return withVaultMutationLock(lockTarget, async () => {
    const canonicalTokenMeta = await resolveIWalletCoinType(coinType);
    const canonicalCoinKey = canonicalTokenMeta.coinType;
    const launchpadPackageId = await resolveLaunchpadPackageId(tunnelObjectId);
    const tx = new Transaction();
    const zkRes = effectiveBuyClientProof
      ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
          asset: 'SUI',
          amountInBaseUnits: amountMist,
          ...effectiveBuyClientProof,
        })
      : await buildIWalletZkWithdrawalInTx(tx, {
          asset: 'SUI',
          amountInBaseUnits: amountMist,
        });

    const paymentCoin = suiPaymentObjectId
      ? tx.splitCoins(suiPaymentObjectId, [amountMist])[0]
      : zkRes.withdrawnCoin;
    const identityId = zkRes.identityId;
    const agentName = zkRes.agent.name;

    const [boughtTokens] = tx.moveCall({
      target: `${launchpadPackageId}::agent_tunnel::buy_from_curve`,
      typeArguments: [coinType],
      arguments: [tx.object(tunnelObjectId), paymentCoin],
    });

    appendReturnCoinToVaultAddress(tx, identityId, coinType, boughtTokens, IWALLET_PACKAGE_ID);
    attachIWalletTraceLink(tx, identityId, 'memcoin', 'buy_from_curve', tunnelObjectId);

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
    });
    if (result.$kind === 'FailedTransaction') {
      throw new Error(`Buy from curve failed: ${result.FailedTransaction.status.error?.message}`);
    }
    await client.waitForTransaction({ result });

    let boughtTokenCoinId: string | null = identityId;
    for (const change of result.Transaction.effects.changedObjects) {
      const objectType = result.Transaction.objectTypes[change.objectId];
      if (change.idOperation === 'Created' && objectType?.includes(`::coin::Coin<${coinType}>`)) {
        boughtTokenCoinId = change.objectId;
      }
    }
    if (boughtTokenCoinId) {
      await updateTokenLastBoughtCoin(tunnelObjectId, boughtTokenCoinId);
    }

    try {
      const tunnelObj = await client.getObject({
        objectId: tunnelObjectId,
        include: { json: true },
      });
      const fields = (tunnelObj.object?.json as Record<string, any>) || {};
      const lockedSui = String(fields.locked_sui?.value ?? fields.locked_sui ?? amountMist);
      const lockedTokens = String(
        fields.locked_tokens?.value ?? fields.locked_tokens ?? '1000000000000000'
      );
      const symbolMatch = coinType.split('::').pop() || 'TOKEN';
      await recordTokenTrade({
        tunnelObjectId,
        tokenSymbol: symbolMatch,
        side: 'BUY',
        suiAmountMist: amountMist,
        tokenAmountRaw: '0',
        reserveSuiMist: lockedSui,
        reserveTokenRaw: lockedTokens,
        txDigest: result.Transaction.digest,
        trader: identityId,
      });
    } catch {
      // ignore telemetry error
    }

    return {
      digest: result.Transaction.digest,
      tunnelObjectId,
      coinType,
      boughtTokenCoinId,
      suiSpentMist: amountMist.toString(),
      recipientAddress: identityId,
      identityId,
      agentName,
    };
  });
}

export async function prepareOrExecuteSellToCurve(
  tunnelObjectId: string,
  coinType: string,
  tokenCoinObjectId?: string,
  clientProof?: ClientProofSubmission
) {
  const rawArg = tokenCoinObjectId ? String(tokenCoinObjectId).trim() : '';
  const isNumericAmount = rawArg !== '' && !rawArg.startsWith('0x') && !isNaN(Number(rawArg));
  const sellAmount = isNumericAmount ? Number(rawArg) : 'ALL';

  let effectiveSellClientProof = clientProof;
  if (!effectiveSellClientProof) {
    const agent = await resolveIWalletAgent();
    if (getAgentCustodyMode(agent) === 'user-machine') {
      const localMachineProof = await tryProveIntentViaLocalMachineSigner({
        agentName: agent.name,
        asset: coinType,
        amount: sellAmount,
      });
      if (localMachineProof) {
        effectiveSellClientProof = localMachineProof;
      } else {
        return prepareZkIntentForAction({
          action: 'sell_to_curve',
          agentName: agent.name,
          asset: coinType,
          amount: sellAmount,
          actionPayload: {
            tunnelObjectId,
            coinType,
            tokenCoinObjectId: tokenCoinObjectId || null,
          },
        });
      }
    }
  }

  const sellLockTarget =
    (await resolveIWalletAgent().catch(() => null))?.identity_id || '';

  return withVaultMutationLock(sellLockTarget, async () => {
    const launchpadPackageId = await resolveLaunchpadPackageId(tunnelObjectId);
    const tx = new Transaction();
    const zkRes = effectiveSellClientProof
      ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
          asset: coinType,
          amount: sellAmount,
          ...effectiveSellClientProof,
        })
      : await buildIWalletZkWithdrawalInTx(tx, {
          asset: coinType,
          amount: sellAmount,
        });

    const identityId = zkRes.identityId;
    const agentName = zkRes.agent.name;

    const [payoutSui] = tx.moveCall({
      target: `${launchpadPackageId}::agent_tunnel::sell_to_curve`,
      typeArguments: [coinType],
      arguments: [tx.object(tunnelObjectId), zkRes.withdrawnCoin],
    });

    appendReturnCoinToVaultAddress(tx, identityId, '0x2::sui::SUI', payoutSui, IWALLET_PACKAGE_ID);
    attachIWalletTraceLink(tx, identityId, 'memcoin', 'sell_to_curve', tunnelObjectId);

    const result = await sponsorAndSignTransaction(tx);
    if (result.$kind === 'FailedTransaction') {
      throw new Error(`Sell to curve failed: ${result.FailedTransaction.status.error?.message}`);
    }
    await client.waitForTransaction({ result });

    try {
      const tunnelObj = await client.getObject({
        objectId: tunnelObjectId,
        include: { json: true },
      });
      const fields = (tunnelObj.object?.json as Record<string, any>) || {};
      const lockedSui = String(fields.locked_sui?.value ?? fields.locked_sui ?? '100000000');
      const lockedTokens = String(
        fields.locked_tokens?.value ?? fields.locked_tokens ?? '1000000000000000'
      );
      const symbolMatch = coinType.split('::').pop() || 'TOKEN';
      await recordTokenTrade({
        tunnelObjectId,
        tokenSymbol: symbolMatch,
        side: 'SELL',
        suiAmountMist: '0',
        tokenAmountRaw: zkRes.amountBase.toString(),
        reserveSuiMist: lockedSui,
        reserveTokenRaw: lockedTokens,
        txDigest: result.Transaction.digest,
        trader: identityId,
      });
    } catch {
      // ignore telemetry error
    }

    return {
      digest: result.Transaction.digest,
      tunnelObjectId,
      coinType,
      tokensSoldRaw: zkRes.amountBase.toString(),
      recipientAddress: identityId,
      identityId,
      agentName,
    };
  });
}

/**
 * Verifies a client-supplied Groth16 proof generated on the user's machine against its signed PendingZkIntent,
 * submits the sponsored Move transaction on Sui Testnet, and marks the intent redeemed.
 */
export async function executePendingZkIntentOnServer(params: {
  intentToken: string;
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}) {
  const caller = currentUser();
  const expectedKeys = [caller?.gmail || '', caller?.address || '', caller?.agentId || ''].filter(
    Boolean
  );
  const intent = await verifySignedZkIntentToken(params.intentToken, expectedKeys);

  if (params.nonceHex.trim().toLowerCase() !== intent.nonceHex.trim().toLowerCase()) {
    throw new Error('Nonce mismatch between signed ZK intent and submitted Groth16 proof.');
  }

  const clientProof: ClientProofSubmission = {
    nonceHex: params.nonceHex,
    proofBytesHex: params.proofBytesHex,
    publicInputsBytesHex: params.publicInputsBytesHex,
  };

  let result: Record<string, any>;
  let toolArgs: Record<string, any> = {};

  switch (intent.action) {
    case 'send_asset': {
      const recipientSuins =
        intent.suinsRecipient ||
        (typeof intent.actionPayload?.recipientSuinsName === 'string'
          ? intent.actionPayload.recipientSuinsName
          : undefined);
      toolArgs = {
        recipientAddress: intent.recipient,
        recipientSuinsName: recipientSuins,
        asset: intent.coinType,
        amountRaw: intent.amountBase,
      };
      result = (await withdrawWithIWalletZkProof({
        recipientAddress: intent.recipient,
        recipientSuinsName: recipientSuins,
        asset: intent.coinType,
        amountInBaseUnits: intent.amountBase,
        agentName: intent.agentName,
        autoAllowlist: true,
        clientProof,
      })) as Record<string, any>;
      break;
    }
    case 'launch_and_tunnel': {
      const p = intent.actionPayload || {};
      toolArgs = {
        tokenSymbol: p.tokenSymbol,
        tokenName: p.tokenName,
        fundingAmountSui: Number(intent.amountBase) / 1e9,
      };
      result = (await finalizeLaunchAndTunnelTx({
        policyObjectId: String(p.policyObjectId || intent.identityId),
        tokenSymbol: String(p.tokenSymbol || 'TOKEN'),
        tokenName: String(p.tokenName || 'Token'),
        tokenDesc: String(p.tokenDesc || ''),
        logoUrl: String(p.logoUrl || ''),
        fundingAmount: BigInt(p.fundingAmountMist || intent.amountBase),
        treasuryCapId: String(p.treasuryCapId || ''),
        coinType: String(p.coinType || ''),
        publishDigest: String(p.publishDigest || ''),
        clientProof,
      })) as Record<string, any>;
      break;
    }
    case 'buy_from_curve': {
      const p = intent.actionPayload || {};
      toolArgs = {
        tunnelObjectId: p.tunnelObjectId,
        coinType: p.coinType,
        suiAmountMist: p.suiAmountMist || intent.amountBase,
      };
      result = (await prepareOrExecuteBuyFromCurve(
        String(p.policyObjectId || intent.identityId),
        String(p.tunnelObjectId || ''),
        String(p.coinType || ''),
        String(p.suiAmountMist || intent.amountBase),
        undefined,
        clientProof
      )) as Record<string, any>;
      break;
    }
    case 'sell_to_curve': {
      const p = intent.actionPayload || {};
      toolArgs = {
        tunnelObjectId: p.tunnelObjectId,
        coinType: p.coinType,
        tokenCoinObjectId: p.tokenCoinObjectId || undefined,
      };
      result = (await prepareOrExecuteSellToCurve(
        String(p.tunnelObjectId || ''),
        String(p.coinType || ''),
        p.tokenCoinObjectId ? String(p.tokenCoinObjectId) : undefined,
        clientProof
      )) as Record<string, any>;
      break;
    }
    case 'deepbook_swap': {
      const p = intent.actionPayload || {};
      toolArgs = {
        poolKey: p.poolKey,
        fromAsset: p.fromAsset,
        toAsset: p.toAsset,
        amount: p.amount,
        slippageBps: p.slippageBps,
      };
      result = (await prepareOrExecuteDeepBookSwap({
        poolKey: p.poolKey ? String(p.poolKey) : undefined,
        fromAsset: String(p.fromAsset || intent.asset),
        toAsset: String(p.toAsset || ''),
        amount: Number(p.amount),
        slippageBps: p.slippageBps !== undefined ? Number(p.slippageBps) : undefined,
        payWithDeep: typeof p.payWithDeep === 'boolean' ? p.payWithDeep : undefined,
        clientProof,
      })) as Record<string, any>;
      break;
    }
    case 'deepbook_limit_order': {
      const p = intent.actionPayload || {};
      toolArgs = {
        poolKey: p.poolKey,
        side: p.side,
        price: p.price,
        quantity: p.quantity,
        orderType: p.orderType,
      };
      result = (await prepareOrExecuteDeepBookLimitOrder({
        poolKey: String(p.poolKey || ''),
        side: String(p.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        price: Number(p.price),
        quantity: Number(p.quantity),
        orderType: p.orderType ? String(p.orderType) : undefined,
        expirationMs: p.expirationMs !== undefined ? Number(p.expirationMs) : undefined,
        payWithDeep: typeof p.payWithDeep === 'boolean' ? p.payWithDeep : false,
        clientProof,
      })) as Record<string, any>;
      break;
    }
    default:
      throw new Error(`Unsupported ZK intent action: ${String(intent.action)}`);
  }

  markZkIntentRedeemed(intent.intentId, intent.expiresAt);
  const canonicalToolName =
    intent.action === 'deepbook_swap'
      ? 'swap_on_deepbook'
      : intent.action === 'deepbook_limit_order'
        ? 'place_deepbook_limit_order'
        : intent.action;
  return {
    ok: true,
    intentId: intent.intentId,
    action: intent.action,
    toolName: canonicalToolName,
    toolArgs,
    result,
  };
}
