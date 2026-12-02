#[allow(lint(self_transfer, share_owned))]
module nft_protocol::collection;

use std::string::String;
use sui::balance::{Self, Balance};
use sui::coin::{Self, Coin};
use sui::display_registry::{Self, DisplayRegistry};
use sui::dynamic_object_field as dof;
use sui::event;
use sui::package::{Self, Publisher};
use sui::sui::SUI;
use sui::transfer_policy;
use sui::vec_map::{Self, VecMap};

// ── Errors ──
const ENotCollectionAdmin: u64 = 1;
const EMaxSupplyReached: u64 = 2;
const EMintPaused: u64 = 3;
const EInsufficientPayment: u64 = 4;
const ERoyaltyTooHigh: u64 = 5;
const EMetadataImmutable: u64 = 6;
const ECollectionMismatch: u64 = 7;
const EAttributeLengthMismatch: u64 = 8;
const EAccessorySlotOccupied: u64 = 9;
const EAccessorySlotMissing: u64 = 10;
const EInvalidMaxSupply: u64 = 11;
const EInsufficientProceeds: u64 = 12;

const MAX_ROYALTY_BPS: u16 = 2500; // 25.00%

/// One-Time Witness for claiming Publisher, Display<IWalletNft>, and TransferPolicy<IWalletNft>.
public struct COLLECTION has drop {}

/// Dynamic Object Field key for composable accessories attached to an IWalletNft.
public struct AccessorySlot has copy, drop, store {
    slot: String,
}

/// Shared on-chain NFT Collection registry & royalty treasury.
public struct NftCollection has key, store {
    id: UID,
    creator: address,
    name: String,
    symbol: String,
    description: String,
    image_url: String,
    banner_url: String,
    max_supply: u64, // 0 = open edition / unlimited
    minted_count: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
    mint_paused: bool,
    royalty_balance: Balance<SUI>,
}

/// Creator capability authorizing collection updates, creator mints, and proceeds withdrawal.
public struct CollectionAdminCap has key, store {
    id: UID,
    collection_id: ID,
}

/// First-class Sui NFT with Display support, mutable traits, composable DOF accessories, and freeze lock.
public struct IWalletNft has key, store {
    id: UID,
    collection_id: ID,
    collection_name: String,
    edition: u64,
    name: String,
    description: String,
    image_url: String,
    project_url: String,
    creator: address,
    tier: String,
    attributes: VecMap<String, String>,
    metadata_frozen: bool,
}

/// Composable child accessory attachable to any mutable IWalletNft via dynamic object fields.
public struct NftAccessory has key, store {
    id: UID,
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
}

// ── Events ──
public struct CollectionCreatedEvent has copy, drop {
    collection_id: ID,
    creator: address,
    name: String,
    symbol: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
}

public struct CollectionUpdatedEvent has copy, drop {
    collection_id: ID,
    mint_price_mist: u64,
    max_supply: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mint_paused: bool,
}

public struct NftMintedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    edition: u64,
    name: String,
    creator: address,
    minted_by: address,
}

public struct NftMutatedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    name: String,
    tier: String,
    metadata_frozen: bool,
}

public struct NftAccessoryEvent has copy, drop {
    nft_id: ID,
    slot: String,
    accessory_name: String,
    attached: bool,
}

public struct NftBurnedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    edition: u64,
}

public struct RoyaltyDepositedEvent has copy, drop {
    collection_id: ID,
    amount_mist: u64,
}

public struct ProceedsWithdrawnEvent has copy, drop {
    collection_id: ID,
    creator: address,
    amount_mist: u64,
}

fun init(otw: COLLECTION, ctx: &mut TxContext) {
    let publisher = package::claim(otw, ctx);
    let (policy, policy_cap) = transfer_policy::new<IWalletNft>(&publisher, ctx);
    transfer::public_share_object(policy);
    transfer::public_transfer(policy_cap, ctx.sender());
    transfer::public_transfer(publisher, ctx.sender());
}

/// Registers Sui Display V2 metadata template for `IWalletNft` against the system DisplayRegistry (`0xd`).
public fun setup_display_v2(
    registry: &mut DisplayRegistry,
    publisher: &mut Publisher,
    ctx: &mut TxContext,
) {
    let (mut disp, cap) = display_registry::new_with_publisher<IWalletNft>(registry, publisher, ctx);
    display_registry::set(&mut disp, &cap, b"name".to_string(), b"{name}".to_string());
    display_registry::set(&mut disp, &cap, b"description".to_string(), b"{description}".to_string());
    display_registry::set(&mut disp, &cap, b"image_url".to_string(), b"{image_url}".to_string());
    display_registry::set(&mut disp, &cap, b"project_url".to_string(), b"{project_url}".to_string());
    display_registry::set(&mut disp, &cap, b"creator".to_string(), b"{creator}".to_string());
    display_registry::set(&mut disp, &cap, b"collection".to_string(), b"{collection_name}".to_string());
    display_registry::set(&mut disp, &cap, b"edition".to_string(), b"#{edition}".to_string());
    display_registry::set(&mut disp, &cap, b"tier".to_string(), b"{tier}".to_string());
    display_registry::share(disp);
    transfer::public_transfer(cap, ctx.sender());
}

#[test_only]
public fun init_for_testing(ctx: &mut TxContext) {
    init(COLLECTION {}, ctx);
}

// ── Collection Launch & Admin ──

public fun create_collection(
    creator: address,
    name: String,
    symbol: String,
    description: String,
    image_url: String,
    banner_url: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
    ctx: &mut TxContext,
): CollectionAdminCap {
    assert!(royalty_bps <= MAX_ROYALTY_BPS, ERoyaltyTooHigh);

    let collection = NftCollection {
        id: object::new(ctx),
        creator,
        name,
        symbol,
        description,
        image_url,
        banner_url,
        max_supply,
        minted_count: 0,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
        mint_paused: false,
        royalty_balance: balance::zero<SUI>(),
    };

    let collection_id = object::id(&collection);
    event::emit(CollectionCreatedEvent {
        collection_id,
        creator,
        name: collection.name,
        symbol: collection.symbol,
        max_supply,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
    });

    transfer::public_share_object(collection);

    CollectionAdminCap {
        id: object::new(ctx),
        collection_id,
    }
}

public fun update_collection(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    description: String,
    image_url: String,
    banner_url: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mint_paused: bool,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(royalty_bps <= MAX_ROYALTY_BPS, ERoyaltyTooHigh);
    assert!(max_supply == 0 || max_supply >= collection.minted_count, EInvalidMaxSupply);

    collection.description = description;
    collection.image_url = image_url;
    collection.banner_url = banner_url;
    collection.max_supply = max_supply;
    collection.mint_price_mist = mint_price_mist;
    collection.royalty_bps = royalty_bps;
    collection.lock_in_kiosk_default = lock_in_kiosk_default;
    collection.mint_paused = mint_paused;

    event::emit(CollectionUpdatedEvent {
        collection_id: object::id(collection),
        mint_price_mist,
        max_supply,
        royalty_bps,
        lock_in_kiosk_default,
        mint_paused,
    });
}

// ── Minting ──

fun mint_internal(
    collection: &mut NftCollection,
    name: String,
    description: String,
    image_url: String,
    project_url: String,
    tier: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
): IWalletNft {
    assert!(collection.max_supply == 0 || collection.minted_count < collection.max_supply, EMaxSupplyReached);
    assert!(attr_keys.length() == attr_values.length(), EAttributeLengthMismatch);

    collection.minted_count = collection.minted_count + 1;
    let edition = collection.minted_count;

    let mut attributes = vec_map::empty<String, String>();
    let mut i = 0;
    let len = attr_keys.length();
    while (i < len) {
        let k = *attr_keys.borrow(i);
        let v = *attr_values.borrow(i);
        if (attributes.contains(&k)) {
            let slot = attributes.get_mut(&k);
            *slot = v;
        } else {
            attributes.insert(k, v);
        };
        i = i + 1;
    };

    let nft = IWalletNft {
        id: object::new(ctx),
        collection_id: object::id(collection),
        collection_name: collection.name,
        edition,
        name,
        description,
        image_url,
        project_url,
        creator: collection.creator,
        tier,
        attributes,
        metadata_frozen: !collection.mutable_metadata,
    };

    event::emit(NftMintedEvent {
        nft_id: object::id(&nft),
        collection_id: object::id(collection),
        edition,
        name: nft.name,
        creator: collection.creator,
        minted_by: ctx.sender(),
    });

    nft
}

/// Creator-authorized mint (free for collection admin; returns IWalletNft so PTB can atomically place/lock in Kiosk).
public fun mint_nft(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    name: String,
    description: String,
    image_url: String,
    project_url: String,
    tier: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
): IWalletNft {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    mint_internal(collection, name, description, image_url, project_url, tier, attr_keys, attr_values, ctx)
}

/// Public mint accepting SUI payment (deposited into collection.royalty_balance).
public fun mint_public(
    collection: &mut NftCollection,
    name: String,
    description: String,
    image_url: String,
    project_url: String,
    tier: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    payment: Coin<SUI>,
    ctx: &mut TxContext,
): IWalletNft {
    assert!(!collection.mint_paused, EMintPaused);
    assert!(payment.value() >= collection.mint_price_mist, EInsufficientPayment);

    let paid = payment.value();
    if (paid > 0) {
        balance::join(&mut collection.royalty_balance, coin::into_balance(payment));
    } else {
        payment.destroy_zero();
    };

    mint_internal(collection, name, description, image_url, project_url, tier, attr_keys, attr_values, ctx)
}

// ── NFT Manipulation (works standalone AND in-place inside a Kiosk via `0x2::kiosk::borrow_mut`) ──

public fun mutate_metadata(
    nft: &mut IWalletNft,
    collection: &NftCollection,
    new_name: String,
    new_description: String,
    new_image_url: String,
    new_tier: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);

    nft.name = new_name;
    nft.description = new_description;
    nft.image_url = new_image_url;
    nft.tier = new_tier;

    event::emit(NftMutatedEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        name: nft.name,
        tier: nft.tier,
        metadata_frozen: nft.metadata_frozen,
    });
}

public fun set_attribute(
    nft: &mut IWalletNft,
    collection: &NftCollection,
    key: String,
    value: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);

    if (nft.attributes.contains(&key)) {
        let existing = nft.attributes.get_mut(&key);
        *existing = value;
    } else {
        nft.attributes.insert(key, value);
    };
}

public fun remove_attribute(
    nft: &mut IWalletNft,
    collection: &NftCollection,
    key: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);

    if (nft.attributes.contains(&key)) {
        let (_, _) = nft.attributes.remove(&key);
    };
}

public fun attach_accessory(
    nft: &mut IWalletNft,
    collection: &NftCollection,
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
    ctx: &mut TxContext,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);

    let key = AccessorySlot { slot };
    assert!(!dof::exists(&nft.id, key), EAccessorySlotOccupied);

    let acc = NftAccessory {
        id: object::new(ctx),
        slot,
        name,
        image_url,
        bonus,
    };

    event::emit(NftAccessoryEvent {
        nft_id: object::id(nft),
        slot: acc.slot,
        accessory_name: acc.name,
        attached: true,
    });

    dof::add(&mut nft.id, key, acc);
}

public fun detach_accessory(
    nft: &mut IWalletNft,
    collection: &NftCollection,
    slot: String,
): NftAccessory {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);

    let key = AccessorySlot { slot };
    assert!(dof::exists(&nft.id, key), EAccessorySlotMissing);

    let acc: NftAccessory = dof::remove(&mut nft.id, key);
    event::emit(NftAccessoryEvent {
        nft_id: object::id(nft),
        slot: acc.slot,
        accessory_name: acc.name,
        attached: false,
    });
    acc
}

public fun burn_accessory(acc: NftAccessory) {
    let NftAccessory { id, slot: _, name: _, image_url: _, bonus: _ } = acc;
    id.delete();
}

/// Irreversibly locks an NFT's metadata, traits, and accessories.
public fun freeze_metadata(nft: &mut IWalletNft) {
    nft.metadata_frozen = true;
    event::emit(NftMutatedEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        name: nft.name,
        tier: nft.tier,
        metadata_frozen: true,
    });
}

/// Permanently burns an unlocked IWalletNft and reclaims storage rebate.
public fun burn_nft(nft: IWalletNft) {
    let nft_id = object::id(&nft);
    let IWalletNft {
        id,
        collection_id,
        collection_name: _,
        edition,
        name: _,
        description: _,
        image_url: _,
        project_url: _,
        creator: _,
        tier: _,
        attributes: _,
        metadata_frozen: _,
    } = nft;
    event::emit(NftBurnedEvent {
        nft_id,
        collection_id,
        edition,
    });
    id.delete();
}

// ── Royalty & Proceeds Treasury ──

public(package) fun deposit_royalty(collection: &mut NftCollection, payment: Coin<SUI>) {
    let amount_mist = payment.value();
    if (amount_mist > 0) {
        balance::join(&mut collection.royalty_balance, coin::into_balance(payment));
        event::emit(RoyaltyDepositedEvent {
            collection_id: object::id(collection),
            amount_mist,
        });
    } else {
        payment.destroy_zero();
    };
}

/// Withdraws accumulated royalties & primary mint proceeds (`amount == 0` withdraws full balance).
public fun withdraw_collection_proceeds(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    amount: u64,
    ctx: &mut TxContext,
): Coin<SUI> {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    let avail = collection.royalty_balance.value();
    let take_amt = if (amount == 0) { avail } else { amount };
    assert!(take_amt > 0 && take_amt <= avail, EInsufficientProceeds);

    let withdrawn = balance::split(&mut collection.royalty_balance, take_amt);
    event::emit(ProceedsWithdrawnEvent {
        collection_id: object::id(collection),
        creator: collection.creator,
        amount_mist: take_amt,
    });
    coin::from_balance(withdrawn, ctx)
}

// ── Read Accessors ──

public fun collection_id(nft: &IWalletNft): ID { nft.collection_id }
public fun nft_name(nft: &IWalletNft): String { nft.name }
public fun nft_tier(nft: &IWalletNft): String { nft.tier }
public fun nft_edition(nft: &IWalletNft): u64 { nft.edition }
public fun is_metadata_frozen(nft: &IWalletNft): bool { nft.metadata_frozen }
public fun has_accessory(nft: &IWalletNft, slot: String): bool {
    dof::exists(&nft.id, AccessorySlot { slot })
}
public fun royalty_bps(collection: &NftCollection): u16 { collection.royalty_bps }
public fun lock_in_kiosk_default(collection: &NftCollection): bool { collection.lock_in_kiosk_default }
public fun royalty_balance_value(collection: &NftCollection): u64 { collection.royalty_balance.value() }
public fun minted_count(collection: &NftCollection): u64 { collection.minted_count }
public fun max_supply(collection: &NftCollection): u64 { collection.max_supply }
public fun mint_price_mist(collection: &NftCollection): u64 { collection.mint_price_mist }
public fun creator(collection: &NftCollection): address { collection.creator }
