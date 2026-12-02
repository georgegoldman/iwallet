import '../src/bootstrap-env.js';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transaction } from '@mysten/sui/transactions';
import {
  gasStationAddress,
  gasStationClient,
  sponsorAndSignTransaction,
} from '../src/gas-station/gas-station.service.js';
import { saveProtocolObjectId } from '../src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, '../../prediction-protocol');

async function main() {
  console.log(`⚙️ Building prediction-protocol Move 2024 package at ${pkgDir}...`);
  const buildOutput = execSync(`sui move build --dump-bytecode-as-base64 --path "${pkgDir}"`, {
    encoding: 'utf8',
  });
  const startIdx = buildOutput.indexOf('{');
  const endIdx = buildOutput.lastIndexOf('}');
  const { modules, dependencies } = JSON.parse(buildOutput.slice(startIdx, endIdx + 1));

  console.log(`🚀 Publishing prediction-protocol (${modules.length} modules) from Gas Station ${gasStationAddress}...`);
  const tx = new Transaction();
  const [upgradeCap] = tx.publish({ modules, dependencies });
  tx.transferObjects([upgradeCap], tx.pure.address(gasStationAddress));

  const res = await sponsorAndSignTransaction(tx, {
    include: { effects: true, objectTypes: true },
    gasBudgetMist: 150_000_000n,
  });
  if (res.$kind === 'FailedTransaction') {
    throw new Error(`Publish failed: ${res.FailedTransaction.status.error?.message}`);
  }
  await gasStationClient.waitForTransaction({ result: res });

  const publishedPkg = res.Transaction.effects.changedObjects.find(
    (ch) =>
      ch.idOperation === 'Created' &&
      (!res.Transaction.objectTypes[ch.objectId] || res.Transaction.objectTypes[ch.objectId] === 'package')
  );
  if (!publishedPkg) {
    throw new Error('Publish succeeded but packageId was not found.');
  }

  await saveProtocolObjectId('prediction_protocol_package_id', publishedPkg.objectId).catch(() => {});
  console.log(`\n✅ Published prediction_protocol!`);
  console.log(`   PREDICTION_PROTOCOL_PACKAGE_ID=${publishedPkg.objectId}`);
  console.log(`   Digest: https://suiscan.xyz/testnet/tx/${res.Transaction.digest}`);
}

await main().catch((err) => {
  console.error('❌ publish:prediction-protocol failed:', err);
  process.exit(1);
});
