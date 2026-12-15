use std::vec::Vec;

use pinocchio::{error::ProgramError, AccountView, Address};

use crate::error::PtbError;

/// PDA seed prefix for `PolicyConfig`: `[b"ptb_policy", authority]`.
pub const POLICY_SEED: &[u8] = b"ptb_policy";

/// 8-byte discriminator / magic header identifying initialized `PolicyConfig` accounts.
pub const POLICY_MAGIC: [u8; 8] = *b"IWPTBP01";

/// Current on-chain state layout version.
pub const POLICY_VERSION: u8 = 1;

/// Maximum number of whitelisted target program IDs stored in a single `PolicyConfig`.
pub const MAX_WHITELISTED_PROGRAMS: usize = 16;

/// System Program ID (`11111111111111111111111111111111`).
pub const SYSTEM_PROGRAM_ID: Address = Address::new_from_array([0u8; 32]);

/// Classic SPL Token Program ID (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`).
pub const SPL_TOKEN_PROGRAM_ID: Address = Address::new_from_array([
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237,
    95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
]);

/// SPL Token-2022 Program ID (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`).
pub const SPL_TOKEN_2022_PROGRAM_ID: Address = Address::new_from_array([
    6, 221, 246, 225, 238, 117, 143, 222, 24, 66, 93, 188, 228, 108, 205, 218, 182, 26, 252, 77,
    131, 185, 13, 39, 254, 189, 249, 40, 216, 161, 139, 252,
]);

/// Minimum serialized length of an SPL Token / Token-2022 Account (`spl_token::state::Account::LEN`).
pub const SPL_TOKEN_ACCOUNT_MIN_LEN: usize = 165;

/// Byte offsets within SPL Token / Token-2022 account data:
/// - `0..32`: mint
/// - `32..64`: owner
/// - `64..72`: amount (u64 little-endian)
pub const SPL_TOKEN_OWNER_OFFSET: usize = 32;
pub const SPL_TOKEN_AMOUNT_OFFSET: usize = 64;

/// Deterministic on-chain PTB policy stored at PDA `[b"ptb_policy", authority]`.
///
/// Exact fixed binary layout (564 bytes total, little-endian):
/// - `0..8`:   magic (`b"IWPTBP01"`)
/// - `8`:      version (`1u8`)
/// - `9`:      bump (`u8`)
/// - `10`:     paused (`0u8 | 1u8`)
/// - `11`:     whitelisted_count (`u8`, `<= 16`)
/// - `12..44`: authority (`[u8; 32]`)
/// - `44..52`: max_spend_cap (`u64` LE; `u64::MAX` = unlimited)
/// - `52..564`: whitelisted_programs (`[[u8; 32]; 16]`)
///
/// Keeps `whitelisted_programs` heap-allocated (`Vec`) when deserialized so SBF
/// stack frames stay well below the 4096-byte Solana VM frame limit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PolicyConfig {
    pub version: u8,
    pub bump: u8,
    pub paused: bool,
    pub authority: [u8; 32],
    pub max_spend_cap: u64,
    pub whitelisted_programs: Vec<[u8; 32]>,
}

impl PolicyConfig {
    pub const LEN: usize = 8 + 1 + 1 + 1 + 1 + 32 + 8 + (32 * MAX_WHITELISTED_PROGRAMS); // 564 bytes

    #[inline]
    pub fn is_whitelisted(&self, program_id: &Address) -> bool {
        let needle: &[u8] = program_id.as_ref();
        self.whitelisted_programs
            .iter()
            .any(|prog| prog.as_slice() == needle)
    }

    pub fn write_into(
        dst: &mut [u8],
        bump: u8,
        paused: bool,
        authority: &[u8; 32],
        max_spend_cap: u64,
        whitelisted_programs: &[[u8; 32]],
    ) -> Result<(), ProgramError> {
        if dst.len() < Self::LEN {
            return Err(PtbError::InvalidPolicyAccount.into());
        }
        if whitelisted_programs.len() > MAX_WHITELISTED_PROGRAMS {
            return Err(PtbError::TooManyWhitelistedPrograms.into());
        }

        dst[0..8].copy_from_slice(&POLICY_MAGIC);
        dst[8] = POLICY_VERSION;
        dst[9] = bump;
        dst[10] = if paused { 1 } else { 0 };
        dst[11] = whitelisted_programs.len() as u8;
        dst[12..44].copy_from_slice(authority);
        dst[44..52].copy_from_slice(&max_spend_cap.to_le_bytes());

        // Zero-fill entire whitelist region first, then write active entries.
        dst[52..Self::LEN].fill(0);
        let mut offset = 52;
        for prog in whitelisted_programs {
            dst[offset..offset + 32].copy_from_slice(prog);
            offset += 32;
        }
        Ok(())
    }

    pub fn deserialize_from(src: &[u8]) -> Result<Self, ProgramError> {
        if src.len() < Self::LEN {
            return Err(PtbError::InvalidPolicyAccount.into());
        }
        if src[0..8] != POLICY_MAGIC || src[8] != POLICY_VERSION {
            return Err(PtbError::InvalidPolicyAccount.into());
        }
        let bump = src[9];
        let paused = match src[10] {
            0 => false,
            1 => true,
            _ => return Err(PtbError::InvalidPolicyAccount.into()),
        };
        let whitelisted_count = src[11] as usize;
        if whitelisted_count > MAX_WHITELISTED_PROGRAMS {
            return Err(PtbError::InvalidPolicyAccount.into());
        }

        let mut authority = [0u8; 32];
        authority.copy_from_slice(&src[12..44]);

        let mut cap_bytes = [0u8; 8];
        cap_bytes.copy_from_slice(&src[44..52]);
        let max_spend_cap = u64::from_le_bytes(cap_bytes);

        let mut whitelisted_programs = Vec::with_capacity(whitelisted_count);
        let mut offset = 52;
        for _ in 0..whitelisted_count {
            let mut prog = [0u8; 32];
            prog.copy_from_slice(&src[offset..offset + 32]);
            whitelisted_programs.push(prog);
            offset += 32;
        }

        Ok(Self {
            version: POLICY_VERSION,
            bump,
            paused,
            authority,
            max_spend_cap,
            whitelisted_programs,
        })
    }
}

/// Returns `true` if `account` is owned by SPL Token or SPL Token-2022 and has at least 165 bytes.
#[inline]
pub fn is_spl_token_account(account: &AccountView) -> bool {
    (account.owned_by(&SPL_TOKEN_PROGRAM_ID) || account.owned_by(&SPL_TOKEN_2022_PROGRAM_ID))
        && account.data_len() >= SPL_TOKEN_ACCOUNT_MIN_LEN
}

/// Reads `(owner_bytes, amount_u64)` from an SPL Token or Token-2022 account, dropping the borrow immediately.
#[inline]
pub fn read_spl_token_owner_and_amount(account: &AccountView) -> Result<([u8; 32], u64), ProgramError> {
    if !is_spl_token_account(account) {
        return Err(PtbError::InvalidTokenAccount.into());
    }
    let data = account.try_borrow()?;
    let mut owner = [0u8; 32];
    owner.copy_from_slice(&data[SPL_TOKEN_OWNER_OFFSET..SPL_TOKEN_OWNER_OFFSET + 32]);
    let mut amt_bytes = [0u8; 8];
    amt_bytes.copy_from_slice(&data[SPL_TOKEN_AMOUNT_OFFSET..SPL_TOKEN_AMOUNT_OFFSET + 8]);
    Ok((owner, u64::from_le_bytes(amt_bytes)))
}

/// Reads the little-endian `u64` token balance from an SPL Token or Token-2022 account, dropping the borrow immediately.
#[inline]
pub fn read_spl_token_balance(account: &AccountView) -> Result<u64, ProgramError> {
    let (_, amount) = read_spl_token_owner_and_amount(account)?;
    Ok(amount)
}

/// Derives the canonical `PolicyConfig` PDA for `(authority, program_id)`.
#[inline]
pub fn derive_policy_pda(authority: &Address, program_id: &Address) -> Result<(Address, u8), ProgramError> {
    #[cfg(any(target_os = "solana", target_arch = "bpf"))]
    {
        Ok(Address::find_program_address(
            &[POLICY_SEED, authority.as_ref()],
            program_id,
        ))
    }
    #[cfg(not(any(target_os = "solana", target_arch = "bpf")))]
    {
        Address::derive_program_address(&[POLICY_SEED, authority.as_ref()], program_id)
            .ok_or_else(|| PtbError::InvalidPolicyPda.into())
    }
}
