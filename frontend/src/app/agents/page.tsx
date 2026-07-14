"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useCurrentAccount } from "@mysten/dapp-kit";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import { getZkLoginAddress } from "@/lib/zkLoginFlow";
import { getLocalIdentityIds } from "@/lib/local-identities";
import { listIdentities } from "@/lib/sui-client";
import { AgentTab } from "@/components/agent-tab";
import { HashText } from "@/components/hash-text";
import { HiOutlineWallet } from "react-icons/hi2";
import { AgentConfig, AgentConfigPanel } from "@/components/agent-config-panel";
const BACKEND = (process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(/\/$/, "");
import type { IWallet } from "@/lib/demo-data";

export default function AgentsPage() {
  const account = useCurrentAccount();
  const passkey = usePasskeyOwner();
  const [zkAddress, setZkAddress] = useState<string | null>(null);
  useEffect(() => {
    setZkAddress(getZkLoginAddress());
  }, []);

  const ownerAddress = (account?.address ?? passkey ?? zkAddress ?? null)?.toLowerCase() ?? null;
  const [allWallets, setAllWallets] = useState<any[]>([]);
  const [loadingWallets, setLoadingWallets] = useState(true);
  const [selectedWalletId, setSelectedWalletId] = useState<string | null>(null);
  
  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [agentLoaded, setAgentLoaded] = useState(false);
  const [showAgentConfig, setShowAgentConfig] = useState(false);

  const loadWallets = useCallback(async () => {
    setLoadingWallets(true);
    try {
      const ids = getLocalIdentityIds();
      const wallets = await listIdentities(ids);
      
      const owned = ownerAddress 
        ? wallets.filter(w => w.owner?.toLowerCase() === ownerAddress)
        : wallets;
        
      setAllWallets(owned);
      
      if (owned.length > 0 && !selectedWalletId) {
        setSelectedWalletId(owned[0].objectId);
      }
    } catch {
      setAllWallets([]);
    } finally {
      setLoadingWallets(false);
    }
  }, [ownerAddress, selectedWalletId]);

  useEffect(() => {
    loadWallets();
  }, [loadWallets]);

  // Load agent config whenever selected wallet changes
  useEffect(() => {
    if (!selectedWalletId) return;
    setAgentLoaded(false);
    
    fetch(`${BACKEND}/v1/agent/${selectedWalletId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.agent) setAgent(d.agent);
        else setAgent(null);
        setAgentLoaded(true);
      })
      .catch(() => setAgentLoaded(true));
  }, [selectedWalletId]);

  const selectedWallet = allWallets.find(w => w.objectId === selectedWalletId);

  return (
    <AppShell eyebrow="Live" title="iWallet Agents" description="Chat with and configure the autonomous agents linked to your iWallets.">
      <div className="flex flex-col md:flex-row gap-6 mt-4 h-[calc(100vh-280px)]">
        {/* Left pane: Wallet Selection */}
        <div className="w-full md:w-1/3 flex flex-col gap-3 overflow-y-auto pr-2">
          <h3 className="text-sm font-semibold text-ink px-2 uppercase tracking-wider">Your iWallets</h3>
          {loadingWallets ? (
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
        </div>

        {/* Right pane: Agent Chat & Config */}
        <div className="w-full md:w-2/3 border border-border bg-surface rounded-[2.4rem] p-6 sm:p-8 overflow-y-auto relative">
          {selectedWallet ? (
            showAgentConfig ? (
               <AgentConfigPanel
                  objectId={selectedWallet.objectId}
                  currentAgent={agent}
                  onLinked={(newAgent) => {
                    setAgent(newAgent);
                    setShowAgentConfig(false);
                  }}
               />
            ) : !agentLoaded ? (
              <div className="flex items-center justify-center h-full text-dim text-sm animate-pulse">
                Loading agent data...
              </div>
            ) : (
              <AgentTab 
                iWalletId={selectedWallet.objectId} 
                identityHash={selectedWallet.identityHash} 
                agent={agent} 
                onLinkClick={() => setShowAgentConfig(true)}
              />
            )
          ) : (
            <div className="flex items-center justify-center h-full text-dim text-sm">
              Select an iWallet to view its agent.
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
