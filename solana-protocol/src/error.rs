use solana_program::program_error::ProgramError;
use thiserror::Error;

#[derive(Error, Debug, Copy, Clone, PartialEq, Eq)]
pub enum VaultError {
    #[error("Invalid instruction payload")]
    InvalidInstruction = 0,
    #[error("Unauthorized owner signer")]
    UnauthorizedOwner = 1,
    #[error("Vault is paused by owner emergency kill-switch")]
    VaultPaused = 2,
    #[error("Withdrawal amount must be greater than zero")]
    ZeroAmount = 3,
    #[error("Withdrawal amount exceeds hard per-transaction spend cap")]
    ExceedsMaxTxCap = 4,
    #[error("Withdrawal amount exceeds rolling 24-hour daily spend cap")]
    ExceedsDailyCap = 5,
    #[error("Identity hash must be strictly less than BN254 scalar field modulus")]
    InvalidIdentityHash = 6,
    #[error("Groth16 zero-knowledge proof verification failed")]
    InvalidGroth16Proof = 7,
    #[error("Nonce has already been consumed (replay protection)")]
    NonceAlreadyUsed = 8,
    #[error("Invalid vault or treasury PDA derivation")]
    InvalidPda = 9,
    #[error("Vault account is not initialized or corrupted")]
    UninitializedVault = 10,
    #[error("Insufficient SOL balance in treasury PDA")]
    InsufficientTreasuryBalance = 11,
    #[error("Arithmetic overflow")]
    Overflow = 12,
}

impl From<VaultError> for ProgramError {
    fn from(e: VaultError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
