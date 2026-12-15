use borsh::{BorshDeserialize, BorshSerialize};
use solana_program::pubkey::Pubkey;

pub const VAULT_MAGIC: [u8; 8] = *b"IWSOLV01";
pub const SPL_POLICY_MAGIC: [u8; 8] = *b"IWSPLP01";
pub const VAULT_SEED: &[u8] = b"iwallet_vault";
pub const TREASURY_SEED: &[u8] = b"iwallet_treasury";
pub const NONCE_SEED: &[u8] = b"iwallet_nonce";
pub const SPL_POLICY_SEED: &[u8] = b"iwallet_spl_policy";
pub const INTENT_DOMAIN_TAG: &[u8] = b"IWALLET_SOLANA_V1";
pub const SPL_INTENT_DOMAIN_TAG: &[u8] = b"IWALLET_SOLANA_SPL_V1";
pub const DAILY_WINDOW_SECONDS: i64 = 86_400;

/// Fixed-size on-chain vault state stored at PDA `[b"iwallet_vault", owner]`.
/// Holds zero private keys or ZK witnesses — only the Poseidon commitment `identity_hash`
/// and deterministic spend-policy guardrails enforced independently of any LLM or backend.
#[derive(BorshSerialize, BorshDeserialize, Debug, Clone, PartialEq, Eq)]
pub struct VaultState {
    pub magic: [u8; 8],
    pub version: u8,
    pub bump: u8,
    pub treasury_bump: u8,
    pub owner: Pubkey,
    pub identity_hash: [u8; 32],
    pub max_tx_lamports: u64,
    pub daily_cap_lamports: u64,
    pub spent_today_lamports: u64,
    pub day_window_start_ts: i64,
    pub tx_count: u64,
    pub paused: bool,
    pub last_intent_hash: [u8; 32],
}

impl VaultState {
    // 8 + 1 + 1 + 1 + 32 + 32 + 8 + 8 + 8 + 8 + 8 + 1 + 32 = 148 bytes
    pub const LEN: usize = 148;
}

/// 1-byte marker stored at `[b"iwallet_nonce", vault_pda, nonce]` to guarantee single-use replay protection.
#[derive(BorshSerialize, BorshDeserialize, Debug, Clone, PartialEq, Eq)]
pub struct NonceRecord {
    pub used: u8,
}

impl NonceRecord {
    pub const LEN: usize = 1;
}

/// Fixed-size per-mint SPL / Token-2022 spend policy stored at PDA
/// `[b"iwallet_spl_policy", vault_pda, mint]`.
/// Enforces hard per-tx and rolling 24h daily caps in token base units independently of any LLM or backend.
#[derive(BorshSerialize, BorshDeserialize, Debug, Clone, PartialEq, Eq)]
pub struct SplPolicyState {
    pub magic: [u8; 8],
    pub version: u8,
    pub bump: u8,
    pub vault: Pubkey,
    pub mint: Pubkey,
    pub max_tx_amount: u64,
    pub daily_cap_amount: u64,
    pub spent_today_amount: u64,
    pub day_window_start_ts: i64,
    pub paused: bool,
}

impl SplPolicyState {
    // 8 + 1 + 1 + 32 + 32 + 8 + 8 + 8 + 8 + 1 = 107 bytes
    pub const LEN: usize = 107;
}
