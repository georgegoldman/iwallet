/// Seal access policy for iWallet ZK credentials (zk_secret / salt / witness).
///
/// A shared `VaultPolicy` lists the addresses (e.g. the backend relayer) that may ask Seal key
/// servers for decryption keys. Ciphertexts are encrypted under the identity
/// `[VaultPolicy object id bytes] ++ [nonce]`, so only callers on the allowlist pass `seal_approve`.
module iwallet_seal::zk_vault;

use sui::event;

const ENoAccess: u64 = 1;
const ENotAdmin: u64 = 2;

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
