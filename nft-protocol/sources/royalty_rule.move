module nft_protocol::royalty_rule;

use sui::coin::Coin;
use sui::sui::SUI;
use sui::transfer_policy::{Self, TransferPolicy, TransferPolicyCap, TransferRequest};
use nft_protocol::collection::{Self, IWalletNft, NftCollection};

const EInsufficientRoyalty: u64 = 100;
const EItemMismatch: u64 = 101;
const ECollectionMismatch: u64 = 102;

/// TransferPolicy witness enforcing per-collection creator royalties on Kiosk sales.
public struct Rule has drop {}

public struct Config has store, drop {}

/// Registers the royalty rule on the shared `TransferPolicy<IWalletNft>`.
public fun add(
    policy: &mut TransferPolicy<IWalletNft>,
    cap: &TransferPolicyCap<IWalletNft>,
) {
    transfer_policy::add_rule(Rule {}, policy, cap, Config {});
}

/// Computes the exact required royalty from `collection.royalty_bps` (rounded up) for a purchased
/// `IWalletNft`, cryptographically verifying `item` matches both `request` and `collection`,
/// deposits the royalty SUI into `collection.royalty_balance`, and stamps the TransferRequest receipt.
public fun pay(
    item: &IWalletNft,
    request: &mut TransferRequest<IWalletNft>,
    collection: &mut NftCollection,
    payment: Coin<SUI>,
) {
    assert!(object::id(item) == transfer_policy::item(request), EItemMismatch);
    assert!(collection::collection_id(item) == object::id(collection), ECollectionMismatch);

    let paid = transfer_policy::paid(request);
    let bps = (collection::royalty_bps(collection) as u128);
    let required = if (bps == 0 || paid == 0) {
        0
    } else {
        (((paid as u128) * bps + 9_999) / 10_000) as u64
    };

    assert!(payment.value() >= required, EInsufficientRoyalty);
    collection::deposit_royalty(collection, payment);
    transfer_policy::add_receipt(Rule {}, request);
}

/// Helper for computing required royalty in MIST for any sale price & basis points.
public fun fee_amount(paid_mist: u64, royalty_bps: u16): u64 {
    if (royalty_bps == 0 || paid_mist == 0) {
        return 0
    };
    (((paid_mist as u128) * (royalty_bps as u128) + 9_999) / 10_000) as u64
}
