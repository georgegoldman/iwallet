/*
  ─── Required CSS Keyframes ───
  Add to your globals.css:

  @keyframes pulse-ring {
    0% { transform: scale(0.8); opacity: 0.6; }
    50% { transform: scale(1.1); opacity: 0.3; }
    100% { transform: scale(0.8); opacity: 0.6; }
  }

  @keyframes agent-bounce {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-4px); }
  }
*/

"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useMemo } from "react";
import { HashText } from "@/components/hash-text";
import { AgentTradeFeed } from "@/components/agent-trade-feed";
import { toast } from "sonner";
import { io } from "socket.io-client";
import { AgentConfig, AgentConfigPanel } from "@/components/agent-config-panel";
import { FundIWalletPanel } from "@/components/fund-iwallet-panel";
import { AgentTab } from "@/components/agent-tab";
import {
  useCurrentAccount,
  useSignAndExecuteTransaction,
} from "@mysten/dapp-kit";
import { Transaction } from "@mysten/sui/transactions";

import {
  discoverOwnedIdentities,
  listIdentities,
} from "@/lib/sui-client";
import type {
  ActivityItem,
  CoinHolding,
  IdentityProfile,
  PolicyView,
} from "@/lib/sui-client";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import { getLocalIdentityIds } from "@/lib/local-identities";
import { SUI_NETWORK } from "@/lib/sui-config";
import {
  HiOutlineClock,
  HiOutlineCube,
  HiOutlinePaperAirplane,
  HiOutlineShieldCheck,
  HiOutlineWallet,
} from "react-icons/hi2";

// ─── Constants ───

const BACKEND = (process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(/\/$/, "");

const SUI_TYPE =
  "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI";

const tabs = [
  "Portfolio",
  "Agent",
  "Agent Memory",
  "Agent Trades",
  "Activity",
] as const;

// ─── Tool Icon Mappings ───

const TOOL_ICONS: Record<string, string> = {
  getCoinDetails: "toll",
  getWalletCoins: "account_balance_wallet",
  send: "send",
  placeLimitOrder: "border_horizontal",
  placeMarketOrder: "flash_on",
  depositIntoManager: "move_to_inbox",
  withdrawFund: "output",
  withdrawAllDeep: "output",
  createBalanceManager: "add_card",
  agentWithdraw: "lock_open",
  swapExactBaseForQuote: "swap_horiz",
  swapExactQuoteForBase: "swap_horiz",
  swapExactQuantity: "swap_horiz",
  swapExactQuantityWithManager: "swap_horiz",
  stake: "lock",
  unstake: "lock_open",
  midPrice: "show_chart",
  getPoolDetails: "water_drop",
  account: "person",
  getOrder: "receipt_long",
  getOrders: "receipt_long",
  cancelOrder: "cancel",
  cancelOrders: "cancel",
  cancelAllOrders: "cancel",
  modifyOrder: "edit",
  addDeepPricePoint: "add_chart",
};

// ─── Types ───

type ChatMessage = {
  id: string;
  role: "user" | "agent" | "tool" | "system" | "status" | "plan" | "tx";
  content: string;
  toolName?: string;
  status?: "success" | "error" | "pending";
};

// ─── formatTimeAgo — pure function, takes now as a param so Date.now() never runs in JSX ───

function formatTimeAgo(ms: number | null, now: number): string {
  if (!ms) return "";
  const s = Math.floor((now - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function AgentAvatar({
  agent,
  isWorking,
  taskName,
  size = "md",
}: {
  agent: { name: string; avatar: { style: string; seed: string }; type?: string; status?: string } | null;
  isWorking: boolean;
  taskName?: string;
  size?: "xs" | "sm" | "md" | "lg";
}) {
  const sizeClasses = {
    xs: "h-8 w-8",
    sm: "h-10 w-10",
    md: "h-16 w-16",
    lg: "h-24 w-24",
  };

  if (!agent) return null;

  return (
    <div className={`relative inline-flex items-center justify-center ${sizeClasses[size]} overflow-hidden rounded-[1.5rem] bg-elevated`}>
      <img 
        src="/mascot.jpeg" 
        alt={agent?.name ?? "Agent Mascot"} 
        className={`absolute inset-0 w-full h-full object-cover transition-transform duration-700 ${isWorking ? "scale-110" : "scale-100"}`}
        draggable={false}
      />
      {isWorking && (
        <div className="absolute inset-0 bg-accent/10 animate-pulse rounded-[1.5rem]" />
      )}
    </div>
  );
}

// ─── Root Component ───

export function IWalletProfile({
  profile,
  activity,
  activeTab,
}: {
  profile: IdentityProfile;
  activity: ActivityItem[];
  activeTab: string;
}) {
  const tab = activeTab;
  const [copied, setCopied] = useState(false);

  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [agentLoaded, setAgentLoaded] = useState(false);
  const [showAgentConfig, setShowAgentConfig] = useState(false);
  const [showFundPanel, setShowFundPanel] = useState(false);

  // Dropdown state
  const account = useCurrentAccount();
  const passkey = usePasskeyOwner();
  const ownerAddress = account?.address ?? passkey ?? null;
  const [wallets, setWallets] = useState<{ objectId: string; name: string }[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!ownerAddress) return;
    const localIds = getLocalIdentityIds();
    discoverOwnedIdentities(ownerAddress).then((discovered) => {
      const all = Array.from(new Set([...localIds, ...discovered]));
      listIdentities(all).then((identities) => {
        setWallets(identities.map(i => ({ objectId: i.objectId, name: i.name })));
      });
    });
  }, [ownerAddress]);

  function loadAgent() {
    fetch(`${BACKEND}/v1/agent/${profile.objectId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.agent) setAgent(d.agent);
        else setAgent(null);
        setAgentLoaded(true);
      })
      .catch(() => setAgentLoaded(true));
  }

  useEffect(() => {
    loadAgent();
  }, [profile.objectId]);

  const sui = profile.coins.find((c) => c.coinType === "0x2::sui::SUI");
  const suiBalance = sui?.amount ?? "0";
  const explorer = `https://suiscan.xyz/${SUI_NETWORK}/object/${profile.objectId}`;
  const funded = profile.coins.length > 0 || profile.stagedBalanceSui > 0;
  const suinsName = `${profile.name.toLowerCase().replace(/[\s_]+/g, "-")}.iwallet.sui`;

  function copyName() {
    navigator.clipboard.writeText(profile.objectId).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <section className="border-border bg-canvas/95 sticky top-0 z-20 -mx-5 -mt-24 border-b px-5 py-4 backdrop-blur sm:-mx-8 sm:px-8 lg:-mx-10 lg:px-10 mb-4 flex items-center justify-between">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
          <div className="bg-elevated text-accent grid h-6 w-6 place-items-center rounded-lg text-sm">
            <HiOutlineWallet />
          </div>
          
          <div className="relative" ref={dropdownRef}>
            <button
              onClick={() => setDropdownOpen(!dropdownOpen)}
              className="text-ink font-semibold flex items-center gap-1 hover:text-accent transition-colors"
            >
              {profile.name}
              <svg className="w-3 h-3 text-dim" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            
            {dropdownOpen && (
              <div className="absolute top-full left-0 mt-2 w-48 bg-canvas border border-border rounded-xl shadow-lg py-2 z-50">
                <div className="px-3 pb-2 mb-2 border-b border-border text-[0.65rem] uppercase tracking-wider text-dim font-semibold">
                  Switch iWallet
                </div>
                {wallets.length > 0 ? (
                  wallets.map((w) => (
                    <Link
                      key={w.objectId}
                      href={`/iwallets/${w.objectId}?tab=${tab}`}
                      onClick={() => setDropdownOpen(false)}
                      className={`block px-4 py-2 text-sm transition-colors ${w.objectId === profile.objectId ? "text-accent bg-accent/5 font-medium" : "text-muted hover:text-ink hover:bg-elevated"}`}
                    >
                      {w.name}
                    </Link>
                  ))
                ) : (
                  <div className="px-4 py-2 text-sm text-dim">Loading...</div>
                )}
              </div>
            )}
          </div>
          <span
            className={`rounded-full border px-2 py-0.5 text-[0.6rem] font-medium ${
              funded
                ? "border-accent/35 bg-accent/10 text-accent"
                : "border-orange-300/30 bg-orange-300/10 text-orange-200"
            }`}
          >
            {funded ? "Active" : "Unfunded"}
          </span>

          {/* SuiNS name — click to copy, arrow opens explorer */}
          <span className="inline-flex items-center gap-1.5">
            <button
              onClick={copyName}
              title="Click to copy"
              className="text-dim hover:text-accent font-mono transition"
            >
              {copied ? (
                <span className="text-accent">copied ✓</span>
              ) : (
                suinsName
              )}
            </button>
            <a
              href={explorer}
              target="_blank"
              rel="noreferrer"
              className="text-dim hover:text-accent"
              title="View on Suiscan"
            >
              ↗
            </a>
          </span>

          <span className="text-dim hidden sm:inline">·</span>
          <span className="text-dim hidden font-mono sm:inline">
            bal <span className="text-ink">{suiBalance} SUI</span>
          </span>
          <span className="text-dim hidden sm:inline">·</span>
          <span className="text-dim hidden font-mono sm:inline">
            {profile.stagedBalanceSui > 0 ? (
              <>
                vault{" "}
                <span className="text-ink">{profile.stagedBalanceSui} SUI</span>
              </>
            ) : (
              "no vault yet"
            )}
          </span>

          <span className="text-dim hidden sm:inline">·</span>
          <span className="text-dim hidden sm:inline">
            agent{" "}
            {agentLoaded ? (
              <button
                onClick={() => setShowAgentConfig(true)}
                className={`font-semibold hover:opacity-80 transition-opacity ${agent ? "text-accent" : "text-ink"}`}
                title="Click to configure agent"
              >
                {agent ? agent.name : "0"}
              </button>
            ) : (
              <span className="opacity-50">...</span>
            )}
          </span>

          <span className="flex-1" />

          <button
            onClick={() => setShowFundPanel(true)}
            className="border-border text-ink hover:border-accent/40 hover:text-accent rounded-full border px-3 py-1 font-medium"
          >
            + Fund
          </button>
        </div>
      </section>

      <section className="border-border bg-surface rounded-[2.4rem] border p-5 sm:p-7">
        <div className="mt-2">
          {tab === "Portfolio" && <PortfolioTab coins={profile.coins} />}
          {tab === "Agent" && (
            <AgentTab
              iWalletId={profile.objectId}
              identityHash={profile.identityHash}
              agent={agent}
              onLinkClick={() => setShowAgentConfig(true)}
            />
          )}
          {tab === "Agent Memory" && (
            <AgentMemoryTab iWalletId={profile.objectId} />
          )}
          {tab === "Agent Trades" && (
            <AgentTradeFeed identityId={profile.objectId} />
          )}
          {tab === "Activity" && <ActivityTab activity={activity} />}
        </div>
      </section>

      {/* Agent config modal */}
      {showAgentConfig && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="w-full max-w-2xl px-5 relative">
            <button
              onClick={() => setShowAgentConfig(false)}
              className="absolute -top-12 right-5 grid h-10 w-10 place-items-center rounded-full bg-surface border border-border text-ink hover:bg-elevated transition-colors z-[101]"
            >
              ✕
            </button>
            <AgentConfigPanel
              objectId={profile.objectId}
              currentAgent={agent}
              policy={profile.policy}
              onLinked={(newAgent) => {
                setAgent(newAgent);
                setShowAgentConfig(false);
              }}
            />
          </div>
        </div>
      )}

      {/* Fund modal */}
      {showFundPanel && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="w-full max-w-2xl px-5 relative">
            <button
              onClick={() => setShowFundPanel(false)}
              className="absolute -top-12 right-5 grid h-10 w-10 place-items-center rounded-full bg-surface border border-border text-ink hover:bg-elevated transition-colors z-[101]"
            >
              ✕
            </button>
            <div className="bg-canvas border border-border rounded-[2.4rem] p-6 sm:p-8 shadow-xl max-h-[90vh] overflow-y-auto">
              <h2 className="text-2xl font-bold text-ink mb-2">Fund iWallet</h2>
              <p className="text-muted text-sm mb-6">Top up your iWallet&apos;s spending capacity — a normal SUI transfer, no CLI.</p>
              <FundIWalletPanel id={profile.objectId} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Portfolio Tab ───

function PortfolioTab({ coins }: { coins: CoinHolding[] }) {
  if (coins.length === 0) {
    return (
      <p className="text-muted py-8 text-center text-sm">
        No coins yet. Fund this iWallet by sending SUI to its object address
        above.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-left text-sm">
        <thead className="text-dim text-xs tracking-[0.14em] uppercase">
          <tr>
            <th className="px-3 py-2 font-medium">Coin</th>
            <th className="px-3 py-2 font-medium">Type</th>
            <th className="px-3 py-2 text-right font-medium">Amount</th>
            <th className="px-3 py-2 text-right font-medium">Objects</th>
          </tr>
        </thead>
        <tbody className="divide-border divide-y">
          {coins.map((c) => (
            <tr key={c.coinType} className="text-muted">
              <td className="text-ink px-3 py-3 font-medium">
                <span className="inline-flex items-center gap-2">
                  <span className="bg-elevated text-accent grid h-7 w-7 place-items-center rounded-full">
                    <HiOutlineCube />
                  </span>
                  {c.symbol}
                </span>
              </td>
              <td className="px-3 py-3">
                <HashText value={c.coinType} chars={6} />
              </td>
              <td className="text-ink px-3 py-3 text-right font-mono tabular-nums">
                {c.amount}
              </td>
              <td className="px-3 py-3 text-right">{c.objectCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


// ─── Activity Tab ───

function ActivityTab({ activity }: { activity: ActivityItem[] }) {
  // Capture now once at mount — never call Date.now() inline in JSX
  const [now] = useState(() => Date.now());

  if (activity.length === 0) {
    return (
      <p className="text-muted py-8 text-center text-sm">
        No on-chain activity yet.
      </p>
    );
  }

  // Pre-compute labels before return so no impure calls happen during render
  const items = activity.map((a) => ({
    ...a,
    timeLabel: formatTimeAgo(a.timestampMs, now),
  }));

  return (
    <ul className="divide-border flex flex-col divide-y">
      {items.map((a) => (
        <li
          key={a.digest}
          className="flex items-center justify-between gap-4 py-3"
        >
          <div className="flex items-center gap-3">
            <span
              className={`h-2 w-2 rounded-full ${
                a.success ? "bg-emerald-300" : "bg-red-300"
              }`}
            />
            <a
              href={`https://suiscan.xyz/${SUI_NETWORK}/tx/${a.digest}`}
              target="_blank"
              rel="noreferrer"
              className="text-accent font-mono text-xs hover:underline"
            >
              {a.digest.slice(0, 10)}…{a.digest.slice(-6)}
            </a>
          </div>
          <span className="text-muted text-xs">{a.timeLabel}</span>
        </li>
      ))}
    </ul>
  );
}

// ─── Agent Memory Tab ───

function AgentMemoryTab({ iWalletId }: { iWalletId: string }) {
  const [memories, setMemories] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");

  async function fetchMemory(q = "") {
    setLoading(true);
    setError("");
    try {
      const qs = q ? `?q=${encodeURIComponent(q)}` : "";
      const res = await fetch(`${BACKEND}/v1/agent/memory/${iWalletId}${qs}`);
      const data = await res.json();
      if (res.ok) {
        setMemories(data.memories || []);
      } else {
        setError(data.error || "Failed to fetch memory");
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchMemory();
  }, [iWalletId]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <input 
          value={query} 
          onChange={e => setQuery(e.target.value)} 
          placeholder="Search agent memory (e.g. 'transactions' or 'USDC')"
          onKeyDown={e => e.key === "Enter" && fetchMemory(query)}
          className="flex-1 bg-surface border border-border text-ink rounded-xl px-4 py-2 text-sm outline-none focus:border-accent/50 placeholder:text-dim"
        />
        <button 
          onClick={() => fetchMemory(query)}
          className="bg-accent text-on-accent hover:bg-accent/90 transition-colors px-4 py-2 rounded-xl text-sm font-medium"
        >
          Search
        </button>
      </div>
      
      {loading ? (
        <div className="py-8 text-center text-dim text-sm animate-pulse">Recalling memories...</div>
      ) : error ? (
        <div className="py-8 text-center text-red-400 text-sm">{error}</div>
      ) : memories.length === 0 ? (
        <div className="py-8 text-center text-muted text-sm">No memories found. The agent hasn't remembered anything yet.</div>
      ) : (
        <div className="flex flex-col gap-3 mt-2">
          {memories.map((m, i) => (
            <div key={i} className="bg-elevated border border-border/50 rounded-xl p-4 flex flex-col gap-2 shadow-sm">
              <p className="text-sm text-ink leading-relaxed whitespace-pre-wrap">{m.text}</p>
              {m.distance !== undefined && (
                <div className="text-[10px] text-dim font-mono tracking-wide uppercase">
                  Relevance: {Math.round((1 - m.distance) * 100)}%
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
