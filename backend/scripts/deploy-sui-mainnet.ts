/**
 * Idempotent Sui Mainnet Deployment & SuiNS Registration Script
 *
 * Usage:
 *   # Dry-run preflight (default — zero transactions broadcast):
 *   pnpm --dir backend run deploy:sui-mainnet
 *
 *   # Live Mainnet publish + iwallet.sui registration (requires Mainnet SUI gas + 10 USDC):
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute
 *
 *   # Run a single step:
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=suins
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=iwallet
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=nft
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=prediction
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=seal
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=autopilot
 *   pnpm --dir backend run deploy:sui-mainnet -- --execute --only=memcoin
 */
import '../src/bootstrap-env.js';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { decodeSuiPrivateKey } from '@mysten/sui/cryptography';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Secp256k1Keypair } from '@mysten/sui/keypairs/secp256k1';
import { Secp256r1Keypair } from '@mysten/sui/keypairs/secp256r1';
import { Transaction, coinWithBalance } from '@mysten/sui/transactions';

const localRequire = createRequire(import.meta.url);
const { suins, SuinsTransaction, mainPackage } = localRequire('@mysten/suins') as {
  suins: () => any;
  SuinsTransaction: new (suinsClient: any, tx: Transaction) => any;
  mainPackage: any;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.resolve(__dirname, '../mainnet-deployment-manifest.json');

const MAINNET_RPC_URL =
  (process.env.SUI_MAINNET_RPC_URL || '').trim() || 'https://fullnode.mainnet.sui.io:443';
const MAINNET_USDC_TYPE =
  '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const PARENT_DOMAIN = (process.env.SUINS_PARENT_DOMAIN || 'iwallet.sui').trim().toLowerCase();

// Canonical Cetus CLMM Mainnet shared object IDs
const CETUS_MAINNET_GLOBAL_CONFIG_ID =
  '0xdaa46292632c3c4d8f31f23ea0f9b36a28ff3677e9684980e4438403a67a3d8f';
const CETUS_MAINNET_POOLS_ID =
  '0xf699e7f2276f5c9a75944b37a0c5b5d9ddfd2471bf6242483b03ab2887d198d0';

const MIN_RECOMMENDED_GAS_MIST = 500_000_000n; // 0.50 SUI
const MIN_HARD_GAS_MIST = 150_000_000n; // 0.15 SUI
const SUINS_1YR_USDC_RAW = 10_000_000n; // 10.00 USDC (6 decimals)

type StepName = 'suins' | 'iwallet' | 'nft' | 'prediction' | 'seal' | 'autopilot' | 'memcoin';
const ALL_STEPS: StepName[] = [
  'suins',
  'iwallet',
  'nft',
  'prediction',
  'seal',
  'autopilot',
  'memcoin',
];

function loadGasStationKeypair() {
  const raw = (process.env.SUI_PRIVATE_KEY_MAINNET || process.env.SUI_PRIVATE_KEY || '').trim();
  if (!raw) {
    throw new Error('SUI_PRIVATE_KEY (or SUI_PRIVATE_KEY_MAINNET) is missing from backend/.env');
  }
  const { scheme, secretKey } = decodeSuiPrivateKey(raw);
  if (scheme === 'ED25519') return Ed25519Keypair.fromSecretKey(secretKey);
  if (scheme === 'Secp256k1') return Secp256k1Keypair.fromSecretKey(secretKey);
  if (scheme === 'Secp256r1') return Secp256r1Keypair.fromSecretKey(secretKey);
  throw new Error(`Unsupported Sui key scheme: ${scheme}`);
}

function buildMovePackageBase64(relDir: string): { modules: string[]; dependencies: string[] } {
  const pkgDir = path.resolve(REPO_ROOT, relDir);
  const out = execSync(
    `sui move build --dump-bytecode-as-base64 --path ${JSON.stringify(pkgDir)}`,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const start = out.indexOf('{');
  const end = out.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error(`Unexpected sui move build output for ${relDir}`);
  }
  const parsed = JSON.parse(out.slice(start, end + 1)) as {
    modules: string[];
    dependencies: string[];
  };
  return { modules: parsed.modules, dependencies: parsed.dependencies };
}

function readManifest(): Record<string, any> {
  try {
    if (fs.existsSync(MANIFEST_PATH)) {
      return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    }
  } catch {
    // ignore corrupt manifest
  }
  return { network: 'mainnet', updatedAt: null, deployments: {} };
}

function writeManifest(manifest: Record<string, any>) {
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

async function signAndExecuteMainnet(
  client: SuiGrpcClient,
  keypair: ReturnType<typeof loadGasStationKeypair>,
  tx: Transaction,
  gasBudgetMist: bigint = 180_000_000n
) {
  const sender = keypair.toSuiAddress();
  tx.setSender(sender);
  tx.setGasOwner(sender);
  tx.setGasBudget(gasBudgetMist);

  // Check whether gas comes from Coin<SUI> objects or Sui Address Balance accumulator (protocol >= 142)
  const [coinsRes, balRes] = await Promise.all([
    client.listCoins({ owner: sender, coinType: '0x2::sui::SUI' }),
    client.getBalance({ owner: sender, coinType: '0x2::sui::SUI' }),
  ]);
  const coins = (coinsRes.objects || []).filter((c) => BigInt(c.balance || '0') > 0n);
  const totalCoinMist = coins.reduce((acc, c) => acc + BigInt(c.balance || '0'), 0n);
  const addrBalMist = BigInt(balRes.balance.addressBalance || '0');

  if (totalCoinMist >= gasBudgetMist && coins.length > 0) {
    const sorted = [...coins].sort((a, b) =>
      BigInt(b.balance || '0') > BigInt(a.balance || '0') ? 1 : -1
    );
    const picked: Array<{ objectId: string; version: string; digest: string }> = [];
    let acc = 0n;
    for (const c of sorted.slice(0, 32)) {
      picked.push({
        objectId: String(c.objectId),
        version: String(c.version),
        digest: String(c.digest),
      });
      acc += BigInt(c.balance || '0');
      if (acc >= gasBudgetMist) break;
    }
    tx.setGasPayment(picked);
  } else if (addrBalMist >= gasBudgetMist) {
    // Explicit empty gasPayment instructs Sui Mainnet to pay directly from Address Balance
    tx.setGasPayment([]);
  } else {
    throw new Error(
      `Insufficient Mainnet SUI gas pool: need ${gasBudgetMist} MIST (coins=${totalCoinMist}, addressBalance=${addrBalMist})`
    );
  }

  const builtBytes = await tx.build({ client });
  const { signature } = await keypair.signTransaction(builtBytes);
  const res = await client.executeTransaction({
    transaction: builtBytes,
    signatures: [signature],
    include: { effects: true, objectTypes: true },
  });
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Mainnet transaction failed: ${res.FailedTransaction.status.error?.message || 'Unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });
  return res.Transaction;
}

async function publishMovePackage(
  client: SuiGrpcClient,
  keypair: ReturnType<typeof loadGasStationKeypair>,
  relDir: string,
  gasBudgetMist: bigint = 200_000_000n
) {
  const { modules, dependencies } = buildMovePackageBase64(relDir);
  const tx = new Transaction();
  const [upgradeCap] = tx.publish({ modules, dependencies });
  tx.transferObjects([upgradeCap], tx.pure.address(keypair.toSuiAddress()));

  const executed = await signAndExecuteMainnet(client, keypair, tx, gasBudgetMist);
  const objectTypes = executed.objectTypes || {};
  let packageId = '';
  let upgradeCapId = '';
  const createdObjects: Array<{ objectId: string; objectType: string }> = [];

  for (const ch of executed.effects.changedObjects || []) {
    if (ch.idOperation !== 'Created') continue;
    const objType = objectTypes[ch.objectId] || '';
    createdObjects.push({ objectId: ch.objectId, objectType: objType });
    if (!objType || objType === 'package') {
      packageId = ch.objectId;
    } else if (objType.includes('::package::UpgradeCap')) {
      upgradeCapId = ch.objectId;
    }
  }
  if (!packageId) {
    throw new Error(`Published ${relDir} (digest ${executed.digest}) but failed to parse packageId.`);
  }
  return {
    digest: executed.digest,
    packageId,
    upgradeCapId,
    createdObjects,
    moduleCount: modules.length,
    dependencies,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const force = args.includes('--force');
  const onlyArg = args.find((a) => a.startsWith('--only='))?.split('=')[1]?.trim().toLowerCase();
  const selectedSteps: StepName[] =
    !onlyArg || onlyArg === 'all'
      ? ALL_STEPS
      : (onlyArg
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is StepName => ALL_STEPS.includes(s as StepName)));

  if (selectedSteps.length === 0) {
    throw new Error(`Invalid --only value. Choose from: all, ${ALL_STEPS.join(', ')}`);
  }

  const keypair = loadGasStationKeypair();
  const gasStationAddress = keypair.toSuiAddress();
  const client = new SuiGrpcClient({ network: 'mainnet', baseUrl: MAINNET_RPC_URL });
  const suinsClient = (client as any).$extend(suins());

  console.log(`\n══════════════════════════════════════════════════════════════`);
  console.log(`  iWallet Sui Mainnet Deployer (${execute ? 'LIVE EXECUTION' : 'DRY-RUN PREFLIGHT'})`);
  console.log(`══════════════════════════════════════════════════════════════`);
  console.log(`  Gas Station Address : ${gasStationAddress}`);
  console.log(`  Mainnet RPC         : ${MAINNET_RPC_URL}`);
  console.log(`  Parent SuiNS Domain : ${PARENT_DOMAIN}`);
  console.log(`  Steps Selected      : ${selectedSteps.join(', ')}`);

  // 1. Check live Mainnet SUI & USDC balances
  const [suiBalRes, usdcBalRes, suinsRecord] = await Promise.all([
    client.getBalance({ owner: gasStationAddress, coinType: '0x2::sui::SUI' }),
    client.getBalance({ owner: gasStationAddress, coinType: MAINNET_USDC_TYPE }),
    suinsClient.suins.getNameRecord(PARENT_DOMAIN).catch(() => null),
  ]);

  const suiTotalMist = BigInt(suiBalRes.balance.balance || '0');
  const suiCoinMist = BigInt(suiBalRes.balance.coinBalance || '0');
  const suiAddrMist = BigInt(suiBalRes.balance.addressBalance || '0');
  const usdcTotalRaw = BigInt(usdcBalRes.balance.balance || '0');
  const usdcCoinRaw = BigInt(usdcBalRes.balance.coinBalance || '0');
  const usdcAddrRaw = BigInt(usdcBalRes.balance.addressBalance || '0');

  console.log(
    `\n  Mainnet SUI Balance  : ${(Number(suiTotalMist) / 1e9).toFixed(4)} SUI ` +
      `(coin=${(Number(suiCoinMist) / 1e9).toFixed(4)}, addrBal=${(Number(suiAddrMist) / 1e9).toFixed(4)})`
  );
  console.log(
    `  Mainnet USDC Balance : ${(Number(usdcTotalRaw) / 1e6).toFixed(2)} USDC ` +
      `(coin=${(Number(usdcCoinRaw) / 1e6).toFixed(2)}, addrBal=${(Number(usdcAddrRaw) / 1e6).toFixed(2)})`
  );

  if (suinsRecord?.nftId) {
    console.log(
      `  SuiNS "${PARENT_DOMAIN}" : REGISTERED (nftId=${suinsRecord.nftId}, target=${suinsRecord.targetAddress || 'none'})`
    );
  } else {
    console.log(
      `  SuiNS "${PARENT_DOMAIN}" : AVAILABLE (10.00 USDC / 1 year on Sui Mainnet)`
    );
  }

  // 2. Verify Sui CLI environment + Move package bytecode builds
  const activeSuiEnv = execSync('sui client active-env', { encoding: 'utf8' }).trim();
  console.log(`  Sui CLI Active Env   : ${activeSuiEnv}`);
  if (activeSuiEnv !== 'mainnet') {
    throw new Error(
      `Sui CLI active env is "${activeSuiEnv}" — run \`sui client switch --env mainnet\` before Mainnet build/publish so Cetus dependencies resolve to Mainnet!`
    );
  }

  const pkgMap: Array<{ step: StepName; dir: string }> = [
    { step: 'iwallet', dir: 'iwallet-protocol' },
    { step: 'nft', dir: 'nft-protocol' },
    { step: 'prediction', dir: 'prediction-protocol' },
    { step: 'seal', dir: 'seal_policy' },
    { step: 'autopilot', dir: 'autopilot-protocol' },
    { step: 'memcoin', dir: 'memcoin-protocol' },
  ];

  console.log('\n  Checking Move package builds for Sui Mainnet...');
  for (const item of pkgMap) {
    if (!selectedSteps.includes(item.step)) continue;
    const built = buildMovePackageBase64(item.dir);
    console.log(
      `    ✓ ${item.dir.padEnd(20)} (${built.modules.length} module${built.modules.length === 1 ? '' : 's'}, ${built.dependencies.length} deps)`
    );
  }

  // 3. Preflight readiness summary
  const needsSuins = selectedSteps.includes('suins') && !suinsRecord?.nftId;
  const blockers: string[] = [];
  if (suiTotalMist < MIN_HARD_GAS_MIST) {
    blockers.push(
      `Insufficient Mainnet SUI gas on ${gasStationAddress}: have ${(Number(suiTotalMist) / 1e9).toFixed(4)} SUI, need at least 0.50 SUI recommended (0.15 SUI minimum).`
    );
  }
  if (needsSuins && usdcTotalRaw < SUINS_1YR_USDC_RAW) {
    blockers.push(
      `Insufficient Mainnet USDC for ${PARENT_DOMAIN}: have ${(Number(usdcTotalRaw) / 1e6).toFixed(2)} USDC, need 10.00 USDC.`
    );
  }

  if (!execute) {
    console.log('\n  Dry-run complete (zero transactions sent).');
    if (blockers.length > 0) {
      console.log('  Blockers before --execute:');
      for (const b of blockers) console.log(`    - ${b}`);
    } else if (suiTotalMist < MIN_RECOMMENDED_GAS_MIST) {
      console.log(
        `  Warning: SUI gas (${(Number(suiTotalMist) / 1e9).toFixed(4)} SUI) is below recommended 0.50 SUI buffer.`
      );
    } else {
      console.log('  ✅ All Mainnet preflight checks passed! Ready for `--execute`.');
    }
    return;
  }

  if (blockers.length > 0) {
    throw new Error(`Cannot execute Mainnet deploy:\n  - ${blockers.join('\n  - ')}`);
  }

  const manifest = readManifest();
  manifest.gasStationAddress = gasStationAddress;
  manifest.deployments = manifest.deployments || {};

  // Step 1: Register iwallet.sui on Mainnet using 10.00 USDC
  if (selectedSteps.includes('suins')) {
    if (suinsRecord?.nftId && !force) {
      console.log(`\n[suins] "${PARENT_DOMAIN}" already registered: ${suinsRecord.nftId}`);
      manifest.deployments.suins = {
        parentDomain: PARENT_DOMAIN,
        parentNftId: suinsRecord.nftId,
        targetAddress: suinsRecord.targetAddress || gasStationAddress,
      };
      writeManifest(manifest);
    } else {
      console.log(`\n[suins] Registering "${PARENT_DOMAIN}" on Sui Mainnet with 10.00 USDC...`);
      const tx = new Transaction();
      const suinsTx = new SuinsTransaction(suinsClient.suins, tx);
      const usdcConfig = mainPackage.mainnet.coins.USDC;
      const usdcCoin = tx.add(
        coinWithBalance({
          type: MAINNET_USDC_TYPE,
          balance: SUINS_1YR_USDC_RAW,
        })
      );
      const nft = suinsTx.register({
        domain: PARENT_DOMAIN,
        years: 1,
        coinConfig: usdcConfig,
        coin: usdcCoin,
      });
      suinsTx.setTargetAddress({
        nft,
        address: gasStationAddress,
        isSubname: false,
      });
      tx.transferObjects([nft, usdcCoin], tx.pure.address(gasStationAddress));

      const executed = await signAndExecuteMainnet(client, keypair, tx, 120_000_000n);
      const verified = await suinsClient.suins.getNameRecord(PARENT_DOMAIN).catch(() => null);
      const nftId =
        verified?.nftId ||
        executed.effects.changedObjects.find(
          (ch) =>
            ch.idOperation === 'Created' &&
            String(executed.objectTypes?.[ch.objectId] || '')
              .toLowerCase()
              .includes('suinsregistration')
        )?.objectId ||
        '';
      manifest.deployments.suins = {
        parentDomain: PARENT_DOMAIN,
        parentNftId: nftId,
        digest: executed.digest,
      };
      writeManifest(manifest);
      console.log(`  ✅ Registered ${PARENT_DOMAIN}! nftId=${nftId} tx=https://suiscan.xyz/mainnet/tx/${executed.digest}`);
    }
  }

  // Step 2: Publish iwallet-protocol (`iwallet::vault`)
  if (selectedSteps.includes('iwallet')) {
    if (manifest.deployments.iwallet?.packageId && !force) {
      console.log(`\n[iwallet] Already in manifest: ${manifest.deployments.iwallet.packageId}`);
    } else {
      console.log('\n[iwallet] Publishing iwallet-protocol (`iwallet::vault`) to Sui Mainnet...');
      const res = await publishMovePackage(client, keypair, 'iwallet-protocol', 1_500_000_000n);
      manifest.deployments.iwallet = {
        packageId: res.packageId,
        structPackageId: res.packageId,
        upgradeCapId: res.upgradeCapId,
        vaultAbi: 'vault',
        digest: res.digest,
      };
      writeManifest(manifest);
      console.log(`  ✅ iwallet-protocol: ${res.packageId} (tx: https://suiscan.xyz/mainnet/tx/${res.digest})`);
    }
  }

  // Step 3: Publish nft-protocol + Display V2 (0xd) + royalty_rule
  if (selectedSteps.includes('nft')) {
    if (manifest.deployments.nft?.packageId && !force) {
      console.log(`\n[nft] Already in manifest: ${manifest.deployments.nft.packageId}`);
    } else {
      console.log('\n[nft] Publishing nft-protocol to Sui Mainnet...');
      const res = await publishMovePackage(client, keypair, 'nft-protocol', 1_500_000_000n);
      const policyId =
        res.createdObjects.find((o) => o.objectType.includes('::transfer_policy::TransferPolicy<'))
          ?.objectId || '';
      const policyCapId =
        res.createdObjects.find((o) => o.objectType.includes('::transfer_policy::TransferPolicyCap<'))
          ?.objectId || '';
      const publisherId =
        res.createdObjects.find((o) => o.objectType.includes('::package::Publisher'))?.objectId ||
        '';

      let displayDigest = '';
      if (publisherId) {
        console.log('  -> Registering Display V2 (0xd) via collection::setup_display_v2...');
        const dispTx = new Transaction();
        dispTx.moveCall({
          target: `${res.packageId}::collection::setup_display_v2`,
          arguments: [dispTx.object('0xd'), dispTx.object(publisherId)],
        });
        const dispExec = await signAndExecuteMainnet(client, keypair, dispTx, 60_000_000n);
        displayDigest = dispExec.digest;
      }

      let royaltyDigest = '';
      if (policyId && policyCapId) {
        console.log('  -> Attaching royalty_rule to TransferPolicy<IWalletNft>...');
        const royTx = new Transaction();
        royTx.moveCall({
          target: `${res.packageId}::royalty_rule::add`,
          arguments: [royTx.object(policyId), royTx.object(policyCapId)],
        });
        const royExec = await signAndExecuteMainnet(client, keypair, royTx, 60_000_000n);
        royaltyDigest = royExec.digest;
      }

      manifest.deployments.nft = {
        packageId: res.packageId,
        transferPolicyId: policyId,
        transferPolicyCapId: policyCapId,
        publisherId,
        upgradeCapId: res.upgradeCapId,
        digest: res.digest,
        displayDigest,
        royaltyDigest,
      };
      writeManifest(manifest);
      console.log(`  ✅ nft-protocol: ${res.packageId} (policy=${policyId})`);
    }
  }

  // Step 4: Publish prediction-protocol
  if (selectedSteps.includes('prediction')) {
    if (manifest.deployments.prediction?.packageId && !force) {
      console.log(`\n[prediction] Already in manifest: ${manifest.deployments.prediction.packageId}`);
    } else {
      console.log('\n[prediction] Publishing prediction-protocol to Sui Mainnet...');
      const res = await publishMovePackage(client, keypair, 'prediction-protocol', 1_500_000_000n);
      manifest.deployments.prediction = {
        packageId: res.packageId,
        upgradeCapId: res.upgradeCapId,
        digest: res.digest,
      };
      writeManifest(manifest);
      console.log(`  ✅ prediction-protocol: ${res.packageId} (tx: https://suiscan.xyz/mainnet/tx/${res.digest})`);
    }
  }

  // Step 5: Publish seal_policy + create shared VaultPolicy for Gas Station
  if (selectedSteps.includes('seal')) {
    if (manifest.deployments.seal?.packageId && !force) {
      console.log(`\n[seal] Already in manifest: ${manifest.deployments.seal.packageId}`);
    } else {
      console.log('\n[seal] Publishing seal_policy to Sui Mainnet...');
      const res = await publishMovePackage(client, keypair, 'seal_policy', 1_500_000_000n);
      console.log('  -> Creating shared zk_vault::VaultPolicy approved for Gas Station...');
      const polTx = new Transaction();
      polTx.moveCall({
        target: `${res.packageId}::zk_vault::create_entry`,
        arguments: [polTx.pure.vector('address', [gasStationAddress])],
      });
      const polExec = await signAndExecuteMainnet(client, keypair, polTx, 50_000_000n);
      const policyObjectId =
        polExec.effects.changedObjects.find(
          (ch) =>
            ch.idOperation === 'Created' &&
            String(polExec.objectTypes?.[ch.objectId] || '').includes('::zk_vault::VaultPolicy')
        )?.objectId || '';
      manifest.deployments.seal = {
        packageId: res.packageId,
        policyObjectId,
        upgradeCapId: res.upgradeCapId,
        digest: res.digest,
        policyDigest: polExec.digest,
      };
      writeManifest(manifest);
      console.log(`  ✅ seal_policy: ${res.packageId} (policyObjectId=${policyObjectId})`);
    }
  }

  // Step 6: Publish autopilot-protocol
  if (selectedSteps.includes('autopilot')) {
    if (manifest.deployments.autopilot?.packageId && !force) {
      console.log(`\n[autopilot] Already in manifest: ${manifest.deployments.autopilot.packageId}`);
    } else {
      console.log('\n[autopilot] Publishing autopilot-protocol to Sui Mainnet...');
      const res = await publishMovePackage(client, keypair, 'autopilot-protocol', 1_500_000_000n);
      manifest.deployments.autopilot = {
        packageId: res.packageId,
        upgradeCapId: res.upgradeCapId,
        digest: res.digest,
      };
      writeManifest(manifest);
      console.log(`  ✅ autopilot-protocol: ${res.packageId} (tx: https://suiscan.xyz/mainnet/tx/${res.digest})`);
    }
  }

  // Step 7: Publish memcoin-protocol (pinned to Cetus Mainnet CLMM)
  if (selectedSteps.includes('memcoin')) {
    if (manifest.deployments.memcoin?.packageId && !force) {
      console.log(`\n[memcoin] Already in manifest: ${manifest.deployments.memcoin.packageId}`);
    } else {
      console.log('\n[memcoin] Publishing memcoin-protocol (Cetus Mainnet) to Sui Mainnet...');
      const res = await publishMovePackage(client, keypair, 'memcoin-protocol', 1_500_000_000n);
      manifest.deployments.memcoin = {
        packageId: res.packageId,
        cetusGlobalConfigId: CETUS_MAINNET_GLOBAL_CONFIG_ID,
        cetusPoolsId: CETUS_MAINNET_POOLS_ID,
        upgradeCapId: res.upgradeCapId,
        digest: res.digest,
      };
      writeManifest(manifest);
      console.log(`  ✅ memcoin-protocol: ${res.packageId} (tx: https://suiscan.xyz/mainnet/tx/${res.digest})`);
    }
  }

  // Print exact env block ready for backend/.env, Railway, and Vercel
  const d = manifest.deployments;
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log('  ✅ MAINNET DEPLOYMENT COMPLETE — ENV VARS');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`SUI_NETWORK=mainnet`);
  console.log(`IWALLET_VAULT_ABI_MAINNET=vault`);
  if (d.iwallet?.packageId) {
    console.log(`IWALLET_PACKAGE_ID_MAINNET=${d.iwallet.packageId}`);
    console.log(`IWALLET_STRUCT_PACKAGE_ID_MAINNET=${d.iwallet.packageId}`);
  }
  if (d.suins?.parentNftId) {
    console.log(`SUINS_PARENT_DOMAIN_MAINNET=${PARENT_DOMAIN}`);
    console.log(`SUINS_PARENT_NFT_ID_MAINNET=${d.suins.parentNftId}`);
  }
  if (d.nft?.packageId) {
    console.log(`NFT_PROTOCOL_PACKAGE_ID_MAINNET=${d.nft.packageId}`);
    console.log(`NFT_TRANSFER_POLICY_ID_MAINNET=${d.nft.transferPolicyId}`);
    console.log(`NFT_TRANSFER_POLICY_CAP_ID_MAINNET=${d.nft.transferPolicyCapId}`);
  }
  if (d.prediction?.packageId) {
    console.log(`PREDICTION_PROTOCOL_PACKAGE_ID_MAINNET=${d.prediction.packageId}`);
  }
  if (d.seal?.packageId) {
    console.log(`SEAL_POLICY_PACKAGE_ID_MAINNET=${d.seal.packageId}`);
    console.log(`SEAL_POLICY_OBJECT_ID_MAINNET=${d.seal.policyObjectId}`);
  }
  if (d.autopilot?.packageId) {
    console.log(`AUTOPILOT_PROTOCOL_PACKAGE_ID_MAINNET=${d.autopilot.packageId}`);
  }
  if (d.memcoin?.packageId) {
    console.log(`LAUNCHPAD_PACKAGE_ID_MAINNET=${d.memcoin.packageId}`);
    console.log(`CETUS_GLOBAL_CONFIG_ID_MAINNET=${CETUS_MAINNET_GLOBAL_CONFIG_ID}`);
    console.log(`CETUS_POOLS_ID_MAINNET=${CETUS_MAINNET_POOLS_ID}`);
  }
  console.log(`\nManifest written to: ${MANIFEST_PATH}`);
}

await main().catch((err) => {
  console.error('\n❌ deploy:sui-mainnet failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
