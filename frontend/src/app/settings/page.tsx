"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useCurrentAccount } from "@mysten/dapp-kit";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import { getZkLoginAddress } from "@/lib/zkLoginFlow";
import { getLocalIdentityIds } from "@/lib/local-identities";
import { listIdentities } from "@/lib/sui-client";
import { PolicyTab } from "@/components/policy-tab";
import { HashText } from "@/components/hash-text";
import { HiOutlineWallet, HiOutlineCog6Tooth } from "react-icons/hi2";
import type { IWallet } from "@/lib/demo-data";

export default function SettingsPage() {
  const account = useCurrentAccount();
  const passkey = usePasskeyOwner();
  const [zkAddress, setZkAddress] = useState<string | null>(null);
  useEffect(() => {
    setZkAddress(getZkLoginAddress());
  }, []);

  const ownerAddress = (account?.address ?? passkey ?? zkAddress ?? null)?.toLowerCase() ?? null;
  const [allWallets, setAllWallets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedWalletId, setSelectedWalletId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const ids = getLocalIdentityIds();
      const wallets = await listIdentities(ids);
      
      const owned = ownerAddress 
        ? wallets.filter(w => w.owner?.toLowerCase() === ownerAddress)
        : wallets;
        
      setAllWallets(owned);
      
      // Auto-select the first wallet if none selected
      if (owned.length > 0 && !selectedWalletId) {
        setSelectedWalletId(owned[0].objectId);
      }
    } catch {
      setAllWallets([]);
    } finally {
      setLoading(false);
    }
  }, [ownerAddress, selectedWalletId]);

  useEffect(() => {
    load();
  }, [load]);

  const selectedWallet = allWallets.find(w => w.objectId === selectedWalletId);

  return (
    <AppShell eyebrow="Preferences" title="Global Settings" description="Manage policies, limits, and defaults across all your iWallets.">
      <div className="flex flex-col md:flex-row gap-6 mt-4 h-[calc(100vh-280px)]">
        {/* Left pane: Wallet Selection */}
        <div className="w-full md:w-1/3 flex flex-col gap-3 overflow-y-auto pr-2">
          <h3 className="text-sm font-semibold text-ink px-2 uppercase tracking-wider">Your iWallets</h3>
          {loading ? (
            <div className="text-sm text-dim animate-pulse px-2 py-4">Loading wallets...</div>
          ) : allWallets.length === 0 ? (
            <div className="text-sm text-muted px-2 py-4">No wallets found.</div>
          ) : (
            <div className="flex flex-col gap-2">
              {allWallets.map(w => (
                <button
                  key={w.objectId}
                  onClick={() => setSelectedWalletId(w.objectId)}
                  className={`flex flex-col gap-1 p-4 rounded-2xl border text-left transition-colors ${
                    selectedWalletId === w.objectId 
                      ? "border-accent bg-accent/10" 
                      : "border-border bg-surface hover:border-accent/40"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <HiOutlineWallet className={selectedWalletId === w.objectId ? "text-accent" : "text-dim"} />
                    <span className="font-semibold text-ink">{w.name}</span>
                  </div>
                  <div className="text-xs text-dim font-mono mt-1">
                    <HashText value={w.objectId} chars={8} />
                  </div>
                </button>
              ))}
            </div>
          )}
          
          <h3 className="text-sm font-semibold text-ink px-2 mt-6 uppercase tracking-wider">Other Settings</h3>
          <button className="flex items-center gap-2 p-4 rounded-2xl border border-border bg-surface hover:border-accent/40 transition-colors text-left text-dim hover:text-ink">
             <HiOutlineCog6Tooth /> General Preferences
          </button>
        </div>

        {/* Right pane: Policy Details */}
        <div className="w-full md:w-2/3 border border-border bg-surface rounded-[2.4rem] p-6 sm:p-8 overflow-y-auto">
          {selectedWallet ? (
            <div className="flex flex-col h-full">
              <h2 className="text-2xl font-semibold text-ink mb-2">Policy Settings</h2>
              <p className="text-sm text-muted mb-6">Manage the on-chain spending constraints for <span className="font-semibold text-ink">{selectedWallet.name}</span>.</p>
              
              <div className="flex-1">
                 <PolicyTab policy={selectedWallet.policy} iWalletId={selectedWallet.objectId} />
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-dim text-sm">
              Select an iWallet to view its settings.
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
