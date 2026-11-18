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
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export interface PendingConfirmationState {
  handle: string;
  domain: string;
  spelledLetters: string;
  spelledSpeech: string;
  targetAddress: string;
  asset: string;
  amount: string;
  exactMatch: boolean;
}

/**
 * Classifies short confirmation/cancellation replies so "yes" / "no" deterministically
 * resolve an active spelled-out transfer preview without relying on LLM guesswork.
 */
export function extractConfirmationIntent(
  rawInput: string,
  pendingDomain?: string
): 'confirm' | 'cancel' | 'other' {
  const raw = (rawInput || '').trim().replace(/\s+/g, ' ');
  if (!raw) return 'other';
  if (
    /^(?:yes|yeah|yep|yup|ya|sure|ok|okay|confirm|confirmed|correct|approved?|go ahead|proceed|send it|do it|yes please|yes send(?: it)?|yes confirm(?:ed)?)[.!?\s]*$/i.test(
      raw
    )
  ) {
    return 'confirm';
  }
  if (pendingDomain) {
    const cleanDomain = pendingDomain.trim().toLowerCase();
    const label = cleanDomain.split('.')[0] || '';
    const lower = raw.toLowerCase();
    if (
      /^(?:yes|confirm|confirmed)[,\s:]+/i.test(raw) &&
      (lower.includes(cleanDomain) || (label && lower.includes(`@${label}`)))
    ) {
      return 'confirm';
    }
  }
  if (
    /^(?:no|nope|nah|cancel|cancelled|stop|abort|never\s*mind|don'?t send)[.!?\s]*$/i.test(raw)
  ) {
    return 'cancel';
  }
  return 'other';
}

/**
 * AgentService (`src/agent/agent.service.ts`).
 * Owns the OpenRouter/OpenAI LLM loop and delegates all tool discovery and tool execution
 * to `McpService` (`src/mcp/`), where the set of tools is registered in `src/mcp/tools.ts`.
 */
@Injectable()
export class AgentService {
  private readonly openai = new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY });
  private readonly pendingConfirmationsByUser = new Map<
    string,
    PendingConfirmationState & { expiresAt: number }
  >();

  constructor(private readonly mcp: McpService) {}

  private getUserConfirmationKey(user: AuthUser): string {
    return (user.address || user.sub || user.gmail || '').trim().toLowerCase();
  }

  private getServerPendingConfirmation(user: AuthUser): PendingConfirmationState | null {
    const key = this.getUserConfirmationKey(user);
    if (!key) return null;
    const entry = this.pendingConfirmationsByUser.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.pendingConfirmationsByUser.delete(key);
      return null;
    }
    return entry;
  }

  private setServerPendingConfirmation(
    user: AuthUser,
    pending: PendingConfirmationState | null
  ): void {
    const key = this.getUserConfirmationKey(user);
    if (!key) return;
    if (!pending) {
      this.pendingConfirmationsByUser.delete(key);
      return;
    }
    this.pendingConfirmationsByUser.set(key, {
      ...pending,
      expiresAt: Date.now() + CONFIRMATION_TTL_MS,
    });
  }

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
      '- SENDING TO `@username` / PLATFORM NAMES OR ADDRESSES (`send_asset`): Platform transfers use `@username` handles that map strictly on-chain to `<username>.' +
      parentDom +
      '` (so `"david"` or `"@david"` resolves on-chain to `david.' +
      parentDom +
      '`). Whenever the user asks to send/transfer funds to a name, `@username`, `.sui` / `.' +
      parentDom +
      '` domain, or `0x...` address, call `send_asset` immediately! For any named recipient on the initial request, pass `confirmed: false` so `send_asset` resolves on-chain and returns a precision preview (`NEEDS_CONFIRMATION`). NEVER call `find_platform_names` before calling `send_asset` unless the user explicitly asks to list platform users (`@` directory). When `send_asset` returns `NEEDS_CONFIRMATION`, ALWAYS **spell out the username letter-by-letter** (`spelledLetters`, e.g., `D-A-V-I-D`) together with `@handle` and the full domain (`david.' +
      parentDom +
      '`), amount, and asset—for example: "Did you mean D-A-V-I-D (@david — david.' +
      parentDom +
      ')? Reply yes to send 30 SUI to david.' +
      parentDom +
      '." Wait for explicit confirmation ("yes", "confirm", "correct", etc.); as soon as the user confirms in the next message, immediately call `send_asset` again with the confirmed `.' +
      parentDom +
      '` domain, the exact same asset & amount, and `confirmed: true`. ' +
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

  private async finalizeTurnResponse(params: {
    user: AuthUser;
    steps: ToolExecutionStep[];
    initialReply: string;
    useSystemTts: boolean;
  }) {
    const { user, steps, useSystemTts } = params;
    let reply = params.initialReply || 'Done.';

    for (const s of steps) {
      if (s.result.includes('INSUFFICIENT_IWALLET_BALANCE')) {
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^INSUFFICIENT_IWALLET_BALANCE:\s*/i, '');
      } else if (s.result.includes('EXCEEDS_POLICY_BUDGET')) {
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^EXCEEDS_POLICY_BUDGET:\s*/i, '');
      } else if (
        s.result.includes('Unsupported state or unable to authenticate data') ||
        s.result.includes('does not have a unique iWallet')
      ) {
        reply = `I don't have an authorized iWallet ZK vault for your account yet. Please say "Create my iWallet" to provision your Agent iWallet.`;
      } else if (
        /^MCP error -\d+:/i.test(s.result) ||
        /MCP session subprocess exited prematurely/i.test(s.result)
      ) {
        reply =
          'I hit an internal tool session error while checking your iWallet. Please refresh the page or ensure your Passkey onboarding is active and try again.';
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
    let pendingConfirmation: PendingConfirmationState | null = null;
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
        if (parsed?.status === 'NEEDS_CONFIRMATION' && parsed?.domain) {
          pendingConfirmation = {
            handle: String(parsed.handle || ''),
            domain: String(parsed.domain || ''),
            spelledLetters: String(parsed.spelledLetters || ''),
            spelledSpeech: String(parsed.spelledSpeech || ''),
            targetAddress: String(parsed.targetAddress || ''),
            asset: String(parsed.asset || s.args?.asset || 'SUI'),
            amount:
              parsed.amount !== undefined
                ? String(parsed.amount)
                : s.args?.amount !== undefined
                ? String(s.args.amount)
                : '',
            exactMatch: Boolean(parsed.exactMatch),
          };
        }
        if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF' && parsed?.pendingZkIntent) {
          pendingZkIntents.push(parsed.pendingZkIntent);
        }
      } catch {
        // ignore
      }
    }

    if (pendingZkIntents.length > 0 || receipts.some((r) => r.type === 'TRANSFER')) {
      pendingConfirmation = null;
    }
    this.setServerPendingConfirmation(user, pendingConfirmation);

    if (useSystemTts) {
      speakSystemTts(reply);
    }
    return {
      reply,
      steps,
      receipts,
      policyId: (await getLatestPolicyFromDb(user.address).catch(() => '')) || '',
      pendingDeposit,
      pendingConfirmation,
      pendingZkIntents,
    };
  }

  /**
   * Core agent loop used by the Web Voice/Chat UI (`/api/chat`).
   * Handles deterministic pending transfer confirmations ("yes" / "no") and otherwise
   * runs the OpenRouter/OpenAI LLM loop through `McpService`.
   */
  async runAgentTurn(
    userInput: string,
    useSystemTts: boolean = false,
    options?: {
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      pendingConfirmation?: {
        handle?: string;
        domain?: string;
        spelledLetters?: string;
        spelledSpeech?: string;
        targetAddress?: string;
        asset?: string;
        amount?: string;
        exactMatch?: boolean;
      } | null;
    }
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
    pendingConfirmation?: PendingConfirmationState | null;
    pendingZkIntents?: Array<Record<string, any>>;
  }> {
    const user = requireUser();

    const serverPending = this.getServerPendingConfirmation(user);
    const reqPending =
      options?.pendingConfirmation && options.pendingConfirmation.domain
        ? {
            handle: String(options.pendingConfirmation.handle || ''),
            domain: String(options.pendingConfirmation.domain),
            spelledLetters: String(options.pendingConfirmation.spelledLetters || ''),
            spelledSpeech: String(options.pendingConfirmation.spelledSpeech || ''),
            targetAddress: String(options.pendingConfirmation.targetAddress || ''),
            asset: String(options.pendingConfirmation.asset || 'SUI'),
            amount: String(options.pendingConfirmation.amount || ''),
            exactMatch: Boolean(options.pendingConfirmation.exactMatch),
          }
        : null;
    const activePending = reqPending || serverPending;
    const confirmIntent = activePending
      ? extractConfirmationIntent(userInput, activePending.domain)
      : 'other';

    if (activePending && confirmIntent === 'cancel') {
      this.setServerPendingConfirmation(user, null);
      const cancelReply = 'Transfer cancelled. Who would you like to send to instead?';
      if (useSystemTts) speakSystemTts(cancelReply);
      return {
        reply: cancelReply,
        steps: [],
        receipts: [],
        policyId: (await getLatestPolicyFromDb(user.address).catch(() => '')) || '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
      };
    }

    if (activePending && confirmIntent === 'confirm') {
      this.setServerPendingConfirmation(user, null);
      const sendArgs: Record<string, any> = {
        recipientAddress: activePending.domain,
        asset: activePending.asset || 'SUI',
        ...(activePending.amount ? { amount: activePending.amount } : {}),
        confirmed: true,
      };
      const steps: ToolExecutionStep[] = [];
      let rawText = '';
      await this.mcp.withUserSession(user, async (mcpSession) => {
        const res = await mcpSession.callTool('send_asset', sendArgs);
        rawText = res.rawText;
        steps.push({
          tool: 'send_asset',
          args: sendArgs,
          result: rawText,
        });
      });

      let initialReply = `Confirmed ${activePending.handle || activePending.domain} (${activePending.domain}).`;
      try {
        const parsed = JSON.parse(rawText);
        if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          initialReply = `Confirmed ${activePending.spelledLetters ? `${activePending.spelledLetters} — ` : ''}${activePending.domain}. Prepared ${activePending.amount ? `${activePending.amount} ` : ''}${activePending.asset || 'SUI'} for on-device Groth16 proving. Click Approve & Generate ZK Proof on your device.`;
        } else if (parsed?.digest) {
          initialReply = `Sent ${parsed.amountFormatted || `${activePending.amount} ${activePending.asset}`} to ${activePending.domain}.`;
        } else if (parsed?.status === 'NEEDS_CONFIRMATION' && parsed?.instruction) {
          initialReply = String(parsed.instruction);
        } else if (rawText.startsWith('Error')) {
          initialReply = rawText.replace(/^Error[^:]*:\s*/i, '');
        }
      } catch {
        if (rawText) initialReply = rawText;
      }

      return this.finalizeTurnResponse({
        user,
        steps,
        initialReply,
        useSystemTts,
      });
    }

    // Any new non-confirmation message clears stale pending state before starting the turn
    if (serverPending && confirmIntent === 'other') {
      this.setServerPendingConfirmation(user, null);
    }

    const sanitizedHistory: OpenAI.Chat.ChatCompletionMessageParam[] = (options?.history || [])
      .filter(
        (m) =>
          m &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string' &&
          m.content.trim().length > 0
      )
      .slice(-10)
      .map((m) => ({
        role: m.role,
        content: m.content.trim().slice(0, 2000),
      }));

    const pendingConfirmNote =
      activePending && activePending.domain
        ? `\nACTIVE TRANSFER CONFIRMATION PREVIEW: You previously asked the user to confirm sending ${
            activePending.amount || ''
          } ${activePending.asset || 'SUI'} to ${activePending.domain} (${
            activePending.spelledLetters || activePending.handle || activePending.domain
          }). ` +
          `If the user confirms, immediately call \`send_asset\` with recipientAddress="${activePending.domain}", asset="${
            activePending.asset || 'SUI'
          }", ${activePending.amount ? `amount=${JSON.stringify(activePending.amount)}, ` : ''}confirmed=true.`
        : '';

    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: (await this.getSystemPrompt(user)) + pendingConfirmNote },
      ...sanitizedHistory,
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
            const { rawText, isError } = await mcpSession.callTool(
              toolCall.function.name,
              toolArgs
            );

            steps.push({
              tool: toolCall.function.name,
              args: toolArgs,
              result: rawText,
            });

            const toolContent =
              isError &&
              (/^MCP error -\d+:/i.test(rawText) ||
                /MCP session subprocess exited prematurely/i.test(rawText))
                ? `${rawText}\nDo NOT say "One moment, please" or pretend to keep investigating. Report clearly that an internal tool session error occurred.`
                : rawText;

            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              content: toolContent,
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

    return this.finalizeTurnResponse({
      user,
      steps,
      initialReply: msg?.content || 'Done.',
      useSystemTts,
    });
  }
}
