module memcoin_protocol::cetus_graduation;

use std::string;
use sui::balance::Balance;
use sui::coin::{Self, Coin};
use sui::sui::SUI;
use sui::clock::Clock;
use sui::event;
use cetus_clmm::config::GlobalConfig;
use cetus_clmm::factory::{Self, Pools};
use cetus_clmm::pool::{Self, Pool};
use cetus_clmm::position::Position;
use memcoin_protocol::agent_tunnel::{Self, BondingCurveTunnel};

const EZeroReserves: u64 = 1;
const ENotGraduationInitiator: u64 = 2;

const MIN_SQRT_PRICE_X64: u128 = 4295048016;
const MAX_SQRT_PRICE_X64: u128 = 79226673515401279992447579055;

/// A secure on-chain escrow.
/// It holds the funds securely between the Pool Creation PTB and the Liquidity PTB.
public struct GraduationVault<phantom T> has key {
    id: UID,
    initiator: address,
    sui_reserves: Balance<SUI>,
    token_reserves: Balance<T>,
}

public struct GraduationInitiatedEvent has copy, drop {
    vault_id: address,
    sui_reserves: u64,
    token_reserves: u64,
}

public struct GraduationExecutedEvent has copy, drop {
    vault_id: address,
    sui_added: u64,
    tokens_added: u64,
}

/// STEP A (Direct From Graduated Tunnel): Unpacks a graduated BondingCurveTunnel (>= 500 SUI),
/// spawns the empty Cetus CLMM pool, and locks 100% of the reserves in GraduationVault.
public fun graduate_tunnel_to_vault<T>(
    global_config: &GlobalConfig,
    pools: &mut Pools,
    tunnel: BondingCurveTunnel<T>,
    clock: &Clock,
    ctx: &mut TxContext
) {
    let (sui_reserves, token_reserves) = agent_tunnel::extract_graduated_reserves(tunnel, ctx);
    initiate_graduation(global_config, pools, sui_reserves, token_reserves, clock, ctx);
}

fun isqrt_u256(x: u256): u256 {
    if (x == 0) return 0;
    let mut r: u256 = x;
    let mut b: u256 = 1;
    if (r >= (1u256 << 128)) { r = r >> 128; b = b << 64; };
    if (r >= (1u256 << 64)) { r = r >> 64; b = b << 32; };
    if (r >= (1u256 << 32)) { r = r >> 32; b = b << 16; };
    if (r >= (1u256 << 16)) { r = r >> 16; b = b << 8; };
    if (r >= (1u256 << 8)) { r = r >> 8; b = b << 4; };
    if (r >= (1u256 << 4)) { r = r >> 4; b = b << 2; };
    if (r >= (1u256 << 2)) { b = b << 1; };
    let mut z = b << 1;
    let mut y = (z + x / z) >> 1;
    while (y < z) {
        z = y;
        y = (z + x / z) >> 1;
    };
    z
}

/// Computes Q64.64 initial sqrt price (`sqrt(token_reserves / sui_reserves) * 2^64`)
/// clamped strictly within Cetus CLMM's valid `[MIN_SQRT_PRICE_X64, MAX_SQRT_PRICE_X64]` range.
public fun compute_initial_sqrt_price_x64(sui_reserves: u64, token_reserves: u64): u128 {
    assert!(sui_reserves > 0 && token_reserves > 0, EZeroReserves);
    // ratio_q128 = (token_reserves * 2^128) / sui_reserves; sqrt(ratio_q128) = sqrt(token/sui) * 2^64
    let scaled: u256 = ((token_reserves as u256) << 128) / (sui_reserves as u256);
    let sqrt_val: u128 = (isqrt_u256(scaled) as u128);
    if (sqrt_val < MIN_SQRT_PRICE_X64) {
        MIN_SQRT_PRICE_X64
    } else if (sqrt_val > MAX_SQRT_PRICE_X64) {
        MAX_SQRT_PRICE_X64
    } else {
        sqrt_val
    }
}

/// STEP A: Create the Pool and lock the funds securely.
public fun initiate_graduation<T>(
    global_config: &GlobalConfig,
    pools: &mut Pools,
    sui_reserves: Coin<SUI>,
    token_reserves: Coin<T>,
    clock: &Clock,
    ctx: &mut TxContext
) {
    let sui_reserves_val = sui_reserves.value();
    let token_reserves_val = token_reserves.value();
    assert!(sui_reserves_val > 0 && token_reserves_val > 0, EZeroReserves);

    let tick_spacing: u32 = 60;
    let initial_sqrt_price: u128 = compute_initial_sqrt_price_x64(sui_reserves_val, token_reserves_val);

    // 1. Spawn the empty Cetus pool on the network at the bonding curve's terminal reserve ratio
    factory::create_pool<SUI, T>(
        pools,
        global_config,
        tick_spacing,
        initial_sqrt_price,
        string::utf8(b""),
        clock,
        ctx
    );

    // 2. Lock the reserves in the Graduation Vault (only the initiator may finalize into the Cetus pool)
    let id = object::new(ctx);
    let vault_id = id.uid_to_address();
    let vault = GraduationVault<T> {
        id,
        initiator: ctx.sender(),
        sui_reserves: coin::into_balance(sui_reserves),
        token_reserves: coin::into_balance(token_reserves),
    };

    event::emit(GraduationInitiatedEvent {
        vault_id,
        sui_reserves: sui_reserves_val,
        token_reserves: token_reserves_val,
    });

    // Share the vault so the agent can access it in the next block
    transfer::share_object(vault);
}

/// STEP B: Execute the Liquidity Lock (Called by the initiator in PTB 2)
/// The initiator must pass the newly created Cetus Pool and the Vault into this function.
public fun execute_graduation<T>(
    global_config: &GlobalConfig,
    vault: GraduationVault<T>,
    pool: &mut Pool<SUI, T>,
    mut position_nft: Position, // Cetus requires an opened Position NFT to add liquidity
    clock: &Clock,
    ctx: &mut TxContext
) {
    assert!(ctx.sender() == vault.initiator, ENotGraduationInitiator);
    // 1. Unpack the vault and extract the trapped funds
    let GraduationVault {
        id,
        initiator: _,
        mut sui_reserves,
        mut token_reserves,
    } = vault;
    let vault_id = id.uid_to_address();

    // 2. Inject the funds directly into the Cetus Pool via flash-receipt pattern
    let receipt = pool::add_liquidity_fix_coin<SUI, T>(
        global_config,
        pool,
        &mut position_nft,
         sui_reserves.value(),
        true,
        clock,
    );

    let (amount_need_sui, amount_need_token) = pool::add_liquidity_pay_amount(&receipt);
    let balance_a = sui_reserves.split(amount_need_sui);
    let balance_b = token_reserves.split(amount_need_token);

    pool::repay_add_liquidity(
        global_config,
        pool,
        balance_a,
        balance_b,
        receipt,
    );

    event::emit(GraduationExecutedEvent {
        vault_id,
        sui_added: amount_need_sui,
        tokens_added: amount_need_token,
    });

    // 3. THE ANTI-RUG MECHANISM
    // Freeze the Position NFT forever. The liquidity is permanently locked.
    transfer::public_freeze_object(position_nft);

    // 4. Burn or send any microscopic dust left over from rounding to a dead address
    transfer::public_transfer(coin::from_balance(sui_reserves, ctx), @0x0);
    transfer::public_transfer(coin::from_balance(token_reserves, ctx), @0x0);

    // 5. Delete the vault to claim the storage rebate
    id.delete();
}
