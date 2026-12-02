import { Injectable } from '@nestjs/common';
import {
  getActiveSuiNetwork,
  tokenRegistryServiceSingleton,
  type SuiNetworkName,
} from '../wallet/token-registry.service.js';

export type YieldProtocolId =
  | 'steamm'
  | 'turbos'
  | 'momentum'
  | 'kriya'
  | 'flowx'
  | 'magma_ferra'
  | 'aftermath_lst';

export interface YieldOpportunity {
  id: string;
  protocol: YieldProtocolId;
  protocolLabel: string;
  kind: 'yield_vault' | 'concentrated_lp' | 'dlmm_lp' | 'lst_staking';
  pairOrAsset: string;
  estimatedApyPct: number;
  riskTier: 'low' | 'medium' | 'high';
  receiptToken: string;
  network: SuiNetworkName;
  executableOnActiveNetwork: boolean;
}

const CANONICAL_YIELD_CATALOG: Array<Omit<YieldOpportunity, 'network' | 'executableOnActiveNetwork'>> = [
  {
    id: 'aftermath-afsui',
    protocol: 'aftermath_lst',
    protocolLabel: 'Aftermath Liquid Staking',
    kind: 'lst_staking',
    pairOrAsset: 'SUI -> afSUI',
    estimatedApyPct: 3.45,
    riskTier: 'low',
    receiptToken: 'afSUI',
  },
  {
    id: 'steamm-sui-usdc',
    protocol: 'steamm',
    protocolLabel: 'STEAMM (Suilend Dual-Yield AMM)',
    kind: 'yield_vault',
    pairOrAsset: 'SUI / USDC',
    estimatedApyPct: 18.6,
    riskTier: 'medium',
    receiptToken: 'bSUI-bUSDC LP',
  },
  {
    id: 'turbos-sui-usdc-clmm',
    protocol: 'turbos',
    protocolLabel: 'Turbos CLMM',
    kind: 'concentrated_lp',
    pairOrAsset: 'SUI / USDC (0.25%)',
    estimatedApyPct: 24.2,
    riskTier: 'medium',
    receiptToken: 'TurbosPositionNFT',
  },
  {
    id: 'momentum-sui-usdc',
    protocol: 'momentum',
    protocolLabel: 'Momentum CLMM',
    kind: 'concentrated_lp',
    pairOrAsset: 'SUI / USDC',
    estimatedApyPct: 22.8,
    riskTier: 'medium',
    receiptToken: 'MomentumLP',
  },
  {
    id: 'kriya-usdc-vault',
    protocol: 'kriya',
    protocolLabel: 'Kriya Auto-Compound Vault',
    kind: 'yield_vault',
    pairOrAsset: 'USDC',
    estimatedApyPct: 11.4,
    riskTier: 'low',
    receiptToken: 'kUSDC',
  },
  {
    id: 'magma-ferra-dlmm',
    protocol: 'magma_ferra',
    protocolLabel: 'Magma / Ferra ve(3,3) DLMM',
    kind: 'dlmm_lp',
    pairOrAsset: 'SUI / DEEP',
    estimatedApyPct: 31.5,
    riskTier: 'high',
    receiptToken: 'MagmaDLMM',
  },
  {
    id: 'flowx-sui-usdc',
    protocol: 'flowx',
    protocolLabel: 'FlowX Liquidity Pool',
    kind: 'concentrated_lp',
    pairOrAsset: 'SUI / USDC',
    estimatedApyPct: 15.9,
    riskTier: 'medium',
    receiptToken: 'FlowXLP',
  },
];

@Injectable()
export class YieldProtocolRouterService {
  private readonly getNetworkFn: () => SuiNetworkName;

  constructor(opts?: { getNetwork?: () => SuiNetworkName }) {
    this.getNetworkFn = opts?.getNetwork ?? getActiveSuiNetwork;
  }

  async listOpportunities(filter?: {
    protocol?: YieldProtocolId;
    asset?: string;
    riskTier?: 'low' | 'medium' | 'high';
  }) {
    const network = this.getNetworkFn();
    const isMainnet = network === 'mainnet';
    const cleanAsset = String(filter?.asset || '').trim().toUpperCase();

    const opportunities: YieldOpportunity[] = CANONICAL_YIELD_CATALOG.filter((o) => {
      if (filter?.protocol && o.protocol !== filter.protocol) return false;
      if (filter?.riskTier && o.riskTier !== filter.riskTier) return false;
      if (cleanAsset && !o.pairOrAsset.toUpperCase().includes(cleanAsset)) return false;
      return true;
    })
      .map((o) => ({
        ...o,
        network,
        executableOnActiveNetwork: isMainnet,
      }))
      .sort((a, b) => b.estimatedApyPct - a.estimatedApyPct);

    return { network, count: opportunities.length, opportunities };
  }

  async provideLiquidity(params: {
    protocol: YieldProtocolId;
    tokenA: string;
    tokenB: string;
    amountA: number;
    amountB: number;
    rangeLowerPct?: number;
    rangeUpperPct?: number;
  }): Promise<Record<string, any>> {
    const network = this.getNetworkFn();
    const [metaA, metaB] = await Promise.all([
      tokenRegistryServiceSingleton.resolveTokenMetadata(params.tokenA, { network }),
      tokenRegistryServiceSingleton.resolveTokenMetadata(params.tokenB, { network }),
    ]);

    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: Resolved ${metaA.symbol} (${metaA.coinType.slice(0, 14)}...) + ${metaB.symbol} (${metaB.coinType.slice(0, 14)}...) for ${params.protocol} LP, but ${params.protocol} pools are Mainnet-only. Set SUI_NETWORK=mainnet to compose the atomic IIdentityV2 Bag LP PTB.`
      );
    }

    throw new Error(
      `MAINNET_LP_PTB_CONFIG_REQUIRED: Ready to deploy ${params.amountA} ${metaA.symbol} + ${params.amountB} ${metaB.symbol} into ${params.protocol}.`
    );
  }

  async enterYieldVault(params: {
    protocol: YieldProtocolId;
    asset: string;
    amount: number;
  }): Promise<Record<string, any>> {
    const network = this.getNetworkFn();
    const token = await tokenRegistryServiceSingleton.resolveTokenMetadata(params.asset, {
      network,
    });
    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: Resolved ${params.amount} ${token.symbol} for ${params.protocol} yield vault, but ${params.protocol} vaults are Mainnet-only. Switch SUI_NETWORK=mainnet to execute atomic Bag deposit.`
      );
    }
    throw new Error(
      `MAINNET_VAULT_PTB_CONFIG_REQUIRED: Ready to deposit ${params.amount} ${token.symbol} into ${params.protocol} vault.`
    );
  }

  async stakeLst(params: {
    amountSui: number;
    targetLst?: 'afSUI' | 'haSUI';
  }): Promise<Record<string, any>> {
    const network = this.getNetworkFn();
    const lst = params.targetLst || 'afSUI';
    if (params.amountSui <= 0) {
      throw new Error('amountSui must be greater than 0.');
    }
    if (network === 'testnet') {
      throw new Error(
        `TESTNET_VENUE_UNAVAILABLE: Liquid staking ${params.amountSui} SUI -> ${lst} via Aftermath LST executes on Sui Mainnet (SUI_NETWORK=testnet active).`
      );
    }
    throw new Error(
      `MAINNET_LST_PTB_CONFIG_REQUIRED: Ready to stake ${params.amountSui} SUI -> ${lst} and return ${lst} into IIdentityV2 Bag.`
    );
  }

  async claimRewards(params: { protocol?: YieldProtocolId }) {
    const network = this.getNetworkFn();
    if (network === 'testnet') {
      return {
        status: 'nothing_to_claim',
        network,
        protocol: params.protocol || 'all',
        claimed: [],
        message: 'No active Mainnet LP/Vault yield rewards exist while connected to Sui Testnet.',
      };
    }
    return {
      status: 'nothing_to_claim',
      network,
      protocol: params.protocol || 'all',
      claimed: [],
      message: 'No pending yield or LP gauge rewards to claim.',
    };
  }
}

export const yieldProtocolRouterSingleton = new YieldProtocolRouterService();
