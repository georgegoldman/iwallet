import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import {
  CoinGeckoAnalystService,
  type CoinGeckoCitation,
} from './coingecko-analyst.service.js';
import {
  SolanaGuardService,
  type GuardVerdict,
} from './solana-guard.service.js';
import { SolanaVaultService } from './solana-vault.service.js';
import { resolveCrossChainRecipient } from '../cross-chain/cross-chain-directory.js';

export interface SolanaAgentToolTrace {
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'error';
  durationMs: number;
  summary: string;
  result: unknown;
}

export interface PendingSolanaZkAction {
  kind: 'solana_zk_withdraw';
  ownerAddress: string;
  vaultPda: string;
  treasuryPda: string;
  recipient: string;
  amountSol: number;
  amountLamports: string;
  guardVerdict: GuardVerdict;
  reason: string;
}

export interface SolanaAgentTurnResponse {
  ok: true;
  reply: string;
  mode: 'llm-grounded' | 'deterministic-fallback';
  verdict: GuardVerdict | null;
  toolTraces: SolanaAgentToolTrace[];
  citations: CoinGeckoCitation[];
  pendingZkAction: PendingSolanaZkAction | null;
  attribution: string;
}

const SOLANA_AGENT_SYSTEM_PROMPT = `You are the iWallet Solana ZK Vault & CoinGecko Grounded AI Agent.

STRICT GROUNDING RULES:
1. NEVER invent, guess, or estimate ANY token price, market cap, liquidity, holder percentage, volume, or transaction metric.
2. ALWAYS call one or more CoinGecko / Solana Guard tools before stating ANY market number or approving ANY trade or withdrawal.
3. Cite exact CoinGecko numbers returned by tools (price USD, 24h change %, DEX reserve USD, GT security score, top-10 holder %, Jupiter vs CoinGecko deviation bps).
4. If the deterministic Solana Guard returns verdict = BLOCK, you MUST refuse to recommend execution and explain the exact blocking flags clearly.
5. Remind users concisely that all autonomous vault outflows require a device-generated BN254 Groth16 zero-knowledge proof verified on-chain by Solana alt_bn128 syscalls under hard spend limits (the backend never holds private keys).
6. Keep responses crisp, structured, and easy to verify.`;

@Injectable()
export class SolanaAgentService {
  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService,
    private readonly vault: SolanaVaultService
  ) {}

  private buildOpenAIClient(): { client: OpenAI; model: string } | null {
    const openRouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
    if (openRouterKey) {
      return {
        client: new OpenAI({
          apiKey: openRouterKey,
          baseURL: 'https://openrouter.ai/api/v1',
        }),
        model: (process.env.SOLANA_AGENT_MODEL || 'google/gemini-2.5-flash').trim(),
      };
    }
    const openAiKey = (process.env.OPENAI_API_KEY || '').trim();
    if (openAiKey) {
      return {
        client: new OpenAI({ apiKey: openAiKey }),
        model: (process.env.SOLANA_AGENT_MODEL || 'gpt-4o-mini').trim(),
      };
    }
    return null;
  }

  private getToolSchemas(): OpenAI.Chat.Completions.ChatCompletionTool[] {
    return [
      {
        type: 'function',
        function: {
          name: 'coingecko_token_due_diligence',
          description:
            'Run a full CoinGecko Solana token due-diligence and rug-shield audit (live price, DEX liquidity, GT security score, mint/freeze authority, top-10 holder concentration, 24h OHLCV volatility) with traceable citations.',
          parameters: {
            type: 'object',
            properties: {
              token: {
                type: 'string',
                description: 'Solana token ticker (e.g. SOL, JUP, BONK, WIF, RAY) or SPL mint address',
              },
            },
            required: ['token'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'coingecko_trade_price_guard',
          description:
            'Deterministic price-sanity and rug-shield check for an agent trade: compares a live Jupiter quote (or simulated bad quote) against CoinGecko market price and blocks trades with excessive slippage or critical token risks.',
          parameters: {
            type: 'object',
            properties: {
              inputToken: { type: 'string', description: 'Input token symbol or mint (e.g. SOL, USDC)' },
              outputToken: { type: 'string', description: 'Output token symbol or mint (e.g. JUP, BONK, WIF)' },
              amountIn: { type: 'number', description: 'Amount of input token to swap' },
              maxPriceDeviationBps: {
                type: 'number',
                description: 'Optional max allowed deviation vs CoinGecko price in bps (default 200 = 2%)',
              },
              simulatedBadQuotePct: {
                type: 'number',
                description: 'Optional stress test: simulate a quote that is X% worse than CoinGecko benchmark to test blocking',
              },
            },
            required: ['inputToken', 'outputToken', 'amountIn'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'coingecko_why_did_it_move',
          description:
            'Explain why a Solana token moved over the last 24h using CoinGecko spot change, DEX pool buy/sell orderflow, volume-to-liquidity turnover, OHLCV volatility, categories, and trending/gainer ranks.',
          parameters: {
            type: 'object',
            properties: {
              token: { type: 'string', description: 'Token symbol or Solana SPL mint address' },
            },
            required: ['token'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'coingecko_scout_solana_pools',
          description:
            'Screen trending or newly launched Solana DEX pools using CoinGecko Analyst Megafilter, automatically filtering out thin liquidity, low activity, and zero-sell honeypots.',
          parameters: {
            type: 'object',
            properties: {
              minReserveUsd: { type: 'number', description: 'Minimum pool liquidity in USD (default 25000)' },
              minVolume24hUsd: { type: 'number', description: 'Minimum 24h pool volume in USD (default 10000)' },
              onlyNew: { type: 'boolean', description: 'Set true to prioritize newly created Solana pools' },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'solana_audit_treasury',
          description:
            'Read live SOL and SPL balances for a Solana wallet or Vault Treasury PDA from Solana RPC and price/audit concentration and stablecoin runway via CoinGecko API.',
          parameters: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Solana base58 wallet or treasury PDA address' },
              cluster: { type: 'string', enum: ['devnet', 'mainnet-beta'] },
            },
            required: ['address'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'solana_prepare_zk_withdraw',
          description:
            'Inspect the user Solana Groth16 ZK Vault PDA state, verify spend caps and pause status, price the SOL amount in USD via CoinGecko, and prepare a pending device-side Groth16 proof withdrawal action.',
          parameters: {
            type: 'object',
            properties: {
              ownerAddress: { type: 'string', description: 'Solana vault owner public key' },
              recipient: { type: 'string', description: 'Destination Solana base58 address' },
              amountSol: { type: 'number', description: 'Amount of SOL to withdraw from Treasury PDA' },
            },
            required: ['ownerAddress', 'recipient', 'amountSol'],
          },
        },
      },
    ];
  }

  private async executeTool(
    toolName: string,
    args: Record<string, any>,
    ctx: { ownerAddress?: string }
  ): Promise<{
    trace: SolanaAgentToolTrace;
    citations: CoinGeckoCitation[];
    verdict?: GuardVerdict;
    pendingZkAction?: PendingSolanaZkAction;
  }> {
    const start = Date.now();
    try {
      switch (toolName) {
        case 'coingecko_token_due_diligence': {
          const res = await this.guard.runTokenDueDiligence(String(args.token || 'SOL'));
          return {
            trace: {
              tool: toolName,
              args,
              status: 'ok',
              durationMs: Date.now() - start,
              summary: res.summary,
              result: res,
            },
            citations: res.citations,
            verdict: res.verdict,
          };
        }
        case 'coingecko_trade_price_guard': {
          const res = await this.guard.checkAgentTradePriceSanity({
            inputToken: String(args.inputToken || 'SOL'),
            outputToken: String(args.outputToken || 'JUP'),
            amountIn: Number(args.amountIn || 1),
            simulatedBadQuotePct:
              args.simulatedBadQuotePct !== undefined ? Number(args.simulatedBadQuotePct) : undefined,
            policy:
              args.maxPriceDeviationBps !== undefined
                ? { maxPriceDeviationBps: Number(args.maxPriceDeviationBps) }
                : undefined,
          });
          return {
            trace: {
              tool: toolName,
              args,
              status: 'ok',
              durationMs: Date.now() - start,
              summary: `${res.verdict}: ${res.amountInHuman} ${res.inputSymbol} -> ${res.outputSymbol} (deviation ${res.deviationBps ?? 'N/A'} bps vs max ${res.maxAllowedDeviationBps} bps)`,
              result: res,
            },
            citations: res.citations,
            verdict: res.verdict,
          };
        }
        case 'coingecko_why_did_it_move': {
          const res = await this.guard.explainTokenMove(String(args.token || 'SOL'));
          return {
            trace: {
              tool: toolName,
              args,
              status: 'ok',
              durationMs: Date.now() - start,
              summary: res.summary,
              result: res,
            },
            citations: res.citations,
          };
        }
        case 'coingecko_scout_solana_pools': {
          const res = await this.guard.scoutNewSolanaPools({
            minReserveUsd: args.minReserveUsd ? Number(args.minReserveUsd) : undefined,
            minVolume24hUsd: args.minVolume24hUsd ? Number(args.minVolume24hUsd) : undefined,
            onlyNew: Boolean(args.onlyNew),
          });
          return {
            trace: {
              tool: toolName,
              args,
              status: 'ok',
              durationMs: Date.now() - start,
              summary: `Scanned ${res.totalScanned} Solana pools (${res.usedMegafilter ? 'Megafilter' : 'Onchain'}): ${res.passedCount} passed policy, ${res.rejectedCount} rejected.`,
              result: res,
            },
            citations: res.citations,
          };
        }
        case 'solana_audit_treasury': {
          const address = String(args.address || ctx.ownerAddress || '').trim();
          const cluster = args.cluster === 'mainnet-beta' ? 'mainnet-beta' : 'devnet';
          const res = await this.guard.auditSolanaTreasury(address, cluster);
          return {
            trace: {
              tool: toolName,
              args: { address, cluster },
              status: 'ok',
              durationMs: Date.now() - start,
              summary: `Treasury ${address.slice(0, 8)}... valued at $${res.totalValueUsd} (${res.solBalance} SOL, ${res.alerts.length} policy alerts).`,
              result: res,
            },
            citations: res.citations,
            verdict: res.alerts.some((a) => a.severity === 'critical')
              ? 'BLOCK'
              : res.alerts.length > 0
                ? 'CAUTION'
                : 'ALLOW',
          };
        }
        case 'solana_prepare_zk_withdraw': {
          const ownerAddress = String(args.ownerAddress || ctx.ownerAddress || '').trim();
          const rawRecipient = String(args.recipient || '').trim();
          const amountSol = Number(args.amountSol || 0);
          if (!ownerAddress) throw new Error('Connect a Solana wallet or pass ownerAddress first.');
          if (!rawRecipient) throw new Error('Missing recipient @username or Solana address.');
          if (!Number.isFinite(amountSol) || amountSol <= 0) {
            throw new Error('amountSol must be greater than zero.');
          }
          const resolved = await resolveCrossChainRecipient({
            rawRecipient,
            chain: 'solana',
          });
          if (resolved.status !== 'resolved' && resolved.status !== 'raw_address') {
            throw new Error(resolved.message);
          }
          const recipient = resolved.targetAddress;
          const vaultRes = await this.vault.getVaultByOwner(ownerAddress);
          const solPriceRes = await this.coingecko.getSimplePrices(['solana'], ['usd']);
          const solUsd = Number(solPriceRes.data?.solana?.usd ?? 0);
          const usdValue = Number((amountSol * solUsd).toFixed(2));

          if (!vaultRes.exists || !vaultRes.vault) {
            return {
              trace: {
                tool: toolName,
                args,
                status: 'ok',
                durationMs: Date.now() - start,
                summary: `No Solana ZK Vault initialized yet for ${ownerAddress}.`,
                result: { exists: false, vaultPda: vaultRes.vaultPda, usdValue },
              },
              citations: [solPriceRes.citation],
              verdict: 'BLOCK',
            };
          }

          const v = vaultRes.vault;
          const blocked: string[] = [];
          if (v.paused) blocked.push('Vault is paused by owner kill-switch.');
          if (amountSol > v.maxTxSol) {
            blocked.push(
              `Requested ${amountSol} SOL exceeds on-chain per-tx cap (${v.maxTxSol} SOL).`
            );
          }
          if (amountSol > v.remainingDailySol) {
            blocked.push(
              `Requested ${amountSol} SOL exceeds remaining 24h daily cap (${v.remainingDailySol} SOL).`
            );
          }
          if (amountSol > v.treasuryBalanceSol) {
            blocked.push(
              `Requested ${amountSol} SOL exceeds Treasury PDA balance (${v.treasuryBalanceSol} SOL).`
            );
          }

          const verdict: GuardVerdict = blocked.length > 0 ? 'BLOCK' : 'ALLOW';
          const amountLamports = String(Math.round(amountSol * 1_000_000_000));
          const pendingZkAction: PendingSolanaZkAction | undefined =
            verdict === 'ALLOW'
              ? {
                  kind: 'solana_zk_withdraw',
                  ownerAddress,
                  vaultPda: v.vaultPda,
                  treasuryPda: v.treasuryPda,
                  recipient,
                  amountSol,
                  amountLamports,
                  guardVerdict: verdict,
                  reason: `Verified within on-chain caps (${v.maxTxSol} SOL/tx, ${v.remainingDailySol} SOL remaining today; ~$${usdValue} USD via CoinGecko).`,
                }
              : undefined;

          return {
            trace: {
              tool: toolName,
              args,
              status: 'ok',
              durationMs: Date.now() - start,
              summary:
                verdict === 'ALLOW'
                  ? `Ready for device-side Groth16 ZK proof: ${amountSol} SOL (~$${usdValue}) to ${recipient.slice(0, 8)}...`
                  : `BLOCKED by on-chain vault policy: ${blocked.join(' ')}`,
              result: {
                verdict,
                blockedReasons: blocked,
                usdValue,
                solPriceUsd: solUsd,
                vault: v,
                pendingZkAction: pendingZkAction ?? null,
              },
            },
            citations: [solPriceRes.citation],
            verdict,
            pendingZkAction,
          };
        }
        default:
          throw new Error(`Unknown Solana agent tool: ${toolName}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        trace: {
          tool: toolName,
          args,
          status: 'error',
          durationMs: Date.now() - start,
          summary: msg,
          result: { error: msg },
        },
        citations: [],
      };
    }
  }

  /**
   * Deterministic intent router used when no LLM key is configured (or if upstream LLM fails),
   * guaranteeing judges running locally with only COINGECKO_PRO_API_KEY still get a complete,
   * live grounded Solana + CoinGecko agent experience.
   */
  private async runDeterministicFallback(
    message: string,
    ownerAddress?: string
  ): Promise<SolanaAgentTurnResponse> {
    const lower = message.toLowerCase();
    const traces: SolanaAgentToolTrace[] = [];
    const citations: CoinGeckoCitation[] = [];
    let verdict: GuardVerdict | null = null;
    let pendingZkAction: PendingSolanaZkAction | null = null;

    const mintMatch = message.match(/\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/);
    const tokenTickerMatch = message.match(/\b(SOL|USDC|USDT|JUP|BONK|WIF|RAY|PYTH|JTO|JITO)\b/i);
    const tokenArg = mintMatch?.[1] || tokenTickerMatch?.[1]?.toUpperCase() || 'JUP';

    if (lower.includes('pool') || lower.includes('scout') || lower.includes('trending') || lower.includes('megafilter')) {
      const out = await this.executeTool(
        'coingecko_scout_solana_pools',
        { onlyNew: lower.includes('new') },
        { ownerAddress }
      );
      traces.push(out.trace);
      citations.push(...out.citations);
      const data = out.trace.result as any;
      const topLines = (data?.passedPools || [])
        .slice(0, 5)
        .map(
          (p: any, i: number) =>
            `${i + 1}. ${p.name} (${p.dex}): $${p.priceUsd ?? 'N/A'}, liquidity $${Math.round(p.reserveUsd).toLocaleString()}, 24h vol $${Math.round(p.volume24hUsd).toLocaleString()}, ${p.buys24h} buys / ${p.sells24h} sells`
        )
        .join('\n');
      return {
        ok: true,
        mode: 'deterministic-fallback',
        verdict: 'ALLOW',
        reply: `${out.trace.summary}\n\nTop screened Solana pools (CoinGecko API):\n${topLines || 'No pools met the current filter thresholds.'}`,
        toolTraces: traces,
        citations,
        pendingZkAction: null,
        attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
      };
    }

    if (lower.includes('why') && (lower.includes('move') || lower.includes('pump') || lower.includes('dump') || lower.includes('drop') || lower.includes('up') || lower.includes('down'))) {
      const out = await this.executeTool('coingecko_why_did_it_move', { token: tokenArg }, { ownerAddress });
      traces.push(out.trace);
      citations.push(...out.citations);
      const r = out.trace.result as any;
      const bullets = (r?.drivers || []).map((d: string) => `- ${d}`).join('\n');
      return {
        ok: true,
        mode: 'deterministic-fallback',
        verdict: null,
        reply: `${r?.summary || out.trace.summary}\n\nGrounded CoinGecko drivers:\n${bullets}`,
        toolTraces: traces,
        citations,
        pendingZkAction: null,
        attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
      };
    }

    if (lower.includes('swap') || lower.includes('price check') || lower.includes('quote') || lower.includes('bad quote') || lower.includes('buy')) {
      const amtMatch = message.match(/(\d+(?:\.\d+)?)\s*(SOL|USDC|JUP|BONK|WIF)/i);
      const amountIn = amtMatch ? Number(amtMatch[1]) : 1;
      const inputToken = amtMatch ? amtMatch[2].toUpperCase() : 'SOL';
      const outputToken =
        tokenArg.toUpperCase() === inputToken ? (inputToken === 'SOL' ? 'JUP' : 'SOL') : tokenArg;
      const badQuoteMatch = message.match(/(\d+(?:\.\d+)?)\s*%\s*(?:bad|worse|slippage|deviation)/i);
      const out = await this.executeTool(
        'coingecko_trade_price_guard',
        {
          inputToken,
          outputToken,
          amountIn,
          simulatedBadQuotePct: badQuoteMatch ? Number(badQuoteMatch[1]) : undefined,
        },
        { ownerAddress }
      );
      traces.push(out.trace);
      citations.push(...out.citations);
      verdict = out.verdict ?? null;
      const r = out.trace.result as any;
      if (out.trace.status === 'error' || !r?.verdict) {
        return {
          ok: true,
          mode: 'deterministic-fallback',
          verdict: 'BLOCK',
          reply: `Guard Verdict: BLOCK (fail-closed) for ${amountIn} ${inputToken} -> ${outputToken}.\nLive market verification failed: ${out.trace.summary}`,
          toolTraces: traces,
          citations,
          pendingZkAction: null,
          attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
        };
      }
      const reasons =
        r.blockedReasons?.length > 0
          ? `\nBlocked reasons:\n${r.blockedReasons.map((x: string) => `- ${x}`).join('\n')}`
          : '\nAll CoinGecko price-sanity and rug-shield checks passed.';
      return {
        ok: true,
        mode: 'deterministic-fallback',
        verdict,
        reply: `Guard Verdict: ${r.verdict} for ${amountIn} ${inputToken} -> ${outputToken}.\nCoinGecko benchmark output: ${r.expectedOutputAtCoingecko ?? 'N/A'} ${outputToken} | Quoted (${r.quoteSource}): ${r.quotedOutputAmount ?? 'N/A'} ${outputToken} | Deviation: ${r.deviationBps ?? 'N/A'} bps (limit ${r.maxAllowedDeviationBps} bps).${reasons}`,
        toolTraces: traces,
        citations,
        pendingZkAction: null,
        attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
      };
    }

    if ((lower.includes('withdraw') || lower.includes('send')) && mintMatch && ownerAddress) {
      const amtMatch = message.match(/(\d+(?:\.\d+)?)\s*SOL/i);
      const amountSol = amtMatch ? Number(amtMatch[1]) : 0.05;
      const out = await this.executeTool(
        'solana_prepare_zk_withdraw',
        { ownerAddress, recipient: mintMatch[1], amountSol },
        { ownerAddress }
      );
      traces.push(out.trace);
      citations.push(...out.citations);
      verdict = out.verdict ?? null;
      pendingZkAction = out.pendingZkAction ?? null;
      return {
        ok: true,
        mode: 'deterministic-fallback',
        verdict,
        reply: out.trace.summary,
        toolTraces: traces,
        citations,
        pendingZkAction,
        attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
      };
    }

    if (lower.includes('treasury') || lower.includes('balance') || lower.includes('audit wallet')) {
      const target = mintMatch?.[1] || ownerAddress;
      if (target) {
        const out = await this.executeTool(
          'solana_audit_treasury',
          { address: target, cluster: this.vault.getCluster() },
          { ownerAddress }
        );
        traces.push(out.trace);
        citations.push(...out.citations);
        verdict = out.verdict ?? null;
        return {
          ok: true,
          mode: 'deterministic-fallback',
          verdict,
          reply: out.trace.summary,
          toolTraces: traces,
          citations,
          pendingZkAction: null,
          attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
        };
      }
    }

    // Default: full CoinGecko due-diligence rug-shield memo
    const out = await this.executeTool('coingecko_token_due_diligence', { token: tokenArg }, { ownerAddress });
    traces.push(out.trace);
    citations.push(...out.citations);
    verdict = out.verdict ?? null;
    return {
      ok: true,
      mode: 'deterministic-fallback',
      verdict,
      reply: out.trace.summary,
      toolTraces: traces,
      citations,
      pendingZkAction: null,
      attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
    };
  }

  async runTurn(params: {
    message: string;
    ownerAddress?: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  }): Promise<SolanaAgentTurnResponse> {
    const llm = this.buildOpenAIClient();
    if (!llm) {
      return this.runDeterministicFallback(params.message, params.ownerAddress);
    }

    const traces: SolanaAgentToolTrace[] = [];
    const citations: CoinGeckoCitation[] = [];
    let verdict: GuardVerdict | null = null;
    let pendingZkAction: PendingSolanaZkAction | null = null;

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      {
        role: 'system',
        content:
          SOLANA_AGENT_SYSTEM_PROMPT +
          (params.ownerAddress
            ? `\nConnected Solana vault owner address: ${params.ownerAddress} (cluster: ${this.vault.getCluster()}).`
            : `\nNo Solana wallet connected yet (cluster: ${this.vault.getCluster()}).`),
      },
      ...(params.history || []).slice(-6).map((h) => ({
        role: h.role,
        content: h.content,
      })),
      { role: 'user', content: params.message },
    ];

    try {
      for (let step = 0; step < 4; step++) {
        const completion = await llm.client.chat.completions.create({
          model: llm.model,
          messages,
          tools: this.getToolSchemas(),
          tool_choice: step === 0 ? 'auto' : 'auto',
          temperature: 0.1,
        });

        const msg = completion.choices[0]?.message;
        if (!msg) break;
        messages.push(msg);

        if (!msg.tool_calls || msg.tool_calls.length === 0) {
          return {
            ok: true,
            mode: 'llm-grounded',
            verdict,
            reply: msg.content || 'Completed grounded analysis.',
            toolTraces: traces,
            citations: dedupeCitations(citations),
            pendingZkAction,
            attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
          };
        }

        for (const call of msg.tool_calls) {
          if (call.type !== 'function') continue;
          let parsedArgs: Record<string, any> = {};
          try {
            parsedArgs = JSON.parse(call.function.arguments || '{}');
          } catch {
            parsedArgs = {};
          }
          const out = await this.executeTool(call.function.name, parsedArgs, {
            ownerAddress: params.ownerAddress,
          });
          traces.push(out.trace);
          citations.push(...out.citations);
          if (out.verdict) verdict = out.verdict;
          if (out.pendingZkAction) pendingZkAction = out.pendingZkAction;

          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(out.trace.result),
          });
        }
      }
    } catch {
      return this.runDeterministicFallback(params.message, params.ownerAddress);
    }

    return this.runDeterministicFallback(params.message, params.ownerAddress);
  }
}

function dedupeCitations(list: CoinGeckoCitation[]): CoinGeckoCitation[] {
  const seen = new Set<string>();
  const out: CoinGeckoCitation[] = [];
  for (const c of list) {
    const key = `${c.plan}:${c.endpoint}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(c);
    }
  }
  return out;
}
