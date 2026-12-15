use std::vec::Vec;

use pinocchio::{
    cpi::{get_return_data, invoke_signed_with_slice, invoke_with_slice, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    sysvars::{rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};

use crate::{
    error::PtbError,
    instruction::{PipeConfig, PtbStep, RouterInstruction},
    state::{
        derive_policy_pda, is_spl_token_account, read_spl_token_balance,
        read_spl_token_owner_and_amount, PolicyConfig, MAX_WHITELISTED_PROGRAMS, POLICY_SEED,
        SYSTEM_PROGRAM_ID,
    },
};

/// Main router instruction dispatcher.
pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    instruction_data: &[u8],
) -> ProgramResult {
    let instruction = RouterInstruction::unpack(instruction_data)?;
    match instruction {
        RouterInstruction::InitPolicy {
            max_spend_cap,
            whitelisted_programs,
        } => process_init_policy(program_id, accounts, max_spend_cap, &whitelisted_programs),
        RouterInstruction::UpdatePolicy {
            paused,
            max_spend_cap,
            whitelisted_programs,
        } => process_update_policy(
            program_id,
            accounts,
            paused,
            max_spend_cap,
            &whitelisted_programs,
        ),
        RouterInstruction::ExecutePtb { steps } => {
            process_execute_ptb(program_id, accounts, &steps)
        }
    }
}

/// Initializes a deterministic `PolicyConfig` PDA at `[b"ptb_policy", authority]`.
///
/// Supports both self-funded (3 accounts) and gas-sponsored (4 accounts) modes:
/// - Self-funded (3 accounts):
///   0. `[signer, writable]` authority (payer & policy owner)
///   1. `[writable]` policy_pda
///   2. `[]` system_program
/// - Gas-sponsored (4 accounts):
///   0. `[signer, writable]` payer (relayer funding PDA rent & tx fees)
///   1. `[signer]` authority (policy owner; needs 0 SOL)
///   2. `[writable]` policy_pda
///   3. `[]` system_program
#[inline(never)]
fn process_init_policy(
    program_id: &Address,
    accounts: &mut [AccountView],
    max_spend_cap: u64,
    whitelisted_programs: &[[u8; 32]],
) -> ProgramResult {
    if whitelisted_programs.len() > MAX_WHITELISTED_PROGRAMS {
        return Err(PtbError::TooManyWhitelistedPrograms.into());
    }

    let (payer, authority, policy_pda, system_program) = if accounts.len() >= 4 {
        let [p, a, pda, sys, ..] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        (&*p, &*a, pda, &*sys)
    } else {
        let [a, pda, sys, ..] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        (&*a, &*a, pda, &*sys)
    };

    if !payer.is_signer() || !authority.is_signer() {
        return Err(PtbError::Unauthorized.into());
    }
    if !payer.is_writable() || !policy_pda.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    if system_program.address() != &SYSTEM_PROGRAM_ID {
        return Err(PtbError::InvalidSystemProgram.into());
    }

    let (expected_pda, bump) = derive_policy_pda(authority.address(), program_id)?;
    if policy_pda.address() != &expected_pda {
        return Err(PtbError::InvalidPolicyPda.into());
    }
    if !policy_pda.is_data_empty() {
        return Err(PtbError::PolicyAlreadyInitialized.into());
    }

    let space = PolicyConfig::LEN as u64;
    let rent = Rent::get()?;
    let required_lamports = rent.try_minimum_balance(PolicyConfig::LEN)?;

    // SystemProgram::CreateAccount wire format:
    // u32 LE opcode (0) | u64 LE lamports | u64 LE space | [u8; 32] owner
    let mut create_ix_data = [0u8; 52];
    create_ix_data[0..4].copy_from_slice(&0u32.to_le_bytes());
    create_ix_data[4..12].copy_from_slice(&required_lamports.to_le_bytes());
    create_ix_data[12..20].copy_from_slice(&space.to_le_bytes());
    create_ix_data[20..52].copy_from_slice(program_id.as_ref());

    let ix_accounts = [
        InstructionAccount::writable_signer(payer.address()),
        InstructionAccount::writable_signer(policy_pda.address()),
    ];
    let create_ix = InstructionView {
        program_id: &SYSTEM_PROGRAM_ID,
        accounts: &ix_accounts,
        data: &create_ix_data,
    };

    let bump_slice = [bump];
    let signer_seeds = [
        Seed::from(POLICY_SEED),
        Seed::from(authority.address().as_ref()),
        Seed::from(&bump_slice),
    ];
    let signer = [Signer::from(&signer_seeds)];
    invoke_signed_with_slice(&create_ix, &[payer, &*policy_pda], &signer)?;

    let mut authority_bytes = [0u8; 32];
    authority_bytes.copy_from_slice(authority.address().as_ref());

    let mut data = policy_pda.try_borrow_mut()?;
    PolicyConfig::write_into(
        &mut data,
        bump,
        false,
        &authority_bytes,
        max_spend_cap,
        whitelisted_programs,
    )?;
    Ok(())
}

/// Updates an existing `PolicyConfig` PDA.
///
/// Accounts:
/// 0. `[signer]` authority
/// 1. `[writable]` policy_pda
#[inline(never)]
fn process_update_policy(
    program_id: &Address,
    accounts: &mut [AccountView],
    paused: bool,
    max_spend_cap: u64,
    whitelisted_programs: &[[u8; 32]],
) -> ProgramResult {
    let [authority, policy_pda, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if whitelisted_programs.len() > MAX_WHITELISTED_PROGRAMS {
        return Err(PtbError::TooManyWhitelistedPrograms.into());
    }
    if !authority.is_signer() {
        return Err(PtbError::Unauthorized.into());
    }
    if !policy_pda.owned_by(program_id) || !policy_pda.is_writable() {
        return Err(PtbError::InvalidPolicyAccount.into());
    }

    let (expected_pda, _bump) = derive_policy_pda(authority.address(), program_id)?;
    if policy_pda.address() != &expected_pda {
        return Err(PtbError::InvalidPolicyPda.into());
    }

    let mut data = policy_pda.try_borrow_mut()?;
    let existing = PolicyConfig::deserialize_from(&data)?;
    if existing.authority.as_slice() != authority.address().as_ref() {
        return Err(PtbError::Unauthorized.into());
    }

    PolicyConfig::write_into(
        &mut data,
        existing.bump,
        paused,
        &existing.authority,
        max_spend_cap,
        whitelisted_programs,
    )?;
    Ok(())
}

/// Isolated stack frame for `sol_get_return_data` (which allocates a 1024-byte stack buffer).
#[inline(never)]
fn apply_return_data_pipe(
    patched_data: &mut [u8],
    data_offset: u16,
    length: u16,
) -> ProgramResult {
    let ret = get_return_data().ok_or(ProgramError::from(PtbError::ReturnDataMissing))?;
    let ret_bytes = ret.as_slice();
    let len = length as usize;
    if ret_bytes.len() < len {
        return Err(PtbError::ReturnDataMissing.into());
    }
    let start = data_offset as usize;
    patched_data[start..start + len].copy_from_slice(&ret_bytes[..len]);
    Ok(())
}

/// Executes an atomic sequence of `PtbStep` CPIs with dynamic output piping and policy guardrails.
///
/// Accounts:
/// 0. `[signer]` authority
/// 1. `[]` policy_pda (`[b"ptb_policy", authority]`)
/// 2..N: `remaining_accounts` (programs + step accounts + piped SPL token accounts)
#[inline(never)]
fn process_execute_ptb(
    program_id: &Address,
    accounts: &mut [AccountView],
    steps: &[PtbStep],
) -> ProgramResult {
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }

    let authority = &accounts[0];
    let policy_pda = &accounts[1];
    let remaining = &accounts[2..];

    if !authority.is_signer() {
        return Err(PtbError::Unauthorized.into());
    }
    if !policy_pda.owned_by(program_id) {
        return Err(PtbError::InvalidPolicyAccount.into());
    }

    let (expected_pda, _) = derive_policy_pda(authority.address(), program_id)?;
    if policy_pda.address() != &expected_pda {
        return Err(PtbError::InvalidPolicyPda.into());
    }

    // Deserialize PolicyConfig and release borrow immediately before any CPI.
    let policy = {
        let data = policy_pda.try_borrow()?;
        PolicyConfig::deserialize_from(&data)?
    };

    if policy.authority.as_slice() != authority.address().as_ref() {
        return Err(PtbError::Unauthorized.into());
    }
    if policy.paused {
        return Err(PtbError::PolicyPaused.into());
    }

    // Up-front deterministic validation of every step before executing any CPI (fail-fast).
    for (step_idx, step) in steps.iter().enumerate() {
        let prog_idx = step.program_id_index as usize;
        if prog_idx >= remaining.len() {
            return Err(PtbError::InvalidAccountIndex.into());
        }
        let target_program = &remaining[prog_idx];

        // Block self-invocation (anti-reentrancy).
        if target_program.address() == program_id {
            return Err(PtbError::SelfInvocationNotAllowed.into());
        }
        if !target_program.executable() {
            return Err(PtbError::ProgramNotExecutable.into());
        }
        if !policy.is_whitelisted(target_program.address()) {
            return Err(PtbError::ProgramNotWhitelisted.into());
        }

        for &acc_idx in &step.account_indices {
            if (acc_idx as usize) >= remaining.len() {
                return Err(PtbError::InvalidAccountIndex.into());
            }
        }

        if let Some(pipe) = step.pipe_config {
            if step_idx == 0 {
                return Err(PtbError::InvalidPipeConfig.into());
            }
            match pipe {
                PipeConfig::BalanceDelta {
                    token_account_index,
                    data_offset,
                } => {
                    let tok_idx = token_account_index as usize;
                    if tok_idx >= remaining.len() {
                        return Err(PtbError::InvalidAccountIndex.into());
                    }
                    if !is_spl_token_account(&remaining[tok_idx]) {
                        return Err(PtbError::InvalidTokenAccount.into());
                    }
                    let end = (data_offset as usize)
                        .checked_add(8)
                        .ok_or(ProgramError::from(PtbError::PipeOffsetOutOfBounds))?;
                    if end > step.instruction_data.len() {
                        return Err(PtbError::PipeOffsetOutOfBounds.into());
                    }
                }
                PipeConfig::ReturnData {
                    data_offset,
                    length,
                } => {
                    if length == 0 {
                        return Err(PtbError::InvalidPipeConfig.into());
                    }
                    let end = (data_offset as usize)
                        .checked_add(length as usize)
                        .ok_or(ProgramError::from(PtbError::PipeOffsetOutOfBounds))?;
                    if end > step.instruction_data.len() {
                        return Err(PtbError::PipeOffsetOutOfBounds.into());
                    }
                }
            }
        }
    }

    // Snapshot authority's initial lamports and unique authority-owned SPL token accounts
    // for deterministic cumulative outflow spend-cap enforcement.
    let initial_authority_lamports = authority.lamports();
    let mut tracked_token_accounts: Vec<(usize, [u8; 32], u64)> = Vec::new();
    for (idx, acc) in remaining.iter().enumerate() {
        if !is_spl_token_account(acc) {
            continue;
        }
        let (tok_owner, bal) = read_spl_token_owner_and_amount(acc)?;
        if tok_owner.as_slice() != authority.address().as_ref() {
            continue;
        }
        let addr_bytes: &[u8] = acc.address().as_ref();
        let already_tracked = tracked_token_accounts
            .iter()
            .any(|(_, tracked_addr, _)| tracked_addr.as_slice() == addr_bytes);
        if !already_tracked {
            let mut key = [0u8; 32];
            key.copy_from_slice(addr_bytes);
            tracked_token_accounts.push((idx, key, bal));
        }
    }

    let mut prev_balance_snapshot: Option<(u8, u64)> = None;

    for (step_idx, step) in steps.iter().enumerate() {
        let mut patched_data: Vec<u8> = step.instruction_data.clone();

        if let Some(pipe) = step.pipe_config {
            match pipe {
                PipeConfig::BalanceDelta {
                    token_account_index,
                    data_offset,
                } => {
                    let (snap_idx, pre_balance) = prev_balance_snapshot
                        .ok_or(ProgramError::from(PtbError::InvalidPipeConfig))?;
                    if snap_idx != token_account_index {
                        return Err(PtbError::InvalidPipeConfig.into());
                    }

                    let post_balance =
                        read_spl_token_balance(&remaining[token_account_index as usize])?;
                    let delta = post_balance
                        .checked_sub(pre_balance)
                        .ok_or(ProgramError::from(PtbError::BalanceDeltaUnderflow))?;

                    if delta > policy.max_spend_cap {
                        return Err(PtbError::SpendCapExceeded.into());
                    }

                    let start = data_offset as usize;
                    patched_data[start..start + 8].copy_from_slice(&delta.to_le_bytes());
                }
                PipeConfig::ReturnData {
                    data_offset,
                    length,
                } => {
                    apply_return_data_pipe(&mut patched_data, data_offset, length)?;
                }
            }
        }

        // Look ahead: snapshot SPL token balance right before step `i` if step `i + 1` uses `BalanceDelta`.
        prev_balance_snapshot = None;
        if let Some(next_step) = steps.get(step_idx + 1) {
            if let Some(PipeConfig::BalanceDelta {
                token_account_index,
                ..
            }) = next_step.pipe_config
            {
                let pre_bal = read_spl_token_balance(&remaining[token_account_index as usize])?;
                prev_balance_snapshot = Some((token_account_index, pre_bal));
            }
        }

        let target_program = &remaining[step.program_id_index as usize];
        let mut ix_accounts: Vec<InstructionAccount<'_>> =
            Vec::with_capacity(step.account_indices.len());
        let mut cpi_views: Vec<&AccountView> = Vec::with_capacity(step.account_indices.len());

        for &acc_idx in &step.account_indices {
            let acc = &remaining[acc_idx as usize];
            ix_accounts.push(InstructionAccount::new(
                acc.address(),
                acc.is_writable(),
                acc.is_signer(),
            ));
            cpi_views.push(acc);
        }

        let ix_view = InstructionView {
            program_id: target_program.address(),
            accounts: &ix_accounts,
            data: &patched_data,
        };

        invoke_with_slice(&ix_view, &cpi_views)?;
    }

    // Enforce deterministic cumulative outflow cap across authority lamports + SPL token accounts.
    if policy.max_spend_cap < u64::MAX {
        let lamport_outflow = initial_authority_lamports.saturating_sub(authority.lamports());
        let mut token_outflow: u64 = 0;
        for &(rem_idx, _, initial_bal) in &tracked_token_accounts {
            let final_bal = read_spl_token_balance(&remaining[rem_idx])?;
            let diff = initial_bal.saturating_sub(final_bal);
            token_outflow = token_outflow.saturating_add(diff);
        }
        let total_outflow = lamport_outflow.saturating_add(token_outflow);
        if total_outflow > policy.max_spend_cap {
            return Err(PtbError::SpendCapExceeded.into());
        }
    }

    Ok(())
}
