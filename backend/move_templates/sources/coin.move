#[allow(deprecated_usage)]
module launchpad::{{MODULE_NAME}};

use sui::coin;
use sui::url;

/// The One-Time Witness (OTW) - must match the module name in UPPERCASE
public struct {{OTW_NAME}} has drop {}

fun init(witness: {{OTW_NAME}}, ctx: &mut TxContext) {
    let ascii_url = std::ascii::string(b"{{TOKEN_ICON_URL}}");
    let icon_url = url::new_unsafe(ascii_url);

    let (treasury_cap, metadata) = coin::create_currency(
        witness,
        6,
        b"{{TOKEN_SYMBOL}}",
        b"{{TOKEN_NAME}}",
        b"{{TOKEN_DESCRIPTION}}",
        option::some(icon_url),
        ctx
    );

    transfer::public_freeze_object(metadata);
    transfer::public_transfer(treasury_cap, ctx.sender());
}
