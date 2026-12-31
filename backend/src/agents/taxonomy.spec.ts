import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { MCP_TOOLS, MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import { REGISTERED_AGENT_IDS, type AgentId } from '../mcp/tools/types.js';
import {
  ALLOWED_TOOLS_BY_AGENT,
  OWNER_BY_TOOL,
  READ_GRANTS,
  RISK_BY_TOOL,
  TOOLS_BY_AGENT,
  VENUES,
  OutOfScopeToolError,
  allCapabilityCards,
  assertTaxonomyIntegrity,
  assertToolAllowed,
  deriveDomainCanonicalTools,
  findSupportingVenues,
  getSpecialistVisibleTools,
} from './taxonomy.js';
import {
  ALLOWED_BRIDGE_ASSETS,
  WalletRoutePlanner,
} from './wallet/route-planner.js';
import type { VenueDescriptor, VenueQuote, VenueSwapResult } from './venues/types.js';
import { selectScopedToolsForSpecialist } from '../agent/context-engine.js';

function buildFullOpenAITools() {
  return MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));
}

describe('Phase 0 — Agent Tool Taxonomy (single source of truth)', () => {
  it('assigns every registered MCP tool to exactly one agent with valid risk and passes boot integrity', () => {
    assert.equal(MCP_TOOLS.length, 148, `Expected 148 registered MCP tools, got ${MCP_TOOLS.length}`);
    assert.doesNotThrow(() => assertTaxonomyIntegrity(MCP_TOOLS));

    // Every registered tool appears in OWNER_BY_TOOL and in exactly one TOOLS_BY_AGENT bucket
    let totalOwned = 0;
    for (const agentId of REGISTERED_AGENT_IDS) {
      totalOwned += TOOLS_BY_AGENT[agentId].length;
    }
    assert.equal(totalOwned, MCP_TOOLS.length);
    assert.equal(OWNER_BY_TOOL.size, MCP_TOOLS.length);

    for (const tool of MCP_TOOLS) {
      assert.equal(OWNER_BY_TOOL.get(tool.name), tool.agent);
      assert.equal(RISK_BY_TOOL.get(tool.name), tool.risk);
      const owners = REGISTERED_AGENT_IDS.filter((id) => TOOLS_BY_AGENT[id].includes(tool.name));
      assert.deepEqual(owners, [tool.agent], `Tool ${tool.name} must have exactly one owner`);
    }

    // No stray names in OWNER_BY_TOOL
    for (const name of OWNER_BY_TOOL.keys()) {
      assert.ok(MCP_TOOLS_BY_NAME.has(name), `Stray tool ${name} in OWNER_BY_TOOL`);
    }

    // Capability cards generated for all registered agents
    const cards = allCapabilityCards();
    assert.equal(cards.length, REGISTERED_AGENT_IDS.length);
    const walletCard = cards.find((c) => c.id === 'wallet');
    assert.ok(walletCard?.compoundCapabilities?.includes('swap'));
    assert.equal(walletCard?.movesFunds, true);
    const marketCard = cards.find((c) => c.id === 'market');
    assert.equal(marketCard?.movesFunds, false);
    const nftCard = cards.find((c) => c.id === 'nft');
    assert.equal(nftCard?.movesFunds, true);
    assert.ok(nftCard?.capabilities.includes('list_nft_templates'));
    assert.ok(nftCard?.capabilities.includes('browse_nft_art_styles'));
    assert.ok(nftCard?.capabilities.includes('preview_nft_contract'));
    assert.ok(nftCard?.capabilities.includes('launch_nft_collection'));
    assert.ok(nftCard?.capabilities.includes('execute_nft_action'));
    assert.ok(nftCard?.capabilities.includes('lock_or_place_nft_in_kiosk'));
    assert.ok(nftCard?.capabilities.includes('manipulate_nft'));
    assert.ok(nftCard?.capabilities.includes('list_nft_in_kiosk'));
    assert.ok(nftCard?.capabilities.includes('purchase_kiosk_nft'));

    const perpsCard = cards.find((c) => c.id === 'perps');
    assert.equal(perpsCard?.movesFunds, true);
    assert.ok(perpsCard?.capabilities.includes('open_perp_position'));

    const yieldCard = cards.find((c) => c.id === 'yield');
    assert.equal(yieldCard?.movesFunds, true);
    assert.ok(yieldCard?.capabilities.includes('stake_lst'));
    assert.ok(yieldCard?.capabilities.includes('get_autopilot_status'));
    assert.ok(yieldCard?.capabilities.includes('start_autopilot_session'));
    assert.ok(yieldCard?.capabilities.includes('pause_autopilot_to_yield'));
    assert.ok(yieldCard?.capabilities.includes('recall_autopilot_session'));

    const predictionCard = cards.find((c) => c.id === 'prediction');
    assert.equal(predictionCard?.movesFunds, true);
    assert.ok(predictionCard?.capabilities.includes('buy_outcome_shares'));
    assert.ok(predictionCard?.readGrants.includes('get_agent_wallet_assets'));

    const payrollCard = cards.find((c) => c.id === 'payroll');
    assert.equal(payrollCard?.movesFunds, true);
    assert.ok(payrollCard?.capabilities.includes('manage_bulk_payout_list'));
    assert.ok(payrollCard?.capabilities.includes('execute_bulk_transfer'));
    assert.ok(payrollCard?.capabilities.includes('prepare_passkey_bulk_transfer'));
    assert.ok(payrollCard?.readGrants.includes('resolve_transfer_recipient'));
    assert.ok(payrollCard?.readGrants.includes('get_agent_wallet_assets'));

    // Dedicated Scheduled Payments Agent (`scheduler`) owns all scheduled obligation tools
    const schedulerCard = cards.find((c) => c.id === 'scheduler');
    assert.ok(schedulerCard, 'Expected dedicated specialist agent card for "scheduler"');
    assert.equal(schedulerCard?.kind, 'core');
    assert.equal(schedulerCard?.movesFunds, false);
    assert.ok(schedulerCard?.capabilities.includes('create_scheduled_obligation'));
    assert.ok(schedulerCard?.capabilities.includes('list_scheduled_obligations'));
    assert.ok(schedulerCard?.capabilities.includes('manage_scheduled_obligation'));
    assert.ok(schedulerCard?.readGrants.includes('resolve_transfer_recipient'));
    assert.ok(schedulerCard?.readGrants.includes('get_agent_wallet_assets'));
    assert.ok(schedulerCard?.readGrants.includes('resolve_token_metadata'));
    assert.equal(OWNER_BY_TOOL.get('create_scheduled_obligation'), 'scheduler');
    assert.equal(OWNER_BY_TOOL.get('list_scheduled_obligations'), 'scheduler');
    assert.equal(OWNER_BY_TOOL.get('manage_scheduled_obligation'), 'scheduler');
    assert.equal(walletCard?.capabilities.includes('create_scheduled_obligation'), false);

    // Dedicated spot DEX specialist agents (Cetus, Aftermath, 7K, Bluefin)
    for (const [id, quoteCap, swapCap] of [
      ['cetus', 'cetus_quote', 'cetus_swap'],
      ['aftermath', 'aftermath_quote', 'aftermath_swap'],
      ['sevenk', 'sevenk_quote', 'sevenk_swap'],
      ['bluefin', 'bluefin_quote', 'bluefin_swap'],
    ] as const) {
      const card = cards.find((c) => c.id === id);
      assert.ok(card, `Expected dedicated specialist agent card for "${id}"`);
      assert.equal(card?.kind, 'venue');
      assert.equal(card?.movesFunds, true);
      assert.ok(card?.capabilities.includes(quoteCap));
      assert.ok(card?.capabilities.includes(swapCap));
      assert.ok(card?.readGrants.includes('resolve_token_metadata'));
      assert.ok(card?.readGrants.includes('get_agent_wallet_assets'));
    }
  });

  it('enforces risk vs readOnly consistency and rejects mutating tools in READ_GRANTS', () => {
    for (const tool of MCP_TOOLS) {
      if (tool.readOnly === true) {
        assert.equal(
          tool.risk,
          'R',
          `Tool ${tool.name} has readOnly=true so its risk must be 'R', got '${tool.risk}'`
        );
      }
      if (tool.risk !== 'R') {
        assert.notEqual(
          tool.readOnly,
          true,
          `Mutating tool ${tool.name} (risk=${tool.risk}) must never set readOnly=true`
        );
      }
    }

    for (const grant of READ_GRANTS) {
      const def = MCP_TOOLS_BY_NAME.get(grant.tool);
      assert.ok(def, `Grant tool ${grant.tool} must exist`);
      assert.equal(def.risk, 'R', `Only 'R' tools may appear in READ_GRANTS: ${grant.tool}`);
    }

    // Integrity check throws if a mutating tool sets readOnly: true
    assert.throws(() =>
      assertTaxonomyIntegrity([
        ...MCP_TOOLS.slice(0, 1),
        { ...MCP_TOOLS[0]!, name: 'bad_mutating_read', risk: 'F', readOnly: true },
      ])
    );
  });

  it('maintains compatibility: each derived legacy domain toolset is a superset of the prior hand-written set', () => {
    const derived = deriveDomainCanonicalTools();
    const PREVIOUS_DOMAIN_TOOLS: Record<string, readonly string[]> = {
      wallet_balance: [
        'get_agent_wallet_assets',
        'request_deposit_to_iwallet',
        'stage_received_assets',
      ],
      market_price: ['get_sui_price'],
      market_intel: [
        'monitor_sui_market',
        'analyze_sui_market',
        'inspect_sui_trades',
        'get_sui_price',
      ],
      market_forecast: [
        'predict_market_outlook',
        'analyze_sui_market',
        'monitor_sui_market',
        'get_sui_price',
      ],
      chart_viz: ['render_onchain_line_chart'],
      transfer: [
        'send_asset',
        'prepare_passkey_direct_send',
        'resolve_transfer_recipient',
        'find_platform_names',
        'add_allowlisted_address',
      ],
      history: ['get_iwallet_onchain_history'],
      deepbook_trade: [
        'get_deepbook_quote',
        'swap_on_deepbook',
        'get_deepbook_orderbook',
        'place_deepbook_limit_order',
        'cancel_deepbook_orders',
        'get_deepbook_orders',
        'withdraw_deepbook_manager',
        'get_deepbook_pools',
      ],
      launchpad_curve: [
        'launch_and_tunnel',
        'buy_from_curve',
        'sell_to_curve',
        'close_tunnel',
        'get_token_market_feed',
        'graduate_tunnel_to_vault',
        'execute_graduation',
      ],
      nft: [
        'mint_nft',
        'monitor_sui_nfts',
        'analyze_sui_nft',
        'inspect_sui_nft_trades',
      ],
      memory_persona: [
        'remember_user_fact',
        'recall_agent_memory',
        'list_user_facts',
        'forget_user_memory',
        'update_voice_persona',
        'set_agent_call_name',
      ],
    };

    for (const [domain, prevTools] of Object.entries(PREVIOUS_DOMAIN_TOOLS)) {
      const nextTools = derived[domain as keyof typeof derived];
      assert.ok(Array.isArray(nextTools), `Missing derived domain ${domain}`);
      for (const tool of prevTools) {
        assert.ok(
          nextTools.includes(tool),
          `Derived domain "${domain}" dropped previously mounted tool "${tool}"`
        );
      }
    }
  });

  it('includes hot-path read grants on wallet and deepbook without granting any write tools', () => {
    const walletVisible = getSpecialistVisibleTools('wallet');
    assert.ok(walletVisible.includes('resolve_transfer_recipient'));
    assert.ok(walletVisible.includes('send_asset'));
    assert.equal(walletVisible.includes('remember_user_fact'), false);
    assert.equal(walletVisible.includes('swap_coin'), false); // legacy_compound hidden from specialist LLM

    const deepbookVisible = getSpecialistVisibleTools('deepbook');
    assert.ok(deepbookVisible.includes('get_agent_wallet_assets'));
    assert.ok(deepbookVisible.includes('get_sui_price'));
    assert.equal(deepbookVisible.includes('send_asset'), false);
    assert.equal(deepbookVisible.includes('remember_user_fact'), false);

    const nftVisible = getSpecialistVisibleTools('nft');
    assert.ok(nftVisible.includes('launch_nft_collection'));
    assert.ok(nftVisible.includes('lock_or_place_nft_in_kiosk'));
    assert.ok(nftVisible.includes('manipulate_nft'));
    assert.ok(nftVisible.includes('list_nft_in_kiosk'));
    assert.ok(nftVisible.includes('purchase_kiosk_nft'));
    assert.ok(nftVisible.includes('resolve_transfer_recipient'));
    assert.ok(nftVisible.includes('get_agent_wallet_assets'));
    assert.equal(nftVisible.includes('send_asset'), false);
    assert.equal(nftVisible.includes('remember_user_fact'), false);
  });

  it('enforces Layer 2 visibility and Layer 3 call-time allowlist across every specialist', () => {
    const fullTools = buildFullOpenAITools();

    for (const agentId of REGISTERED_AGENT_IDS) {
      // Layer 2: selectScopedToolsForSpecialist never falls back to full tool list and excludes remember_user_fact for non-memory agents
      const scoped = selectScopedToolsForSpecialist(fullTools, agentId);
      const scopedNames = scoped.map((t) => (t.type === 'function' ? t.function.name : ''));
      assert.ok(scopedNames.length > 0 && scopedNames.length < fullTools.length);
      if (agentId !== 'memory') {
        assert.equal(
          scopedNames.includes('remember_user_fact'),
          false,
          `Non-memory agent "${agentId}" must never mount remember_user_fact`
        );
      }

      // Layer 3: every tool outside ALLOWED_TOOLS_BY_AGENT throws OutOfScopeToolError
      const allowedSet = new Set(ALLOWED_TOOLS_BY_AGENT[agentId]);
      for (const tool of MCP_TOOLS) {
        if (!allowedSet.has(tool.name)) {
          assert.throws(
            () => assertToolAllowed(agentId, tool.name),
            (err: unknown) => err instanceof OutOfScopeToolError && err.code === 'OUT_OF_SCOPE',
            `Expected OUT_OF_SCOPE for ${agentId} -> ${tool.name}`
          );
        }
      }
    }

    // Refuses full-catalog fallback when no tool matches
    assert.throws(
      () =>
        selectScopedToolsForSpecialist(
          [
            {
              type: 'function',
              function: { name: 'unrelated_custom_tool', description: '', parameters: {} },
            },
          ],
          'wallet'
        ),
      /refusing full-catalog fallback/i
    );

    // Funds-moving tools blocked unless taskKind === 'commit' AND riskGuardApproved !== false
    assert.throws(
      () => assertToolAllowed('wallet', 'send_asset', { taskKind: 'read', riskGuardApproved: true }),
      (err: unknown) => err instanceof OutOfScopeToolError && err.code === 'OUT_OF_SCOPE'
    );
    assert.throws(
      () => assertToolAllowed('wallet', 'send_asset', { taskKind: 'commit', riskGuardApproved: false }),
      (err: unknown) => err instanceof OutOfScopeToolError && err.code === 'OUT_OF_SCOPE'
    );
    assert.doesNotThrow(() =>
      assertToolAllowed('wallet', 'send_asset', { taskKind: 'commit', riskGuardApproved: true })
    );
    assert.throws(
      () => assertToolAllowed('nft', 'purchase_kiosk_nft', { taskKind: 'prepare', riskGuardApproved: true }),
      (err: unknown) => err instanceof OutOfScopeToolError && err.code === 'OUT_OF_SCOPE'
    );
    assert.throws(
      () => assertToolAllowed('nft', 'purchase_kiosk_nft', { taskKind: 'commit', riskGuardApproved: false }),
      (err: unknown) => err instanceof OutOfScopeToolError && err.code === 'OUT_OF_SCOPE'
    );
    assert.doesNotThrow(() =>
      assertToolAllowed('nft', 'purchase_kiosk_nft', { taskKind: 'commit', riskGuardApproved: true })
    );
  });

  it('routes sample pairs accurately across registered DeepBook, Cetus, Aftermath, 7K, Bluefin, and Launchpad curve venues', () => {
    assert.ok(VENUES.length >= 6);

    assert.deepEqual(
      findSupportingVenues({ from: 'SUI', to: 'DBUSDC' }).map((v) => v.id),
      ['deepbook']
    );
    assert.deepEqual(
      findSupportingVenues({ from: 'SUI', to: 'USDC' }).map((v) => v.id),
      ['deepbook', 'cetus', 'aftermath', 'sevenk', 'bluefin']
    );
    assert.deepEqual(
      findSupportingVenues({ from: 'SUI', to: 'BLUE' }).map((v) => v.id),
      ['cetus', 'aftermath', 'sevenk', 'bluefin']
    );
    assert.deepEqual(
      findSupportingVenues({ from: 'SUI', to: 'LOFI' }).map((v) => v.id),
      ['cetus', 'aftermath', 'sevenk', 'bluefin']
    );
    assert.deepEqual(
      findSupportingVenues({ from: 'SUI', to: '$PEPE' }).map((v) => v.id),
      ['launchpad']
    );
    assert.deepEqual(
      findSupportingVenues({ from: '$PEPE', to: 'SUI' }).map((v) => v.id),
      ['launchpad']
    );
    assert.deepEqual(
      findSupportingVenues({
        from: 'SUI',
        to: 'GOLDMAN',
        knownCurveSymbols: new Set(['GOLDMAN']),
      }).map((v) => v.id),
      ['launchpad']
    );
    assert.deepEqual(
      findSupportingVenues({ from: 'FOO', to: 'BAR' }).map((v) => v.id),
      []
    );
  });
});

describe('Phase 0 — Wallet Agent Autonomous Route Planner', () => {
  function makeFakeVenue(opts: {
    id: AgentId;
    label: string;
    supports?: boolean;
    quoteFn?: () => Promise<VenueQuote>;
    swapFn?: (quote?: VenueQuote) => Promise<VenueSwapResult>;
  }): VenueDescriptor {
    return {
      id: opts.id,
      kind: 'venue',
      label: opts.label,
      supports: () => opts.supports !== false,
      quote: opts.quoteFn ? () => opts.quoteFn!() : undefined,
      swap: opts.swapFn ? (_req, quote) => opts.swapFn!(quote) : undefined,
    };
  }

  it('picks the highest net-of-gas score across parallel venues and explains post-execution', async () => {
    const executed: string[] = [];
    const venueA = makeFakeVenue({
      id: 'deepbook',
      label: 'DeepBook V3',
      quoteFn: async () => ({
        venueId: 'deepbook',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 5,
        outAmount: 10.2,
        minOut: 10.1,
        feeBps: 5,
        priceImpactBps: 10,
        estimatedGasCostInOutAsset: 0.4, // net = 9.8
        extraSteps: 1,
        expiresAt: Date.now() + 10_000,
        route: { pool: 'SUI_DBUSDC' },
      }),
      swapFn: async (q) => {
        executed.push('deepbook');
        return { ok: true, venueId: 'deepbook', realisedOutAmount: q?.outAmount, summary: '' };
      },
    });
    const venueB = makeFakeVenue({
      id: 'launchpad',
      label: 'DEX B',
      quoteFn: async () => ({
        venueId: 'launchpad',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 5,
        outAmount: 10.1,
        minOut: 10.0,
        feeBps: 3,
        priceImpactBps: 8,
        estimatedGasCostInOutAsset: 0.05, // net = 10.05 (wins!)
        extraSteps: 0,
        expiresAt: Date.now() + 10_000,
        route: { pool: 'B' },
      }),
      swapFn: async (q) => {
        executed.push('launchpad');
        return { ok: true, venueId: 'launchpad', realisedOutAmount: q?.outAmount, summary: '' };
      },
    });

    const planner = new WalletRoutePlanner([venueA, venueB]);
    const decision = await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 5 });

    assert.equal(decision.status, 'executed');
    assert.equal(decision.winnerVenueId, 'launchpad');
    assert.deepEqual(executed, ['launchpad']);
    assert.match(decision.summary, /best of 2 venues/i);
    assert.equal(decision.candidates.length, 2);
  });

  it('honours explicit preferredVenue and minReceived constraints', async () => {
    const v1 = makeFakeVenue({
      id: 'deepbook',
      label: 'DeepBook V3',
      quoteFn: async () => ({
        venueId: 'deepbook',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 5,
        outAmount: 9.0,
        minOut: 8.9,
        feeBps: 5,
        priceImpactBps: 5,
        estimatedGasCostInOutAsset: 0.01,
        expiresAt: Date.now() + 10_000,
        route: {},
      }),
      swapFn: async () => ({ ok: true, venueId: 'deepbook', realisedOutAmount: 9.0, summary: 'ok' }),
    });
    const v2 = makeFakeVenue({
      id: 'launchpad',
      label: 'DEX B',
      quoteFn: async () => ({
        venueId: 'launchpad',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 5,
        outAmount: 11.0,
        minOut: 10.9,
        feeBps: 5,
        priceImpactBps: 5,
        estimatedGasCostInOutAsset: 0.01,
        expiresAt: Date.now() + 10_000,
        route: {},
      }),
      swapFn: async () => ({ ok: true, venueId: 'launchpad', realisedOutAmount: 11.0, summary: 'ok' }),
    });

    const planner = new WalletRoutePlanner([v1, v2]);
    // Explicit preferred venue overrides higher output on DEX B
    const preferred = await planner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'USDC',
      amount: 5,
      preferredVenue: 'deepbook',
    });
    assert.equal(preferred.status, 'executed');
    assert.equal(preferred.winnerVenueId, 'deepbook');

    // minReceived filters out venues below threshold
    const minReq = await planner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'USDC',
      amount: 5,
      minReceived: 10.5,
    });
    assert.equal(minReq.status, 'executed');
    assert.equal(minReq.winnerVenueId, 'launchpad');
    assert.ok(minReq.skippedVenues.some((s) => s.venueId === 'deepbook' && /below_min_received/.test(s.reason)));
  });

  it('skips timed-out venues and automatically falls back up to 2 retries on execution failure', async () => {
    const slowVenue = makeFakeVenue({
      id: 'nft', // stand-in venue ID for test
      label: 'Slow DEX',
      quoteFn: () => new Promise(() => {}), // never resolves -> times out
      swapFn: async () => ({ ok: true, venueId: 'nft', summary: 'should not run' }),
    });
    const failVenue1 = makeFakeVenue({
      id: 'deepbook',
      label: 'Failing Best DEX',
      quoteFn: async () => ({
        venueId: 'deepbook',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 5,
        outAmount: 12.0,
        minOut: 11.9,
        feeBps: 2,
        priceImpactBps: 2,
        estimatedGasCostInOutAsset: 0.01,
        expiresAt: Date.now() + 10_000,
        route: {},
      }),
      swapFn: async () => ({
        ok: false,
        venueId: 'deepbook',
        summary: 'Slippage exceeded',
        errorMessage: 'Slippage exceeded',
        retryable: true,
      }),
    });
    const okFallback = makeFakeVenue({
      id: 'launchpad',
      label: 'Healthy Fallback DEX',
      quoteFn: async () => ({
        venueId: 'launchpad',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 5,
        outAmount: 11.5,
        minOut: 11.4,
        feeBps: 3,
        priceImpactBps: 3,
        estimatedGasCostInOutAsset: 0.01,
        expiresAt: Date.now() + 10_000,
        route: {},
      }),
      swapFn: async () => ({
        ok: true,
        venueId: 'launchpad',
        realisedOutAmount: 11.5,
        summary: '',
      }),
    });

    const planner = new WalletRoutePlanner([slowVenue, failVenue1, okFallback], {
      quoteTimeoutMs: 40,
      maxFallbacks: 2,
    });
    const decision = await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 5 });

    assert.equal(decision.status, 'executed');
    assert.equal(decision.winnerVenueId, 'launchpad');
    assert.ok(decision.skippedVenues.some((s) => s.venueId === 'nft' && /timed out/i.test(s.reason)));
    assert.equal(decision.attempts.length, 1);
    assert.equal(decision.attempts[0]?.venueId, 'deepbook');
  });

  it('opens circuit breaker after consecutive failures, recovers after cooldown, and penalises negative slippage', async () => {
    let clock = 1_000_000;
    let shouldFail = true;
    const flaky = makeFakeVenue({
      id: 'deepbook',
      label: 'Flaky DEX',
      quoteFn: async () => ({
        venueId: 'deepbook',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 1,
        outAmount: 10.0,
        minOut: 9.8,
        feeBps: 5,
        priceImpactBps: 5,
        estimatedGasCostInOutAsset: 0,
        expiresAt: clock + 10_000,
        route: {},
      }),
      swapFn: async () =>
        shouldFail
          ? { ok: false, venueId: 'deepbook', summary: 'err', retryable: true }
          : { ok: true, venueId: 'deepbook', realisedOutAmount: 8.5, summary: 'slipped' },
    });
    const steady = makeFakeVenue({
      id: 'launchpad',
      label: 'Steady DEX',
      quoteFn: async () => ({
        venueId: 'launchpad',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        inputAmount: 1,
        outAmount: 9.5,
        minOut: 9.4,
        feeBps: 5,
        priceImpactBps: 5,
        estimatedGasCostInOutAsset: 0,
        expiresAt: clock + 10_000,
        route: {},
      }),
      swapFn: async () => ({ ok: true, venueId: 'launchpad', realisedOutAmount: 9.5, summary: 'ok' }),
    });

    const planner = new WalletRoutePlanner([flaky, steady], {
      circuitFailureThreshold: 2,
      circuitCooldownMs: 30_000,
      now: () => clock,
    });

    // 2 consecutive failures on flaky -> circuit opens
    await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 1 });
    await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 1 });
    assert.equal(planner.health.isCircuitOpen('deepbook'), true);

    // While open, flaky is skipped and steady runs via fast path (single eligible venue)
    const duringOpen = await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 1 });
    assert.equal(duringOpen.status, 'executed');
    assert.equal(duringOpen.winnerVenueId, 'launchpad');
    assert.ok(duringOpen.skippedVenues.some((s) => s.venueId === 'deepbook' && s.reason === 'circuit_open'));

    // After cooldown expires, circuit half-opens and flaky runs again; realised 8.5 vs quoted 10.0 (-15% slippage!)
    clock += 31_000;
    shouldFail = false;
    assert.equal(planner.health.isCircuitOpen('deepbook'), false);
    const probe = await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 1 });
    assert.equal(probe.winnerVenueId, 'deepbook');

    // Now deepbook has a 1500 bps negative slippage penalty (score = 10 - 1.5 = 8.5 < steady's 9.5), so steady wins!
    const afterSlip = await planner.planAndExecute({ fromAsset: 'SUI', toAsset: 'USDC', amount: 1 });
    assert.equal(afterSlip.winnerVenueId, 'launchpad');
    assert.ok(planner.health.snapshot('deepbook').riskPenaltyBps >= 1400);
  });

  it('uses single-candidate fast path with zero quote calls, blocks over-cap swaps, and blocks disallowed bridge assets', async () => {
    let quoteCalls = 0;
    let swapCalls = 0;
    const onlyVenue = makeFakeVenue({
      id: 'deepbook',
      label: 'DeepBook V3',
      quoteFn: async () => {
        quoteCalls += 1;
        return {
          venueId: 'deepbook',
          fromAsset: 'SUI',
          toAsset: 'DBUSDC',
          inputAmount: 2,
          outAmount: 4,
          minOut: 3.9,
          feeBps: 5,
          priceImpactBps: 5,
          estimatedGasCostInOutAsset: 0,
          expiresAt: Date.now() + 10_000,
          route: {},
        };
      },
      swapFn: async () => {
        swapCalls += 1;
        return { ok: true, venueId: 'deepbook', summary: 'fast swapped' };
      },
    });

    // Single-candidate fast path -> zero quote calls
    const fastPlanner = new WalletRoutePlanner([onlyVenue]);
    const fastRes = await fastPlanner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'DBUSDC',
      amount: 2,
    });
    assert.equal(fastRes.status, 'executed');
    assert.equal(fastRes.singleCandidateFastPath, true);
    assert.equal(quoteCalls, 0);
    assert.equal(swapCalls, 1);

    // Over-cap Risk Guard blocks execution regardless of route
    const guardedPlanner = new WalletRoutePlanner([onlyVenue], {
      riskGuard: async (input) =>
        input.amount > 10
          ? { allowed: false, code: 'EXCEEDS_POLICY_BUDGET', reason: 'Exceeds 10 SUI spending cap' }
          : { allowed: true },
    });
    const overCap = await guardedPlanner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'DBUSDC',
      amount: 25,
    });
    assert.equal(overCap.status, 'blocked');
    assert.match(overCap.blockedReason || '', /spending cap/i);
    assert.equal(swapCalls, 1, 'Over-cap swap must never invoke venue.swap');

    // Disallowed bridge asset is blocked before quoting or execution
    assert.ok(ALLOWED_BRIDGE_ASSETS.has('SUI'));
    const badBridge = await guardedPlanner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'DBUSDC',
      amount: 2,
      bridgeAssets: ['SHADY_MEMECOIN'],
    });
    assert.equal(badBridge.status, 'blocked');
    assert.match(badBridge.blockedReason || '', /outside the allowed bridge asset list/i);
    assert.equal(swapCalls, 1);
  });

  it('races dedicated Cetus, Aftermath, 7K, and Bluefin agents for best route + blended split, while respecting exclusive route overrides', async () => {
    const called: string[] = [];
    const makeAgentVenue = (id: 'cetus' | 'aftermath' | 'sevenk' | 'bluefin', out: number) =>
      makeFakeVenue({
        id,
        label: `${id} Agent`,
        quoteFn: async () => {
          called.push(`quote:${id}`);
          return {
            venueId: id,
            fromAsset: 'SUI',
            toAsset: 'USDC',
            inputAmount: 50,
            outAmount: out,
            minOut: out * 0.99,
            feeBps: 10,
            priceImpactBps: 8,
            estimatedGasCostInOutAsset: 0,
            expiresAt: Date.now() + 10_000,
            route: { protocol: id },
          };
        },
        swapFn: async () => {
          called.push(`swap:${id}`);
          return { ok: true, venueId: id, realisedOutAmount: out, summary: `Swapped via ${id}` };
        },
      });

    const venues = [
      makeAgentVenue('cetus', 95.1),
      makeAgentVenue('aftermath', 94.8),
      makeAgentVenue('sevenk', 95.4),
      makeAgentVenue('bluefin', 95.9),
    ];

    // 1. Default mode (no exclusive venue): races all 4 venue agents and picks Bluefin (95.9)
    const defaultPlanner = new WalletRoutePlanner(venues);
    const bestRes = await defaultPlanner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'USDC',
      amount: 50,
    });
    assert.equal(bestRes.status, 'executed');
    assert.equal(bestRes.winnerVenueId, 'bluefin');
    assert.equal(bestRes.candidates.length, 4);
    assert.ok(called.includes('quote:cetus'));
    assert.ok(called.includes('quote:aftermath'));
    assert.ok(called.includes('quote:sevenk'));
    assert.ok(called.includes('quote:bluefin'));
    assert.ok(called.includes('swap:bluefin'));

    // 2. Blended split beats single venue: executes blended split across ['cetus', 'bluefin']
    let blendedExecuted = false;
    const blendedPlanner = new WalletRoutePlanner(venues, {
      evaluateBlendedRoute: async (req) => ({
        participatingVenues: ['cetus', 'bluefin'],
        improvementBps: 42,
        quote: {
          venueId: 'cetus',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          inputAmount: req.amount,
          outAmount: 96.3, // strictly beats Bluefin 95.9!
          minOut: 95.3,
          feeBps: 10,
          priceImpactBps: 5,
          estimatedGasCostInOutAsset: 0,
          expiresAt: Date.now() + 10_000,
          route: { protocol: 'blended' },
        },
        execute: async () => {
          blendedExecuted = true;
          return { ok: true, venueId: 'cetus', realisedOutAmount: 96.3, summary: 'Blended executed' };
        },
      }),
    });
    const blendRes = await blendedPlanner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'USDC',
      amount: 50,
    });
    assert.equal(blendRes.status, 'executed');
    assert.equal(blendRes.blendedExecution, true);
    assert.deepEqual(blendRes.blendedVenues, ['cetus', 'bluefin']);
    assert.equal(blendedExecuted, true);

    // 3. Exclusive user route override (`preferredVenue: 'aftermath'`): bypasses other venues AND blended split!
    called.length = 0;
    blendedExecuted = false;
    const exclusiveRes = await blendedPlanner.planAndExecute({
      fromAsset: 'SUI',
      toAsset: 'USDC',
      amount: 50,
      preferredVenue: 'aftermath',
    });
    assert.equal(exclusiveRes.status, 'executed');
    assert.equal(exclusiveRes.winnerVenueId, 'aftermath');
    assert.equal(exclusiveRes.blendedExecution, undefined);
    assert.equal(blendedExecuted, false);
    assert.deepEqual(called, ['swap:aftermath']);
  });
});
