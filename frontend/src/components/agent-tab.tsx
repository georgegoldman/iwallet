"use client";

import { useState, useRef, useEffect } from "react";
import { io } from "socket.io-client";
import { HiOutlinePaperAirplane } from "react-icons/hi2";
import { AgentConfig } from "@/components/agent-config-panel";
const BACKEND = (process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(/\/$/, "");

const TOOL_ICONS: Record<string, string> = {
  swap: "currency_exchange",
  placeLimitOrder: "price_change",
  placeMarketOrder: "bolt",
  cancelOrder: "cancel",
  cancelAllOrders: "cancel_presentation",
  depositBaseAsset: "login",
  depositQuoteAsset: "login",
  withdrawBaseAsset: "logout",
  withdrawQuoteAsset: "logout",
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

export type ChatMessage = {
  id: string;
  role: "user" | "agent" | "tool" | "system" | "status" | "plan" | "tx";
  content: string;
  toolName?: string;
  status?: "success" | "error" | "pending";
};

export function AgentAvatar({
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

export function AgentTab({
  iWalletId,
  identityHash,
  agent,
  onLinkClick,
}: {
  iWalletId: string;
  identityHash: string;
  agent: AgentConfig | null;
  onLinkClick: () => void;
}) {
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
    fetch(`${BACKEND}/v1/agent/memory/${iWalletId}?q=conversation`, {
      headers: {
        "X-IWALLET-API-KEY": process.env.NEXT_PUBLIC_API_SECRET ?? "",
      },
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.memories && Array.isArray(data.memories) && data.memories.length > 0) {
          const loaded: ChatMessage[] = data.memories.map((m: any) => ({
            id: crypto.randomUUID(),
            role: "agent",
            content: typeof m === "string" ? m : m.content || JSON.stringify(m),
          }));
          setMessages((prev) => [...loaded, ...prev]);
        }
      })
      .catch((err) => console.error("Memwal fetch error:", err));
  }, [iWalletId]);

  useEffect(() => {
    const socket = io(BACKEND, { transports: ["websocket", "polling"] });
    
    // Always rejoin the room when connecting (or reconnecting)
    socket.on("connect", () => {
      socket.emit("join", iWalletId);
    });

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

  type RenderableItem = 
    | { type: "user", message: ChatMessage }
    | { type: "system", message: ChatMessage }
    | { type: "tx", message: ChatMessage }
    | { type: "agent_turn", id: string, activities: ChatMessage[], responses: ChatMessage[] };

  const groupedItems: RenderableItem[] = [];
  let currentTurn: { type: "agent_turn", id: string, activities: ChatMessage[], responses: ChatMessage[] } | null = null;

  for (const m of messages) {
    if (m.role === "user" || m.role === "system" || m.role === "tx") {
      currentTurn = null;
      groupedItems.push({ type: m.role, message: m });
    } else {
      if (!currentTurn) {
        currentTurn = { type: "agent_turn", id: m.id, activities: [], responses: [] };
        groupedItems.push(currentTurn);
      }
      if (m.role === "agent") {
        currentTurn.responses.push(m);
      } else {
        currentTurn.activities.push(m);
      }
    }
  }

  function renderGroupedItem(item: RenderableItem, index: number) {
    if (item.type === "user") {
      return (
        <div key={item.message.id} className="flex justify-end">
          <div className="bg-ink text-canvas max-w-[75%] rounded-[1.5rem] rounded-br-sm px-5 py-3 text-[15px] leading-relaxed shadow-sm">
            {item.message.content}
          </div>
        </div>
      );
    }
    if (item.type === "system") {
      return (
        <div key={item.message.id} className="flex justify-center">
          <div className="text-red-500 text-xs bg-red-500/10 border border-red-500/20 px-3 py-1 rounded-full">
            {item.message.content}
          </div>
        </div>
      );
    }
    if (item.type === "tx") {
      const m = item.message;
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
    if (item.type === "agent_turn") {
      const { activities, responses } = item;
      const isLast = index === groupedItems.length - 1;
      const isWorking = loading && isLast;
      const activeTool = activities.findLast(m => m.toolName)?.toolName || activities[activities.length - 1]?.role;

      return (
        <div key={item.id} className="flex items-start gap-4">
          <div className="shrink-0 pt-0.5">
            <AgentAvatar agent={agent} isWorking={isWorking} taskName={activeTool} size="sm" />
          </div>
          <div className="min-w-0 flex-1 pt-1 flex flex-col gap-3">
            {activities.length > 0 && (
              <details className="group text-[14px]">
                <summary className="cursor-pointer text-dim font-medium hover:text-ink select-none outline-none flex items-center gap-2 w-fit">
                  <span className={`material-symbols-outlined text-[18px] transition-transform group-open:rotate-90 ${isWorking && responses.length === 0 ? 'animate-spin' : ''}`}>
                    {isWorking && responses.length === 0 ? 'sync' : 'chevron_right'}
                  </span>
                  {isWorking && responses.length === 0 ? "Thinking…" : "Analyzed request"}
                </summary>
                <div className="pl-6 border-l-2 border-border/60 ml-[9px] mt-3 space-y-4 pb-1">
                  {activities.map(m => {
                    if (m.role === "tool") {
                      return (
                        <div key={m.id} className="flex flex-col gap-1.5">
                          <div className="flex items-center gap-2 text-[12px] text-ink font-medium">
                            <span className={`h-1.5 w-1.5 rounded-full ${m.status === "success" ? "bg-emerald-400" : m.status === "error" ? "bg-red-400" : "bg-accent animate-pulse"}`}></span>
                            {m.toolName}
                          </div>
                          <pre className="overflow-x-auto break-words whitespace-pre-wrap text-dim/80 font-mono text-[11px] leading-relaxed bg-surface rounded-lg p-3 border border-border/50">
                            {m.content}
                          </pre>
                        </div>
                      );
                    }
                    return (
                      <div key={m.id} className="text-dim text-[12.5px] leading-relaxed whitespace-pre-wrap">
                        {m.content}
                      </div>
                    );
                  })}
                </div>
              </details>
            )}
            
            {responses.map(m => (
              <div key={m.id} className="text-[15px] leading-relaxed text-ink">
                <p className="whitespace-pre-wrap">{m.content}</p>
              </div>
            ))}

            {isWorking && responses.length === 0 && activities.length === 0 && (
              <div className="text-[15px] leading-relaxed text-dim animate-pulse">
                Thinking…
              </div>
            )}
          </div>
        </div>
      );
    }
    return null;
  }

  return (
    <div className="flex h-[45rem] flex-col">
      <div ref={scrollRef} className="flex-1 space-y-6 overflow-y-auto pr-2 pb-4 scrollbar-hide">
        {messages.length === 0 && (
          <div className="text-muted flex h-full flex-col items-center justify-center gap-6 text-sm">
            <AgentAvatar agent={agent} isWorking={loading} taskName={loading ? "working" : undefined} size="lg" />
            {!agent ? (
              <div className="flex flex-col items-center gap-5">
                <p className="text-center text-[15px]">
                  No agent is currently linked to this wallet.
                </p>
                <button
                  onClick={onLinkClick}
                  className="bg-ink text-canvas hover:bg-ink/80 shadow-md hover:shadow-lg transition-all rounded-full px-6 py-2.5 font-medium tracking-wide text-[14px]"
                >
                  Link Agent
                </button>
              </div>
            ) : (
              <p className="text-center text-[15px]">
                Ask {agent?.name ?? "your agent"} to do something.
              </p>
            )}
          </div>
        )}
        {groupedItems.map((item, index) => renderGroupedItem(item, index))}
      </div>
      <div className="mt-4 pt-2 relative shrink-0">
        <div className="bg-surface border-border/50 shadow-sm focus-within:shadow-md focus-within:border-border transition-all flex items-end gap-2 rounded-[1.5rem] border p-2 pl-4">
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
            className="text-ink placeholder:text-dim max-h-32 flex-1 resize-none bg-transparent py-3 text-[15px] leading-relaxed outline-none"
          />
          <button
            onClick={execute}
            disabled={loading || !prompt.trim()}
            className="bg-ink text-canvas hover:bg-ink/80 mb-1 grid h-10 w-10 shrink-0 place-items-center rounded-full disabled:opacity-20 transition"
          >
            <HiOutlinePaperAirplane className="w-5 h-5 -ml-0.5" />
          </button>
        </div>
        <p className="text-dim/60 mt-3 text-center text-[10px]">
          AI can make mistakes. Please verify important transactions.
        </p>
      </div>
    </div>
  );
}
