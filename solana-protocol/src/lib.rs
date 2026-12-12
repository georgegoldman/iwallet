pub mod error;
pub mod instruction;
pub mod state;
pub mod verifying_key;

use borsh::{BorshDeserialize, BorshSerialize};
use groth16_solana::groth16::{
    is_less_than_bn254_field_size_be, negate_g1_be, Groth16Verifier,
};
use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint,
    entrypoint::ProgramResult,
    keccak,
    msg,
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction,
    system_program,
    sysvar::Sysvar,
};

use crate::error::VaultError;
use crate::instruction::VaultInstruction;
use crate::state::{
    NonceRecord, VaultState, DAILY_WINDOW_SECONDS, INTENT_DOMAIN_TAG, NONCE_SEED, TREASURY_SEED,
    VAULT_MAGIC, VAULT_SEED,
};
use crate::verifying_key::VERIFYINGKEY;

#[cfg(not(feature = "no-entrypoint"))]
entrypoint!(process_instruction);

/// Domain-separated Solana intent hash:
///   keccak256("IWALLET_SOLANA_V1" || vault_pda_32 || nonce_32 || amount_u64_le || recipient_32)
/// Masked with `hash[0] &= 0x1F` so the resulting 32-byte Big-Endian scalar is strictly < 2^253 < BN254_R.
/// Mirrors iWallet's Sui BN254 bitmask while cryptographically isolating Solana proofs from Sui and other vaults.
pub fn compute_solana_intent_hash(
    vault_pda: &Pubkey,
    nonce: &[u8; 32],
    amount_lamports: u64,
    recipient: &Pubkey,
) -> [u8; 32] {
    let amount_le = amount_lamports.to_le_bytes();
    let digest = keccak::hashv(&[
        INTENT_DOMAIN_TAG,
        vault_pda.as_ref(),
        nonce.as_ref(),
        &amount_le,
        recipient.as_ref(),
    ]);
    let mut out = digest.to_bytes();
    out[0] &= 0x1F;
    out
}

/// Verifies a snarkjs BN254 Groth16 proof (2 public inputs: `[identity_hash, intent_hash]`)
/// using Solana's native `alt_bn128` syscalls via `groth16-solana`.
/// Accepts standard un-negated `proof_a` (Big-Endian X || Y) and negates it on-chain.
pub fn verify_iwallet_groth16_proof(
    identity_hash: &[u8; 32],
    intent_hash: &[u8; 32],
    proof_a: &[u8; 64],
    proof_b: &[u8; 128],
    proof_c: &[u8; 64],
) -> Result<(), VaultError> {
    let proof_a_neg = negate_g1_be(proof_a);
    let public_inputs: [[u8; 32]; 2] = [*identity_hash, *intent_hash];
    let mut verifier = Groth16Verifier::<2>::new(
        &proof_a_neg,
        proof_b,
        proof_c,
        &public_inputs,
        &VERIFYINGKEY,
    )
    .map_err(|_| VaultError::InvalidGroth16Proof)?;
    verifier
        .verify()
        .map_err(|_| VaultError::InvalidGroth16Proof)?;
    Ok(())
}

pub fn derive_vault_pda(program_id: &Pubkey, owner: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[VAULT_SEED, owner.as_ref()], program_id)
}

pub fn derive_treasury_pda(program_id: &Pubkey, vault_pda: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[TREASURY_SEED, vault_pda.as_ref()], program_id)
}

pub fn derive_nonce_pda(program_id: &Pubkey, vault_pda: &Pubkey, nonce: &[u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[NONCE_SEED, vault_pda.as_ref(), nonce.as_ref()], program_id)
}

fn load_vault(program_id: &Pubkey, vault_info: &AccountInfo) -> Result<VaultState, ProgramError> {
    if vault_info.owner != program_id {
        return Err(VaultError::UninitializedVault.into());
    }
    let data = vault_info.try_borrow_data()?;
    if data.len() < VaultState::LEN {
        return Err(VaultError::UninitializedVault.into());
    }
    let vault = VaultState::try_from_slice(&data[..VaultState::LEN])
        .map_err(|_| VaultError::UninitializedVault)?;
    if vault.magic != VAULT_MAGIC {
        return Err(VaultError::UninitializedVault.into());
    }
    Ok(vault)
}

fn save_vault(vault_info: &AccountInfo, vault: &VaultState) -> ProgramResult {
    let mut data = vault_info.try_borrow_mut_data()?;
    vault.serialize(&mut &mut data[..VaultState::LEN])?;
    Ok(())
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    let ix = VaultInstruction::try_from_slice(instruction_data)
        .map_err(|_| ProgramError::from(VaultError::InvalidInstruction))?;

    match ix {
        VaultInstruction::InitVault {
            identity_hash,
            max_tx_lamports,
            daily_cap_lamports,
        } => process_init_vault(
            program_id,
            accounts,
            identity_hash,
            max_tx_lamports,
            daily_cap_lamports,
        ),
        VaultInstruction::UpdatePolicy {
            max_tx_lamports,
            daily_cap_lamports,
            paused,
        } => process_update_policy(program_id, accounts, max_tx_lamports, daily_cap_lamports, paused),
        VaultInstruction::RotateIdentity { new_identity_hash } => {
            process_rotate_identity(program_id, accounts, new_identity_hash)
        }
        VaultInstruction::WithdrawWithProof {
            amount_lamports,
            nonce,
            proof_a,
            proof_b,
            proof_c,
        } => process_withdraw_with_proof(
            program_id,
            accounts,
            amount_lamports,
            nonce,
            proof_a,
            proof_b,
            proof_c,
        ),
        VaultInstruction::OwnerWithdraw { amount_lamports } => {
            process_owner_withdraw(program_id, accounts, amount_lamports)
        }
    }
}

fn process_init_vault(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    identity_hash: [u8; 32],
    max_tx_lamports: u64,
    daily_cap_lamports: u64,
) -> ProgramResult {
    let iter = &mut accounts.iter();
    let payer = next_account_info(iter)?;
    let owner = next_account_info(iter)?;
    let vault_info = next_account_info(iter)?;
    let treasury_info = next_account_info(iter)?;
    let sys_prog = next_account_info(iter)?;

    if !payer.is_signer || !owner.is_signer {
        return Err(VaultError::UnauthorizedOwner.into());
    }
    if *sys_prog.key != system_program::ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if !is_less_than_bn254_field_size_be(&identity_hash) || identity_hash == [0u8; 32] {
        return Err(VaultError::InvalidIdentityHash.into());
    }

    let (expected_vault, vault_bump) = derive_vault_pda(program_id, owner.key);
    if expected_vault != *vault_info.key {
        return Err(VaultError::InvalidPda.into());
    }
    let (expected_treasury, treasury_bump) = derive_treasury_pda(program_id, vault_info.key);
    if expected_treasury != *treasury_info.key {
        return Err(VaultError::InvalidPda.into());
    }

    let rent = Rent::get()?;
    let lamports = rent.minimum_balance(VaultState::LEN);

    invoke_signed(
        &system_instruction::create_account(
            payer.key,
            vault_info.key,
            lamports,
            VaultState::LEN as u64,
            program_id,
        ),
        &[payer.clone(), vault_info.clone(), sys_prog.clone()],
        &[&[VAULT_SEED, owner.key.as_ref(), &[vault_bump]]],
    )?;

    let now = Clock::get()?.unix_timestamp;
    let vault = VaultState {
        magic: VAULT_MAGIC,
        version: 1,
        bump: vault_bump,
        treasury_bump,
        owner: *owner.key,
        identity_hash,
        max_tx_lamports,
        daily_cap_lamports,
        spent_today_lamports: 0,
        day_window_start_ts: now,
        tx_count: 0,
        paused: false,
        last_intent_hash: [0u8; 32],
    };

    save_vault(vault_info, &vault)?;
    msg!(
        "IWALLET_SOL_VAULT_INIT owner={} vault={} treasury={} max_tx={} daily_cap={}",
        owner.key,
        vault_info.key,
        treasury_info.key,
        max_tx_lamports,
        daily_cap_lamports
    );
    Ok(())
}

fn process_update_policy(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    max_tx_lamports: u64,
    daily_cap_lamports: u64,
    paused: bool,
) -> ProgramResult {
    let iter = &mut accounts.iter();
    let owner = next_account_info(iter)?;
    let vault_info = next_account_info(iter)?;

    if !owner.is_signer {
        return Err(VaultError::UnauthorizedOwner.into());
    }
    let mut vault = load_vault(program_id, vault_info)?;
    if vault.owner != *owner.key {
        return Err(VaultError::UnauthorizedOwner.into());
    }

    vault.max_tx_lamports = max_tx_lamports;
    vault.daily_cap_lamports = daily_cap_lamports;
    vault.paused = paused;
    save_vault(vault_info, &vault)?;

    msg!(
        "IWALLET_SOL_VAULT_POLICY vault={} max_tx={} daily_cap={} paused={}",
        vault_info.key,
        max_tx_lamports,
        daily_cap_lamports,
        paused
    );
    Ok(())
}

fn process_rotate_identity(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    new_identity_hash: [u8; 32],
) -> ProgramResult {
    let iter = &mut accounts.iter();
    let owner = next_account_info(iter)?;
    let vault_info = next_account_info(iter)?;

    if !owner.is_signer {
        return Err(VaultError::UnauthorizedOwner.into());
    }
    if !is_less_than_bn254_field_size_be(&new_identity_hash) || new_identity_hash == [0u8; 32] {
        return Err(VaultError::InvalidIdentityHash.into());
    }
    let mut vault = load_vault(program_id, vault_info)?;
    if vault.owner != *owner.key {
        return Err(VaultError::UnauthorizedOwner.into());
    }

    vault.identity_hash = new_identity_hash;
    save_vault(vault_info, &vault)?;

    msg!("IWALLET_SOL_VAULT_ROTATE_IDENTITY vault={}", vault_info.key);
    Ok(())
}

fn process_withdraw_with_proof(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    amount_lamports: u64,
    nonce: [u8; 32],
    proof_a: [u8; 64],
    proof_b: [u8; 128],
    proof_c: [u8; 64],
) -> ProgramResult {
    let iter = &mut accounts.iter();
    let payer = next_account_info(iter)?;
    let vault_info = next_account_info(iter)?;
    let treasury_info = next_account_info(iter)?;
    let recipient = next_account_info(iter)?;
    let nonce_info = next_account_info(iter)?;
    let sys_prog = next_account_info(iter)?;

    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *sys_prog.key != system_program::ID {
        return Err(ProgramError::IncorrectProgramId);
    }

    let mut vault = load_vault(program_id, vault_info)?;

    // 1. Validate PDA integrity
    let (expected_vault, _) = derive_vault_pda(program_id, &vault.owner);
    if expected_vault != *vault_info.key {
        return Err(VaultError::InvalidPda.into());
    }
    let (expected_treasury, treasury_bump) = derive_treasury_pda(program_id, vault_info.key);
    if expected_treasury != *treasury_info.key || treasury_bump != vault.treasury_bump {
        return Err(VaultError::InvalidPda.into());
    }
    let (expected_nonce_pda, nonce_bump) = derive_nonce_pda(program_id, vault_info.key, &nonce);
    if expected_nonce_pda != *nonce_info.key {
        return Err(VaultError::InvalidPda.into());
    }

    // 2. Replay protection check before paying Groth16 CUs
    if nonce_info.lamports() > 0 || !nonce_info.data_is_empty() {
        return Err(VaultError::NonceAlreadyUsed.into());
    }

    // 3. Deterministic on-chain spend guardrails (independent of LLM / backend)
    if vault.paused {
        return Err(VaultError::VaultPaused.into());
    }
    if amount_lamports == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    if amount_lamports > vault.max_tx_lamports {
        return Err(VaultError::ExceedsMaxTxCap.into());
    }

    let now = Clock::get()?.unix_timestamp;
    if now.saturating_sub(vault.day_window_start_ts) >= DAILY_WINDOW_SECONDS {
        vault.spent_today_lamports = 0;
        vault.day_window_start_ts = now;
    }
    let next_spent = vault
        .spent_today_lamports
        .checked_add(amount_lamports)
        .ok_or(VaultError::Overflow)?;
    if next_spent > vault.daily_cap_lamports {
        return Err(VaultError::ExceedsDailyCap.into());
    }

    if treasury_info.lamports() < amount_lamports {
        return Err(VaultError::InsufficientTreasuryBalance.into());
    }

    // 4. Recompute domain-separated intent_hash on-chain & verify BN254 Groth16 proof
    let intent_hash = compute_solana_intent_hash(
        vault_info.key,
        &nonce,
        amount_lamports,
        recipient.key,
    );
    verify_iwallet_groth16_proof(
        &vault.identity_hash,
        &intent_hash,
        &proof_a,
        &proof_b,
        &proof_c,
    )?;

    // 5. Commit single-use Nonce PDA on-chain (atomic replay protection)
    let rent = Rent::get()?;
    let nonce_rent = rent.minimum_balance(NonceRecord::LEN);
    invoke_signed(
        &system_instruction::create_account(
            payer.key,
            nonce_info.key,
            nonce_rent,
            NonceRecord::LEN as u64,
            program_id,
        ),
        &[payer.clone(), nonce_info.clone(), sys_prog.clone()],
        &[&[NONCE_SEED, vault_info.key.as_ref(), nonce.as_ref(), &[nonce_bump]]],
    )?;
    {
        let mut nonce_data = nonce_info.try_borrow_mut_data()?;
        nonce_data[0] = 1;
    }

    // 6. Transfer SOL out of the non-custodial Treasury PDA to the verified recipient
    invoke_signed(
        &system_instruction::transfer(treasury_info.key, recipient.key, amount_lamports),
        &[treasury_info.clone(), recipient.clone(), sys_prog.clone()],
        &[&[TREASURY_SEED, vault_info.key.as_ref(), &[treasury_bump]]],
    )?;

    // 7. Persist updated spend counters & audit trail
    vault.spent_today_lamports = next_spent;
    vault.tx_count = vault.tx_count.checked_add(1).ok_or(VaultError::Overflow)?;
    vault.last_intent_hash = intent_hash;
    save_vault(vault_info, &vault)?;

    msg!(
        "IWALLET_SOL_ZK_WITHDRAW vault={} recipient={} lamports={} tx_count={} spent_today={}",
        vault_info.key,
        recipient.key,
        amount_lamports,
        vault.tx_count,
        vault.spent_today_lamports
    );
    Ok(())
}

fn process_owner_withdraw(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    amount_lamports: u64,
) -> ProgramResult {
    let iter = &mut accounts.iter();
    let owner = next_account_info(iter)?;
    let vault_info = next_account_info(iter)?;
    let treasury_info = next_account_info(iter)?;
    let recipient = next_account_info(iter)?;
    let sys_prog = next_account_info(iter)?;

    if !owner.is_signer {
        return Err(VaultError::UnauthorizedOwner.into());
    }
    if *sys_prog.key != system_program::ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if amount_lamports == 0 {
        return Err(VaultError::ZeroAmount.into());
    }

    let vault = load_vault(program_id, vault_info)?;
    if vault.owner != *owner.key {
        return Err(VaultError::UnauthorizedOwner.into());
    }

    let (expected_treasury, treasury_bump) = derive_treasury_pda(program_id, vault_info.key);
    if expected_treasury != *treasury_info.key || treasury_bump != vault.treasury_bump {
        return Err(VaultError::InvalidPda.into());
    }
    if treasury_info.lamports() < amount_lamports {
        return Err(VaultError::InsufficientTreasuryBalance.into());
    }

    invoke_signed(
        &system_instruction::transfer(treasury_info.key, recipient.key, amount_lamports),
        &[treasury_info.clone(), recipient.clone(), sys_prog.clone()],
        &[&[TREASURY_SEED, vault_info.key.as_ref(), &[treasury_bump]]],
    )?;

    msg!(
        "IWALLET_SOL_OWNER_WITHDRAW vault={} owner={} recipient={} lamports={}",
        vault_info.key,
        owner.key,
        recipient.key,
        amount_lamports
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_state_serialization_matches_fixed_len() {
        let state = VaultState {
            magic: VAULT_MAGIC,
            version: 1,
            bump: 254,
            treasury_bump: 253,
            owner: Pubkey::new_unique(),
            identity_hash: [7u8; 32],
            max_tx_lamports: 500_000_000,
            daily_cap_lamports: 2_000_000_000,
            spent_today_lamports: 100_000_000,
            day_window_start_ts: 1_797_000_000,
            tx_count: 3,
            paused: false,
            last_intent_hash: [9u8; 32],
        };
        let encoded = borsh::to_vec(&state).unwrap();
        assert_eq!(encoded.len(), VaultState::LEN);
        let decoded = VaultState::try_from_slice(&encoded).unwrap();
        assert_eq!(decoded, state);
    }

    #[test]
    fn intent_hash_always_fits_bn254_scalar_field_and_isolates_vaults() {
        let vault_a = Pubkey::new_unique();
        let vault_b = Pubkey::new_unique();
        let recipient = Pubkey::new_unique();
        let nonce = [0xAAu8; 32];

        let h_a = compute_solana_intent_hash(&vault_a, &nonce, 100_000_000, &recipient);
        let h_b = compute_solana_intent_hash(&vault_b, &nonce, 100_000_000, &recipient);
        assert_ne!(h_a, h_b);
        assert!(h_a[0] <= 0x1F);
        assert!(is_less_than_bn254_field_size_be(&h_a));
        assert!(is_less_than_bn254_field_size_be(&h_b));
    }

    #[test]
    fn verifying_key_matches_two_public_inputs() {
        assert_eq!(VERIFYINGKEY.nr_pubinputs, 2);
        assert_eq!(VERIFYINGKEY.vk_ic.len(), 3);
        assert_ne!(VERIFYINGKEY.vk_delta_g2, VERIFYINGKEY.vk_gamma_g2);
    }
}
