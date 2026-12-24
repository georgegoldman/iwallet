#[test_only]
module nft_protocol::nft_protocol_tests;

use sui::coin;
use sui::kiosk::{Self, Kiosk, KioskOwnerCap};
use sui::sui::SUI;
use sui::test_scenario as ts;
use sui::transfer_policy::{Self, TransferPolicy, TransferPolicyCap};
use nft_protocol::collection::{Self, CollectionAdminCap, IWalletNft, NftCollection};
use nft_protocol::royalty_rule;

const ADMIN: address = @0xA;
const CREATOR: address = @0xB;
const BUYER: address = @0xC;

fun setup_protocol(scenario: &mut ts::Scenario) {
    ts::next_tx(scenario, ADMIN);
    {
        collection::init_for_testing(ts::ctx(scenario));
    };
    ts::next_tx(scenario, ADMIN);
    {
        let mut policy = ts::take_shared<TransferPolicy<IWalletNft>>(scenario);
        let policy_cap = ts::take_from_sender<TransferPolicyCap<IWalletNft>>(scenario);
        royalty_rule::add(&mut policy, &policy_cap);
        ts::return_to_sender(scenario, policy_cap);
        ts::return_shared(policy);
    };
}

#[test]
fun test_full_nft_kiosk_lifecycle_lock_manipulate_list_buy_and_withdraw() {
    let mut scenario = ts::begin(ADMIN);
    setup_protocol(&mut scenario);

    // 1. Creator creates a Kiosk and launches a collection (5% royalty, lock_in_kiosk_default = true)
    ts::next_tx(&mut scenario, CREATOR);
    {
        let (kiosk, cap) = kiosk::new(ts::ctx(&mut scenario));
        transfer::public_share_object(kiosk);
        transfer::public_transfer(cap, CREATOR);

        let admin_cap = collection::create_collection(
            CREATOR,
            b"Cyber Sui".to_string(),
            b"CSUI".to_string(),
            b"Cyberpunk collectibles on Sui".to_string(),
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=csui-cover".to_string(),
            100,
            100_000_000, // 0.1 SUI public mint
            500,         // 5% royalty
            true,        // lock_in_kiosk_default
            true,        // mutable_metadata
            ts::ctx(&mut scenario),
        );
        transfer::public_transfer(admin_cap, CREATOR);
    };

    // 2. Creator mints #1 and locks it straight into Creator's Kiosk, then manipulates traits IN-PLACE inside Kiosk!
    let nft_id: ID;
    ts::next_tx(&mut scenario, CREATOR);
    {
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let admin_cap = ts::take_from_sender<CollectionAdminCap>(&scenario);
        let policy = ts::take_shared<TransferPolicy<IWalletNft>>(&scenario);
        let mut creator_kiosk = ts::take_shared<Kiosk>(&scenario);
        let creator_kiosk_cap = ts::take_from_sender<KioskOwnerCap>(&scenario);

        let nft = collection::mint_nft(
            &mut coll,
            &admin_cap,
            b"Cyber Sui #1".to_string(),
            b"Genesis edition".to_string(),
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=csui-1",
            b"https://paywithiwallet.vercel.app/",
            b"Rare".to_string(),
            b"image/svg+xml".to_string(),
            false,
            b"".to_string(),
            vector[b"power".to_string()],
            vector[b"80".to_string()],
            ts::ctx(&mut scenario),
        );
        nft_id = object::id(&nft);
        assert!(collection::name(&nft) == &b"Cyber Sui #1".to_string(), 100);
        assert!(collection::description(&nft) == &b"Genesis edition".to_string(), 101);
        let _u = collection::url(&nft);
        let _w = collection::website(&nft);
        let _cu = collection::collection_url(&coll);

        kiosk::lock(&mut creator_kiosk, &creator_kiosk_cap, &policy, nft);
        assert!(kiosk::is_locked(&creator_kiosk, nft_id), 0);

        // Manipulate NFT IN-PLACE while locked inside Kiosk using kiosk::borrow_mut!
        let nft_mut = kiosk::borrow_mut<IWalletNft>(&mut creator_kiosk, &creator_kiosk_cap, nft_id);
        collection::mutate_metadata(
            nft_mut,
            &coll,
            b"Cyber Sui #1 Evolved".to_string(),
            b"Upgraded inside Kiosk".to_string(),
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=csui-1-evolved",
            b"Mythic".to_string(),
        );
        collection::set_attribute(nft_mut, &coll, b"power".to_string(), b"120".to_string());
        collection::set_attribute(nft_mut, &coll, b"element".to_string(), b"Lightning".to_string());
        collection::attach_accessory(
            nft_mut,
            &coll,
            b"weapon".to_string(),
            b"Plasma Sword".to_string(),
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=sword".to_string(),
            b"+25 ATK".to_string(),
            ts::ctx(&mut scenario),
        );
        assert!(collection::has_accessory(nft_mut, b"weapon".to_string()), 1);

        // List the locked NFT for 1 SUI (1_000_000_000 MIST)
        kiosk::list<IWalletNft>(&mut creator_kiosk, &creator_kiosk_cap, nft_id, 1_000_000_000);
        assert!(kiosk::is_listed(&creator_kiosk, nft_id), 2);

        ts::return_to_sender(&scenario, creator_kiosk_cap);
        ts::return_shared(creator_kiosk);
        ts::return_shared(policy);
        ts::return_to_sender(&scenario, admin_cap);
        ts::return_shared(coll);
    };

    // 3. Buyer creates a Kiosk and purchases the listed NFT, paying 1 SUI + 0.05 SUI royalty, auto-locked in Buyer's Kiosk!
    let creator_kiosk_id: ID;
    let buyer_kiosk_id: ID;
    ts::next_tx(&mut scenario, BUYER);
    {
        let mut creator_kiosk = ts::take_shared<Kiosk>(&scenario);
        creator_kiosk_id = object::id(&creator_kiosk);

        let (mut buyer_kiosk, buyer_cap) = kiosk::new(ts::ctx(&mut scenario));
        buyer_kiosk_id = object::id(&buyer_kiosk);

        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let policy = ts::take_shared<TransferPolicy<IWalletNft>>(&scenario);

        let price_coin = coin::mint_for_testing<SUI>(1_000_000_000, ts::ctx(&mut scenario));
        let royalty_coin = coin::mint_for_testing<SUI>(50_000_000, ts::ctx(&mut scenario));

        let (item, mut request) = kiosk::purchase<IWalletNft>(&mut creator_kiosk, nft_id, price_coin);
        royalty_rule::pay(&item, &mut request, &mut coll, royalty_coin);
        kiosk::lock(&mut buyer_kiosk, &buyer_cap, &policy, item);
        transfer_policy::confirm_request(&policy, request);

        assert!(kiosk::is_locked(&buyer_kiosk, nft_id), 3);
        assert!(collection::royalty_balance_value(&coll) == 50_000_000, 4);
        assert!(kiosk::profits_amount(&creator_kiosk) == 1_000_000_000, 5);

        transfer::public_share_object(buyer_kiosk);
        transfer::public_transfer(buyer_cap, BUYER);
        ts::return_shared(policy);
        ts::return_shared(coll);
        ts::return_shared(creator_kiosk);
    };

    // 4. Creator withdraws Kiosk sales profits (1 SUI) AND collection royalties (0.05 SUI)
    ts::next_tx(&mut scenario, CREATOR);
    {
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let admin_cap = ts::take_from_sender<CollectionAdminCap>(&scenario);
        let mut creator_kiosk = ts::take_shared_by_id<Kiosk>(&scenario, creator_kiosk_id);
        let creator_kiosk_cap = ts::take_from_sender<KioskOwnerCap>(&scenario);

        let kiosk_profits = kiosk::withdraw(
            &mut creator_kiosk,
            &creator_kiosk_cap,
            option::none(),
            ts::ctx(&mut scenario),
        );
        assert!(kiosk_profits.value() == 1_000_000_000, 6);
        coin::burn_for_testing(kiosk_profits);

        let royalty_coin = collection::withdraw_collection_proceeds(
            &mut coll,
            &admin_cap,
            0,
            ts::ctx(&mut scenario),
        );
        assert!(royalty_coin.value() == 50_000_000, 7);
        coin::burn_for_testing(royalty_coin);

        ts::return_to_sender(&scenario, creator_kiosk_cap);
        ts::return_shared(creator_kiosk);
        ts::return_to_sender(&scenario, admin_cap);
        ts::return_shared(coll);
    };

    // 5. Buyer detaches accessory and freezes metadata inside Buyer's Kiosk
    ts::next_tx(&mut scenario, BUYER);
    {
        let coll = ts::take_shared<NftCollection>(&scenario);
        let mut buyer_kiosk = ts::take_shared_by_id<Kiosk>(&scenario, buyer_kiosk_id);
        let buyer_cap = ts::take_from_sender<KioskOwnerCap>(&scenario);

        let nft_mut = kiosk::borrow_mut<IWalletNft>(&mut buyer_kiosk, &buyer_cap, nft_id);
        let detached = collection::detach_accessory(nft_mut, &coll, b"weapon".to_string());
        collection::burn_accessory(detached);
        assert!(!collection::has_accessory(nft_mut, b"weapon".to_string()), 8);

        collection::freeze_metadata(nft_mut);
        assert!(collection::is_metadata_frozen(nft_mut), 9);

        ts::return_to_sender(&scenario, buyer_cap);
        ts::return_shared(buyer_kiosk);
        ts::return_shared(coll);
    };

    ts::end(scenario);
}

#[test]
#[expected_failure(abort_code = collection::EMetadataImmutable)]
fun test_frozen_nft_cannot_be_mutated() {
    let mut scenario = ts::begin(ADMIN);
    setup_protocol(&mut scenario);

    ts::next_tx(&mut scenario, CREATOR);
    {
        let admin_cap = collection::create_collection(
            CREATOR,
            b"Immutable Art".to_string(),
            b"IART".to_string(),
            b"Frozen test".to_string(),
            b"https://api.dicebear.com/11.x/adventurer/svg?seed=iart".to_string(),
            10,
            0,
            0,
            false,
            true,
            ts::ctx(&mut scenario),
        );
        transfer::public_transfer(admin_cap, CREATOR);
    };

    ts::next_tx(&mut scenario, CREATOR);
    {
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let admin_cap = ts::take_from_sender<CollectionAdminCap>(&scenario);

        let mut nft = collection::mint_nft(
            &mut coll,
            &admin_cap,
            b"Art #1".to_string(),
            b"Desc".to_string(),
            b"https://api.dicebear.com/11.x/adventurer/svg?seed=art-1",
            b"https://paywithiwallet.vercel.app/",
            b"Common".to_string(),
            b"image/svg+xml".to_string(),
            false,
            b"".to_string(),
            vector[],
            vector[],
            ts::ctx(&mut scenario),
        );
        collection::freeze_metadata(&mut nft);
        // Must abort with EMetadataImmutable
        collection::set_attribute(&mut nft, &coll, b"hack".to_string(), b"fail".to_string());

        collection::burn_nft(nft);
        ts::return_to_sender(&scenario, admin_cap);
        ts::return_shared(coll);
    };

    ts::end(scenario);
}

#[test]
fun test_unlocked_place_take_and_burn() {
    let mut scenario = ts::begin(ADMIN);
    setup_protocol(&mut scenario);

    ts::next_tx(&mut scenario, CREATOR);
    {
        let (kiosk, cap) = kiosk::new(ts::ctx(&mut scenario));
        transfer::public_share_object(kiosk);
        transfer::public_transfer(cap, CREATOR);

        let admin_cap = collection::create_collection(
            CREATOR,
            b"Open Passes".to_string(),
            b"PASS".to_string(),
            b"Unlocked passes".to_string(),
            b"https://api.dicebear.com/11.x/glass/svg?seed=pass".to_string(),
            0,
            0,
            0,
            false,
            true,
            ts::ctx(&mut scenario),
        );
        transfer::public_transfer(admin_cap, CREATOR);
    };

    ts::next_tx(&mut scenario, CREATOR);
    {
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let admin_cap = ts::take_from_sender<CollectionAdminCap>(&scenario);
        let mut creator_kiosk = ts::take_shared<Kiosk>(&scenario);
        let creator_kiosk_cap = ts::take_from_sender<KioskOwnerCap>(&scenario);

        let nft = collection::mint_nft(
            &mut coll,
            &admin_cap,
            b"Pass #1".to_string(),
            b"Unlocked pass".to_string(),
            b"https://api.dicebear.com/11.x/glass/svg?seed=pass-1",
            b"https://paywithiwallet.vercel.app/",
            b"Standard".to_string(),
            b"image/svg+xml".to_string(),
            false,
            b"".to_string(),
            vector[],
            vector[],
            ts::ctx(&mut scenario),
        );
        let id = object::id(&nft);
        kiosk::place(&mut creator_kiosk, &creator_kiosk_cap, nft);
        assert!(!kiosk::is_locked(&creator_kiosk, id), 0);

        let taken = kiosk::take<IWalletNft>(&mut creator_kiosk, &creator_kiosk_cap, id);
        collection::burn_nft(taken);

        ts::return_to_sender(&scenario, creator_kiosk_cap);
        ts::return_shared(creator_kiosk);
        ts::return_to_sender(&scenario, admin_cap);
        ts::return_shared(coll);
    };

    ts::end(scenario);
}

#[test]
fun test_public_mint_by_other_user_and_creator_proceeds() {
    let mut scenario = ts::begin(ADMIN);
    setup_protocol(&mut scenario);

    // 1. CREATOR launches a public collection with 0.25 SUI public mint price
    ts::next_tx(&mut scenario, CREATOR);
    {
        let admin_cap = collection::create_collection(
            CREATOR,
            b"Community Racers".to_string(),
            b"RACE".to_string(),
            b"Anyone on iWallet can customize and mint a racer".to_string(),
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=cover".to_string(),
            50,
            250_000_000, // 0.25 SUI public mint
            500,
            true,
            true,
            ts::ctx(&mut scenario),
        );
        transfer::public_transfer(admin_cap, CREATOR);
    };

    // 2. BUYER (a different user!) mints directly from CREATOR's collection into BUYER's Kiosk
    ts::next_tx(&mut scenario, BUYER);
    {
        let (mut buyer_kiosk, buyer_cap) = kiosk::new(ts::ctx(&mut scenario));
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let policy = ts::take_shared<TransferPolicy<IWalletNft>>(&scenario);
        let payment = coin::mint_for_testing<SUI>(250_000_000, ts::ctx(&mut scenario));

        collection::mint_public_to_kiosk(
            &mut coll,
            &mut buyer_kiosk,
            &buyer_cap,
            &policy,
            b"Buyer Custom Racer #1".to_string(),
            b"Customized to buyer taste".to_string(),
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=buyer-custom-1",
            b"https://paywithiwallet.vercel.app/",
            b"Epic".to_string(),
            b"image/svg+xml".to_string(),
            true,
            b"https://api.dicebear.com/11.x/voxel-bot/svg?seed=buyer-custom-1".to_string(),
            vector[b"driver".to_string()],
            vector[b"Buyer".to_string()],
            payment,
            ts::ctx(&mut scenario),
        );

        assert!(collection::minted_count(&coll) == 1, 200);
        assert!(collection::royalty_balance_value(&coll) == 250_000_000, 201);

        transfer::public_share_object(buyer_kiosk);
        transfer::public_transfer(buyer_cap, BUYER);
        ts::return_shared(policy);
        ts::return_shared(coll);
    };

    // 3. CREATOR withdraws the 0.25 SUI public mint proceeds
    ts::next_tx(&mut scenario, CREATOR);
    {
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let admin_cap = ts::take_from_sender<CollectionAdminCap>(&scenario);
        let proceeds = collection::withdraw_collection_proceeds(&mut coll, &admin_cap, 0, ts::ctx(&mut scenario));
        assert!(proceeds.value() == 250_000_000, 202);
        coin::burn_for_testing(proceeds);
        ts::return_to_sender(&scenario, admin_cap);
        ts::return_shared(coll);
    };

    ts::end(scenario);
}

#[test]
fun test_public_mint_refunds_overpayment_change() {
    let mut scenario = ts::begin(ADMIN);
    setup_protocol(&mut scenario);

    ts::next_tx(&mut scenario, CREATOR);
    {
        let admin_cap = collection::create_collection(
            CREATOR,
            b"Exact Price Art".to_string(),
            b"EXACT".to_string(),
            b"Refund excess SUI".to_string(),
            b"https://paywithiwallet.vercel.app/cover.png".to_string(),
            10,
            100_000_000, // 0.10 SUI
            500,
            false,
            true,
            ts::ctx(&mut scenario),
        );
        transfer::public_transfer(admin_cap, CREATOR);
    };

    // Buyer sends 0.40 SUI for a 0.10 SUI mint -> 0.30 SUI refunded to Buyer
    ts::next_tx(&mut scenario, BUYER);
    {
        let mut coll = ts::take_shared<NftCollection>(&scenario);
        let overpay = coin::mint_for_testing<SUI>(400_000_000, ts::ctx(&mut scenario));
        let nft = collection::mint_public(
            &mut coll,
            b"Exact #1".to_string(),
            b"Desc".to_string(),
            b"https://paywithiwallet.vercel.app/1.png",
            b"https://paywithiwallet.vercel.app/",
            b"Common".to_string(),
            b"image/png".to_string(),
            false,
            b"".to_string(),
            vector[],
            vector[],
            overpay,
            ts::ctx(&mut scenario),
        );
        assert!(collection::royalty_balance_value(&coll) == 100_000_000, 300);
        transfer::public_transfer(nft, BUYER);
        ts::return_shared(coll);
    };

    ts::next_tx(&mut scenario, BUYER);
    {
        let refund = ts::take_from_sender<coin::Coin<SUI>>(&scenario);
        assert!(refund.value() == 300_000_000, 301);
        coin::burn_for_testing(refund);
    };

    ts::end(scenario);
}
