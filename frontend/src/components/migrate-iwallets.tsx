"use client";

import { useEffect, useState, useRef } from "react";
import { useCurrentAccount } from "@mysten/dapp-kit";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { HashText } from "@/components/hash-text";
import { WalletStatusBadge } from "@/components/status-badge";
import type { IWallet } from "@/lib/demo-data";
import { discoverOwnedIdentities, listLegacyIdentities } from "@/lib/sui-client";
import { addLocalIdentityId, getLocalIdentityIds } from "@/lib/local-identities";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import { HiOutlineBanknotes, HiOutlineArrowPath, HiOutlineWallet } from "react-icons/hi2";

export function MigrateIWalletsTabs() {
  const account = useCurrentAccount();
  const passkey = usePasskeyOwner();
  const ownerAddress = account?.address ?? passkey ?? null;

  const [wallets, setWallets] = useState<IWallet[]>([]);
  const [loading, setLoading] = useState(true);
  const [migratingId, setMigratingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ownerRef = useRef(ownerAddress);
  useEffect(() => {
    ownerRef.current = ownerAddress;
  }, [ownerAddress]);

  async function loadLegacyWallets() {
    setLoading(true);
    try {
      const owner = ownerRef.current;
      if (owner) {
        const discovered = await discoverOwnedIdentities(owner);
        discovered.forEach(addLocalIdentityId);
      }
      setWallets(await listLegacyIdentities(getLocalIdentityIds()));
    } catch {
      setWallets([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      try {
        if (ownerAddress) {
          const discovered = await discoverOwnedIdentities(ownerAddress);
          discovered.forEach(addLocalIdentityId);
        }
        const result = await listLegacyIdentities(getLocalIdentityIds());
        if (!cancelled) setWallets(result);
      } catch {
        if (!cancelled) setWallets([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [ownerAddress]);

  async function handleMigrate(walletId: string) {
    setMigratingId(walletId);
    setError(null);
    try {
      const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:3001";
      const res = await fetch(`${backendUrl}/api/migrations/migrate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-IWALLET-API-KEY": process.env.NEXT_PUBLIC_API_SECRET || "your-secret-token",
        },
        body: JSON.stringify({
          iWalletId: walletId,
          coinType: "0x2::sui::SUI",
        }),
      });
      if (!res.ok) {
        let errorMessage = "Failed to migrate";
        try {
          const data = await res.json();
          if (data.error) errorMessage = data.error;
        } catch {
          const text = await res.text();
          if (text) errorMessage = text;
        }
        throw new Error(errorMessage);
      }
      
      const data = await res.json();
      console.log("Migration successful", data);
      
      // Reload the list to hide the migrated one
      loadLegacyWallets();
    } catch (err: any) {
      setError(err.message || "An error occurred during migration");
      console.error(err);
    } finally {
      setMigratingId(null);
    }
  }

  return (
    <section className="border-border bg-surface rounded-[2.4rem] border p-5 sm:p-7">
      <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
        <h2 className="text-2xl text-ink font-semibold">Legacy iWallets</h2>
      </div>

      {error && (
        <div className="mt-5 rounded-xl bg-red-500/10 p-4 text-red-500 text-sm">
          {error}
        </div>
      )}

      <div className="mt-7 flex flex-col">
        {loading && (
          <p className="text-muted py-10 text-center text-sm">
            Reading legacy iWallets from Sui testnet...
          </p>
        )}

        {!loading && wallets.length === 0 && (
          <div className="py-10 text-center">
            <p className="text-ink text-sm">No legacy iWallets found.</p>
            <p className="text-muted mt-1 text-xs">
              All your iWallets are either upgraded or none exist.
            </p>
          </div>
        )}

        {!loading &&
          wallets.map((wallet) => (
            <div
              key={wallet.id}
              className="group border-border flex flex-col gap-4 border-b py-5 last-of-type:border-none sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-center gap-3">
                <div className="bg-elevated text-accent grid h-11 w-11 place-items-center rounded-2xl text-xl">
                  <HiOutlineWallet />
                </div>
                <div>
                  <p className="text-ink text-lg font-medium">{wallet.name}</p>
                  <HashText value={wallet.objectId} chars={8} />
                </div>
              </div>

              <div className="flex flex-col gap-3 sm:min-w-[22rem] sm:flex-row sm:items-center sm:justify-between">
                <Cell
                  icon={<HiOutlineBanknotes />}
                  label="Balance"
                  value={`${wallet.balance.tokens[0]?.amount ?? 0} ${wallet.balance.tokens[0]?.symbol ?? "SUI"}`}
                />
              </div>

              <div className="flex items-center justify-between gap-3 sm:justify-end">
                <WalletStatusBadge status={wallet.status} />
                <button
                  onClick={() => handleMigrate(wallet.objectId)}
                  disabled={migratingId === wallet.objectId}
                  className="bg-elevated text-ink hover:text-accent disabled:opacity-50 inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors cursor-pointer"
                >
                  <HiOutlineArrowPath className={migratingId === wallet.objectId ? "animate-spin" : ""} />
                  <AnimatedHoverText>
                    {migratingId === wallet.objectId ? "Migrating..." : "Migrate to V2"}
                  </AnimatedHoverText>
                </button>
              </div>
            </div>
          ))}
      </div>
    </section>
  );
}

function Cell({
  icon,
  label,
  value,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div>
      <p className="text-dim inline-flex items-center gap-1.5 text-xs">
        {icon ? <span className="text-accent">{icon}</span> : null}
        {label}
      </p>
      <p className="text-ink mt-1 truncate text-sm">{value}</p>
    </div>
  );
}
