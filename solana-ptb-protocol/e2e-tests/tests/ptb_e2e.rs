use std::path::PathBuf;

use litesvm::LiteSVM;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{error::InstructionError, AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_program_pack::Pack;
use solana_signer::Signer;
use solana_system_interface::instruction as system_instruction;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use spl_token_interface::{
    instruction as spl_ix,
    state::{Account as SplTokenAccount, Mint},
};

const POLICY_SEED: &[u8] = b"ptb_policy";
const SYSTEM_PROGRAM_ID: Address = Address::new_from_array([0u8; 32]);

// Mirror custom error codes from `router/src/error.rs`.
const ERR_POLICY_PAUSED: u32 = 0x6004;
const ERR_PROGRAM_NOT_WHITELISTED: u32 = 0x6006;
const ERR_SELF_INVOCATION: u32 = 0x6008;
const ERR_SPEND_CAP_EXCEEDED: u32 = 0x6009;
const ERR_TARGET_ALWAYS_FAIL: u32 = 9999;

#[derive(Clone, Copy)]
enum PipeConfig {
    BalanceDelta {
        token_account_index: u8,
        data_offset: u16,
    },
    ReturnData {
        data_offset: u16,
        length: u16,
    },
}

struct PtbStep {
    program_id_index: u8,
    account_indices: Vec<u8>,
    instruction_data: Vec<u8>,
    pipe_config: Option<PipeConfig>,
}

fn encode_init_policy(max_spend_cap: u64, whitelisted: &[Address]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + 8 + 1 + 32 * whitelisted.len());
    out.push(0u8); // IX_INIT_POLICY
    out.extend_from_slice(&max_spend_cap.to_le_bytes());
    out.push(whitelisted.len() as u8);
    for prog in whitelisted {
        out.extend_from_slice(prog.as_ref());
    }
    out
}

fn encode_update_policy(paused: bool, max_spend_cap: u64, whitelisted: &[Address]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + 1 + 8 + 1 + 32 * whitelisted.len());
    out.push(1u8); // IX_UPDATE_POLICY
    out.push(if paused { 1 } else { 0 });
    out.extend_from_slice(&max_spend_cap.to_le_bytes());
    out.push(whitelisted.len() as u8);
    for prog in whitelisted {
        out.extend_from_slice(prog.as_ref());
    }
    out
}

fn encode_execute_ptb(steps: &[PtbStep]) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(2u8); // IX_EXECUTE_PTB
    out.push(steps.len() as u8);
    for step in steps {
        out.push(step.program_id_index);
        out.push(step.account_indices.len() as u8);
        out.extend_from_slice(&step.account_indices);
        out.extend_from_slice(&(step.instruction_data.len() as u16).to_le_bytes());
        out.extend_from_slice(&step.instruction_data);
        match step.pipe_config {
            None => out.push(0u8),
            Some(PipeConfig::BalanceDelta {
                token_account_index,
                data_offset,
            }) => {
                out.push(1u8);
                out.push(token_account_index);
                out.extend_from_slice(&data_offset.to_le_bytes());
            }
            Some(PipeConfig::ReturnData {
                data_offset,
                length,
            }) => {
                out.push(2u8);
                out.extend_from_slice(&data_offset.to_le_bytes());
                out.extend_from_slice(&length.to_le_bytes());
            }
        }
    }
    out
}

fn encode_produce_output(base_amount: u64, bonus_bps: u16) -> Vec<u8> {
    let mut out = Vec::with_capacity(11);
    out.push(0u8);
    out.extend_from_slice(&base_amount.to_le_bytes());
    out.extend_from_slice(&bonus_bps.to_le_bytes());
    out
}

fn encode_consume_piped_amount(placeholder_amount: u64) -> Vec<u8> {
    let mut out = Vec::with_capacity(9);
    out.push(1u8);
    out.extend_from_slice(&placeholder_amount.to_le_bytes());
    out
}

fn router_so_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../router/target/deploy/iwallet_sol_ptb_router.so")
}

fn test_target_so_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../test-target/target/deploy/iwallet_sol_ptb_test_target.so")
}

struct TestEnv {
    svm: LiteSVM,
    authority: Keypair,
    router_id: Address,
    target_id: Address,
    rogue_target_id: Address,
    policy_pda: Address,
    mint: Address,
    source_ata: Address,
    intermediate_ata: Address,
    destination_ata: Address,
}

impl TestEnv {
    fn setup(max_spend_cap: u64) -> Self {
        let mut svm = LiteSVM::new();
        let router_id = Keypair::new().pubkey();
        let target_id = Keypair::new().pubkey();
        let rogue_target_id = Keypair::new().pubkey();

        svm.add_program_from_file(router_id, router_so_path())
            .expect("load router .so");
        svm.add_program_from_file(target_id, test_target_so_path())
            .expect("load test-target .so");
        svm.add_program_from_file(rogue_target_id, test_target_so_path())
            .expect("load rogue test-target .so");

        let authority = Keypair::new();
        let authority_pk = authority.pubkey();
        svm.airdrop(&authority_pk, 10_000_000_000)
            .expect("airdrop authority");

        // Create SPL Mint and 3 real SPL Token accounts.
        let mint_kp = Keypair::new();
        let source_kp = Keypair::new();
        let intermediate_kp = Keypair::new();
        let destination_kp = Keypair::new();
        let receiver_owner = Keypair::new().pubkey();

        let mint_rent = svm.minimum_balance_for_rent_exemption(Mint::LEN);
        let tok_rent = svm.minimum_balance_for_rent_exemption(SplTokenAccount::LEN);

        let setup_ixs = vec![
            system_instruction::create_account(
                &authority_pk,
                &mint_kp.pubkey(),
                mint_rent,
                Mint::LEN as u64,
                &spl_token_interface::ID,
            ),
            spl_ix::initialize_mint2(
                &spl_token_interface::ID,
                &mint_kp.pubkey(),
                &authority_pk,
                None,
                6,
            )
            .unwrap(),
            system_instruction::create_account(
                &authority_pk,
                &source_kp.pubkey(),
                tok_rent,
                SplTokenAccount::LEN as u64,
                &spl_token_interface::ID,
            ),
            spl_ix::initialize_account3(
                &spl_token_interface::ID,
                &source_kp.pubkey(),
                &mint_kp.pubkey(),
                &authority_pk,
            )
            .unwrap(),
            system_instruction::create_account(
                &authority_pk,
                &intermediate_kp.pubkey(),
                tok_rent,
                SplTokenAccount::LEN as u64,
                &spl_token_interface::ID,
            ),
            spl_ix::initialize_account3(
                &spl_token_interface::ID,
                &intermediate_kp.pubkey(),
                &mint_kp.pubkey(),
                &authority_pk,
            )
            .unwrap(),
            system_instruction::create_account(
                &authority_pk,
                &destination_kp.pubkey(),
                tok_rent,
                SplTokenAccount::LEN as u64,
                &spl_token_interface::ID,
            ),
            spl_ix::initialize_account3(
                &spl_token_interface::ID,
                &destination_kp.pubkey(),
                &mint_kp.pubkey(),
                &receiver_owner,
            )
            .unwrap(),
            spl_ix::mint_to(
                &spl_token_interface::ID,
                &mint_kp.pubkey(),
                &source_kp.pubkey(),
                &authority_pk,
                &[],
                10_000_000,
            )
            .unwrap(),
        ];

        let tx = Transaction::new_signed_with_payer(
            &setup_ixs,
            Some(&authority_pk),
            &[
                &authority,
                &mint_kp,
                &source_kp,
                &intermediate_kp,
                &destination_kp,
            ],
            svm.latest_blockhash(),
        );
        svm.send_transaction(tx)
            .expect("SPL mint + token accounts setup");

        // Initialize on-chain PolicyConfig PDA allowing `target_id` and `spl_token_interface::ID`.
        let (policy_pda, _) =
            Address::find_program_address(&[POLICY_SEED, authority_pk.as_ref()], &router_id);

        let init_policy_ix = Instruction {
            program_id: router_id,
            accounts: vec![
                AccountMeta::new(authority_pk, true),
                AccountMeta::new(policy_pda, false),
                AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
            ],
            data: encode_init_policy(max_spend_cap, &[target_id, spl_token_interface::ID]),
        };

        let init_tx = Transaction::new_signed_with_payer(
            &[init_policy_ix],
            Some(&authority_pk),
            &[&authority],
            svm.latest_blockhash(),
        );
        svm.send_transaction(init_tx)
            .expect("InitPolicy PDA creation");

        Self {
            svm,
            authority,
            router_id,
            target_id,
            rogue_target_id,
            policy_pda,
            mint: mint_kp.pubkey(),
            source_ata: source_kp.pubkey(),
            intermediate_ata: intermediate_kp.pubkey(),
            destination_ata: destination_kp.pubkey(),
        }
    }

    fn token_balance(&self, account: &Address) -> u64 {
        let acc = self
            .svm
            .get_account(account)
            .expect("token account must exist");
        SplTokenAccount::unpack(&acc.data)
            .expect("valid SPL token account")
            .amount
    }

    fn execute_ptb_ix(&self, remaining_accounts: Vec<AccountMeta>, steps: &[PtbStep]) -> Instruction {
        let mut accounts = Vec::with_capacity(2 + remaining_accounts.len());
        accounts.push(AccountMeta::new_readonly(self.authority.pubkey(), true));
        accounts.push(AccountMeta::new_readonly(self.policy_pda, false));
        accounts.extend(remaining_accounts);

        Instruction {
            program_id: self.router_id,
            accounts,
            data: encode_execute_ptb(steps),
        }
    }
}

/// Verification #1: Exact dynamic `BalanceDelta` piping from Step 1 -> Step 2.
///
/// Step 1 computes a runtime output `1_200_000 + 11.45% = 1_337_400` and transfers it into
/// `intermediate_ata`. Step 2 starts with placeholder `0u64` at `data_offset = 1`, which the
/// PTB router patches with `post_balance - pre_balance` before invoking Step 2.
#[test]
fn test_dynamic_balance_delta_piping_end_to_end() {
    let mut env = TestEnv::setup(2_000_000);
    let authority_pk = env.authority.pubkey();
    let _ = env.mint;

    // remaining_accounts layout:
    // 0: target_id (program)
    // 1: source_ata (writable)
    // 2: intermediate_ata (writable)
    // 3: destination_ata (writable)
    // 4: authority (signer)
    // 5: spl_token_program
    let remaining = vec![
        AccountMeta::new_readonly(env.target_id, false),
        AccountMeta::new(env.source_ata, false),
        AccountMeta::new(env.intermediate_ata, false),
        AccountMeta::new(env.destination_ata, false),
        AccountMeta::new_readonly(authority_pk, true),
        AccountMeta::new_readonly(spl_token_interface::ID, false),
    ];

    let steps = vec![
        // Step 0: dynamic output = 1_200_000 + (1_200_000 * 1145 / 10_000) = 1_337_400
        PtbStep {
            program_id_index: 0,
            account_indices: vec![1, 2, 4, 5],
            instruction_data: encode_produce_output(1_200_000, 1_145),
            pipe_config: None,
        },
        // Step 1: placeholder amount = 0u64, patched dynamically via BalanceDelta of intermediate_ata (index 2)
        PtbStep {
            program_id_index: 0,
            account_indices: vec![2, 3, 4, 5],
            instruction_data: encode_consume_piped_amount(0),
            pipe_config: Some(PipeConfig::BalanceDelta {
                token_account_index: 2,
                data_offset: 1,
            }),
        },
    ];

    let ix = env.execute_ptb_ix(remaining, &steps);
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&authority_pk),
        &[&env.authority],
        env.svm.latest_blockhash(),
    );

    let meta = env
        .svm
        .send_transaction(tx)
        .expect("BalanceDelta PTB must succeed");

    // Verify exact dynamic output piping across real SPL Token accounts.
    let expected_dynamic_amount = 1_337_400u64;
    assert_eq!(env.token_balance(&env.source_ata), 10_000_000 - expected_dynamic_amount);
    assert_eq!(env.token_balance(&env.intermediate_ata), 0);
    assert_eq!(env.token_balance(&env.destination_ata), expected_dynamic_amount);
    assert!(
        meta.compute_units_consumed < 40_000,
        "Pinocchio router + 2 SPL CPIs should be ultra-lean, got {} CU",
        meta.compute_units_consumed
    );
}

/// Verification #2: Exact dynamic `ReturnData` piping (both raw bytes and SPL amount piping).
#[test]
fn test_dynamic_return_data_piping_end_to_end() {
    let mut env = TestEnv::setup(2_000_000);
    let authority_pk = env.authority.pubkey();

    // 2a. Arbitrary 16-byte payload via sol_set_return_data -> StorePipedReceipt.
    let receipt_pk = Keypair::new().pubkey();
    let receipt_rent = env.svm.minimum_balance_for_rent_exemption(32);
    env.svm
        .set_account(
            receipt_pk,
            Account {
                lamports: receipt_rent,
                data: vec![0u8; 32],
                owner: env.target_id,
                executable: false,
                rent_epoch: 0,
            },
        )
        .expect("seed receipt account");

    let secret_payload = b"IWALLET_PTB_2026";
    let mut emit_data = vec![3u8]; // EmitReturnData
    emit_data.extend_from_slice(secret_payload);

    let mut store_data = vec![4u8]; // StorePipedReceipt
    store_data.extend_from_slice(&[0u8; 16]); // placeholder overwritten at offset 1..17

    let remaining = vec![
        AccountMeta::new_readonly(env.target_id, false),
        AccountMeta::new(receipt_pk, false),
    ];
    let steps = vec![
        PtbStep {
            program_id_index: 0,
            account_indices: vec![],
            instruction_data: emit_data,
            pipe_config: None,
        },
        PtbStep {
            program_id_index: 0,
            account_indices: vec![1],
            instruction_data: store_data,
            pipe_config: Some(PipeConfig::ReturnData {
                data_offset: 1,
                length: 16,
            }),
        },
    ];

    let ix = env.execute_ptb_ix(remaining, &steps);
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&authority_pk),
        &[&env.authority],
        env.svm.latest_blockhash(),
    );
    env.svm
        .send_transaction(tx)
        .expect("ReturnData receipt PTB must succeed");

    let receipt = env.svm.get_account(&receipt_pk).unwrap();
    assert_eq!(&receipt.data[..16], secret_payload);

    // 2b. ReturnData u64 piping from ProduceOutput -> ConsumePipedAmount.
    let remaining_spl = vec![
        AccountMeta::new_readonly(env.target_id, false),
        AccountMeta::new(env.source_ata, false),
        AccountMeta::new(env.intermediate_ata, false),
        AccountMeta::new(env.destination_ata, false),
        AccountMeta::new_readonly(authority_pk, true),
        AccountMeta::new_readonly(spl_token_interface::ID, false),
    ];
    let steps_spl = vec![
        // 800_000 + 2.5% (250 bps) = 820_000
        PtbStep {
            program_id_index: 0,
            account_indices: vec![1, 2, 4, 5],
            instruction_data: encode_produce_output(800_000, 250),
            pipe_config: None,
        },
        PtbStep {
            program_id_index: 0,
            account_indices: vec![2, 3, 4, 5],
            instruction_data: encode_consume_piped_amount(0),
            pipe_config: Some(PipeConfig::ReturnData {
                data_offset: 1,
                length: 8,
            }),
        },
    ];

    let ix_spl = env.execute_ptb_ix(remaining_spl, &steps_spl);
    let tx_spl = Transaction::new_signed_with_payer(
        &[ix_spl],
        Some(&authority_pk),
        &[&env.authority],
        env.svm.latest_blockhash(),
    );
    env.svm
        .send_transaction(tx_spl)
        .expect("ReturnData SPL piping PTB must succeed");

    assert_eq!(env.token_balance(&env.destination_ata), 820_000);
    assert_eq!(env.token_balance(&env.intermediate_ata), 0);
}

/// Verification #3: Complete atomic revert when Step 2 fails.
///
/// Step 1 mutates SPL token balances (`source` -> `intermediate` by `500_000`), then Step 2 reverts.
/// Asserts transaction fails AND all SPL token balances remain identical to pre-tx state.
#[test]
fn test_atomic_revert_when_step_2_fails() {
    let mut env = TestEnv::setup(2_000_000);
    let authority_pk = env.authority.pubkey();

    let remaining = vec![
        AccountMeta::new_readonly(env.target_id, false),
        AccountMeta::new(env.source_ata, false),
        AccountMeta::new(env.intermediate_ata, false),
        AccountMeta::new_readonly(authority_pk, true),
        AccountMeta::new_readonly(spl_token_interface::ID, false),
    ];

    let steps = vec![
        PtbStep {
            program_id_index: 0,
            account_indices: vec![1, 2, 3, 4],
            instruction_data: encode_produce_output(500_000, 0),
            pipe_config: None,
        },
        PtbStep {
            program_id_index: 0,
            account_indices: vec![],
            instruction_data: vec![2u8], // AlwaysFail
            pipe_config: None,
        },
    ];

    let ix = env.execute_ptb_ix(remaining, &steps);
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&authority_pk),
        &[&env.authority],
        env.svm.latest_blockhash(),
    );

    let err = env
        .svm
        .send_transaction(tx)
        .expect_err("PTB must revert atomically when Step 2 fails");
    assert_eq!(
        err.err,
        TransactionError::InstructionError(0, InstructionError::Custom(ERR_TARGET_ALWAYS_FAIL))
    );

    // Crucial atomicity invariant: Step 1's SPL transfer MUST be completely rolled back!
    assert_eq!(env.token_balance(&env.source_ata), 10_000_000);
    assert_eq!(env.token_balance(&env.intermediate_ata), 0);
    assert_eq!(env.token_balance(&env.destination_ata), 0);
}

/// Verification #4: Deterministic policy rejection when targeting a non-whitelisted program.
#[test]
fn test_policy_rejects_non_whitelisted_program() {
    let mut env = TestEnv::setup(2_000_000);
    let authority_pk = env.authority.pubkey();

    let remaining = vec![
        AccountMeta::new_readonly(env.target_id, false),
        AccountMeta::new_readonly(env.rogue_target_id, false), // NOT whitelisted!
        AccountMeta::new(env.source_ata, false),
        AccountMeta::new(env.intermediate_ata, false),
        AccountMeta::new_readonly(authority_pk, true),
        AccountMeta::new_readonly(spl_token_interface::ID, false),
    ];

    let steps = vec![
        PtbStep {
            program_id_index: 0,
            account_indices: vec![2, 3, 4, 5],
            instruction_data: encode_produce_output(100_000, 0),
            pipe_config: None,
        },
        PtbStep {
            program_id_index: 1, // rogue_target_id
            account_indices: vec![],
            instruction_data: vec![3u8, 1, 2, 3],
            pipe_config: None,
        },
    ];

    let ix = env.execute_ptb_ix(remaining, &steps);
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&authority_pk),
        &[&env.authority],
        env.svm.latest_blockhash(),
    );

    let err = env
        .svm
        .send_transaction(tx)
        .expect_err("non-whitelisted program must be rejected");
    assert_eq!(
        err.err,
        TransactionError::InstructionError(0, InstructionError::Custom(ERR_PROGRAM_NOT_WHITELISTED))
    );

    assert_eq!(env.token_balance(&env.source_ata), 10_000_000);
    assert_eq!(env.token_balance(&env.intermediate_ata), 0);
}

/// Verification #5: Deterministic policy rejection when piped or cumulative outflow exceeds `max_spend_cap`.
#[test]
fn test_policy_rejects_spend_cap_exceeded() {
    let mut env = TestEnv::setup(2_000_000);
    let authority_pk = env.authority.pubkey();

    let remaining = vec![
        AccountMeta::new_readonly(env.target_id, false),
        AccountMeta::new(env.source_ata, false),
        AccountMeta::new(env.intermediate_ata, false),
        AccountMeta::new(env.destination_ata, false),
        AccountMeta::new_readonly(authority_pk, true),
        AccountMeta::new_readonly(spl_token_interface::ID, false),
    ];

    // Exceeds cap of 2_000_000 (attempts 2_500_000).
    let steps = vec![
        PtbStep {
            program_id_index: 0,
            account_indices: vec![1, 2, 4, 5],
            instruction_data: encode_produce_output(2_500_000, 0),
            pipe_config: None,
        },
        PtbStep {
            program_id_index: 0,
            account_indices: vec![2, 3, 4, 5],
            instruction_data: encode_consume_piped_amount(0),
            pipe_config: Some(PipeConfig::BalanceDelta {
                token_account_index: 2,
                data_offset: 1,
            }),
        },
    ];

    let ix = env.execute_ptb_ix(remaining, &steps);
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&authority_pk),
        &[&env.authority],
        env.svm.latest_blockhash(),
    );

    let err = env
        .svm
        .send_transaction(tx)
        .expect_err("exceeding max_spend_cap must revert");
    assert_eq!(
        err.err,
        TransactionError::InstructionError(0, InstructionError::Custom(ERR_SPEND_CAP_EXCEEDED))
    );
    assert_eq!(env.token_balance(&env.source_ata), 10_000_000);
    assert_eq!(env.token_balance(&env.destination_ata), 0);
}

/// Verification #6: Anti-reentrancy self-CPI guard & Policy pause/update lifecycle.
#[test]
fn test_policy_pause_update_and_anti_reentrancy() {
    let mut env = TestEnv::setup(2_000_000);
    let authority_pk = env.authority.pubkey();

    // 6a. Self-invocation (anti-reentrancy) must fail even before execution.
    let self_ix = env.execute_ptb_ix(
        vec![AccountMeta::new_readonly(env.router_id, false)],
        &[PtbStep {
            program_id_index: 0,
            account_indices: vec![],
            instruction_data: vec![0u8],
            pipe_config: None,
        }],
    );
    let err = env
        .svm
        .send_transaction(Transaction::new_signed_with_payer(
            &[self_ix],
            Some(&authority_pk),
            &[&env.authority],
            env.svm.latest_blockhash(),
        ))
        .expect_err("self-CPI must be rejected");
    assert_eq!(
        err.err,
        TransactionError::InstructionError(0, InstructionError::Custom(ERR_SELF_INVOCATION))
    );

    // 6b. Pause policy via UpdatePolicy -> ExecutePtb must fail with ERR_POLICY_PAUSED.
    let pause_ix = Instruction {
        program_id: env.router_id,
        accounts: vec![
            AccountMeta::new_readonly(authority_pk, true),
            AccountMeta::new(env.policy_pda, false),
        ],
        data: encode_update_policy(true, 5_000_000, &[env.target_id, spl_token_interface::ID]),
    };
    env.svm
        .send_transaction(Transaction::new_signed_with_payer(
            &[pause_ix],
            Some(&authority_pk),
            &[&env.authority],
            env.svm.latest_blockhash(),
        ))
        .expect("pause policy");

    let blocked_ix = env.execute_ptb_ix(
        vec![AccountMeta::new_readonly(env.target_id, false)],
        &[PtbStep {
            program_id_index: 0,
            account_indices: vec![],
            instruction_data: vec![3u8, 42],
            pipe_config: None,
        }],
    );
    let paused_err = env
        .svm
        .send_transaction(Transaction::new_signed_with_payer(
            &[blocked_ix],
            Some(&authority_pk),
            &[&env.authority],
            env.svm.latest_blockhash(),
        ))
        .expect_err("paused policy must reject PTB");
    assert_eq!(
        paused_err.err,
        TransactionError::InstructionError(0, InstructionError::Custom(ERR_POLICY_PAUSED))
    );

    // 6c. Unpause policy with raised cap -> execution succeeds.
    let unpause_ix = Instruction {
        program_id: env.router_id,
        accounts: vec![
            AccountMeta::new_readonly(authority_pk, true),
            AccountMeta::new(env.policy_pda, false),
        ],
        data: encode_update_policy(false, 5_000_000, &[env.target_id, spl_token_interface::ID]),
    };
    env.svm
        .send_transaction(Transaction::new_signed_with_payer(
            &[unpause_ix],
            Some(&authority_pk),
            &[&env.authority],
            env.svm.latest_blockhash(),
        ))
        .expect("unpause policy");

    let ok_ix = env.execute_ptb_ix(
        vec![AccountMeta::new_readonly(env.target_id, false)],
        &[PtbStep {
            program_id_index: 0,
            account_indices: vec![],
            instruction_data: vec![3u8, 99],
            pipe_config: None,
        }],
    );
    env.svm
        .send_transaction(Transaction::new_signed_with_payer(
            &[ok_ix],
            Some(&authority_pk),
            &[&env.authority],
            env.svm.latest_blockhash(),
        ))
        .expect("unpaused policy allows PTB");
}

/// Verification #7: Gas-sponsored 4-account InitPolicy allows a 0-SOL authority to initialize PolicyConfig.
#[test]
fn test_gas_sponsored_init_policy_zero_sol_authority() {
    let mut svm = LiteSVM::new();
    let router_id = Keypair::new().pubkey();
    let target_id = Keypair::new().pubkey();
    svm.add_program_from_file(router_id, router_so_path())
        .expect("load router .so");
    svm.add_program_from_file(target_id, test_target_so_path())
        .expect("load test-target .so");

    let relayer = Keypair::new();
    let zero_sol_authority = Keypair::new(); // 0 lamports!
    svm.airdrop(&relayer.pubkey(), 2_000_000_000)
        .expect("airdrop relayer");

    let (policy_pda, _) = Address::find_program_address(
        &[POLICY_SEED, zero_sol_authority.pubkey().as_ref()],
        &router_id,
    );

    let init_ix = Instruction {
        program_id: router_id,
        accounts: vec![
            AccountMeta::new(relayer.pubkey(), true),
            AccountMeta::new_readonly(zero_sol_authority.pubkey(), true),
            AccountMeta::new(policy_pda, false),
            AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
        ],
        data: encode_init_policy(2_000_000, &[target_id]),
    };

    let tx = Transaction::new_signed_with_payer(
        &[init_ix],
        Some(&relayer.pubkey()),
        &[&relayer, &zero_sol_authority],
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx)
        .expect("gas-sponsored InitPolicy must succeed for 0-SOL authority");

    let pda_acc = svm.get_account(&policy_pda).expect("policy PDA created");
    assert_eq!(pda_acc.owner, router_id);
    assert_eq!(&pda_acc.data[0..8], b"IWPTBP01");
    assert_eq!(&pda_acc.data[12..44], zero_sol_authority.pubkey().as_ref());
    assert_eq!(
        u64::from_le_bytes(pda_acc.data[44..52].try_into().unwrap()),
        2_000_000
    );
}
