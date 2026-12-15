use std::vec::Vec;
use pinocchio::error::ProgramError;

use crate::{error::PtbError, state::MAX_WHITELISTED_PROGRAMS};

/// Maximum number of sequential CPI steps in a single `ExecutePtb` instruction.
pub const MAX_PTB_STEPS: usize = 16;

/// Maximum number of account metas forwarded in any single CPI step.
pub const MAX_STEP_ACCOUNTS: usize = 64;

/// Maximum instruction payload bytes per step (supports V1 4KB transactions cleanly).
pub const MAX_STEP_DATA_LEN: usize = 3_800;

/// Instruction discriminators (1 byte).
pub const IX_INIT_POLICY: u8 = 0;
pub const IX_UPDATE_POLICY: u8 = 1;
pub const IX_EXECUTE_PTB: u8 = 2;

/// Pipe configuration tag values.
pub const PIPE_NONE: u8 = 0;
pub const PIPE_BALANCE_DELTA: u8 = 1;
pub const PIPE_RETURN_DATA: u8 = 2;

/// Dynamic output piping configuration for a PTB step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PipeConfig {
    /// Snapshot the SPL token account balance before the previous step, compute
    /// `post_balance - pre_balance`, and overwrite the `u64` (little-endian) at
    /// `data_offset` in the current step's `instruction_data` before CPI.
    BalanceDelta {
        token_account_index: u8,
        data_offset: u16,
    },
    /// Read `sol_get_return_data` from the previous CPI and patch `length` bytes
    /// into the current step's `instruction_data` starting at `data_offset`.
    ReturnData { data_offset: u16, length: u16 },
}

/// A single composable step within `ExecutePtb`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PtbStep {
    /// Index into `remaining_accounts` (`accounts[2..]`) identifying the target program.
    pub program_id_index: u8,
    /// Indices into `remaining_accounts` forwarded to the target program.
    pub account_indices: Vec<u8>,
    /// Raw instruction data passed to the target program (mutated if `pipe_config` is `Some`).
    pub instruction_data: Vec<u8>,
    /// Optional dynamic piping rule consuming the output of the immediately preceding step.
    pub pipe_config: Option<PipeConfig>,
}

/// Parsed top-level router instruction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RouterInstruction {
    InitPolicy {
        max_spend_cap: u64,
        whitelisted_programs: Vec<[u8; 32]>,
    },
    UpdatePolicy {
        paused: bool,
        max_spend_cap: u64,
        whitelisted_programs: Vec<[u8; 32]>,
    },
    ExecutePtb {
        steps: Vec<PtbStep>,
    },
}

struct Cursor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn read_u8(&mut self) -> Result<u8, ProgramError> {
        if self.pos >= self.buf.len() {
            return Err(PtbError::InvalidInstruction.into());
        }
        let v = self.buf[self.pos];
        self.pos += 1;
        Ok(v)
    }

    fn read_u16_le(&mut self) -> Result<u16, ProgramError> {
        let bytes = self.read_slice(2)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    fn read_u64_le(&mut self) -> Result<u64, ProgramError> {
        let bytes = self.read_slice(8)?;
        let mut arr = [0u8; 8];
        arr.copy_from_slice(bytes);
        Ok(u64::from_le_bytes(arr))
    }

    fn read_slice(&mut self, len: usize) -> Result<&'a [u8], ProgramError> {
        let end = self
            .pos
            .checked_add(len)
            .ok_or(ProgramError::from(PtbError::InvalidInstruction))?;
        if end > self.buf.len() {
            return Err(PtbError::InvalidInstruction.into());
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn ensure_eof(&self) -> Result<(), ProgramError> {
        if self.pos != self.buf.len() {
            return Err(PtbError::InvalidInstruction.into());
        }
        Ok(())
    }
}

fn read_whitelisted_programs(cur: &mut Cursor<'_>) -> Result<Vec<[u8; 32]>, ProgramError> {
    let count = cur.read_u8()? as usize;
    if count > MAX_WHITELISTED_PROGRAMS {
        return Err(PtbError::TooManyWhitelistedPrograms.into());
    }
    let mut programs = Vec::with_capacity(count);
    for _ in 0..count {
        let raw = cur.read_slice(32)?;
        let mut arr = [0u8; 32];
        arr.copy_from_slice(raw);
        programs.push(arr);
    }
    Ok(programs)
}

impl RouterInstruction {
    /// Parses compact deterministic binary wire format matching `backend/src/solana/solana-ptb-codec.ts`.
    pub fn unpack(input: &[u8]) -> Result<Self, ProgramError> {
        let mut cur = Cursor::new(input);
        let tag = cur.read_u8()?;
        match tag {
            IX_INIT_POLICY => {
                let max_spend_cap = cur.read_u64_le()?;
                let whitelisted_programs = read_whitelisted_programs(&mut cur)?;
                cur.ensure_eof()?;
                Ok(Self::InitPolicy {
                    max_spend_cap,
                    whitelisted_programs,
                })
            }
            IX_UPDATE_POLICY => {
                let paused_byte = cur.read_u8()?;
                let paused = match paused_byte {
                    0 => false,
                    1 => true,
                    _ => return Err(PtbError::InvalidInstruction.into()),
                };
                let max_spend_cap = cur.read_u64_le()?;
                let whitelisted_programs = read_whitelisted_programs(&mut cur)?;
                cur.ensure_eof()?;
                Ok(Self::UpdatePolicy {
                    paused,
                    max_spend_cap,
                    whitelisted_programs,
                })
            }
            IX_EXECUTE_PTB => {
                let step_count = cur.read_u8()? as usize;
                if step_count == 0 {
                    return Err(PtbError::InvalidInstruction.into());
                }
                if step_count > MAX_PTB_STEPS {
                    return Err(PtbError::TooManySteps.into());
                }
                let mut steps = Vec::with_capacity(step_count);
                for _ in 0..step_count {
                    let program_id_index = cur.read_u8()?;
                    let acct_len = cur.read_u8()? as usize;
                    if acct_len > MAX_STEP_ACCOUNTS {
                        return Err(PtbError::TooManyStepAccounts.into());
                    }
                    let account_indices = cur.read_slice(acct_len)?.to_vec();

                    let data_len = cur.read_u16_le()? as usize;
                    if data_len > MAX_STEP_DATA_LEN {
                        return Err(PtbError::InstructionDataTooLarge.into());
                    }
                    let instruction_data = cur.read_slice(data_len)?.to_vec();

                    let pipe_tag = cur.read_u8()?;
                    let pipe_config = match pipe_tag {
                        PIPE_NONE => None,
                        PIPE_BALANCE_DELTA => {
                            let token_account_index = cur.read_u8()?;
                            let data_offset = cur.read_u16_le()?;
                            Some(PipeConfig::BalanceDelta {
                                token_account_index,
                                data_offset,
                            })
                        }
                        PIPE_RETURN_DATA => {
                            let data_offset = cur.read_u16_le()?;
                            let length = cur.read_u16_le()?;
                            Some(PipeConfig::ReturnData {
                                data_offset,
                                length,
                            })
                        }
                        _ => return Err(PtbError::InvalidPipeConfig.into()),
                    };

                    steps.push(PtbStep {
                        program_id_index,
                        account_indices,
                        instruction_data,
                        pipe_config,
                    });
                }
                cur.ensure_eof()?;
                Ok(Self::ExecutePtb { steps })
            }
            _ => Err(PtbError::InvalidInstruction.into()),
        }
    }
}
