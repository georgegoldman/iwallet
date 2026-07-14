import { Hono } from "hono";
import { MigrationService } from "../migration/service.ts";

export const migrate = new Hono();
const migrateService = new MigrationService();

migrate.post("/migrations/migrate", async (c) => {
  try {
    const body = await c.req.json();
    const { iWalletId, coinType } = body;
    if (!iWalletId) {
      return c.json({ error: "iWalletId is required" }, 400);
    }
    const result = await migrateService.migrateIdentity(iWalletId, coinType);
    return c.json(result);
  } catch (err: any) {
    console.error("Migration error:", err.message);
    return c.json({ error: err.message || "Internal server error" }, 500);
  }
});

migrate.post("/migrations/batch", async (c) => {
  try {
    const { iWalletIds, coinType } = await c.req.json();
    const results = await Promise.all(
      iWalletIds.map((id: string) =>
        migrateService.migrateIdentity(id, coinType),
      ),
    );
    return c.json(results);
  } catch (err: any) {
    console.error("Batch migration error:", err.message);
    return c.json({ error: err.message || "Internal server error" }, 500);
  }
});

migrate.get("/migrations/verify/:identityId", async (c) => {
  const identityId = c.req.param("identityId");
  const result = await migrateService.verifyMigration(identityId);
  return c.json(result);
});

migrate.post("/migrations/offchain-migrate/:identityId", async (c) => {
  const identityId = c.req.param("identityId");
  const { newIWalletId, txDigest } = await c.req.json();
  const result = await migrateService.offChainMigrateIdentity(
    identityId,
    newIWalletId,
    txDigest,
  );
  return c.json(result);
});

migrate.post("/migrations/updating-migrations/:v2ObjectId", async (c) => {
  const v2ObjectId = c.req.param("v2ObjectId");
  const { txDigest, coinType } = await c.req.json();
  const result = await migrateService.updatingMigrations(
    v2ObjectId,
    txDigest,
    coinType,
  );
  return c.json(result);
});
