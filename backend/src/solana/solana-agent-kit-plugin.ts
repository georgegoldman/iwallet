import { Connection, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { z } from 'zod';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import {
  SolanaGuardService,
  type GuardPolicy,
  type GuardedSwapExecutionResult,
  type TradePriceSanityReport,
} from './solana-guard.service.js';

/**
 * Official Solana Agent Kit v2 compatible wallet & agent interfaces.
 * Zero heavy dependency bloat: drop-in compatible with `new SolanaAgentKit(wallet, rpcUrl, config).use(plugin)`.
 */
export interface SolanaAgentKitWalletLike {
  publicKey: PublicKey;
  signTransaction?: <T extends VersionedTransaction>(tx: T) => Promise<T>;
  signAndSendTransaction?: (
    tx: VersionedTransaction
  ) => Promise<{ signature: string } | string>;
}

export interface SolanaAgentKitLike {
  connection: Connection;
  wallet: SolanaAgentKitWalletLike;
  config?: Record<string, any>;
  methods?: Record<string, (...args: any[]) => any>;
  actions?: SolanaAgentKitAction[];
  use?: <TPlugin extends SolanaAgentKitPlugin>(plugin: TPlugin) => this & {
    methods: Record<string, any>;
    actions: SolanaAgentKitAction[];
  };
}

export interface SolanaAgentKitAction {
  name: string;
  similes: string[];
  description: string;
  examples: Array<
    Array<{
      input: Record<string, any>;
      output: Record<string, any>;
      explanation: string;
    }>
  >;
  schema: z.ZodTypeAny;
  handler: (agent: SolanaAgentKitLike, input: Record<string, any>) => Promise<Record<string, any>>;
}

export interface SolanaAgentKitPlugin {
  name: string;
  version: string;
  methods: Record<string, (...args: any[]) => Promise<any> | any>;
  actions: SolanaAgentKitAction[];
  initialize: (agent: SolanaAgentKitLike) => void;
}

export interface CoinGeckoPriceGuardPluginOptions {
  guardService?: SolanaGuardService;
  coingeckoService?: CoinGeckoAnalystService;
  defaultCluster?: 'devnet' | 'mainnet-beta';
  jupiterSwapBuilder?: (
    quoteResponse: Record<string, any>,
    userPublicKey: string
  ) => Promise<string | null>;
}

const checkPriceSchema = z.object({
  inputToken: z.string().describe('Input Solana token symbol or SPL mint address (e.g. SOL)'),
  outputToken: z.string().describe('Output Solana token symbol or SPL mint address (e.g. USDC, JUP)'),
  amountIn: z.number().positive().describe('Amount of input token to swap in human units'),
  quotedOutputAmount: z.number().positive().optional().describe('Optional external swap quote output amount'),
  simulatedBadQuotePct: z.number().positive().optional().describe('Optional bad-quote stress test % worse than CoinGecko'),
  maxDeviationPct: z.number().positive().optional().describe('Optional max spread tolerance % override (default 1.5%)'),
});

const guardedSwapSchema = z.object({
  inputToken: z.string().describe('Input Solana token symbol or SPL mint address (e.g. SOL)'),
  outputToken: z.string().describe('Output Solana token symbol or SPL mint address (e.g. USDC, JUP)'),
  amountIn: z.number().positive().describe('Amount of input token to swap in human units'),
  quotedOutputAmount: z.number().positive().optional().describe('Optional external quote to verify before execution'),
  simulatedBadQuotePct: z.number().positive().optional().describe('Optional bad-quote simulation % to test automatic BLOCK'),
  maxDeviationPct: z.number().positive().optional().describe('Optional max spread tolerance % override (default 1.5%)'),
  dryRun: z.boolean().optional().describe('If true, verify and build Jupiter tx without broadcasting'),
});

const updatePolicySchema = z.object({
  maxDeviationPct: z.number().min(0.1).max(25).optional().describe('Max allowed spread % vs CoinGecko (e.g. 1.5 for 1.5%)'),
  maxPriceDeviationBps: z.number().min(10).max(2500).optional().describe('Max allowed spread in bps (e.g. 150 = 1.5%)'),
  minLiquidityUsd: z.number().min(1000).optional().describe('Minimum Solana DEX liquidity USD for output token'),
  blockActiveMintAuthority: z.boolean().optional().describe('Block swapping into tokens with active mint authority'),
});

/**
 * Creates a Solana Agent Kit v2 Plugin wrapping CoinGecko Pre-Execution Price Guard
 * and Guarded Jupiter Swap Execution (`agent.use(createIWalletCoinGeckoPriceGuardPlugin())`).
 */
export function createIWalletCoinGeckoPriceGuardPlugin(
  options: CoinGeckoPriceGuardPluginOptions = {}
): SolanaAgentKitPlugin {
  const coingecko = options.coingeckoService || new CoinGeckoAnalystService();
  const guard = options.guardService || new SolanaGuardService(coingecko);
  const defaultCluster = options.defaultCluster || 'mainnet-beta';

  const methods = {
    checkSwapPriceSanity: async (
      _agent: SolanaAgentKitLike,
      params: z.infer<typeof checkPriceSchema>
    ): Promise<TradePriceSanityReport> => {
      const policyOverride =
        typeof params.maxDeviationPct === 'number'
          ? { maxPriceDeviationBps: Math.round(params.maxDeviationPct * 100) }
          : undefined;
      return guard.checkAgentTradePriceSanity({
        inputToken: params.inputToken,
        outputToken: params.outputToken,
        amountIn: params.amountIn,
        quotedOutputAmount: params.quotedOutputAmount,
        simulatedBadQuotePct: params.simulatedBadQuotePct,
        policy: policyOverride,
      });
    },

    guardedSwap: async (
      agent: SolanaAgentKitLike,
      params: z.infer<typeof guardedSwapSchema>
    ): Promise<GuardedSwapExecutionResult> => {
      const policyOverride =
        typeof params.maxDeviationPct === 'number'
          ? { maxPriceDeviationBps: Math.round(params.maxDeviationPct * 100) }
          : undefined;

      const userPublicKey = agent?.wallet?.publicKey?.toBase58?.();
      const signAndSendTransaction =
        !params.dryRun && agent?.wallet
          ? async (vtx: VersionedTransaction): Promise<string> => {
              if (typeof agent.wallet.signAndSendTransaction === 'function') {
                const res = await agent.wallet.signAndSendTransaction(vtx);
                return typeof res === 'string' ? res : res.signature;
              }
              if (typeof agent.wallet.signTransaction === 'function' && agent.connection) {
                const signed = await agent.wallet.signTransaction(vtx);
                const sig = await agent.connection.sendRawTransaction(signed.serialize(), {
                  skipPreflight: false,
                  maxRetries: 2,
                });
                await agent.connection.confirmTransaction(sig, 'confirmed');
                return sig;
              }
              throw new Error('SolanaAgentKit wallet does not expose signTransaction or signAndSendTransaction');
            }
          : undefined;

      return guard.executeGuardedSolanaSwap({
        inputToken: params.inputToken,
        outputToken: params.outputToken,
        amountIn: params.amountIn,
        userPublicKey,
        quotedOutputAmount: params.quotedOutputAmount,
        simulatedBadQuotePct: params.simulatedBadQuotePct,
        policy: policyOverride,
        cluster: defaultCluster,
        execute: !params.dryRun,
        connection: agent?.connection,
        signAndSendTransaction,
        jupiterSwapBuilder: options.jupiterSwapBuilder,
      });
    },

    getPriceGuardPolicy: async (_agent: SolanaAgentKitLike): Promise<GuardPolicy> => {
      return guard.getSavedGuardPolicy();
    },

    setPriceGuardPolicy: async (
      _agent: SolanaAgentKitLike,
      patch: z.infer<typeof updatePolicySchema>
    ): Promise<GuardPolicy> => {
      return guard.updateSavedGuardPolicy(patch);
    },
  };

  const actions: SolanaAgentKitAction[] = [
    {
      name: 'CHECK_SWAP_PRICE_SANITY',
      similes: [
        'check swap price against coingecko',
        'verify solana swap quote',
        'pre execution price check',
        'block bad quote',
      ],
      description:
        'Checks a Solana swap quote against live CoinGecko market prices and token security flags before execution. Deterministically returns BLOCK when spread exceeds policy max (default 1.5%) or output token fails rug checks.',
      examples: [
        [
          {
            input: { inputToken: 'SOL', outputToken: 'USDC', amountIn: 10, simulatedBadQuotePct: 6.8 },
            output: { verdict: 'BLOCK', allowed: false, deviationBps: 680, maxAllowedDeviationBps: 150 },
            explanation: 'Blocks a toxic -6.8% swap quote automatically before any funds move.',
          },
        ],
      ],
      schema: checkPriceSchema,
      handler: async (agent, input) => {
        const parsed = checkPriceSchema.parse(input);
        return methods.checkSwapPriceSanity(agent, parsed);
      },
    },
    {
      name: 'EXECUTE_GUARDED_SWAP',
      similes: [
        'guarded solana swap',
        'swap solana token safely',
        'jupiter swap with coingecko guard',
        'safe autonomous swap',
      ],
      description:
        'Executes a Solana Jupiter swap gated by live CoinGecko pre-execution price sanity and rug protection. Hard-blocks wide-gap quotes or risky tokens BEFORE signing; builds, signs, and sends the Jupiter VersionedTransaction only when ALLOW.',
      examples: [
        [
          {
            input: { inputToken: 'SOL', outputToken: 'USDC', amountIn: 1 },
            output: { verdict: 'ALLOW', allowed: true, executionStatus: 'EXECUTED_ON_SOLANA_MAINNET' },
            explanation: 'Verifies live Jupiter quote against CoinGecko within 1.5% spread tolerance and executes.',
          },
        ],
      ],
      schema: guardedSwapSchema,
      handler: async (agent, input) => {
        const parsed = guardedSwapSchema.parse(input);
        return methods.guardedSwap(agent, parsed);
      },
    },
    {
      name: 'GET_PRICE_GUARD_POLICY',
      similes: ['get price guard settings', 'show max spread tolerance', 'swap guard policy'],
      description: 'Reads the active CoinGecko Price Guard policy (max spread tolerance % and rug protection rules).',
      examples: [
        [
          {
            input: {},
            output: { maxPriceDeviationBps: 150, blockActiveMintAuthority: true },
            explanation: 'Returns the active 1.5% default spread tolerance and security guardrails.',
          },
        ],
      ],
      schema: z.object({}),
      handler: async (agent) => methods.getPriceGuardPolicy(agent),
    },
    {
      name: 'UPDATE_PRICE_GUARD_POLICY',
      similes: ['set max spread tolerance', 'change max price deviation', 'update swap guard limit'],
      description: 'Updates the persistent CoinGecko Price Guard max spread tolerance % and token security rules.',
      examples: [
        [
          {
            input: { maxDeviationPct: 1.0 },
            output: { maxPriceDeviationBps: 100 },
            explanation: 'Tightens pre-execution swap spread tolerance to 1.0% (100 bps).',
          },
        ],
      ],
      schema: updatePolicySchema,
      handler: async (agent, input) => {
        const parsed = updatePolicySchema.parse(input);
        return methods.setPriceGuardPolicy(agent, parsed);
      },
    },
  ];

  const plugin: SolanaAgentKitPlugin = {
    name: 'iwallet-coingecko-price-guard',
    version: '1.0.0',
    methods,
    actions,
    initialize(agent: SolanaAgentKitLike) {
      if (!agent.methods) agent.methods = {};
      if (!agent.actions) agent.actions = [];
      for (const [methodName, fn] of Object.entries(this.methods)) {
        if (typeof fn === 'function') {
          agent.methods[methodName] = (...args: any[]) => fn(agent, ...args);
        }
      }
      const existingNames = new Set(agent.actions.map((a) => a.name));
      for (const action of this.actions) {
        if (!existingNames.has(action.name)) {
          agent.actions.push(action);
        }
      }
    },
  };

  return plugin;
}

/**
 * Helper to mount any Solana Agent Kit v2 plugin on a lightweight or official SolanaAgentKit instance.
 */
export function useSolanaAgentKitPlugin<TAgent extends SolanaAgentKitLike>(
  agent: TAgent,
  plugin: SolanaAgentKitPlugin
): TAgent {
  if (typeof agent.use === 'function') {
    agent.use(plugin);
    return agent;
  }
  plugin.initialize(agent);
  return agent;
}

export const IWalletCoinGeckoPriceGuardPlugin = createIWalletCoinGeckoPriceGuardPlugin();
export default IWalletCoinGeckoPriceGuardPlugin;
