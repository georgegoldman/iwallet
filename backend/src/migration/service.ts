import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { getDb } from "../lib/db.ts";
import { Transaction } from "@mysten/sui/transactions";
import {
  PACKAGE_ID,
  REGISTRY_ID,
  UPGRADE_CAP,
} from "../utils/platform_constant.ts";
import { jsonClient } from "../lib/sui_client.ts";
import type { Db } from "mongodb";
import { SuiService } from "../sui/service.ts";

export interface MigrationResult {
  oldObjectId: string;
  newObjectId: string;
  txDigest: string;
  success: boolean;
}

const suiService = new SuiService();

export class MigrationService {
  private keypair = Ed25519Keypair.fromSecretKey(process.env.PK || "");

  _db(): Db {
    return getDb();
  }

  async migrateIdentity(
    iWalletId: string,
    coinType: string,
  ): Promise<MigrationResult> {
    const identity = await this._db().collection("witnesses").findOne({
      objectId: iWalletId,
    });

    if (!identity) {
      throw new Error("Identity not found");
    }
    if (identity.isMigrated) {
      throw new Error(`Identity ${iWalletId} already migrated`);
    }

    const tx = new Transaction();
    const identityObj = tx.object(identity.objectId);
    const LEGACY_PACKAGE_ID = "0x99df684b2d653d0b21287a423ba414541312d42e926a6303f95494ee990dac29";
    const identityVec = tx.makeMoveVec({
      type: `${LEGACY_PACKAGE_ID}::prototype::IIdentity<${coinType}>`,
      elements: [identityObj],
    });

    tx.moveCall({
      target: `${PACKAGE_ID}::prototype::migrate_identity`,
      typeArguments: [coinType],
      arguments: [identityVec, tx.object(REGISTRY_ID), tx.object(UPGRADE_CAP)],
    });

    const result = await jsonClient.signAndExecuteTransaction({
      transaction: tx,
      signer: this.keypair,
      options: {
        showEffects: true,
        showObjectChanges: true,
      },
    });

    const newObjectId = this.extractNewIdentityV2Id(result.objectChanges || []);
    if (!newObjectId) {
      throw new Error(
        "Migration succeeded but could not find new IIdentityV2 object ID in tx effects",
      );
    }

    await this._db()
      .collection("witnesses")
      .updateOne(
        { objectId: iWalletId },
        {
          $set: {
            isMigrated: true,
            v2ObjectId: newObjectId,
            txDigest: result.digest,
            migratedAt: new Date(),
          },
        },
      );
    return {
      oldObjectId: iWalletId,
      newObjectId,
      txDigest: result.digest,
      success: true,
    };
  }

  async batchMigrate(
    identityIds: string[],
    coinType?: string,
  ): Promise<MigrationResult[]> {
    const results: MigrationResult[] = [];
    for (const id of identityIds) {
      try {
        const result = await this.migrateIdentity(id, coinType ?? "");
        results.push(result);
      } catch (err) {
        results.push({
          oldObjectId: id,
          newObjectId: "",
          txDigest: "",
          success: false,
        });
        console.log(`Failed to migrate ${id}:`, err);
      }
    }
    return results;
  }

  async verifyMigration(identityId: string): Promise<boolean> {
    const identity = await this._db()
      .collection("witnesses")
      .findOne({ objectId: identityId });
    return identity?.isMigrated ?? false;
  }

  async offChainMigrateIdentity(
    iWalletId: string,
    newIWalletId: string,
    txDigest: string,
  ): Promise<MigrationResult> {
    const txData = await suiService.getTxData(txDigest);
    if (!txData) {
      throw new Error("Transaction not found");
    }

    const identity = await this._db()
      .collection("witnesses")
      .findOne({ objectId: iWalletId });
    if (!identity) {
      throw new Error("Identity not found");
    }
    if (identity.isMigrated) {
      throw new Error("Identity is already migrated");
    }

    await this._db()
      .collection("witnesses")
      .updateOne(
        {
          objectId: newIWalletId,
        },
        {
          $set: {
            isMigrated: true,
            v2ObjectId: newIWalletId,
            txDigest,
            migratedAt: new Date(),
          },
        },
      );

    return {
      oldObjectId: iWalletId,
      newObjectId: newIWalletId,
      txDigest: "",
      success: true,
    };
  }

  // note each migration has a txDigest that can be used to verify the migration
  async updatingMigrations(
    v2ObjectId: string,
    txDigest: string,
    coinType: string,
  ) {
    const identity = await this._db()
      .collection("witnesses")
      .findOne({ v2ObjectId });
    if (!identity) throw new Error("Migration not found");
    if (!identity.isMigrated) throw new Error("Migration is not completed");
    // create new balance
    let newWalletBalance = {
      txDigest,
      coinType,
      isMigrated: true,
      migratedAt: new Date(),
      createdAt: new Date(),
    };
    const result = await this._db()
      .collection("witnesses")
      .updateOne(
        { v2ObjectId },

        {
          $unset: { isMigrated: true },
          $set: { walletBalances: [newWalletBalance] },
        },
      );
    return result;
  }

  private extractNewIdentityV2Id(objectChanges: any[]): string | null {
    const created = objectChanges?.find(
      (obj: any) =>
        obj.type === "created" && obj.objectType?.includes("IIdentityV2"),
    );
    return created?.objectId ?? null;
  }
}
