"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useCurrentAccount } from "@mysten/dapp-kit";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { HashText } from "@/components/hash-text";
import { WalletStatusBadge } from "@/components/status-badge";
import type { IWallet } from "@/lib/demo-data";
import { AgentConfigPanel } from "@/components/agent-config-panel";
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
import { RestoreFromFile } from "@/components/restore-from-file";
import {
  HiOutlineBanknotes,
  HiOutlineEye,
  HiOutlineLink,
  HiOutlinePlus,
  HiOutlineWallet,
} from "react-icons/hi2";

const tabs = ["Owned", "Fund"] as const;

export function IWalletsTabs() {
  const account = useCurrentAccount();
  const passkey = usePasskeyOwner();
  const ownerAddress = account?.address ?? passkey ?? null;
  const [active, setActive] = useState<(typeof tabs)[number]>("Owned");
  const [wallets, setWallets] = useState<IWallet[]>([]);
  const [loading, setLoading] = useState(true);
  const [importId, setImportId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [agentFor, setAgentFor] = useState<IWallet | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (ownerAddress) {
        const discovered = await discoverOwnedIdentities(ownerAddress);
        discovered.forEach(addLocalIdentityId);
      }
      setWallets(await listIdentities(getLocalIdentityIds()));
    } catch {
      setWallets([]);
    } finally {
      setLoading(false);
    }
  }, [ownerAddress]);

  useEffect(() => {
    load();
  }, [load]);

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
    load();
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
        <Link
          href="/iwallets/create"
          data-hover-trigger
          className="bg-accent text-on-accent hover:bg-accent-soft inline-flex items-center justify-center gap-2 rounded-full px-6 py-3 text-center text-sm font-semibold"
        >
          <HiOutlinePlus />{" "}
          <AnimatedHoverText>Create iWallet</AnimatedHoverText>
        </Link>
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

        {!loading &&
          wallets.map((wallet) => (
            <Link
              key={wallet.id}
              href={
                active === "Owned"
                  ? `/iwallets/${wallet.id}`
                  : `/iwallets/${wallet.id}/fund`
              }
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
                <button
                  onClick={(e) => {
                    e.preventDefault(); // don't follow the row's <Link>
                    e.stopPropagation();
                    setAgentFor(wallet);
                  }}
                  className="text-left"
                >
                  <p className="text-dim inline-flex items-center gap-1.5 text-xs">
                    <span className="text-accent">
                      <HiOutlineLink />
                    </span>
                    Agent
                  </p>
                  <p
                    className={`mt-1 truncate text-sm ${wallet.linkedAgent ? "text-ink" : "text-accent"}`}
                  >
                    {wallet.linkedAgent?.name ?? "Link agent →"}
                  </p>
                </button>
              </div>
              <div className="flex items-center justify-between gap-3 sm:justify-end">
                <WalletStatusBadge status={wallet.status} />
                <span
                  data-hover-trigger
                  className="bg-elevated text-ink group-hover:text-accent inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium"
                >
                  {active === "Owned" ? (
                    <HiOutlineEye />
                  ) : (
                    <HiOutlineBanknotes />
                  )}
                  <AnimatedHoverText>
                    {active === "Owned" ? "View" : "Fund"}
                  </AnimatedHoverText>
                </span>
              </div>
            </Link>
          ))}

        {/*<div className="border-border mt-6 border-t pt-4">*/}
        {/*<p className="text-dim text-xs">
            Import an existing iWallet (e.g. one provisioned via the agent CLI)
          </p>*/}
        {/*<div className="mt-2 flex gap-2">
            <input
              value={importId}
              onChange={(e) => setImportId(e.target.value)}
              placeholder="0x… iWallet object id"
              className="border-border bg-canvas text-ink focus:border-accent/40 w-full rounded-lg border px-3 py-2 font-mono text-xs outline-none"
            />
            <button
              onClick={onImport}
              className="border-border text-ink hover:border-accent/40 rounded-lg border px-4 py-2 text-sm font-medium"
            >
              Import
            </button>
          </div>*/}
        {/*{err && <p className="mt-2 text-xs text-red-300">{err}</p>}*/}
        {/*<div className="mt-4">
            <RestoreFromFile onRestored={load} />
          </div>*/}
        {/*</div>*/}
      </div>
      {agentFor && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4"
          onClick={() => setAgentFor(null)}
        >
          <div
            className="w-full max-w-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <AgentConfigPanel
              objectId={agentFor.objectId}
              currentAgent={agentFor.linkedAgent ?? null}
              onLinked={() => {
                setAgentFor(null);
                load();
              }}
            />
          </div>
        </div>
      )}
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
