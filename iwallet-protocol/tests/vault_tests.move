#[test_only]
module iwallet::vault_tests;

use std::string;
use sui::bcs;
use sui::clock;
use sui::coin;
use sui::hash::keccak256;
use sui::sui::SUI;
use sui::test_scenario;
use iwallet::vault::{Self, Vault};

public struct TEST_USDC has drop {}
public struct FAKE_COIN has drop {}

public struct DemoNft has key, store {
    id: UID,
    label: string::String,
}

fun sample_vk_bytes(): vector<u8> {
    x"0e7fd6346a2d7372f6707d8f937eeabd468ae3ca44dab35ffc96fbb3f1990c9a386eb857466905f67c357d83b32285a650853057a3a1670708003a38354c8a15090eeff3a2500e3fca62d6bc25cf7b747e016425b22f0ce0c71e702435db0d99edf692d95cbdde46ddda5ef7d422436779445c5e66006a42761e1f12efde0018c212f3aeb785e49712e7a9353349aaf1255dfb31b7bf60723a480d9293938e1961f8174103ab0098cccb74c4eb9eed74a532443c22715d24e54989368b7abd259998b8a815edb23de6348a095bbb1c65b137042d80b1820c54c1a45d2d24841a03000000000000003191131a07ab8c85a406cb1c9bad57990338ea7221e5c479028c5d76d151018ba3d8deeb1dfcbbe227c8398bf6111ab4784affe516f65a152d42d98beaa5370d399e71aa20326df97034e5024c0d236326955fb395b8a041ca9716e13c786e9c"
}

fun sample_identity_hash(): vector<u8> {
    x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f"
}

#[test]
fun test_vault_deposit_canonical_isolation_and_owner_withdraw() {
    let gas_station = @0xA11CE;
    let passkey_owner = @0xB0B;
    let attacker = @0xBAD;
    let mut scenario = test_scenario::begin(gas_station);

    {
        let ctx = test_scenario::ctx(&mut scenario);
        let _addr = vault::create_vault(
            string::utf8(b"alice_agent"),
            passkey_owner,
            sample_identity_hash(),
            sample_vk_bytes(),
            500_000_000,
            100_000_000,
            vector[],
            vector[],
            9_999_999_999_999,
            ctx,
        );
    };

    // Attacker deposits FAKE_COIN first — must NOT poison SUI's canonical Bag slot!
    test_scenario::next_tx(&mut scenario, attacker);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let fake = coin::mint_for_testing<FAKE_COIN>(1, test_scenario::ctx(&mut scenario));
        vault::deposit_coin(&mut v, fake);
        assert!(vault::staged_balance<FAKE_COIN>(&v) == 1, 0);
        assert!(vault::staged_balance<SUI>(&v) == 0, 1);
        test_scenario::return_shared(v);
    };

    test_scenario::next_tx(&mut scenario, gas_station);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let deposit_sui = coin::mint_for_testing<SUI>(250_000_000, test_scenario::ctx(&mut scenario));
        let deposit_usdc = coin::mint_for_testing<TEST_USDC>(10_000_000, test_scenario::ctx(&mut scenario));
        vault::deposit_coin(&mut v, deposit_sui);
        vault::deposit_coin(&mut v, deposit_usdc);
        assert!(vault::staged_balance<SUI>(&v) == 250_000_000, 2);
        assert!(vault::staged_balance<TEST_USDC>(&v) == 10_000_000, 3);
        test_scenario::return_shared(v);
    };

    test_scenario::next_tx(&mut scenario, passkey_owner);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let withdrawn = vault::owner_withdraw<SUI>(&mut v, 100_000_000, test_scenario::ctx(&mut scenario));
        assert!(withdrawn.value() == 100_000_000, 4);
        assert!(vault::staged_balance<SUI>(&v) == 150_000_000, 5);
        coin::burn_for_testing(withdrawn);
        test_scenario::return_shared(v);
    };

    test_scenario::end(scenario);
}

#[test]
#[expected_failure(abort_code = vault::EDailyLimitExceeded)]
fun test_enforced_daily_limit_aborts_before_proof_check() {
    let gas_station = @0xA11CE;
    let passkey_owner = @0xB0B;
    let recipient = @0xCAFE;
    let mut scenario = test_scenario::begin(gas_station);

    {
        vault::create_vault(
            string::utf8(b"guardrail_agent"),
            passkey_owner,
            sample_identity_hash(),
            sample_vk_bytes(),
            1_000_000_000, // 1 SUI total budget cap
            100_000_000,   // 0.1 SUI strict 24h daily limit!
            vector[],
            vector[],
            9_999_999_999_999,
            test_scenario::ctx(&mut scenario),
        );
    };

    test_scenario::next_tx(&mut scenario, gas_station);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let clk = clock::borrow();
        let deposit = coin::mint_for_testing<SUI>(500_000_000, test_scenario::ctx(&mut scenario));
        vault::deposit_coin(&mut v, deposit);

        // Attempting to pull 0.2 SUI (> 0.1 SUI daily limit, even though < 1 SUI budget cap) MUST abort with EDailyLimitExceeded!
        let c = vault::withdraw_with_proof<SUI>(
            &mut v,
            vector[],
            vector[],
            x"01020304",
            200_000_000,
            option::none(),
            recipient,
            clk,
            test_scenario::ctx(&mut scenario),
        );
        coin::burn_for_testing(c);
        test_scenario::return_shared(v);
    };

    test_scenario::end(scenario);
}

#[test]
#[expected_failure(abort_code = vault::EPolicyPaused)]
fun test_pause_circuit_breaker_halts_even_trusted_recipients() {
    let gas_station = @0xA11CE;
    let passkey_owner = @0xB0B;
    let trusted_friend = @0xF00D;
    let mut scenario = test_scenario::begin(gas_station);

    {
        vault::create_vault(
            string::utf8(b"circuit_breaker"),
            passkey_owner,
            sample_identity_hash(),
            sample_vk_bytes(),
            1_000_000_000,
            500_000_000,
            vector[],
            vector[trusted_friend],
            9_999_999_999_999,
            test_scenario::ctx(&mut scenario),
        );
    };

    // Owner triggers emergency pause circuit breaker
    test_scenario::next_tx(&mut scenario, passkey_owner);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        vault::pause_policy(&mut v, test_scenario::ctx(&mut scenario));
        let (exists, paused, _, _, _, _, _, _) = vault::policy_status(&v);
        assert!(exists && paused, 1);
        test_scenario::return_shared(v);
    };

    // Autonomous withdrawal to even a trusted recipient MUST abort with EPolicyPaused!
    test_scenario::next_tx(&mut scenario, gas_station);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let clk = clock::borrow();
        let c = vault::withdraw_with_proof<SUI>(
            &mut v,
            vector[],
            vector[],
            x"deadbeef",
            10_000_000,
            option::none(),
            trusted_friend,
            clk,
            test_scenario::ctx(&mut scenario),
        );
        coin::burn_for_testing(c);
        test_scenario::return_shared(v);
    };

    test_scenario::end(scenario);
}

#[test]
#[expected_failure(abort_code = vault::EIntentMismatch)]
fun test_cross_token_intent_hash_replay_rejected() {
    let gas_station = @0xA11CE;
    let passkey_owner = @0xB0B;
    let recipient = @0xCAFE;
    let mut scenario = test_scenario::begin(gas_station);
    {
        vault::create_vault(
            string::utf8(b"replay_guard"),
            passkey_owner,
            sample_identity_hash(),
            sample_vk_bytes(),
            1_000_000_000,
            500_000_000,
            vector[],
            vector[],
            9_999_999_999_999,
            test_scenario::ctx(&mut scenario),
        );
    };

    test_scenario::next_tx(&mut scenario, gas_station);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let clk = clock::borrow();
        let deposit = coin::mint_for_testing<TEST_USDC>(50_000_000, test_scenario::ctx(&mut scenario));
        vault::deposit_coin(&mut v, deposit);

        // Public inputs bound to SUI replayed against TEST_USDC MUST abort with EIntentMismatch
        let nonce = x"0102030405060708090a0b0c0d0e0f10";
        let amount: u64 = 10_000_000;
        let sui_key = vault::canonical_coin_key<SUI>();
        let mut sui_intent = vector[];
        vector::append(&mut sui_intent, nonce);
        vector::append(&mut sui_intent, bcs::to_bytes(&amount));
        vector::append(&mut sui_intent, bcs::to_bytes(&recipient));
        vector::append(&mut sui_intent, *sui_key.as_bytes());
        let mut h = keccak256(&sui_intent);
        let fb = vector::borrow_mut(&mut h, 0);
        *fb = *fb & 0x1F;
        vector::reverse(&mut h);

        let mut pub_inputs = vector[];
        vector::append(&mut pub_inputs, sample_identity_hash());
        vector::append(&mut pub_inputs, h);

        let c = vault::withdraw_with_proof<TEST_USDC>(
            &mut v,
            vector[],
            pub_inputs,
            nonce,
            amount,
            option::none(),
            recipient,
            clk,
            test_scenario::ctx(&mut scenario),
        );
        coin::burn_for_testing(c);
        test_scenario::return_shared(v);
    };

    test_scenario::end(scenario);
}

#[test]
fun test_per_coin_daily_policy_pause_resume_and_rotation() {
    let gas_station = @0xA11CE;
    let passkey_owner = @0xB0B;
    let trusted_friend = @0xF00D;
    let mut scenario = test_scenario::begin(gas_station);

    {
        vault::create_vault(
            string::utf8(b"alice_agent"),
            passkey_owner,
            sample_identity_hash(),
            sample_vk_bytes(),
            500_000_000,
            250_000_000,
            vector[],
            vector[trusted_friend],
            9_999_999_999_999,
            test_scenario::ctx(&mut scenario),
        );
    };

    test_scenario::next_tx(&mut scenario, passkey_owner);
    let b1 = scenario.ctx_builder().set_clock_timestamp(1_000);
    scenario.next_with_context(b1);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let clk = clock::borrow();

        assert!(vault::is_trusted_recipient(&v, trusted_friend, clk), 10);
        vault::add_trusted_recipient(&mut v, trusted_friend, 2_000, test_scenario::ctx(&mut scenario));
        assert!(vault::is_trusted_recipient(&v, trusted_friend, clk), 11);

        // Pause and resume preserve limits
        vault::pause_policy(&mut v, test_scenario::ctx(&mut scenario));
        let (_, paused1, cap1, _, daily1, _, _, _) = vault::policy_status(&v);
        assert!(paused1 && cap1 == 500_000_000 && daily1 == 250_000_000, 12);

        vault::resume_policy(&mut v, test_scenario::ctx(&mut scenario));
        let (_, paused2, _, _, _, _, _, _) = vault::policy_status(&v);
        assert!(!paused2, 13);

        test_scenario::return_shared(v);
    };

    let b2 = scenario.ctx_builder().set_clock_timestamp(3_000);
    scenario.next_with_context(b2);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let clk = clock::borrow();
        assert!(!vault::is_trusted_recipient(&v, trusted_friend, clk), 14);

        // Per-coin policy with both total cap and 24h daily cap
        vault::set_coin_policy<TEST_USDC>(&mut v, 200_000_000, 50_000_000, 9_999_999, test_scenario::ctx(&mut scenario));
        let (exists, cap, spent, daily, spent_today, _, exp) = vault::coin_policy<TEST_USDC>(&v);
        assert!(exists && cap == 200_000_000 && spent == 0 && daily == 50_000_000 && spent_today == 0 && exp == 9_999_999, 15);

        // Update both total cap and daily limit incrementally
        vault::update_policy(
            option::some(@0x1234),
            option::some(8_888_888),
            option::some(750_000_000),
            option::some(300_000_000),
            &mut v,
            test_scenario::ctx(&mut scenario),
        );
        let (_, _, upd_cap, _, upd_daily, _, _, upd_exp) = vault::policy_status(&v);
        assert!(upd_cap == 750_000_000 && upd_daily == 300_000_000 && upd_exp == 8_888_888, 16);

        vault::remove_allow_recipient(&mut v, @0x1234, test_scenario::ctx(&mut scenario));

        let new_hash = x"1111111111111111111111111111111111111111111111111111111111111111";
        vault::rotate_identity_hash(&mut v, new_hash, test_scenario::ctx(&mut scenario));
        assert!(vault::identity_hash(&v) == new_hash, 17);

        test_scenario::return_shared(v);
    };

    test_scenario::end(scenario);
}

#[test]
fun test_unstage_and_object_custody_owner_escape() {
    let gas_station = @0xA11CE;
    let passkey_owner = @0xB0B;
    let mut scenario = test_scenario::begin(gas_station);
    {
        vault::create_vault(
            string::utf8(b"nft_vault"),
            passkey_owner,
            sample_identity_hash(),
            sample_vk_bytes(),
            500_000_000,
            250_000_000,
            vector[],
            vector[],
            9_999_999_999_999,
            test_scenario::ctx(&mut scenario),
        );
    };

    test_scenario::next_tx(&mut scenario, gas_station);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        let c = coin::mint_for_testing<SUI>(300_000_000, test_scenario::ctx(&mut scenario));
        vault::deposit_coin(&mut v, c);
        vault::unstage_to_vault_address<SUI>(&mut v, test_scenario::ctx(&mut scenario));
        assert!(vault::staged_balance<SUI>(&v) == 0, 20);

        let nft = DemoNft { id: object::new(test_scenario::ctx(&mut scenario)), label: string::utf8(b"Pass #1") };
        vault::return_object_to_vault(&mut v, nft);
        test_scenario::return_shared(v);
    };

    test_scenario::next_tx(&mut scenario, passkey_owner);
    {
        let mut v = test_scenario::take_shared<Vault>(&scenario);
        // Pause policy — owner escape hatches MUST still succeed!
        vault::pause_policy(&mut v, test_scenario::ctx(&mut scenario));

        let recv = test_scenario::most_recent_receiving_ticket<DemoNft>(&object::id(&v));
        let nft = vault::owner_receive_object(&mut v, recv, test_scenario::ctx(&mut scenario));
        assert!(nft.label == string::utf8(b"Pass #1"), 21);
        let DemoNft { id, label: _ } = nft;
        id.delete();

        let sui_ticket = test_scenario::most_recent_receiving_ticket<coin::Coin<SUI>>(&object::id(&v));
        vault::receive_coin(&mut v, sui_ticket);
        let pulled = vault::owner_withdraw<SUI>(&mut v, 300_000_000, test_scenario::ctx(&mut scenario));
        assert!(pulled.value() == 300_000_000, 22);
        coin::burn_for_testing(pulled);
        test_scenario::return_shared(v);
    };

    test_scenario::end(scenario);
}
