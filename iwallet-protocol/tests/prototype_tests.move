#[test_only]
module iwallet::prototype_tests {
    use std::string;
    use sui::coin;
    use sui::sui::SUI;
    use sui::test_scenario;
    use iwallet::prototype::{Self, IIdentityV2};

    public struct TEST_USDC has drop {}

    fun sample_vk_bytes(): vector<u8> {
        x"0e7fd6346a2d7372f6707d8f937eeabd468ae3ca44dab35ffc96fbb3f1990c9a386eb857466905f67c357d83b32285a650853057a3a1670708003a38354c8a15090eeff3a2500e3fca62d6bc25cf7b747e016425b22f0ce0c71e702435db0d99edf692d95cbdde46ddda5ef7d422436779445c5e66006a42761e1f12efde0018c212f3aeb785e49712e7a9353349aaf1255dfb31b7bf60723a480d9293938e1961f8174103ab0098cccb74c4eb9eed74a532443c22715d24e54989368b7abd259998b8a815edb23de6348a095bbb1c65b137042d80b1820c54c1a45d2d24841a03000000000000003191131a07ab8c85a406cb1c9bad57990338ea7221e5c479028c5d76d151018ba3d8deeb1dfcbbe227c8398bf6111ab4784affe516f65a152d42d98beaa5370d399e71aa20326df97034e5024c0d236326955fb395b8a041ca9716e13c786e9c"
    }

    #[test]
    fun test_iidentity_v2_deposit_link_and_owner_withdraw() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let sui_key = string::utf8(b"0x2::sui::SUI");
            let deposit = coin::mint_for_testing<SUI>(250_000_000, test_scenario::ctx(&mut scenario));
            prototype::deposit_coin_v2(&mut identity, sui_key, deposit);
            assert!(prototype::staged_balance_v2<SUI>(&identity, sui_key) == 250_000_000, 0);

            prototype::link_transaction_v2(
                &mut identity,
                string::utf8(b"suins"),
                string::utf8(b"register_subdomain"),
                string::utf8(b"alice.iwallet.sui"),
                test_scenario::ctx(&mut scenario),
            );
            test_scenario::return_shared(identity);
        };

        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let sui_key = string::utf8(b"0x2::sui::SUI");
            let withdrawn = prototype::owner_withdraw_v2<SUI>(
                &mut identity,
                100_000_000,
                sui_key,
                test_scenario::ctx(&mut scenario),
            );
            assert!(withdrawn.value() == 100_000_000, 1);
            assert!(prototype::staged_balance_v2<SUI>(&identity, sui_key) == 150_000_000, 2);
            coin::burn_for_testing(withdrawn);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    fun test_iidentity_v3_per_coin_policy_lifecycle() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);

            let (exists_before, cap_before, spent_before, _) = prototype::coin_policy_v3<TEST_USDC>(&identity);
            assert!(!exists_before && cap_before == 0 && spent_before == 0, 10);

            // Set initial 50 USDC limit (6 decimals = 50_000_000)
            prototype::set_coin_policy_v3<TEST_USDC>(
                &mut identity,
                50_000_000,
                9_999_999_999_999,
                test_scenario::ctx(&mut scenario),
            );
            let (exists_after, cap_after, spent_after, exp_after) = prototype::coin_policy_v3<TEST_USDC>(&identity);
            assert!(exists_after, 11);
            assert!(cap_after == 50_000_000, 12);
            assert!(spent_after == 0, 13);
            assert!(exp_after == 9_999_999_999_999, 14);

            // Update existing per-coin limit to 150 USDC
            prototype::set_coin_policy_v3<TEST_USDC>(
                &mut identity,
                150_000_000,
                9_999_999_999_999,
                test_scenario::ctx(&mut scenario),
            );
            let (exists_upd, cap_upd, _, _) = prototype::coin_policy_v3<TEST_USDC>(&identity);
            assert!(exists_upd && cap_upd == 150_000_000, 15);

            // SUI fallback remains unset unless explicitly customized
            let (sui_custom, _, _, _) = prototype::coin_policy_v3<SUI>(&identity);
            assert!(!sui_custom, 16);

            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::ENotOwner)]
    fun test_iidentity_v3_set_coin_policy_requires_owner() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::set_coin_policy_v3<TEST_USDC>(
                &mut identity,
                50_000_000,
                9_999_999_999_999,
                test_scenario::ctx(&mut scenario),
            );
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    fun test_iidentity_v6_rotate_identity_hash_preserves_vault_and_balances() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let old_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";
        let new_hash = x"11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                old_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let sui_key = string::utf8(b"0x2::sui::SUI");
            let deposit = coin::mint_for_testing<SUI>(300_000_000, test_scenario::ctx(&mut scenario));
            prototype::deposit_coin_v2(&mut identity, sui_key, deposit);
            assert!(prototype::identity_hash_v2(&identity) == old_hash, 20);
            test_scenario::return_shared(identity);
        };

        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let sui_key = string::utf8(b"0x2::sui::SUI");
            prototype::rotate_identity_hash_v6(
                &mut identity,
                new_hash,
                test_scenario::ctx(&mut scenario),
            );
            assert!(prototype::identity_hash_v2(&identity) == new_hash, 21);
            assert!(prototype::staged_balance_v2<SUI>(&identity, sui_key) == 300_000_000, 22);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::ENotOwner)]
    fun test_iidentity_v6_rotate_identity_hash_requires_owner() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let old_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";
        let new_hash = x"11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                old_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::rotate_identity_hash_v6(
                &mut identity,
                new_hash,
                test_scenario::ctx(&mut scenario),
            );
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::EInvalidIdentityHash)]
    fun test_iidentity_v6_rotate_identity_hash_rejects_bad_length() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let old_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                old_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::rotate_identity_hash_v6(
                &mut identity,
                x"1234",
                test_scenario::ctx(&mut scenario),
            );
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::EInvalidIdentityHash)]
    fun test_iidentity_v6_rotate_identity_hash_rejects_same_hash() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let old_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                old_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::rotate_identity_hash_v6(
                &mut identity,
                old_hash,
                test_scenario::ctx(&mut scenario),
            );
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    fun test_iidentity_v6_return_coin_and_unstage_to_vault_address() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        let vault_addr = {
            let ctx = test_scenario::ctx(&mut scenario);
            prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            )
        };

        // Stage a legacy Bag balance AND return a non-zero + zero coin directly to the vault address
        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let sui_key = string::utf8(b"0x2::sui::SUI");
            let legacy_deposit = coin::mint_for_testing<SUI>(400_000_000, test_scenario::ctx(&mut scenario));
            prototype::deposit_coin_v2(&mut identity, sui_key, legacy_deposit);
            assert!(prototype::staged_balance_v2<SUI>(&identity, sui_key) == 400_000_000, 30);

            // Unstage legacy Bag balance directly onto IIdentityV2's own Sui address
            prototype::unstage_to_vault_address_v6<SUI>(
                &mut identity,
                sui_key,
                test_scenario::ctx(&mut scenario),
            );
            assert!(prototype::staged_balance_v2<SUI>(&identity, sui_key) == 0, 31);
            assert!(!prototype::has_staged_balance_v2(&identity, sui_key), 32);

            // Calling unstage on a missing key is a safe no-op
            prototype::unstage_to_vault_address_v6<SUI>(
                &mut identity,
                sui_key,
                test_scenario::ctx(&mut scenario),
            );

            // return_coin_to_vault_v6 destroys 0-value coins cleanly and transfers non-zero coins to vault_addr
            let zero_coin = coin::zero<SUI>(test_scenario::ctx(&mut scenario));
            prototype::return_coin_to_vault_v6(&mut identity, zero_coin);

            let swap_proceeds = coin::mint_for_testing<SUI>(250_000_000, test_scenario::ctx(&mut scenario));
            prototype::return_coin_to_vault_v6(&mut identity, swap_proceeds);

            test_scenario::return_shared(identity);
        };

        // Verify both coins now live directly at `vault_addr` (visible on Suiscan Account)
        // and can still be received & withdrawn ONLY through IIdentityV2
        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let sui_key = string::utf8(b"0x2::sui::SUI");
            let mut coin_ids = test_scenario::ids_for_address<coin::Coin<SUI>>(vault_addr);
            assert!(vector::length(&coin_ids) == 2, 32);
            while (!vector::is_empty(&coin_ids)) {
                let cid = vector::pop_back(&mut coin_ids);
                let recv = test_scenario::receiving_ticket_by_id<coin::Coin<SUI>>(cid);
                prototype::receive_coin_v2(&mut identity, sui_key, recv);
            };
            assert!(prototype::staged_balance_v2<SUI>(&identity, sui_key) == 650_000_000, 33);

            let swept = prototype::owner_withdraw_v2<SUI>(
                &mut identity,
                650_000_000,
                sui_key,
                test_scenario::ctx(&mut scenario),
            );
            assert!(coin::value(&swept) == 650_000_000, 34);
            sui::transfer::public_transfer(swept, passkey_owner);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    public struct DummyNft has key, store {
        id: sui::object::UID,
        label: std::string::String,
    }

    #[test]
    fun test_iidentity_v7_object_custody_and_owner_receive() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        // Verify deterministic little-endian 64-bit tag derivation matches TypeScript BCS u64
        let sample_id = sui::object::id_from_address(@0x0102030405060708000000000000000000000000000000000000000000000000);
        assert!(prototype::object_id_tag_v7(sample_id) == 0x0807060504030201u64, 40);

        let vault_addr = {
            let ctx = test_scenario::ctx(&mut scenario);
            prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            )
        };

        // Mint an NFT and settle directly onto IIdentityV2's own Sui address (`AddressOwner(vault_addr)`)
        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let nft = DummyNft {
                id: sui::object::new(test_scenario::ctx(&mut scenario)),
                label: string::utf8(b"test2 #1"),
            };
            prototype::return_object_to_vault_v7(&mut identity, nft);
            test_scenario::return_shared(identity);
        };

        // Verify the NFT lives directly at `vault_addr` and the Passkey owner can withdraw it
        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let mut nft_ids = test_scenario::ids_for_address<DummyNft>(vault_addr);
            assert!(vector::length(&nft_ids) == 1, 41);
            let nid = vector::pop_back(&mut nft_ids);
            let recv = test_scenario::receiving_ticket_by_id<DummyNft>(nid);
            let nft = prototype::owner_receive_object_v7(&mut identity, recv, test_scenario::ctx(&mut scenario));
            assert!(nft.label == string::utf8(b"test2 #1"), 42);
            sui::transfer::public_transfer(nft, passkey_owner);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::ENotOwner)]
    fun test_iidentity_v7_owner_receive_rejects_non_owner() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        let vault_addr = {
            let ctx = test_scenario::ctx(&mut scenario);
            prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            )
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let nft = DummyNft {
                id: sui::object::new(test_scenario::ctx(&mut scenario)),
                label: string::utf8(b"vault nft"),
            };
            prototype::return_object_to_vault_v7(&mut identity, nft);
            test_scenario::return_shared(identity);
        };

        // Gas station (non-owner) must be rejected by owner_receive_object_v7
        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let mut nft_ids = test_scenario::ids_for_address<DummyNft>(vault_addr);
            let nid = vector::pop_back(&mut nft_ids);
            let recv = test_scenario::receiving_ticket_by_id<DummyNft>(nid);
            let nft = prototype::owner_receive_object_v7(&mut identity, recv, test_scenario::ctx(&mut scenario));
            sui::transfer::public_transfer(nft, gas_station);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::EIntentMismatch)]
    fun test_iidentity_v7_withdraw_with_proof_rejects_mismatched_intent() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        let vault_addr = {
            let ctx = test_scenario::ctx(&mut scenario);
            prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_agent"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            )
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let nft = DummyNft {
                id: sui::object::new(test_scenario::ctx(&mut scenario)),
                label: string::utf8(b"zk protected"),
            };
            prototype::return_object_to_vault_v7(&mut identity, nft);
            test_scenario::return_shared(identity);
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let clock = sui::clock::create_for_testing(test_scenario::ctx(&mut scenario));
            let mut nft_ids = test_scenario::ids_for_address<DummyNft>(vault_addr);
            let nid = vector::pop_back(&mut nft_ids);
            let recv = test_scenario::receiving_ticket_by_id<DummyNft>(nid);
            let nft = prototype::withdraw_object_with_proof_v7(
                &mut identity,
                vector[0u8],
                vector[0u8], // bogus public_inputs -> must abort with EIntentMismatch
                x"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
                recv,
                @0xCAFE,
                &clock,
            );
            sui::transfer::public_transfer(nft, @0xCAFE);
            sui::clock::destroy_for_testing(clock);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    fun test_iidentity_v8_trusted_allowlist_lifecycle_and_seeding() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let treasury = @0xCAFE;
        let temporary = @0xBEEF;
        let random_addr = @0xDEAD;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        // 1. Seed gas_station as default trusted recipient on vault creation
        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v8(
                string::utf8(b"alice_v8"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                vector[gas_station],
                9_999_999_999_999,
                ctx,
            );
        };

        // 2. Owner inspects seeded trust, adds permanent + expiring trusted recipients, then removes
        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let mut clock = sui::clock::create_for_testing(test_scenario::ctx(&mut scenario));
            sui::clock::set_for_testing(&mut clock, 500);

            assert!(prototype::is_trusted_recipient_v8(&identity, gas_station, &clock), 100);
            assert!(!prototype::is_trusted_recipient_v8(&identity, treasury, &clock), 101);
            assert!(!prototype::is_trusted_recipient_v8(&identity, random_addr, &clock), 102);

            // Add permanent trusted recipient (expiration_ms = 0) and short-lived one (1_000)
            prototype::add_trusted_recipient_v8(&mut identity, treasury, 0, test_scenario::ctx(&mut scenario));
            prototype::add_trusted_recipient_v8(&mut identity, temporary, 1_000, test_scenario::ctx(&mut scenario));
            assert!(prototype::is_trusted_recipient_v8(&identity, treasury, &clock), 103);
            assert!(prototype::is_trusted_recipient_v8(&identity, temporary, &clock), 104);

            // Advance clock past temporary expiry -> temporary expires, permanent stays active
            sui::clock::set_for_testing(&mut clock, 1_001);
            assert!(prototype::is_trusted_recipient_v8(&identity, treasury, &clock), 105);
            assert!(!prototype::is_trusted_recipient_v8(&identity, temporary, &clock), 106);

            // Owner can remove seeded gas_station or treasury anytime
            prototype::remove_trusted_recipient_v8(&mut identity, gas_station, test_scenario::ctx(&mut scenario));
            assert!(!prototype::is_trusted_recipient_v8(&identity, gas_station, &clock), 107);

            // Batch-add restores multiple trusted recipients at once
            prototype::set_trusted_recipients_v8(
                &mut identity,
                vector[gas_station, random_addr],
                0,
                test_scenario::ctx(&mut scenario),
            );
            assert!(prototype::is_trusted_recipient_v8(&identity, gas_station, &clock), 108);
            assert!(prototype::is_trusted_recipient_v8(&identity, random_addr, &clock), 109);

            sui::clock::destroy_for_testing(clock);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::ENotOwner)]
    fun test_iidentity_v8_add_trusted_rejects_non_owner() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v2(
                string::utf8(b"alice_v8"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                9_999_999_999_999,
                ctx,
            );
        };

        // Non-owner (gas_station) must be rejected by add_trusted_recipient_v8
        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::add_trusted_recipient_v8(&mut identity, @0xCAFE, 0, test_scenario::ctx(&mut scenario));
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::ENotOwner)]
    fun test_iidentity_v8_remove_trusted_rejects_non_owner() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v8(
                string::utf8(b"alice_v8"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                vector[gas_station],
                9_999_999_999_999,
                ctx,
            );
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::remove_trusted_recipient_v8(&mut identity, gas_station, test_scenario::ctx(&mut scenario));
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::EIntentMismatch)]
    fun test_iidentity_v8_trusted_recipient_bypasses_budget_cap_to_zk_verification() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let trusted_dest = @0xCAFE;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        // 0.5 SUI agent cap, trusted_dest on V8 trusted allowlist
        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v8(
                string::utf8(b"alice_v8"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                vector[trusted_dest],
                9_999_999_999_999,
                ctx,
            );
        };

        // Attempting 10 SUI (20x over 0.5 SUI cap) to trusted_dest MUST bypass EBudgetExceeded
        // and reach Groth16 intent verification (EIntentMismatch with dummy inputs).
        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let clock = sui::clock::create_for_testing(test_scenario::ctx(&mut scenario));
            let c = prototype::withdraw_with_proof_v2<SUI>(
                &mut identity,
                vector[0u8],
                vector[0u8],
                x"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
                10_000_000_000, // 10 SUI > 0.5 SUI cap
                option::none(),
                trusted_dest,
                string::utf8(b"0x2::sui::SUI"),
                &clock,
                test_scenario::ctx(&mut scenario),
            );
            coin::burn_for_testing(c);
            sui::clock::destroy_for_testing(clock);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::EBudgetExceeded)]
    fun test_iidentity_v8_untrusted_recipient_still_enforces_budget_cap() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let trusted_dest = @0xCAFE;
        let untrusted_dest = @0xDEAD;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v8(
                string::utf8(b"alice_v8"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                vector[trusted_dest],
                9_999_999_999_999,
                ctx,
            );
        };

        // Attempting 10 SUI to untrusted_dest MUST still abort with EBudgetExceeded
        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let clock = sui::clock::create_for_testing(test_scenario::ctx(&mut scenario));
            let c = prototype::withdraw_with_proof_v2<SUI>(
                &mut identity,
                vector[0u8],
                vector[0u8],
                x"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
                10_000_000_000,
                option::none(),
                untrusted_dest,
                string::utf8(b"0x2::sui::SUI"),
                &clock,
                test_scenario::ctx(&mut scenario),
            );
            coin::burn_for_testing(c);
            sui::clock::destroy_for_testing(clock);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }

    #[test]
    #[expected_failure(abort_code = prototype::EPolicyExpired)]
    fun test_iidentity_v8_revoked_policy_blocks_even_trusted_recipient() {
        let gas_station = @0xA11CE;
        let passkey_owner = @0xB0B;
        let trusted_dest = @0xCAFE;
        let mut scenario = test_scenario::begin(gas_station);
        let identity_hash = x"97d8b48e16ff7ec89977462f3e26382c3b802e7848ef8c835c8635cff749b80f";

        {
            let ctx = test_scenario::ctx(&mut scenario);
            let _addr = prototype::create_iidentity_for_owner_v8(
                string::utf8(b"alice_v8"),
                passkey_owner,
                identity_hash,
                sample_vk_bytes(),
                500_000_000,
                vector[],
                vector[trusted_dest],
                9_999_999_999_999,
                ctx,
            );
        };

        // Passkey owner revokes policy -> kill switch must stop even trusted_dest
        test_scenario::next_tx(&mut scenario, passkey_owner);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            prototype::revoke_policy_v2(&mut identity, test_scenario::ctx(&mut scenario));
            test_scenario::return_shared(identity);
        };

        test_scenario::next_tx(&mut scenario, gas_station);
        {
            let mut identity = test_scenario::take_shared<IIdentityV2>(&scenario);
            let clock = sui::clock::create_for_testing(test_scenario::ctx(&mut scenario));
            let c = prototype::withdraw_with_proof_v2<SUI>(
                &mut identity,
                vector[0u8],
                vector[0u8],
                x"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
                10_000_000_000,
                option::none(),
                trusted_dest,
                string::utf8(b"0x2::sui::SUI"),
                &clock,
                test_scenario::ctx(&mut scenario),
            );
            coin::burn_for_testing(c);
            sui::clock::destroy_for_testing(clock);
            test_scenario::return_shared(identity);
        };

        test_scenario::end(scenario);
    }
}
