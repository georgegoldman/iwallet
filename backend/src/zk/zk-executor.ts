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
  tryAppendVaultGasReimbursementToTx,
  tryProveIntentViaLocalMachineSigner,
  withVaultMutationLock,
  withdrawWithIWalletZkProof,
} from '../iwallet_zk.js';
import {
  getNftCollectionByIdOrName,
  getPlatformNftByIdOrName,
  getPredictionMarketByIdOrQuery,
  getProtocolObjectId,
  recordAssetTransfer,
  recordTokenTrade,
  recordVaultTransaction,
  saveLaunchedTokenToDb,
  updateTokenLastBoughtCoin,
} from '../db.js';
import { spotProtocolRouterSingleton } from '../router/spot-router.service.js';
import { saveBulkPayoutDraftToDb } from '../user_data.js';
import { nftKioskServiceSingleton } from '../nft/nft-kiosk.service.js';
import { predictionMarketServiceSingleton } from '../prediction/prediction.service.js';
import { compileDynamicToken, resolveMemcoinPackageForObject } from '../index.js';
import {
  prepareOrExecuteDeepBookLimitOrder,
  prepareOrExecuteDeepBookSwap,
} from '../deepbook/deepbook.service.js';
import { getSuiNetwork, readEnvBool } from '../utils/constants.js';
import {
  markZkBundleRedeemed,
  markZkIntentRedeemed,
  verifySignedZkBundleToken,
  verifySignedZkIntentToken,
} from './zk-intent.js';
import { LAUNCHPAD_PACKAGE_ID_ENV } from '../utils/constants.js';
import {
  prepareOrExecuteAtomicPtbBundle,
  type AtomicPtbDeps,
  type PtbClientLegProof,
  type PtbLegSpec,
} from '../orchestrator/ptb-assembler.js';

export interface ClientProofSubmission {
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}

async function resolveLaunchpadPackageId(objectId?: string | null): Promise<string> {
  const activePkg =
    LAUNCHPAD_PACKAGE_ID_ENV ||
    (await getProtocolObjectId('launchpad_package_id', ''));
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

    let tunnelStagedSui = false;
    let tunnelBagKey: string | undefined;
    let tunnelAgentName: string | undefined;
    if (suiFundingObjectId) {
      fundingCoin = tunnelTx.splitCoins(suiFundingObjectId, [fundingAmount])[0];
    } else {
      const zkRes = clientProof
        ? await assembleIWalletZkWithdrawalWithClientProof(tunnelTx, {
            asset: 'SUI',
            amountInBaseUnits: fundingAmount,
            recipientAddress: policyObjectId,
            deferUnstage: true,
            ...clientProof,
          })
        : await buildIWalletZkWithdrawalInTx(tunnelTx, {
            asset: 'SUI',
            amountInBaseUnits: fundingAmount,
            recipientAddress: policyObjectId,
            deferUnstage: true,
          });
      fundingCoin = zkRes.withdrawnCoin;
      effectiveIdentityId = zkRes.identityId;
      tunnelStagedSui = true;
      tunnelBagKey = zkRes.resolvedBagKey;
      tunnelAgentName = zkRes.agent.name;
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

    let tunnelGasBudget: bigint | undefined;
    if (effectiveIdentityId) {
      const tunnelReimb = await tryAppendVaultGasReimbursementToTx(tunnelTx, {
        agentName: tunnelAgentName,
        identityId: effectiveIdentityId,
        reservedSuiMist: tunnelStagedSui ? fundingAmount : 0n,
        alreadyStagedSuiInTx: tunnelStagedSui,
        stagedSuiBagKey: tunnelBagKey,
        actionLabel: 'launch_and_tunnel',
      });
      tunnelGasBudget = tunnelReimb.recommendedBudgetMist;
    }

    const tunnelResult = await sponsorAndSignTransaction(tunnelTx, {
      include: { effects: true, objectTypes: true },
      ...(tunnelGasBudget ? { gasBudgetMist: tunnelGasBudget } : {}),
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

    const fundingSuiHuman = (Number(fundingAmount) / 1e9).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    });
    await recordVaultTransaction({
      txDigest: tunnelResult.Transaction.digest,
      identityId: effectiveIdentityId,
      userAddress: currentUser()?.address || null,
      userGmail: currentUser()?.gmail || null,
      protocol: 'memcoin',
      action: 'open_tunnel',
      category: 'launchpad',
      direction: 'OUT',
      assetSymbol: 'SUI',
      coinType: '0x2::sui::SUI',
      amountRaw: fundingAmount,
      amountFormatted: `${fundingSuiHuman} SUI`,
      secondaryAssetSymbol: tokenSymbol,
      secondaryCoinType: coinType,
      counterpartyAddress: tunnelObjectId,
      summary: `Opened ${tokenSymbol} (${tokenName}) bonding curve tunnel with ${fundingSuiHuman} SUI`,
      metadata: { tunnelObjectId, treasuryCapId, publishDigest },
    });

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

  await recordVaultTransaction({
    txDigest: publishResult.Transaction.digest,
    identityId: preflightPortfolio.identityId || policyObjectId,
    userAddress: currentUser()?.address || null,
    userGmail: currentUser()?.gmail || null,
    protocol: 'memcoin',
    action: 'publish_token',
    category: 'launchpad',
    direction: 'SELF',
    assetSymbol: tokenSymbol,
    coinType,
    summary: `Published Move token package for ${tokenSymbol} (${tokenName})`,
    metadata: { treasuryCapId, tokenName, tokenSymbol },
  });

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
          deferUnstage: true,
          ...effectiveBuyClientProof,
        })
      : await buildIWalletZkWithdrawalInTx(tx, {
          asset: 'SUI',
          amountInBaseUnits: amountMist,
          deferUnstage: true,
        });

    const paymentCoin = suiPaymentObjectId
      ? tx.splitCoins(suiPaymentObjectId, [amountMist])[0]
      : zkRes.withdrawnCoin;
    const identityId = zkRes.identityId;
    const agentName = zkRes.agent.name;

    const hasCurveSlippageArg =
      getSuiNetwork() === 'mainnet' || readEnvBool('MEMCOIN_CURVE_SLIPPAGE_ENABLED', false);
    const [boughtTokens] = tx.moveCall({
      target: `${launchpadPackageId}::agent_tunnel::buy_from_curve`,
      typeArguments: [coinType],
      arguments: hasCurveSlippageArg
        ? [tx.object(tunnelObjectId), paymentCoin, tx.pure.u64(1n)]
        : [tx.object(tunnelObjectId), paymentCoin],
    });

    appendReturnCoinToVaultAddress(tx, identityId, coinType, boughtTokens, IWALLET_PACKAGE_ID);
    attachIWalletTraceLink(tx, identityId, 'memcoin', 'buy_from_curve', tunnelObjectId);

    const buyGasReimb = await tryAppendVaultGasReimbursementToTx(tx, {
      agentName,
      identityId,
      reservedSuiMist: amountMist,
      alreadyStagedSuiInTx: true,
      stagedSuiBagKey: zkRes.resolvedBagKey,
      actionLabel: 'buy_from_curve',
    });

    const result = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
      ...(buyGasReimb.recommendedBudgetMist
        ? { gasBudgetMist: buyGasReimb.recommendedBudgetMist }
        : {}),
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

    const buySuiHuman = (Number(amountMist) / 1e9).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    });
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId,
      userAddress: zkRes.agent.owner_address || currentUser()?.address || null,
      userGmail: zkRes.agent.authorized_gmail || currentUser()?.gmail || null,
      protocol: 'memcoin',
      action: 'buy_curve',
      category: 'launchpad',
      direction: 'SWAP',
      assetSymbol: 'SUI',
      coinType: '0x2::sui::SUI',
      amountRaw: amountMist,
      amountFormatted: `${buySuiHuman} SUI`,
      secondaryAssetSymbol: canonicalTokenMeta.symbol,
      secondaryCoinType: canonicalCoinKey,
      counterpartyAddress: tunnelObjectId,
      summary: `Bought ${canonicalTokenMeta.symbol} from bonding curve for ${buySuiHuman} SUI`,
      metadata: { tunnelObjectId, boughtTokenCoinId, agentName },
    });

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

    const hasSellSlippageArg =
      getSuiNetwork() === 'mainnet' || readEnvBool('MEMCOIN_CURVE_SLIPPAGE_ENABLED', false);
    const [payoutSui] = tx.moveCall({
      target: `${launchpadPackageId}::agent_tunnel::sell_to_curve`,
      typeArguments: [coinType],
      arguments: hasSellSlippageArg
        ? [tx.object(tunnelObjectId), zkRes.withdrawnCoin, tx.pure.u64(1n)]
        : [tx.object(tunnelObjectId), zkRes.withdrawnCoin],
    });

    appendReturnCoinToVaultAddress(tx, identityId, '0x2::sui::SUI', payoutSui, IWALLET_PACKAGE_ID);
    attachIWalletTraceLink(tx, identityId, 'memcoin', 'sell_to_curve', tunnelObjectId);

    const sellGasReimb = await tryAppendVaultGasReimbursementToTx(tx, {
      agentName,
      identityId,
      actionLabel: 'sell_to_curve',
    });

    const result = await sponsorAndSignTransaction(
      tx,
      sellGasReimb.recommendedBudgetMist
        ? { gasBudgetMist: sellGasReimb.recommendedBudgetMist }
        : undefined
    );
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

    const sellMeta = await resolveIWalletCoinType(coinType).catch(() => ({
      symbol: (coinType.split('::').pop() || 'TOKEN').toUpperCase(),
      decimals: 9,
      coinType,
    }));
    const sellHuman = (Number(zkRes.amountBase) / Math.pow(10, sellMeta.decimals)).toLocaleString(
      'en-US',
      { minimumFractionDigits: 2, maximumFractionDigits: 6 }
    );
    await recordVaultTransaction({
      txDigest: result.Transaction.digest,
      identityId,
      userAddress: zkRes.agent.owner_address || currentUser()?.address || null,
      userGmail: zkRes.agent.authorized_gmail || currentUser()?.gmail || null,
      protocol: 'memcoin',
      action: 'sell_curve',
      category: 'launchpad',
      direction: 'SWAP',
      assetSymbol: sellMeta.symbol,
      coinType: sellMeta.coinType,
      amountRaw: zkRes.amountBase,
      amountFormatted: `${sellHuman} ${sellMeta.symbol}`,
      secondaryAssetSymbol: 'SUI',
      secondaryCoinType: '0x2::sui::SUI',
      counterpartyAddress: tunnelObjectId,
      summary: `Sold ${sellHuman} ${sellMeta.symbol} back to bonding curve for SUI`,
      metadata: { tunnelObjectId, agentName },
    });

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

export interface BundleProofSubmissionItem extends ClientProofSubmission {
  legIndex: number;
}

/**
 * Verifies a client-supplied list of Groth16 proofs against a signed `SignedPendingZkBundle`,
 * assembles and dry-runs ONE atomic cross-agent Sui PTB, submits it via Gas Station, and marks
 * the bundle redeemed (single-use).
 */
export async function executePendingZkBundleOnServer(params: {
  bundleToken: string;
  proofs: BundleProofSubmissionItem[];
  dryRunBeforeExecute?: boolean;
  deps?: AtomicPtbDeps;
}) {
  const caller = currentUser();
  const expectedKeys = [
    caller?.gmail || '',
    caller?.address || '',
    caller?.agentId || '',
    caller?.sub || '',
  ].filter(Boolean);
  const bundle = await verifySignedZkBundleToken(params.bundleToken, expectedKeys);

  if (!Array.isArray(params.proofs)) {
    throw new Error('Missing required client Groth16 proofs array for atomic PTB bundle.');
  }
  if (params.proofs.length !== bundle.proofRequests.length) {
    throw new Error(
      `Proof count mismatch for atomic PTB bundle: expected ${bundle.proofRequests.length}, received ${params.proofs.length}.`
    );
  }

  const submittedByLeg = new Map<number, BundleProofSubmissionItem>();
  for (const proof of params.proofs) {
    if (
      typeof proof?.legIndex !== 'number' ||
      !proof?.nonceHex ||
      !proof?.proofBytesHex ||
      !proof?.publicInputsBytesHex
    ) {
      throw new Error(
        'Each bundle proof item requires legIndex, nonceHex, proofBytesHex, and publicInputsBytesHex.'
      );
    }
    if (submittedByLeg.has(proof.legIndex)) {
      throw new Error(`Duplicate proof submitted for legIndex ${proof.legIndex}.`);
    }
    submittedByLeg.set(proof.legIndex, proof);
  }

  const mappedProofs: PtbClientLegProof[] = [];
  for (const req of bundle.proofRequests) {
    const match = submittedByLeg.get(req.legIndex);
    if (!match) {
      throw new Error(`Missing Groth16 proof for atomic PTB leg ${req.legIndex} (${req.description}).`);
    }
    if (match.nonceHex.trim().toLowerCase() !== req.nonceHex.trim().toLowerCase()) {
      throw new Error(
        `Nonce mismatch for atomic PTB leg ${req.legIndex} between signed bundle and submitted Groth16 proof.`
      );
    }
    mappedProofs.push({
      legIndex: req.legIndex,
      nonceHex: match.nonceHex,
      proofBytesHex: match.proofBytesHex,
      publicInputsBytesHex: match.publicInputsBytesHex,
    });
  }

  const execRes = await prepareOrExecuteAtomicPtbBundle({
    legs: bundle.legs as unknown as PtbLegSpec[],
    clientProofs: mappedProofs,
    dryRunBeforeExecute: params.dryRunBeforeExecute ?? true,
    allowSingleLeg: true,
    deps: params.deps,
  });

  if (execRes.status !== 'CONFIRMED') {
    throw new Error('Atomic PTB bundle unexpectedly requested proofs again after submission.');
  }

  markZkBundleRedeemed(bundle.bundleId, bundle.expiresAt);

  const bundleLegs = Array.isArray(bundle.legs) ? bundle.legs : [];
  const isBulkTransferBundle =
    bundleLegs.length > 0 &&
    bundleLegs.every((l: any) => l?.kind === 'transfer') &&
    bundleLegs.some((l: any) => String(l?.taskId || '').startsWith('bulk_'));
  if (isBulkTransferBundle && !params.deps) {
    const caller = currentUser();
    await Promise.all([
      ...bundle.proofRequests.map((req) =>
        recordAssetTransfer({
          direction: 'SEND',
          assetSymbol: req.asset || 'SUI',
          coinType: req.coinType || '0x2::sui::SUI',
          amountFormatted: req.amountHuman || '',
          amountRaw: req.amountBase || '0',
          senderAddress: execRes.identityId || bundle.identityId,
          recipientAddress: req.recipient,
          txDigest: execRes.digest,
          policyObjectId: execRes.identityId || bundle.identityId,
        }).catch(() => {})
      ),
      ...(caller
        ? [
            saveBulkPayoutDraftToDb({
              userAddress: caller.address,
              gmail: caller.gmail,
              draft: null,
            }).catch(() => {}),
          ]
        : []),
    ]);
  }

  return {
    ok: true,
    intentId: bundle.bundleId,
    bundleId: bundle.bundleId,
    action: 'atomic_ptb_bundle' as const,
    toolName: 'atomic_ptb_bundle',
    toolArgs: {
      legs: bundle.legs,
      legsSummary: bundle.legsSummary,
      isBulkTransfer: isBulkTransferBundle,
    },
    result: {
      ...execRes,
      ...(isBulkTransferBundle ? { isBulk: true, recipientCount: bundleLegs.length } : {}),
    },
  };
}

/**
 * Verifies a client-supplied Groth16 proof (or a multi-proof atomic PTB bundle) generated on the
 * user's machine against its signed PendingZkIntent/PendingZkBundle, submits the sponsored Move
 * transaction on Sui Testnet, and marks it redeemed.
 */
export async function executePendingZkIntentOnServer(
  params:
    | {
        intentToken: string;
        nonceHex: string;
        proofBytesHex: string;
        publicInputsBytesHex: string;
      }
    | {
        bundleToken: string;
        proofs: BundleProofSubmissionItem[];
        dryRunBeforeExecute?: boolean;
        deps?: AtomicPtbDeps;
      }
) {
  if ('bundleToken' in params) {
    return executePendingZkBundleOnServer(params);
  }
  const caller = currentUser();
  const expectedKeys = [
    caller?.gmail || '',
    caller?.address || '',
    caller?.agentId || '',
    caller?.sub || '',
  ].filter(Boolean);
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
      const payloadFeeService =
        typeof intent.actionPayload?.platformFeeService === 'string'
          ? (intent.actionPayload.platformFeeService as import('../fees/platform-fee.js').PlatformFeeServiceKind)
          : undefined;
      const payloadFeePct =
        typeof intent.actionPayload?.platformFeePctOverride === 'number' &&
        Number.isFinite(intent.actionPayload.platformFeePctOverride)
          ? intent.actionPayload.platformFeePctOverride
          : undefined;
      result = (await withdrawWithIWalletZkProof({
        recipientAddress: intent.recipient,
        recipientSuinsName: recipientSuins,
        asset: intent.coinType,
        amountInBaseUnits: intent.amountBase,
        agentName: intent.agentName,
        autoAllowlist: true,
        ...(payloadFeeService ? { platformFeeService: payloadFeeService } : {}),
        ...(payloadFeePct !== undefined ? { platformFeePctOverride: payloadFeePct } : {}),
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
    case 'spot_aggregator_swap': {
      const p = intent.actionPayload || {};
      toolArgs = {
        fromAsset: p.fromAsset || intent.asset,
        toAsset: p.toAsset,
        amount: p.amount,
        slippageBps: p.slippageBps,
        preferredProtocol: p.preferredProtocol,
        allowBlendedSplit: p.allowBlendedSplit,
      };
      const amountBaseStr =
        p.amountInBaseUnits !== undefined && String(p.amountInBaseUnits).trim() !== ''
          ? String(p.amountInBaseUnits).trim()
          : intent.amountBase
            ? String(intent.amountBase).trim()
            : undefined;
      result = (await spotProtocolRouterSingleton.executeSpotSwap({
        fromAsset: String(p.fromAsset || intent.asset),
        toAsset: String(p.toAsset || ''),
        amount: Number(p.amount),
        ...(amountBaseStr ? { amountInBaseUnits: amountBaseStr } : {}),
        slippageBps: p.slippageBps !== undefined ? Number(p.slippageBps) : undefined,
        preferredProtocol: p.preferredProtocol ? String(p.preferredProtocol) : undefined,
        allowBlendedSplit: typeof p.allowBlendedSplit === 'boolean' ? p.allowBlendedSplit : true,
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
    case 'purchase_kiosk_nft': {
      if (!caller) {
        throw new Error('Authenticated user context required to execute NFT Kiosk purchase.');
      }
      const p = intent.actionPayload || {};
      const nftId = String(p.nftId || '').trim();
      const priceMist = BigInt(p.priceMist || '0');
      toolArgs = {
        nftRef: nftId,
        ...(p.sellerKioskId ? { sellerKioskId: String(p.sellerKioskId) } : {}),
        ...(p.nftType ? { nftType: String(p.nftType) } : {}),
        ...(priceMist > 0n ? { priceSui: Number(priceMist) / 1e9 } : {}),
      };
      result = (await nftKioskServiceSingleton.prepareOrExecuteKioskPurchase(
        caller,
        nftId,
        clientProof,
        {
          sellerKioskId: typeof p.sellerKioskId === 'string' ? p.sellerKioskId : undefined,
          nftType: typeof p.nftType === 'string' ? p.nftType : undefined,
        }
      )) as Record<string, any>;
      break;
    }
    case 'mint_paid_nft': {
      if (!caller) {
        throw new Error('Authenticated user context required to execute paid NFT mint.');
      }
      const p = intent.actionPayload || {};
      const mintInput = (p.input && typeof p.input === 'object' ? p.input : {}) as Record<string, any>;
      toolArgs = {
        collectionRef: p.collectionId || mintInput.collectionRef,
        name: mintInput.name,
        quantity: mintInput.quantity || 1,
      };
      result = (await nftKioskServiceSingleton.mintNft(
        caller,
        {
          collectionRef: String(p.collectionId || mintInput.collectionRef || ''),
          name: mintInput.name,
          description: mintInput.description,
          imageUrl: mintInput.imageUrl,
          projectUrl: mintInput.projectUrl,
          tier: mintInput.tier,
          attributes: mintInput.attributes,
          quantity: mintInput.quantity,
          lockInKiosk: mintInput.lockInKiosk,
          placeInKiosk: mintInput.placeInKiosk,
          recipientAddress: mintInput.recipientAddress,
        },
        clientProof
      )) as Record<string, any>;
      break;
    }
    case 'nft_gas_share':
    case 'nft_vault_object': {
      if (!caller) {
        throw new Error('Authenticated user context required to execute NFT action.');
      }
      const p = intent.actionPayload || {};
      const method = String(p.method || '').trim();
      const methodInput = (p.input && typeof p.input === 'object' ? p.input : {}) as Record<string, any>;
      const isObjectProof = intent.action === 'nft_vault_object';
      const lockedMist = isObjectProof
        ? 0n
        : BigInt(String(p.vaultGasShareMist || intent.amountBase || '0'));
      const gasProofCtx = isObjectProof
        ? {
            objectProof: clientProof,
          }
        : {
            proof: clientProof,
            ...(lockedMist > 0n ? { lockedVaultGasShareMist: lockedMist } : {}),
            ...(p.gasPrefundMode ? { gasPrefundMode: true } : {}),
          };
      toolArgs = methodInput;
      if (method === 'launchCollection') {
        result = (await nftKioskServiceSingleton.launchCollection(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'updateCollection') {
        result = (await nftKioskServiceSingleton.updateCollection(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'revealCollection') {
        result = (await nftKioskServiceSingleton.revealCollection(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'mintNft') {
        result = (await nftKioskServiceSingleton.mintNft(
          caller,
          methodInput as any,
          undefined,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'manageKioskCustody') {
        result = (await nftKioskServiceSingleton.manageKioskCustody(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'manipulateNft') {
        result = (await nftKioskServiceSingleton.manipulateNft(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'executeNftAction') {
        result = (await nftKioskServiceSingleton.executeNftAction(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'listNftInKiosk') {
        result = (await nftKioskServiceSingleton.listNftInKiosk(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'delistNftFromKiosk') {
        result = (await nftKioskServiceSingleton.delistNftFromKiosk(
          caller,
          String(methodInput.nftRef || ''),
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'withdrawProfits') {
        result = (await nftKioskServiceSingleton.withdrawProfits(
          caller,
          methodInput as any,
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'transferNft') {
        result = (await nftKioskServiceSingleton.transferNft(
          caller,
          String(methodInput.nftRef || ''),
          String(methodInput.recipientAddress || ''),
          gasProofCtx
        )) as Record<string, any>;
      } else if (method === 'burnNft') {
        result = (await nftKioskServiceSingleton.burnNft(
          caller,
          String(methodInput.nftRef || ''),
          gasProofCtx
        )) as Record<string, any>;
      } else {
        throw new Error(`Unsupported nft_gas_share resume method: ${method || 'unknown'}`);
      }
      break;
    }
    case 'prediction_buy_shares': {
      if (!caller) {
        throw new Error('Authenticated user context required to execute prediction market bet.');
      }
      const p = intent.actionPayload || {};
      const marketId = String(p.marketId || '').trim();
      const market = await getPredictionMarketByIdOrQuery(marketId);
      if (!market) {
        throw new Error(`Prediction market "${marketId}" was not found.`);
      }
      const outcomeIndex = Number(p.outcomeIndex ?? 0);
      const stakeMist = BigInt(String(p.stakeMist || intent.amountBase || '0'));
      const minSharesOut = BigInt(String(p.minSharesOut || '1'));
      toolArgs = {
        marketRef: marketId,
        outcome: outcomeIndex,
        amountSui: Number(stakeMist) / 1e9,
      };
      result = (await predictionMarketServiceSingleton.finalizeBuyShares(
        caller,
        market,
        outcomeIndex,
        stakeMist,
        minSharesOut,
        clientProof
      )) as Record<string, any>;
      break;
    }
    default:
      throw new Error(`Unsupported ZK intent action: ${String(intent.action)}`);
  }

  markZkIntentRedeemed(intent.intentId, intent.expiresAt);
  const nftGasMethodToTool: Record<string, string> = {
    launchCollection: 'launch_nft_collection',
    updateCollection: 'update_nft_collection',
    revealCollection: 'reveal_nft_collection',
    mintNft: 'mint_nft',
    manageKioskCustody: 'lock_or_place_nft_in_kiosk',
    manipulateNft: 'manipulate_nft',
    executeNftAction: 'execute_nft_action',
    listNftInKiosk: 'list_nft_in_kiosk',
    delistNftFromKiosk: 'delist_nft_from_kiosk',
    withdrawProfits: 'withdraw_kiosk_profits',
    transferNft: 'transfer_nft',
    burnNft: 'burn_nft',
  };
  const canonicalToolName =
    intent.action === 'deepbook_swap'
      ? 'swap_on_deepbook'
      : intent.action === 'spot_aggregator_swap'
        ? 'execute_spot_swap'
        : intent.action === 'deepbook_limit_order'
          ? 'place_deepbook_limit_order'
          : intent.action === 'mint_paid_nft'
            ? 'mint_nft'
            : intent.action === 'nft_gas_share' || intent.action === 'nft_vault_object'
              ? nftGasMethodToTool[String(intent.actionPayload?.method || '')] || 'launch_nft_collection'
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
