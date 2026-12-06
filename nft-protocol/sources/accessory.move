module nft_protocol::accessory;

use std::string::String;

/// Composable child accessory attachable to any mutable IWalletNft via dynamic object fields.
/// Isolated in its own module so `nft_protocol::collection` defines a single canonical NFT asset struct.
public struct NftAccessory has key, store {
    id: UID,
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
}

public fun new(
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
    ctx: &mut TxContext,
): NftAccessory {
    NftAccessory {
        id: object::new(ctx),
        slot,
        name,
        image_url,
        bonus,
    }
}

public fun slot(acc: &NftAccessory): &String { &acc.slot }
public fun name(acc: &NftAccessory): &String { &acc.name }
public fun image_url(acc: &NftAccessory): &String { &acc.image_url }
public fun bonus(acc: &NftAccessory): &String { &acc.bonus }

public fun burn(acc: NftAccessory) {
    let NftAccessory { id, slot: _, name: _, image_url: _, bonus: _ } = acc;
    id.delete();
}
