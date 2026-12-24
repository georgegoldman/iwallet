#[allow(lint(self_transfer, share_owned))]
module prediction_protocol::market;

use std::string::String;
use sui::balance::{Self, Balance};
use sui::clock::Clock;
use sui::coin::{Self, Coin};
use sui::event;
use sui::sui::SUI;

// ── Errors ──
const EInvalidOutcomes: u64 = 1;
const EInvalidOutcomeIndex: u64 = 2;
const EMarketResolved: u64 = 3;
const EMarketNotResolved: u64 = 4;
const EZeroStake: u64 = 5;
const ESlippageExceeded: u64 = 6;
const ENotResolver: u64 = 7;
const EMarketMismatch: u64 = 8;
const ENotWinningOutcome: u64 = 9;
const EFeeTooHigh: u64 = 10;
const EInsufficientPool: u64 = 11;
const EMarketClosed: u64 = 12;
const EInsufficientFees: u64 = 13;
const EWinningOutcomeHasShares: u64 = 14;
const EIsWinningOutcome: u64 = 15;

const MAX_FEE_BPS: u16 = 500; // 5.00%
const INITIAL_VIRTUAL_LIQUIDITY: u64 = 1_000_000_000; // 1 SUI virtual liquidity per outcome for smooth odds

/// Shared on-chain Prediction Market with parimutuel + virtual-liquidity odds pricing.
public struct PredictionMarket has key, store {
    id: UID,
    creator: address,
    question: String,
    category: String,
    outcomes: vector<String>,
    outcome_pools: vector<u64>,
    outcome_shares: vector<u64>,
    total_collateral: Balance<SUI>,
    fee_balance: Balance<SUI>,
    total_volume_mist: u64,
    fee_bps: u16,
    close_time_ms: u64,
    resolved: bool,
    refund_mode: bool,
    winning_outcome: Option<u64>,
}

/// Capability authorizing market resolution and protocol fee withdrawal.
public struct MarketResolverCap has key, store {
    id: UID,
    market_id: ID,
}

/// Transferable / vault-held outcome share receipt stored inside the user's IIdentityV2 vault.
public struct OutcomePosition has key, store {
    id: UID,
    market_id: ID,
    outcome_index: u64,
    outcome_label: String,
    shares: u64,
    cost_mist: u64,
}

// ── Events ──
public struct MarketCreatedEvent has copy, drop {
    market_id: ID,
    creator: address,
    question: String,
    category: String,
    outcome_count: u64,
    fee_bps: u16,
    close_time_ms: u64,
}

public struct SharesPurchasedEvent has copy, drop {
    market_id: ID,
    position_id: ID,
    buyer: address,
    outcome_index: u64,
    cost_mist: u64,
    shares: u64,
}

public struct MarketResolvedEvent has copy, drop {
    market_id: ID,
    winning_outcome: u64,
    total_pool_mist: u64,
}

public struct WinningsRedeemedEvent has copy, drop {
    market_id: ID,
    position_id: ID,
    redeemer: address,
    outcome_index: u64,
    payout_mist: u64,
}

public struct FeesWithdrawnEvent has copy, drop {
    market_id: ID,
    recipient: address,
    amount_mist: u64,
}

public struct PositionRefundedEvent has copy, drop {
    market_id: ID,
    position_id: ID,
    redeemer: address,
    outcome_index: u64,
    refund_mist: u64,
}

public struct PositionBurnedEvent has copy, drop {
    market_id: ID,
    position_id: ID,
    outcome_index: u64,
}

public fun create_market(
    creator: address,
    question: String,
    category: String,
    outcomes: vector<String>,
    fee_bps: u16,
    close_time_ms: u64,
    ctx: &mut TxContext,
): MarketResolverCap {
    let n = outcomes.length();
    assert!(n >= 2 && n <= 8, EInvalidOutcomes);
    assert!(fee_bps <= MAX_FEE_BPS, EFeeTooHigh);

    let mut outcome_pools = vector<u64>[];
    let mut outcome_shares = vector<u64>[];
    let mut i = 0;
    while (i < n) {
        outcome_pools.push_back(0);
        outcome_shares.push_back(0);
        i = i + 1;
    };

    let market = PredictionMarket {
        id: object::new(ctx),
        creator,
        question,
        category,
        outcomes,
        outcome_pools,
        outcome_shares,
        total_collateral: balance::zero<SUI>(),
        fee_balance: balance::zero<SUI>(),
        total_volume_mist: 0,
        fee_bps,
        close_time_ms,
        resolved: false,
        refund_mode: false,
        winning_outcome: option::none<u64>(),
    };
    let market_id = object::id(&market);

    event::emit(MarketCreatedEvent {
        market_id,
        creator,
        question: market.question,
        category: market.category,
        outcome_count: n,
        fee_bps,
        close_time_ms,
    });

    transfer::public_share_object(market);
    MarketResolverCap {
        id: object::new(ctx),
        market_id,
    }
}

/// Computes shares minted for a net collateral stake into `outcome_index`.
/// Uses smooth virtual-liquidity odds pricing so early bets & deep pools stay well-behaved.
public fun quote_shares(
    market: &PredictionMarket,
    outcome_index: u64,
    stake_mist: u64,
): u64 {
    assert!(outcome_index < market.outcomes.length(), EInvalidOutcomeIndex);
    if (stake_mist == 0) return 0;
    let fee = (((stake_mist as u128) * (market.fee_bps as u128)) / 10_000) as u64;
    let net_stake = stake_mist - fee;

    let mut total_virtual: u128 = 0;
    let n = market.outcome_pools.length();
    let mut i = 0;
    while (i < n) {
        total_virtual = total_virtual + ((*market.outcome_pools.borrow(i) as u128) + (INITIAL_VIRTUAL_LIQUIDITY as u128));
        i = i + 1;
    };
    let outcome_virtual = (*market.outcome_pools.borrow(outcome_index) as u128) + (INITIAL_VIRTUAL_LIQUIDITY as u128);
    // Shares scale inversely with implied probability: net_stake * total_virtual / outcome_virtual
    let shares = ((net_stake as u128) * total_virtual) / (outcome_virtual + (net_stake as u128));
    if (shares == 0) { net_stake } else { shares as u64 }
}

/// Buys outcome shares using SUI collateral (withdrawn from Vault via ZK proof in PTB).
/// Enforces `close_time_ms` via `sui::clock::Clock` (when non-zero).
/// Returns an `OutcomePosition` object so the PTB can transfer it directly into the user's vault.
public fun buy_shares(
    market: &mut PredictionMarket,
    outcome_index: u64,
    payment: Coin<SUI>,
    min_shares_out: u64,
    clock: &Clock,
    ctx: &mut TxContext,
): OutcomePosition {
    assert!(!market.resolved, EMarketResolved);
    if (market.close_time_ms > 0) {
        assert!(clock.timestamp_ms() < market.close_time_ms, EMarketClosed);
    };
    assert!(outcome_index < market.outcomes.length(), EInvalidOutcomeIndex);

    let gross_mist = payment.value();
    assert!(gross_mist > 0, EZeroStake);

    let shares = quote_shares(market, outcome_index, gross_mist);
    assert!(shares >= min_shares_out, ESlippageExceeded);

    let fee_mist = (((gross_mist as u128) * (market.fee_bps as u128)) / 10_000) as u64;
    let net_mist = gross_mist - fee_mist;

    let mut paid_bal = coin::into_balance(payment);
    if (fee_mist > 0) {
        let fee_part = balance::split(&mut paid_bal, fee_mist);
        balance::join(&mut market.fee_balance, fee_part);
    };
    balance::join(&mut market.total_collateral, paid_bal);

    let pool_slot = market.outcome_pools.borrow_mut(outcome_index);
    *pool_slot = *pool_slot + net_mist;

    let shares_slot = market.outcome_shares.borrow_mut(outcome_index);
    *shares_slot = *shares_slot + shares;

    market.total_volume_mist = market.total_volume_mist + gross_mist;

    let label = *market.outcomes.borrow(outcome_index);
    let pos = OutcomePosition {
        id: object::new(ctx),
        market_id: object::id(market),
        outcome_index,
        outcome_label: label,
        shares,
        cost_mist: gross_mist,
    };

    event::emit(SharesPurchasedEvent {
        market_id: object::id(market),
        position_id: object::id(&pos),
        buyer: ctx.sender(),
        outcome_index,
        cost_mist: gross_mist,
        shares,
    });
    pos
}

/// Resolves the market to `winning_outcome`, unlocking proportional redemptions for winning positions.
public fun resolve_market(
    market: &mut PredictionMarket,
    cap: &MarketResolverCap,
    winning_outcome: u64,
) {
    assert!(cap.market_id == object::id(market), ENotResolver);
    assert!(!market.resolved, EMarketResolved);
    assert!(winning_outcome < market.outcomes.length(), EInvalidOutcomeIndex);

    market.resolved = true;
    market.refund_mode = *market.outcome_shares.borrow(winning_outcome) == 0;
    market.winning_outcome = option::some(winning_outcome);

    event::emit(MarketResolvedEvent {
        market_id: object::id(market),
        winning_outcome,
        total_pool_mist: market.total_collateral.value(),
    });
}

/// Burns a winning `OutcomePosition` and returns the proportional SUI payout coin
/// so the PTB deposits winnings directly back into the user's `IIdentityV2` Bag!
public fun redeem_winnings(
    market: &mut PredictionMarket,
    position: OutcomePosition,
    ctx: &mut TxContext,
): Coin<SUI> {
    assert!(market.resolved, EMarketNotResolved);
    assert!(position.market_id == object::id(market), EMarketMismatch);
    let win_idx = *market.winning_outcome.borrow();
    assert!(position.outcome_index == win_idx, ENotWinningOutcome);

    let pos_id = object::id(&position);
    let OutcomePosition {
        id,
        market_id: _,
        outcome_index,
        outcome_label: _,
        shares,
        cost_mist: _,
    } = position;
    id.delete();

    let total_winning_shares = *market.outcome_shares.borrow(win_idx);
    let remaining_pool = market.total_collateral.value();
    assert!(total_winning_shares > 0 && remaining_pool > 0, EInsufficientPool);

    let payout_u128 = ((remaining_pool as u128) * (shares as u128)) / (total_winning_shares as u128);
    let payout_mist = if (payout_u128 > (remaining_pool as u128)) {
        remaining_pool
    } else {
        payout_u128 as u64
    };

    // Decrease remaining winning shares denominator so subsequent winners get exact remaining share
    let shares_slot = market.outcome_shares.borrow_mut(win_idx);
    *shares_slot = *shares_slot - shares;

    let payout_bal = balance::split(&mut market.total_collateral, payout_mist);
    event::emit(WinningsRedeemedEvent {
        market_id: object::id(market),
        position_id: pos_id,
        redeemer: ctx.sender(),
        outcome_index,
        payout_mist,
    });
    coin::from_balance(payout_bal, ctx)
}

/// Withdraws accumulated protocol fees (`amount == 0` withdraws full `fee_balance`).
public fun withdraw_fees(
    market: &mut PredictionMarket,
    cap: &MarketResolverCap,
    amount: u64,
    ctx: &mut TxContext,
): Coin<SUI> {
    assert!(cap.market_id == object::id(market), ENotResolver);
    let avail = market.fee_balance.value();
    let take_amt = if (amount == 0) { avail } else { amount };
    assert!(take_amt > 0 && take_amt <= avail, EInsufficientFees);

    let withdrawn = balance::split(&mut market.fee_balance, take_amt);
    event::emit(FeesWithdrawnEvent {
        market_id: object::id(market),
        recipient: ctx.sender(),
        amount_mist: take_amt,
    });
    coin::from_balance(withdrawn, ctx)
}

/// Zero-winner escape hatch: if a market resolves to an outcome with 0 shares, participants can
/// reclaim their proportional net collateral from their outcome's pool instead of trapping SUI.
public fun refund_position(
    market: &mut PredictionMarket,
    position: OutcomePosition,
    ctx: &mut TxContext,
): Coin<SUI> {
    assert!(market.resolved, EMarketNotResolved);
    assert!(position.market_id == object::id(market), EMarketMismatch);
    assert!(market.refund_mode, EWinningOutcomeHasShares);

    let pos_id = object::id(&position);
    let OutcomePosition {
        id,
        market_id: _,
        outcome_index,
        outcome_label: _,
        shares,
        cost_mist: _,
    } = position;
    id.delete();

    let outcome_shares = *market.outcome_shares.borrow(outcome_index);
    let outcome_pool = *market.outcome_pools.borrow(outcome_index);
    let remaining_total = market.total_collateral.value();
    assert!(outcome_shares > 0 && outcome_pool > 0 && remaining_total > 0, EInsufficientPool);

    let refund_u128 = ((outcome_pool as u128) * (shares as u128)) / (outcome_shares as u128);
    let mut refund_mist = if (refund_u128 > (outcome_pool as u128)) {
        outcome_pool
    } else {
        refund_u128 as u64
    };
    if (refund_mist > remaining_total) {
        refund_mist = remaining_total;
    };

    let shares_slot = market.outcome_shares.borrow_mut(outcome_index);
    *shares_slot = *shares_slot - shares;
    let pool_slot = market.outcome_pools.borrow_mut(outcome_index);
    *pool_slot = *pool_slot - refund_mist;

    let refund_bal = balance::split(&mut market.total_collateral, refund_mist);
    event::emit(PositionRefundedEvent {
        market_id: object::id(market),
        position_id: pos_id,
        redeemer: ctx.sender(),
        outcome_index,
        refund_mist,
    });
    coin::from_balance(refund_bal, ctx)
}

/// Burns a losing `OutcomePosition` after market resolution to reclaim Sui storage rebate.
/// Only allowed when the winning outcome actually has winning shares (otherwise use `refund_position`).
public fun burn_losing_position(
    market: &PredictionMarket,
    position: OutcomePosition,
) {
    assert!(market.resolved, EMarketNotResolved);
    assert!(position.market_id == object::id(market), EMarketMismatch);
    let win_idx = *market.winning_outcome.borrow();
    assert!(position.outcome_index != win_idx, EIsWinningOutcome);
    assert!(!market.refund_mode, EInsufficientPool);

    let pos_id = object::id(&position);
    let OutcomePosition {
        id,
        market_id: _,
        outcome_index,
        outcome_label: _,
        shares: _,
        cost_mist: _,
    } = position;
    id.delete();

    event::emit(PositionBurnedEvent {
        market_id: object::id(market),
        position_id: pos_id,
        outcome_index,
    });
}

public fun is_resolved(market: &PredictionMarket): bool { market.resolved }
public fun total_collateral_value(market: &PredictionMarket): u64 { market.total_collateral.value() }
public fun fee_balance_value(market: &PredictionMarket): u64 { market.fee_balance.value() }
public fun position_shares(pos: &OutcomePosition): u64 { pos.shares }
public fun position_outcome_index(pos: &OutcomePosition): u64 { pos.outcome_index }
