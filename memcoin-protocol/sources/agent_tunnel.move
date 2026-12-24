module memcoin_protocol::agent_tunnel;

use std::string::{Self, String};
use sui::coin::{Self, Coin, TreasuryCap};
use sui::sui::SUI;
use sui::balance::Balance;
use sui::event;

/// Hardcoded Graduation Target: 500 SUI (500 * 10^9 MIST)
const GRADUATION_TARGET_MIST: u64 = 500_000_000_000;

/// Error codes
const EAlreadyGraduated: u64 = 0;
const ENotGraduatedYet: u64 = 1;
const EZeroInputAmount: u64 = 2;
const EInsufficientOutputReserves: u64 = 3;
const ESlippageExceeded: u64 = 4;
const ENotTunnelCreator: u64 = 5;
const ETunnelHasTrades: u64 = 6;
const EInvalidSettlementAddress: u64 = 7;

/// The shared object representing the Bonding Curve state channel.
/// Notice the `<phantom T>` - this makes the tunnel agnostic. It can hold ANY coin.
public struct BondingCurveTunnel<phantom T> has key {
    id: UID,
    creator: address,
    agent_pub_key: vector<u8>,
    locked_sui: Balance<SUI>,
    locked_tokens: Balance<T>,
    trade_count: u64,
    is_graduated: bool,
}

public struct TunnelOpenedEvent has copy, drop {
    tunnel_id: address,
    agent_pub_key: vector<u8>,
    sui_amount: u64,
    token_amount: u64,
}

public struct TunnelTradeEvent has copy, drop {
    tunnel_id: address,
    side: String,
    sui_amount: u64,
    token_amount: u64,
    reserve_sui: u64,
    reserve_tokens: u64,
    is_graduated: bool,
}

public struct TunnelClosedEvent has copy, drop {
    tunnel_id: address,
    settlement_address: address,
    sui_amount: u64,
    token_amount: u64,
}

/// Opens the tunnel for a NEW dynamically created coin
public fun open_tunnel<T>(
    agent_key: vector<u8>,
    sui_funding: Coin<SUI>,
    mut treasury_cap: TreasuryCap<T>, // Takes the authority of the newly published coin
    ctx: &mut TxContext
) {
    let sui_amount = sui_funding.value();
    assert!(sui_amount > 0, EZeroInputAmount);

    // 1. Mint the exact total supply required for the bonding curve using the cap
    let total_supply = coin::mint(&mut treasury_cap, 1_000_000_000_000_000, ctx);
    let token_amount = total_supply.value();

    // 2. THE RUG-PULL PREVENTION:
    // We instantly destroy the TreasuryCap by sending it to a dead address.
    // The agent/developer can never mint more tokens.
    transfer::public_transfer(treasury_cap, @0x0);

    // 3. Escrow the funds in the generic tunnel
    let id = object::new(ctx);
    let tunnel_id = id.uid_to_address();
    let tunnel = BondingCurveTunnel<T> {
        id,
        creator: ctx.sender(),
        agent_pub_key: agent_key,
        locked_sui: sui_funding.into_balance(),
        locked_tokens: total_supply.into_balance(),
        trade_count: 0,
        is_graduated: false,
    };

    event::emit(TunnelOpenedEvent {
        tunnel_id,
        agent_pub_key: agent_key,
        sui_amount,
        token_amount,
    });

    transfer::share_object(tunnel);
}

/// PHASE 1 (Reserve < 500 SUI): Buy tokens directly from the BondingCurveTunnel using constant-product (x * y = k).
/// Automatically flips `is_graduated = true` the moment SUI reserves reach or exceed 500 SUI.
public fun buy_from_curve<T>(
    tunnel: &mut BondingCurveTunnel<T>,
    payment_sui: Coin<SUI>,
    min_tokens_out: u64,
    ctx: &mut TxContext
): Coin<T> {
    assert!(!tunnel.is_graduated, EAlreadyGraduated);

    let sui_in = payment_sui.value();
    assert!(sui_in > 0, EZeroInputAmount);

    let x = (tunnel.locked_sui.value() as u128);
    let y = (tunnel.locked_tokens.value() as u128);
    let dx = (sui_in as u128);

    // Constant-product formula: dy = (y * dx) / (x + dx)
    let tokens_out = ((y * dx) / (x + dx) as u64);
    assert!(tokens_out > 0 && tokens_out < tunnel.locked_tokens.value(), EInsufficientOutputReserves);
    assert!(tokens_out >= min_tokens_out, ESlippageExceeded);

    tunnel.locked_sui.join(payment_sui.into_balance());
    let bought_balance = tunnel.locked_tokens.split(tokens_out);
    tunnel.trade_count = tunnel.trade_count + 1;

    // Deterministic Phase Transition: If reserves >= 500 SUI, permanently disable curve trading for Graduation!
    if (tunnel.locked_sui.value() >= GRADUATION_TARGET_MIST) {
        tunnel.is_graduated = true;
    };

    event::emit(TunnelTradeEvent {
        tunnel_id: tunnel.id.uid_to_address(),
        side: string::utf8(b"BUY"),
        sui_amount: sui_in,
        token_amount: tokens_out,
        reserve_sui: tunnel.locked_sui.value(),
        reserve_tokens: tunnel.locked_tokens.value(),
        is_graduated: tunnel.is_graduated,
    });

    coin::from_balance(bought_balance, ctx)
}

/// PHASE 1 (Reserve < 500 SUI): Sell tokens back to the BondingCurveTunnel using constant-product (x * y = k).
public fun sell_to_curve<T>(
    tunnel: &mut BondingCurveTunnel<T>,
    tokens_in_coin: Coin<T>,
    min_sui_out: u64,
    ctx: &mut TxContext
): Coin<SUI> {
    assert!(!tunnel.is_graduated, EAlreadyGraduated);

    let tokens_in = tokens_in_coin.value();
    assert!(tokens_in > 0, EZeroInputAmount);

    let x = (tunnel.locked_sui.value() as u128);
    let y = (tunnel.locked_tokens.value() as u128);
    let dy = (tokens_in as u128);

    // Constant-product formula: dx = (x * dy) / (y + dy)
    let sui_out = ((x * dy) / (y + dy) as u64);
    assert!(sui_out > 0 && sui_out < tunnel.locked_sui.value(), EInsufficientOutputReserves);
    assert!(sui_out >= min_sui_out, ESlippageExceeded);

    tunnel.locked_tokens.join(tokens_in_coin.into_balance());
    let payout_sui = tunnel.locked_sui.split(sui_out);
    tunnel.trade_count = tunnel.trade_count + 1;

    event::emit(TunnelTradeEvent {
        tunnel_id: tunnel.id.uid_to_address(),
        side: string::utf8(b"SELL"),
        sui_amount: sui_out,
        token_amount: tokens_in,
        reserve_sui: tunnel.locked_sui.value(),
        reserve_tokens: tunnel.locked_tokens.value(),
        is_graduated: tunnel.is_graduated,
    });

    coin::from_balance(payout_sui, ctx)
}

/// PHASE 2 HAND-OFF: Extract all SUI & Token reserves once `is_graduated == true` so they can be locked in `GraduationVault`
public(package) fun extract_graduated_reserves<T>(
    tunnel: BondingCurveTunnel<T>,
    ctx: &mut TxContext
): (Coin<SUI>, Coin<T>) {
    assert!(tunnel.is_graduated, ENotGraduatedYet);

    let BondingCurveTunnel {
        id,
        creator: _,
        agent_pub_key: _,
        locked_sui,
        locked_tokens,
        trade_count: _,
        is_graduated: _,
    } = tunnel;

    id.delete();
    (coin::from_balance(locked_sui, ctx), coin::from_balance(locked_tokens, ctx))
}

/// Closes an UNUSED tunnel (strictly creator-only, before graduation, and before any external trade).
/// Once a single trade occurs, reserves are permanently locked on the curve until Cetus graduation.
public fun close_tunnel<T>(
    tunnel: BondingCurveTunnel<T>,
    agent_address: address,
    ctx: &mut TxContext
) {
    assert!(ctx.sender() == tunnel.creator, ENotTunnelCreator);
    assert!(!tunnel.is_graduated, EAlreadyGraduated);
    assert!(tunnel.trade_count == 0, ETunnelHasTrades);
    assert!(agent_address != @0x0, EInvalidSettlementAddress);

    let BondingCurveTunnel {
        id,
        creator: _,
        agent_pub_key: _,
        locked_sui,
        locked_tokens,
        trade_count: _,
        is_graduated: _,
    } = tunnel;
    let tunnel_id = id.uid_to_address();
    let sui_amount = locked_sui.value();
    let token_amount = locked_tokens.value();

    let sui_coin = coin::from_balance(locked_sui, ctx);
    let token_coin = coin::from_balance(locked_tokens, ctx);

    transfer::public_transfer(sui_coin, agent_address);
    transfer::public_transfer(token_coin, agent_address);

    event::emit(TunnelClosedEvent {
        tunnel_id,
        settlement_address: agent_address,
        sui_amount,
        token_amount,
    });

    id.delete();
}

public fun reserve_sui<T>(tunnel: &BondingCurveTunnel<T>): u64 { tunnel.locked_sui.value() }
public fun reserve_tokens<T>(tunnel: &BondingCurveTunnel<T>): u64 { tunnel.locked_tokens.value() }
public fun trade_count<T>(tunnel: &BondingCurveTunnel<T>): u64 { tunnel.trade_count }
public fun is_graduated<T>(tunnel: &BondingCurveTunnel<T>): bool { tunnel.is_graduated }
