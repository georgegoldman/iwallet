/// Non-custodial BN254 Groth16 ZK Agent Vault (`iwallet::vault`) for Sui Mainnet.
///
/// Security & Guardrail Invariants enforced in Move bytecode:
/// 1. Owner sovereignty: `vault.owner` (Passkey / user wallet) holds unilateral withdraw,
///    policy configuration, emergency pause/resume, revocation, trusted-recipient management,
///    and ZK commitment rotation rights.
/// 2. Real on-chain spending guardrails: enforces BOTH total policy cap (`budget_cap` / `amount_spent`)
///    AND a rolling 24-hour daily cap (`daily_limit` / `spent_today` / `last_reset_timestamp`) via
///    `sui::clock::Clock` on both the master `AgentPolicy` and per-coin `CoinPolicyCap` overrides.
/// 3. Emergency circuit breaker: `pause_policy` / `resume_policy` freezes ALL autonomous ZK coin and
///    object withdrawals (including trusted recipients) in 1 transaction without erasing policy config.
/// 4. Canonical Bag keying: `staged_balances` is keyed strictly by `canonical_coin_key<T>()`
///    derived from the Move type parameter `<T>` — preventing cross-coin Bag key poisoning.
/// 5. Coin-bound Groth16 intent hash: `withdraw_with_proof<T>` binds
///    `keccak256(nonce || bcs(amount) || bcs(recipient) || canonical_coin_key<T>())`
///    into verified public inputs, preventing cross-token proof replay.
/// 6. Object-bound Groth16 intent hash: `withdraw_object_with_proof<T>` binds
///    `keccak256(nonce || bcs(object_id_tag(obj_id)) || bcs(recipient))` for NFT/object custody.
/// 7. Monotonic replay protection via `used_nonces: Table<vector<u8>, bool>` and rich guardrail
///    telemetry emitted on every execution for off-chain monitoring ("Always Watching" / Sui Guard).
#[allow(lint(self_transfer))]
module iwallet::vault;

use std::string::String;
use std::type_name;
use sui::bag::{Self, Bag};
use sui::balance::{Self, Balance};
use sui::bcs;
use sui::clock::{Self, Clock};
use sui::coin::{Self, Coin};
use sui::dynamic_field;
use sui::event;
use sui::groth16;
use sui::hash::keccak256;
use sui::table::{Self, Table};
use sui::transfer::Receiving;

const ONE_DAY_MS: u64 = 86_400_000;

// ── Errors ──
const EInvalidProof: u64 = 0;
const ENonceAlreadyUsed: u64 = 2;
const ENoBalanceForCoin: u64 = 3;
const EIntentMismatch: u64 = 4;
const EPolicyExpired: u64 = 5;
const EBudgetExceeded: u64 = 6;
const EInvalidRecipientScope: u64 = 7;
const ENotOwner: u64 = 8;
const EPolicyPaused: u64 = 9;
const EDailyLimitExceeded: u64 = 10;
const EZeroAmount: u64 = 11;
const EInvalidIdentityHash: u64 = 12;

// ── Events ──
public struct VaultCreatedEvent has copy, drop {
    vault_id: address,
    owner: address,
    name: String,
}

public struct AgentExecutionEvent has copy, drop {
    vault_id: address,
    nonce: vector<u8>,
    amount: u64,
    recipient: address,
    coin_type: String,
    amount_spent: u64,
    budget_cap: u64,
    spent_today: u64,
    daily_limit: u64,
    trusted_bypass: bool,
}

public struct PolicyUpdatedEvent has copy, drop {
    vault_id: address,
    budget_cap: u64,
    daily_limit: u64,
    expiration_ms: u64,
    paused: bool,
}

public struct PolicyPausedEvent has copy, drop {
    vault_id: address,
    paused: bool,
    owner: address,
}

public struct CoinPolicyUpdatedEvent has copy, drop {
    vault_id: address,
    coin_type: String,
    budget_cap: u64,
    daily_limit: u64,
    expiration_ms: u64,
}

public struct TrustedRecipientUpdatedEvent has copy, drop {
    vault_id: address,
    recipient: address,
    trusted: bool,
    expiration_ms: u64,
}

public struct VaultTxLinkedEvent has copy, drop {
    vault_id: address,
    protocol: String,
    action: String,
    reference: String,
    executor: address,
}

public struct VaultDepositEvent has copy, drop {
    vault_id: address,
    coin_type: String,
    amount: u64,
}

public struct OwnerWithdrawEvent has copy, drop {
    vault_id: address,
    coin_type: String,
    amount: u64,
    owner: address,
}

public struct IdentityHashRotatedEvent has copy, drop {
    vault_id: address,
    owner: address,
    old_identity_hash: vector<u8>,
    new_identity_hash: vector<u8>,
}

public struct VaultObjectDepositedEvent has copy, drop {
    vault_id: address,
    object_id: ID,
    object_type: String,
}

public struct VaultObjectWithdrawnEvent has copy, drop {
    vault_id: address,
    object_id: ID,
    object_type: String,
    recipient: address,
    nonce: vector<u8>,
}

// ── Dynamic Field Keys & Policy Structs ──
public struct CoinPolicyKey has copy, drop, store {
    coin_type: String,
}

public struct CoinPolicyCap has store, drop {
    budget_cap: u64,
    amount_spent: u64,
    daily_limit: u64,
    spent_today: u64,
    last_reset_timestamp: u64,
    expiration_ms: u64,
}

public struct TrustedRecipientKey has copy, drop, store {
    recipient: address,
}

public struct TrustedRecipientEntry has store, drop {
    /// Optional per-recipient expiration timestamp in ms (`0` = inherits master policy expiration).
    expiration_ms: u64,
}

public struct AgentPolicy has store, drop {
    budget_cap: u64,
    amount_spent: u64,
    /// Enforced 24-hour rolling spending cap (`0` = no separate daily cap beyond `budget_cap`).
    daily_limit: u64,
    spent_today: u64,
    last_reset_timestamp: u64,
    allow_recipients: vector<address>,
    expiration_ms: u64,
    /// Emergency circuit breaker: when `true`, ALL autonomous ZK withdrawals are halted.
    paused: bool,
}

/// Multi-asset non-custodial ZK Agent Vault shared on Sui.
public struct Vault has key, store {
    id: UID,
    name: String,
    owner: address,
    identity_hash: vector<u8>,
    pvk: groth16::PreparedVerifyingKey,
    used_nonces: Table<vector<u8>, bool>,
    staged_balances: Bag,
    active_policy: Option<AgentPolicy>,
}

// ── Pure Type & Hash Helpers ──

/// Canonical Move coin/object type key (`0000...0002::sui::SUI`, without leading `0x`).
public fun canonical_coin_key<T>(): String {
    std::string::from_ascii(type_name::into_string(type_name::with_defining_ids<T>()))
}

/// Derives a deterministic 64-bit tag from a Sui Object ID (first 8 bytes, little-endian u64)
/// for Groth16 object withdrawal intent binding.
public fun object_id_tag(obj_id: ID): u64 {
    let bytes = object::id_to_bytes(&obj_id);
    let mut tag: u64 = 0;
    let mut i = 0;
    while (i < 8) {
        tag = tag | ((*vector::borrow(&bytes, i) as u64) << ((i * 8) as u8));
        i = i + 1;
    };
    tag
}

fun compute_intent_hash_bytes(intent_data: &vector<u8>): vector<u8> {
    let mut actual_intent_hash = keccak256(intent_data);
    let first_byte = vector::borrow_mut(&mut actual_intent_hash, 0);
    *first_byte = *first_byte & 0x1F;
    vector::reverse(&mut actual_intent_hash);
    actual_intent_hash
}

fun verify_groth16_intent(
    vault: &Vault,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    actual_intent_hash: vector<u8>,
) {
    let mut expected_public_inputs = vector[];
    vector::append(&mut expected_public_inputs, vault.identity_hash);
    vector::append(&mut expected_public_inputs, actual_intent_hash);
    assert!(public_inputs_bytes == expected_public_inputs, EIntentMismatch);

    let proof_points = groth16::proof_points_from_bytes(proof_bytes);
    let public_inputs = groth16::public_proof_inputs_from_bytes(public_inputs_bytes);
    let valid = groth16::verify_groth16_proof(
        &groth16::bn254(),
        &vault.pvk,
        &public_inputs,
        &proof_points,
    );
    assert!(valid, EInvalidProof);
}

fun enforce_rolling_daily_limit(
    daily_limit: u64,
    spent_today: &mut u64,
    last_reset_timestamp: &mut u64,
    amount: u64,
    now_ms: u64,
) {
    if (daily_limit > 0) {
        if (*last_reset_timestamp == 0 || now_ms >= *last_reset_timestamp + ONE_DAY_MS) {
            *spent_today = 0;
            *last_reset_timestamp = now_ms;
        };
        assert!(
            *spent_today <= daily_limit && amount <= daily_limit - *spent_today,
            EDailyLimitExceeded
        );
        *spent_today = *spent_today + amount;
    };
}

// ── Vault Creation ──

/// Creates a shared non-custodial `Vault` for an explicit user `owner` (e.g. Passkey address)
/// with total `budget_cap`, enforced 24h `daily_limit`, allowlist, and optional `trusted_recipients`.
public fun create_vault(
    name: String,
    owner: address,
    identity_hash: vector<u8>,
    vk_bytes: vector<u8>,
    budget_cap: u64,
    daily_limit: u64,
    allow_recipients: vector<address>,
    trusted_recipients: vector<address>,
    expiration_ms: u64,
    ctx: &mut TxContext,
): address {
    assert!(owner != @0x0 && owner != ctx.sender(), ENotOwner);
    assert!(vector::length(&identity_hash) == 32, EInvalidIdentityHash);

    let pvk = groth16::prepare_verifying_key(&groth16::bn254(), &vk_bytes);
    let id_uid = object::new(ctx);
    let addr = id_uid.uid_to_address();

    let policy = AgentPolicy {
        budget_cap,
        amount_spent: 0,
        daily_limit,
        spent_today: 0,
        last_reset_timestamp: 0,
        allow_recipients,
        expiration_ms,
        paused: false,
    };

    let mut vault = Vault {
        id: id_uid,
        name,
        owner,
        identity_hash,
        pvk,
        used_nonces: table::new<vector<u8>, bool>(ctx),
        staged_balances: bag::new(ctx),
        active_policy: option::some(policy),
    };

    let tlen = vector::length(&trusted_recipients);
    let mut i = 0;
    while (i < tlen) {
        let taddr = *vector::borrow(&trusted_recipients, i);
        if (taddr != @0x0) {
            upsert_trusted_recipient_internal(&mut vault, taddr, 0);
        };
        i = i + 1;
    };

    event::emit(VaultCreatedEvent {
        vault_id: addr,
        owner,
        name: vault.name,
    });
    event::emit(PolicyUpdatedEvent {
        vault_id: addr,
        budget_cap,
        daily_limit,
        expiration_ms,
        paused: false,
    });

    transfer::share_object(vault);
    addr
}

// ── Coin Deposits, TTO Receiving & Direct Vault Settlement ──

fun stage_balance_internal<T>(vault: &mut Vault, received_balance: Balance<T>) {
    let amount = received_balance.value();
    assert!(amount > 0, EZeroAmount);
    let key = canonical_coin_key<T>();
    if (vault.staged_balances.contains(key)) {
        balance::join(vault.staged_balances.borrow_mut<String, Balance<T>>(key), received_balance);
    } else {
        vault.staged_balances.add(key, received_balance);
    };
    event::emit(VaultDepositEvent {
        vault_id: vault.id.uid_to_address(),
        coin_type: key,
        amount,
    });
}

/// Receives a Transfer-to-Object `Coin<T>` sent to the vault address into `staged_balances`.
public fun receive_coin<T>(vault: &mut Vault, sent_coin: Receiving<Coin<T>>) {
    let coin = transfer::public_receive<Coin<T>>(&mut vault.id, sent_coin);
    stage_balance_internal<T>(vault, coin::into_balance(coin));
}

/// Redeems Address Balance (`send_funds`) funds at the vault address into `staged_balances`.
public fun receive_funds<T>(vault: &mut Vault, amount: u64) {
    assert!(amount > 0, EZeroAmount);
    let withdrawal = balance::withdraw_funds_from_object<T>(&mut vault.id, amount);
    let received_balance = balance::redeem_funds<T>(withdrawal);
    stage_balance_internal<T>(vault, received_balance);
}

/// Direct PTB coin deposit into `staged_balances` keyed strictly by `canonical_coin_key<T>()`.
public fun deposit_coin<T>(vault: &mut Vault, coin: Coin<T>) {
    stage_balance_internal<T>(vault, coin::into_balance(coin));
}

/// Returns a `Coin<T>` directly to `AddressOwner(vault_id)` so balances appear natively on Suiscan
/// while staying 100% under Transfer-to-Object custody of `Vault`.
public fun return_coin_to_vault<T>(vault: &mut Vault, coin: Coin<T>) {
    let amount = coin::value(&coin);
    if (amount == 0) {
        coin::destroy_zero(coin);
    } else {
        let vault_addr = vault.id.uid_to_address();
        event::emit(VaultDepositEvent {
            vault_id: vault_addr,
            coin_type: canonical_coin_key<T>(),
            amount,
        });
        transfer::public_transfer(coin, vault_addr);
    };
}

/// Surfaces any `staged_balances[canonical_coin_key<T>()]` back onto `AddressOwner(vault_id)`.
public fun unstage_to_vault_address<T>(vault: &mut Vault, ctx: &mut TxContext) {
    let key = canonical_coin_key<T>();
    if (!bag::contains(&vault.staged_balances, key)) {
        return
    };
    let bal: Balance<T> = bag::remove(&mut vault.staged_balances, key);
    let amount = balance::value(&bal);
    if (amount == 0) {
        balance::destroy_zero(bal);
        return
    };
    let out_coin = coin::from_balance<T>(bal, ctx);
    transfer::public_transfer(out_coin, vault.id.uid_to_address());
}

// ── Coin Withdrawals (ZK Proof & Owner Escape Hatch) ──

/// Groth16 ZK-proof-authorized withdrawal of `Coin<T>` from `staged_balances`.
/// Enforces:
/// - Emergency pause circuit breaker (`!policy.paused`, blocks even trusted recipients)
/// - Total `budget_cap` AND rolling 24h `daily_limit` (per-coin override or master policy)
/// - Coin-bound Groth16 `intent_hash` (`nonce || amount || recipient || canonical_coin_key<T>()`)
/// - Replay protection via `used_nonces`
public fun withdraw_with_proof<T>(
    vault: &mut Vault,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    nonce: vector<u8>,
    amount: u64,
    opt_sent_coin: Option<Receiving<Coin<T>>>,
    recipient: address,
    clock: &Clock,
    ctx: &mut TxContext,
): Coin<T> {
    assert!(amount > 0, EZeroAmount);
    assert!(option::is_some(&vault.active_policy), EPolicyExpired);

    let now_ms = clock::timestamp_ms(clock);
    let coin_key = canonical_coin_key<T>();
    let is_trusted = is_trusted_recipient_internal(vault, recipient, now_ms);

    let has_coin_policy = {
        let policy_ref = option::borrow(&vault.active_policy);
        // Circuit breaker halts ALL autonomous executions (even trusted recipients)
        assert!(!policy_ref.paused, EPolicyPaused);
        if (is_trusted) {
            assert!(now_ms <= policy_ref.expiration_ms, EPolicyExpired);
            false
        } else {
            assert!(
                vector::is_empty(&policy_ref.allow_recipients) ||
                vector::contains(&policy_ref.allow_recipients, &recipient),
                EInvalidRecipientScope
            );
            dynamic_field::exists<CoinPolicyKey>(&vault.id, CoinPolicyKey { coin_type: coin_key })
        }
    };

    let (ev_amount_spent, ev_budget_cap, ev_spent_today, ev_daily_limit) = if (!is_trusted) {
        if (has_coin_policy) {
            let coin_policy = dynamic_field::borrow_mut<CoinPolicyKey, CoinPolicyCap>(
                &mut vault.id,
                CoinPolicyKey { coin_type: coin_key }
            );
            assert!(now_ms <= coin_policy.expiration_ms, EPolicyExpired);
            assert!(
                coin_policy.amount_spent <= coin_policy.budget_cap &&
                amount <= coin_policy.budget_cap - coin_policy.amount_spent,
                EBudgetExceeded
            );
            enforce_rolling_daily_limit(
                coin_policy.daily_limit,
                &mut coin_policy.spent_today,
                &mut coin_policy.last_reset_timestamp,
                amount,
                now_ms,
            );
            coin_policy.amount_spent = coin_policy.amount_spent + amount;
            (
                coin_policy.amount_spent,
                coin_policy.budget_cap,
                coin_policy.spent_today,
                coin_policy.daily_limit,
            )
        } else {
            let policy = option::borrow_mut(&mut vault.active_policy);
            assert!(now_ms <= policy.expiration_ms, EPolicyExpired);
            assert!(
                policy.amount_spent <= policy.budget_cap &&
                amount <= policy.budget_cap - policy.amount_spent,
                EBudgetExceeded
            );
            enforce_rolling_daily_limit(
                policy.daily_limit,
                &mut policy.spent_today,
                &mut policy.last_reset_timestamp,
                amount,
                now_ms,
            );
            policy.amount_spent = policy.amount_spent + amount;
            (policy.amount_spent, policy.budget_cap, policy.spent_today, policy.daily_limit)
        }
    } else {
        let policy_ref = option::borrow(&vault.active_policy);
        (policy_ref.amount_spent, policy_ref.budget_cap, policy_ref.spent_today, policy_ref.daily_limit)
    };

    assert!(!vault.used_nonces.contains(nonce), ENonceAlreadyUsed);

    let mut intent_data = vector[];
    vector::append(&mut intent_data, nonce);
    vector::append(&mut intent_data, bcs::to_bytes(&amount));
    vector::append(&mut intent_data, bcs::to_bytes(&recipient));
    vector::append(&mut intent_data, *coin_key.as_bytes());

    let actual_intent_hash = compute_intent_hash_bytes(&intent_data);
    verify_groth16_intent(vault, proof_bytes, public_inputs_bytes, actual_intent_hash);

    vault.used_nonces.add(nonce, true);

    if (option::is_some(&opt_sent_coin)) {
        let sent_coin = option::destroy_some(opt_sent_coin);
        receive_coin<T>(vault, sent_coin);
    } else {
        option::destroy_none(opt_sent_coin);
    };

    assert!(bag::contains(&vault.staged_balances, coin_key), ENoBalanceForCoin);

    let withdrawn = balance::split<T>(
        vault.staged_balances.borrow_mut<String, Balance<T>>(coin_key),
        amount
    );
    let out_coin = coin::from_balance<T>(withdrawn, ctx);

    event::emit(AgentExecutionEvent {
        vault_id: vault.id.uid_to_address(),
        nonce,
        amount,
        recipient,
        coin_type: coin_key,
        amount_spent: ev_amount_spent,
        budget_cap: ev_budget_cap,
        spent_today: ev_spent_today,
        daily_limit: ev_daily_limit,
        trusted_bypass: is_trusted,
    });
    out_coin
}

/// Owner-sovereign escape hatch: withdraws `amount` of `Coin<T>` from `staged_balances`
/// (always works even when policy is paused, expired, or revoked).
public fun owner_withdraw<T>(vault: &mut Vault, amount: u64, ctx: &mut TxContext): Coin<T> {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(amount > 0, EZeroAmount);
    let coin_key = canonical_coin_key<T>();
    assert!(bag::contains(&vault.staged_balances, coin_key), ENoBalanceForCoin);

    let withdrawn = balance::split<T>(
        vault.staged_balances.borrow_mut<String, Balance<T>>(coin_key),
        amount
    );
    event::emit(OwnerWithdrawEvent {
        vault_id: vault.id.uid_to_address(),
        coin_type: coin_key,
        amount,
        owner: vault.owner,
    });
    coin::from_balance<T>(withdrawn, ctx)
}

// ── Spending Guardrails, Daily Caps & Circuit Breaker (Owner Only) ──

/// Replaces the master spending policy and resets `amount_spent = 0` & `spent_today = 0`.
public fun set_policy(
    vault: &mut Vault,
    budget_cap: u64,
    daily_limit: u64,
    allow_recipients: vector<address>,
    expiration_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    let policy = AgentPolicy {
        budget_cap,
        amount_spent: 0,
        daily_limit,
        spent_today: 0,
        last_reset_timestamp: 0,
        allow_recipients,
        expiration_ms,
        paused: false,
    };
    if (option::is_some(&vault.active_policy)) {
        let _ = option::extract(&mut vault.active_policy);
    };
    option::fill(&mut vault.active_policy, policy);

    event::emit(PolicyUpdatedEvent {
        vault_id: vault.id.uid_to_address(),
        budget_cap,
        daily_limit,
        expiration_ms,
        paused: false,
    });
}

/// Incrementally updates an active master policy's allowlist, expiration, total cap, and/or daily cap.
public fun update_policy(
    mut allow_address: Option<address>,
    mut expiration_ms: Option<u64>,
    mut budget_cap: Option<u64>,
    mut daily_limit: Option<u64>,
    vault: &mut Vault,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(option::is_some(&vault.active_policy), EPolicyExpired);
    let policy = option::borrow_mut(&mut vault.active_policy);

    if (option::is_some(&allow_address)) {
        let addr = option::extract(&mut allow_address);
        if (addr != @0x0 && !vector::contains(&policy.allow_recipients, &addr)) {
            vector::push_back(&mut policy.allow_recipients, addr);
        };
    };
    if (option::is_some(&expiration_ms)) {
        policy.expiration_ms = option::extract(&mut expiration_ms);
    };
    if (option::is_some(&budget_cap)) {
        policy.budget_cap = option::extract(&mut budget_cap);
    };
    if (option::is_some(&daily_limit)) {
        policy.daily_limit = option::extract(&mut daily_limit);
    };

    event::emit(PolicyUpdatedEvent {
        vault_id: vault.id.uid_to_address(),
        budget_cap: policy.budget_cap,
        daily_limit: policy.daily_limit,
        expiration_ms: policy.expiration_ms,
        paused: policy.paused,
    });
}

/// Emergency circuit breaker: freezes all autonomous ZK withdrawals immediately without wiping limits.
public fun pause_policy(vault: &mut Vault, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(option::is_some(&vault.active_policy), EPolicyExpired);
    let policy = option::borrow_mut(&mut vault.active_policy);
    policy.paused = true;
    event::emit(PolicyPausedEvent {
        vault_id: vault.id.uid_to_address(),
        paused: true,
        owner: vault.owner,
    });
}

/// Resumes a paused policy (owner only).
public fun resume_policy(vault: &mut Vault, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(option::is_some(&vault.active_policy), EPolicyExpired);
    let policy = option::borrow_mut(&mut vault.active_policy);
    policy.paused = false;
    event::emit(PolicyPausedEvent {
        vault_id: vault.id.uid_to_address(),
        paused: false,
        owner: vault.owner,
    });
}

/// Removes an address from `active_policy.allow_recipients` (owner only).
public fun remove_allow_recipient(vault: &mut Vault, recipient: address, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(option::is_some(&vault.active_policy), EPolicyExpired);
    let policy = option::borrow_mut(&mut vault.active_policy);
    let (found, idx) = vector::index_of(&policy.allow_recipients, &recipient);
    if (found) {
        vector::swap_remove(&mut policy.allow_recipients, idx);
    };
}

/// Immediately revokes and clears the active policy, halting all autonomous ZK executions until re-set.
public fun revoke_policy(vault: &mut Vault, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    if (option::is_some(&vault.active_policy)) {
        let _ = option::extract(&mut vault.active_policy);
    };
    event::emit(PolicyUpdatedEvent {
        vault_id: vault.id.uid_to_address(),
        budget_cap: 0,
        daily_limit: 0,
        expiration_ms: 0,
        paused: true,
    });
}

/// Sets or updates per-coin total & 24h daily spending caps for `Coin<T>` (owner only).
public fun set_coin_policy<T>(
    vault: &mut Vault,
    budget_cap: u64,
    daily_limit: u64,
    expiration_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    let coin_type = canonical_coin_key<T>();
    let key = CoinPolicyKey { coin_type };
    let cap = CoinPolicyCap {
        budget_cap,
        amount_spent: 0,
        daily_limit,
        spent_today: 0,
        last_reset_timestamp: 0,
        expiration_ms,
    };

    if (dynamic_field::exists(&vault.id, key)) {
        let existing = dynamic_field::borrow_mut<CoinPolicyKey, CoinPolicyCap>(&mut vault.id, key);
        *existing = cap;
    } else {
        dynamic_field::add(&mut vault.id, key, cap);
    };

    event::emit(CoinPolicyUpdatedEvent {
        vault_id: vault.id.uid_to_address(),
        coin_type,
        budget_cap,
        daily_limit,
        expiration_ms,
    });
}

// ── Trusted Recipient Allowlist (Cap-Exempt Autonomous Transfers, Owner Only) ──

fun is_trusted_recipient_internal(vault: &Vault, recipient: address, now_ms: u64): bool {
    let key = TrustedRecipientKey { recipient };
    if (!dynamic_field::exists<TrustedRecipientKey>(&vault.id, key)) {
        return false
    };
    let entry = dynamic_field::borrow<TrustedRecipientKey, TrustedRecipientEntry>(&vault.id, key);
    entry.expiration_ms == 0 || now_ms <= entry.expiration_ms
}

fun upsert_trusted_recipient_internal(vault: &mut Vault, recipient: address, expiration_ms: u64) {
    assert!(recipient != @0x0, EInvalidRecipientScope);
    let key = TrustedRecipientKey { recipient };
    let entry = TrustedRecipientEntry { expiration_ms };
    if (dynamic_field::exists<TrustedRecipientKey>(&vault.id, key)) {
        let existing = dynamic_field::borrow_mut<TrustedRecipientKey, TrustedRecipientEntry>(
            &mut vault.id,
            key
        );
        *existing = entry;
    } else {
        dynamic_field::add(&mut vault.id, key, entry);
    };
    event::emit(TrustedRecipientUpdatedEvent {
        vault_id: vault.id.uid_to_address(),
        recipient,
        trusted: true,
        expiration_ms,
    });
}

public fun add_trusted_recipient(
    vault: &mut Vault,
    recipient: address,
    expiration_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    upsert_trusted_recipient_internal(vault, recipient, expiration_ms);
}

public fun remove_trusted_recipient(vault: &mut Vault, recipient: address, ctx: &TxContext) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    let key = TrustedRecipientKey { recipient };
    if (dynamic_field::exists<TrustedRecipientKey>(&vault.id, key)) {
        let _ = dynamic_field::remove<TrustedRecipientKey, TrustedRecipientEntry>(&mut vault.id, key);
    };
    event::emit(TrustedRecipientUpdatedEvent {
        vault_id: vault.id.uid_to_address(),
        recipient,
        trusted: false,
        expiration_ms: 0,
    });
}

public fun set_trusted_recipients(
    vault: &mut Vault,
    recipients: vector<address>,
    expiration_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    let len = vector::length(&recipients);
    let mut i = 0;
    while (i < len) {
        let addr = *vector::borrow(&recipients, i);
        if (addr != @0x0) {
            upsert_trusted_recipient_internal(vault, addr, expiration_ms);
        };
        i = i + 1;
    };
}

// ── ZK Identity Commitment Rotation (Owner Only) ──

public fun rotate_identity_hash(
    vault: &mut Vault,
    new_identity_hash: vector<u8>,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    assert!(vector::length(&new_identity_hash) == 32, EInvalidIdentityHash);
    assert!(new_identity_hash != vault.identity_hash, EInvalidIdentityHash);

    let old_identity_hash = vault.identity_hash;
    vault.identity_hash = new_identity_hash;

    event::emit(IdentityHashRotatedEvent {
        vault_id: vault.id.uid_to_address(),
        owner: vault.owner,
        old_identity_hash,
        new_identity_hash,
    });
}

// ── Generic Non-Custodial Object / NFT Custody on Vault ──

public fun return_object_to_vault<T: key + store>(vault: &mut Vault, obj: T) {
    let vault_addr = vault.id.uid_to_address();
    let object_id = object::id(&obj);
    event::emit(VaultObjectDepositedEvent {
        vault_id: vault_addr,
        object_id,
        object_type: canonical_coin_key<T>(),
    });
    transfer::public_transfer(obj, vault_addr);
}

public fun owner_receive_object<T: key + store>(
    vault: &mut Vault,
    sent_object: Receiving<T>,
    ctx: &TxContext,
): T {
    assert!(ctx.sender() == vault.owner, ENotOwner);
    let obj = transfer::public_receive<T>(&mut vault.id, sent_object);
    event::emit(VaultObjectWithdrawnEvent {
        vault_id: vault.id.uid_to_address(),
        object_id: object::id(&obj),
        object_type: canonical_coin_key<T>(),
        recipient: ctx.sender(),
        nonce: vector[],
    });
    obj
}

public fun withdraw_object_with_proof<T: key + store>(
    vault: &mut Vault,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    nonce: vector<u8>,
    sent_object: Receiving<T>,
    recipient: address,
    clock: &Clock,
): T {
    assert!(option::is_some(&vault.active_policy), EPolicyExpired);
    let now_ms = clock::timestamp_ms(clock);
    let vault_addr = vault.id.uid_to_address();
    let is_trusted = is_trusted_recipient_internal(vault, recipient, now_ms);
    {
        let policy_ref = option::borrow(&vault.active_policy);
        assert!(!policy_ref.paused, EPolicyPaused);
        assert!(now_ms <= policy_ref.expiration_ms, EPolicyExpired);
        assert!(
            recipient == vault_addr ||
            is_trusted ||
            vector::is_empty(&policy_ref.allow_recipients) ||
            vector::contains(&policy_ref.allow_recipients, &recipient),
            EInvalidRecipientScope
        );
    };

    assert!(!vault.used_nonces.contains(nonce), ENonceAlreadyUsed);

    let obj_id = transfer::receiving_object_id(&sent_object);
    let id_tag = object_id_tag(obj_id);

    let mut intent_data = vector[];
    vector::append(&mut intent_data, nonce);
    vector::append(&mut intent_data, bcs::to_bytes(&id_tag));
    vector::append(&mut intent_data, bcs::to_bytes(&recipient));

    let actual_intent_hash = compute_intent_hash_bytes(&intent_data);
    verify_groth16_intent(vault, proof_bytes, public_inputs_bytes, actual_intent_hash);

    vault.used_nonces.add(nonce, true);

    let obj = transfer::public_receive<T>(&mut vault.id, sent_object);
    event::emit(VaultObjectWithdrawnEvent {
        vault_id: vault_addr,
        object_id: obj_id,
        object_type: canonical_coin_key<T>(),
        recipient,
        nonce,
    });
    obj
}

public fun transfer_object_with_proof<T: key + store>(
    vault: &mut Vault,
    proof_bytes: vector<u8>,
    public_inputs_bytes: vector<u8>,
    nonce: vector<u8>,
    sent_object: Receiving<T>,
    recipient: address,
    clock: &Clock,
) {
    let obj = withdraw_object_with_proof<T>(
        vault,
        proof_bytes,
        public_inputs_bytes,
        nonce,
        sent_object,
        recipient,
        clock,
    );
    transfer::public_transfer(obj, recipient);
}

// ── Audit Trace Linking ──

public fun link_transaction(
    vault: &mut Vault,
    protocol: String,
    action: String,
    reference: String,
    ctx: &TxContext,
) {
    event::emit(VaultTxLinkedEvent {
        vault_id: vault.id.uid_to_address(),
        protocol,
        action,
        reference,
        executor: ctx.sender(),
    });
}

// ── Read-Only Guardrail & State Views ──

public fun owner(vault: &Vault): address { vault.owner }

public fun identity_hash(vault: &Vault): vector<u8> { vault.identity_hash }

public fun staged_balance<T>(vault: &Vault): u64 {
    let key = canonical_coin_key<T>();
    if (!bag::contains(&vault.staged_balances, key)) {
        return 0
    };
    balance::value(vault.staged_balances.borrow<String, Balance<T>>(key))
}

/// Returns `(exists, paused, budget_cap, amount_spent, daily_limit, spent_today, last_reset_timestamp, expiration_ms)`.
public fun policy_status(vault: &Vault): (bool, bool, u64, u64, u64, u64, u64, u64) {
    if (!option::is_some(&vault.active_policy)) {
        return (false, true, 0, 0, 0, 0, 0, 0)
    };
    let p = option::borrow(&vault.active_policy);
    (true, p.paused, p.budget_cap, p.amount_spent, p.daily_limit, p.spent_today, p.last_reset_timestamp, p.expiration_ms)
}

/// Returns `(exists, budget_cap, amount_spent, daily_limit, spent_today, last_reset_timestamp, expiration_ms)`.
public fun coin_policy<T>(vault: &Vault): (bool, u64, u64, u64, u64, u64, u64) {
    let key = CoinPolicyKey { coin_type: canonical_coin_key<T>() };
    if (!dynamic_field::exists(&vault.id, key)) {
        return (false, 0, 0, 0, 0, 0, 0)
    };
    let cap = dynamic_field::borrow<CoinPolicyKey, CoinPolicyCap>(&vault.id, key);
    (true, cap.budget_cap, cap.amount_spent, cap.daily_limit, cap.spent_today, cap.last_reset_timestamp, cap.expiration_ms)
}

public fun is_trusted_recipient(vault: &Vault, recipient: address, clock: &Clock): bool {
    is_trusted_recipient_internal(vault, recipient, clock::timestamp_ms(clock))
}
