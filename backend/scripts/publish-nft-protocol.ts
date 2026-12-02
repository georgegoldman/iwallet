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
const pkgDir = path.resolve(__dirname, '../../nft-protocol');

async function main() {
  console.log(`Building Move package at ${pkgDir}...`);
  const buildOut = execSync(
    `sui move build --dump-bytecode-as-base64 --path ${JSON.stringify(pkgDir)}`,
    { encoding: 'utf8' }
  );
  // Extract JSON line (sui move build may print dependency info before the JSON payload)
  const jsonStart = buildOut.indexOf('{');
  if (jsonStart < 0) {
    throw new Error(`Unexpected sui move build output:\n${buildOut}`);
  }
  const { modules, dependencies } = JSON.parse(buildOut.slice(jsonStart)) as {
    modules: string[];
    dependencies: string[];
  };

  console.log(
    `Publishing nft_protocol (${modules.length} modules) from Gas Station ${gasStationAddress}...`
  );
  const pubTx = new Transaction();
  const [upgradeCap] = pubTx.publish({ modules, dependencies });
  pubTx.transferObjects([upgradeCap], pubTx.pure.address(gasStationAddress));

  const pubRes = await sponsorAndSignTransaction(pubTx, {
    include: { effects: true, objectTypes: true },
    gasBudgetMist: 250_000_000n,
  });
  if (pubRes.$kind === 'FailedTransaction') {
    throw new Error(`Publish failed: ${pubRes.FailedTransaction.status.error?.message}`);
  }
  await gasStationClient.waitForTransaction({ result: pubRes });

  const publishDigest = pubRes.Transaction.digest;
  let packageId = '';
  let policyId = '';
  let policyCapId = '';
  let publisherId = '';
  let upgradeCapId = '';

  for (const ch of pubRes.Transaction.effects.changedObjects) {
    const objType = pubRes.Transaction.objectTypes[ch.objectId] || '';
    if (ch.idOperation === 'Created') {
      if (objType === 'package') {
        packageId = ch.objectId;
      } else if (objType.includes('::transfer_policy::TransferPolicy<')) {
        policyId = ch.objectId;
      } else if (objType.includes('::transfer_policy::TransferPolicyCap<')) {
        policyCapId = ch.objectId;
      } else if (objType.includes('::package::Publisher')) {
        publisherId = ch.objectId;
      } else if (objType.includes('::package::UpgradeCap')) {
        upgradeCapId = ch.objectId;
      }
    }
  }

  if (!packageId || !policyId || !policyCapId || !publisherId) {
    throw new Error(
      `Missing expected created objects: packageId=${packageId}, policyId=${policyId}, policyCapId=${policyCapId}, publisherId=${publisherId}`
    );
  }

  console.log('Published nft_protocol on Sui Testnet:');
  console.log('  publishDigest: ', publishDigest);
  console.log('  packageId:     ', packageId);
  console.log('  policyId:      ', policyId);
  console.log('  policyCapId:   ', policyCapId);
  console.log('  publisherId:   ', publisherId);
  console.log('  upgradeCapId:  ', upgradeCapId);

  console.log('Bootstrapping Display V2 (0xd) + royalty_rule + kiosk_lock_rule...');
  const bootTx = new Transaction();
  bootTx.moveCall({
    target: `${packageId}::collection::setup_display_v2`,
    arguments: [bootTx.object('0xd'), bootTx.object(publisherId)],
  });
  bootTx.moveCall({
    target: `${packageId}::royalty_rule::add`,
    arguments: [bootTx.object(policyId), bootTx.object(policyCapId)],
  });
  bootTx.moveCall({
    target: `${packageId}::kiosk_lock_rule::add`,
    arguments: [bootTx.object(policyId), bootTx.object(policyCapId)],
  });

  const bootRes = await sponsorAndSignTransaction(bootTx, {
    include: { effects: true, objectTypes: true },
    gasBudgetMist: 40_000_000n,
  });
  if (bootRes.$kind === 'FailedTransaction') {
    throw new Error(`Bootstrap failed: ${bootRes.FailedTransaction.status.error?.message}`);
  }
  await gasStationClient.waitForTransaction({ result: bootRes });

  await Promise.all([
    saveProtocolObjectId(
      'nft_protocol_package_id',
      packageId,
      'Published nft_protocol Move Package ID (collection, royalty_rule, kiosk_lock_rule) on Sui Testnet'
    ),
    saveProtocolObjectId(
      'nft_transfer_policy_id',
      policyId,
      'Shared TransferPolicy<IWalletNft> on Sui Testnet'
    ),
    saveProtocolObjectId(
      'nft_transfer_policy_cap_id',
      policyCapId,
      'TransferPolicyCap<IWalletNft> on Sui Testnet'
    ),
  ]);

  console.log('Bootstrap complete & saved to Supabase protocol_objects! digest:', bootRes.Transaction.digest);
  console.log(
    JSON.stringify(
      {
        NFT_PROTOCOL_PACKAGE_ID: packageId,
        NFT_TRANSFER_POLICY_ID: policyId,
        NFT_TRANSFER_POLICY_CAP_ID: policyCapId,
        NFT_PUBLISHER_ID: publisherId,
        NFT_UPGRADE_CAP_ID: upgradeCapId,
        publishDigest,
        bootstrapDigest: bootRes.Transaction.digest,
      },
      null,
      2
    )
  );
}

await main();
