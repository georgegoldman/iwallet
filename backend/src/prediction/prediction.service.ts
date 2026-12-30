import { Injectable } from '@nestjs/common';
import { Transaction } from '@mysten/sui/transactions';
import type { AuthUser } from '../auth/user-context.js';
import {
  gasStationAddress,
  gasStationClient,
  sponsorAndSignTransaction,
} from '../gas-station/gas-station.service.js';
import {
  appendReturnCoinToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  prepareZkIntentForAction,
  resolveIWalletAgent,
  SUI_COIN_TYPE,
  tryAppendVaultGasReimbursementToTx,
  tryProveIntentViaLocalMachineSigner,
} from '../iwallet_zk.js';
import { withIdentityTxQueue } from '../iwallet/identity-tx-queue.js';
import {
  getPredictionMarketByIdOrQuery,
  getProtocolObjectId,
  listPredictionMarketsFromDb,
  listUserPredictionPositionsFromDb,
  recordVaultTransaction,
  upsertPredictionMarketInDb,
  upsertPredictionPositionInDb,
  type PredictionMarketRecord,
} from '../db.js';
import type { ClientProofSubmission } from '../zk/zk-executor.js';
import {
  appendSuiPlatformFeeSplit,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
} from '../fees/platform-fee.js';
import {
  getSuiNetwork,
  getSuiPredictionPackageId,
  readEnvBool,
  SUI_EXPLORER_BASE_URL,
} from '../utils/constants.js';

const VIRTUAL_LIQUIDITY_MIST = 1_000_000_000n; // 1 SUI per outcome (matches prediction_protocol::market)

export function computeMarketOddsSnapshot(market: PredictionMarketRecord) {
  const outcomes = Array.isArray(market.outcomes_json) ? market.outcomes_json : ['YES', 'NO'];
  const rawReserves = Array.isArray(market.reserves_json) ? market.reserves_json : [];
  const pools = outcomes.map((_, idx) => {
    try {
      return BigInt(rawReserves[idx] || '0');
    } catch {
      return 0n;
    }
  });
  const virtualPools = pools.map((p) => p + VIRTUAL_LIQUIDITY_MIST);
  const totalVirtual = virtualPools.reduce((acc, v) => acc + v, 0n);
  const totalRealPoolMist = pools.reduce((acc, v) => acc + v, 0n);

  const outcomeQuotes = outcomes.map((label, index) => {
    const impliedProbability =
      totalVirtual > 0n
        ? Number(((Number(virtualPools[index]!) / Number(totalVirtual)) * 100).toFixed(2))
        : Number((100 / Math.max(1, outcomes.length)).toFixed(2));
    const decimalOdds = impliedProbability > 0 ? Number((100 / impliedProbability).toFixed(3)) : 2;
    return {
      outcomeIndex: index,
      label,
      poolMist: pools[index]!.toString(),
      poolSui: Number((Number(pools[index]!) / 1e9).toFixed(6)),
      impliedProbabilityPct: impliedProbability,
      decimalOdds,
    };
  });

  return {
    marketId: market.market_id,
    question: market.question,
    category: market.category,
    resolved: market.resolved,
    winningOutcome: market.winning_outcome,
    feeBps: market.fee_bps,
    closeTimeMs: market.close_time_ms,
    totalRealPoolSui: Number((Number(totalRealPoolMist) / 1e9).toFixed(6)),
    totalVolumeSui: Number((Number(BigInt(market.total_volume_mist || '0')) / 1e9).toFixed(6)),
    outcomes: outcomeQuotes,
  };
}

export function quoteSharesForStake(
  market: PredictionMarketRecord,
  outcomeIndex: number,
  stakeMist: bigint
): { netStakeMist: bigint; feeMist: bigint; estimatedShares: bigint } {
  const outcomes = Array.isArray(market.outcomes_json) ? market.outcomes_json : ['YES', 'NO'];
  if (outcomeIndex < 0 || outcomeIndex >= outcomes.length) {
    throw new Error(`Invalid outcome index ${outcomeIndex}. Valid range: 0..${outcomes.length - 1}`);
  }
  if (stakeMist <= 0n) {
    throw new Error('Stake amount must be greater than 0.');
  }
  const feeMist = (stakeMist * BigInt(market.fee_bps || 0)) / 10_000n;
  const netStakeMist = stakeMist - feeMist;
  const rawReserves = Array.isArray(market.reserves_json) ? market.reserves_json : [];
  let totalVirtual = 0n;
  let outcomeVirtual = VIRTUAL_LIQUIDITY_MIST;
  for (let i = 0; i < outcomes.length; i += 1) {
    const p = BigInt(rawReserves[i] || '0') + VIRTUAL_LIQUIDITY_MIST;
    totalVirtual += p;
    if (i === outcomeIndex) outcomeVirtual = p;
  }
  const shares = (netStakeMist * totalVirtual) / (outcomeVirtual + netStakeMist);
  return {
    netStakeMist,
    feeMist,
    estimatedShares: shares > 0n ? shares : netStakeMist,
  };
}

export interface PredictionRuntimeDeps {
  resolvePackageId?: () => Promise<string>;
  resolveUserVault?: (user: AuthUser) => Promise<{
    identityId: string;
    agentName: string;
    ownerAddress: string;
    gmail: string | null;
    suiBalanceMist: bigint;
  }>;
  executeTx?: (
    tx: Transaction
  ) => Promise<{
    digest: string;
    createdObjects: Array<{ objectId: string; objectType: string }>;
  }>;
}

@Injectable()
export class PredictionMarketService {
  private readonly deps: PredictionRuntimeDeps;

  constructor(deps: PredictionRuntimeDeps = {}) {
    this.deps = deps;
  }

  async resolvePackageId(): Promise<string> {
    if (this.deps.resolvePackageId) return this.deps.resolvePackageId();
    const envPkg = getSuiPredictionPackageId();
    const dbPkg = envPkg ? '' : await getProtocolObjectId('prediction_protocol_package_id', '');
    const pkgId = (envPkg || dbPkg || '').trim();
    if (!pkgId) {
      throw new Error(
        `PREDICTION_PROTOCOL_NOT_DEPLOYED: prediction_protocol Move 2024 package is not published on Sui ${getSuiNetwork()} yet.`
      );
    }
    return pkgId;
  }

  private async resolveVault(user: AuthUser) {
    if (this.deps.resolveUserVault) return this.deps.resolveUserVault(user);
    const portfolio = await getIWalletVaultPortfolio();
    if (!portfolio.hasIWallet || !portfolio.identityId) {
      throw new Error('No provisioned iWallet (IIdentityV2) found for your account.');
    }
    return {
      identityId: portfolio.identityId,
      agentName: portfolio.agentName || 'iWallet',
      ownerAddress: user.address || portfolio.identityId,
      gmail: user.gmail || null,
      suiBalanceMist: BigInt(portfolio.sui.balanceMist || '0'),
    };
  }

  private async executeSponsored(
    tx: Transaction,
    vaultGas?: {
      agentName?: string;
      identityId: string;
      vaultSuiBalanceMist?: bigint;
      reservedSuiMist?: bigint;
      alreadyStagedSuiInTx?: boolean;
      stagedSuiBagKey?: string;
      actionLabel?: string;
    }
  ) {
    if (this.deps.executeTx) return this.deps.executeTx(tx);
    let gasBudgetMist: bigint | undefined;
    if (vaultGas) {
      const reimb = await tryAppendVaultGasReimbursementToTx(tx, vaultGas);
      gasBudgetMist = reimb.recommendedBudgetMist;
    }
    const res = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
      ...(gasBudgetMist ? { gasBudgetMist } : {}),
    });
    if (res.$kind === 'FailedTransaction') {
      throw new Error(
        `Sui prediction transaction failed: ${res.FailedTransaction.status.error?.message || 'Move abort'}`
      );
    }
    await gasStationClient.waitForTransaction({ result: res });
    const createdObjects: Array<{ objectId: string; objectType: string }> = [];
    for (const ch of res.Transaction.effects.changedObjects) {
      if (ch.idOperation === 'Created') {
        createdObjects.push({
          objectId: ch.objectId,
          objectType: res.Transaction.objectTypes[ch.objectId] || '',
        });
      }
    }
    return { digest: res.Transaction.digest, createdObjects };
  }

  async listMarkets(opts?: { category?: string; search?: string; includeResolved?: boolean; limit?: number }) {
    const markets = await listPredictionMarketsFromDb(opts);
    return {
      count: markets.length,
      markets: markets.map((m) => computeMarketOddsSnapshot(m)),
    };
  }

  async getMarketOdds(marketRef: string, sampleStakeSui = 1) {
    const market = await getPredictionMarketByIdOrQuery(marketRef);
    if (!market) {
      throw new Error(`Prediction market "${marketRef}" was not found.`);
    }
    const snapshot = computeMarketOddsSnapshot(market);
    const sampleMist = BigInt(Math.max(1, Math.round(sampleStakeSui * 1e9)));
    const previews = snapshot.outcomes.map((o) => {
      const q = quoteSharesForStake(market, o.outcomeIndex, sampleMist);
      return {
        ...o,
        sampleStakeSui,
        estimatedSharesForSample: Number((Number(q.estimatedShares) / 1e9).toFixed(6)),
      };
    });
    return {
      ...snapshot,
      outcomes: previews,
    };
  }

  async getMyPositions(user: AuthUser, includeRedeemed = false) {
    const vault = await this.resolveVault(user);
    const positions = await listUserPredictionPositionsFromDb(vault.identityId, {
      includeRedeemed,
    });
    return {
      identityId: vault.identityId,
      count: positions.length,
      positions: positions.map((p) => ({
        ...p,
        sharesSui: Number((Number(BigInt(p.shares_mist || '0')) / 1e9).toFixed(6)),
        costSui: Number((Number(BigInt(p.cost_mist || '0')) / 1e9).toFixed(6)),
      })),
    };
  }

  async createMarket(
    user: AuthUser,
    input: {
      question: string;
      category?: string;
      outcomes?: string[];
      feeBps?: number;
      closeTimeMs?: number;
    }
  ) {
    const question = String(input.question || '').trim();
    if (!question) throw new Error('Prediction market question is required.');
    const outcomes =
      Array.isArray(input.outcomes) && input.outcomes.length >= 2
        ? input.outcomes.map((o) => String(o).trim()).filter(Boolean).slice(0, 8)
        : ['YES', 'NO'];
    if (outcomes.length < 2) {
      throw new Error('At least 2 distinct outcome labels are required (e.g., ["YES", "NO"]).');
    }
    const feeBps = Math.max(0, Math.min(500, Math.round(Number(input.feeBps ?? 100))));
    const closeTimeMs = Number(input.closeTimeMs || Date.now() + 7 * 86_400_000);
    const category = (input.category || 'crypto').trim().toLowerCase();

    const [pkgId, vault] = await Promise.all([this.resolvePackageId(), this.resolveVault(user)]);

    return withIdentityTxQueue(
      vault.identityId,
      async () => {
        const tx = new Transaction();
        const [resolverCap] = tx.moveCall({
          target: `${pkgId}::market::create_market`,
          arguments: [
            tx.pure.address(vault.identityId),
            tx.pure.string(question),
            tx.pure.string(category),
            tx.pure.vector('string', outcomes),
            tx.pure.u16(feeBps),
            tx.pure.u64(BigInt(closeTimeMs)),
          ],
        });
        tx.transferObjects([resolverCap], tx.pure.address(gasStationAddress));
        attachIWalletTraceLink(tx, vault.identityId, 'prediction', 'create_market', category);

        const execRes = await this.executeSponsored(tx, {
          agentName: vault.agentName,
          identityId: vault.identityId,
          vaultSuiBalanceMist: vault.suiBalanceMist,
          actionLabel: 'create_prediction_market',
        });
        const marketObj = execRes.createdObjects.find((o) =>
          o.objectType.includes('::market::PredictionMarket')
        );
        if (!marketObj) {
          throw new Error('Market creation succeeded on-chain but PredictionMarket ID was not found.');
        }

        const saved = await upsertPredictionMarketInDb({
          marketId: marketObj.objectId,
          packageId: pkgId,
          question,
          category,
          outcomes,
          reserves: outcomes.map(() => '0'),
          totalVolumeMist: '0',
          feeBps,
          closeTimeMs,
          resolved: false,
          creatorIdentityId: vault.identityId,
          resolverAddress: gasStationAddress,
          txDigest: execRes.digest,
        });

        await recordVaultTransaction({
          txDigest: execRes.digest,
          identityId: vault.identityId,
          userAddress: user.address || null,
          userGmail: user.gmail || null,
          protocol: 'prediction',
          action: 'create_prediction_market',
          category: 'prediction',
          direction: 'SELF',
          summary: `Created prediction market "${question}" (${outcomes.join(' / ')})`,
          metadata: { marketId: saved.market_id, outcomes, feeBps },
        });

        return {
          status: 'created',
          market: computeMarketOddsSnapshot(saved),
          digest: execRes.digest,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${execRes.digest}`,
        };
      },
      'create_prediction_market'
    );
  }

  /**
   * Atomically buys outcome shares on a Sui prediction market using collateral
   * withdrawn from `IIdentityV2` Bag via BN254 Groth16 ZK proof, storing the minted
   * `OutcomePosition` back inside the user's `IIdentityV2` vault.
   */
  async prepareOrExecuteBuyShares(
    user: AuthUser,
    input: {
      marketRef: string;
      outcome: string | number;
      amountSui: number;
      slippageBps?: number;
    },
    clientProof?: ClientProofSubmission
  ) {
    const vault = await this.resolveVault(user);
    const market = await getPredictionMarketByIdOrQuery(input.marketRef);
    if (!market) {
      throw new Error(`Prediction market "${input.marketRef}" was not found.`);
    }
    if (market.resolved) {
      throw new Error(`Prediction market "${market.question}" is already resolved.`);
    }

    const outcomes = Array.isArray(market.outcomes_json) ? market.outcomes_json : ['YES', 'NO'];
    let outcomeIndex = -1;
    if (typeof input.outcome === 'number' && Number.isInteger(input.outcome)) {
      outcomeIndex = input.outcome;
    } else {
      const needle = String(input.outcome || '').trim().toLowerCase();
      outcomeIndex = outcomes.findIndex((o) => o.toLowerCase() === needle);
      if (outcomeIndex < 0 && /^\d+$/.test(needle)) {
        outcomeIndex = Number(needle);
      }
    }
    if (outcomeIndex < 0 || outcomeIndex >= outcomes.length) {
      throw new Error(
        `Invalid outcome "${input.outcome}" for market "${market.question}". Valid outcomes: ${outcomes.join(', ')}.`
      );
    }

    const stakeMist = BigInt(Math.round(Number(input.amountSui || 0) * 1e9));
    if (stakeMist <= 0n) {
      throw new Error('Stake amountSui must be greater than 0.');
    }
    if (vault.suiBalanceMist < stakeMist) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Betting ${input.amountSui} SUI requires ${input.amountSui} SUI, but your vault holds ${Number((Number(vault.suiBalanceMist) / 1e9).toFixed(6))} SUI.`
      );
    }

    const slippageBps = Math.max(10, Math.min(2000, Math.round(Number(input.slippageBps ?? 200))));
    const quote = quoteSharesForStake(market, outcomeIndex, stakeMist);
    const minSharesOut = (quote.estimatedShares * BigInt(10_000 - slippageBps)) / 10_000n;

    let effectiveProof = clientProof;
    if (!effectiveProof && !this.deps.executeTx) {
      const agent = await resolveIWalletAgent(vault.agentName);
      if (getAgentCustodyMode(agent) === 'user-machine') {
        const localProof = await tryProveIntentViaLocalMachineSigner({
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: stakeMist,
          recipientAddress: market.market_id,
        });
        if (localProof) {
          effectiveProof = localProof;
        } else {
          return prepareZkIntentForAction({
            action: 'prediction_buy_shares',
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: stakeMist,
            recipientAddress: market.market_id,
            actionPayload: {
              marketId: market.market_id,
              outcomeIndex,
              stakeMist: stakeMist.toString(),
              minSharesOut: minSharesOut.toString(),
            },
          });
        }
      }
    }

    return this.finalizeBuyShares(
      user,
      market,
      outcomeIndex,
      stakeMist,
      minSharesOut,
      effectiveProof
    );
  }

  async finalizeBuyShares(
    user: AuthUser,
    market: PredictionMarketRecord,
    outcomeIndex: number,
    stakeMist: bigint,
    minSharesOut: bigint,
    clientProof?: ClientProofSubmission
  ) {
    const vault = await this.resolveVault(user);
    const outcomes = Array.isArray(market.outcomes_json) ? market.outcomes_json : ['YES', 'NO'];
    const outcomeLabel = outcomes[outcomeIndex] || `Outcome #${outcomeIndex}`;
    const quote = quoteSharesForStake(market, outcomeIndex, stakeMist);

    return withIdentityTxQueue(
      vault.identityId,
      async () => {
        const tx = new Transaction();
        let stakeCoin: any;
        let stagedSuiBagKey: string | undefined;
        if (this.deps.executeTx) {
          [stakeCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(stakeMist)]);
        } else {
          const zkRes = clientProof
            ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
                asset: 'SUI',
                amountInBaseUnits: stakeMist,
                recipientAddress: market.market_id,
                deferUnstage: true,
                ...clientProof,
              })
            : await buildIWalletZkWithdrawalInTx(tx, {
                asset: 'SUI',
                amountInBaseUnits: stakeMist,
                recipientAddress: market.market_id,
                deferUnstage: true,
              });
          stakeCoin = zkRes.withdrawnCoin;
          stagedSuiBagKey = zkRes.resolvedBagKey;
        }

        const stakeNotionalUsd = await resolveAssetNotionalUsd({
          symbol: 'SUI',
          amount: Number(stakeMist) / 1e9,
        });
        const predictionFeeSplit = appendSuiPlatformFeeSplit(tx, {
          coin: stakeCoin,
          grossRaw: stakeMist,
          notionalUsd: stakeNotionalUsd,
          fallbackTreasuryAddress: gasStationAddress,
          assetSymbol: 'SUI',
          decimals: 9,
          service: 'prediction',
          reference: `${market.market_id}:${outcomeLabel}`,
        });

        const hasBuySharesClockArg =
          getSuiNetwork() === 'mainnet' || readEnvBool('PREDICTION_BUY_SHARES_HAS_CLOCK', false);
        const [positionObj] = tx.moveCall({
          target: `${market.package_id}::market::buy_shares`,
          arguments: hasBuySharesClockArg
            ? [
                tx.object(market.market_id),
                tx.pure.u64(BigInt(outcomeIndex)),
                stakeCoin,
                tx.pure.u64(minSharesOut > 0n ? minSharesOut : 1n),
                tx.object('0x6'),
              ]
            : [
                tx.object(market.market_id),
                tx.pure.u64(BigInt(outcomeIndex)),
                stakeCoin,
                tx.pure.u64(minSharesOut > 0n ? minSharesOut : 1n),
              ],
        });
        tx.transferObjects([positionObj], tx.pure.address(gasStationAddress));
        attachIWalletTraceLink(
          tx,
          vault.identityId,
          'prediction',
          'buy_outcome_shares',
          `${outcomeLabel}@${Number(stakeMist) / 1e9}SUI`
        );

        const execRes = await this.executeSponsored(tx, {
          agentName: vault.agentName,
          identityId: vault.identityId,
          vaultSuiBalanceMist: vault.suiBalanceMist,
          reservedSuiMist: stakeMist,
          alreadyStagedSuiInTx: !this.deps.executeTx,
          stagedSuiBagKey,
          actionLabel: 'prediction_buy_shares',
        });
        const createdPos = execRes.createdObjects.find((o) =>
          o.objectType.includes('::market::OutcomePosition')
        );
        const posId = createdPos?.objectId || `pos_${execRes.digest.slice(0, 16)}`;

        const nextReserves = outcomes.map((_, idx) => {
          const cur = BigInt((market.reserves_json || [])[idx] || '0');
          return (idx === outcomeIndex ? cur + quote.netStakeMist : cur).toString();
        });
        const finalizedPredictionFee = recordPlatformFeeEvent(predictionFeeSplit.receipt, {
          txDigest: execRes.digest,
        });

        const nextVolume = (BigInt(market.total_volume_mist || '0') + stakeMist).toString();

        const [savedPos] = await Promise.all([
          upsertPredictionPositionInDb({
            positionId: posId,
            marketId: market.market_id,
            ownerIdentityId: vault.identityId,
            ownerAddress: vault.ownerAddress,
            ownerGmail: vault.gmail,
            outcomeIndex,
            outcomeLabel,
            sharesMist: quote.estimatedShares.toString(),
            costMist: stakeMist.toString(),
            redeemed: false,
            txDigest: execRes.digest,
          }),
          upsertPredictionMarketInDb({
            marketId: market.market_id,
            packageId: market.package_id,
            question: market.question,
            category: market.category,
            outcomes,
            reserves: nextReserves,
            totalVolumeMist: nextVolume,
            feeBps: market.fee_bps,
            closeTimeMs: market.close_time_ms,
            resolved: market.resolved,
            winningOutcome: market.winning_outcome,
            creatorIdentityId: market.creator_identity_id,
            resolverAddress: market.resolver_address,
            txDigest: execRes.digest,
          }),
          recordVaultTransaction({
            txDigest: execRes.digest,
            identityId: vault.identityId,
            userAddress: user.address || null,
            userGmail: user.gmail || null,
            protocol: 'prediction',
            action: 'buy_outcome_shares',
            category: 'prediction',
            direction: 'OUT',
            assetSymbol: 'SUI',
            coinType: SUI_COIN_TYPE,
            amountRaw: stakeMist,
            amountFormatted: `${Number((Number(stakeMist) / 1e9).toFixed(6))} SUI`,
            counterpartyAddress: market.market_id,
            summary: `Bought "${outcomeLabel}" shares on "${market.question}" for ${Number((Number(stakeMist) / 1e9).toFixed(4))} SUI`,
            metadata: { marketId: market.market_id, positionId: posId, outcomeIndex, outcomeLabel },
          }),
        ]);

        return {
          status: 'shares_purchased',
          marketId: market.market_id,
          question: market.question,
          outcomeIndex,
          outcomeLabel,
          stakeSui: Number((Number(stakeMist) / 1e9).toFixed(6)),
          estimatedShares: Number((Number(quote.estimatedShares) / 1e9).toFixed(6)),
          position: savedPos,
          digest: execRes.digest,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${execRes.digest}`,
          platformFee: finalizedPredictionFee,
        };
      },
      'prediction_buy_shares'
    );
  }

  async redeemWinnings(user: AuthUser, positionId: string) {
    const vault = await this.resolveVault(user);
    const positions = await listUserPredictionPositionsFromDb(vault.identityId, {
      includeRedeemed: true,
    });
    const pos = positions.find((p) => p.position_id.toLowerCase() === positionId.trim().toLowerCase());
    if (!pos) {
      throw new Error(`Prediction position "${positionId}" was not found in your portfolio.`);
    }
    if (pos.redeemed) {
      throw new Error(`Prediction position "${positionId}" has already been redeemed.`);
    }
    const market = await getPredictionMarketByIdOrQuery(pos.market_id);
    if (!market) {
      throw new Error(`Parent prediction market "${pos.market_id}" was not found.`);
    }
    if (!market.resolved) {
      throw new Error(`Market "${market.question}" has not been resolved yet.`);
    }
    if (market.winning_outcome !== pos.outcome_index) {
      throw new Error(
        `Outcome "${pos.outcome_label}" did not win "${market.question}" and cannot be redeemed.`
      );
    }

    return withIdentityTxQueue(
      vault.identityId,
      async () => {
        const tx = new Transaction();
        const [payoutCoin] = tx.moveCall({
          target: `${market.package_id}::market::redeem_winnings`,
          arguments: [tx.object(market.market_id), tx.object(pos.position_id)],
        });
        appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, payoutCoin);
        attachIWalletTraceLink(tx, vault.identityId, 'prediction', 'redeem_winnings', pos.outcome_label);

        const execRes = await this.executeSponsored(tx, {
          agentName: vault.agentName,
          identityId: vault.identityId,
          vaultSuiBalanceMist: vault.suiBalanceMist,
          actionLabel: 'prediction_redeem_winnings',
        });
        await upsertPredictionPositionInDb({
          positionId: pos.position_id,
          marketId: pos.market_id,
          ownerIdentityId: pos.owner_identity_id,
          ownerAddress: pos.owner_address,
          ownerGmail: pos.owner_gmail,
          outcomeIndex: pos.outcome_index,
          outcomeLabel: pos.outcome_label,
          sharesMist: pos.shares_mist,
          costMist: pos.cost_mist,
          redeemed: true,
          txDigest: execRes.digest,
        });

        await recordVaultTransaction({
          txDigest: execRes.digest,
          identityId: vault.identityId,
          userAddress: user.address || null,
          userGmail: user.gmail || null,
          protocol: 'prediction',
          action: 'redeem_winnings',
          category: 'prediction',
          direction: 'IN',
          assetSymbol: 'SUI',
          coinType: SUI_COIN_TYPE,
          summary: `Redeemed winning "${pos.outcome_label}" position on "${market.question}" into IIdentityV2 vault`,
          metadata: { marketId: market.market_id, positionId: pos.position_id },
        });

        return {
          status: 'redeemed',
          marketId: market.market_id,
          positionId: pos.position_id,
          depositedToIdentityId: vault.identityId,
          digest: execRes.digest,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${execRes.digest}`,
        };
      },
      'prediction_redeem'
    );
  }
}

export const predictionMarketServiceSingleton = new PredictionMarketService();
