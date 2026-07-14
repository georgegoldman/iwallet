import { Transaction } from "@mysten/sui/transactions";
import { jsonClient } from "../lib/sui_client.ts";
import type { SuiTransactionBlockResponse } from "@mysten/sui/jsonRpc";

export class SuiService {
  tx: Transaction;
  constructor() {
    this.tx = new Transaction();
  }
  async getTxData(txDigest: string): Promise<SuiTransactionBlockResponse> {
    try {
      const result = await jsonClient.getTransactionBlock({ digest: txDigest });
      return result;
    } catch (err) {
      throw new Error("Failed to get transaction block: " + err);
    }
  }
}
