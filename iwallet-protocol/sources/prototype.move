#[allow(unused_const, lint(self_transfer))]
module iwallet::prototype;

use sui::table;
use sui::groth16;
use std::string::String;
use sui::coin;
use sui::balance;
use sui::transfer::Receiving;
use sui::bag;
use sui::hash::keccak256;
use sui::bcs;
use sui::event;
use std::vector;

// ── Errors ──
const EInvalidProof: u64 = 0;
const EIdentityMismatch: u64 = 1;
const ENonceAlreadyUsed: u64 = 2;
const ENoBalanceForKey: u64 = 3;
const EIntentMismatch: u64 = 4;
const EPolicyExpired: u64 = 5;
const EBudgetExceeded: u64 = 6;
const EInvalidProtocolScope: u64 = 7;
const ENotOwner: u64 = 8;
const EZeroAmount: u64 = 11;

// ── Events ──
public struct AgentExecutionEvent has copy, drop {
    identity_id: address,
    nonce: vector<u8>,
    amount: u64,
    recipient: address,
    coin_type: String,
}

public struct PolicyUpdatedEvent has copy, drop {
    identity_id: address,
    budget_cap: u64,
    expiration_ms: u64,
}

public struct IdentityCreated has copy, drop {
    id: address,
    msg: String,
}

public struct IdentityTxLinkedEvent has copy, drop {
    identity_id: address,
    protocol: String,
    action: String,
    reference: String,
    executor: address,
}

public struct VaultDepositEvent has copy, drop {
    identity_id: address,
    coin_type: String,
    amount: u64,
}

public struct OwnerWithdrawEvent has copy, drop {
    identity_id: address,
    coin_type: String,
    amount: u64,
    owner: address,
}

public struct AgentPolicy has store, drop {
    budget_cap: u64,
    amount_spent: u64,
    daily_limit: u64,
    spent_today: u64,
    last_reset_timestamp: u64,
    allow_recipients: vector<address>,
    expiration_ms: u64,
    revoked: bool,
}

// ── V2 Identity (no phantom T, holds multiple coin types) ──
public struct IIdentityV2 has key, store {
    id: UID,
    name: String,
    owner: address,
    identity_hash: vector<u8>,
    pvk: groth16::PreparedVerifyingKey,
    used_nonces: table::Table<vector<u8>, bool>,
    staged_balances: bag::Bag,
    active_policy: Option<AgentPolicy>,
    prev_identity: address
}

/// Emits an immutable audit link tying a sponsored/protocol transaction back to `IIdentityV2`.
/// Accepts `&mut IIdentityV2` so Sui mutably versions the shared vault object, ensuring every
/// linked transaction is indexed in `affectedObject`, RPC `ChangedObject`, and Suiscan Transactions.
public fun link_transaction_v2(
    identity: &mut IIdentityV2,
    protocol: String,
    action: String,
    reference: String,
    ctx: &TxContext,
) {
    event::emit(IdentityTxLinkedEvent {
        identity_id: identity.id.uid_to_address(),
        protocol,
        action,
        reference,
        executor: ctx.sender(),
    });
}

// ── Create V2 identity directly ──
public fun create_iidentity_v2(
    name: String,
    identity_hash: vector<u8>,
    vk_bytes: vector<u8>,
    ctx: &mut TxContext
): address {
    let pvk = groth16::prepare_verifying_key(&groth16::bn254(), &vk_bytes);

    let identity = IIdentityV2 {
        id: object::new(ctx),
        name,
        identity_hash,
        pvk,
        used_nonces: table::new<vector<u8>, bool>(ctx),
        staged_balances: bag::new(ctx),
        active_policy: option::none<AgentPolicy>(),
        owner: ctx.sender(),
        prev_identity: @0x0
    };

    let addr = identity.id.uid_to_address();
    event::emit(IdentityCreated {
        id: addr,
        msg: b"identity created".to_string(),
    });
    transfer::share_object(identity);
    addr
}

// ── Create V2 identity for an explicit non-custodial user owner (e.g. Passkey address) + initial policy ──
public fun create_iidentity_for_owner_v2(
    name: String,
    owner: address,
    identity_hash: vector<u8>,
    vk_bytes: vector<u8>,
    budget_cap: u64,
    allow_recipients: vector<address>,
    expiration_ms: u64,
    ctx: &mut TxContext
): address {
    assert!(owner != @0x0 && owner != ctx.sender(), ENotOwner);
    let pvk = groth16::prepare_verifying_key(&groth16::bn254(), &vk_bytes);

    let id_uid = object::new(ctx);
    let addr = id_uid.uid_to_address();

    let policy = AgentPolicy {
        budget_cap,
        amount_spent: 0,
        daily_limit: budget_cap,
        spent_today: 0,
        last_reset_timestamp: 0,
        allow_recipients,
        expiration_ms,
        revoked: false,
    };

    let identity = IIdentityV2 {
        id: id_uid,
        name,
        owner,
        identity_hash,
        pvk,
        used_nonces: table::new<vector<u8>, bool>(ctx),
        staged_balances: bag::new(ctx),
        active_policy: option::some(policy),
        prev_identity: @0x0
    };

    event::emit(IdentityCreated {
        id: addr,
        msg: b"identity created for owner".to_string(),
    });
    event::emit(PolicyUpdatedEvent {
        identity_id: addr,
        budget_cap,
        expiration_ms,
    });

    transfer::share_object(identity);
    addr
}

fun stage_balance_internal<T>(
    identity: &mut IIdentityV2,
    key: String,
    received_balance: balance::Balance<T>,
) {
    let amount = received_balance.value();
    if (identity.staged_balances.contains(key)) {
        balance::join(identity.staged_balances.borrow_mut(key), received_balance);
    } else {
        identity.staged_balances.add(key, received_balance);
    };
    event::emit(VaultDepositEvent {
        identity_id: identity.id.uid_to_address(),
        coin_type: key,
        amount,
    });
}

// ── V2: Receive coins (Transfer-to-Object Receiving<Coin<T>> -> staged_balances Bag) ──
public fun receive_coin_v2<T>(
    identity: &mut IIdentityV2,
    key: String,
    sent_coin: Receiving<coin::Coin<T>>,
) {
    let coin = transfer::public_receive<coin::Coin<T>>(&mut identity.id, sent_coin);
    stage_balance_internal<T>(identity, key, coin::into_balance(coin));
}

// ── V2: Receive Address Balance / FundsAccumulator funds (`send_funds` -> staged_balances Bag) ──
public fun receive_funds_v2<T>(
    identity: &mut IIdentityV2,
    key: String,
    amount: u64,
) {
    assert!(amount > 0, EZeroAmount);
    let withdrawal = balance::withdraw_funds_from_object<T>(&mut identity.id, amount);
    let received_balance = balance::redeem_funds<T>(withdrawal);
    stage_balance_internal<T>(identity, key, received_balance);
}

// ── V2: Direct PTB Coin Deposit (Coin<T> -> staged_balances Bag for any token type T) ──
public fun deposit_coin_v2<T>(
    identity: &mut IIdentityV2,
    key: String,
    coin: coin::Coin<T>,
) {
    stage_balance_internal<T>(identity, key, coin::into_balance(coin));
}

// ── V2: Check if a token key exists in staged_balances Bag ──
public fun has_staged_balance_v2(identity: &IIdentityV2, key: String): bool {
    sui::bag::contains(&identity.staged_balances, key)
}

// ── V2: Withdraw with ZK proof ──
public fun withdraw_with_proof_v2<T>(
    identity: &mut IIdentityV2,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    nonce: vector<u8>,
    amount: u64,
    opt_sent_coin: Option<Receiving<coin::Coin<T>>>,
    recipient: address,
    key: String,
    clock: &sui::clock::Clock,
    ctx: &mut TxContext,
): coin::Coin<T> {

    // check the policy against is was given
    assert!(option::is_some(&identity.active_policy), EPolicyExpired);
    let policy = option::borrow_mut(&mut identity.active_policy);

    //check if the policy has expired
    assert!(sui::clock::timestamp_ms(clock) <= policy.expiration_ms, EPolicyExpired);
    assert!(policy.amount_spent + amount <= policy.budget_cap, EBudgetExceeded);
    assert!(
        std::vector::is_empty(&policy.allow_recipients) ||
        std::vector::contains(&policy.allow_recipients, &recipient),
        EInvalidProtocolScope
    );

    policy.amount_spent = policy.amount_spent + amount;

    assert!(!identity.used_nonces.contains(nonce), ENonceAlreadyUsed);

    let mut intent_data = vector[];
    vector::append(&mut intent_data, nonce);
    vector::append(&mut intent_data, bcs::to_bytes(&amount));
    vector::append(&mut intent_data, bcs::to_bytes(&recipient));

    let mut actual_intent_hash = keccak256(&intent_data);
    let first_byte = vector::borrow_mut(&mut actual_intent_hash, 0);
    *first_byte = *first_byte & 0x1F;
    std::vector::reverse(&mut actual_intent_hash);

    let mut expected_public_inputs = vector[];
    vector::append(&mut expected_public_inputs, identity.identity_hash);
    vector::append(&mut expected_public_inputs, actual_intent_hash);

    assert!(public_inputs_bytes == expected_public_inputs, EIntentMismatch);

    let proof_points = groth16::proof_points_from_bytes(proof_bytes);
    let public_inputs = groth16::public_proof_inputs_from_bytes(public_inputs_bytes);

    let valid = groth16::verify_groth16_proof(
        &groth16::bn254(),
        &identity.pvk,
        &public_inputs,
        &proof_points,
    );
    assert!(valid, EInvalidProof);

    identity.used_nonces.add(nonce, true);

    if (option::is_some(&opt_sent_coin)) {
        let sent_coin = option::destroy_some(opt_sent_coin);
        receive_coin_v2(identity, key, sent_coin);
    } else {
        option::destroy_none(opt_sent_coin);
    };

    assert!(bag::contains(&identity.staged_balances, key), ENoBalanceForKey);

    let withdrawn = balance::split<T>(identity.staged_balances.borrow_mut(key), amount);
    let out_coin = coin::from_balance<T>(withdrawn, ctx);

    event::emit(AgentExecutionEvent {
        identity_id: identity.id.uid_to_address(),
        nonce,
        amount,
        recipient,
        coin_type: key,
    });
    out_coin
}

// ── V2: Owner withdraw ──
public fun owner_withdraw_v2<T>(
    identity: &mut IIdentityV2,
    amount: u64,
    key: String,
    ctx: &mut TxContext
): coin::Coin<T> {
    assert!(tx_context::sender(ctx) == identity.owner, ENotOwner);
    assert!(bag::contains(&identity.staged_balances, key), ENoBalanceForKey);

    let withdrawn = balance::split<T>(
        identity.staged_balances.borrow_mut(key),
        amount
    );
    event::emit(OwnerWithdrawEvent {
        identity_id: identity.id.uid_to_address(),
        coin_type: key,
        amount,
        owner: identity.owner,
    });
    coin::from_balance<T>(withdrawn, ctx)
}

// ── V2: Staged balance ──
public fun staged_balance_v2<T>(identity: &IIdentityV2, key: String): u64 {
    if (!sui::bag::contains(&identity.staged_balances, key)) {
        return 0
    };
    let bal = sui::bag::borrow(&identity.staged_balances, key);
    balance::value<T>(bal)
}

// ── V2: Set policy ──
public fun set_policy_v2(
    identity: &mut IIdentityV2,
    budget_cap: u64,
    allow_recipients: vector<address>,
    expiration_ms: u64,
    ctx: &mut TxContext
) {
    assert!(ctx.sender() == identity.owner, ENotOwner);

    let policy = AgentPolicy {
        budget_cap,
        amount_spent: 0,
        daily_limit: budget_cap,
        spent_today: 0,
        last_reset_timestamp: 0,
        allow_recipients,
        expiration_ms,
        revoked: false,
    };

    if (option::is_some(&identity.active_policy)) {
        let _ = option::extract(&mut identity.active_policy);
    };
    option::fill(&mut identity.active_policy, policy);

    event::emit(PolicyUpdatedEvent {
        identity_id: identity.id.uid_to_address(),
        budget_cap,
        expiration_ms,
    });
}

// ── V2: Revoke policy ──
public fun revoke_policy_v2(identity: &mut IIdentityV2, ctx: &mut TxContext) {
    assert!(ctx.sender() == identity.owner, ENotOwner);
    if (option::is_some(&identity.active_policy)) {
        let _old_policy = option::extract(&mut identity.active_policy);
    }
}

// ── V2: Update allow list ──
public fun update_policy_allow_list_v2(allow_address: address, identity: &mut IIdentityV2, ctx: &mut TxContext) {
    assert!(identity.owner == ctx.sender(), ENotOwner);
    let policy = std::option::borrow_mut(&mut identity.active_policy);
    if (!vector::contains(&policy.allow_recipients, &allow_address)) {
        vector::push_back(&mut policy.allow_recipients, allow_address);
    }
}

// ── V5: Update allow list ──
public fun update_policy_allow_list_v5(
    mut allow_address: Option<address>, // <-- Added mut
    mut expiration_ms: Option<u64>,     // <-- Added mut
    mut budget_cap: Option<u64>,        // <-- Added mut
    identity: &mut IIdentityV2,
    ctx: &mut TxContext
) {
    assert!(identity.owner == ctx.sender(), ENotOwner);
    let policy = std::option::borrow_mut(&mut identity.active_policy);

    // Check if allow_address was provided, extract it, and push if it doesn't exist
    if (std::option::is_some(&allow_address)) {
        let addr = std::option::extract(&mut allow_address);
        if (!vector::contains(&policy.allow_recipients, &addr)) {
            vector::push_back(&mut policy.allow_recipients, addr);
        };
    };

    // Check and extract expiration_ms
    if (std::option::is_some(&expiration_ms)) {
        policy.expiration_ms = std::option::extract(&mut expiration_ms);
    };

    // Check and extract budget_cap
    if (std::option::is_some(&budget_cap)) {
        policy.budget_cap = std::option::extract(&mut budget_cap);
    };
}


public fun get_balance(iwallet: &IIdentityV2): &bag::Bag {
    &iwallet.staged_balances
}
