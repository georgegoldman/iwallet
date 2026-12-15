/**
 * 10-point Live Judge & Pre-Demo E2E Verification Suite for the iWallet Solana + CoinGecko Rail.
 *
 * Usage:
 *   Local:      npx tsx scripts/verify-solana-hackathon-e2e.ts
 *   Production: BACKEND_URL=https://<your-railway-url> npx tsx scripts/verify-solana-hackathon-e2e.ts
 */
import assert from 'node:assert/strict';

const BASE = (process.env.BACKEND_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const RELAYER_TEST_ADDR = '9JZPMGdUYxy2fF9na97kk1KCVtFY1oE9XuDyt1byjT26';
const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

interface CheckResult {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

const results: CheckResult[] = [];

async function runCheck(name: string, fn: () => Promise<string>) {
  const start = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - start, detail });
    console.log(`PASS [${Date.now() - start}ms] ${name}: ${detail}`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    results.push({ name, ok: false, ms: Date.now() - start, detail: msg });
    console.error(`FAIL [${Date.now() - start}ms] ${name}: ${msg}`);
  }
}

async function fetchJson(path: string, init?: RequestInit) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    signal: AbortSignal.timeout(25_000),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function main() {
  console.log(`\nRunning 10-point Solana + CoinGecko Judge E2E Verification against ${BASE}\n`);

  // 1. Rail status, CoinGecko Analyst Pro plan, live Devnet program, and funded relayer
  await runCheck('1. Rail Status + CoinGecko Analyst Pro + Devnet Program', async () => {
    const { status, body } = await fetchJson('/api/solana/status');
    assert.equal(status, 200);
    assert.equal(body.programDeployed, true, 'Solana program must be deployed on-chain');
    assert.equal(body.coingecko?.plan, 'analyst-pro', 'CoinGecko Analyst Pro key must be active');
    assert.ok(
      typeof body.relayerBalanceSol === 'number' && body.relayerBalanceSol >= 0.2,
      `Relayer balance too low: ${body.relayerBalanceSol}`
    );
    return `plan=${body.coingecko.plan}, program=${body.programId}, relayer=${body.relayerAddress} (${body.relayerBalanceSol} SOL)`;
  });

  // 2. Due-diligence memo on JUP with price history, comparables, and clickable figure links
  await runCheck('2. Due-Diligence Memo (JUP) + Price History + Comparables + Links', async () => {
    const { status, body } = await fetchJson('/api/solana/coingecko/due-diligence', {
      method: 'POST',
      body: JSON.stringify({ token: 'JUP' }),
    });
    assert.ok(status === 200 || status === 201);
    assert.ok(typeof body.memo === 'string' && body.memo.includes('coingecko.com/en/coins/'));
    assert.ok(body.memo.includes('geckoterminal.com/solana/'));
    assert.ok(body.memo.includes('Same-Category Comparables'));
    assert.ok(body.token?.priceHistory?.change7dPct !== null);
    assert.ok((body.token?.categoryComparables?.peers?.length || 0) >= 2);
    return `${body.verdict} (risk ${body.riskScore}), peers=${body.token.categoryComparables.peers.map((p: any) => p.symbol).join(',')}`;
  });

  // 3. Raw base58 SPL mint due-diligence + LLM-default-zero policy overrides must NOT break defaults
  await runCheck('3. Raw SPL Mint (BONK) + Zero-Override Guard', async () => {
    const { status, body } = await fetchJson('/api/solana/coingecko/due-diligence', {
      method: 'POST',
      body: JSON.stringify({
        token: BONK_MINT,
        policy: { minLiquidityUsd: 0, maxTop10HolderPct: 0, minGtScore: 0 },
      }),
    });
    assert.ok(status === 200 || status === 201);
    assert.equal(body.token?.symbol, 'BONK');
    assert.equal(body.policyApplied?.minLiquidityUsd, 25_000, 'Zero minLiquidityUsd must fall back to 25000');
    assert.equal(body.policyApplied?.maxTop10HolderPct, 55, 'Zero maxTop10HolderPct must fall back to 55');
    assert.equal(body.verdict, 'ALLOW');
    return `BONK resolved cleanly, zero overrides neutralized -> ${body.verdict}`;
  });

  // 4. Live Jupiter quote vs CoinGecko benchmark (including quotedOutputAmount: 0 LLM edge case)
  await runCheck('4. Live Jupiter Quote (1 SOL -> JUP) + Zero-Quote Guard', async () => {
    const { status, body } = await fetchJson('/api/solana/coingecko/price-check', {
      method: 'POST',
      body: JSON.stringify({
        inputToken: 'SOL',
        outputToken: 'JUP',
        amountIn: 1,
        quotedOutputAmount: 0,
        policy: { maxPriceDeviationBps: 0 },
      }),
    });
    assert.ok(status === 200 || status === 201);
    assert.notEqual(body.quoteSource, 'caller-quote', 'quotedOutputAmount: 0 must never be treated as caller quote');
    assert.equal(body.allowed, true, `Healthy live quote should be allowed, got: ${JSON.stringify(body.blockedReasons)}`);
    assert.ok(
      typeof body.deviationBps === 'number' && Math.abs(body.deviationBps) < 400,
      `Unexpected deviationBps: ${body.deviationBps}`
    );
    return `source=${body.quoteSource}, expected=${body.expectedOutputAtCoingecko}, quoted=${body.quotedOutputAmount}, dev=${body.deviationBps}bps`;
  });

  // 5. Adversarial bad quote stress test (2 SOL -> BONK, 6% bad quote, max 1% deviation => BLOCK)
  await runCheck('5. Adversarial Bad Quote (2 SOL -> BONK, 6% bad vs 1% max => BLOCK)', async () => {
    const { status, body } = await fetchJson('/api/solana/coingecko/price-check', {
      method: 'POST',
      body: JSON.stringify({
        inputToken: 'SOL',
        outputToken: 'BONK',
        amountIn: 2,
        simulatedBadQuotePct: 6,
        policy: { maxPriceDeviationBps: 100 },
      }),
    });
    assert.ok(status === 200 || status === 201);
    assert.equal(body.verdict, 'BLOCK');
    assert.equal(body.allowed, false);
    assert.equal(body.deviationBps, 600);
    assert.equal(body.maxAllowedDeviationBps, 100);
    return `BLOCK confirmed (${body.deviationBps} bps > ${body.maxAllowedDeviationBps} bps)`;
  });

  // 6. Long-tail non-hardcoded SPL token live decimals check (e.g. MEW / FARTCOIN)
  await runCheck('6. Dynamic SPL Decimals on Long-Tail Token (1 SOL -> MEW)', async () => {
    const { status, body } = await fetchJson('/api/solana/coingecko/price-check', {
      method: 'POST',
      body: JSON.stringify({
        inputToken: 'SOL',
        outputToken: 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5',
        amountIn: 1,
      }),
    });
    assert.ok(status === 200 || status === 201);
    assert.ok(
      typeof body.deviationBps === 'number' && Math.abs(body.deviationBps) < 500,
      `Decimals mismatch suspected! dev=${body.deviationBps}bps (expected=${body.expectedOutputAtCoingecko}, quoted=${body.quotedOutputAmount})`
    );
    return `${body.outputSymbol} (${body.quoteSource}): expected=${body.expectedOutputAtCoingecko}, quoted=${body.quotedOutputAmount}, dev=${body.deviationBps}bps`;
  });

  // 7. "Why Did It Move?" grounded explainer (AI Coin Insights + 24h Category Moves + New-Pool Activity + inline links)
  await runCheck('7. Why Did It Move? Explainer (BONK + Insights + Categories + Links)', async () => {
    const { status, body } = await fetchJson('/api/solana/coingecko/why-moved', {
      method: 'POST',
      body: JSON.stringify({ token: 'BONK' }),
    });
    assert.ok(status === 200 || status === 201);
    assert.ok(Array.isArray(body.drivers) && body.drivers.length >= 2);
    assert.ok(Array.isArray(body.citations) && body.citations.length >= 1);
    assert.ok(typeof body.memo === 'string' && body.memo.includes('https://www.coingecko.com/'));
    assert.ok(Array.isArray(body.categoryMoves) && body.categoryMoves.length >= 1);
    assert.equal(typeof body.newPoolActivity?.detected, 'boolean');
    return `drivers=${body.drivers.length}, insights=${body.coinInsights?.length || 0}, cats=${body.categoryMoves.length}, buyPressure=${body.buyPressurePct}%, citations=${body.citations.length}`;
  });

  // 8. CoinGecko Analyst Megafilter Pool Scout (RPC Mint Authority + Recent Trades + Rejected Reasons)
  await runCheck('8. CoinGecko Megafilter Pool Scout (RPC Mint + Recent Trades + Rejects)', async () => {
    const { status, body } = await fetchJson(
      '/api/solana/coingecko/pool-scout?minReserveUsd=0&minVolume24hUsd=0'
    );
    assert.equal(status, 200);
    assert.equal(body.minReserveUsd, 25_000, 'Zero minReserveUsd must fall back to 25000');
    assert.ok(body.passedCount >= 1, 'Expected at least 1 healthy Solana pool');
    assert.ok(typeof body.brief === 'string' && body.brief.includes('CoinGecko API'));
    assert.ok(Array.isArray(body.rejectedSamples));
    const first = body.passedPools?.[0];
    assert.ok(first?.tokenSecurity, 'Expected Solana RPC tokenSecurity metadata on passed pools');
    return `megafilter=${body.usedMegafilter}, passed=${body.passedCount}/${body.totalScanned}, rejected=${body.rejectedCount}, firstTraders=${first?.recentTrades?.uniqueTradersCount ?? 'n/a'}`;
  });

  // 9. Solana RPC Treasury Audit + Vault SPL Token Balances
  await runCheck('9. Solana Treasury Audit & Vault SPL Token Balances', async () => {
    const [tRes, vRes] = await Promise.all([
      fetchJson(`/api/solana/treasury/${RELAYER_TEST_ADDR}`),
      fetchJson(`/api/solana/vault/${RELAYER_TEST_ADDR}`),
    ]);
    assert.equal(tRes.status, 200);
    assert.ok(tRes.body.solBalance > 0, 'Expected funded Devnet balance');
    assert.ok(tRes.body.totalValueUsd > 0, 'Expected CoinGecko USD valuation');
    assert.equal(vRes.status, 200);
    assert.ok(Array.isArray(vRes.body.tokens) && vRes.body.tokens.length >= 2);
    return `sol=${tRes.body.solBalance} ($${tRes.body.totalValueUsd}), vaultTokens=${vRes.body.tokens.map((t: any) => t.symbol).join(',')}`;
  });

  // 10. Invalid Input Guard (0x Sui addresses & malformed inputs must return HTTP 400, never 500)
  await runCheck('10. Invalid Input Guard (Clean 400, Zero 500 Crashes)', async () => {
    const [badVault, badTreasury, badBlink, badPrice] = await Promise.all([
      fetchJson('/api/solana/vault/0x1234567890abcdef'),
      fetchJson('/api/solana/treasury/not-a-valid-address'),
      fetchJson('/api/solana/actions/fund-vault?owner=0xdeadbeef'),
      fetchJson('/api/solana/coingecko/price-check', {
        method: 'POST',
        body: JSON.stringify({ inputToken: 'SOL', outputToken: 'JUP', amountIn: -5 }),
      }),
    ]);
    assert.equal(badVault.status, 400);
    assert.equal(badTreasury.status, 400);
    assert.equal(badBlink.status, 400);
    assert.equal(badPrice.status, 400);
    return 'All 4 malformed/0x inputs returned clean HTTP 400';
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
