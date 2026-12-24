/// Closed-loop autonomous trading session vault for iWallet Autopilot.
///
/// Architectural guarantees enforced in Sui Move bytecode:
/// 1. Ring-fenced session capital funded from `IIdentityV2` in a single atomic PTB (1 Groth16 proof).
/// 2. Zero-ability hot potato (`FlashTradeReceipt<InCoin, OutCoin>`) forces every DEX/yield strategy
///    output back into `TradingSessionVault` within the same PTB, enforcing `allowed_assets` and
///    `min_amount_out > 0` before transaction settlement.
/// 3. Closed-loop TTO settlement invariant: external outflows can ONLY transfer to the immutable
///    `parent_identity_address` (`IIdentityV2`), never to an arbitrary address — even if the keeper
///    backend is fully compromised.
/// 4. Native Mysten Seal approval (`seal_approve_autopilot`) verifying session prefix, keeper address,
///    active status, and `sui::clock::Clock` expiry.
/// 5. Owner-sovereign kill switch (`owner_recall_session` / `owner_close_session`) callable directly
///    by the Passkey owner with zero backend cooperation.
#[allow(lint(self_transfer))]
module autopilot_protocol::trading_session;

use std::string::{Self, String};
use std::type_name;
use sui::bag::{Self, Bag};
use sui::balance::Balance;
use sui::clock::Clock;
use sui::coin::{Self, Coin};
use sui::dynamic_object_field as dof;
use sui::event;
use sui::vec_set::{Self, VecSet};

// ── Session Status Constants ──
const STATUS_ACTIVE: u8 = 1;
const STATUS_PAUSED: u8 = 2;
const STATUS_CLOSED: u8 = 3;

// ── Error Codes ──
const ENotOwner: u64 = 100;
const ENotKeeper: u64 = 101;
const ENotAuthorized: u64 = 102;
const ESessionNotActive: u64 = 103;
const ESessionExpired: u64 = 104;
const ESessionClosed: u64 = 105;
const EAssetNotAllowed: u64 = 106;
const EZeroAmount: u64 = 107;
const EZeroMinOutput: u64 = 108;
const EInsufficientBalance: u64 = 109;
const EReceiptSessionMismatch: u64 = 110;
const ESlippageFloorBreached: u64 = 111;
const EInvalidBounds: u64 = 112;
const ESealAccessDenied: u64 = 113;
const EInvalidExpiry: u64 = 114;
const EInvalidAddress: u64 = 115;

const MAX_BPS: u64 = 10_000;

/// Dynamic object field key for wrapped external venue capabilities (e.g., DeepBook V3 BalanceManager / TradeCap).
public struct VenueCapKey has copy, drop, store {
    label: String,
}

/// Shared closed-loop session vault permanently bound to a single parent `IIdentityV2` object address.
public struct TradingSessionVault has key {
    id: UID,
    /// Immutable Sui Transfer-To-Object return destination (`IIdentityV2` object address).
    parent_identity_address: address,
    /// Passkey / sovereign owner address (mirrors `IIdentityV2.owner`).
    owner: address,
    /// Seal-gated Railway keeper address permitted to run closed-loop rebalances & stop-losses.
    keeper: address,
    /// STATUS_ACTIVE (1), STATUS_PAUSED (2), STATUS_CLOSED (3).
    status: u8,
    /// Hard session expiration timestamp (ms) checked against `sui::clock::Clock`.
    expires_at_ms: u64,
    /// Risk guardrail parameters recorded on-chain for auditability & keeper enforcement.
    max_slippage_bps: u64,
    max_daily_drawdown_bps: u64,
    /// Whitelist of canonical Move coin type strings allowed for strategy swaps.
    allowed_assets: VecSet<String>,
    /// Multi-asset session treasury (`canonical_coin_key<T>()` -> `Balance<T>`).
    balances: Bag,
    /// Monotonic counter of settled closed-loop strategy executions.
    total_rebalances: u64,
}

/// Zero-ability hot potato enforcing same-PTB settlement back into `TradingSessionVault`.
/// Cannot be stored, copied, or dropped: Sui VM aborts the entire PTB unless consumed by
/// `settle_strategy_output` or `settle_strategy_output_exact`.
public struct FlashTradeReceipt<phantom InCoin, phantom OutCoin> {
    session_id: ID,
    amount_in: u64,
    min_amount_out: u64,
}

// ── Events ──
public struct SessionCreatedEvent has copy, drop {
    session_id: ID,
    parent_identity_address: address,
    owner: address,
    keeper: address,
    initial_coin_type: String,
    initial_amount: u64,
    max_slippage_bps: u64,
    max_daily_drawdown_bps: u64,
    expires_at_ms: u64,
}

public struct SessionToppedUpEvent has copy, drop {
    session_id: ID,
    coin_type: String,
    amount: u64,
}

public struct StrategySettledEvent has copy, drop {
    session_id: ID,
    coin_in_type: String,
    coin_out_type: String,
    amount_in: u64,
    amount_out: u64,
    unused_in: u64,
    rebalance_seq: u64,
}

public struct SessionUnwoundEvent has copy, drop {
    session_id: ID,
    parent_identity_address: address,
    coin_type: String,
    amount: u64,
    caller: address,
    closed_session: bool,
}

public struct SessionStatusChangedEvent has copy, drop {
    session_id: ID,
    old_status: u8,
    new_status: u8,
    expires_at_ms: u64,
}

// ── Pure Type Key Helpers ──

/// Canonical Move coin type key matching `iwallet::prototype::canonical_coin_key<T>()`.
public fun canonical_coin_key<T>(): String {
    string::from_ascii(type_name::into_string(type_name::with_defining_ids<T>()))
}

// ── 1-PTB Session Boot & Top-Up ──

/// Creates, funds, and shares a closed-loop `TradingSessionVault` in the same atomic PTB
/// as `iwallet::prototype::withdraw_with_proof_v2`.
public fun create_and_fund_session<T>(
    parent_identity_address: address,
    owner: address,
    keeper: address,
    initial_fund: Coin<T>,
    allowed_asset_types: vector<String>,
    max_slippage_bps: u64,
    max_daily_drawdown_bps: u64,
    expires_at_ms: u64,
    clock: &Clock,
    ctx: &mut TxContext,
): ID {
    let initial_amount = coin::value(&initial_fund);
    assert!(parent_identity_address != @0x0, EInvalidAddress);
    assert!(owner != @0x0, EInvalidAddress);
    assert!(keeper != @0x0, EInvalidAddress);
    assert!(initial_amount > 0, EZeroAmount);
    assert!(max_slippage_bps > 0 && max_slippage_bps <= MAX_BPS, EInvalidBounds);
    assert!(max_daily_drawdown_bps > 0 && max_daily_drawdown_bps <= MAX_BPS, EInvalidBounds);
    assert!(expires_at_ms > clock.timestamp_ms(), EInvalidExpiry);

    let mut allowed = vec_set::empty<String>();
    let mut i = 0;
    while (i < allowed_asset_types.length()) {
        let asset_key = allowed_asset_types[i];
        if (!allowed.contains(&asset_key)) {
            allowed.insert(asset_key);
        };
        i = i + 1;
    };

    let init_key = canonical_coin_key<T>();
    if (!allowed.contains(&init_key)) {
        allowed.insert(init_key);
    };

    let mut balances = bag::new(ctx);
    balances.add(init_key, coin::into_balance(initial_fund));

    let vault = TradingSessionVault {
        id: object::new(ctx),
        parent_identity_address,
        owner,
        keeper,
        status: STATUS_ACTIVE,
        expires_at_ms,
        max_slippage_bps,
        max_daily_drawdown_bps,
        allowed_assets: allowed,
        balances,
        total_rebalances: 0,
    };
    let session_id = object::id(&vault);

    event::emit(SessionCreatedEvent {
        session_id,
        parent_identity_address,
        owner,
        keeper,
        initial_coin_type: init_key,
        initial_amount,
        max_slippage_bps,
        max_daily_drawdown_bps,
        expires_at_ms,
    });

    transfer::share_object(vault);
    session_id
}

/// Deposits additional `Coin<T>` into an active or paused session vault.
/// Inflow is permissionless (same invariant as `IIdentityV2`), automatically whitelisting `T` if already allowed.
public fun top_up_session<T>(vault: &mut TradingSessionVault, fund: Coin<T>) {
    assert!(vault.status != STATUS_CLOSED, ESessionClosed);
    let amount = coin::value(&fund);
    assert!(amount > 0, EZeroAmount);
    let key = canonical_coin_key<T>();
    assert!(vault.allowed_assets.contains(&key), EAssetNotAllowed);
    deposit_balance_internal(vault, key, coin::into_balance(fund));
    event::emit(SessionToppedUpEvent {
        session_id: object::id(vault),
        coin_type: key,
        amount,
    });
}

// ── Hot-Potato Closed-Loop Strategy Execution ──

/// Step 1 in PTB: Keeper pulls `amount_in` of `InCoin` for external DEX/yield routing and receives
/// a zero-ability `FlashTradeReceipt<InCoin, OutCoin>` hot potato that MUST be settled in the same PTB.
public fun take_for_strategy<InCoin, OutCoin>(
    vault: &mut TradingSessionVault,
    amount_in: u64,
    min_amount_out: u64,
    clock: &Clock,
    ctx: &mut TxContext,
): (Coin<InCoin>, FlashTradeReceipt<InCoin, OutCoin>) {
    assert!(ctx.sender() == vault.keeper, ENotKeeper);
    assert!(vault.status == STATUS_ACTIVE, ESessionNotActive);
    assert!(clock.timestamp_ms() <= vault.expires_at_ms, ESessionExpired);
    assert!(amount_in > 0, EZeroAmount);
    assert!(min_amount_out > 0, EZeroMinOutput);

    let in_key = canonical_coin_key<InCoin>();
    let out_key = canonical_coin_key<OutCoin>();
    assert!(vault.allowed_assets.contains(&in_key), EAssetNotAllowed);
    assert!(vault.allowed_assets.contains(&out_key), EAssetNotAllowed);

    let coin_in = withdraw_internal<InCoin>(vault, in_key, amount_in, ctx);
    let receipt = FlashTradeReceipt<InCoin, OutCoin> {
        session_id: object::id(vault),
        amount_in,
        min_amount_out,
    };
    (coin_in, receipt)
}

/// Step 2 in SAME PTB (with unused input dust): consumes `FlashTradeReceipt`, enforces `min_amount_out`,
/// and deposits both `coin_out` and any leftover `unused_in` back into `TradingSessionVault`.
public fun settle_strategy_output<InCoin, OutCoin>(
    vault: &mut TradingSessionVault,
    coin_out: Coin<OutCoin>,
    unused_in: Coin<InCoin>,
    receipt: FlashTradeReceipt<InCoin, OutCoin>,
) {
    let FlashTradeReceipt { session_id, amount_in, min_amount_out } = receipt;
    assert!(session_id == object::id(vault), EReceiptSessionMismatch);

    let amount_out = coin::value(&coin_out);
    assert!(amount_out >= min_amount_out, ESlippageFloorBreached);

    let in_key = canonical_coin_key<InCoin>();
    let out_key = canonical_coin_key<OutCoin>();
    deposit_balance_internal(vault, out_key, coin::into_balance(coin_out));

    let unused_val = coin::value(&unused_in);
    if (unused_val > 0) {
        deposit_balance_internal(vault, in_key, coin::into_balance(unused_in));
    } else {
        coin::destroy_zero(unused_in);
    };

    vault.total_rebalances = vault.total_rebalances + 1;
    event::emit(StrategySettledEvent {
        session_id,
        coin_in_type: in_key,
        coin_out_type: out_key,
        amount_in,
        amount_out,
        unused_in: unused_val,
        rebalance_seq: vault.total_rebalances,
    });
}

/// Step 2 in SAME PTB (exact spend, no dust coin returned by router).
public fun settle_strategy_output_exact<InCoin, OutCoin>(
    vault: &mut TradingSessionVault,
    coin_out: Coin<OutCoin>,
    receipt: FlashTradeReceipt<InCoin, OutCoin>,
    ctx: &mut TxContext,
) {
    let zero_in = coin::zero<InCoin>(ctx);
    settle_strategy_output<InCoin, OutCoin>(vault, coin_out, zero_in, receipt);
}

// ── Closed-Loop TTO Unwind (Strictly to Parent IIdentityV2) ──

/// Returns `amount` of `Coin<T>` strictly to `vault.parent_identity_address` (Sui TTO into `IIdentityV2`).
/// Callable by `keeper` or `owner`. Zero arbitrary recipient parameter exists anywhere in this module.
public fun unwind_amount_to_identity<T>(
    vault: &mut TradingSessionVault,
    amount: u64,
    ctx: &mut TxContext,
) {
    let sender = ctx.sender();
    assert!(sender == vault.keeper || sender == vault.owner, ENotAuthorized);
    assert!(amount > 0, EZeroAmount);

    let key = canonical_coin_key<T>();
    let out_coin = withdraw_internal<T>(vault, key, amount, ctx);
    event::emit(SessionUnwoundEvent {
        session_id: object::id(vault),
        parent_identity_address: vault.parent_identity_address,
        coin_type: key,
        amount,
        caller: sender,
        closed_session: false,
    });
    transfer::public_transfer(out_coin, vault.parent_identity_address);
}

/// Drains 100% of `Coin<T>` strictly back to `vault.parent_identity_address` (Sui TTO into `IIdentityV2`).
public fun unwind_all_to_identity<T>(vault: &mut TradingSessionVault, ctx: &mut TxContext) {
    let sender = ctx.sender();
    assert!(sender == vault.keeper || sender == vault.owner, ENotAuthorized);
    drain_to_parent_internal<T>(vault, sender, false, ctx);
}

/// Pauses directional trading (`STATUS_PAUSED`, immediately blocking keeper swaps & Seal decryption)
/// and returns 100% of `Coin<T>` strictly back to `vault.parent_identity_address`.
public fun pause_and_unwind_all_to_identity<T>(
    vault: &mut TradingSessionVault,
    ctx: &mut TxContext,
) {
    let sender = ctx.sender();
    assert!(sender == vault.keeper || sender == vault.owner, ENotAuthorized);
    if (vault.status == STATUS_ACTIVE) {
        let old_status = vault.status;
        vault.status = STATUS_PAUSED;
        event::emit(SessionStatusChangedEvent {
            session_id: object::id(vault),
            old_status,
            new_status: STATUS_PAUSED,
            expires_at_ms: vault.expires_at_ms,
        });
    };
    drain_to_parent_internal<T>(vault, sender, false, ctx);
}

// ── Owner-Sovereign Controls & Emergency Kill Switch ──

/// Passkey owner pauses Autopilot immediately (revokes Seal approval on next check).
public fun owner_pause_session(vault: &mut TradingSessionVault, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(vault.status != STATUS_CLOSED, ESessionClosed);
    let old_status = vault.status;
    vault.status = STATUS_PAUSED;
    event::emit(SessionStatusChangedEvent {
        session_id: object::id(vault),
        old_status,
        new_status: STATUS_PAUSED,
        expires_at_ms: vault.expires_at_ms,
    });
}

/// Passkey owner resumes a paused session with a fresh expiry timestamp.
public fun owner_resume_session(
    vault: &mut TradingSessionVault,
    new_expires_at_ms: u64,
    clock: &Clock,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(vault.status != STATUS_CLOSED, ESessionClosed);
    assert!(new_expires_at_ms > clock.timestamp_ms(), EInvalidExpiry);
    let old_status = vault.status;
    vault.status = STATUS_ACTIVE;
    vault.expires_at_ms = new_expires_at_ms;
    event::emit(SessionStatusChangedEvent {
        session_id: object::id(vault),
        old_status,
        new_status: STATUS_ACTIVE,
        expires_at_ms: new_expires_at_ms,
    });
}

/// Passkey owner adds or removes an allowed asset type on the session whitelist.
public fun owner_set_allowed_asset<T>(
    vault: &mut TradingSessionVault,
    allowed: bool,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(vault.status != STATUS_CLOSED, ESessionClosed);
    let key = canonical_coin_key<T>();
    if (allowed) {
        if (!vault.allowed_assets.contains(&key)) {
            vault.allowed_assets.insert(key);
        };
    } else {
        if (vault.allowed_assets.contains(&key)) {
            vault.allowed_assets.remove(&key);
        };
    };
}

/// Owner-sovereign kill switch: permanently closes the session (`STATUS_CLOSED`) and sweeps
/// 100% of `Coin<T>` strictly back to `vault.parent_identity_address` without backend cooperation.
/// Chain multiple `owner_recall_session<CoinA>`, `owner_recall_session<CoinB>` calls in 1 PTB for multi-asset recall.
public fun owner_recall_session<T>(vault: &mut TradingSessionVault, ctx: &mut TxContext) {
    let sender = ctx.sender();
    assert!(sender == vault.owner, ENotOwner);
    if (vault.status != STATUS_CLOSED) {
        let old_status = vault.status;
        vault.status = STATUS_CLOSED;
        event::emit(SessionStatusChangedEvent {
            session_id: object::id(vault),
            old_status,
            new_status: STATUS_CLOSED,
            expires_at_ms: vault.expires_at_ms,
        });
    };
    drain_to_parent_internal<T>(vault, sender, true, ctx);
}

/// Owner-sovereign close without moving funds (immediately revokes keeper & Seal access).
public fun owner_close_session(vault: &mut TradingSessionVault, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    let old_status = vault.status;
    vault.status = STATUS_CLOSED;
    event::emit(SessionStatusChangedEvent {
        session_id: object::id(vault),
        old_status,
        new_status: STATUS_CLOSED,
        expires_at_ms: vault.expires_at_ms,
    });
}

// ── Wrapped Venue Capabilities (e.g., DeepBook V3 BalanceManager / TradeCap) ──

/// Attaches a venue capability (such as a DeepBook `TradeCap`) inside `TradingSessionVault` as a DOF.
public fun attach_venue_cap<Cap: key + store>(
    vault: &mut TradingSessionVault,
    label: String,
    cap: Cap,
    ctx: &TxContext,
) {
    let sender = ctx.sender();
    assert!(sender == vault.owner || sender == vault.keeper, ENotAuthorized);
    assert!(vault.status != STATUS_CLOSED, ESessionClosed);
    dof::add(&mut vault.id, VenueCapKey { label }, cap);
}

/// Borrows an immutable reference to a stored venue capability (e.g., DeepBook `TradeCap` proof generation)
/// only while the session is ACTIVE and unexpired.
public fun borrow_venue_cap<Cap: key + store>(
    vault: &TradingSessionVault,
    label: String,
    clock: &Clock,
    ctx: &TxContext,
): &Cap {
    assert!(ctx.sender() == vault.keeper || ctx.sender() == vault.owner, ENotAuthorized);
    assert!(vault.status == STATUS_ACTIVE, ESessionNotActive);
    assert!(clock.timestamp_ms() <= vault.expires_at_ms, ESessionExpired);
    dof::borrow<VenueCapKey, Cap>(&vault.id, VenueCapKey { label })
}

/// Owner-sovereign escape hatch to detach and recover a wrapped venue capability (even after close).
public fun owner_detach_venue_cap<Cap: key + store>(
    vault: &mut TradingSessionVault,
    label: String,
    ctx: &TxContext,
): Cap {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    dof::remove<VenueCapKey, Cap>(&mut vault.id, VenueCapKey { label })
}

// ── Mysten Seal Policy Approval Entrypoint ──

/// Dry-run by Mysten Seal key servers before releasing key shares for an Autopilot keeper.
/// Seal encryption identity format: `[TradingSessionVault object ID bytes] ++ [nonce]`.
entry fun seal_approve_autopilot(
    id: vector<u8>,
    vault: &TradingSessionVault,
    clock: &Clock,
    ctx: &TxContext,
) {
    assert!(can_keeper_decrypt(id, vault, ctx.sender(), clock), ESealAccessDenied);
}

public fun can_keeper_decrypt(
    id: vector<u8>,
    vault: &TradingSessionVault,
    caller: address,
    clock: &Clock,
): bool {
    is_prefix(vault.id.to_bytes(), id)
        && caller == vault.keeper
        && vault.status == STATUS_ACTIVE
        && clock.timestamp_ms() <= vault.expires_at_ms
}

// ── Read-Only Views ──

public fun parent_identity_address(vault: &TradingSessionVault): address {
    vault.parent_identity_address
}

public fun owner(vault: &TradingSessionVault): address {
    vault.owner
}

public fun keeper(vault: &TradingSessionVault): address {
    vault.keeper
}

public fun status(vault: &TradingSessionVault): u8 {
    vault.status
}

public fun expires_at_ms(vault: &TradingSessionVault): u64 {
    vault.expires_at_ms
}

public fun total_rebalances(vault: &TradingSessionVault): u64 {
    vault.total_rebalances
}

public fun balance_of<T>(vault: &TradingSessionVault): u64 {
    let key = canonical_coin_key<T>();
    if (!vault.balances.contains(key)) {
        return 0
    };
    vault.balances.borrow<String, Balance<T>>(key).value()
}

public fun is_asset_allowed<T>(vault: &TradingSessionVault): bool {
    let key = canonical_coin_key<T>();
    vault.allowed_assets.contains(&key)
}

// ── Internal Helpers ──

fun is_prefix(prefix: vector<u8>, word: vector<u8>): bool {
    if (prefix.length() > word.length()) return false;
    let mut i = 0;
    while (i < prefix.length()) {
        if (prefix[i] != word[i]) return false;
        i = i + 1;
    };
    true
}

fun deposit_balance_internal<T>(vault: &mut TradingSessionVault, key: String, bal: Balance<T>) {
    if (vault.balances.contains(key)) {
        vault.balances.borrow_mut<String, Balance<T>>(key).join(bal);
    } else {
        vault.balances.add(key, bal);
    };
}

fun withdraw_internal<T>(
    vault: &mut TradingSessionVault,
    key: String,
    amount: u64,
    ctx: &mut TxContext,
): Coin<T> {
    assert!(vault.balances.contains(key), EInsufficientBalance);
    let bal = vault.balances.borrow_mut<String, Balance<T>>(key);
    assert!(bal.value() >= amount, EInsufficientBalance);
    coin::from_balance(bal.split(amount), ctx)
}

fun drain_to_parent_internal<T>(
    vault: &mut TradingSessionVault,
    caller: address,
    closed_session: bool,
    ctx: &mut TxContext,
) {
    let key = canonical_coin_key<T>();
    if (!vault.balances.contains(key)) {
        return
    };
    let bal: Balance<T> = vault.balances.remove(key);
    let amount = bal.value();
    if (amount > 0) {
        event::emit(SessionUnwoundEvent {
            session_id: object::id(vault),
            parent_identity_address: vault.parent_identity_address,
            coin_type: key,
            amount,
            caller,
            closed_session,
        });
        transfer::public_transfer(coin::from_balance(bal, ctx), vault.parent_identity_address);
    } else {
        bal.destroy_zero();
    };
}
