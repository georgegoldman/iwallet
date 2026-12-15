use borsh::{BorshDeserialize, BorshSerialize};

#[derive(BorshSerialize, BorshDeserialize, Debug, Clone, PartialEq, Eq)]
pub enum VaultInstruction {
    /// Initialize a new non-custodial Solana ZK Vault PDA for `owner`.
    /// Accounts:
    /// 0. `[signer, writable]` payer (fee/rent sponsor)
    /// 1. `[signer]` owner (sovereign policy & recovery wallet)
    /// 2. `[writable]` vault_pda (`[b"iwallet_vault", owner]`)
    /// 3. `[]` treasury_pda (`[b"iwallet_treasury", vault_pda]`)
    /// 4. `[]` system_program
    InitVault {
        identity_hash: [u8; 32],
        max_tx_lamports: u64,
        daily_cap_lamports: u64,
    },

    /// Update hard on-chain per-tx cap, rolling 24h daily cap, or emergency pause kill-switch.
    /// Accounts:
    /// 0. `[signer]` owner
    /// 1. `[writable]` vault_pda
    UpdatePolicy {
        max_tx_lamports: u64,
        daily_cap_lamports: u64,
        paused: bool,
    },

    /// Rotate the on-chain Poseidon identity commitment (owner-sovereign recovery).
    /// Accounts:
    /// 0. `[signer]` owner
    /// 1. `[writable]` vault_pda
    RotateIdentity {
        new_identity_hash: [u8; 32],
    },

    /// Autonomous agent outflow authorized purely by a BN254 Groth16 proof verified on-chain.
    /// The owner does NOT sign this instruction; hard caps, replay protection, and intent binding
    /// are enforced deterministically by the Solana program.
    /// Accounts:
    /// 0. `[signer, writable]` payer (relayer / Gas Station fee & nonce-rent payer)
    /// 1. `[writable]` vault_pda
    /// 2. `[writable]` treasury_pda
    /// 3. `[writable]` recipient
    /// 4. `[writable]` nonce_pda (`[b"iwallet_nonce", vault_pda, nonce]`)
    /// 5. `[]` system_program
    WithdrawWithProof {
        amount_lamports: u64,
        nonce: [u8; 32],
        proof_a: [u8; 64],
        proof_b: [u8; 128],
        proof_c: [u8; 64],
    },

    /// Owner-sovereign direct SOL withdrawal from `treasury_pda` (works even when paused).
    /// Accounts:
    /// 0. `[signer]` owner
    /// 1. `[]` vault_pda
    /// 2. `[writable]` treasury_pda
    /// 3. `[writable]` recipient
    /// 4. `[]` system_program
    OwnerWithdraw {
        amount_lamports: u64,
    },

    /// Create or update a per-mint SPL / Token-2022 hard spending policy PDA for `(vault_pda, mint)`.
    /// Accounts:
    /// 0. `[signer, writable]` payer (fee/rent sponsor)
    /// 1. `[signer]` owner
    /// 2. `[]` vault_pda
    /// 3. `[]` mint
    /// 4. `[writable]` spl_policy_pda (`[b"iwallet_spl_policy", vault_pda, mint]`)
    /// 5. `[]` system_program
    SetSplPolicy {
        max_tx_amount: u64,
        daily_cap_amount: u64,
        paused: bool,
    },

    /// Autonomous SPL / Token-2022 withdrawal authorized by a BN254 Groth16 proof verified on-chain.
    /// Enforces vault kill-switch, per-mint SPL daily & per-tx caps, single-use nonce replay protection,
    /// and transfers via SPL Token / Token-2022 `TransferChecked` signed by `treasury_pda`.
    /// Accounts:
    /// 0. `[signer, writable]` payer (relayer paying tx fee & nonce-rent)
    /// 1. `[writable]` vault_pda
    /// 2. `[]` treasury_pda (SPL token authority PDA)
    /// 3. `[writable]` spl_policy_pda (`[b"iwallet_spl_policy", vault_pda, mint]`)
    /// 4. `[]` mint
    /// 5. `[writable]` source_token_account (treasury ATA)
    /// 6. `[writable]` destination_token_account (recipient ATA)
    /// 7. `[writable]` nonce_pda (`[b"iwallet_nonce", vault_pda, nonce]`)
    /// 8. `[]` token_program (SPL Token or Token-2022)
    /// 9. `[]` system_program
    WithdrawSplWithProof {
        amount: u64,
        decimals: u8,
        nonce: [u8; 32],
        proof_a: [u8; 64],
        proof_b: [u8; 128],
        proof_c: [u8; 64],
    },

    /// Owner-sovereign direct SPL / Token-2022 withdrawal from `treasury_pda` (works even when paused).
    /// Accounts:
    /// 0. `[signer]` owner
    /// 1. `[]` vault_pda
    /// 2. `[]` treasury_pda
    /// 3. `[]` mint
    /// 4. `[writable]` source_token_account (treasury ATA)
    /// 5. `[writable]` destination_token_account (recipient ATA)
    /// 6. `[]` token_program (SPL Token or Token-2022)
    OwnerWithdrawSpl {
        amount: u64,
        decimals: u8,
    },
}
