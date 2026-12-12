use std::str::FromStr;

use iwallet_sol_vault::error::VaultError;
use iwallet_sol_vault::{compute_solana_intent_hash, verify_iwallet_groth16_proof};
use serde::Deserialize;
use solana_program::pubkey::Pubkey;

#[derive(Deserialize)]
struct Groth16Vector {
    vault_pda: String,
    recipient: String,
    nonce: Vec<u8>,
    amount_lamports: u64,
    identity_hash: Vec<u8>,
    intent_hash: Vec<u8>,
    proof_a: Vec<u8>,
    proof_b: Vec<u8>,
    proof_c: Vec<u8>,
}

fn load_vector() -> Groth16Vector {
    let raw = include_str!("fixtures/real_groth16_vector.json");
    serde_json::from_str(raw).expect("valid Groth16 JSON vector")
}

#[test]
fn real_snarkjs_groth16_proof_verifies_on_solana_alt_bn128() {
    let v = load_vector();
    let vault_pda = Pubkey::from_str(&v.vault_pda).unwrap();
    let recipient = Pubkey::from_str(&v.recipient).unwrap();
    let nonce: [u8; 32] = v.nonce.try_into().unwrap();
    let identity_hash: [u8; 32] = v.identity_hash.try_into().unwrap();
    let expected_intent: [u8; 32] = v.intent_hash.try_into().unwrap();
    let proof_a: [u8; 64] = v.proof_a.try_into().unwrap();
    let proof_b: [u8; 128] = v.proof_b.try_into().unwrap();
    let proof_c: [u8; 64] = v.proof_c.try_into().unwrap();

    // 1. On-chain keccak intent hash matches TypeScript byte-for-byte
    let computed_intent =
        compute_solana_intent_hash(&vault_pda, &nonce, v.amount_lamports, &recipient);
    assert_eq!(computed_intent, expected_intent);

    // 2. Real snarkjs BN254 Groth16 proof passes groth16-solana pairing check
    assert_eq!(
        verify_iwallet_groth16_proof(&identity_hash, &computed_intent, &proof_a, &proof_b, &proof_c),
        Ok(())
    );

    // 3. Tampering with amount by +1 lamport fails cryptographic verification
    let tampered_amount =
        compute_solana_intent_hash(&vault_pda, &nonce, v.amount_lamports + 1, &recipient);
    assert_eq!(
        verify_iwallet_groth16_proof(&identity_hash, &tampered_amount, &proof_a, &proof_b, &proof_c),
        Err(VaultError::InvalidGroth16Proof)
    );

    // 4. Tampering with recipient fails cryptographic verification
    let attacker = Pubkey::new_unique();
    let tampered_recipient =
        compute_solana_intent_hash(&vault_pda, &nonce, v.amount_lamports, &attacker);
    assert_eq!(
        verify_iwallet_groth16_proof(
            &identity_hash,
            &tampered_recipient,
            &proof_a,
            &proof_b,
            &proof_c
        ),
        Err(VaultError::InvalidGroth16Proof)
    );

    // 5. Replaying against a different Vault PDA fails cryptographic verification
    let other_vault = Pubkey::new_unique();
    let other_vault_intent =
        compute_solana_intent_hash(&other_vault, &nonce, v.amount_lamports, &recipient);
    assert_eq!(
        verify_iwallet_groth16_proof(
            &identity_hash,
            &other_vault_intent,
            &proof_a,
            &proof_b,
            &proof_c
        ),
        Err(VaultError::InvalidGroth16Proof)
    );

    // 6. Wrong identity hash fails cryptographic verification
    let mut wrong_identity = identity_hash;
    wrong_identity[31] ^= 0x01;
    assert_eq!(
        verify_iwallet_groth16_proof(&wrong_identity, &computed_intent, &proof_a, &proof_b, &proof_c),
        Err(VaultError::InvalidGroth16Proof)
    );
}
