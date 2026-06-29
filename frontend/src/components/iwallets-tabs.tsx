"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useRef } from "react";
import { useCurrentAccount } from "@mysten/dapp-kit";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { HashText } from "@/components/hash-text";
import { WalletStatusBadge } from "@/components/status-badge";
import type { IWallet } from "@/lib/demo-data";
import {
  discoverOwnedIdentities,
  getIdentity,
  listIdentities,
} from "@/lib/sui-client";
import {
  addLocalIdentityId,
  getLocalIdentityIds,
} from "@/lib/local-identities";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import {
  HiOutlineBanknotes,
  HiOutlineEye,
  HiOutlineLink,
  HiOutlinePlus,
  HiOutlineWallet,
  HiOutlineArrowPath,
} from "react-icons/hi2";

const tabs = ["Owned", "Fund"] as const;

export function IWalletsTabs() {
  const router = useRouter();
  const account = useCurrentAccount();
  const passkey = usePasskeyOwner();
  const ownerAddress = account?.address ?? passkey ?? null;

  const [active, setActive] = useState<(typeof tabs)[number]>("Owned");
  const [wallets, setWallets] = useState<IWallet[]>([]);
  const [loading, setLoading] = useState(true);
  const [importId, setImportId] = useState("");
  const [err, setErr] = useState<string | null>(null);

  // Use a ref so `loadWallets` can be called imperatively without
  // being listed as an effect dependency (avoids cascading renders).
  const ownerRef = useRef(ownerAddress);
  useEffect(() => {
    ownerRef.current = ownerAddress;
  }, [ownerAddress]);

  async function loadWallets() {
    setLoading(true);
    try {
      const owner = ownerRef.current;
      if (owner) {
        const discovered = await discoverOwnedIdentities(owner);
        discovered.forEach(addLocalIdentityId);
      }
      const wList = await listIdentities(getLocalIdentityIds());
      
      const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:3001";
      const agentsRes = await fetch(`${backendUrl}/v1/agent/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: wList.map(w => w.objectId) })
      }).catch(() => null);

      if (agentsRes && agentsRes.ok) {
        const { agents } = await agentsRes.json();
        wList.forEach(w => {
          w.linkedAgent = agents[w.objectId];
        });
      }
      
      setWallets(wList);
    } catch {
      setWallets([]);
    } finally {
      setLoading(false);
    }
  }

  // Initial load + reload when owner changes
  useEffect(() => {
    let cancelled = false;

    async function run() {
      setLoading(true);
      try {
        if (ownerAddress) {
          const discovered = await discoverOwnedIdentities(ownerAddress);
          discovered.forEach(addLocalIdentityId);
        }
        const result = await listIdentities(getLocalIdentityIds());

        const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:3001";
        const agentsRes = await fetch(`${backendUrl}/v1/agent/batch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: result.map(w => w.objectId) })
        }).catch(() => null);

        if (agentsRes && agentsRes.ok) {
          const { agents } = await agentsRes.json();
          result.forEach(w => {
            w.linkedAgent = agents[w.objectId];
          });
        }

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
  }, [ownerAddress]); // only re-run when owner actually changes

  async function onImport() {
    const id = importId.trim();
    if (!/^0x[0-9a-fA-F]{6,}$/.test(id)) {
      setErr("Enter a valid 0x iWallet object id");
      return;
    }
    const w = await getIdentity(id);
    if (!w) {
      setErr("No iWallet found at that id");
      return;
    }
    if (
      ownerAddress &&
      w.owner &&
      w.owner.toLowerCase() !== ownerAddress.toLowerCase()
    ) {
      setErr(
        `That iWallet is owned by ${w.owner.slice(0, 6)}…${w.owner.slice(-4)} — connect that wallet to add it`,
      );
      return;
    }
    setErr(null);
    addLocalIdentityId(id);
    setImportId("");
    loadWallets();
  }

  return (
    <section className="border-border bg-surface rounded-[2.4rem] border p-5 sm:p-7">
      <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
        <div className="flex items-baseline gap-5">
          {tabs.map((tab) => (
            <button
              key={tab}
              onClick={() => setActive(tab)}
              data-hover-trigger
              className={`cursor-pointer text-2xl ${active === tab ? "text-ink font-semibold" : "text-dim"}`}
            >
              <AnimatedHoverText>{tab}</AnimatedHoverText>
            </button>
          ))}
        </div>
        <div className="flex gap-3">
          <Link
            href="/iwallets/migrate"
            data-hover-trigger
            className="bg-surface border-border text-ink hover:text-accent inline-flex items-center justify-center gap-2 rounded-full border px-6 py-3 text-center text-sm font-semibold transition-colors"
          >
            <HiOutlineArrowPath />{" "}
            <AnimatedHoverText>Migrate V1</AnimatedHoverText>
          </Link>
          <Link
            href="/iwallets/create"
            data-hover-trigger
            className="bg-accent text-on-accent hover:bg-accent-soft inline-flex items-center justify-center gap-2 rounded-full px-6 py-3 text-center text-sm font-semibold"
          >
            <HiOutlinePlus />{" "}
            <AnimatedHoverText>Create iWallet</AnimatedHoverText>
          </Link>
        </div>
      </div>

      <div className="mt-7 flex flex-col">
        {loading && (
          <p className="text-muted py-10 text-center text-sm">
            Reading iWallets from Sui testnet…
          </p>
        )}

        {!loading && wallets.length === 0 && (
          <div className="py-10 text-center">
            <p className="text-ink text-sm">No iWallets yet.</p>
            <p className="text-muted mt-1 text-xs">
              Create one to register an on-chain identity for your agent.
            </p>
          </div>
        )}

        {!loading && wallets.length > 0 && (
          <div className="relative w-full overflow-hidden rounded-xl bg-surface shadow-md">
            <table className="w-full text-left text-sm text-ink">
              <thead className="border-b border-border bg-elevated/20">
                <tr>
                  <th className="px-6 py-4 text-xs font-medium uppercase tracking-wider text-dim">Wallet</th>
                  <th className="px-6 py-4 text-xs font-medium uppercase tracking-wider text-dim">Balance</th>
                  <th className="px-6 py-4 text-xs font-medium uppercase tracking-wider text-dim">Agent</th>
                  <th className="px-6 py-4 text-xs font-medium uppercase tracking-wider text-dim">Status</th>
                  <th className="px-6 py-4 text-right text-xs font-medium uppercase tracking-wider text-dim">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {wallets.map((wallet) => (
                  <tr
                    key={wallet.id}
                    onClick={() => {
                      router.push(
                        active === "Owned"
                          ? `/iwallets/${wallet.objectId}`
                          : `/iwallets/${wallet.objectId}/fund`
                      );
                    }}
                    className="group cursor-pointer transition-colors hover:bg-elevated/40"
                  >
                    <td className="px-6 py-4 align-middle">
                      <div className="flex items-center gap-4">
                        <div className="bg-accent/10 text-accent grid h-10 w-10 shrink-0 place-items-center rounded-full text-lg">
                          <HiOutlineWallet />
                        </div>
                        <div className="flex flex-col">
                          <span className="text-ink font-medium">{wallet.name}</span>
                          <HashText value={wallet.objectId} chars={8} />
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 align-middle">
                      <div className="flex items-baseline gap-1">
                        <span className="text-ink text-base font-medium">{wallet.balance.tokens[0]?.amount ?? 0}</span>
                        <span className="text-dim text-xs">{wallet.balance.tokens[0]?.symbol ?? "SUI"}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 align-middle">
                      <div className="flex items-center gap-2 text-sm text-dim">
                        <span className="font-medium text-ink">{wallet.linkedAgent ? 1 : 0}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 align-middle">
                      <WalletStatusBadge status={wallet.status} />
                    </td>
                    <td className="px-6 py-4 align-middle text-right">
                      <span
                        data-hover-trigger
                        className="text-accent hover:bg-accent/10 inline-flex items-center justify-center rounded-full p-2 transition-colors"
                        title={active === "Owned" ? "View" : "Fund"}
                      >
                        {active === "Owned" ? <HiOutlineEye className="text-xl" /> : <HiOutlineBanknotes className="text-xl" />}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}


