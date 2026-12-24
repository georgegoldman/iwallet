#[test_only]
module iwallet_seal::zk_vault_tests;

use sui::clock;
use sui::test_scenario::{Self as ts};
use iwallet_seal::zk_vault::{Self, AutopilotPolicy, VaultPolicy};

const ADMIN: address = @0xA1;
const KEEPER: address = @0xB2;

fun begin_at(sender: address, ts_ms: u64): ts::Scenario {
    ts::begin_with_context(ts::ctx_builder_from_sender(sender).set_clock_timestamp(ts_ms))
}

#[test]
fun test_vault_policy_and_autopilot_policy_lifecycle() {
    let mut scenario = begin_at(ADMIN, 1_000);

    zk_vault::create(vector[], scenario.ctx());

    scenario.next_tx(ADMIN);
    {
        let mut policy = scenario.take_shared<VaultPolicy>();
        zk_vault::add_approved(&mut policy, KEEPER, scenario.ctx());
        let mut id = object::id(&policy).to_bytes();
        id.push_back(9);
        zk_vault::seal_approve(id, &policy, scenario.ctx());
        zk_vault::remove_approved(&mut policy, KEEPER, scenario.ctx());
        ts::return_shared(policy);
    };

    scenario.next_tx(ADMIN);
    {
        let session_id = object::id_from_address(@0xCAFE);
        zk_vault::create_autopilot_policy(KEEPER, session_id, 5_000, scenario.ctx());
    };

    scenario.next_tx(KEEPER);
    {
        let policy = scenario.take_shared<AutopilotPolicy>();
        let mut id = object::id(&policy).to_bytes();
        id.push_back(1);
        zk_vault::seal_approve_autopilot(id, &policy, clock::borrow(), scenario.ctx());
        ts::return_shared(policy);
    };

    scenario.end();
}

#[test]
#[expected_failure(abort_code = 5, location = iwallet_seal::zk_vault)]
fun test_rejects_zero_keeper_address() {
    let mut scenario = begin_at(ADMIN, 1_000);
    let session_id = object::id_from_address(@0xCAFE);
    zk_vault::create_autopilot_policy(@0x0, session_id, 5_000, scenario.ctx());
    scenario.end();
}

#[test]
#[expected_failure(abort_code = 5, location = iwallet_seal::zk_vault)]
fun test_rejects_zero_approved_address() {
    let mut scenario = begin_at(ADMIN, 1_000);
    zk_vault::create(vector[], scenario.ctx());
    scenario.next_tx(ADMIN);
    {
        let mut policy = scenario.take_shared<VaultPolicy>();
        zk_vault::add_approved(&mut policy, @0x0, scenario.ctx());
        ts::return_shared(policy);
    };
    scenario.end();
}
