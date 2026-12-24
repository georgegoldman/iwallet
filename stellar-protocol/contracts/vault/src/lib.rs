#![no_std]

pub mod verifying_key;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    token, vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env,
};

use crate::verifying_key::{
    BN254_FR_MODULUS_BE, VK_ALPHA_G1, VK_BETA_G2, VK_DELTA_G2, VK_GAMMA_G2, VK_IC,
};

/// Domain tag isolating Stellar V2 deadline-bound intent hashes from V1, Sui, and Solana proofs.
pub const INTENT_DOMAIN_TAG: &[u8] = b"IWALLET_STELLAR_V2";
pub const VAULT_VERSION: u32 = 2;
pub const DAILY_WINDOW_SECONDS: u64 = 86_400;

/// Storage TTL thresholds (ledgers; ~5s/ledger -> ~30d threshold, ~180d bump; host clamps Persistent to max_live_until).
const INSTANCE_TTL_THRESHOLD: u32 = 518_400;
const INSTANCE_TTL_BUMP: u32 = 3_110_400;
const PERSISTENT_TTL_THRESHOLD: u32 = 518_400;
const PERSISTENT_TTL_BUMP: u32 = 3_110_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidIdentityHash = 3,
    InvalidPolicyLimits = 4,
    ZeroAmount = 5,
    VaultPaused = 6,
    TokenPolicyNotFound = 7,
    TokenPolicyPaused = 8,
    ExceedsMaxTxCap = 9,
    ExceedsDailyCap = 10,
    NonceAlreadyUsed = 11,
    InvalidGroth16Proof = 12,
    Overflow = 13,
    ProofExpired = 14,
    InvalidRecipient = 15,
    InvalidOwner = 16,
    NoPendingOwner = 17,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    TokenPolicy(Address),
    Nonce(BytesN<32>),
    PendingOwner,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub version: u32,
    pub owner: Address,
    pub identity_hash: BytesN<32>,
    pub native_token: Address,
    pub paused: bool,
    pub tx_count: u64,
    pub last_intent_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenPolicyState {
    pub token: Address,
    pub max_tx_amount: i128,
    pub daily_cap_amount: i128,
    pub spent_today_amount: i128,
    pub day_window_start_ts: u64,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultView {
    pub config: VaultConfig,
    pub native_policy: TokenPolicyState,
    pub native_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ZkWithdrawEvent {
    #[topic]
    pub token: Address,
    #[topic]
    pub recipient: Address,
    pub amount: i128,
    pub tx_count: u64,
    pub intent_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerWithdrawEvent {
    #[topic]
    pub token: Address,
    #[topic]
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdatedEvent {
    #[topic]
    pub token: Address,
    pub max_tx_amount: i128,
    pub daily_cap_amount: i128,
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IdentityRotatedEvent {
    #[topic]
    pub owner: Address,
    pub previous_identity_hash: BytesN<32>,
    pub new_identity_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerTransferProposedEvent {
    #[topic]
    pub current_owner: Address,
    pub pending_owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerTransferredEvent {
    #[topic]
    pub previous_owner: Address,
    #[topic]
    pub new_owner: Address,
}

/// Checks that a 32-byte Big-Endian scalar is non-zero (unless `allow_zero`) and strictly less than BN254_R.
pub fn is_valid_bn254_scalar_be(bytes: &[u8; 32], allow_zero: bool) -> bool {
    if !allow_zero && bytes.iter().all(|&b| b == 0) {
        return false;
    }
    bytes < &BN254_FR_MODULUS_BE
}

/// Rejects point-at-infinity (all-zero) encodings and set Ethereum/Arkworks flag bits (`0xC0`)
/// cleanly before invoking BN254 host functions.
fn is_valid_non_zero_curve_bytes(bytes: &[u8]) -> bool {
    if bytes.is_empty() || (bytes[0] & 0xC0) != 0 {
        return false;
    }
    bytes.iter().any(|&b| b != 0)
}

/// Domain-separated Stellar V2 intent hash with explicit proof deadline:
///   keccak256("IWALLET_STELLAR_V2" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr() || valid_until_u64_le)
/// Masked with `out[0] &= 0x1F` so the 32-byte Big-Endian scalar is strictly < 2^253 < BN254_R.
/// Cryptographically binds the exact vault instance, token SAC/SEP-41 contract, single-use nonce,
/// exact transfer amount, recipient address (G... or C...), and proof expiry timestamp.
pub fn compute_stellar_intent_hash(
    env: &Env,
    vault_id: &Address,
    token: &Address,
    nonce: &BytesN<32>,
    amount: i128,
    recipient: &Address,
    valid_until: u64,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, INTENT_DOMAIN_TAG);
    preimage.append(&vault_id.to_xdr(env));
    preimage.append(&token.to_xdr(env));
    preimage.append(&Bytes::from_slice(env, &nonce.to_array()));
    preimage.append(&Bytes::from_slice(env, &amount.to_le_bytes()));
    preimage.append(&recipient.to_xdr(env));
    preimage.append(&Bytes::from_slice(env, &valid_until.to_le_bytes()));

    let digest = env.crypto().keccak256(&preimage);
    let mut out = digest.to_array();
    out[0] &= 0x1F;
    BytesN::from_array(env, &out)
}

/// Verifies a snarkjs BN254 Groth16 proof (2 public inputs: `[identity_hash, intent_hash]`)
/// natively on Soroban via Stellar Protocol 25+ `env.crypto().bn254()` host functions.
///
/// Pairing equation:
///   e(-A, B) * e(alpha, beta) * e(IC[0] + id * IC[1] + intent * IC[2], gamma) * e(C, delta) == 1
pub fn verify_iwallet_groth16_proof(
    env: &Env,
    identity_hash: &BytesN<32>,
    intent_hash: &BytesN<32>,
    proof_a: &BytesN<64>,
    proof_b: &BytesN<128>,
    proof_c: &BytesN<64>,
) -> Result<(), VaultError> {
    let id_arr = identity_hash.to_array();
    let intent_arr = intent_hash.to_array();
    if !is_valid_bn254_scalar_be(&id_arr, false) || !is_valid_bn254_scalar_be(&intent_arr, true) {
        return Err(VaultError::InvalidGroth16Proof);
    }

    if !is_valid_non_zero_curve_bytes(&proof_a.to_array())
        || !is_valid_non_zero_curve_bytes(&proof_b.to_array())
        || !is_valid_non_zero_curve_bytes(&proof_c.to_array())
    {
        return Err(VaultError::InvalidGroth16Proof);
    }

    let bn254 = env.crypto().bn254();

    let a_g1 = Bn254G1Affine::from_bytes(proof_a.clone());
    let b_g2 = Bn254G2Affine::from_bytes(proof_b.clone());
    let c_g1 = Bn254G1Affine::from_bytes(proof_c.clone());

    // Reject off-curve G1 points cleanly with VaultError before pairing
    if !bn254.g1_is_on_curve(&a_g1) || !bn254.g1_is_on_curve(&c_g1) {
        return Err(VaultError::InvalidGroth16Proof);
    }

    let neg_a = -a_g1;

    let alpha_g1 = Bn254G1Affine::from_array(env, &VK_ALPHA_G1);
    let beta_g2 = Bn254G2Affine::from_array(env, &VK_BETA_G2);
    let gamma_g2 = Bn254G2Affine::from_array(env, &VK_GAMMA_G2);
    let delta_g2 = Bn254G2Affine::from_array(env, &VK_DELTA_G2);

    let ic0 = Bn254G1Affine::from_array(env, &VK_IC[0]);
    let ic1 = Bn254G1Affine::from_array(env, &VK_IC[1]);
    let ic2 = Bn254G1Affine::from_array(env, &VK_IC[2]);

    let id_fr = Bn254Fr::from_bytes(identity_hash.clone());
    let intent_fr = Bn254Fr::from_bytes(intent_hash.clone());

    let term1 = bn254.g1_mul(&ic1, &id_fr);
    let term2 = bn254.g1_mul(&ic2, &intent_fr);
    let vk_x = bn254.g1_add(&bn254.g1_add(&ic0, &term1), &term2);

    let vp1 = vec![env, neg_a, alpha_g1, vk_x, c_g1];
    let vp2 = vec![env, b_g2, beta_g2, gamma_g2, delta_g2];

    if !bn254.pairing_check(vp1, vp2) {
        return Err(VaultError::InvalidGroth16Proof);
    }
    Ok(())
}

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
}

fn extend_persistent_ttl(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_BUMP);
}

fn load_config(env: &Env) -> Result<VaultConfig, VaultError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(VaultError::NotInitialized)
}

#[contract]
pub struct IWalletStellarVault;

#[contractimpl]
impl IWalletStellarVault {
    /// Atomically initializes a non-custodial Stellar V2 BN254 Groth16 ZK Vault instance.
    /// Holds zero private keys or ZK witnesses — only `identity_hash = Poseidon(Poseidon(master, 3))`
    /// and deterministic per-token spend-policy caps enforced directly on Soroban.
    pub fn __constructor(
        env: Env,
        owner: Address,
        identity_hash: BytesN<32>,
        native_token: Address,
        max_tx_stroops: i128,
        daily_cap_stroops: i128,
    ) -> Result<(), VaultError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(VaultError::AlreadyInitialized);
        }
        let vault_id = env.current_contract_address();
        if owner == vault_id || owner == native_token || native_token == vault_id {
            return Err(VaultError::InvalidOwner);
        }
        if !is_valid_bn254_scalar_be(&identity_hash.to_array(), false) {
            return Err(VaultError::InvalidIdentityHash);
        }
        if max_tx_stroops < 0 || daily_cap_stroops < 0 || max_tx_stroops > daily_cap_stroops {
            return Err(VaultError::InvalidPolicyLimits);
        }

        let config = VaultConfig {
            version: VAULT_VERSION,
            owner,
            identity_hash,
            native_token: native_token.clone(),
            paused: false,
            tx_count: 0,
            last_intent_hash: BytesN::from_array(&env, &[0u8; 32]),
        };
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance_ttl(&env);

        let native_policy = TokenPolicyState {
            token: native_token.clone(),
            max_tx_amount: max_tx_stroops,
            daily_cap_amount: daily_cap_stroops,
            spent_today_amount: 0,
            day_window_start_ts: env.ledger().timestamp(),
            paused: false,
        };
        let policy_key = DataKey::TokenPolicy(native_token);
        env.storage().persistent().set(&policy_key, &native_policy);
        extend_persistent_ttl(&env, &policy_key);

        Ok(())
    }

    /// Reads vault state, native XLM policy, and live native XLM SAC balance held by this vault.
    pub fn get_vault(env: Env) -> Result<VaultView, VaultError> {
        let config = load_config(&env)?;
        let policy_key = DataKey::TokenPolicy(config.native_token.clone());
        let native_policy: TokenPolicyState = env
            .storage()
            .persistent()
            .get(&policy_key)
            .ok_or(VaultError::TokenPolicyNotFound)?;
        let native_balance = token::Client::new(&env, &config.native_token)
            .balance(&env.current_contract_address());
        Ok(VaultView {
            config,
            native_policy,
            native_balance,
        })
    }

    /// Reads the per-token spend policy (XLM SAC, USDC SAC, or any SEP-41 token).
    pub fn get_token_policy(env: Env, token: Address) -> Option<TokenPolicyState> {
        env.storage().persistent().get(&DataKey::TokenPolicy(token))
    }

    /// Reads any pending 2-step owner transfer recipient.
    pub fn get_pending_owner(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingOwner)
    }

    /// Checks whether a 32-byte single-use replay nonce has already been consumed.
    pub fn is_nonce_used(env: Env, nonce: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Nonce(nonce))
            .unwrap_or(false)
    }

    /// Deterministic view helper returning the exact V2 BN254 intent scalar bound to this vault and deadline.
    pub fn compute_intent_hash(
        env: Env,
        token: Address,
        nonce: BytesN<32>,
        amount: i128,
        recipient: Address,
        valid_until: u64,
    ) -> BytesN<32> {
        compute_stellar_intent_hash(
            &env,
            &env.current_contract_address(),
            &token,
            &nonce,
            amount,
            &recipient,
            valid_until,
        )
    }

    /// Owner-authenticated update of native XLM spend caps and the global emergency pause kill-switch.
    /// Global `config.paused` is decoupled from per-token `native_policy.paused` so resuming via
    /// `set_paused(false)` never leaves native XLM stuck paused.
    pub fn update_vault_policy(
        env: Env,
        max_tx_stroops: i128,
        daily_cap_stroops: i128,
        paused: bool,
    ) -> Result<(), VaultError> {
        let mut config = load_config(&env)?;
        config.owner.require_auth();

        if max_tx_stroops < 0 || daily_cap_stroops < 0 || max_tx_stroops > daily_cap_stroops {
            return Err(VaultError::InvalidPolicyLimits);
        }

        config.paused = paused;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance_ttl(&env);

        let policy_key = DataKey::TokenPolicy(config.native_token.clone());
        let now = env.ledger().timestamp();
        let mut native_policy: TokenPolicyState = env
            .storage()
            .persistent()
            .get(&policy_key)
            .unwrap_or(TokenPolicyState {
                token: config.native_token.clone(),
                max_tx_amount: 0,
                daily_cap_amount: 0,
                spent_today_amount: 0,
                day_window_start_ts: now,
                paused: false,
            });
        native_policy.max_tx_amount = max_tx_stroops;
        native_policy.daily_cap_amount = daily_cap_stroops;
        // Clear any stale token-level pause on native XLM when explicitly unpausing via update_vault_policy
        if !paused {
            native_policy.paused = false;
        }
        env.storage().persistent().set(&policy_key, &native_policy);
        extend_persistent_ttl(&env, &policy_key);

        PolicyUpdatedEvent {
            token: config.native_token,
            max_tx_amount: max_tx_stroops,
            daily_cap_amount: daily_cap_stroops,
            paused,
        }
        .publish(&env);

        Ok(())
    }

    /// Owner-authenticated toggle of the global emergency pause kill-switch.
    pub fn set_paused(env: Env, paused: bool) -> Result<(), VaultError> {
        let mut config = load_config(&env)?;
        config.owner.require_auth();
        config.paused = paused;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance_ttl(&env);
        Ok(())
    }

    /// Owner-authenticated creation or update of a per-token (USDC SAC / SEP-41) spend policy.
    /// Preserves `spent_today_amount` within the active 24-hour rolling window.
    pub fn set_token_policy(
        env: Env,
        token: Address,
        max_tx_amount: i128,
        daily_cap_amount: i128,
        paused: bool,
    ) -> Result<(), VaultError> {
        let config = load_config(&env)?;
        config.owner.require_auth();

        if max_tx_amount < 0 || daily_cap_amount < 0 || max_tx_amount > daily_cap_amount {
            return Err(VaultError::InvalidPolicyLimits);
        }

        let policy_key = DataKey::TokenPolicy(token.clone());
        let now = env.ledger().timestamp();
        let mut policy: TokenPolicyState = env
            .storage()
            .persistent()
            .get(&policy_key)
            .unwrap_or(TokenPolicyState {
                token: token.clone(),
                max_tx_amount: 0,
                daily_cap_amount: 0,
                spent_today_amount: 0,
                day_window_start_ts: now,
                paused: false,
            });

        policy.max_tx_amount = max_tx_amount;
        policy.daily_cap_amount = daily_cap_amount;
        policy.paused = paused;

        env.storage().persistent().set(&policy_key, &policy);
        extend_persistent_ttl(&env, &policy_key);
        extend_instance_ttl(&env);

        PolicyUpdatedEvent {
            token,
            max_tx_amount,
            daily_cap_amount,
            paused,
        }
        .publish(&env);

        Ok(())
    }

    /// Owner-sovereign identity commitment rotation (key recovery without changing vault address).
    pub fn rotate_identity(env: Env, new_identity_hash: BytesN<32>) -> Result<(), VaultError> {
        let mut config = load_config(&env)?;
        config.owner.require_auth();

        if !is_valid_bn254_scalar_be(&new_identity_hash.to_array(), false) {
            return Err(VaultError::InvalidIdentityHash);
        }

        let previous_identity_hash = config.identity_hash.clone();
        config.identity_hash = new_identity_hash.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance_ttl(&env);

        IdentityRotatedEvent {
            owner: config.owner,
            previous_identity_hash,
            new_identity_hash,
        }
        .publish(&env);

        Ok(())
    }

    /// Step 1 of 2-step sovereign owner rotation (allows migrating away from a device key
    /// or upgrading to a hardware/Passkey smart account without changing the vault address).
    pub fn propose_owner(env: Env, new_owner: Address) -> Result<(), VaultError> {
        let config = load_config(&env)?;
        config.owner.require_auth();

        let vault_id = env.current_contract_address();
        if new_owner == vault_id || new_owner == config.owner || new_owner == config.native_token {
            return Err(VaultError::InvalidOwner);
        }

        env.storage()
            .instance()
            .set(&DataKey::PendingOwner, &new_owner);
        extend_instance_ttl(&env);

        OwnerTransferProposedEvent {
            current_owner: config.owner,
            pending_owner: new_owner,
        }
        .publish(&env);

        Ok(())
    }

    /// Cancels an active pending owner transfer proposal.
    pub fn cancel_owner_transfer(env: Env) -> Result<(), VaultError> {
        let config = load_config(&env)?;
        config.owner.require_auth();
        env.storage().instance().remove(&DataKey::PendingOwner);
        extend_instance_ttl(&env);
        Ok(())
    }

    /// Step 2 of 2-step owner rotation: requires the proposed `new_owner` to prove control via `require_auth()`.
    pub fn accept_owner(env: Env) -> Result<(), VaultError> {
        let mut config = load_config(&env)?;
        let pending_owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingOwner)
            .ok_or(VaultError::NoPendingOwner)?;
        pending_owner.require_auth();

        let previous_owner = config.owner.clone();
        config.owner = pending_owner.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().remove(&DataKey::PendingOwner);
        extend_instance_ttl(&env);

        OwnerTransferredEvent {
            previous_owner,
            new_owner: pending_owner,
        }
        .publish(&env);

        Ok(())
    }

    /// Autonomous agent outflow (XLM SAC, USDC SAC, or any SEP-41 token) authorized strictly
    /// by a deadline-bound BN254 Groth16 zero-knowledge proof verified natively on Soroban.
    ///
    /// Zero owner signature is required — a fee-bump relayer sponsors gas while on-chain
    /// expiry deadlines, per-tx caps, rolling 24h daily caps, pause kill-switch, and persistent
    /// single-use nonces are enforced deterministically by Soroban independently of any backend.
    #[allow(clippy::too_many_arguments)]
    pub fn withdraw_with_proof(
        env: Env,
        token: Address,
        recipient: Address,
        amount: i128,
        nonce: BytesN<32>,
        valid_until: u64,
        proof_a: BytesN<64>,
        proof_b: BytesN<128>,
        proof_c: BytesN<64>,
    ) -> Result<BytesN<32>, VaultError> {
        let mut config = load_config(&env)?;
        let vault_id = env.current_contract_address();

        // 1. Fail-fast cheap checks before paying BN254 pairing cost
        if config.paused {
            return Err(VaultError::VaultPaused);
        }
        if amount <= 0 {
            return Err(VaultError::ZeroAmount);
        }
        if recipient == vault_id {
            return Err(VaultError::InvalidRecipient);
        }
        let now = env.ledger().timestamp();
        if now > valid_until {
            return Err(VaultError::ProofExpired);
        }
        let nonce_key = DataKey::Nonce(nonce.clone());
        if env.storage().persistent().has(&nonce_key) {
            return Err(VaultError::NonceAlreadyUsed);
        }

        // 2. Enforce per-token hard spend-policy caps + rolling 24h window
        let policy_key = DataKey::TokenPolicy(token.clone());
        let mut policy: TokenPolicyState = env
            .storage()
            .persistent()
            .get(&policy_key)
            .ok_or(VaultError::TokenPolicyNotFound)?;
        if policy.paused {
            return Err(VaultError::TokenPolicyPaused);
        }
        if amount > policy.max_tx_amount {
            return Err(VaultError::ExceedsMaxTxCap);
        }

        if now.saturating_sub(policy.day_window_start_ts) >= DAILY_WINDOW_SECONDS {
            policy.spent_today_amount = 0;
            policy.day_window_start_ts = now;
        }
        let next_spent = policy
            .spent_today_amount
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?;
        if next_spent > policy.daily_cap_amount {
            return Err(VaultError::ExceedsDailyCap);
        }

        // 3. Recompute domain-separated deadline-bound intent hash on-chain & verify BN254 Groth16 proof
        let intent_hash = compute_stellar_intent_hash(
            &env,
            &vault_id,
            &token,
            &nonce,
            amount,
            &recipient,
            valid_until,
        );
        verify_iwallet_groth16_proof(
            &env,
            &config.identity_hash,
            &intent_hash,
            &proof_a,
            &proof_b,
            &proof_c,
        )?;

        // 4. Effects before interactions: burn single-use persistent nonce & update spend counters
        env.storage().persistent().set(&nonce_key, &true);
        extend_persistent_ttl(&env, &nonce_key);

        policy.spent_today_amount = next_spent;
        env.storage().persistent().set(&policy_key, &policy);
        extend_persistent_ttl(&env, &policy_key);

        config.tx_count = config.tx_count.checked_add(1).ok_or(VaultError::Overflow)?;
        config.last_intent_hash = intent_hash.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance_ttl(&env);

        // 5. Execute SEP-41 / SAC transfer directly from this isolated vault contract
        token::Client::new(&env, &token).transfer(&vault_id, &recipient, &amount);

        ZkWithdrawEvent {
            token,
            recipient,
            amount,
            tx_count: config.tx_count,
            intent_hash: intent_hash.clone(),
        }
        .publish(&env);

        Ok(intent_hash)
    }

    /// Owner-sovereign recovery withdrawal for any SAC or SEP-41 token (works even while paused).
    pub fn owner_withdraw(
        env: Env,
        token: Address,
        recipient: Address,
        amount: i128,
    ) -> Result<(), VaultError> {
        let config = load_config(&env)?;
        config.owner.require_auth();
        let vault_id = env.current_contract_address();
        if amount <= 0 {
            return Err(VaultError::ZeroAmount);
        }
        if recipient == vault_id {
            return Err(VaultError::InvalidRecipient);
        }

        token::Client::new(&env, &token).transfer(&vault_id, &recipient, &amount);
        extend_instance_ttl(&env);

        OwnerWithdrawEvent {
            token,
            recipient,
            amount,
        }
        .publish(&env);

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        contract, contractimpl,
        testutils::{Address as _, Ledger},
        token::{StellarAssetClient, TokenClient},
        Env, Map,
    };

    #[contract]
    pub struct MockSep41Token;

    #[contractimpl]
    impl MockSep41Token {
        pub fn mint(env: Env, to: Address, amount: i128) {
            let mut bals: Map<Address, i128> = env
                .storage()
                .instance()
                .get(&soroban_sdk::symbol_short!("BALS"))
                .unwrap_or_else(|| Map::new(&env));
            let cur = bals.get(to.clone()).unwrap_or(0);
            bals.set(to, cur + amount);
            env.storage()
                .instance()
                .set(&soroban_sdk::symbol_short!("BALS"), &bals);
        }

        pub fn balance(env: Env, id: Address) -> i128 {
            let bals: Map<Address, i128> = env
                .storage()
                .instance()
                .get(&soroban_sdk::symbol_short!("BALS"))
                .unwrap_or_else(|| Map::new(&env));
            bals.get(id).unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            let mut bals: Map<Address, i128> = env
                .storage()
                .instance()
                .get(&soroban_sdk::symbol_short!("BALS"))
                .unwrap_or_else(|| Map::new(&env));
            let from_bal = bals.get(from.clone()).unwrap_or(0);
            assert!(from_bal >= amount, "insufficient balance");
            bals.set(from, from_bal - amount);
            let to_bal = bals.get(to.clone()).unwrap_or(0);
            bals.set(to, to_bal + amount);
            env.storage()
                .instance()
                .set(&soroban_sdk::symbol_short!("BALS"), &bals);
        }
    }

    fn create_test_token<'a>(
        env: &'a Env,
        admin: &Address,
    ) -> (Address, StellarAssetClient<'a>, TokenClient<'a>) {
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let addr = sac.address();
        (
            addr.clone(),
            StellarAssetClient::new(env, &addr),
            TokenClient::new(env, &addr),
        )
    }

    // Real snarkjs BN254 Groth16 proofs for iwallet.circom (w_stellar = Poseidon(987654321, 3))
    const FIXED_VAULT_STR: &str = "CAIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRDB3V";
    const FIXED_XLM_STR: &str = "CARCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEIRCEVQO";
    const FIXED_RECIPIENT_STR: &str = "GAL4W6P3FNASB4VR5RS6IGMNNYELFDUBH7VQDZFEACBZXBPBQCAM5QIF";

    const REAL_ID_HASH: [u8; 32] = [
        22, 139, 131, 65, 31, 118, 146, 102, 211, 231, 222, 185, 1, 172, 54, 50,
        239, 106, 164, 207, 181, 231, 99, 55, 157, 183, 248, 189, 230, 244, 117, 27,
    ];
    const P1_A: [u8; 64] = [
        13, 150, 69, 12, 18, 148, 90, 200, 4, 176, 102, 238, 65, 1, 112, 45,
        19, 202, 11, 125, 255, 48, 106, 147, 69, 43, 73, 107, 55, 143, 136, 108,
        21, 203, 243, 182, 98, 34, 198, 214, 183, 49, 173, 254, 7, 134, 153, 69,
        132, 80, 134, 197, 26, 98, 80, 14, 250, 240, 175, 219, 19, 95, 3, 69,
    ];
    const P1_B: [u8; 128] = [
        34, 8, 182, 174, 44, 135, 118, 128, 249, 213, 58, 178, 10, 227, 183, 99,
        201, 251, 251, 24, 155, 28, 74, 189, 38, 209, 199, 158, 158, 183, 237, 177,
        16, 33, 216, 167, 238, 12, 170, 97, 121, 154, 239, 9, 228, 239, 153, 72,
        10, 16, 166, 45, 134, 118, 205, 155, 218, 240, 42, 24, 39, 97, 191, 164,
        21, 38, 99, 129, 225, 65, 30, 42, 219, 91, 184, 30, 92, 121, 236, 95,
        228, 143, 180, 5, 210, 165, 80, 56, 106, 31, 90, 172, 230, 148, 16, 77,
        9, 189, 105, 166, 193, 157, 242, 198, 204, 143, 67, 215, 177, 91, 146, 185,
        205, 108, 106, 99, 116, 124, 156, 51, 125, 189, 232, 6, 76, 184, 235, 124,
    ];
    const P1_C: [u8; 64] = [
        30, 154, 237, 176, 230, 221, 191, 13, 30, 106, 136, 144, 79, 107, 155, 250,
        1, 8, 230, 47, 50, 162, 116, 74, 212, 75, 199, 97, 22, 56, 102, 59,
        17, 146, 141, 11, 57, 172, 230, 121, 65, 178, 65, 63, 119, 121, 208, 79,
        27, 243, 204, 255, 142, 135, 57, 187, 136, 111, 4, 190, 33, 134, 34, 116,
    ];
    const P2_A: [u8; 64] = [
        3, 121, 74, 53, 92, 113, 107, 138, 54, 87, 108, 86, 247, 62, 125, 97,
        90, 167, 8, 99, 119, 44, 153, 208, 242, 56, 36, 106, 122, 225, 56, 242,
        25, 145, 152, 4, 125, 60, 150, 16, 138, 226, 39, 17, 172, 71, 198, 220,
        177, 98, 255, 21, 177, 212, 184, 241, 7, 226, 99, 142, 234, 234, 215, 251,
    ];
    const P2_B: [u8; 128] = [
        40, 173, 121, 1, 66, 216, 42, 10, 80, 133, 64, 246, 122, 182, 179, 196,
        91, 85, 85, 241, 110, 11, 39, 152, 38, 16, 19, 123, 249, 171, 45, 82,
        20, 197, 235, 119, 189, 150, 247, 58, 11, 184, 166, 220, 85, 204, 179, 58,
        252, 80, 61, 73, 253, 108, 51, 170, 178, 164, 52, 28, 19, 178, 179, 63,
        38, 80, 79, 33, 182, 217, 230, 212, 226, 58, 179, 164, 101, 174, 104, 255,
        145, 167, 198, 35, 128, 179, 158, 228, 17, 69, 236, 171, 142, 205, 164, 175,
        42, 214, 21, 61, 86, 84, 24, 204, 65, 40, 103, 131, 86, 107, 93, 44,
        40, 112, 92, 168, 122, 209, 124, 162, 210, 86, 116, 100, 87, 166, 205, 54,
    ];
    const P2_C: [u8; 64] = [
        15, 244, 97, 58, 147, 92, 196, 46, 156, 180, 255, 213, 113, 197, 249, 199,
        9, 68, 153, 64, 73, 157, 65, 232, 50, 159, 115, 188, 110, 217, 166, 252,
        19, 11, 138, 140, 184, 150, 184, 133, 29, 103, 10, 41, 23, 128, 159, 228,
        154, 233, 154, 138, 31, 181, 14, 217, 118, 252, 244, 217, 4, 22, 19, 207,
    ];
    const P3_A: [u8; 64] = [
        35, 156, 194, 25, 233, 181, 197, 15, 160, 8, 206, 191, 180, 33, 154, 241,
        102, 107, 179, 218, 178, 49, 250, 136, 93, 2, 183, 73, 12, 73, 87, 65,
        15, 73, 195, 92, 31, 48, 102, 234, 188, 47, 113, 39, 117, 70, 146, 11,
        169, 19, 183, 204, 90, 109, 200, 213, 135, 106, 153, 109, 220, 215, 154, 54,
    ];
    const P3_B: [u8; 128] = [
        1, 140, 130, 36, 78, 174, 70, 44, 203, 33, 181, 232, 52, 46, 54, 1,
        208, 205, 230, 182, 191, 119, 124, 218, 14, 104, 254, 160, 77, 9, 9, 232,
        42, 182, 7, 103, 53, 142, 118, 16, 89, 36, 16, 165, 55, 75, 71, 218,
        39, 145, 113, 60, 26, 57, 56, 23, 191, 246, 175, 172, 158, 108, 139, 234,
        15, 24, 113, 65, 67, 1, 198, 66, 55, 110, 201, 132, 195, 153, 215, 8,
        115, 244, 186, 47, 48, 95, 207, 1, 221, 42, 100, 104, 219, 127, 33, 255,
        40, 237, 10, 12, 246, 42, 62, 140, 46, 27, 248, 161, 224, 196, 151, 230,
        96, 105, 166, 176, 98, 50, 35, 133, 88, 179, 96, 224, 57, 19, 10, 119,
    ];
    const P3_C: [u8; 64] = [
        29, 101, 175, 25, 101, 111, 72, 230, 0, 244, 170, 5, 128, 141, 52, 65,
        21, 203, 131, 30, 28, 153, 185, 231, 1, 172, 211, 37, 228, 242, 76, 197,
        6, 73, 163, 98, 5, 139, 42, 169, 28, 61, 65, 110, 43, 149, 33, 187,
        244, 44, 59, 137, 116, 155, 222, 41, 164, 192, 175, 224, 23, 5, 189, 208,
    ];

    #[test]
    fn real_groth16_withdraw_enforces_deadline_replay_daily_cap_and_24h_reset() {
        let env = Env::default();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_800_000_000;
        });

        let owner = Address::generate(&env);
        let vault_addr = Address::from_str(&env, FIXED_VAULT_STR);
        let xlm_addr = Address::from_str(&env, FIXED_XLM_STR);
        let recipient = Address::from_str(&env, FIXED_RECIPIENT_STR);

        env.register_at(&xlm_addr, MockSep41Token, ());
        let mock_xlm = MockSep41TokenClient::new(&env, &xlm_addr);

        let id_hash = BytesN::from_array(&env, &REAL_ID_HASH);
        // Per-tx cap = 5 XLM (50_000_000), Daily cap = 6 XLM (60_000_000)
        // So 1st 4 XLM succeeds, 2nd 4 XLM in same 24h window hits ExceedsDailyCap,
        // and 3rd 4 XLM after +86_400s succeeds after window resets!
        env.register_at(
            &vault_addr,
            IWalletStellarVault,
            (
                owner.clone(),
                id_hash,
                xlm_addr.clone(),
                50_000_000i128,
                60_000_000i128,
            ),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_addr);
        mock_xlm.mint(&vault_addr, &500_000_000);

        let n1 = BytesN::from_array(&env, &[0x11u8; 32]);
        let a1 = BytesN::from_array(&env, &P1_A);
        let b1 = BytesN::from_array(&env, &P1_B);
        let c1 = BytesN::from_array(&env, &P1_C);

        // 1. Tampered amount fails Groth16 pairing check without burning nonce
        let tampered = client.try_withdraw_with_proof(
            &xlm_addr,
            &recipient,
            &39_999_999,
            &n1,
            &1_800_000_500,
            &a1,
            &b1,
            &c1,
        );
        assert_eq!(tampered, Err(Ok(VaultError::InvalidGroth16Proof)));
        assert!(!client.is_nonce_used(&n1));

        // 2. Valid real BN254 Groth16 proof succeeds with ZERO owner auth required!
        let intent_out = client.withdraw_with_proof(
            &xlm_addr,
            &recipient,
            &40_000_000,
            &n1,
            &1_800_000_500,
            &a1,
            &b1,
            &c1,
        );
        assert_eq!(mock_xlm.balance(&recipient), 40_000_000);
        assert_eq!(mock_xlm.balance(&vault_addr), 460_000_000);
        assert!(client.is_nonce_used(&n1));
        let v_after = client.get_vault();
        assert_eq!(v_after.config.version, VAULT_VERSION);
        assert_eq!(v_after.config.tx_count, 1);
        assert_eq!(v_after.config.last_intent_hash, intent_out);
        assert_eq!(v_after.native_policy.spent_today_amount, 40_000_000);

        // 3. Replaying exact same proof/nonce fails with NonceAlreadyUsed
        let replay = client.try_withdraw_with_proof(
            &xlm_addr,
            &recipient,
            &40_000_000,
            &n1,
            &1_800_000_500,
            &a1,
            &b1,
            &c1,
        );
        assert_eq!(replay, Err(Ok(VaultError::NonceAlreadyUsed)));

        // 4. Second 4 XLM withdrawal in same 24h window exceeds 6 XLM daily cap
        let n2 = BytesN::from_array(&env, &[0x22u8; 32]);
        let a2 = BytesN::from_array(&env, &P2_A);
        let b2 = BytesN::from_array(&env, &P2_B);
        let c2 = BytesN::from_array(&env, &P2_C);
        let over_daily = client.try_withdraw_with_proof(
            &xlm_addr,
            &recipient,
            &40_000_000,
            &n2,
            &1_800_000_500,
            &a2,
            &b2,
            &c2,
        );
        assert_eq!(over_daily, Err(Ok(VaultError::ExceedsDailyCap)));
        assert!(!client.is_nonce_used(&n2));

        // 5. Advance ledger past p2's valid_until (1_800_000_500) -> ProofExpired!
        env.ledger().with_mut(|l| {
            l.timestamp = 1_800_000_501;
        });
        let expired = client.try_withdraw_with_proof(
            &xlm_addr,
            &recipient,
            &40_000_000,
            &n2,
            &1_800_000_500,
            &a2,
            &b2,
            &c2,
        );
        assert_eq!(expired, Err(Ok(VaultError::ProofExpired)));

        // 6. Advance ledger past 24h rolling window -> p3 (valid_until=1_800_100_000) succeeds!
        env.ledger().with_mut(|l| {
            l.timestamp = 1_800_086_401;
        });
        let n3 = BytesN::from_array(&env, &[0x33u8; 32]);
        let a3 = BytesN::from_array(&env, &P3_A);
        let b3 = BytesN::from_array(&env, &P3_B);
        let c3 = BytesN::from_array(&env, &P3_C);
        client.withdraw_with_proof(
            &xlm_addr,
            &recipient,
            &40_000_000,
            &n3,
            &1_800_100_000,
            &a3,
            &b3,
            &c3,
        );
        assert_eq!(mock_xlm.balance(&recipient), 80_000_000);
        assert_eq!(client.get_vault().native_policy.spent_today_amount, 40_000_000);
        assert_eq!(client.get_vault().config.tx_count, 2);
    }

    #[test]
    fn pause_resume_decoupling_and_owner_recovery_and_two_step_owner_transfer() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_800_000_000;
        });

        let owner = Address::generate(&env);
        let new_owner = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (xlm_id, xlm_admin, xlm_client) = create_test_token(&env, &token_admin);
        let (usdc_id, usdc_admin, usdc_client) = create_test_token(&env, &token_admin);

        let id_hash = BytesN::from_array(&env, &REAL_ID_HASH);
        let vault_id = env.register(
            IWalletStellarVault,
            (
                owner.clone(),
                id_hash.clone(),
                xlm_id.clone(),
                50_000_000i128,
                200_000_000i128,
            ),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_id);
        xlm_admin.mint(&vault_id, &1_000_000_000);
        usdc_admin.mint(&vault_id, &500_000_000);

        // Regression test: pausing via update_vault_policy(true) then resuming via set_paused(false)
        // must NOT leave native_policy.paused stuck true!
        client.update_vault_policy(&50_000_000, &200_000_000, &true);
        assert!(client.get_vault().config.paused);
        assert!(!client.get_vault().native_policy.paused);

        client.set_paused(&false);
        assert!(!client.get_vault().config.paused);
        assert!(!client.get_vault().native_policy.paused);

        // Self-transfer rejected on owner_withdraw and withdraw_with_proof
        assert_eq!(
            client.try_owner_withdraw(&xlm_id, &vault_id, &10_000_000),
            Err(Ok(VaultError::InvalidRecipient))
        );

        // Owner recovery still works while paused
        client.set_paused(&true);
        client.owner_withdraw(&xlm_id, &recipient, &123_000_000);
        client.owner_withdraw(&usdc_id, &recipient, &45_000_000);
        assert_eq!(xlm_client.balance(&recipient), 123_000_000);
        assert_eq!(usdc_client.balance(&recipient), 45_000_000);

        // Identity rotation updates commitment
        let rotated = BytesN::from_array(&env, &[0x09u8; 32]);
        client.rotate_identity(&rotated);
        assert_eq!(client.get_vault().config.identity_hash, rotated);

        // 2-step owner rotation: propose -> cancel -> propose -> accept
        assert_eq!(client.try_accept_owner(), Err(Ok(VaultError::NoPendingOwner)));
        assert_eq!(
            client.try_propose_owner(&vault_id),
            Err(Ok(VaultError::InvalidOwner))
        );
        client.propose_owner(&new_owner);
        assert_eq!(client.get_pending_owner(), Some(new_owner.clone()));
        client.cancel_owner_transfer();
        assert_eq!(client.get_pending_owner(), None);

        client.propose_owner(&new_owner);
        client.accept_owner();
        assert_eq!(client.get_vault().config.owner, new_owner);
        assert_eq!(client.get_pending_owner(), None);
    }

    #[test]
    fn rejects_zero_point_proofs_flag_bits_and_self_transfer() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_800_000_000;
        });

        let owner = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (xlm_id, xlm_admin, _) = create_test_token(&env, &token_admin);

        let id_hash = BytesN::from_array(&env, &REAL_ID_HASH);
        let vault_id = env.register(
            IWalletStellarVault,
            (owner, id_hash, xlm_id.clone(), 50_000_000i128, 100_000_000i128),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_id);
        xlm_admin.mint(&vault_id, &500_000_000);

        let nonce = BytesN::from_array(&env, &[0x01u8; 32]);
        let zero_a = BytesN::from_array(&env, &[0u8; 64]);
        let zero_b = BytesN::from_array(&env, &[0u8; 128]);
        let zero_c = BytesN::from_array(&env, &[0u8; 64]);

        // Self-transfer rejected cleanly
        assert_eq!(
            client.try_withdraw_with_proof(
                &xlm_id,
                &vault_id,
                &10_000_000,
                &nonce,
                &1_800_000_500,
                &zero_a,
                &zero_b,
                &zero_c,
            ),
            Err(Ok(VaultError::InvalidRecipient))
        );

        // Zero-point (infinity) rejected cleanly as InvalidGroth16Proof (no host trap)
        assert_eq!(
            client.try_withdraw_with_proof(
                &xlm_id,
                &recipient,
                &10_000_000,
                &nonce,
                &1_800_000_500,
                &zero_a,
                &zero_b,
                &zero_c,
            ),
            Err(Ok(VaultError::InvalidGroth16Proof))
        );

        // Set flag bits (0x80) rejected cleanly as InvalidGroth16Proof (no host trap)
        let mut flagged_a = P1_A;
        flagged_a[0] |= 0x80;
        assert_eq!(
            client.try_withdraw_with_proof(
                &xlm_id,
                &recipient,
                &10_000_000,
                &nonce,
                &1_800_000_500,
                &BytesN::from_array(&env, &flagged_a),
                &BytesN::from_array(&env, &P1_B),
                &BytesN::from_array(&env, &P1_C),
            ),
            Err(Ok(VaultError::InvalidGroth16Proof))
        );
    }

    #[test]
    #[should_panic]
    fn owner_withdraw_rejects_unauthorized_caller() {
        let env = Env::default();
        // Deliberately do NOT call env.mock_all_auths()
        let owner = Address::generate(&env);
        let recipient = Address::generate(&env);
        let xlm_addr = Address::from_str(&env, FIXED_XLM_STR);
        env.register_at(&xlm_addr, MockSep41Token, ());
        let vault_id = env.register(
            IWalletStellarVault,
            (
                owner,
                BytesN::from_array(&env, &REAL_ID_HASH),
                xlm_addr.clone(),
                50_000_000i128,
                100_000_000i128,
            ),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_id);
        client.owner_withdraw(&xlm_addr, &recipient, &10_000_000);
    }

    #[test]
    fn intent_hash_isolates_vault_token_and_deadline() {
        let env = Env::default();
        let vault_a = Address::generate(&env);
        let vault_b = Address::generate(&env);
        let xlm = Address::generate(&env);
        let usdc = Address::generate(&env);
        let recipient = Address::generate(&env);
        let nonce = BytesN::from_array(&env, &[0xABu8; 32]);

        let h1 = compute_stellar_intent_hash(&env, &vault_a, &xlm, &nonce, 10_000_000, &recipient, 1_800_000_500);
        let h2 = compute_stellar_intent_hash(&env, &vault_b, &xlm, &nonce, 10_000_000, &recipient, 1_800_000_500);
        let h3 = compute_stellar_intent_hash(&env, &vault_a, &usdc, &nonce, 10_000_000, &recipient, 1_800_000_500);
        let h4 = compute_stellar_intent_hash(&env, &vault_a, &xlm, &nonce, 10_000_000, &recipient, 1_800_000_501);

        assert_ne!(h1, h2);
        assert_ne!(h1, h3);
        assert_ne!(h1, h4);
        assert!(h1.to_array()[0] <= 0x1F);
        assert!(is_valid_bn254_scalar_be(&h1.to_array(), true));
    }
}
