import "dotenv/config";
import { Transaction } from "@mysten/sui/transactions";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from "@mysten/sui/jsonRpc";

const PACKAGE_ID =
  "0xd8f90f8291549baf4821bc7fc3fd49825e41a676fa8fdbe3927fc31c6e2e7666";
const IDENTITY_ID =
  "0xf18e37b4d7c9fba134a3e0858c9a75833ba19ead2dd9c42072163677642eb8fe";
const REGISTRY_ID =
  "0x0a18dcba6969f5919000ed3865f2d3ab973ea5090b01c2a72aafa502b0a9fb21";
const UPGRADE_CAP =
  "0x68f6fbdb0485af4ec1c0fe82688e49beb26cb5404f550f06586993b0dae4dd65";

// replace with actual initialSharedVersion from: sui client object <REGISTRY_ID> --json
const REGISTRY_INITIAL_SHARED_VERSION = 1;

const keypair = Ed25519Keypair.fromSecretKey(process.env.pk as string);
const client = new SuiJsonRpcClient({
  url: getJsonRpcFullnodeUrl("testnet"),
  network: "testnet",
});
const tx = new Transaction();

const identityObj = tx.object(IDENTITY_ID);
const identityVec = tx.makeMoveVec({
  type: `${PACKAGE_ID}::prototype::IIdentity<0x2::sui::SUI>`,
  elements: [identityObj],
});

tx.moveCall({
  target: `${PACKAGE_ID}::prototype::migrate_identity`,
  typeArguments: ["0x2::sui::SUI"],
  arguments: [identityVec, tx.object(REGISTRY_ID), tx.object(UPGRADE_CAP)],
});

const result = await client.signAndExecuteTransaction({
  transaction: tx,
  signer: keypair,
  options: {
    showEffects: true,
    showObjectChanges: true,
  },
});

console.log(JSON.stringify(result, null, 2));
