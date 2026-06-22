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
import {
  useCurrentAccount,
  useSignAndExecuteTransaction,
} from "@mysten/dapp-kit";
import { Transaction } from "@mysten/sui/transactions";

import type {
  ActivityItem,
  CoinHolding,
  IdentityProfile,
  PolicyView,
} from "@/lib/sui-client";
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
  "Policy",
  "Agent",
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
  updatePoolAllowedVersions: "update",
  createPermissionlessPool: "add_circle",
  mintReferral: "card_giftcard",
  updateReferralMultiplier: "tune",
  claimReferralRewards: "redeem",
  getReferralBalances: "account_balance",
  checkManagerBalance: "account_balance",
  accountOpenOrders: "format_list_bulleted",
  getLevel2Range: "stacked_bar_chart",
  getLevel2TicksFromMid: "stacked_bar_chart",
  lockedBalance: "lock_clock",
  poolTradeParams: "tune",
  vaultBalances: "warehouse",
  whitelisted: "verified_user",
  poolBookParams: "menu_book",
  getPoolDeepPrice: "water_drop",
  getPoolIdByAssets: "search",
  getAvailableCoins: "category",
  getAvailablePools: "water",
  getQuantityOut: "calculate",
  borrowBaseAsset: "arrow_downward",
  returnBaseAsset: "arrow_upward",
  borrowQuoteAsset: "arrow_downward",
  returnQuoteAsset: "arrow_upward",
  submitProposal: "how_to_vote",
  vote: "how_to_vote",
  claimRebates: "redeem",
  getBalanceManagerIds: "badge",
  mintAndUseTradeCap: "add_moderator",
  mintDepositCap: "add_card",
  withdrawSettledAmounts: "output",
  transaction: "receipt_long",
  default: "build_circle",
};

function getToolIcon(name: string): string {
  return TOOL_ICONS[name] ?? TOOL_ICONS.default;
}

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

// ─── Avatar Component ───

function AgentAvatar({
  agent,
  isWorking,
  size = "md",
}: {
  agent: { name: string; avatar: { style: string; seed: string } } | null;
  isWorking: boolean;
  size?: "sm" | "md" | "lg";
}) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (!isWorking) return;
    const interval = setInterval(() => setFrame((f) => (f + 1) % 8), 400);
    return () => clearInterval(interval);
  }, [isWorking]);

  const sizeClasses = {
    sm: "h-20 w-20",
    md: "h-28 w-28",
    lg: "h-40 w-40",
  };

  const avatarUrl = (() => {
    if (!agent) return null;
    const seed = encodeURIComponent(agent.avatar.seed);
    let url = `https://api.dicebear.com/9.x/${agent.avatar.style}/svg?seed=${seed}`;
    if (isWorking) {
      const eyes = [
        "variant01",
        "variant02",
        "variant03",
        "variant04",
        "variant05",
        "variant06",
        "variant07",
        "variant08",
      ];
      const mouth = [
        "variant0101",
        "variant0102",
        "variant0201",
        "variant0202",
        "variant0301",
        "variant0302",
        "variant0401",
        "variant0402",
      ];
      url += `&eyes=${eyes[frame]}&mouth=${mouth[frame]}`;
    }
    return url;
  })();

  return (
    <div className="relative inline-flex items-center justify-center">
      {avatarUrl && (
        <img
          key={avatarUrl}
          src={avatarUrl}
          alt={agent?.name ?? "Agent"}
          className={`${sizeClasses[size]} rounded-2xl object-cover ${
            isWorking ? "animate-[agent-bounce_0.6s_ease-in-out_infinite]" : ""
          }`}
          draggable={false}
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = "none";
          }}
        />
      )}
    </div>
  );
}

// ─── Root Component ───

export function IWalletProfile({
  profile,
  activity,
}: {
  profile: IdentityProfile;
  activity: ActivityItem[];
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Portfolio");
  const [copied, setCopied] = useState(false);

  const sui = profile.coins.find((c) => c.coinType === "0x2::sui::SUI");
  const suiBalance = sui?.amount ?? "0";
  const explorer = `https://suiscan.xyz/${SUI_NETWORK}/object/${profile.objectId}`;
  const funded = profile.coins.length > 0 || profile.stagedBalanceSui > 0;
  const suinsName = `${profile.name.toLowerCase().replace(/[\s_]+/g, "-")}.iwallet.sui`;

  function copyName() {
    navigator.clipboard.writeText(suinsName).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <section className="border-border bg-surface/90 sticky top-2 z-10 rounded-full border px-4 py-2 backdrop-blur">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
          <div className="bg-elevated text-accent grid h-6 w-6 place-items-center rounded-lg text-sm">
            <HiOutlineWallet />
          </div>
          <span className="text-ink font-semibold">{profile.name}</span>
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

          <span className="flex-1" />

          <Link
            href={`/iwallets/${profile.objectId}/fund`}
            className="border-border text-ink hover:border-accent/40 hover:text-accent rounded-full border px-3 py-1 font-medium"
          >
            + Fund
          </Link>
        </div>
      </section>

      <section className="border-border bg-surface rounded-[2.4rem] border p-5 sm:p-7">
        <div className="border-border flex flex-wrap gap-2 border-b pb-4">
          {tabs.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                t === tab
                  ? "bg-accent text-on-accent"
                  : "text-muted hover:text-ink"
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="mt-5">
          {tab === "Portfolio" && <PortfolioTab coins={profile.coins} />}
          {tab === "Policy" && (
            <PolicyTab policy={profile.policy} iWalletId={profile.objectId} />
          )}
          {tab === "Agent" && (
            <AgentTab
              iWalletId={profile.objectId}
              identityHash={profile.identityHash}
            />
          )}
          {tab === "Agent Trades" && (
            <AgentTradeFeed identityId={profile.objectId} />
          )}
          {tab === "Activity" && <ActivityTab activity={activity} />}
        </div>
      </section>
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

// ─── Policy Tab ───

function PolicyTab({
  policy,
  iWalletId,
}: {
  policy: PolicyView | null;
  iWalletId: string;
}) {
  const account = useCurrentAccount();
  const { mutate: signAndExecute, isPending } = useSignAndExecuteTransaction();

  const [isEditing, setIsEditing] = useState(false);
  const [newAddress, setNewAddress] = useState("");
  const [pending, setPending] = useState<string[]>([]);
  const [addrError, setAddrError] = useState("");
  // Stable timestamp captured once at mount — never call Date.now() inline in JSX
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
    for (const addr of pending) {
      tx.moveCall({
        target: `${process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID}::prototype::update_policy_allow_list`,
        typeArguments: [SUI_TYPE],
        arguments: [tx.pure.address(addr), tx.object(iWalletId)],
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

  if (!policy) {
    return (
      <div className="py-8 text-center">
        <p className="text-ink text-sm">No agent policy set.</p>
        <p className="text-muted mt-1 text-xs">
          Set a budget cap, allowed pools, and expiry to authorize an agent
          on-chain.
        </p>
      </div>
    );
  }

  const pct =
    policy.budgetCapSui > 0
      ? Math.min(100, (policy.amountSpentSui / policy.budgetCapSui) * 100)
      : 0;
  const remaining = Math.max(0, policy.budgetCapSui - policy.amountSpentSui);
  const expired = policy.expirationMs > 0 && policy.expirationMs < now;
  const expiryLabel = policy.expirationMs
    ? new Date(policy.expirationMs).toLocaleString()
    : "—";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <p className="text-accent inline-flex items-center gap-2 text-sm">
          <HiOutlineShieldCheck /> Enforced on-chain by AgentPolicy
        </p>
        {!isEditing && (
          <button
            onClick={() => setIsEditing(true)}
            className="bg-accent/10 text-accent hover:bg-accent/20 rounded-full px-3 py-1.5 text-xs font-medium transition"
          >
            Edit Recipients
          </button>
        )}
      </div>

      <p className="text-muted text-xs">
        The agent physically cannot exceed these limits — every withdrawal is
        checked by the Move contract.
      </p>

      <div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted">Budget used</span>
          <span className="text-ink font-mono">
            {policy.amountSpentSui} / {policy.budgetCapSui} SUI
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
            policy.allowRecipients.length === 0 ? (
              <p className="text-muted mt-2 text-sm">None</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {policy.allowRecipients.map((r) => (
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
                {policy.allowRecipients.map((r) => (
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

// ─── Agent Tab ───

function AgentTab({
  iWalletId,
  identityHash,
}: {
  iWalletId: string;
  identityHash: string;
}) {
  const [agent, setAgent] = useState<{
    name: string;
    avatar: { style: string; seed: string };
  } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const push = (m: Omit<ChatMessage, "id">) =>
    setMessages((prev) => [...prev, { ...m, id: crypto.randomUUID() }]);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, loading]);

  useEffect(() => {
    fetch(`${BACKEND}/v1/agent/${iWalletId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.agent && setAgent(d.agent))
      .catch(() => {});
  }, [iWalletId]);

  useEffect(() => {
    const socket = io(BACKEND, { transports: ["websocket", "polling"] });
    socket.emit("join", iWalletId);

    socket.on("agent:event", (ev) => {
      switch (ev.type) {
        case "status":
          push({ role: "status", content: ev.message ?? "Working…" });
          break;
        case "plan":
          push({
            role: "plan",
            content: Array.isArray(ev.tasks)
              ? `Plan:\n${ev.tasks.map((t: string, i: number) => `${i + 1}. ${t}`).join("\n")}`
              : "Planning…",
          });
          break;
        case "tool":
          push({
            role: "tool",
            toolName: ev.name,
            content: "running…",
            status: "pending",
          });
          break;
        case "result":
          setMessages((prev) => {
            const idx = [...prev]
              .reverse()
              .findIndex(
                (m) =>
                  m.role === "tool" &&
                  m.toolName === ev.name &&
                  m.status === "pending",
              );
            if (idx === -1) {
              return [
                ...prev,
                {
                  id: crypto.randomUUID(),
                  role: "tool" as const,
                  toolName: ev.name,
                  content:
                    typeof ev.result === "string"
                      ? ev.result
                      : JSON.stringify(ev.result, null, 2),
                  status: "success" as const,
                },
              ];
            }
            const realIdx = prev.length - 1 - idx;
            const updated = [...prev];
            updated[realIdx] = {
              ...updated[realIdx],
              content:
                typeof ev.result === "string"
                  ? ev.result
                  : JSON.stringify(ev.result, null, 2),
              status: "success" as const,
            };
            return updated;
          });
          break;
        case "reply":
          push({ role: "agent", content: ev.content ?? "" });
          break;
        case "transaction":
          push({
            role: "tx",
            toolName: "transaction",
            content: ev.result?.digest
              ? `Transaction confirmed: ${ev.result.digest}`
              : "Transaction executed",
            status: "success",
          });
          break;
        case "strategy":
          push({
            role: "status",
            content: `Strategy active: ${ev.summary ?? ""}\nWatching ${ev.alertCount ?? 0} price condition(s).`,
          });
          break;
        case "price":
          break;
        case "alert_triggered":
          push({
            role: "status",
            content: `🔔 Price alert triggered on ${ev.poolKey} at ${ev.price}. Executing strategy…`,
          });
          break;
        case "job_queued":
          push({ role: "status", content: `📋 Job queued: "${ev.prompt}"` });
          break;
        case "job_started":
          push({ role: "status", content: `⚙️ Executing: "${ev.prompt}"` });
          break;
        case "job_done":
          push({ role: "status", content: `✅ Job completed successfully.` });
          break;
        case "job_failed":
          push({
            role: "system",
            content: `❌ Job failed: ${ev.error}`,
            status: "error",
          });
          break;
      }
    });

    socket.on("connect_error", (err) => {
      console.warn("[Socket] connect error:", err.message);
    });

    return () => {
      socket.disconnect();
    };
  }, [iWalletId]);

  async function execute() {
    const p = prompt.trim();
    if (!p || loading) return;
    setPrompt("");
    push({ role: "user", content: p });
    setLoading(true);
    try {
      const res = await fetch(`${BACKEND}/v1/agent/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: p, iWalletId, identityHash }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Agent error (${res.status})`);
      if (data.message && !messages.some((m) => m.content === data.message)) {
        push({ role: "agent", content: data.message });
      }
    } catch (e) {
      push({
        role: "system",
        content: e instanceof Error ? e.message : "Unknown error",
        status: "error",
      });
    } finally {
      setLoading(false);
    }
  }

  function renderMessage(m: ChatMessage) {
    if (m.role === "user") {
      return (
        <div key={m.id} className="flex justify-end">
          <div className="bg-accent text-on-accent max-w-[80%] rounded-2xl rounded-br-md px-4 py-2.5 text-sm">
            {m.content}
          </div>
        </div>
      );
    }
    if (m.role === "status" || m.role === "plan") {
      return (
        <div key={m.id} className="flex justify-center">
          <div className="border-border text-dim rounded-full border px-3 py-1 text-xs whitespace-pre-line">
            {m.content}
          </div>
        </div>
      );
    }
    if (m.role === "tx") {
      const digest = m.content.replace("Transaction confirmed: ", "").trim();
      const isDigest = digest.length > 20;
      return (
        <div key={m.id} className="flex justify-center">
          <a
            href={isDigest ? `https://suiscan.xyz/testnet/tx/${digest}` : "#"}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-full border border-emerald-300/30 bg-emerald-300/10 px-3 py-1 text-xs text-emerald-300 hover:underline"
          >
            ✅{" "}
            {isDigest ? `${digest.slice(0, 8)}…${digest.slice(-6)}` : m.content}{" "}
            ↗
          </a>
        </div>
      );
    }
    return (
      <div key={m.id} className="flex items-start gap-3">
        <AgentAvatar
          agent={agent}
          isWorking={loading && m.id === messages[messages.length - 1]?.id}
          size="sm"
        />
        <div className="min-w-0 flex-1">
          {m.toolName && (
            <div className="mb-2 flex items-center gap-2">
              <span
                className="material-symbols-outlined grid h-6 w-6 place-items-center rounded-md bg-slate-500/10 text-sm text-slate-400"
                style={{
                  fontVariationSettings:
                    "'FILL' 0, 'wght' 500, 'GRAD' 0, 'opsz' 20",
                }}
              >
                {getToolIcon(m.toolName)}
              </span>
              <span className="text-dim font-mono text-[0.7rem]">
                {m.toolName}
              </span>
              {m.status === "pending" && (
                <span className="text-dim animate-pulse text-[0.65rem]">
                  running…
                </span>
              )}
            </div>
          )}
          <div
            className={`rounded-2xl rounded-tl-md border px-4 py-2.5 text-sm ${
              m.status === "error"
                ? "border-red-300/30 bg-red-300/10 text-red-300"
                : "border-border bg-elevated text-ink"
            }`}
          >
            {m.role === "tool" ? (
              <pre className="overflow-x-auto text-xs break-words whitespace-pre-wrap">
                {m.content}
              </pre>
            ) : (
              <p className="whitespace-pre-line">{m.content}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-[34rem] flex-col">
      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto pr-1">
        {messages.length === 0 && (
          <div className="text-muted flex h-full flex-col items-center justify-center gap-4 text-sm">
            <AgentAvatar agent={agent} isWorking={loading} size="lg" />
            <p className="text-center">
              Ask {agent?.name ?? "your agent"} to do something.
            </p>
          </div>
        )}
        {messages.map(renderMessage)}
        {loading && messages.length > 0 && (
          <div className="flex items-center gap-3">
            <AgentAvatar agent={agent} isWorking={true} size="sm" />
            <div className="border-border bg-elevated text-dim rounded-2xl rounded-tl-md border px-4 py-2.5 text-sm">
              {agent?.name ?? "Agent"} is working…
            </div>
          </div>
        )}
      </div>
      <div className="border-border mt-3 flex items-end gap-2 border-t pt-3">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              execute();
            }
          }}
          placeholder={`Message ${agent?.name ?? "your agent"}…`}
          rows={1}
          className="border-border bg-canvas text-ink placeholder:text-dim focus:border-accent/50 max-h-32 flex-1 resize-none rounded-2xl border px-4 py-3 text-sm outline-none"
        />
        <button
          onClick={execute}
          disabled={loading || !prompt.trim()}
          className="bg-accent text-on-accent hover:bg-accent-soft grid h-11 w-11 shrink-0 place-items-center rounded-full disabled:opacity-40"
        >
          <HiOutlinePaperAirplane />
        </button>
      </div>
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
