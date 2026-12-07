import '../src/bootstrap-env.js';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transaction } from '@mysten/sui/transactions';
import {
  SUI_GAS_COIN_TYPE,
  consolidateSplitGasStationSui,
  gasStationAddress,
  gasStationClient,
  gasStationKeypair,
} from '../src/gas-station/gas-station.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, '../../iwallet-protocol');

const UPGRADE_CAP_ID =
  process.env.IWALLET_UPGRADE_CAP_ID?.trim() ||
  '0xa7d0d96a3e71ffb5f46b404f3edaaa3daddb63a9431afaaaeebead1d73464ead';

async function main() {
  const capObj = await gasStationClient.getObject({
    objectId: UPGRADE_CAP_ID,
    include: { content: true, json: true },
  });
  const owner = capObj.object?.owner;
  const senderAddress =
    owner && owner.$kind === 'AddressOwner' ? owner.AddressOwner : '';
  if (!senderAddress) {
    throw new Error(`Could not resolve AddressOwner of UpgradeCap ${UPGRADE_CAP_ID}`);
  }

  console.log(`UpgradeCap:    ${UPGRADE_CAP_ID}`);
  console.log(`Cap Owner:     ${senderAddress}`);
  console.log(`Gas Sponsor:   ${gasStationAddress}`);

  await consolidateSplitGasStationSui();
  const [balRes, coinsRes] = await Promise.all([
    gasStationClient.getBalance({ owner: gasStationAddress, coinType: SUI_GAS_COIN_TYPE }),
    gasStationClient.listCoins({ owner: gasStationAddress, coinType: SUI_GAS_COIN_TYPE }),
  ]);
  const balObj = (balRes.balance || {}) as {
    balance?: string;
    coinBalance?: string;
    addressBalance?: string;
  };
  const coinMist = BigInt(balObj.coinBalance || '0');
  const addrMist = BigInt(balObj.addressBalance || '0');
  console.log(
    `Gas Sponsor SUI: total=${balObj.balance || '0'} MIST (coins=${coinMist}, addressBalance=${addrMist})`
  );

  // Build bytecode + digest using sui move build (with compatibility check via dry-run first)
  console.log(`Verifying compatible upgrade via sui client upgrade --dry-run...`);
  execSync(
    `sui client upgrade --upgrade-capability ${UPGRADE_CAP_ID} --dry-run`,
    { cwd: pkgDir, stdio: 'pipe', encoding: 'utf8' }
  );
  console.log('Dry-run compatibility check passed.');

  const buildOut = execSync(
    `sui move build --dump-bytecode-as-base64 --path ${JSON.stringify(pkgDir)}`,
    { encoding: 'utf8' }
  );
  const jsonStart = buildOut.indexOf('{');
  if (jsonStart < 0) {
    throw new Error(`Unexpected sui move build output:\n${buildOut}`);
  }
  const { modules, dependencies, digest } = JSON.parse(buildOut.slice(jsonStart)) as {
    modules: string[];
    dependencies: string[];
    digest: number[];
  };

  const currentPkgId =
    process.env.IWALLET_PACKAGE_ID?.trim() ||
    '0x26bb78becec6c563b3e4ce375bb306da4c275996adb884f705223582cbab2c3e';

  const tx = new Transaction();
  const ticket = tx.moveCall({
    target: '0x2::package::authorize_upgrade',
    arguments: [
      tx.object(UPGRADE_CAP_ID),
      tx.pure.u8(0), // COMPATIBLE upgrade policy
      tx.pure.vector('u8', digest),
    ],
  });
  const receipt = tx.upgrade({
    modules,
    dependencies,
    package: currentPkgId,
    ticket,
  });
  tx.moveCall({
    target: '0x2::package::commit_upgrade',
    arguments: [tx.object(UPGRADE_CAP_ID), receipt],
  });

  const gasBudget = 1_180_000_000n;
  tx.setSender(senderAddress);
  tx.setGasOwner(gasStationAddress);
  tx.setGasBudget(gasBudget);

  if (addrMist >= gasBudget) {
    // Use Gas Station unified Address Balance (gasPayment = []); @mysten/sui auto-populates ValidDuring
    tx.setGasPayment([]);
  } else {
    const coins = (coinsRes.objects || [])
      .filter((c) => BigInt(c.balance || '0') > 0n)
      .sort((a, b) => (BigInt(b.balance || '0') > BigInt(a.balance || '0') ? 1 : -1));
    const selected: Array<{ objectId: string; version: string; digest: string }> = [];
    let sum = 0n;
    for (const c of coins) {
      selected.push({
        objectId: String(c.objectId),
        version: String(c.version),
        digest: String(c.digest),
      });
      sum += BigInt(c.balance || '0');
      if (sum >= gasBudget) break;
    }
    if (sum < gasBudget) {
      throw new Error(
        `Insufficient Gas Station SUI: need ${gasBudget} MIST, have coins=${sum} MIST, addr=${addrMist} MIST.`
      );
    }
    tx.setGasPayment(selected);
  }

  const txBytes = await tx.build({ client: gasStationClient });
  const txBase64 = Buffer.from(txBytes).toString('base64');

  // Sign with UpgradeCap owner via official sui keytool
  const signRaw = execSync(
    `sui keytool sign --address ${senderAddress} --data ${txBase64} --json`,
    { encoding: 'utf8' }
  );
  const signJsonStart = signRaw.indexOf('{');
  const signParsed = JSON.parse(signRaw.slice(signJsonStart)) as { suiSignature?: string };
  const senderSignature = signParsed.suiSignature;
  if (!senderSignature) {
    throw new Error(`Failed to obtain sender signature from sui keytool: ${signRaw}`);
  }

  // Co-sign as Gas Sponsor
  const { signature: sponsorSignature } = await gasStationKeypair.signTransaction(txBytes);

  const signatures =
    senderAddress.toLowerCase() === gasStationAddress.toLowerCase()
      ? [sponsorSignature]
      : [senderSignature, sponsorSignature];

  console.log('Executing sponsored Move V7 upgrade on Sui Testnet...');
  const execRes = await gasStationClient.executeTransaction({
    transaction: txBytes,
    signatures,
    include: { effects: true, objectTypes: true },
  });

  if (execRes.$kind === 'FailedTransaction') {
    throw new Error(
      `Upgrade failed on-chain: ${execRes.FailedTransaction.status.error?.message || JSON.stringify(execRes.FailedTransaction)}`
    );
  }

  await gasStationClient.waitForTransaction({ result: execRes });
  const digestStr = execRes.Transaction.digest;
  let newPackageId = '';
  for (const ch of execRes.Transaction.effects.changedObjects) {
    const objType = execRes.Transaction.objectTypes[ch.objectId] || '';
    if (ch.idOperation === 'Created' && objType === 'package') {
      newPackageId = ch.objectId;
    }
  }

  console.log('\n✅ Upgraded iwallet-protocol (V7) on Sui Testnet!');
  console.log('  txDigest:       ', digestStr);
  console.log('  newPackageId:   ', newPackageId);
  console.log('  originalId:     ', process.env.IWALLET_STRUCT_PACKAGE_ID || '0x534f3baa38daa6ea4865d5f0ae33cd36d6a3a23cebb7e4b604c633112f2acd0d');
  console.log('  upgradeCapId:   ', UPGRADE_CAP_ID);
  console.log(`  suiscanUrl:      https://suiscan.xyz/testnet/tx/${digestStr}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
