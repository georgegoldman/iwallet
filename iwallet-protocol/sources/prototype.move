#[allow(unused_const, lint(self_transfer))]
module iwallet::prototype;

use sui::table;
use sui::groth16;
use std::string::String;
use sui::coin;
use sui::balance;
use sui::transfer::Receiving;
use sui::bag;
use sui::dynamic_field;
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
const EInvalidIdentityHash: u64 = 12;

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

public struct CoinPolicyKey has copy, drop, store {
    coin_type: String,
}

public struct CoinPolicyCap has store, drop {
    budget_cap: u64,
    amount_spent: u64,
    expiration_ms: u64,
}

public struct CoinPolicyUpdatedEvent has copy, drop {
    identity_id: address,
    coin_type: String,
    budget_cap: u64,
    expiration_ms: u64,
}

public struct TrustedRecipientKey has copy, drop, store {
    recipient: address,
}

public struct TrustedRecipientEntry has store, drop {
    /// Optional per-recipient expiration timestamp in ms (`0` = inherits master policy expiration).
    expiration_ms: u64,
}

public struct TrustedRecipientUpdatedEvent has copy, drop {
    identity_id: address,
    recipient: address,
    trusted: bool,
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

public struct IdentityHashRotatedEvent has copy, drop {
    identity_id: address,
    owner: address,
    old_identity_hash: vector<u8>,
    new_identity_hash: vector<u8>,
}

public struct VaultObjectDepositedEvent has copy, drop {
    identity_id: address,
    object_id: ID,
    object_type: String,
}

public struct VaultObjectWithdrawnEvent has copy, drop {
    identity_id: address,
    object_id: ID,
    object_type: String,
    recipient: address,
    nonce: vector<u8>,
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

    // Verify an active un-revoked master policy exists and check recipient allow-list / V8 trusted bypass.
    assert!(option::is_some(&identity.active_policy), EPolicyExpired);
    let now_ms = sui::clock::timestamp_ms(clock);
    let coin_key = canonical_coin_key<T>();
    let is_trusted = is_trusted_recipient_internal(identity, recipient, now_ms);
    let has_coin_policy = {
        let policy_ref = option::borrow(&identity.active_policy);
        assert!(!policy_ref.revoked, EPolicyExpired);
        if (is_trusted) {
            assert!(now_ms <= policy_ref.expiration_ms, EPolicyExpired);
            false
        } else {
            assert!(
                std::vector::is_empty(&policy_ref.allow_recipients) ||
                std::vector::contains(&policy_ref.allow_recipients, &recipient),
                EInvalidProtocolScope
            );
            dynamic_field::exists<CoinPolicyKey>(&identity.id, CoinPolicyKey { coin_type: coin_key })
        }
    };

    if (!is_trusted) {
        if (has_coin_policy) {
            let coin_policy = dynamic_field::borrow_mut<CoinPolicyKey, CoinPolicyCap>(
                &mut identity.id,
                CoinPolicyKey { coin_type: coin_key }
            );
            assert!(now_ms <= coin_policy.expiration_ms, EPolicyExpired);
            assert!(
                coin_policy.amount_spent <= coin_policy.budget_cap &&
                amount <= coin_policy.budget_cap - coin_policy.amount_spent,
                EBudgetExceeded
            );
            coin_policy.amount_spent = coin_policy.amount_spent + amount;
        } else {
            let policy = option::borrow_mut(&mut identity.active_policy);
            assert!(now_ms <= policy.expiration_ms, EPolicyExpired);
            assert!(
                policy.amount_spent <= policy.budget_cap &&
                amount <= policy.budget_cap - policy.amount_spent,
                EBudgetExceeded
            );
            policy.amount_spent = policy.amount_spent + amount;
        };
    };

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

public fun canonical_coin_key<T>(): String {
    std::string::from_ascii(std::type_name::into_string(std::type_name::with_defining_ids<T>()))
}

// ── V3: Set per-coin spending policy (Passkey owner only) ──
public fun set_coin_policy_v3<T>(
    identity: &mut IIdentityV2,
    budget_cap: u64,
    expiration_ms: u64,
    ctx: &mut TxContext
) {
    assert!(ctx.sender() == identity.owner, ENotOwner);

    let coin_type = canonical_coin_key<T>();
    let key = CoinPolicyKey { coin_type };
    let cap = CoinPolicyCap {
        budget_cap,
        amount_spent: 0,
        expiration_ms,
    };

    if (dynamic_field::exists(&identity.id, key)) {
        let existing = dynamic_field::borrow_mut<CoinPolicyKey, CoinPolicyCap>(&mut identity.id, key);
        *existing = cap;
    } else {
        dynamic_field::add(&mut identity.id, key, cap);
    };

    event::emit(CoinPolicyUpdatedEvent {
        identity_id: identity.id.uid_to_address(),
        coin_type,
        budget_cap,
        expiration_ms,
    });
}

// ── V3: Inspect per-coin spending policy ──
public fun coin_policy_v3<T>(identity: &IIdentityV2): (bool, u64, u64, u64) {
    let key = CoinPolicyKey { coin_type: canonical_coin_key<T>() };
    if (!dynamic_field::exists(&identity.id, key)) {
        return (false, 0, 0, 0)
    };
    let cap = dynamic_field::borrow<CoinPolicyKey, CoinPolicyCap>(&identity.id, key);
    (true, cap.budget_cap, cap.amount_spent, cap.expiration_ms)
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

// ── V6: Rotate ZK identity commitment in-place (Passkey owner only) ──
public fun rotate_identity_hash_v6(
    identity: &mut IIdentityV2,
    new_identity_hash: vector<u8>,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == identity.owner, ENotOwner);
    assert!(vector::length(&new_identity_hash) == 32, EInvalidIdentityHash);
    assert!(new_identity_hash != identity.identity_hash, EInvalidIdentityHash);

    let old_identity_hash = identity.identity_hash;
    identity.identity_hash = new_identity_hash;

    event::emit(IdentityHashRotatedEvent {
        identity_id: identity.id.uid_to_address(),
        owner: identity.owner,
        old_identity_hash,
        new_identity_hash,
    });
}

public fun identity_hash_v2(identity: &IIdentityV2): vector<u8> {
    identity.identity_hash
}

// ── V6: Return coin directly to IIdentityV2's own Sui address (AddressOwner(identity_id)) ──
// Destroys 0-value coins cleanly; transfers non-zero coins to the vault address so balances
// and transaction Balance Changes appear natively on Suiscan while staying 100% under IIdentityV2 custody.
public fun return_coin_to_vault_v6<T>(
    identity: &mut IIdentityV2,
    coin: coin::Coin<T>,
) {
    let amount = coin::value(&coin);
    if (amount == 0) {
        coin::destroy_zero(coin);
    } else {
        let vault_addr = identity.id.uid_to_address();
        event::emit(VaultDepositEvent {
            identity_id: vault_addr,
            coin_type: canonical_coin_key<T>(),
            amount,
        });
        transfer::public_transfer(coin, vault_addr);
    };
}

// ── V6: Surface staged_balances[key] directly onto IIdentityV2's own Sui address ──
// 100% non-custodial: coins stay owned exclusively by `identity.id.uid_to_address()` (only
// `iwallet::prototype` can receive via `&mut identity.id`), while becoming natively visible on Suiscan.
public fun unstage_to_vault_address_v6<T>(
    identity: &mut IIdentityV2,
    key: String,
    ctx: &mut TxContext,
) {
    if (!sui::bag::contains(&identity.staged_balances, key)) {
        return
    };
    let bal: balance::Balance<T> = sui::bag::remove(&mut identity.staged_balances, key);
    let amount = balance::value(&bal);
    if (amount == 0) {
        balance::destroy_zero(bal);
        return
    };
    let out_coin = coin::from_balance<T>(bal, ctx);
    transfer::public_transfer(out_coin, identity.id.uid_to_address());
}

// ── V7: Generic Non-Custodial Object / NFT Vault Custody on IIdentityV2 ──

/// Derives a deterministic 64-bit tag from a Sui Object ID (first 8 bytes, little-endian u64)
/// so BN254 Groth16 ZK proofs (`keccak256(nonce || bcs::u64(tag) || bcs::address(recipient))`)
/// cryptographically bind BOTH the exact object ID and the target recipient.
public fun object_id_tag_v7(obj_id: ID): u64 {
    let bytes = object::id_to_bytes(&obj_id);
    let mut tag: u64 = 0;
    let mut i = 0;
    while (i < 8) {
        tag = tag | ((*vector::borrow(&bytes, i) as u64) << ((i * 8) as u8));
        i = i + 1;
    };
    tag
}

/// Settles any `T: key + store` object (NFT, accessory, capability) directly onto `IIdentityV2`'s
/// own Sui address (`AddressOwner(identity_id)`) so Suiscan displays `IIdentityV2` as the native
/// owner while keeping the asset 100% under `IIdentityV2` Transfer-to-Object custody.
public fun return_object_to_vault_v7<T: key + store>(
    identity: &mut IIdentityV2,
    obj: T,
) {
    let vault_addr = identity.id.uid_to_address();
    let object_id = object::id(&obj);
    event::emit(VaultObjectDepositedEvent {
        identity_id: vault_addr,
        object_id,
        object_type: canonical_coin_key<T>(),
    });
    transfer::public_transfer(obj, vault_addr);
}

/// Passkey / Owner escape hatch: withdraws any `T: key + store` object held at
/// `AddressOwner(identity_id)`. Only `identity.owner` can call this.
public fun owner_receive_object_v7<T: key + store>(
    identity: &mut IIdentityV2,
    sent_object: Receiving<T>,
    ctx: &TxContext,
): T {
    assert!(ctx.sender() == identity.owner, ENotOwner);
    let obj = transfer::public_receive<T>(&mut identity.id, sent_object);
    event::emit(VaultObjectWithdrawnEvent {
        identity_id: identity.id.uid_to_address(),
        object_id: object::id(&obj),
        object_type: canonical_coin_key<T>(),
        recipient: ctx.sender(),
        nonce: vector[],
    });
    obj
}

/// Groth16 ZK-proof-authorized extraction of any `T: key + store` object held at
/// `AddressOwner(identity_id)` for composable atomic PTBs (mutate + return, Kiosk list, burn).
public fun withdraw_object_with_proof_v7<T: key + store>(
    identity: &mut IIdentityV2,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    nonce: vector<u8>,
    sent_object: Receiving<T>,
    recipient: address,
    clock: &sui::clock::Clock,
): T {
    assert!(option::is_some(&identity.active_policy), EPolicyExpired);
    let now_ms = sui::clock::timestamp_ms(clock);
    let vault_addr = identity.id.uid_to_address();
    let is_trusted = is_trusted_recipient_internal(identity, recipient, now_ms);
    {
        let policy_ref = option::borrow(&identity.active_policy);
        assert!(!policy_ref.revoked, EPolicyExpired);
        assert!(now_ms <= policy_ref.expiration_ms, EPolicyExpired);
        assert!(
            recipient == vault_addr ||
            is_trusted ||
            std::vector::is_empty(&policy_ref.allow_recipients) ||
            std::vector::contains(&policy_ref.allow_recipients, &recipient),
            EInvalidProtocolScope
        );
    };

    assert!(!identity.used_nonces.contains(nonce), ENonceAlreadyUsed);

    let obj_id = transfer::receiving_object_id(&sent_object);
    let id_tag = object_id_tag_v7(obj_id);

    let mut intent_data = vector[];
    vector::append(&mut intent_data, nonce);
    vector::append(&mut intent_data, bcs::to_bytes(&id_tag));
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

    let obj = transfer::public_receive<T>(&mut identity.id, sent_object);
    event::emit(VaultObjectWithdrawnEvent {
        identity_id: vault_addr,
        object_id: obj_id,
        object_type: canonical_coin_key<T>(),
        recipient,
        nonce,
    });
    obj
}

/// Groth16 ZK-proof-authorized direct transfer of an object from `IIdentityV2` to `recipient`,
/// enforcing the proven recipient on-chain inside Move so no relayer can redirect the asset.
public fun transfer_object_with_proof_v7<T: key + store>(
    identity: &mut IIdentityV2,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    nonce: vector<u8>,
    sent_object: Receiving<T>,
    recipient: address,
    clock: &sui::clock::Clock,
) {
    let obj = withdraw_object_with_proof_v7<T>(
        identity,
        proof_bytes,
        public_inputs_bytes,
        nonce,
        sent_object,
        recipient,
        clock,
    );
    transfer::public_transfer(obj, recipient);
}

// ── V8: Per-Vault Trusted Recipient Allowlist (Cap-Exempt / Zero-Passkey Autonomous Transfers) ──

fun is_trusted_recipient_internal(
    identity: &IIdentityV2,
    recipient: address,
    now_ms: u64,
): bool {
    let key = TrustedRecipientKey { recipient };
    if (!dynamic_field::exists<TrustedRecipientKey>(&identity.id, key)) {
        return false
    };
    let entry = dynamic_field::borrow<TrustedRecipientKey, TrustedRecipientEntry>(&identity.id, key);
    entry.expiration_ms == 0 || now_ms <= entry.expiration_ms
}

fun upsert_trusted_recipient_internal(
    identity: &mut IIdentityV2,
    recipient: address,
    expiration_ms: u64,
) {
    assert!(recipient != @0x0, EInvalidProtocolScope);
    let key = TrustedRecipientKey { recipient };
    let entry = TrustedRecipientEntry { expiration_ms };
    if (dynamic_field::exists<TrustedRecipientKey>(&identity.id, key)) {
        let existing = dynamic_field::borrow_mut<TrustedRecipientKey, TrustedRecipientEntry>(
            &mut identity.id,
            key
        );
        *existing = entry;
    } else {
        dynamic_field::add(&mut identity.id, key, entry);
    };
    event::emit(TrustedRecipientUpdatedEvent {
        identity_id: identity.id.uid_to_address(),
        recipient,
        trusted: true,
        expiration_ms,
    });
}

/// Checks whether `recipient` is currently on this vault's V8 cap-exempt trusted allowlist.
public fun is_trusted_recipient_v8(
    identity: &IIdentityV2,
    recipient: address,
    clock: &sui::clock::Clock,
): bool {
    is_trusted_recipient_internal(identity, recipient, sui::clock::timestamp_ms(clock))
}

/// Adds or updates a cap-exempt trusted recipient on `IIdentityV2` (Passkey owner only).
/// Transfers to trusted recipients still require a valid BN254 Groth16 ZK proof bound to
/// `(nonce, amount, recipient)` and an active un-revoked master policy, but bypass the agent
/// spending budget cap without requiring per-transfer Passkey validation.
public fun add_trusted_recipient_v8(
    identity: &mut IIdentityV2,
    recipient: address,
    expiration_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == identity.owner, ENotOwner);
    upsert_trusted_recipient_internal(identity, recipient, expiration_ms);
}

/// Removes a recipient from `IIdentityV2`'s V8 cap-exempt trusted allowlist (Passkey owner only).
public fun remove_trusted_recipient_v8(
    identity: &mut IIdentityV2,
    recipient: address,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == identity.owner, ENotOwner);
    let key = TrustedRecipientKey { recipient };
    if (dynamic_field::exists<TrustedRecipientKey>(&identity.id, key)) {
        let _ = dynamic_field::remove<TrustedRecipientKey, TrustedRecipientEntry>(&mut identity.id, key);
    };
    event::emit(TrustedRecipientUpdatedEvent {
        identity_id: identity.id.uid_to_address(),
        recipient,
        trusted: false,
        expiration_ms: 0,
    });
}

/// Batch-adds multiple cap-exempt trusted recipients in a single Passkey-signed call (Passkey owner only).
public fun set_trusted_recipients_v8(
    identity: &mut IIdentityV2,
    recipients: vector<address>,
    expiration_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == identity.owner, ENotOwner);
    let len = vector::length(&recipients);
    let mut i = 0;
    while (i < len) {
        let addr = *vector::borrow(&recipients, i);
        if (addr != @0x0) {
            upsert_trusted_recipient_internal(identity, addr, expiration_ms);
        };
        i = i + 1;
    };
}

/// Creates a new non-custodial `IIdentityV2` for `owner` with initial policy + optional
/// default-seeded cap-exempt `trusted_recipients` (each removable anytime by `owner`).
public fun create_iidentity_for_owner_v8(
    name: String,
    owner: address,
    identity_hash: vector<u8>,
    vk_bytes: vector<u8>,
    budget_cap: u64,
    allow_recipients: vector<address>,
    trusted_recipients: vector<address>,
    expiration_ms: u64,
    ctx: &mut TxContext,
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

    let mut identity = IIdentityV2 {
        id: id_uid,
        name,
        owner,
        identity_hash,
        pvk,
        used_nonces: table::new<vector<u8>, bool>(ctx),
        staged_balances: bag::new(ctx),
        active_policy: option::some(policy),
        prev_identity: @0x0,
    };

    let tlen = vector::length(&trusted_recipients);
    let mut i = 0;
    while (i < tlen) {
        let taddr = *vector::borrow(&trusted_recipients, i);
        if (taddr != @0x0) {
            upsert_trusted_recipient_internal(&mut identity, taddr, 0);
        };
        i = i + 1;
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
