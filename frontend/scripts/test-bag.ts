import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from "@mysten/sui/jsonRpc";

const client = new SuiJsonRpcClient({
  url: getJsonRpcFullnodeUrl("testnet"),
  network: "testnet",
});

async function main() {
  const objectId = "0x99df684b2d653d0b21287a423ba414541312d42e926a6303f95494ee990dac29";
  const res = await client.getObject({
    id: objectId,
    options: { showContent: true },
  });
  console.log(JSON.stringify(res, null, 2));
}

main().catch(console.error);
