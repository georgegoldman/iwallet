#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    xdr::ToXdr,
    Address, BytesN, Env,
};

const INSTANCE_TTL_THRESHOLD: u32 = 518_400;
const INSTANCE_TTL_BUMP: u32 = 3_110_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FactoryKey {
    Admin,
    VaultWasmHash,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultCreatedEvent {
    #[topic]
    pub owner: Address,
    pub vault: Address,
    pub identity_hash: BytesN<32>,
}

/// Deterministic salt derived purely from the canonical XDR encoding of `owner`.
/// Mirrors `@stellar/stellar-sdk`: `sha256(Address.fromString(owner).toScVal().toXDR())`.
pub fn compute_vault_salt(env: &Env, owner: &Address) -> BytesN<32> {
    env.crypto().sha256(&owner.to_xdr(env)).into()
}

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
}

#[contract]
pub struct IWalletStellarFactory;

#[contractimpl]
impl IWalletStellarFactory {
    pub fn __constructor(
        env: Env,
        admin: Address,
        vault_wasm_hash: BytesN<32>,
    ) -> Result<(), FactoryError> {
        if env.storage().instance().has(&FactoryKey::Admin) {
            return Err(FactoryError::AlreadyInitialized);
        }
        env.storage().instance().set(&FactoryKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&FactoryKey::VaultWasmHash, &vault_wasm_hash);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn get_admin(env: Env) -> Result<Address, FactoryError> {
        env.storage()
            .instance()
            .get(&FactoryKey::Admin)
            .ok_or(FactoryError::NotInitialized)
    }

    pub fn get_vault_wasm_hash(env: Env) -> Result<BytesN<32>, FactoryError> {
        env.storage()
            .instance()
            .get(&FactoryKey::VaultWasmHash)
            .ok_or(FactoryError::NotInitialized)
    }

    /// Updates the WASM hash used for future newly-deployed vaults (never mutates existing user vaults).
    pub fn update_vault_wasm_hash(
        env: Env,
        new_vault_wasm_hash: BytesN<32>,
    ) -> Result<(), FactoryError> {
        let admin = Self::get_admin(env.clone())?;
        admin.require_auth();
        env.storage()
            .instance()
            .set(&FactoryKey::VaultWasmHash, &new_vault_wasm_hash);
        extend_instance_ttl(&env);
        Ok(())
    }

    /// Deterministically predicts the unique isolated Stellar ZK Vault contract address (`C...`)
    /// for `owner` before the vault has even been deployed on-chain.
    pub fn predict_vault_address(env: Env, owner: Address) -> Address {
        let salt = compute_vault_salt(&env, &owner);
        env.deployer().with_current_contract(salt).deployed_address()
    }

    /// Deploys a dedicated, immutable, non-custodial `IWalletStellarVault` contract for `owner`.
    /// Requires `owner.require_auth()` so no third party can front-run an owner's deterministic vault address.
    pub fn create_vault(
        env: Env,
        owner: Address,
        identity_hash: BytesN<32>,
        native_token: Address,
        max_tx_stroops: i128,
        daily_cap_stroops: i128,
    ) -> Result<Address, FactoryError> {
        owner.require_auth();
        let wasm_hash = Self::get_vault_wasm_hash(env.clone())?;
        let salt = compute_vault_salt(&env, &owner);

        let deployed = env.deployer().with_current_contract(salt).deploy_contract(
            soroban_sdk::ContractExecutable::Wasm(wasm_hash),
            (
                owner.clone(),
                identity_hash.clone(),
                native_token,
                max_tx_stroops,
                daily_cap_stroops,
            ),
        );
        extend_instance_ttl(&env);

        VaultCreatedEvent {
            owner,
            vault: deployed.clone(),
            identity_hash,
        }
        .publish(&env);

        Ok(deployed)
    }
}
