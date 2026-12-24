#[test_only]
module memcoin_protocol::memcoin_tests;

use sui::coin;
use sui::sui::SUI;
use sui::test_scenario::{Self as ts};
use memcoin_protocol::agent_policy;
use memcoin_protocol::agent_tunnel::{Self, BondingCurveTunnel};
use memcoin_protocol::cetus_graduation;

public struct MOCK_MEME has drop {}

const CREATOR: address = @0xA1;
const TRADER: address = @0xB2;
const ATTACKER: address = @0xBAD;

#[test]
fun test_bonding_curve_buy_sell_and_unused_creator_close() {
    let mut scenario = ts::begin(CREATOR);

    // 1. Open unused tunnel and verify creator can close when trade_count == 0
    {
        let cap = coin::create_treasury_cap_for_testing<MOCK_MEME>(scenario.ctx());
        let seed_sui = coin::mint_for_testing<SUI>(1_000_000_000, scenario.ctx());
        agent_tunnel::open_tunnel<MOCK_MEME>(b"agent-pk", seed_sui, cap, scenario.ctx());
    };

    scenario.next_tx(CREATOR);
    {
        let tunnel = scenario.take_shared<BondingCurveTunnel<MOCK_MEME>>();
        assert!(agent_tunnel::trade_count(&tunnel) == 0);
        agent_tunnel::close_tunnel(tunnel, CREATOR, scenario.ctx());
    };

    // 2. Open fresh tunnel, execute buy + sell with slippage protection
    scenario.next_tx(CREATOR);
    {
        let cap = coin::create_treasury_cap_for_testing<MOCK_MEME>(scenario.ctx());
        let seed_sui = coin::mint_for_testing<SUI>(10_000_000_000, scenario.ctx());
        agent_tunnel::open_tunnel<MOCK_MEME>(b"agent-pk", seed_sui, cap, scenario.ctx());
    };

    scenario.next_tx(TRADER);
    {
        let mut tunnel = scenario.take_shared<BondingCurveTunnel<MOCK_MEME>>();
        let pay = coin::mint_for_testing<SUI>(1_000_000_000, scenario.ctx());
        let bought = agent_tunnel::buy_from_curve(&mut tunnel, pay, 1, scenario.ctx());
        assert!(bought.value() > 0);
        assert!(agent_tunnel::trade_count(&tunnel) == 1);

        let sui_back = agent_tunnel::sell_to_curve(&mut tunnel, bought, 1, scenario.ctx());
        assert!(sui_back.value() > 0);
        assert!(agent_tunnel::trade_count(&tunnel) == 2);
        coin::burn_for_testing(sui_back);
        ts::return_shared(tunnel);
    };

    // 3. Verify initial sqrt price calculation matches reserve ratio
    let sqrt_p = cetus_graduation::compute_initial_sqrt_price_x64(500_000_000_000, 500_000_000_000);
    assert!(sqrt_p == 18446744073709551616u128); // 1.0 in Q64.64

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 5, location = memcoin_protocol::agent_tunnel)]
fun test_attacker_cannot_close_tunnel() {
    let mut scenario = ts::begin(CREATOR);
    {
        let cap = coin::create_treasury_cap_for_testing<MOCK_MEME>(scenario.ctx());
        let seed_sui = coin::mint_for_testing<SUI>(1_000_000_000, scenario.ctx());
        agent_tunnel::open_tunnel<MOCK_MEME>(b"agent-pk", seed_sui, cap, scenario.ctx());
    };

    scenario.next_tx(ATTACKER);
    {
        let tunnel = scenario.take_shared<BondingCurveTunnel<MOCK_MEME>>();
        agent_tunnel::close_tunnel(tunnel, ATTACKER, scenario.ctx());
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 6, location = memcoin_protocol::agent_tunnel)]
fun test_creator_cannot_rug_pull_after_external_trade() {
    let mut scenario = ts::begin(CREATOR);
    {
        let cap = coin::create_treasury_cap_for_testing<MOCK_MEME>(scenario.ctx());
        let seed_sui = coin::mint_for_testing<SUI>(1_000_000_000, scenario.ctx());
        agent_tunnel::open_tunnel<MOCK_MEME>(b"agent-pk", seed_sui, cap, scenario.ctx());
    };

    scenario.next_tx(TRADER);
    {
        let mut tunnel = scenario.take_shared<BondingCurveTunnel<MOCK_MEME>>();
        let pay = coin::mint_for_testing<SUI>(500_000_000, scenario.ctx());
        let bought = agent_tunnel::buy_from_curve(&mut tunnel, pay, 1, scenario.ctx());
        coin::burn_for_testing(bought);
        ts::return_shared(tunnel);
    };

    // Creator attempts to close tunnel after trader bought -> MUST ABORT with ETunnelHasTrades (6)
    scenario.next_tx(CREATOR);
    {
        let tunnel = scenario.take_shared<BondingCurveTunnel<MOCK_MEME>>();
        agent_tunnel::close_tunnel(tunnel, CREATOR, scenario.ctx());
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 0, location = memcoin_protocol::agent_policy)]
fun test_agent_policy_prevents_u64_overflow() {
    let mut scenario = ts::begin(CREATOR);
    let mut policy = agent_policy::create_risk_policy(b"agent", 10_000, scenario.ctx());
    agent_policy::validate_agent_trade(&mut policy, 5_000);
    // Adding u64::MAX would overflow u64 if not widened to u128; must cleanly abort with EExceedsRiskLimit (0)
    agent_policy::validate_agent_trade(&mut policy, 18_446_744_073_709_551_615u64);
    transfer::public_transfer(policy, CREATOR);
    scenario.end();
}
