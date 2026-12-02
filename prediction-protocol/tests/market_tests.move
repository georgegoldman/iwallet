#[test_only]
module prediction_protocol::market_tests;

use std::string;
use sui::coin;
use sui::sui::SUI;
use sui::test_scenario;
use prediction_protocol::market::{Self, MarketResolverCap, OutcomePosition, PredictionMarket};

const CREATOR: address = @0xA1;
const ALICE: address = @0xB2;
const BOB: address = @0xC3;

#[test]
fun test_full_prediction_market_lifecycle_and_proportional_payout() {
    let mut scenario = test_scenario::begin(CREATOR);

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
        let pos = market::buy_shares(&mut m, 0, stake, 1, scenario.ctx());
        assert!(market::position_shares(&pos) > 0, 100);
        transfer::public_transfer(pos, ALICE);
        test_scenario::return_shared(m);
    };

    // 3. Bob bets 3 SUI on NO (index 1)
    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let stake = coin::mint_for_testing<SUI>(3_000_000_000, scenario.ctx());
        let pos = market::buy_shares(&mut m, 1, stake, 1, scenario.ctx());
        assert!(market::position_outcome_index(&pos) == 1, 101);
        transfer::public_transfer(pos, BOB);
        test_scenario::return_shared(m);
    };

    // 4. Creator resolves market to YES (index 0)
    scenario.next_tx(CREATOR);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let cap = scenario.take_from_sender<MarketResolverCap>();
        market::resolve_market(&mut m, &cap, 0);
        assert!(market::is_resolved(&m), 102);
        scenario.return_to_sender(cap);
        test_scenario::return_shared(m);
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
        test_scenario::return_shared(m);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 9, location = prediction_protocol::market)]
fun test_losing_position_cannot_redeem() {
    let mut scenario = test_scenario::begin(CREATOR);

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
        let pos = market::buy_shares(&mut m, 1, stake, 1, scenario.ctx());
        transfer::public_transfer(pos, BOB);
        test_scenario::return_shared(m);
    };

    scenario.next_tx(CREATOR);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let cap = scenario.take_from_sender<MarketResolverCap>();
        market::resolve_market(&mut m, &cap, 0);
        scenario.return_to_sender(cap);
        test_scenario::return_shared(m);
    };

    scenario.next_tx(BOB);
    {
        let mut m = scenario.take_shared<PredictionMarket>();
        let pos = scenario.take_from_sender<OutcomePosition>();
        let payout = market::redeem_winnings(&mut m, pos, scenario.ctx());
        coin::burn_for_testing(payout);
        test_scenario::return_shared(m);
    };

    scenario.end();
}
