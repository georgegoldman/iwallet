import { discoverOwnedIdentities, listIdentities } from "./src/lib/sui-client.ts";


async function main() {
  const owner = "0xa35de887586ac1a9e644bc8f1b24a0d54c6eea66b8feef8bfd94297adde8d479"; // the owner from user's snippet
  console.log("Discovering for owner:", owner);
  const ids = await discoverOwnedIdentities(owner);
  console.log("Discovered IDs:", ids);

  if (ids.length > 0) {
    const wallets = await listIdentities(ids);
    console.log("Wallets found:", JSON.stringify(wallets, null, 2));
  } else {
    console.log("No IDs discovered.");
  }
}

main().catch(console.error);
