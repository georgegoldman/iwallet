use pinocchio::{
    cpi::{invoke_with_slice, set_return_data},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    AccountView, Address, ProgramResult,
};

/// SPL Token Program ID (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`).
const SPL_TOKEN_PROGRAM_ID: Address = Address::new_from_array([
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237,
    95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
]);

/// Instruction discriminators for the LiteSVM mock DeFi target program:
/// - `0`: ProduceOutput { base_amount: u64 LE, bonus_bps: u16 LE }
///        Computes dynamic_amount = base_amount + (base_amount * bonus_bps) / 10_000,
///        transfers `dynamic_amount` via real SPL Token Transfer CPI from accounts[0] -> accounts[1],
///        and emits `dynamic_amount.to_le_bytes()` via `sol_set_return_data`.
/// - `1`: ConsumePipedAmount { amount: u64 LE }
///        Asserts `amount > 0` (catching unpatched placeholders) and transfers `amount`
///        via real SPL Token Transfer CPI from accounts[0] -> accounts[1].
/// - `2`: AlwaysFail
///        Reverts unconditionally with `ProgramError::Custom(9999)` to verify atomic rollback.
/// - `3`: EmitReturnData { bytes... }
///        Emits `bytes` directly via `sol_set_return_data`.
/// - `4`: StorePipedReceipt { bytes... }
///        Copies `bytes` into `accounts[0]` (must be writable and owned by this program).
pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    instruction_data: &[u8],
) -> ProgramResult {
    let (&op, rest) = instruction_data
        .split_first()
        .ok_or(ProgramError::InvalidInstructionData)?;

    match op {
        0 => process_produce_output(accounts, rest),
        1 => process_consume_piped_amount(accounts, rest),
        2 => Err(ProgramError::Custom(9999)),
        3 => {
            set_return_data(rest);
            Ok(())
        }
        4 => process_store_receipt(program_id, accounts, rest),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn cpi_spl_transfer(
    source: &AccountView,
    destination: &AccountView,
    authority: &AccountView,
    token_program: &AccountView,
    amount: u64,
) -> ProgramResult {
    if token_program.address() != &SPL_TOKEN_PROGRAM_ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    // SPL Token Transfer instruction layout: tag = 3u8, amount = u64 LE
    let mut ix_data = [0u8; 9];
    ix_data[0] = 3;
    ix_data[1..9].copy_from_slice(&amount.to_le_bytes());

    let ix_accounts = [
        InstructionAccount::writable(source.address()),
        InstructionAccount::writable(destination.address()),
        InstructionAccount::readonly_signer(authority.address()),
    ];
    let ix = InstructionView {
        program_id: &SPL_TOKEN_PROGRAM_ID,
        accounts: &ix_accounts,
        data: &ix_data,
    };
    invoke_with_slice(&ix, &[source, destination, authority])
}

/// Simulates a DEX swap leg producing a runtime-computed SPL token output amount.
fn process_produce_output(accounts: &mut [AccountView], rest: &[u8]) -> ProgramResult {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    if rest.len() != 10 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let mut base_bytes = [0u8; 8];
    base_bytes.copy_from_slice(&rest[0..8]);
    let base_amount = u64::from_le_bytes(base_bytes);
    let bonus_bps = u16::from_le_bytes([rest[8], rest[9]]) as u64;

    let bonus = base_amount
        .checked_mul(bonus_bps)
        .ok_or(ProgramError::ArithmeticOverflow)?
        / 10_000;
    let dynamic_amount = base_amount
        .checked_add(bonus)
        .ok_or(ProgramError::ArithmeticOverflow)?;

    cpi_spl_transfer(
        &accounts[0],
        &accounts[1],
        &accounts[2],
        &accounts[3],
        dynamic_amount,
    )?;

    // Also emit dynamic_amount as return data so callers can test either BalanceDelta or ReturnData piping.
    set_return_data(&dynamic_amount.to_le_bytes());
    Ok(())
}

/// Simulates a downstream vault/transfer leg consuming an exact piped `u64` amount.
fn process_consume_piped_amount(accounts: &mut [AccountView], rest: &[u8]) -> ProgramResult {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    if rest.len() != 8 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let mut amt_bytes = [0u8; 8];
    amt_bytes.copy_from_slice(&rest[0..8]);
    let amount = u64::from_le_bytes(amt_bytes);
    if amount == 0 {
        // Explicit failure if placeholder 0u64 was not dynamically patched by the PTB router.
        return Err(ProgramError::Custom(7001));
    }

    cpi_spl_transfer(
        &accounts[0],
        &accounts[1],
        &accounts[2],
        &accounts[3],
        amount,
    )
}

/// Writes arbitrary piped bytes into `accounts[0]` for ReturnData verification.
fn process_store_receipt(
    program_id: &Address,
    accounts: &mut [AccountView],
    rest: &[u8],
) -> ProgramResult {
    if accounts.is_empty() {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let receipt = &mut accounts[0];
    if !receipt.owned_by(program_id) || !receipt.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut data = receipt.try_borrow_mut()?;
    if data.len() < rest.len() {
        return Err(ProgramError::AccountDataTooSmall);
    }
    data[..rest.len()].copy_from_slice(rest);
    Ok(())
}

#[cfg(not(feature = "no-entrypoint"))]
pinocchio::entrypoint!(crate::process_instruction);
