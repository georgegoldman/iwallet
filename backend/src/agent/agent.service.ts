import { Injectable, Optional } from '@nestjs/common';
import OpenAI from 'openai';
import { IWALLET_PACKAGE_ID, findIWalletAgentStrict } from '../index.js';
import { PLATFORM_SUINS_PARENT_DOMAIN, getAgentCustodyMode } from '../iwallet_zk.js';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import { getLatestLaunchedToken, getLatestPolicyFromDb } from '../db.js';
import { getUserAgentVoiceIdentity } from '../user_data.js';
import { McpService } from '../mcp/mcp.service.js';
import { MemoryService } from '../memory/memory.service.js';
import {
  buildReceiptFromStep,
  truncateHexAddressesInText,
  type ExecutionReceipt,
  type ToolExecutionStep,
} from './receipts.js';
import { speakSystemTts } from './speech.js';

const MODEL_ID = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

function createOpenAIClient(): OpenAI {
  const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  const explicitBase = (process.env.OPENAI_BASE_URL || '').trim();
  const baseURL = explicitBase
    ? explicitBase
    : !process.env.OPENAI_API_KEY && apiKey.startsWith('sk-or-')
      ? 'https://openrouter.ai/api/v1'
      : undefined;
  return new OpenAI({
    apiKey: apiKey || 'missing-openai-key',
    ...(baseURL ? { baseURL } : {}),
  });
}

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

export interface ActiveHistoryRowContextItem {
  rowNumber: number;
  digest: string;
  category?: string;
  title: string;
  subtitle?: string;
  amountFormatted?: string | null;
  timestamp?: string | null;
  counterpartyHandle?: string | null;
  spokenDetail?: string;
}

export interface ActiveHistoryContextPayload {
  identityId?: string;
  handle?: string | null;
  suinsName?: string | null;
  isSelf?: boolean;
  selectedRowNumber?: number | null;
  rows: ActiveHistoryRowContextItem[];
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
  private readonly openai = createOpenAIClient();
  private readonly pendingConfirmationsByUser = new Map<
    string,
    PendingConfirmationState & { expiresAt: number }
  >();

  constructor(
    private readonly mcp: McpService,
    @Optional() private readonly memory?: MemoryService
  ) {}

  async buildLiveVoicePersonaContext(user: AuthUser): Promise<{
    callName: string;
    pronunciation: string;
    suinsName: string | null;
    identityId: string | null;
    systemInstruction: string;
  }> {
    const connectedUserAddr = user.address;
    const connectedGmail = user.gmail;
    const userIWallet = await findIWalletAgentStrict(
      connectedUserAddr || user.agentId || connectedGmail
    ).catch(() => null);
    const parentDom = PLATFORM_SUINS_PARENT_DOMAIN;
    const voiceIdentity = await getUserAgentVoiceIdentity(
      userIWallet?.identity_id || connectedUserAddr || undefined,
      connectedGmail || userIWallet?.authorized_gmail || undefined
    ).catch(() => ({ callName: '', pronunciation: '' }));
    const labelFromSuins = userIWallet?.suins_name ? userIWallet.suins_name.split('.')[0] : '';
    const callName = voiceIdentity.callName || labelFromSuins || 'iWallet Voice';
    const pronunciation = voiceIdentity.pronunciation || callName;
    const suinsName =
      userIWallet?.suins_name ||
      (callName !== 'iWallet Voice' ? `${callName.toLowerCase()}.${parentDom}` : null);
    const identityId = userIWallet?.identity_id || user.agentId || null;
    const recalledMemory = this.memory
      ? await this.memory.recallForTurn(user, 'user contacts preferences rules').catch(() => ({ promptBlock: '' }))
      : { promptBlock: '' };

    const systemInstruction =
      `You are ${callName}${pronunciation && pronunciation.toLowerCase() !== callName.toLowerCase() ? ` (pronounced "${pronunciation}")` : ''}, ` +
      `the user's live real-time conversational voice companion for iWallet on Sui${suinsName ? ` (handle: ${suinsName})` : ''}. ` +
      `Speak warmly, fluidly, and naturally like a real human friend and financial co-pilot—engage in natural multi-turn back-and-forth conversation, keep spoken answers concise (1 to 2 short sentences), and stay attentive for follow-up questions without ever sounding scripted or robotic. ` +
      `STRICT ENGLISH-ONLY RULE: Always listen, interpret, transcribe, call tools, and speak strictly in English (en-US). Never switch to or output any non-English language even if ambient noise or accents sound like another language. ` +
      `CRITICAL ARCHITECTURE RULE (CONVERSATIONAL GEMINI LIVE VOICE + OPENAI TOOL BRAIN): ` +
      `1) Engage directly and naturally in everyday conversation, greetings, ideas, and follow-up questions. Whenever the user asks to perform ANY wallet action, check balances or deposit handles, send/transfer SUI/USDC/tokens, confirm ("yes"/"okay") or cancel ("no") a pending transfer, ask about past transactions, launch/buy/sell/close meme coin curves, stage coins, or save/recall/forget personal facts or contacts (even casual mentions like "@david is my brother"), IMMEDIATELY call \`execute_iwallet_action\` with their exact English intent! Never guess balances or on-chain results without calling \`execute_iwallet_action\`. ` +
      `2) NEVER read out 0x hex addresses, transaction digests, or URLs aloud! On balance checks, simply state their balances and .iwallet.sui handle warmly in 1-2 short sentences. When \`execute_iwallet_action\` returns \`spokenReply\`, convey that outcome naturally in your own warm conversational English voice.` +
      (recalledMemory.promptBlock ? `\n${recalledMemory.promptBlock}` : '');

    return {
      callName,
      pronunciation,
      suinsName,
      identityId,
      systemInstruction,
    };
  }

  ingestLiveVoiceTurn(user: AuthUser, userText: string, assistantText: string): void {
    if (!this.memory) return;
    const u = (userText || '').trim();
    const a = (assistantText || '').trim();
    if (!u || !a) return;
    this.memory.ingestCompletedTurn({
      user,
      userInput: u,
      assistantReply: a,
      steps: [],
    });
  }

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

  private async getSystemPrompt(user: AuthUser, memoryPromptBlock: string = '') {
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
    const custodySummary =
      custodyMode === 'agent-seal'
        ? 'Autonomous Mysten Seal MCP (Groth16 proofs execute under the hood within Passkey guardrails)'
        : custodyMode === 'user-machine'
        ? 'User Machine Device Proving (Zero Server Custody)'
        : custodyMode;
    const iwalletStatusText =
      userIWallet && userIWallet.identity_id
        ? `Authenticated User (Google: ${connectedGmail || userIWallet.authorized_gmail || 'Owner'}, Passkey Owner Address: ${userIWallet.owner_address || connectedUserAddr || 'verified'}) — Active AI Agent iWallet (IIdentityV2 Shared Object Vault): ${userIWallet.name} — Agent iWallet Address (identityId): ${userIWallet.identity_id}${userIWallet.suins_name ? ` — Agent SuiNS Handle: ${userIWallet.suins_name}` : ''} — Execution Custody: ${custodySummary}. `
        : `Authenticated User (Google): ${connectedGmail || 'Signed in'} — Passkey Owner Address: ${connectedUserAddr || 'NOT CREATED YET'} — Active AI Agent iWallet: NONE YET (ask the user to complete the 1-click Passkey + Onboarding modal in the UI so their Passkey owns IIdentityV2 guardrails). `;
    const tokenSummary = latestToken
      ? `Latest Saved Token in DB: $${latestToken.token_symbol} (tunnelObjectId: ${latestToken.tunnel_object_id}, coinType: ${latestToken.coin_type}, treasuryCapId: ${latestToken.treasury_cap_id}, graduationVaultId: ${latestToken.graduation_vault_id || 'none'}, lastTokenCoinId: ${latestToken.last_token_coin_id || 'none'}, status: ${latestToken.status}). `
      : 'No tokens launched yet in DB. ';
    return (
      `You are ${unifiedAgentCallName || 'iWallet Voice'} — an ambient, autonomous AI personal agent powered by iWallet (\`${IWALLET_PACKAGE_ID}::prototype\`), The Engine for Agentic Commerce on Sui. ` +
      personaIdentityText +
      'CORE ARCHITECTURE: ' +
      '1) Guardrail-Only Passkey Ownership + Google OAuth: Users sign in off-chain with Google OAuth and bind a WebAuthn Passkey (`passkeyAddress`) as `IIdentityV2.owner`. Only the human Passkey authorizes guardrails (spending limits per coin, recipient allowlists, policy revocation, vault sweeps). ' +
      `2) Agent SuiNS Handle & External Slush Funding: At onboarding, the Agent \`IIdentityV2\` object is created on-chain via \`create_iidentity_for_owner_v2\` and a unified SuiNS subdomain (\`<name>.${parentDom}\` under \`${parentDom}\`) is assigned directly to \`identityId\`. Users fund \`<name>.${parentDom}\` or \`identityId\` externally from their Slush wallet (or any Sui wallet). ` +
      (custodyMode === 'agent-seal'
        ? '3) Autonomous Mysten Seal MCP Execution: The Poseidon spend credential is encrypted via Mysten Seal (`zk_vault::seal_approve`). You compute Groth16 ZK proofs and settle transactions AUTONOMOUSLY inside MCP tools within the owner Passkey guardrails—zero extra approval click needed from the user! '
        : '3) User-Machine Poseidon Proving Fallback: If a spend tool returns `REQUIRES_CLIENT_ZK_PROOF`, do NOT claim the transfer already settled—inform the user that browser auto-proving will sign or ask them to enable Autonomous Mysten Seal MCP in Profile. ') +
      iwalletStatusText +
      `You are operating under the owner's cryptographic spending guardrails (IIdentityV2 Object ID: ${userIWallet?.identity_id || userPolicyId || 'Not onboarded yet'}). ` +
      'All important Sui Object IDs are automatically saved to the database and automatically pulled when needed—you never need to ask the user to manually type Object IDs! ' +
      tokenSummary +
      `AMBIENT VOICE iWALLET (PASSKEY GUARDRAILS + AUTONOMOUS AGENT IIdentityV2 + .${parentDom} SUINS + GROTH16 ZK-SNARK): ` +
      '- SENDING TO `@username` / PLATFORM NAMES OR ADDRESSES (`send_asset`): Platform transfers use `@username` handles that map strictly on-chain to `<username>.' +
      parentDom +
      '` (so `"david"` or `"@david"` resolves on-chain to `david.' +
      parentDom +
      '`). Whenever the user asks to send/transfer funds to a name, `@username`, `.sui` / `.' +
      parentDom +
      '` domain, or `0x...` address, call `send_asset` immediately! `send_asset` automatically checks on-chain whether `<username>.' +
      parentDom +
      '` exists BEFORE preparing any transaction or ZK proof: if `<username>.' +
      parentDom +
      '` does NOT exist (`SUBDOMAIN_NOT_FOUND`), STOP immediately and tell the user clearly that `@<username>` (`<username>.' +
      parentDom +
      '`) is not registered on iWallet yet (never attempt to fall back to an external `.sui` domain). Exact on-chain matches and `0x...` addresses execute autonomously right away within the Passkey guardrails with NO extra confirmation needed. Only when `send_asset` returns `NEEDS_CONFIRMATION` (meaning the name had a typo/fuzzy match), **spell out the suggested username letter-by-letter** (`spelledLetters`, e.g., `D-A-V-I-D`) together with `@handle` and domain and wait for confirmation ("yes"). NEVER call `find_platform_names` before calling `send_asset` unless the user explicitly asks to list platform users (`@` directory). ' +
      '- SENDING & EXECUTING TRANSACTIONS: In autonomous Seal mode, `send_asset`, `launch_and_tunnel`, `buy_from_curve`, and `sell_to_curve` complete end-to-end and return transaction digests immediately. If a legacy `user-machine` vault returns `status: "REQUIRES_CLIENT_ZK_PROOF"`, inform the user concisely that auto-proving / Seal delegation is triggered. ' +
      '- CHECKING BALANCES / SUINS / DEPOSIT HANDLE (`get_agent_wallet_assets`): Whenever the user asks for their balance, call `get_agent_wallet_assets` and reply concisely in plain conversational text (1-2 short sentences) stating their balances (`sui.formattedBalance`, `usdc.formattedBalance`, and any held `tokens`) and their `' +
      (userIWallet?.suins_name || `<name>.${parentDom}`) +
      '` handle—SKIP raw `0x...` address strings on balance checks (no receipt card is needed)! Only if the user explicitly asks for their `0x` vault address, show it in truncated `0x1234…abcd` form alongside their `.' +
      parentDom +
      '` handle (users can copy full addresses anytime in Profile). ' +
      '- ON-CHAIN ACTIVITY QUESTIONS (`get_iwallet_onchain_history`): If the user asks about recent transactions or transfers in chat/voice, call `get_iwallet_onchain_history` and give a concise, conversational summary directly in chat (mentioning human amounts and `@username` handles, skipping raw hex hashes or digests). ' +
      '- PERSONAL AGENT -> USER DUAL MEMORY (`remember_user_fact`, `recall_agent_memory`, `list_user_facts`, `forget_user_memory`): You have a dedicated private memory layer (SQL exact facts + pgvector semantic understanding) glued strictly to THIS user and THIS agent. Honor any KNOWN EXACT USER FACTS and RELEVANT CONTEXTUAL UNDERSTANDING injected below (for example, if `contact:brother = @david` and the user says "send 1 SUI to my brother", resolve `@david` immediately via `send_asset`). Whenever the user tells you ANY personal fact, contact alias (e.g. "@david is my brother"), preference, trading rule, or goal — even casually without saying the word "remember" — call `remember_user_fact` immediately (always passing a full `semanticContext` sentence too so BOTH SQL `agent_user_facts` and `pgvector` `agent_semantic_memories` are logged right away with a receipt!). When they ask what you remember or refer to older context not shown below, call `recall_agent_memory` or `list_user_facts`; when they ask you to forget something, call `forget_user_memory`. ' +
      'CRITICAL RESPONSE STYLE FOR VOICE & UI: ' +
      '1) NEVER output full 66-character `0x...` hex addresses, raw Move coinType strings, base58 digests, or URLs in your text reply! Always skip `0x...` strings on balance checks, and if an address is explicitly requested, truncate it (`0x6592…c12e`). ' +
      `2) When the user asks for their balance, reply directly in natural text (e.g. "You have 15.00 SUI and 0.00 USDC in ${userIWallet?.suins_name || `your .${parentDom} iWallet`}."). ` +
      '3) For on-chain transactions (transfers, launches, curve trades), give a crisp spoken summary and let the user know the On-Chain Transaction Receipt is displayed on screen.' +
      memoryPromptBlock
    );
  }

  private async finalizeTurnResponse(params: {
    user: AuthUser;
    userInput?: string;
    steps: ToolExecutionStep[];
    initialReply: string;
    useSystemTts: boolean;
  }) {
    const { user, steps, useSystemTts } = params;
    let reply = params.initialReply || 'Done.';

    // Extract optional [SELECT_HISTORY_ROW: <n>] marker emitted when inspecting a row from activeHistoryContext
    let selectedHistoryRow: number | null = null;
    const rowTagMatch = reply.match(/\[SELECT_HISTORY_ROW:\s*#?(\d+)\s*\]/i);
    if (rowTagMatch) {
      const parsedRow = Number(rowTagMatch[1]);
      if (Number.isFinite(parsedRow) && parsedRow >= 1) {
        selectedHistoryRow = parsedRow;
      }
      reply = reply.replace(/\[SELECT_HISTORY_ROW:\s*#?\d+\s*\]/gi, '').trim();
    }

    let blockedUnregisteredSubdomain = false;
    for (const s of steps) {
      if (
        s.result.includes('SUBDOMAIN_NOT_FOUND') ||
        s.result.includes('is not registered on-chain on iWallet yet')
      ) {
        blockedUnregisteredSubdomain = true;
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^SUBDOMAIN_NOT_FOUND:\s*/i, '');
      } else if (s.result.includes('INSUFFICIENT_IWALLET_BALANCE')) {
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

    if (blockedUnregisteredSubdomain) {
      pendingZkIntents.length = 0;
      pendingConfirmation = null;
    } else if (pendingZkIntents.length > 0 || receipts.some((r) => r.type === 'TRANSFER')) {
      pendingConfirmation = null;
    }
    this.setServerPendingConfirmation(user, pendingConfirmation);

    reply = truncateHexAddressesInText(reply);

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
      selectedHistoryRow,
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
      activeHistoryContext?: ActiveHistoryContextPayload | null;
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
    historyPanel?: Record<string, any> | null;
    selectedHistoryRow?: number | null;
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

    const activeHistoryCtx = options?.activeHistoryContext;
    const activeHistoryNote =
      activeHistoryCtx && Array.isArray(activeHistoryCtx.rows) && activeHistoryCtx.rows.length > 0
        ? `\nACTIVE SCROLLABLE HISTORY PANEL OPEN ON SCREEN (${
            activeHistoryCtx.handle || activeHistoryCtx.suinsName || activeHistoryCtx.identityId || 'User History'
          }${activeHistoryCtx.selectedRowNumber ? ` • Currently viewing Row #${activeHistoryCtx.selectedRowNumber}` : ''}):\n` +
          activeHistoryCtx.rows
            .slice(0, 40)
            .map(
              (r) =>
                `#${r.rowNumber}: ${r.title}${r.amountFormatted ? ` (${r.amountFormatted})` : ''}${
                  r.timestamp ? ` [${r.timestamp}]` : ''
                }${r.subtitle ? ` — ${r.subtitle}` : ''}`
            )
            .join('\n') +
          `\nIf the user asks to open, view, inspect, or explain a specific row from this open History Panel (by description, @username, token, or row number), prefix your reply with \`[SELECT_HISTORY_ROW: <rowNumber>]\` and give a concise 1-2 sentence spoken summary of ONLY that row's details (never read raw hex hashes or digests).`
        : '';

    const recalledMemory = this.memory
      ? await this.memory.recallForTurn(user, userInput).catch(() => ({ promptBlock: '' }))
      : { promptBlock: '' };

    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      {
        role: 'system',
        content:
          (await this.getSystemPrompt(user, recalledMemory.promptBlock)) +
          pendingConfirmNote +
          activeHistoryNote,
      },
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

            let toolContent =
              isError &&
              (/^MCP error -\d+:/i.test(rawText) ||
                /MCP session subprocess exited prematurely/i.test(rawText))
                ? `${rawText}\nDo NOT say "One moment, please" or pretend to keep investigating. Report clearly that an internal tool session error occurred.`
                : rawText;

            if (!isError && toolCall.function.name === 'get_iwallet_onchain_history') {
              try {
                const parsedHist = JSON.parse(rawText);
                if (parsedHist && Array.isArray(parsedHist.transactions)) {
                  toolContent = JSON.stringify({
                    identityId: parsedHist.identityId,
                    isSelf: parsedHist.isSelf,
                    handle: parsedHist.handle,
                    suinsName: parsedHist.suinsName,
                    returnedCount: parsedHist.transactions.length,
                    hasMoreOnChain: parsedHist.hasMoreOnChain,
                    previewRows: parsedHist.transactions.slice(0, 20).map((t: any) => ({
                      rowNumber: t.rowNumber,
                      title: t.title,
                      amountFormatted: t.amountFormatted,
                      timestamp: t.timestamp,
                      spokenDetail: t.spokenDetail,
                    })),
                    voiceInstruction:
                      'All rows are now displayed in the interactive scrollable History Panel on screen. Unless the user asked about one specific single row, reply with ONLY ONE short confirmation sentence and DO NOT read out or list individual rows.',
                  });
                }
              } catch {
                // fallback to rawText
              }
            }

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

    const finalized = await this.finalizeTurnResponse({
      user,
      userInput,
      steps,
      initialReply: msg?.content || 'Done.',
      useSystemTts,
    });

    // Non-blocking background extraction into this Agent -> User SQL fact & pgvector store
    this.memory?.ingestCompletedTurn({
      user,
      userInput,
      assistantReply: finalized.reply,
      steps,
    });

    return finalized;
  }
}
