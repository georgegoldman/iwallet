use pinocchio::error::ProgramError;

/// Deterministic custom error codes for the iWallet Solana PTB Router.
/// Starting at 0x6000 (24576) to avoid colliding with target program error codes.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PtbError {
    InvalidInstruction = 0x6000,
    InvalidPolicyPda = 0x6001,
    PolicyAlreadyInitialized = 0x6002,
    InvalidPolicyAccount = 0x6003,
    PolicyPaused = 0x6004,
    Unauthorized = 0x6005,
    ProgramNotWhitelisted = 0x6006,
    ProgramNotExecutable = 0x6007,
    SelfInvocationNotAllowed = 0x6008,
    SpendCapExceeded = 0x6009,
    InvalidAccountIndex = 0x600A,
    InvalidPipeConfig = 0x600B,
    InvalidTokenAccount = 0x600C,
    BalanceDeltaUnderflow = 0x600D,
    ReturnDataMissing = 0x600E,
    PipeOffsetOutOfBounds = 0x600F,
    TooManySteps = 0x6010,
    TooManyWhitelistedPrograms = 0x6011,
    TooManyStepAccounts = 0x6012,
    InstructionDataTooLarge = 0x6013,
    InvalidSystemProgram = 0x6014,
}

impl From<PtbError> for ProgramError {
    #[inline(always)]
    fn from(e: PtbError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
