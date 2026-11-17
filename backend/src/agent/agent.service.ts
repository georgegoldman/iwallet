import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import { IWALLET_PACKAGE_ID, findIWalletAgentStrict } from '../index.js';
import { PLATFORM_SUINS_PARENT_DOMAIN, getAgentCustodyMode } from '../iwallet_zk.js';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import { getLatestLaunchedToken, getLatestPolicyFromDb } from '../db.js';
import { getUserAgentVoiceIdentity } from '../user_data.js';
import { McpService } from '../mcp/mcp.service.js';
import { buildReceiptFromStep, type ExecutionReceipt, type ToolExecutionStep } from './receipts.js';
import { speakSystemTts } from './speech.js';

const MODEL_ID = 'gpt-4o-mini';

/**
 * AgentService (`src/agent/agent.service.ts`).
 * Owns the OpenRouter/OpenAI LLM loop and delegates all tool discovery and tool execution
 * to `McpService` (`src/mcp/`), where the set of tools is registered in `src/mcp/tools.ts`.
 */
@Injectable()
export class AgentService {
  private readonly openai = new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY });

  constructor(private readonly mcp: McpService) {}

  get tools() {
    return this.mcp.getTools();
  }

  private async getSystemPrompt(user: AuthUser) {
    const latestToken = await getLatestLaunchedToken(undefined, user.address);
    const connectedUserAddr = user.address;
    const connectedGmail = user.gmail;
    const userPolicyId = await getLatestPolicyFromDb(user.address);
    const userIWallet = await findIWalletAgentStrict(
      connectedUserAddr || user.agentId || connectedGmail
    );
    const custodyMode = getAgentCustodyMode(userIWallet);
    const parentDom = PLATFORM_SUINS_PARENT_DOMAIN;
    const voiceIdentity = await getUserAgentVoiceIdentity(
      userIWallet?.identity_id || connectedUserAddr || undefined,
      connectedGmail || userIWallet?.authorized_gmail || undefined
    ).catch(() => ({ callName: '', pronunciation: '' }));
    const labelFromSuins = userIWallet?.suins_name ? userIWallet.suins_name.split('.')[0] : '';
    const unifiedAgentCallName = voiceIdentity.callName || labelFromSuins || '';
    const unifiedPronunciation = voiceIdentity.pronunciation || unifiedAgentCallName;
    const personaIdentityText = unifiedAgentCallName
      ? `PERSONAL AGENT IDENTITY (UNIFIED PERSONA & iWALLET HANDLE): Your personal unique name is **${unifiedAgentCallName}**` +
        (unifiedPronunciation && unifiedPronunciation.toLowerCase() !== unifiedAgentCallName.toLowerCase()
          ? ` (pronounced "${unifiedPronunciation}")`
          : '') +
        ` and your unified iWallet SuiNS payment handle is \`${userIWallet?.suins_name || `${unifiedAgentCallName.toLowerCase()}.${parentDom}`}\`. ` +
        `The user treats you like a real person named ${unifiedAgentCallName}: when they address you by "${unifiedAgentCallName}" (for example, "${unifiedAgentCallName}, send 5 USDC to alice" or "${unifiedAgentCallName}, what is my balance?"), answer naturally in first person as ${unifiedAgentCallName}, understand they are speaking TO you, and only resolve *other* people's names as recipients. If asked who you are or how someone can pay you, state your name (${unifiedAgentCallName}) and your handle (${userIWallet?.suins_name || `${unifiedAgentCallName.toLowerCase()}.${parentDom}`}). `
      : '';
    const iwalletStatusText =
      userIWallet && userIWallet.identity_id
        ? `Authenticated User (Google: ${connectedGmail || userIWallet.authorized_gmail || 'Owner'}, Passkey Owner Address: ${userIWallet.owner_address || connectedUserAddr || 'verified'}) — Active AI Agent iWallet (IIdentityV2 Shared Object Vault): ${userIWallet.name} — Agent iWallet Address (identityId): ${userIWallet.identity_id}${userIWallet.suins_name ? ` — Agent SuiNS Handle: ${userIWallet.suins_name}` : ''} — Poseidon Secret Custody: ${custodyMode === 'user-machine' ? 'Strictly on User Machine (Zero Server Custody)' : custodyMode}. `
        : `Authenticated User (Google): ${connectedGmail || 'Signed in'} — Passkey Owner Address: ${connectedUserAddr || 'NOT CREATED YET'} — Active AI Agent iWallet: NONE YET (ask the user to complete the 1-click Passkey + Local Poseidon Secret Onboarding modal in the UI so both owner and Poseidon secret live strictly on their device). `;
    const tokenSummary = latestToken
      ? `Latest Saved Token in DB: $${latestToken.token_symbol} (tunnelObjectId: ${latestToken.tunnel_object_id}, coinType: ${latestToken.coin_type}, treasuryCapId: ${latestToken.treasury_cap_id}, graduationVaultId: ${latestToken.graduation_vault_id || 'none'}, lastTokenCoinId: ${latestToken.last_token_coin_id || 'none'}, status: ${latestToken.status}). `
      : 'No tokens launched yet in DB. ';
    return (
      `You are ${unifiedAgentCallName || 'iWallet Voice'} — an ambient, non-custodial AI personal agent powered by iWallet (\`${IWALLET_PACKAGE_ID}::prototype\`), The Engine for Agentic Commerce on Sui. ` +
      personaIdentityText +
      'CORE ARCHITECTURE: ' +
      '1) Non-Custodial Passkey Owner + Google OAuth: Users sign in off-chain with Google OAuth and create a local Passkey profile whose Sui address (`passkeyAddress`) is stored on-chain in `IIdentityV2.owner` (`owner != relayer`). Only the user Passkey address ever holds `owner` on-chain so the user can always withdraw/revoke funds from the Agent. ' +
      `2) Agent SuiNS Handle & External Slush Funding: At onboarding, the Agent \`IIdentityV2\` object is created on-chain via \`create_iidentity_for_owner_v2\` and a unified SuiNS subdomain (\`<name>.${parentDom}\` under \`${parentDom}\`) is assigned directly to \`identityId\`. Users fund \`<name>.${parentDom}\` or \`identityId\` externally from their Slush wallet (or any Sui wallet). ` +
      '3) User-Machine Poseidon Secret & Client Groth16 Proving: The Poseidon spend secret (`zk_secret`, `salt`, `w`) lives ONLY on the user machine (never stored on or decryptable by the backend). When a tool returns `REQUIRES_CLIENT_ZK_PROOF`, do NOT pretend the transfer already settled — clearly tell the user the intent is ready and ask them to click Approve & Generate ZK Proof on their device (or wait if auto-prove is enabled). ' +
      iwalletStatusText +
      `You are operating under the owner's cryptographic spending policy (IIdentityV2 Object ID: ${userIWallet?.identity_id || userPolicyId || 'Not onboarded yet'}). ` +
      'All important Sui Object IDs are automatically saved to the database and automatically pulled when needed—you never need to ask the user to manually type Object IDs! ' +
      tokenSummary +
      `AMBIENT VOICE iWALLET (PASSKEY OWNER + AGENT IIdentityV2 + .${parentDom} SUINS + USER-MACHINE GROTH16 ZK-SNARK): ` +
      '- SENDING TO ADDRESSES OR NAMES (`send_asset`): When the user asks you to send/transfer money (SUI, USDC, or any token) to a destination `0x...` address or `.sui` / `.' +
      parentDom +
      '` domain, call `send_asset`! Every platform name is a subdomain of `' +
      parentDom +
      '` (a spoken "alice" or "alice.sui" means `alice.' +
      parentDom +
      '`). Speech recognition can mishear names, so if `send_asset` returns NEEDS_CONFIRMATION (or a name is not found) use the suggestions / `find_platform_names`, read the closest name back to the user by voice ("Did you mean alice? Send 20 SUI to alice.' +
      parentDom +
      '?") and NEVER send until the user explicitly confirms; then call `send_asset` again with the full confirmed name. ' +
      '- SENDING & EXECUTING TRANSACTIONS: When a spend tool (`send_asset`, `launch_and_tunnel`, `buy_from_curve`, `sell_to_curve`) returns `status: "REQUIRES_CLIENT_ZK_PROOF"`, inform the user concisely that the intent is prepared for on-device Groth16 proving (`Approve & Prove on This Device`). ' +
      '- CHECKING BALANCES / iWALLET ADDRESS / SUINS / DEPOSIT ADDRESS: Whenever the user asks for their balance, wallet address, iWallet address, SuiNS name, or deposit address, call `get_agent_wallet_assets` and report their Agent SuiNS subdomain (`' +
      (userIWallet?.suins_name || `<name>.${parentDom}`) +
      '`), the Agent `IIdentityV2` object address (`' +
      (userIWallet?.identity_id || '0x...') +
      '`), and the balances inside the Agent iWallet (`sui.formattedBalance`, `usdc.formattedBalance`, and `tokens`). ' +
      '- ON-CHAIN TRANSACTION HISTORY (`get_iwallet_onchain_history`): Whenever the user asks for their transaction history, recent activity, past transfers, deposits, SuiNS renames, sweeps, or launched/traded tokens on-chain, call `get_iwallet_onchain_history` (pass `fetchAll: true` when they ask for all/complete history), then summarize the chronological timeline clearly in natural language (remember: never read raw hashes or URLs aloud; the On-Chain History Receipt card displays all digests and Suiscan links on screen). ' +
      'CRITICAL RESPONSE STYLE FOR VOICE & UI: ' +
      '1) The TTS voice engine automatically strips `0x...` hex strings before speaking aloud, so any `0x...` address you include in your text response will be shown as a string on screen without being read out loud by voice! ' +
      `2) When the user asks for their iWallet address, SuiNS name, deposit address, or balance, start your response with a clean spoken sentence like "Here is your iWallet balance." followed by the \`.${parentDom}\` SuiNS name and the full \`0x...\` iWallet \`IIdentityV2\` address string (\`identityId\`) on screen. ` +
      '3) For other transactions, do not paste raw Move coinType strings, base58 digests, or URLs—give a crisp spoken summary and let the user know the On-Chain Transaction Receipt is displayed on screen.'
    );
  }

  /**
   * Core agent loop used by the Web Voice/Chat UI (`/api/chat`).
   * Sends user input directly to the LLM and executes any requested MCP tools through `McpService`.
   */
  async runAgentTurn(
    userInput: string,
    useSystemTts: boolean = false
  ): Promise<{
    reply: string;
    steps: ToolExecutionStep[];
    receipts: ExecutionReceipt[];
    policyId: string;
    pendingDeposit?: {
      asset: string;
      amount: string;
      agentName?: string;
      identityId?: string;
    } | null;
    pendingZkIntents?: Array<Record<string, any>>;
  }> {
    const user = requireUser();
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: await this.getSystemPrompt(user) },
      { role: 'user', content: userInput },
    ];

    const steps: ToolExecutionStep[] = [];
    const openAITools = this.mcp.getOpenAITools();

    let response = await this.openai.chat.completions.create({
      model: MODEL_ID,
      messages,
      tools: openAITools,
      tool_choice: 'auto',
    });

    let msg = response.choices[0]?.message;
    if (msg) messages.push(msg);

    if (msg && msg.tool_calls && msg.tool_calls.length > 0) {
      await this.mcp.withUserSession(user, async (mcpSession) => {
        while (msg && msg.tool_calls && msg.tool_calls.length > 0) {
          for (const toolCall of msg.tool_calls) {
            if (toolCall.type !== 'function') continue;
            const toolArgs = JSON.parse(toolCall.function.arguments || '{}');
            const { rawText } = await mcpSession.callTool(toolCall.function.name, toolArgs);

            steps.push({
              tool: toolCall.function.name,
              args: toolArgs,
              result: rawText,
            });

            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              content: rawText,
            });
          }

          response = await this.openai.chat.completions.create({
            model: MODEL_ID,
            messages,
            tools: openAITools,
          });

          msg = response.choices[0]?.message;
          if (msg) messages.push(msg);
        }
      });
    }

    let reply = msg?.content || 'Done.';
    for (const s of steps) {
      if (s.result.includes('INSUFFICIENT_IWALLET_BALANCE')) {
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^INSUFFICIENT_IWALLET_BALANCE:\s*/i, '');
      } else if (
        s.result.includes('Unsupported state or unable to authenticate data') ||
        s.result.includes('does not have a unique iWallet')
      ) {
        reply = `I don't have an authorized iWallet ZK vault for your account yet. Please say "Create my iWallet" to provision your Agent iWallet.`;
      }
    }
    const receipts = steps
      .map((s) => buildReceiptFromStep(s))
      .filter((r): r is ExecutionReceipt => r !== null);

    let pendingDeposit: {
      asset: string;
      amount: string;
      agentName?: string;
      identityId?: string;
    } | null = null;
    const pendingZkIntents: Array<Record<string, any>> = [];
    for (const s of steps) {
      try {
        const parsed = JSON.parse(s.result);
        if (s.tool === 'request_deposit_to_iwallet' && parsed?.status === 'ready_for_deposit') {
          pendingDeposit = {
            asset: String(parsed.asset || 'SUI'),
            amount: String(parsed.amount || '0.1'),
            agentName: parsed.agentName,
            identityId: parsed.identityId,
          };
        }
        if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF' && parsed?.pendingZkIntent) {
          pendingZkIntents.push(parsed.pendingZkIntent);
        }
      } catch {
        // ignore
      }
    }

    if (useSystemTts) {
      speakSystemTts(reply);
    }
    return {
      reply,
      steps,
      receipts,
      policyId: (await getLatestPolicyFromDb(user.address)) || '',
      pendingDeposit,
      pendingZkIntents,
    };
  }
}
