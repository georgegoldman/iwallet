/// Seal access policy for iWallet ZK credentials (zk_secret / salt / witness).
///
/// A shared `VaultPolicy` lists the addresses (e.g. the backend relayer) that may ask Seal key
/// servers for decryption keys. Ciphertexts are encrypted under the identity
/// `[VaultPolicy object id bytes] ++ [nonce]`, so only callers on the allowlist pass `seal_approve`.
module iwallet_seal::zk_vault;

use sui::clock::Clock;
use sui::event;

const ENoAccess: u64 = 1;
const ENotAdmin: u64 = 2;
const EPolicyPaused: u64 = 3;
const EPolicyExpired: u64 = 4;
const EInvalidAddress: u64 = 5;
const EInvalidExpiry: u64 = 6;

public struct VaultPolicy has key {
    id: UID,
    admin: address,
    approved: vector<address>,
}

public struct VaultPolicyCreated has copy, drop {
    policy_id: ID,
    admin: address,
}

/// Create and share a policy. The sender becomes admin and is approved by default.
public fun create(mut approved: vector<address>, ctx: &mut TxContext) {
    let admin = ctx.sender();
    if (!approved.contains(&admin)) approved.push_back(admin);
    let policy = VaultPolicy { id: object::new(ctx), admin, approved };
    event::emit(VaultPolicyCreated { policy_id: object::id(&policy), admin });
    transfer::share_object(policy);
}

entry fun create_entry(approved: vector<address>, ctx: &mut TxContext) {
    create(approved, ctx);
}

public fun add_approved(policy: &mut VaultPolicy, who: address, ctx: &TxContext) {
    assert!(ctx.sender() == policy.admin, ENotAdmin);
    assert!(who != @0x0, EInvalidAddress);
    if (!policy.approved.contains(&who)) policy.approved.push_back(who);
}

public fun remove_approved(policy: &mut VaultPolicy, who: address, ctx: &TxContext) {
    assert!(ctx.sender() == policy.admin, ENotAdmin);
    let (found, idx) = policy.approved.index_of(&who);
    if (found) {
        policy.approved.remove(idx);
    };
}

fun is_prefix(prefix: vector<u8>, word: vector<u8>): bool {
    if (prefix.length() > word.length()) return false;
    let mut i = 0;
    while (i < prefix.length()) {
        if (prefix[i] != word[i]) return false;
        i = i + 1;
    };
    true
}

fun check_policy(id: vector<u8>, policy: &VaultPolicy, caller: address): bool {
    is_prefix(policy.id.to_bytes(), id) && policy.approved.contains(&caller)
}

/// Called by Seal key servers (dry run) before releasing a key for `id`.
entry fun seal_approve(id: vector<u8>, policy: &VaultPolicy, ctx: &TxContext) {
    assert!(check_policy(id, policy, ctx.sender()), ENoAccess);
}

// ── Time-Bounded, Pausable Autopilot Keeper Seal Policy ──

/// Standalone Seal access policy for Autopilot keeper signing keys when used alongside `VaultPolicy`.
/// Ciphertexts are encrypted under `[AutopilotPolicy object id bytes] ++ [session_nonce]`.
public struct AutopilotPolicy has key {
    id: UID,
    owner: address,
    keeper: address,
    session_vault_id: ID,
    paused: bool,
    expires_at_ms: u64,
}

public struct AutopilotPolicyCreated has copy, drop {
    policy_id: ID,
    owner: address,
    keeper: address,
    session_vault_id: ID,
    expires_at_ms: u64,
}

public fun create_autopilot_policy(
    keeper: address,
    session_vault_id: ID,
    expires_at_ms: u64,
    ctx: &mut TxContext,
) {
    assert!(keeper != @0x0, EInvalidAddress);
    assert!(expires_at_ms > 0, EInvalidExpiry);
    let owner = ctx.sender();
    let policy = AutopilotPolicy {
        id: object::new(ctx),
        owner,
        keeper,
        session_vault_id,
        paused: false,
        expires_at_ms,
    };
    event::emit(AutopilotPolicyCreated {
        policy_id: object::id(&policy),
        owner,
        keeper,
        session_vault_id,
        expires_at_ms,
    });
    transfer::share_object(policy);
}

public fun set_autopilot_paused(policy: &mut AutopilotPolicy, paused: bool, ctx: &TxContext) {
    assert!(ctx.sender() == policy.owner, ENotAdmin);
    policy.paused = paused;
}

public fun extend_autopilot_expiry(
    policy: &mut AutopilotPolicy,
    new_expires_at_ms: u64,
    ctx: &TxContext,
) {
    assert!(ctx.sender() == policy.owner, ENotAdmin);
    assert!(new_expires_at_ms > 0, EInvalidExpiry);
    policy.expires_at_ms = new_expires_at_ms;
}

/// Called by Mysten Seal key servers (dry run) before releasing Autopilot keeper key shares.
entry fun seal_approve_autopilot(
    id: vector<u8>,
    policy: &AutopilotPolicy,
    clock: &Clock,
    ctx: &TxContext,
) {
    assert!(is_prefix(policy.id.to_bytes(), id), ENoAccess);
    assert!(ctx.sender() == policy.keeper, ENoAccess);
    assert!(!policy.paused, EPolicyPaused);
    assert!(clock.timestamp_ms() <= policy.expires_at_ms, EPolicyExpired);
}
