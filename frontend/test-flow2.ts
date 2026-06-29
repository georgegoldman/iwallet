import { getIdentity, listIdentities, discoverOwnedIdentities } from "./src/lib/sui-client.ts";
import { IWALLET_PACKAGE_ID } from "./src/lib/sui-config.ts";

async function main() {
  console.log("IWALLET_PACKAGE_ID in config:", IWALLET_PACKAGE_ID);
  
  const id = "0xa27d7eeca844fb52bc0887a2282b1613935dcf7b97aa6e280bef16cc191ae8bc";
  const identity = await getIdentity(id);
  console.log("getIdentity for", id, "returned:", JSON.stringify(identity, null, 2));
  
  const owner = "0xa35de887586ac1a9e644bc8f1b24a0d54c6eea66b8feef8bfd94297adde8d479";
  const ids = await discoverOwnedIdentities(owner);
  console.log("discoverOwnedIdentities:", ids);
  
  if (ids.length > 0) {
    const list = await listIdentities(ids);
    console.log("listIdentities:", JSON.stringify(list, null, 2));
  }
}

main().catch(console.error);
