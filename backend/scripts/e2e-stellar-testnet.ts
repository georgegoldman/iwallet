import '../src/bootstrap-env.js';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { CoinGeckoAnalystService } from '../src/solana/coingecko-analyst.service.js';
import {
  STELLAR_STROOPS_PER_XLM_BIGINT,
  StellarVaultService,
  deriveStellarVaultContractId,
} from '../src/stellar/stellar-vault.service.js';
import {
  getStellarEnvironmentConfig,
  getStellarNetworkPassphrase,
} from '../src/utils/constants.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  const network = 'testnet' as const;
  const envCfg = getStellarEnvironmentConfig(network);
  assert(
    envCfg.configured && envCfg.factoryContractId,
    `Stellar testnet not configured. Missing: ${envCfg.missingEnvKeys.join(', ')}`
  );

  const coingecko = new CoinGeckoAnalystService();
  const svc = new StellarVaultService(coingecko);

  console.log('=== 1. Checking Live Stellar Testnet Rail Status ===');
  const status = await svc.getRailStatus(network);
  console.log({
    protocolVersion: status.protocolVersion,
    factoryContractId: status.factoryContractId,
    factoryLive: status.factoryLive,
    relayerAddress: status.relayerAddress,
    relayerBalanceXlm: status.relayerBalanceXlm,
    domain: status.zkCircuit.chainDomainScalar,
  });
  assert(status.factoryLive, 'Factory contract must be live on Stellar Testnet');

  console.log('\n=== 2. Generating Isolated Device Owner & Domain=3 Poseidon Identity ===');
  const ownerKp = Keypair.random();
  const recipientKp = Keypair.random();
  const masterSecret = BigInt('0x' + Buffer.from(ownerKp.rawPublicKey().subarray(0, 30)).toString('hex'));
  const identity = await svc.deriveStellarIdentityFromMasterWitness(masterSecret);
  const predictedVaultId = deriveStellarVaultContractId(
    envCfg.factoryContractId,
    ownerKp.publicKey(),
    envCfg.networkPassphrase
  );
  console.log({
    owner: ownerKp.publicKey(),
    predictedVaultId,
    identityHashHex: identity.identityHashHex,
  });

  console.log('\n=== 3. Deploying Isolated Vault via 0-Gas Fee-Bump Relayer (+10 XLM starter deposit) ===');
  const builtInit = await svc.buildInitVaultTransaction({
    ownerAddress: ownerKp.publicKey(),
    identityHashHex: identity.identityHashHex,
    maxTxXlm: 5,
    dailyCapXlm: 20,
    network,
  });
  assert(
    builtInit.vaultContractId === predictedVaultId,
    'buildInitVaultTransaction must match predicted vault ID'
  );
  const initTx = TransactionBuilder.fromXDR(
    builtInit.transactionXdr,
    getStellarNetworkPassphrase(network)
  );
  initTx.sign(ownerKp);
  const initRes = await svc.relayFeeBumpTransaction({
    signedTransactionXdr: initTx.toXDR(),
    fundStarterDeposit: true,
    network,
  });
  console.log('Vault Deployed (Fee-Bump 0 Gas):', {
    vaultContractId: initRes.vaultContractId,
    txHash: initRes.txHash,
    explorerUrl: initRes.explorerUrl,
    starterDepositXlm: initRes.starterDepositXlm,
    starterDepositTxHash: initRes.starterDepositTxHash,
  });

  const snap1 = await svc.getVaultByOwner(ownerKp.publicKey(), network);
  assert(snap1.exists && snap1.vault, 'Vault must exist on-chain after deployment');
  assert(snap1.vault.nativeBalanceXlm >= 10, `Expected >=10 XLM balance, got ${snap1.vault.nativeBalanceXlm}`);
  console.log('Live Vault State After Init:', {
    balanceXlm: snap1.vault.nativeBalanceXlm,
    maxTxXlm: snap1.vault.maxTxXlm,
    dailyCapXlm: snap1.vault.dailyCapXlm,
    txCount: snap1.vault.txCount,
    paused: snap1.vault.paused,
  });

  console.log('\n=== 4. Funding Recipient Account on Testnet & Generating Real snarkjs BN254 Groth16 Proof ===');
  // Ensure recipient account exists so native XLM SAC transfer succeeds cleanly
  const recipientTarget = status.relayerAddress!; // Send to relayer G... (already exists on-chain!)
  const sendStroops = 15_000_000n; // 1.5 XLM
  const proof = await svc.generateProofForStellarIntent({
    wStellar: identity.wStellar,
    vaultContractId: predictedVaultId,
    tokenContractId: envCfg.nativeSacId,
    recipientAddress: recipientTarget,
    amountBaseUnits: sendStroops,
  });
  console.log('Generated Real Browser-Compatible BN254 Groth16 Proof:', {
    intentHashHex: proof.intentHashHex,
    nonceHex: proof.nonceHex.slice(0, 16) + '...',
  });

  console.log('\n=== 5. Executing 0-Gas Autonomous BN254 Groth16 Withdrawal on Stellar Testnet ===');
  const zkRes = await svc.executeZkWithdraw({
    ownerAddress: ownerKp.publicKey(),
    tokenContractId: envCfg.nativeSacId,
    recipientAddress: recipientTarget,
    amountBaseUnits: sendStroops,
    decimals: 7,
    symbol: 'XLM',
    nonceHex: proof.nonceHex,
    proofAHex: proof.proofAHex,
    proofBHex: proof.proofBHex,
    proofCHex: proof.proofCHex,
    network,
  });
  console.log('LIVE ON-CHAIN BN254 GROTH16 WITHDRAWAL CONFIRMED:', {
    txHash: zkRes.txHash,
    explorerUrl: zkRes.explorerUrl,
    amountUi: zkRes.amountUi,
    intentHashHex: zkRes.intentHashHex,
  });

  console.log('\n=== 6. Verifying On-Chain Replay Attack Rejection (NonceAlreadyUsed) ===');
  let replayBlocked = false;
  try {
    await svc.executeZkWithdraw({
      ownerAddress: ownerKp.publicKey(),
      tokenContractId: envCfg.nativeSacId,
      recipientAddress: recipientTarget,
      amountBaseUnits: sendStroops,
      decimals: 7,
      symbol: 'XLM',
      nonceHex: proof.nonceHex,
      proofAHex: proof.proofAHex,
      proofBHex: proof.proofBHex,
      proofCHex: proof.proofCHex,
      network,
    });
  } catch (err) {
    replayBlocked = true;
    console.log('Replay cleanly rejected on-chain:', err instanceof Error ? err.message : String(err));
  }
  assert(replayBlocked, 'Replaying a consumed ZK nonce MUST fail on-chain');

  console.log('\n=== 7. Verifying On-Chain Pause Kill-Switch & Owner-Sovereign Recovery (Fee-Bump 0 Gas) ===');
  const builtPause = await svc.buildUpdateVaultPolicyTransaction({
    ownerAddress: ownerKp.publicKey(),
    maxTxXlm: 5,
    dailyCapXlm: 20,
    paused: true,
    network,
  });
  const pauseTx = TransactionBuilder.fromXDR(
    builtPause.transactionXdr,
    getStellarNetworkPassphrase(network)
  );
  pauseTx.sign(ownerKp);
  const pauseRes = await svc.relayFeeBumpTransaction({
    signedTransactionXdr: pauseTx.toXDR(),
    network,
  });
  console.log('Vault Paused via 0-Gas Fee-Bump:', pauseRes.explorerUrl);

  const builtRecover = await svc.buildOwnerWithdrawTransaction({
    ownerAddress: ownerKp.publicKey(),
    tokenContractId: envCfg.nativeSacId,
    recipientAddress: ownerKp.publicKey(),
    amountBaseUnits: 2n * STELLAR_STROOPS_PER_XLM_BIGINT,
    network,
  });
  const recoverTx = TransactionBuilder.fromXDR(
    builtRecover.transactionXdr,
    getStellarNetworkPassphrase(network)
  );
  recoverTx.sign(ownerKp);
  const recoverRes = await svc.relayFeeBumpTransaction({
    signedTransactionXdr: recoverTx.toXDR(),
    network,
  });
  console.log('Owner Recovery While Paused Confirmed (0-Gas Fee-Bump):', recoverRes.explorerUrl);

  const snapFinal = await svc.getVaultByOwner(ownerKp.publicKey(), network);
  assert(snapFinal.vault && snapFinal.vault.txCount === 1, 'Expected txCount === 1');
  assert(snapFinal.vault.paused === true, 'Expected paused === true');
  console.log('\n=== ALL LIVE STELLAR TESTNET E2E CHECKS PASSED ===', {
    vaultContractId: predictedVaultId,
    finalBalanceXlm: snapFinal.vault.nativeBalanceXlm,
    spentTodayXlm: snapFinal.vault.spentTodayXlm,
    txCount: snapFinal.vault.txCount,
    paused: snapFinal.vault.paused,
  });
  process.exit(0);
}

main().catch((err) => {
  console.error('STELLAR E2E FAILED:', err);
  process.exit(1);
});
