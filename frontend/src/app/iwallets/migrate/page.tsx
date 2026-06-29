import { AppShell } from "@/components/app-shell";
import { MigrateIWalletsTabs } from "@/components/migrate-iwallets";

export default function MigrateIWalletsPage() {
  return (
    <AppShell eyebrow="Migrate Legacy iWallets" title="Migration" description="Upgrade your older iWallets to the V2 contract.">
      <MigrateIWalletsTabs />
    </AppShell>
  );
}
