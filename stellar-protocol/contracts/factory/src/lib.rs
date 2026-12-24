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
    InvalidWasmHash = 3,
    InvalidNativeToken = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FactoryKey {
    VaultWasmHash,
    NativeToken,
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

/// Immutable deterministic factory for isolated non-custodial `IWalletStellarVault` V2 contracts.
/// Has NO mutable admin key and NO `update_vault_wasm_hash` — both `vault_wasm_hash` and the
/// canonical network XLM SAC (`native_token`) are permanently pinned at deployment so pre-funded
/// deterministic vault addresses can never be hijacked even if a hot relayer key is compromised.
#[contract]
pub struct IWalletStellarFactory;

#[contractimpl]
impl IWalletStellarFactory {
    pub fn __constructor(
        env: Env,
        vault_wasm_hash: BytesN<32>,
        native_token: Address,
    ) -> Result<(), FactoryError> {
        if env.storage().instance().has(&FactoryKey::VaultWasmHash) {
            return Err(FactoryError::AlreadyInitialized);
        }
        if vault_wasm_hash.to_array().iter().all(|&b| b == 0) {
            return Err(FactoryError::InvalidWasmHash);
        }
        if native_token == env.current_contract_address() {
            return Err(FactoryError::InvalidNativeToken);
        }
        env.storage()
            .instance()
            .set(&FactoryKey::VaultWasmHash, &vault_wasm_hash);
        env.storage()
            .instance()
            .set(&FactoryKey::NativeToken, &native_token);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn get_vault_wasm_hash(env: Env) -> Result<BytesN<32>, FactoryError> {
        env.storage()
            .instance()
            .get(&FactoryKey::VaultWasmHash)
            .ok_or(FactoryError::NotInitialized)
    }

    pub fn get_native_token(env: Env) -> Result<Address, FactoryError> {
        env.storage()
            .instance()
            .get(&FactoryKey::NativeToken)
            .ok_or(FactoryError::NotInitialized)
    }

    /// Deterministically predicts the unique isolated Stellar ZK Vault contract address (`C...`)
    /// for `owner` before the vault has even been deployed on-chain.
    pub fn predict_vault_address(env: Env, owner: Address) -> Address {
        let salt = compute_vault_salt(&env, &owner);
        env.deployer().with_current_contract(salt).deployed_address()
    }

    /// Deploys a dedicated, immutable, non-custodial `IWalletStellarVault` V2 contract for `owner`
    /// using the permanently pinned `vault_wasm_hash` and canonical `native_token` XLM SAC.
    /// Requires `owner.require_auth()` so no third party can front-run an owner's deterministic address.
    pub fn create_vault(
        env: Env,
        owner: Address,
        identity_hash: BytesN<32>,
        max_tx_stroops: i128,
        daily_cap_stroops: i128,
    ) -> Result<Address, FactoryError> {
        owner.require_auth();
        let wasm_hash = Self::get_vault_wasm_hash(env.clone())?;
        let native_token = Self::get_native_token(env.clone())?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn immutable_factory_pins_wasm_and_native_token_and_predicts_deterministic_vaults() {
        let env = Env::default();
        let native_xlm = Address::generate(&env);
        let owner_a = Address::generate(&env);
        let owner_b = Address::generate(&env);
        let wasm_hash = BytesN::from_array(&env, &[0xABu8; 32]);

        let factory_id = env.register(
            IWalletStellarFactory,
            (wasm_hash.clone(), native_xlm.clone()),
        );
        let client = IWalletStellarFactoryClient::new(&env, &factory_id);

        assert_eq!(client.get_vault_wasm_hash(), wasm_hash);
        assert_eq!(client.get_native_token(), native_xlm);

        let predicted_a1 = client.predict_vault_address(&owner_a);
        let predicted_a2 = client.predict_vault_address(&owner_a);
        let predicted_b = client.predict_vault_address(&owner_b);

        assert_eq!(predicted_a1, predicted_a2);
        assert_ne!(predicted_a1, predicted_b);
        assert_ne!(predicted_a1, factory_id);
    }

    #[test]
    #[should_panic]
    fn rejects_zero_wasm_hash_in_constructor() {
        let env = Env::default();
        let native_xlm = Address::generate(&env);
        let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
        let _ = env.register(IWalletStellarFactory, (zero_hash, native_xlm));
    }

    #[test]
    #[should_panic]
    fn create_vault_requires_owner_auth_to_prevent_frontrunning() {
        let env = Env::default();
        // Deliberately do NOT call env.mock_all_auths()
        let native_xlm = Address::generate(&env);
        let owner = Address::generate(&env);
        let wasm_hash = BytesN::from_array(&env, &[0xCDu8; 32]);
        let id_hash = BytesN::from_array(&env, &[0x11u8; 32]);

        let factory_id = env.register(IWalletStellarFactory, (wasm_hash, native_xlm));
        let client = IWalletStellarFactoryClient::new(&env, &factory_id);
        client.create_vault(&owner, &id_hash, &50_000_000, &200_000_000);
    }
}
