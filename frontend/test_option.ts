import { bcs } from "@mysten/sui/bcs";
import { Transaction } from "@mysten/sui/transactions";

const tx = new Transaction();
tx.moveCall({
  target: `0x123::my_module::my_func`,
  arguments: [
    tx.pure(bcs.option(bcs.u64()).serialize(123)),
    tx.pure.vector("u64", [123])
  ]
});
console.log(tx.serialize());
