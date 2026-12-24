#[test_only]
module prediction_protocol::market_tests;

use std::string;
use sui::clock;
use sui::coin;
use sui::sui::SUI;
use sui::test_scenario::{Self as ts};
use prediction_protocol::market::{Self, MarketResolverCap, OutcomePosition, PredictionMarket};

const CREATOR: address = @0xA1;
const ALICE: address = @0xB2;
const BOB: address = @0xC3;

fun begin_at(sender: address, ts_ms: u64): ts::Scenario {
    ts::begin_with_context(ts::ctx_builder_from_sender(sender).set_clock_timestamp(ts_ms))
}

#[test]
fun test_full_prediction_market_lifecycle_and_fee_withdrawal() {
    let mut scenario = begin_at(CREATOR, 1_000_000);

    // 1. Create binary YES/NO market
    let mut outcomes = vector<string::String>[];
    outcomes.push_back(b"YES".to_string());
    outcomes.push_back(b"NO".to_string());

    let cap = market::create_market(
        CREATOR,
        b"Will SUI exceed $5 before Q4 2026?".to_string(),
        b"crypto".to_string(),
        outcomes,
        100, // 1% fee
        1_800_000_000_000,
        scenario.ctx(),
    );
    transfer::public_transfer(cap, CREATOR);

    // 2. Alice bets 2 SUI on YES (index 0)
    scenario.next_tx(ALICE);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let stake = coin::mint_for_testing<SUI>(2_000_000_000, scenario.ctx());
        let pos = market::buy_shares(&mut m, 0, stake, 1, clock::borrow(), scenario.ctx());
        assert!(market::position_shares(&pos) > 0, 100);
        transfer::public_transfer(pos, ALICE);
        ts::return_shared(m);
    };

    // 3. Bob bets 3 SUI on NO (index 1)
    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let stake = coin::mint_for_testing<SUI>(3_000_000_000, scenario.ctx());
        let pos = market::buy_shares(&mut m, 1, stake, 1, clock::borrow(), scenario.ctx());
        assert!(market::position_outcome_index(&pos) == 1, 101);
        transfer::public_transfer(pos, BOB);
        ts::return_shared(m);
    };

    // 4. Creator resolves market to YES (index 0) and withdraws 0.05 SUI protocol fees
    scenario.next_tx(CREATOR);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let cap = scenario.take_from_sender<MarketResolverCap>();
        market::resolve_market(&mut m, &cap, 0);
        assert!(market::is_resolved(&m), 102);
        assert!(market::fee_balance_value(&m) == 50_000_000, 105);

        let fees = market::withdraw_fees(&mut m, &cap, 0, scenario.ctx());
        assert!(fees.value() == 50_000_000, 106);
        assert!(market::fee_balance_value(&m) == 0, 107);
        coin::burn_for_testing(fees);

        scenario.return_to_sender(cap);
        ts::return_shared(m);
    };

    // 5. Alice redeems winning position and receives full net pool (4.95 SUI!)
    scenario.next_tx(ALICE);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let pos = scenario.take_from_sender<OutcomePosition>();
        let payout = market::redeem_winnings(&mut m, pos, scenario.ctx());
        assert!(payout.value() == 4_950_000_000, 103);
        coin::burn_for_testing(payout);
        assert!(market::total_collateral_value(&m) == 0, 104);
        ts::return_shared(m);
    };

    // 6. Bob burns losing position to reclaim storage rebate
    scenario.next_tx(BOB);
    {
        let m = scenario.take_shared<PredictionMarket>();
        let pos = scenario.take_from_sender<OutcomePosition>();
        market::burn_losing_position(&m, pos);
        ts::return_shared(m);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 12, location = prediction_protocol::market)]
fun test_buy_shares_aborts_after_close_time() {
    let mut scenario = begin_at(CREATOR, 1_000_000);

    let mut outcomes = vector<string::String>[];
    outcomes.push_back(b"YES".to_string());
    outcomes.push_back(b"NO".to_string());

    let cap = market::create_market(
        CREATOR,
        b"Close time test".to_string(),
        b"crypto".to_string(),
        outcomes,
        0,
        2_000_000,
        scenario.ctx(),
    );
    transfer::public_transfer(cap, CREATOR);

    let b = scenario.ctx_builder().set_clock_timestamp(2_000_000);
    scenario.next_with_context(b);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let stake = coin::mint_for_testing<SUI>(1_000_000_000, scenario.ctx());
        let pos = market::buy_shares(&mut m, 0, stake, 1, clock::borrow(), scenario.ctx());
        transfer::public_transfer(pos, CREATOR);
        ts::return_shared(m);
    };

    scenario.end();
}

#[test]
fun test_zero_winner_refund_returns_collateral() {
    let mut scenario = begin_at(CREATOR, 1_000_000);

    let mut outcomes = vector<string::String>[];
    outcomes.push_back(b"YES".to_string());
    outcomes.push_back(b"NO".to_string());

    let cap = market::create_market(
        CREATOR,
        b"Zero winner refund test".to_string(),
        b"sports".to_string(),
        outcomes,
        100, // 1% fee
        1_800_000_000_000,
        scenario.ctx(),
    );
    transfer::public_transfer(cap, CREATOR);

    // Only Bob bets on NO (index 1); nobody bets on YES (index 0)
    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let stake = coin::mint_for_testing<SUI>(2_000_000_000, scenario.ctx());
        let pos = market::buy_shares(&mut m, 1, stake, 1, clock::borrow(), scenario.ctx());
        transfer::public_transfer(pos, BOB);
        ts::return_shared(m);
    };

    // Market resolves to YES (index 0 -> 0 winning shares)
    scenario.next_tx(CREATOR);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let cap = scenario.take_from_sender<MarketResolverCap>();
        market::resolve_market(&mut m, &cap, 0);
        scenario.return_to_sender(cap);
        ts::return_shared(m);
    };

    // Bob recovers 100% of his net collateral (1.98 SUI) via refund_position
    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let pos = scenario.take_from_sender<OutcomePosition>();
        let refund = market::refund_position(&mut m, pos, scenario.ctx());
        assert!(refund.value() == 1_980_000_000, 200);
        assert!(market::total_collateral_value(&m) == 0, 201);
        coin::burn_for_testing(refund);
        ts::return_shared(m);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 9, location = prediction_protocol::market)]
fun test_losing_position_cannot_redeem() {
    let mut scenario = begin_at(CREATOR, 1_000_000);

    let mut outcomes = vector<string::String>[];
    outcomes.push_back(b"YES".to_string());
    outcomes.push_back(b"NO".to_string());

    let cap = market::create_market(
        CREATOR,
        b"Test losing redeem".to_string(),
        b"sports".to_string(),
        outcomes,
        0,
        1_800_000_000_000,
        scenario.ctx(),
    );
    transfer::public_transfer(cap, CREATOR);

    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let stake = coin::mint_for_testing<SUI>(1_000_000_000, scenario.ctx());
        let pos = market::buy_shares(&mut m, 1, stake, 1, clock::borrow(), scenario.ctx());
        transfer::public_transfer(pos, BOB);
        ts::return_shared(m);
    };

    scenario.next_tx(CREATOR);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let cap = scenario.take_from_sender<MarketResolverCap>();
        market::resolve_market(&mut m, &cap, 0);
        scenario.return_to_sender(cap);
        ts::return_shared(m);
    };

    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let pos = scenario.take_from_sender<OutcomePosition>();
        let payout = market::redeem_winnings(&mut m, pos, scenario.ctx());
        coin::burn_for_testing(payout);
        ts::return_shared(m);
    };

    scenario.end();
}
