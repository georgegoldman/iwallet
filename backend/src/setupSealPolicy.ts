import 'dotenv/config';
import { Transaction } from '@mysten/sui/transactions';
import { client, agentKeypair, agentAddress } from './index.js';

/**
 * Creates the shared Seal `VaultPolicy` (see ../seal_policy) that gates decryption of iWallet ZK
 * credentials. The relayer (SUI_PRIVATE_KEY address) is admin and approved.
 *
 * Prereq: publish ../seal_policy and set SEAL_POLICY_PACKAGE_ID in .env.
 * Usage:  pnpm seal:policy   -> prints SEAL_POLICY_OBJECT_ID to put in .env
 */
const packageId = (process.env.SEAL_POLICY_PACKAGE_ID || '').trim();
if (!packageId) throw new Error('Set SEAL_POLICY_PACKAGE_ID in .env first (publish seal_policy/)');

const tx = new Transaction();
tx.moveCall({
  target: `${packageId}::zk_vault::create_entry`,
  arguments: [tx.pure.vector('address', [agentAddress])],
});

const res = await client.signAndExecuteTransaction({
  signer: agentKeypair,
  transaction: tx,
  include: { effects: true, objectTypes: true },
});
if (res.$kind === 'FailedTransaction') {
  throw new Error(`create_entry failed: ${res.FailedTransaction.status.error?.message}`);
}
await client.waitForTransaction({ result: res });

const types = res.Transaction.objectTypes || {};
const created = res.Transaction.effects.changedObjects.find(
  (c) => c.idOperation === 'Created' && types[c.objectId]?.includes('::zk_vault::VaultPolicy')
);
if (!created) throw new Error('VaultPolicy object not found in effects');
console.log(`Digest: ${res.Transaction.digest}`);
console.log(`SEAL_POLICY_OBJECT_ID=${created.objectId}`);
