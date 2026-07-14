"use client";

import { useState, useMemo } from "react";
import { useCurrentAccount, useSignAndExecuteTransaction } from "@mysten/dapp-kit";
import { Transaction } from "@mysten/sui/transactions";
import { toast } from "sonner";
import { HashText } from "@/components/hash-text";
import { HiOutlineClock, HiOutlineShieldCheck } from "react-icons/hi2";
import type { PolicyView } from "@/lib/sui-client";


export function PolicyTab({
  policy,
  iWalletId,
}: {
  policy: PolicyView | null;
  iWalletId: string;
}) {
  const account = useCurrentAccount();
  const { mutate: signAndExecute, isPending } = useSignAndExecuteTransaction();

  const [isEditing, setIsEditing] = useState(policy ? false : true);
  const [newAddress, setNewAddress] = useState("");
  const [pending, setPending] = useState<string[]>([]);
  const [addrError, setAddrError] = useState("");
  
  const [newBudget, setNewBudget] = useState(policy?.budgetCapSui?.toString() ?? "100");
  const [newExpiry, setNewExpiry] = useState(() => {
    if (!policy?.expirationMs) return "";
    const d = new Date(policy.expirationMs);
    // Adjust to local time for input[type="datetime-local"]
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  
  const [now] = useState(() => Date.now());

  const allRecipients = useMemo(() => {
    const existing = policy?.allowRecipients ?? [];
    return [...existing, ...pending];
  }, [policy, pending]);

  function validateAddress(v: string): boolean {
    return /^0x[a-fA-F0-9]{64}$/.test(v);
  }

  function stageAddress() {
    setAddrError("");
    const trimmed = newAddress.trim().toLowerCase();
    if (!trimmed) return;
    if (!validateAddress(trimmed)) {
      setAddrError("Invalid Sui address (must be 0x + 64 hex chars)");
      return;
    }
    if (allRecipients.includes(trimmed)) {
      setAddrError("Address already in list");
      return;
    }
    setPending((p) => [...p, trimmed]);
    setNewAddress("");
  }

  function unstageAddress(addr: string) {
    setPending((p) => p.filter((a) => a !== addr));
  }

  function saveChanges() {
    if (!account) {
      toast.error("Connect your wallet first");
      return;
    }
    if (pending.length === 0) return;

    const tx = new Transaction();
    
    const currentBudgetStr = policy?.budgetCapSui?.toString() ?? "";
    const currentExpiryStr = policy?.expirationMs 
      ? new Date(policy.expirationMs - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) 
      : "";

    const budgetChanged = newBudget !== currentBudgetStr;
    const expiryChanged = newExpiry !== currentExpiryStr;

    // Use update_policy_allow_list_v5
    // Function signature: allow_address: Option<address>, expiration_ms: Option<u64>, budget_cap: Option<u64>, identity
    
    const mist = budgetChanged ? BigInt(Math.floor(Number(newBudget) * 1e9)) : null;
    const ms = expiryChanged ? (newExpiry ? new Date(newExpiry).getTime() : 0) : null;

    if (pending.length > 0) {
      // Send multiple txs if multiple addresses, but only update budget/expiry on the first one
      let first = true;
      for (const addr of pending) {
        tx.moveCall({
          target: `${process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID}::prototype::update_policy_allow_list_v5`,
          arguments: [
            tx.pure.vector("address", [addr]),
            tx.pure.vector("u64", first && ms !== null ? [ms] : []),
            tx.pure.vector("u64", first && mist !== null ? [mist] : []),
            tx.object(iWalletId),
          ],
        });
        first = false;
      }
    } else if (budgetChanged || expiryChanged) {
      tx.moveCall({
        target: `${process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID}::prototype::update_policy_allow_list_v5`,
        arguments: [
          tx.pure.vector("address", []),
          tx.pure.vector("u64", ms !== null ? [ms] : []),
          tx.pure.vector("u64", mist !== null ? [mist] : []),
          tx.object(iWalletId),
        ],
      });
    }

    signAndExecute(
      { transaction: tx },
      {
        onSuccess: () => {
          toast.success("Policy updated on-chain");
          setPending([]);
          setIsEditing(false);
        },
        onError: (err) => {
          toast.error(err.message ?? "Transaction failed");
        },
      },
    );
  }

  if (!policy && !isEditing) {
    return (
      <div className="py-8 text-center">
        <p className="text-ink text-sm">No agent policy set.</p>
        <p className="text-muted mt-1 text-xs">
          Set a budget cap, allowed recipients, and expiry to authorize an agent on-chain.
        </p>
        <button
          onClick={() => setIsEditing(true)}
          className="mt-4 bg-accent text-on-accent rounded-full px-4 py-2 text-sm font-medium"
        >
          Create Policy
        </button>
      </div>
    );
  }

  const budgetCap = policy?.budgetCapSui ?? Number(newBudget);
  const amountSpent = policy?.amountSpentSui ?? 0;
  const pct = budgetCap > 0 ? Math.min(100, (amountSpent / budgetCap) * 100) : 0;
  const remaining = Math.max(0, budgetCap - amountSpent);
  const expirationMs = policy?.expirationMs ?? (newExpiry ? new Date(newExpiry).getTime() : 0);
  const expired = expirationMs > 0 && expirationMs < now;
  const expiryLabel = expirationMs ? new Date(expirationMs).toLocaleString() : "—";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <p className="text-accent inline-flex items-center gap-2 text-sm">
          <HiOutlineShieldCheck /> Enforced on-chain by AgentPolicy
        </p>
        {!isEditing && policy && (
          <button
            onClick={() => setIsEditing(true)}
            className="bg-accent/10 text-accent hover:bg-accent/20 rounded-full px-3 py-1.5 text-xs font-medium transition"
          >
            Edit Policy
          </button>
        )}
      </div>

      <p className="text-muted text-xs">
        The agent physically cannot exceed these limits — every withdrawal is
        checked by the Move contract.
      </p>

      {isEditing ? (
        <div className="flex flex-col gap-4">
          <div>
            <label className="text-dim text-xs mb-1 block">Budget Cap (SUI)</label>
            <input
              type="number"
              value={newBudget}
              onChange={(e) => setNewBudget(e.target.value)}
              className="border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-3 py-2 text-sm outline-none"
            />
          </div>
          <div>
            <label className="text-dim text-xs mb-1 block">Expiry Date</label>
            <input
              type="datetime-local"
              value={newExpiry}
              onChange={(e) => setNewExpiry(e.target.value)}
              className="border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-3 py-2 text-sm outline-none"
            />
          </div>
        </div>
      ) : (
        <div>
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted">Budget used</span>
            <span className="text-ink font-mono">
              {amountSpent} / {budgetCap} SUI
            </span>
          </div>
          <div className="bg-elevated mt-2 h-2.5 w-full overflow-hidden rounded-full">
            <div
              className="bg-accent h-full rounded-full"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-dim mt-1.5 text-xs">{remaining} SUI remaining</p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="border-border rounded-[1.25rem] border p-4">
          <p className="text-dim inline-flex items-center gap-2 text-xs">
            <HiOutlineClock /> Expiry
          </p>
          <p
            className={`mt-2 text-sm ${expired ? "text-red-300" : "text-ink"}`}
          >
            {expiryLabel}
            {expired ? " (expired)" : ""}
          </p>
        </div>

        <div className="border-border rounded-[1.25rem] border p-4">
          <p className="text-dim text-xs">Allowed recipients</p>

          {!isEditing ? (
            allRecipients.length === 0 ? (
              <p className="text-muted mt-2 text-sm">None</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {allRecipients.map((r) => (
                  <li
                    key={r}
                    className="bg-elevated text-ink inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                  >
                    <span className="bg-accent/20 h-1.5 w-1.5 rounded-full" />
                    <HashText value={r} chars={8} />
                  </li>
                ))}
              </ul>
            )
          ) : (
            <div className="mt-3 flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {(policy?.allowRecipients ?? []).map((r) => (
                  <span
                    key={r}
                    className="bg-surface border-border text-dim inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 font-mono text-xs"
                  >
                    <HashText value={r} chars={6} />
                    <span className="text-dim/40 text-[10px]">saved</span>
                  </span>
                ))}
              </div>

              {pending.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {pending.map((r) => (
                    <span
                      key={r}
                      className="bg-accent/10 border-accent/30 text-accent inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs"
                    >
                      <HashText value={r} chars={6} />
                      <button
                         onClick={() => unstageAddress(r)}
                         className="hover:text-on-accent grid h-4 w-4 place-items-center rounded text-[10px] leading-none"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <div className="flex gap-2">
                  <input
                    value={newAddress}
                    onChange={(e) => {
                      setNewAddress(e.target.value);
                      setAddrError("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        stageAddress();
                      }
                    }}
                    placeholder="0x… (new recipient)"
                    className="border-border bg-canvas text-ink placeholder:text-dim focus:border-accent/50 flex-1 rounded-xl border px-3 py-2 font-mono text-sm outline-none"
                  />
                  <button
                    onClick={stageAddress}
                    className="bg-accent text-on-accent hover:bg-accent/90 rounded-xl px-4 py-2 text-sm font-medium transition"
                  >
                    Add
                  </button>
                </div>
                {addrError && (
                  <p className="text-xs text-red-300">{addrError}</p>
                )}
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  onClick={() => {
                    setIsEditing(false);
                    setPending([]);
                    setAddrError("");
                  }}
                  className="border-border text-ink hover:border-accent/40 hover:text-accent flex-1 rounded-xl border py-2.5 text-sm font-medium transition"
                >
                  Cancel
                </button>
                <button
                  onClick={saveChanges}
                  disabled={pending.length === 0 || isPending}
                  className="bg-accent text-on-accent flex-1 rounded-xl py-2.5 text-sm font-medium transition disabled:opacity-40"
                >
                  {isPending ? "Signing…" : "Save Changes"}
                </button>
              </div>
              {!account && (
                <p className="text-dim text-center text-xs">
                  Connect wallet to sign
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
