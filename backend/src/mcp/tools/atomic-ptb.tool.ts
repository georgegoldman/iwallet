import { z } from 'zod';
import {
  MAX_SUI_PTB_COMMANDS,
  prepareOrExecuteAtomicPtbBundle,
  type PtbLegSpec,
} from '../../orchestrator/ptb-assembler.js';
import { getProtocolObjectId } from '../../db.js';
import { getSuiPredictionPackageId } from '../../utils/constants.js';
import { resolveTransferRecipient } from '../../suins_match.js';
import { defineTool, asError, asText, type McpToolDefinition } from './types.js';

const SUI_HEX_RE = /^0x[0-9a-fA-F]{64}$/;

const ptbLegInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('transfer'),
    asset: z.string().default('SUI').describe('Asset symbol or Move coinType (e.g. "SUI", "USDC")'),
    amount: z.union([z.number().positive(), z.string().min(1)]).describe('Human-readable positive amount to send'),
    recipient: z
      .string()
      .min(1)
      .describe('Recipient @username, <name>.iwallet.sui, explicit external .sui domain, or 0x Sui address'),
  }),
  z.object({
    kind: z.literal('spot_aggregator_swap'),
    fromAsset: z.string().min(1).describe('Input asset symbol (e.g. "SUI", "USDC", "BLUE", "LOFI") or Move Coin<T> type'),
    toAsset: z.string().min(1).describe('Output asset symbol (including long-tail Sui tokens) or Move Coin<T> type'),
    amount: z.union([z.number().positive(), z.string().min(1)]).describe('Input amount to swap'),
    preferredProtocol: z
      .enum([
        'cetus_aggregator',
        'aftermath_router',
        'sevenk_aggregator',
        'bluefin_spot',
        'deepbook_v3',
        'blended',
        'flowx',
      ])
      .optional(),
    allowBlendedSplit: z.boolean().optional(),
    slippageBps: z.number().int().min(5).max(5000).optional(),
    sendProceedsTo: z
      .string()
      .optional()
      .describe('Optional recipient (@username, .iwallet.sui, or 0x address) to receive swapped output coin atomically inside this same PTB'),
    sendProceedsAmount: z
      .number()
      .positive()
      .optional()
      .describe('Optional exact output amount to split and send to sendProceedsTo (leftover returns to vault)'),
  }),
  z.object({
    kind: z.literal('deepbook_swap'),
    fromAsset: z.string().min(1).describe('Input asset symbol (e.g. "SUI", "USDC", "DEEP")'),
    toAsset: z.string().min(1).describe('Output asset symbol (e.g. "USDC", "SUI")'),
    amount: z.union([z.number().positive(), z.string().min(1)]).describe('Input amount to swap'),
    poolKey: z.string().optional().describe('Optional explicit DeepBook pool key (e.g. "SUI_DBUSDC")'),
    slippageBps: z.number().int().min(1).max(2000).optional(),
    payWithDeep: z.boolean().optional(),
    sendProceedsTo: z
      .string()
      .optional()
      .describe('Optional recipient (@username, .iwallet.sui, or 0x address) to receive the swapped output coin atomically inside this same PTB'),
    sendProceedsAmount: z
      .number()
      .positive()
      .optional()
      .describe('Optional exact output amount to split and send to sendProceedsTo (leftover returns to vault); omit to send 100% of swap proceeds'),
  }),
  z.object({
    kind: z.literal('deepbook_limit_order'),
    poolKey: z.string().optional(),
    baseAsset: z.string().optional(),
    quoteAsset: z.string().optional(),
    side: z.enum(['BUY', 'SELL']),
    price: z.union([z.number().positive(), z.string().min(1)]),
    quantity: z.union([z.number().positive(), z.string().min(1)]),
    orderType: z.string().optional(),
    expirationMs: z.number().int().positive().optional(),
    payWithDeep: z.boolean().optional(),
    fundFromPriorSwapIndex: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Optional index of an earlier deepbook_swap leg whose in-tx output coin funds this order'),
  }),
  z.object({
    kind: z.literal('prediction_buy_shares'),
    marketId: z.string().regex(SUI_HEX_RE, 'Must be a 32-byte 0x Sui market object ID'),
    packageId: z.string().optional(),
    outcomeIndex: z.number().int().min(0),
    amountSui: z.union([z.number().positive(), z.string().min(1)]),
    minSharesOut: z.string().optional(),
  }),
  z.object({
    kind: z.literal('nft_mint'),
    collectionRef: z.string().min(1).describe('Existing NFT collection name, symbol, or 0x object ID'),
    name: z.string().optional(),
    description: z.string().optional(),
    tier: z.string().optional(),
    quantity: z.number().int().min(1).max(10).optional(),
    recipient: z.string().optional().describe('Optional recipient @username, .iwallet.sui, or 0x address (blank = your IIdentityV2 vault)'),
    imageUrl: z.string().optional(),
    projectUrl: z.string().optional(),
    lockInKiosk: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('nft_transfer'),
    nftRef: z.string().min(1).describe('NFT name or 0x object ID'),
    recipient: z.string().min(1).describe('Recipient @username, .iwallet.sui, or 0x address'),
  }),
  z.object({
    kind: z.literal('nft_burn'),
    nftRef: z.string().min(1).describe('NFT name or 0x object ID to permanently burn'),
  }),
  z.object({
    kind: z.literal('nft_list_kiosk'),
    nftRef: z.string().min(1).describe('NFT name or 0x object ID to list in Kiosk'),
    priceSui: z.number().positive().describe('Listing price in SUI'),
  }),
  z.object({
    kind: z.literal('autopilot_session_boot'),
    asset: z.string().default('USDC').describe('Asset symbol or Move coinType to ring-fence into TradingSessionVault'),
    amount: z.union([z.number().positive(), z.string().min(1)]).describe('Positive amount to allocate into Autopilot'),
    riskTier: z.enum(['CONSERVATIVE', 'MODERATE', 'AGGRESSIVE']).optional(),
    packageId: z.string().regex(SUI_HEX_RE).optional(),
    keeperAddress: z.string().regex(SUI_HEX_RE).optional(),
    ownerAddress: z.string().regex(SUI_HEX_RE).optional(),
    allowedAssetTypes: z.array(z.string().min(1)).optional(),
    maxSlippageBps: z.number().int().min(10).max(2000).optional(),
    maxDailyDrawdownBps: z.number().int().min(50).max(5000).optional(),
    durationHours: z.number().positive().max(24 * 90).optional(),
  }),
]);

async function resolveAtomicPtbRecipient(raw: string): Promise<{
  address: string;
  suinsName?: string;
}> {
  const clean = String(raw || '').trim();
  if (SUI_HEX_RE.test(clean)) {
    return { address: clean };
  }
  const res: any = await resolveTransferRecipient(clean);
  if (res?.status === 'platform_exact' && res.targetAddress) {
    return { address: res.targetAddress, suinsName: res.domain };
  }
  if (res?.status === 'external_suins' && res.targetAddress) {
    return { address: res.targetAddress, suinsName: res.domain };
  }
  if (res?.status === 'raw_address' && res.targetAddress) {
    return { address: res.targetAddress };
  }
  throw new Error(
    `Could not uniquely resolve recipient "${clean}" on Sui. Verify the @username or 0x address before executing the atomic PTB.`
  );
}

export const ATOMIC_PTB_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'execute_atomic_ptb',
    title: 'Execute Atomic Sui Programmable Transaction Block (PTB)',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'F',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      `Chains 1 to 100+ heterogeneous Sui Move operations (transfers, multi-recipient batch sends, DeepBook V3 swaps, DeepBook limit orders, prediction market bets, and NFT mints/transfers/Kiosk listings/burns — up to ${MAX_SUI_PTB_COMMANDS} Move commands) into ONE single atomic Sui Programmable Transaction Block (PTB) with dry-run simulation, Groth16 ZK proofs, vault gas reimbursement, and all-or-nothing execution. ALWAYS prefer this tool over sequential single transactions whenever executing 2 or more on-chain actions.`,
    schema: {
      legs: z
        .array(ptbLegInputSchema)
        .min(1)
        .max(100)
        .describe('Ordered list of heterogeneous Move operations to chain atomically inside 1 Sui PTB'),
      dryRunBeforeExecute: z
        .boolean()
        .default(true)
        .describe('Simulate the full PTB on Sui before signing and broadcasting (default true)'),
    },
    handler: async (args) => {
      try {
        const rawLegs = Array.isArray(args.legs) ? args.legs : [];
        const resolvedLegs: PtbLegSpec[] = [];

        for (let i = 0; i < rawLegs.length; i += 1) {
          const item = rawLegs[i]!;
          const taskId = `ptb_leg_${i + 1}`;

          if (item.kind === 'transfer') {
            const rec = await resolveAtomicPtbRecipient(item.recipient);
            resolvedLegs.push({
              kind: 'transfer',
              taskId,
              asset: item.asset,
              amount: item.amount,
              recipientAddress: rec.address,
              ...(rec.suinsName ? { recipientSuinsName: rec.suinsName } : {}),
              autoAllowlist: true,
            });
            continue;
          }

          if (item.kind === 'spot_aggregator_swap') {
            const sendRec = item.sendProceedsTo
              ? await resolveAtomicPtbRecipient(item.sendProceedsTo)
              : null;
            resolvedLegs.push({
              kind: 'spot_aggregator_swap',
              taskId,
              fromAsset: item.fromAsset,
              toAsset: item.toAsset,
              amount: item.amount,
              ...(item.preferredProtocol ? { preferredProtocol: item.preferredProtocol } : {}),
              ...(item.allowBlendedSplit !== undefined
                ? { allowBlendedSplit: item.allowBlendedSplit }
                : {}),
              ...(item.slippageBps ? { slippageBps: item.slippageBps } : {}),
              returnProceedsToVault: !sendRec,
              ...(sendRec
                ? {
                    transferOutputTo: {
                      recipientAddress: sendRec.address,
                      ...(sendRec.suinsName ? { recipientSuinsName: sendRec.suinsName } : {}),
                      ...(item.sendProceedsAmount ? { exactOutputAmount: item.sendProceedsAmount } : {}),
                    },
                  }
                : {}),
            });
            continue;
          }

          if (item.kind === 'deepbook_swap') {
            const sendRec = item.sendProceedsTo
              ? await resolveAtomicPtbRecipient(item.sendProceedsTo)
              : null;
            resolvedLegs.push({
              kind: 'deepbook_swap',
              taskId,
              fromAsset: item.fromAsset,
              toAsset: item.toAsset,
              amount: item.amount,
              ...(item.poolKey ? { poolKey: item.poolKey } : {}),
              ...(item.slippageBps ? { slippageBps: item.slippageBps } : {}),
              ...(item.payWithDeep !== undefined ? { payWithDeep: item.payWithDeep } : {}),
              returnProceedsToVault: !sendRec,
              ...(sendRec
                ? {
                    transferOutputTo: {
                      recipientAddress: sendRec.address,
                      ...(sendRec.suinsName ? { recipientSuinsName: sendRec.suinsName } : {}),
                      ...(item.sendProceedsAmount ? { exactOutputAmount: item.sendProceedsAmount } : {}),
                    },
                  }
                : {}),
            });
            continue;
          }

          if (item.kind === 'deepbook_limit_order') {
            let fundFromPriorSwapTaskId: string | undefined;
            if (
              typeof item.fundFromPriorSwapIndex === 'number' &&
              item.fundFromPriorSwapIndex >= 0 &&
              item.fundFromPriorSwapIndex < resolvedLegs.length
            ) {
              const prior = resolvedLegs[item.fundFromPriorSwapIndex];
              if (prior?.kind === 'deepbook_swap' || prior?.kind === 'spot_aggregator_swap') {
                prior.returnProceedsToVault = false;
                fundFromPriorSwapTaskId = prior.taskId;
              }
            }
            resolvedLegs.push({
              kind: 'deepbook_limit_order',
              taskId,
              ...(item.poolKey ? { poolKey: item.poolKey } : {}),
              ...(item.baseAsset ? { baseAsset: item.baseAsset } : {}),
              ...(item.quoteAsset ? { quoteAsset: item.quoteAsset } : {}),
              side: item.side,
              price: item.price,
              quantity: item.quantity,
              ...(item.orderType ? { orderType: item.orderType } : {}),
              ...(item.expirationMs ? { expirationMs: item.expirationMs } : {}),
              ...(item.payWithDeep !== undefined ? { payWithDeep: item.payWithDeep } : {}),
              ...(fundFromPriorSwapTaskId ? { fundFromPriorSwapTaskId } : {}),
            });
            continue;
          }

          if (item.kind === 'prediction_buy_shares') {
            const envPkg = getSuiPredictionPackageId();
            const dbPkg = envPkg ? '' : await getProtocolObjectId('prediction_protocol_package_id', '');
            const pkg = (
              item.packageId ||
              envPkg ||
              process.env.PREDICTION_PACKAGE_ID ||
              dbPkg ||
              ''
            ).trim();
            if (!SUI_HEX_RE.test(pkg)) {
              throw new Error('Prediction market packageId is required for prediction_buy_shares leg.');
            }
            resolvedLegs.push({
              kind: 'prediction_buy_shares',
              taskId,
              marketId: item.marketId,
              packageId: pkg,
              outcomeIndex: item.outcomeIndex,
              amountSui: item.amountSui,
              ...(item.minSharesOut ? { minSharesOut: item.minSharesOut } : {}),
            });
            continue;
          }

          if (item.kind === 'nft_mint') {
            const rec = item.recipient ? await resolveAtomicPtbRecipient(item.recipient) : null;
            resolvedLegs.push({
              kind: 'nft_mint',
              taskId,
              collectionRef: item.collectionRef,
              ...(item.name ? { name: item.name } : {}),
              ...(item.description ? { description: item.description } : {}),
              ...(item.tier ? { tier: item.tier } : {}),
              ...(item.quantity ? { quantity: item.quantity } : {}),
              ...(rec ? { recipientAddress: rec.address } : {}),
              ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
              ...(item.projectUrl ? { projectUrl: item.projectUrl } : {}),
              ...(item.lockInKiosk !== undefined ? { lockInKiosk: item.lockInKiosk } : {}),
            });
            continue;
          }

          if (item.kind === 'nft_transfer') {
            const rec = await resolveAtomicPtbRecipient(item.recipient);
            resolvedLegs.push({
              kind: 'nft_transfer',
              taskId,
              nftRef: item.nftRef,
              recipientAddress: rec.address,
              ...(rec.suinsName ? { recipientSuinsName: rec.suinsName } : {}),
            });
            continue;
          }

          if (item.kind === 'nft_burn') {
            resolvedLegs.push({
              kind: 'nft_burn',
              taskId,
              nftRef: item.nftRef,
            });
            continue;
          }

          if (item.kind === 'nft_list_kiosk') {
            resolvedLegs.push({
              kind: 'nft_list_kiosk',
              taskId,
              nftRef: item.nftRef,
              priceSui: item.priceSui,
            });
            continue;
          }

          if (item.kind === 'autopilot_session_boot') {
            resolvedLegs.push({
              kind: 'autopilot_session_boot',
              taskId,
              asset: item.asset,
              amount: item.amount,
              ...(item.riskTier ? { riskTier: item.riskTier } : {}),
              ...(item.packageId ? { packageId: item.packageId } : {}),
              ...(item.keeperAddress ? { keeperAddress: item.keeperAddress } : {}),
              ...(item.ownerAddress ? { ownerAddress: item.ownerAddress } : {}),
              ...(item.allowedAssetTypes ? { allowedAssetTypes: item.allowedAssetTypes } : {}),
              ...(item.maxSlippageBps !== undefined ? { maxSlippageBps: item.maxSlippageBps } : {}),
              ...(item.maxDailyDrawdownBps !== undefined
                ? { maxDailyDrawdownBps: item.maxDailyDrawdownBps }
                : {}),
              ...(item.durationHours !== undefined ? { durationHours: item.durationHours } : {}),
            });
          }
        }

        const out = await prepareOrExecuteAtomicPtbBundle({
          legs: resolvedLegs,
          dryRunBeforeExecute: args.dryRunBeforeExecute !== false,
          allowSingleLeg: true,
        });
        return asText(out);
      } catch (err) {
        return asError('Error executing atomic Sui PTB', err);
      }
    },
  }),
];
