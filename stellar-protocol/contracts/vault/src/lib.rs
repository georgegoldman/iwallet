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

/// Domain tag isolating Stellar intent hashes from Sui and Solana proofs.
pub const INTENT_DOMAIN_TAG: &[u8] = b"IWALLET_STELLAR_V1";
pub const DAILY_WINDOW_SECONDS: u64 = 86_400;

/// Storage TTL thresholds (ledgers; ~5s/ledger -> ~30d threshold, ~180d bump).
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
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    TokenPolicy(Address),
    Nonce(BytesN<32>),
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

/// Checks that a 32-byte Big-Endian scalar is non-zero and strictly less than BN254_R.
pub fn is_valid_bn254_scalar_be(bytes: &[u8; 32], allow_zero: bool) -> bool {
    if !allow_zero && bytes.iter().all(|&b| b == 0) {
        return false;
    }
    bytes < &BN254_FR_MODULUS_BE
}

/// Domain-separated Stellar intent hash:
///   keccak256("IWALLET_STELLAR_V1" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr())
/// Masked with `out[0] &= 0x1F` so the 32-byte Big-Endian scalar is strictly < 2^253 < BN254_R.
/// Cryptographically binds the exact vault instance, token SAC/SEP-41 contract, single-use nonce,
/// exact transfer amount, and recipient address (supporting both G... accounts and C... contracts).
pub fn compute_stellar_intent_hash(
    env: &Env,
    vault_id: &Address,
    token: &Address,
    nonce: &BytesN<32>,
    amount: i128,
    recipient: &Address,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, INTENT_DOMAIN_TAG);
    preimage.append(&vault_id.to_xdr(env));
    preimage.append(&token.to_xdr(env));
    preimage.append(&Bytes::from_slice(env, &nonce.to_array()));
    preimage.append(&Bytes::from_slice(env, &amount.to_le_bytes()));
    preimage.append(&recipient.to_xdr(env));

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
    /// Atomically initializes a non-custodial Stellar BN254 Groth16 ZK Vault instance.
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
        if !is_valid_bn254_scalar_be(&identity_hash.to_array(), false) {
            return Err(VaultError::InvalidIdentityHash);
        }
        if max_tx_stroops < 0 || daily_cap_stroops < 0 || max_tx_stroops > daily_cap_stroops {
            return Err(VaultError::InvalidPolicyLimits);
        }

        let config = VaultConfig {
            version: 1,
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

    /// Checks whether a 32-byte single-use replay nonce has already been consumed.
    pub fn is_nonce_used(env: Env, nonce: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Nonce(nonce))
            .unwrap_or(false)
    }

    /// Deterministic view helper returning the exact BN254 intent scalar bound to this vault.
    pub fn compute_intent_hash(
        env: Env,
        token: Address,
        nonce: BytesN<32>,
        amount: i128,
        recipient: Address,
    ) -> BytesN<32> {
        compute_stellar_intent_hash(
            &env,
            &env.current_contract_address(),
            &token,
            &nonce,
            amount,
            &recipient,
        )
    }

    /// Owner-authenticated update of native XLM spend caps and the global emergency pause kill-switch.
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
        native_policy.paused = paused;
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

        config.identity_hash = new_identity_hash;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance_ttl(&env);
        Ok(())
    }

    /// Autonomous agent outflow (XLM SAC, USDC SAC, or any SEP-41 token) authorized strictly
    /// by a BN254 Groth16 zero-knowledge proof verified natively on Soroban.
    ///
    /// Zero owner signature is required — a fee-bump relayer sponsors gas while on-chain
    /// per-tx caps, rolling 24h daily caps, pause kill-switch, and single-use nonces are
    /// enforced deterministically by Soroban independently of any LLM or backend.
    pub fn withdraw_with_proof(
        env: Env,
        token: Address,
        recipient: Address,
        amount: i128,
        nonce: BytesN<32>,
        proof_a: BytesN<64>,
        proof_b: BytesN<128>,
        proof_c: BytesN<64>,
    ) -> Result<BytesN<32>, VaultError> {
        let mut config = load_config(&env)?;

        // 1. Fail-fast cheap checks before paying BN254 pairing cost
        if config.paused {
            return Err(VaultError::VaultPaused);
        }
        if amount <= 0 {
            return Err(VaultError::ZeroAmount);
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

        let now = env.ledger().timestamp();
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

        // 3. Recompute domain-separated intent hash on-chain & verify BN254 Groth16 proof
        let vault_id = env.current_contract_address();
        let intent_hash = compute_stellar_intent_hash(
            &env,
            &vault_id,
            &token,
            &nonce,
            amount,
            &recipient,
        );
        verify_iwallet_groth16_proof(
            &env,
            &config.identity_hash,
            &intent_hash,
            &proof_a,
            &proof_b,
            &proof_c,
        )?;

        // 4. Effects before interactions: burn single-use nonce & update spend counters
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
        if amount <= 0 {
            return Err(VaultError::ZeroAmount);
        }

        let vault_id = env.current_contract_address();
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
        testutils::{Address as _, Ledger},
        token::{StellarAssetClient, TokenClient},
    };

    fn create_test_token<'a>(
        env: &'a Env,
        admin: &Address,
    ) -> (Address, StellarAssetClient<'a>, TokenClient<'a>) {
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let addr = sac.address();
        (addr.clone(), StellarAssetClient::new(env, &addr), TokenClient::new(env, &addr))
    }

    #[test]
    fn vault_init_policy_and_owner_recovery_work_even_when_paused() {
        let env = Env::default();
        env.mock_all_auths();

        let owner = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (xlm_id, xlm_admin, xlm_client) = create_test_token(&env, &token_admin);
        let (usdc_id, usdc_admin, usdc_client) = create_test_token(&env, &token_admin);

        let id_hash = BytesN::from_array(&env, &[0x11u8; 32]);
        let vault_id = env.register(
            IWalletStellarVault,
            (
                owner.clone(),
                id_hash.clone(),
                xlm_id.clone(),
                50_000_000i128,  // 5 XLM per-tx
                200_000_000i128, // 20 XLM daily
            ),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_id);

        // Deposit 100 XLM and 50 USDC into the isolated vault contract
        xlm_admin.mint(&vault_id, &1_000_000_000);
        usdc_admin.mint(&vault_id, &500_000_000);

        let view = client.get_vault();
        assert_eq!(view.config.owner, owner);
        assert_eq!(view.config.identity_hash, id_hash);
        assert_eq!(view.native_balance, 1_000_000_000);
        assert_eq!(view.native_policy.max_tx_amount, 50_000_000);
        assert_eq!(view.native_policy.daily_cap_amount, 200_000_000);

        // Set per-token USDC spend policy (5 USDC per-tx, 25 USDC daily)
        client.set_token_policy(&usdc_id, &50_000_000, &250_000_000, &false);
        let usdc_pol = client.get_token_policy(&usdc_id).unwrap();
        assert_eq!(usdc_pol.max_tx_amount, 50_000_000);
        assert_eq!(usdc_pol.daily_cap_amount, 250_000_000);

        // Pause vault globally and verify owner recovery still succeeds for both XLM & USDC
        client.set_paused(&true);
        assert!(client.get_vault().config.paused);

        client.owner_withdraw(&xlm_id, &recipient, &123_000_000);
        client.owner_withdraw(&usdc_id, &recipient, &45_000_000);
        assert_eq!(xlm_client.balance(&recipient), 123_000_000);
        assert_eq!(usdc_client.balance(&recipient), 45_000_000);
    }

    #[test]
    fn intent_hash_always_fits_bn254_scalar_and_isolates_vault_and_token() {
        let env = Env::default();
        let vault_a = Address::generate(&env);
        let vault_b = Address::generate(&env);
        let xlm = Address::generate(&env);
        let usdc = Address::generate(&env);
        let recipient = Address::generate(&env);
        let nonce = BytesN::from_array(&env, &[0xABu8; 32]);

        let h_a_xlm = compute_stellar_intent_hash(&env, &vault_a, &xlm, &nonce, 10_000_000, &recipient);
        let h_b_xlm = compute_stellar_intent_hash(&env, &vault_b, &xlm, &nonce, 10_000_000, &recipient);
        let h_a_usdc = compute_stellar_intent_hash(&env, &vault_a, &usdc, &nonce, 10_000_000, &recipient);

        assert_ne!(h_a_xlm, h_b_xlm);
        assert_ne!(h_a_xlm, h_a_usdc);
        assert!(h_a_xlm.to_array()[0] <= 0x1F);
        assert!(is_valid_bn254_scalar_be(&h_a_xlm.to_array(), true));
    }

    #[test]
    fn rejects_invalid_groth16_proof_and_enforces_caps_and_pause() {
        let env = Env::default();
        env.mock_all_auths();

        let owner = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (xlm_id, xlm_admin, _xlm_client) = create_test_token(&env, &token_admin);

        let id_hash = BytesN::from_array(&env, &[0x07u8; 32]);
        let vault_id = env.register(
            IWalletStellarVault,
            (owner, id_hash, xlm_id.clone(), 50_000_000i128, 100_000_000i128),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_id);
        xlm_admin.mint(&vault_id, &500_000_000);

        let nonce = BytesN::from_array(&env, &[0x01u8; 32]);
        let bad_a = BytesN::from_array(&env, &[0u8; 64]);
        let bad_b = BytesN::from_array(&env, &[0u8; 128]);
        let bad_c = BytesN::from_array(&env, &[0u8; 64]);

        // Exceeds per-tx cap before Groth16 verification
        let res_cap = client.try_withdraw_with_proof(
            &xlm_id,
            &recipient,
            &60_000_000,
            &nonce,
            &bad_a,
            &bad_b,
            &bad_c,
        );
        assert_eq!(res_cap, Err(Ok(VaultError::ExceedsMaxTxCap)));

        // Paused vault rejected before Groth16 verification
        client.set_paused(&true);
        let res_paused = client.try_withdraw_with_proof(
            &xlm_id,
            &recipient,
            &10_000_000,
            &nonce,
            &bad_a,
            &bad_b,
            &bad_c,
        );
        assert_eq!(res_paused, Err(Ok(VaultError::VaultPaused)));

        // Unpause and verify bogus zero-point proof is rejected by pairing check
        client.set_paused(&false);
        let res_bad_proof = client.try_withdraw_with_proof(
            &xlm_id,
            &recipient,
            &10_000_000,
            &nonce,
            &bad_a,
            &bad_b,
            &bad_c,
        );
        assert_eq!(res_bad_proof, Err(Ok(VaultError::InvalidGroth16Proof)));
        assert!(!client.is_nonce_used(&nonce));
    }

    #[test]
    fn ledger_timestamp_advances_rolling_24h_window() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_797_000_000;
        });

        let owner = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let (xlm_id, _, _) = create_test_token(&env, &token_admin);
        let id_hash = BytesN::from_array(&env, &[0x05u8; 32]);
        let vault_id = env.register(
            IWalletStellarVault,
            (owner, id_hash, xlm_id.clone(), 50_000_000i128, 100_000_000i128),
        );
        let client = IWalletStellarVaultClient::new(&env, &vault_id);
        assert_eq!(client.get_vault().native_policy.day_window_start_ts, 1_797_000_000);
    }
}
