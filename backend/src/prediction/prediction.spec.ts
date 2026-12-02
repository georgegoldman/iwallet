import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeMarketOddsSnapshot,
  quoteSharesForStake,
} from './prediction.service.js';
import type { PredictionMarketRecord } from '../db.js';

const MOCK_MARKET: PredictionMarketRecord = {
  market_id: '0xmarket1',
  package_id: '0xpkg1',
  question: 'Will SUI TVL surpass $3B in 2026?',
  category: 'crypto',
  collateral_coin_type: '0x2::sui::SUI',
  outcomes_json: ['YES', 'NO'],
  reserves_json: ['2000000000', '1000000000'], // 2 SUI YES, 1 SUI NO
  total_volume_mist: '3000000000',
  fee_bps: 100,
  close_time_ms: 1_900_000_000_000,
  resolved: false,
  winning_outcome: null,
  creator_identity_id: '0xcreator',
  resolver_address: '0xresolver',
  tx_digest: '0xdigest',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

test('Prediction odds & share quoting compute accurate implied probabilities and fees', () => {
  const odds = computeMarketOddsSnapshot(MOCK_MARKET);
  assert.equal(odds.outcomes.length, 2);
  // Virtual pools: YES = 3 SUI, NO = 2 SUI -> YES=60%, NO=40%
  assert.equal(odds.outcomes[0]!.impliedProbabilityPct, 60);
  assert.equal(odds.outcomes[1]!.impliedProbabilityPct, 40);

  const yesQuote = quoteSharesForStake(MOCK_MARKET, 0, 1_000_000_000n);
  const noQuote = quoteSharesForStake(MOCK_MARKET, 1, 1_000_000_000n);
  assert.equal(yesQuote.feeMist, 10_000_000n); // 1%
  assert.equal(yesQuote.netStakeMist, 990_000_000n);
  // Betting on underdog NO (40%) yields MORE shares per SUI than favorite YES (60%)
  assert.ok(noQuote.estimatedShares > yesQuote.estimatedShares);
});
