import { SuiJsonRpcClient, getJsonRpcFullnodeUrl } from "@mysten/sui/jsonRpc";

const client = new SuiJsonRpcClient({
  url: getJsonRpcFullnodeUrl("testnet"),
  network: "testnet",
});

async function main() {
  const bagId = "0xe4f84112e5b9be0486027673bc071e13c97c9d61d1356b9e399c26dbd3436421";
  const res = await client.getDynamicFields({
    parentId: bagId,
  });
  console.log(JSON.stringify(res, null, 2));

  if (res.data.length > 0) {
    const df = await client.getDynamicFieldObject({
      parentId: bagId,
      name: res.data[0].name,
    });
    console.log(JSON.stringify(df, null, 2));
  }
}

main().catch(console.error);
