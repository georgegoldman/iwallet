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

/// A secure on-chain escrow.
/// It holds the funds securely between the Pool Creation PTB and the Liquidity PTB.
public struct GraduationVault<phantom T> has key {
    id: UID,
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

/// STEP A: Create the Pool and lock the funds securely.
public fun initiate_graduation<T>(
    global_config: &GlobalConfig,
    pools: &mut Pools,
    sui_reserves: Coin<SUI>,
    token_reserves: Coin<T>,
    clock: &Clock,
    ctx: &mut TxContext
) {
    let tick_spacing: u32 = 60;
    let initial_sqrt_price: u128 = 18446744073709551616u128; // 1.0 in Q64.64

    // 1. Spawn the empty Cetus pool on the network
    factory::create_pool<SUI, T>(
        pools,
        global_config,
        tick_spacing,
        initial_sqrt_price,
        string::utf8(b""),
        clock,
        ctx
    );

    // 2. THE FIX: Lock the reserves in the Graduation Vault.
    // The agent does NOT get the money back. It is trapped here.
    let sui_reserves_val = sui_reserves.value();
    let token_reserves_val = token_reserves.value();
    let id = object::new(ctx);
    let vault_id = id.uid_to_address();
    let vault = GraduationVault<T> {
        id,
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

/// STEP B: Execute the Liquidity Lock (Called by the agent in PTB 2)
/// The agent must pass the newly created Cetus Pool and the Vault into this function.
public fun execute_graduation<T>(
    global_config: &GlobalConfig,
    vault: GraduationVault<T>,
    pool: &mut Pool<SUI, T>,
    mut position_nft: Position, // Cetus requires an opened Position NFT to add liquidity
    clock: &Clock,
    ctx: &mut TxContext
) {
    // 1. Unpack the vault and extract the trapped funds
    let GraduationVault {
        id,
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
