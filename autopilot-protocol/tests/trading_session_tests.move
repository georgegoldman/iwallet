#[test_only]
module autopilot_protocol::trading_session_tests;

use std::string::String;
use sui::clock;
use sui::coin::{Self, Coin};
use sui::test_scenario::{Self as ts};
use autopilot_protocol::trading_session::{Self, TradingSessionVault};

// ── Test Coin Phantom Types ──
public struct MOCK_USDC has drop {}
public struct MOCK_SUI has drop {}
public struct ROGUE_COIN has drop {}

const OWNER: address = @0xA11CE;
const KEEPER: address = @0xB0B;
const PARENT_IDENTITY: address = @0x1D1D;
const ATTACKER: address = @0xBAD;

fun allowed_pair(): vector<String> {
    vector[
        trading_session::canonical_coin_key<MOCK_USDC>(),
        trading_session::canonical_coin_key<MOCK_SUI>(),
    ]
}

fun begin_at(sender: address, ts_ms: u64): ts::Scenario {
    ts::begin_with_context(ts::ctx_builder_from_sender(sender).set_clock_timestamp(ts_ms))
}

#[test]
fun test_boot_hot_potato_swap_and_closed_loop_unwind() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    // 1. Single-PTB session boot with 500 MOCK_USDC
    let initial = coin::mint_for_testing<MOCK_USDC>(500_000_000, scenario.ctx());
    let _session_id = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100, // 1.00% max slippage
        500, // 5.00% max daily drawdown
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    // 2. Keeper executes hot-potato swap: 200 MOCK_USDC -> 100 MOCK_SUI (+ 10 MOCK_USDC unused dust)
    scenario.next_tx(KEEPER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        assert!(trading_session::balance_of<MOCK_USDC>(&vault) == 500_000_000);
        assert!(trading_session::balance_of<MOCK_SUI>(&vault) == 0);
        assert!(trading_session::parent_identity_address(&vault) == PARENT_IDENTITY);

        let (coin_in, receipt) = trading_session::take_for_strategy<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            200_000_000,
            95_000_000,
            clock::borrow(),
            scenario.ctx(),
        );
        assert!(coin::value(&coin_in) == 200_000_000);
        coin::burn_for_testing(coin_in);

        let swapped_sui = coin::mint_for_testing<MOCK_SUI>(100_000_000, scenario.ctx());
        let unused_usdc = coin::mint_for_testing<MOCK_USDC>(10_000_000, scenario.ctx());
        trading_session::settle_strategy_output<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            swapped_sui,
            unused_usdc,
            receipt,
        );

        assert!(trading_session::balance_of<MOCK_USDC>(&vault) == 310_000_000);
        assert!(trading_session::balance_of<MOCK_SUI>(&vault) == 100_000_000);
        assert!(trading_session::total_rebalances(&vault) == 1);

        // 3. Keeper unwinds 100% of MOCK_SUI strictly back to PARENT_IDENTITY (IIdentityV2 TTO)
        trading_session::unwind_all_to_identity<MOCK_SUI>(&mut vault, scenario.ctx());
        assert!(trading_session::balance_of<MOCK_SUI>(&vault) == 0);

        ts::return_shared(vault);
    };

    // Verify PARENT_IDENTITY received exact 100 MOCK_SUI via Transfer-To-Object
    scenario.next_tx(PARENT_IDENTITY);
    {
        let returned_sui = scenario.take_from_sender<Coin<MOCK_SUI>>();
        assert!(coin::value(&returned_sui) == 100_000_000);
        coin::burn_for_testing(returned_sui);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 111, location = autopilot_protocol::trading_session)]
fun test_hot_potato_aborts_when_output_below_min_floor() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    let initial = coin::mint_for_testing<MOCK_USDC>(500_000_000, scenario.ctx());
    let _ = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    scenario.next_tx(KEEPER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        let (coin_in, receipt) = trading_session::take_for_strategy<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            200_000_000,
            95_000_000,
            clock::borrow(),
            scenario.ctx(),
        );
        coin::burn_for_testing(coin_in);

        // Rigged pool tries to return only 1 MIST instead of >= 95_000_000 -> MUST ABORT!
        let bad_out = coin::mint_for_testing<MOCK_SUI>(1, scenario.ctx());
        trading_session::settle_strategy_output_exact<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            bad_out,
            receipt,
            scenario.ctx(),
        );
        ts::return_shared(vault);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 106, location = autopilot_protocol::trading_session)]
fun test_blocks_unlisted_rogue_asset() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    let initial = coin::mint_for_testing<MOCK_USDC>(100_000_000, scenario.ctx());
    let _ = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    scenario.next_tx(KEEPER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        let (coin_in, receipt) = trading_session::take_for_strategy<MOCK_USDC, ROGUE_COIN>(
            &mut vault,
            50_000_000,
            1_000,
            clock::borrow(),
            scenario.ctx(),
        );
        coin::burn_for_testing(coin_in);
        let out = coin::mint_for_testing<ROGUE_COIN>(1_000, scenario.ctx());
        trading_session::settle_strategy_output_exact<MOCK_USDC, ROGUE_COIN>(
            &mut vault,
            out,
            receipt,
            scenario.ctx(),
        );
        ts::return_shared(vault);
    };

    scenario.end();
}

#[test]
fun test_owner_sovereign_kill_switch_and_seal_approval() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    let initial = coin::mint_for_testing<MOCK_USDC>(250_000_000, scenario.ctx());
    let session_id = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    // 1. Verify Mysten Seal approval while ACTIVE & unexpired
    scenario.next_tx(KEEPER);
    {
        let vault = scenario.take_shared<TradingSessionVault>();
        let mut valid_seal_id = object::id_to_bytes(&session_id);
        valid_seal_id.push_back(42);
        assert!(trading_session::can_keeper_decrypt(valid_seal_id, &vault, KEEPER, clock::borrow()));
        assert!(!trading_session::can_keeper_decrypt(valid_seal_id, &vault, ATTACKER, clock::borrow()));
        assert!(!trading_session::can_keeper_decrypt(b"wrong_prefix", &vault, KEEPER, clock::borrow()));
        ts::return_shared(vault);
    };

    // 2. Owner pauses -> Seal immediately denies decryption; owner resumes -> Seal allows again
    scenario.next_tx(OWNER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        trading_session::owner_pause_session(&mut vault, scenario.ctx());
        assert!(trading_session::status(&vault) == 2);

        let mut valid_seal_id = object::id_to_bytes(&session_id);
        valid_seal_id.push_back(42);
        assert!(!trading_session::can_keeper_decrypt(valid_seal_id, &vault, KEEPER, clock::borrow()));

        trading_session::owner_resume_session(&mut vault, 2_500_000, clock::borrow(), scenario.ctx());
        assert!(trading_session::status(&vault) == 1);
        assert!(trading_session::can_keeper_decrypt(valid_seal_id, &vault, KEEPER, clock::borrow()));
        ts::return_shared(vault);
    };

    // 3. Owner triggers sovereign kill switch (zero backend cooperation)
    scenario.next_tx(OWNER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        trading_session::owner_recall_session<MOCK_USDC>(&mut vault, scenario.ctx());
        assert!(trading_session::status(&vault) == 3); // STATUS_CLOSED
        assert!(trading_session::balance_of<MOCK_USDC>(&vault) == 0);

        let mut valid_seal_id = object::id_to_bytes(&session_id);
        valid_seal_id.push_back(42);
        assert!(!trading_session::can_keeper_decrypt(valid_seal_id, &vault, KEEPER, clock::borrow()));
        ts::return_shared(vault);
    };

    // 4. Confirm PARENT_IDENTITY received 100% of recalled 250 MOCK_USDC
    scenario.next_tx(PARENT_IDENTITY);
    {
        let recalled = scenario.take_from_sender<Coin<MOCK_USDC>>();
        assert!(coin::value(&recalled) == 250_000_000);
        coin::burn_for_testing(recalled);
    };

    scenario.end();
}

#[test]
fun test_expired_session_revokes_seal_approval() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    let initial = coin::mint_for_testing<MOCK_USDC>(100_000_000, scenario.ctx());
    let session_id = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    // Advance clock past session expiry
    scenario.next_with_context(ts::ctx_builder_from_sender(KEEPER).set_clock_timestamp(2_000_001));
    {
        let vault = scenario.take_shared<TradingSessionVault>();
        let mut valid_seal_id = object::id_to_bytes(&session_id);
        valid_seal_id.push_back(7);
        assert!(!trading_session::can_keeper_decrypt(valid_seal_id, &vault, KEEPER, clock::borrow()));
        ts::return_shared(vault);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 104, location = autopilot_protocol::trading_session)]
fun test_expired_session_blocks_keeper_strategy() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    let initial = coin::mint_for_testing<MOCK_USDC>(100_000_000, scenario.ctx());
    let _ = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    scenario.next_with_context(ts::ctx_builder_from_sender(KEEPER).set_clock_timestamp(2_000_001));
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        let (coin_in, receipt) = trading_session::take_for_strategy<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            10_000_000,
            1_000,
            clock::borrow(),
            scenario.ctx(),
        );
        coin::burn_for_testing(coin_in);
        let out = coin::mint_for_testing<MOCK_SUI>(1_000, scenario.ctx());
        trading_session::settle_strategy_output_exact<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            out,
            receipt,
            scenario.ctx(),
        );
        ts::return_shared(vault);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 101, location = autopilot_protocol::trading_session)]
fun test_attacker_cannot_take_for_strategy() {
    let mut scenario = begin_at(OWNER, 1_000_000);

    let initial = coin::mint_for_testing<MOCK_USDC>(100_000_000, scenario.ctx());
    let _ = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    scenario.next_tx(ATTACKER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        let (coin_in, receipt) = trading_session::take_for_strategy<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            10_000_000,
            1_000,
            clock::borrow(),
            scenario.ctx(),
        );
        coin::burn_for_testing(coin_in);
        let out = coin::mint_for_testing<MOCK_SUI>(1_000, scenario.ctx());
        trading_session::settle_strategy_output_exact<MOCK_USDC, MOCK_SUI>(
            &mut vault,
            out,
            receipt,
            scenario.ctx(),
        );
        ts::return_shared(vault);
    };

    scenario.end();
}

public struct DummyVenueCap has key, store {
    id: UID,
}

#[test]
#[expected_failure(abort_code = 115, location = autopilot_protocol::trading_session)]
fun test_rejects_zero_parent_identity_address() {
    let mut scenario = begin_at(OWNER, 1_000_000);
    let initial = coin::mint_for_testing<MOCK_USDC>(100_000_000, scenario.ctx());
    let _ = trading_session::create_and_fund_session<MOCK_USDC>(
        @0x0,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );
    scenario.end();
}

#[test]
fun test_owner_can_detach_venue_cap_after_close() {
    let mut scenario = begin_at(OWNER, 1_000_000);
    let initial = coin::mint_for_testing<MOCK_USDC>(100_000_000, scenario.ctx());
    let _ = trading_session::create_and_fund_session<MOCK_USDC>(
        PARENT_IDENTITY,
        OWNER,
        KEEPER,
        initial,
        allowed_pair(),
        100,
        500,
        2_000_000,
        clock::borrow(),
        scenario.ctx(),
    );

    scenario.next_tx(OWNER);
    {
        let mut vault = scenario.take_shared<TradingSessionVault>();
        let cap = DummyVenueCap { id: object::new(scenario.ctx()) };
        trading_session::attach_venue_cap(&mut vault, b"deepbook".to_string(), cap, scenario.ctx());
        trading_session::owner_close_session(&mut vault, scenario.ctx());
        let recovered: DummyVenueCap = trading_session::owner_detach_venue_cap(
            &mut vault,
            b"deepbook".to_string(),
            scenario.ctx(),
        );
        let DummyVenueCap { id } = recovered;
        id.delete();
        ts::return_shared(vault);
    };

    scenario.end();
}
