pub mod error;
pub mod instruction;
pub mod processor;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
pinocchio::entrypoint!(crate::processor::process_instruction);
