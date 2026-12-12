import '../src/bootstrap-env.js';
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { CoinGeckoAnalystService } from '../src/solana/coingecko-analyst.service.js';
import {
  SolanaVaultService,
  deriveSolanaVaultPdas,
  encodeInitVaultIxData,
  encodeOwnerWithdrawIxData,
} from '../src/solana/solana-vault.service.js';

async function main() {
  const coingecko = new CoinGeckoAnalystService();
  const vault = new SolanaVaultService(coingecko);
  const programId = vault.getProgramId();
  const relayer = vault.getRelayerKeypair();
  if (!programId) throw new Error('Set SOLANA_VAULT_PROGRAM_ID in backend/.env first.');
  if (!relayer) throw new Error('Missing Solana relayer keypair (~/.config/solana/id.json or SOLANA_RELAYER_PRIVATE_KEY).');

  const connection = vault.getConnection();
  const relayerBal = await connection.getBalance(relayer.publicKey, 'confirmed');
  console.log('Relayer:', relayer.publicKey.toBase58(), 'Balance:', relayerBal / LAMPORTS_PER_SOL, 'SOL');
  if (relayerBal < 0.08 * LAMPORTS_PER_SOL) {
    throw new Error('Relayer needs at least 0.08 Devnet SOL to run full E2E vault test.');
  }

  // Fresh ephemeral owner + recipient for clean live Devnet E2E verification
  const owner = Keypair.generate();
  const recipient = Keypair.generate();
  const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner.publicKey);
  const id = await vault.deriveSolanaIdentityFromMasterWitness('987654321012345678901234567890');

  console.log('1. Initializing Vault PDA on Solana Devnet...');
  const initIx = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: relayer.publicKey, isSigner: true, isWritable: true },
      { pubkey: owner.publicKey, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
      { pubkey: treasuryPda, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: encodeInitVaultIxData({
      identityHashBe: id.identityHashBe,
      maxTxLamports: BigInt(Math.round(0.02 * LAMPORTS_PER_SOL)),
      dailyCapLamports: BigInt(Math.round(0.05 * LAMPORTS_PER_SOL)),
    }),
  });
  const fundIx = SystemProgram.transfer({
    fromPubkey: relayer.publicKey,
    toPubkey: treasuryPda,
    lamports: Math.round(0.04 * LAMPORTS_PER_SOL),
  });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const initTx = new Transaction().add(initIx, fundIx);
  initTx.recentBlockhash = blockhash;
  initTx.feePayer = relayer.publicKey;
  initTx.sign(relayer, owner);
  const initSig = await connection.sendRawTransaction(initTx.serialize());
  await connection.confirmTransaction({ signature: initSig, blockhash, lastValidBlockHeight }, 'confirmed');
  console.log('   InitVault TX:', `https://explorer.solana.com/tx/${initSig}?cluster=devnet`);

  console.log('2. Generating real BN254 Groth16 proof & relaying 0.01 SOL withdrawal (ZERO owner signature)...');
  const proof = await vault.generateProofForSolanaIntent({
    wSolana: id.wSolana,
    vaultPda: vaultPda.toBase58(),
    recipient: recipient.publicKey.toBase58(),
    amountLamports: BigInt(Math.round(0.01 * LAMPORTS_PER_SOL)),
  });
  const withdrawRes = await vault.relayWithdrawWithProof({
    ownerAddress: owner.publicKey.toBase58(),
    recipientAddress: recipient.publicKey.toBase58(),
    amountLamports: BigInt(Math.round(0.01 * LAMPORTS_PER_SOL)),
    nonceHex: proof.nonceHex,
    proofAHex: proof.proofAHex,
    proofBHex: proof.proofBHex,
    proofCHex: proof.proofCHex,
  });
  console.log('   Groth16 Withdraw TX:', withdrawRes.explorerUrl);

  console.log('3. Testing Replay Protection (resubmitting exact same Groth16 proof + nonce)...');
  let replayBlocked = false;
  try {
    await vault.relayWithdrawWithProof({
      ownerAddress: owner.publicKey.toBase58(),
      recipientAddress: recipient.publicKey.toBase58(),
      amountLamports: BigInt(Math.round(0.01 * LAMPORTS_PER_SOL)),
      nonceHex: proof.nonceHex,
      proofAHex: proof.proofAHex,
      proofBHex: proof.proofBHex,
      proofCHex: proof.proofCHex,
    });
  } catch {
    replayBlocked = true;
  }
  if (!replayBlocked) throw new Error('Replay protection failed!');
  console.log('   Replay attack rejected on-chain as expected.');

  console.log('4. Testing Hard On-Chain Per-Tx Spend Cap (0.03 SOL > 0.02 SOL cap)...');
  const overCapProof = await vault.generateProofForSolanaIntent({
    wSolana: id.wSolana,
    vaultPda: vaultPda.toBase58(),
    recipient: recipient.publicKey.toBase58(),
    amountLamports: BigInt(Math.round(0.03 * LAMPORTS_PER_SOL)),
  });
  let capBlocked = false;
  try {
    await vault.relayWithdrawWithProof({
      ownerAddress: owner.publicKey.toBase58(),
      recipientAddress: recipient.publicKey.toBase58(),
      amountLamports: BigInt(Math.round(0.03 * LAMPORTS_PER_SOL)),
      nonceHex: overCapProof.nonceHex,
      proofAHex: overCapProof.proofAHex,
      proofBHex: overCapProof.proofBHex,
      proofCHex: overCapProof.proofCHex,
    });
  } catch {
    capBlocked = true;
  }
  if (!capBlocked) throw new Error('On-chain per-tx cap check failed!');
  console.log('   Over-cap withdrawal rejected on-chain as expected.');

  console.log('5. Recovering remaining 0.03 SOL via OwnerWithdraw back to relayer...');
  const recIx = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner.publicKey, isSigner: true, isWritable: false },
      { pubkey: vaultPda, isSigner: false, isWritable: false },
      { pubkey: treasuryPda, isSigner: false, isWritable: true },
      { pubkey: relayer.publicKey, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: encodeOwnerWithdrawIxData(BigInt(Math.round(0.03 * LAMPORTS_PER_SOL))),
  });
  const bh2 = await connection.getLatestBlockhash('confirmed');
  const recTx = new Transaction().add(recIx);
  recTx.recentBlockhash = bh2.blockhash;
  recTx.feePayer = relayer.publicKey;
  recTx.sign(relayer, owner);
  const recSig = await connection.sendRawTransaction(recTx.serialize());
  await connection.confirmTransaction({ signature: recSig, ...bh2 }, 'confirmed');
  console.log('   OwnerWithdraw TX:', `https://explorer.solana.com/tx/${recSig}?cluster=devnet`);
  console.log('ALL LIVE SOLANA DEVNET E2E CHECKS PASSED!');
  process.exit(0);
}

main().catch((err) => {
  console.error('Solana Devnet E2E failed:', err);
  process.exit(1);
});
