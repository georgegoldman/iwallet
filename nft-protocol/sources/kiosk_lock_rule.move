module nft_protocol::kiosk_lock_rule;

use sui::kiosk::{Self, Kiosk, KioskOwnerCap};
use sui::transfer_policy::{Self, TransferPolicy, TransferPolicyCap, TransferRequest};
use nft_protocol::collection::{Self, IWalletNft, NftCollection};

const EItemNotInKiosk: u64 = 200;
const EItemNotLocked: u64 = 201;
const ECollectionMismatch: u64 = 202;

/// TransferPolicy witness enforcing that NFTs from lock-enforced collections remain locked in the buyer's Kiosk.
public struct Rule has drop {}

public struct Config has store, drop {}

/// Registers the kiosk-lock rule on the shared `TransferPolicy<IWalletNft>`.
public fun add(
    policy: &mut TransferPolicy<IWalletNft>,
    cap: &TransferPolicyCap<IWalletNft>,
) {
    transfer_policy::add_rule(Rule {}, policy, cap, Config {});
}

/// Proves that the purchased NFT resides in `buyer_kiosk`, matches `collection`, and — when
/// `collection.lock_in_kiosk_default` is enabled — is locked inside `buyer_kiosk`.
public fun prove(
    request: &mut TransferRequest<IWalletNft>,
    collection: &NftCollection,
    buyer_kiosk: &Kiosk,
    buyer_cap: &KioskOwnerCap,
) {
    let item_id = transfer_policy::item(request);
    assert!(kiosk::has_item_with_type<IWalletNft>(buyer_kiosk, item_id), EItemNotInKiosk);

    let item_ref = kiosk::borrow<IWalletNft>(buyer_kiosk, buyer_cap, item_id);
    assert!(collection::collection_id(item_ref) == object::id(collection), ECollectionMismatch);

    if (collection::lock_in_kiosk_default(collection)) {
        assert!(kiosk::is_locked(buyer_kiosk, item_id), EItemNotLocked);
    };

    transfer_policy::add_receipt(Rule {}, request);
}
