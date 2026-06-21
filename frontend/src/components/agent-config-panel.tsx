"use client";

import { useState } from "react";
import {
  HiOutlineArrowPath,
  HiOutlineArrowTrendingUp,
  HiOutlineBanknotes,
  HiOutlineCheckCircle,
  HiOutlineLink,
  HiOutlineShieldCheck,
} from "react-icons/hi2";
import { AnimatedHoverText } from "@/components/animated-hover-text";

export type AgentConfig = {
  type: string;
  model: string;
  worker: string;
  name: string;
  avatar: { style: string; seed: string };
  config: Record<string, unknown>;
  status: "active" | "paused";
};

const AGENTS = [
  {
    type: "deepbook",
    model: "claude",
    worker: "claude_deepbook",
    name: "DeepBook Trader",
    desc: "Market-makes and trades on DeepBook V3, capped by your policy.",
    icon: <HiOutlineArrowTrendingUp />,
  },
  {
    type: "wallet_ops",
    model: "kimi",
    worker: "kimi_wallet_ops",
    name: "Wallet Ops",
    desc: "Transfers and treasury moves to allowed recipients only.",
    icon: <HiOutlineBanknotes />,
  },
  {
    type: "policy",
    model: "qwen",
    worker: "qwen_policy",
    name: "Policy Guardian",
    desc: "Watches activity against the policy and pauses on anomalies.",
    icon: <HiOutlineShieldCheck />,
  },
] as const;

const STYLE = "big-ears";
const avatarUrl = (seed: string) =>
  `https://api.dicebear.com/9.x/${STYLE}/svg?seed=${encodeURIComponent(seed)}`;

function makeSeeds(n = 24): string[] {
  return Array.from({ length: n }, () =>
    Math.random().toString(36).slice(2, 10),
  );
}

export function AgentConfigPanel({
  objectId,
  currentAgent,
  onLinked,
}: {
  objectId: string;
  currentAgent?: AgentConfig | null;
  onLinked?: (agent: AgentConfig) => void;
}) {
  const defaultSeed = currentAgent?.avatar.seed ?? objectId.slice(2, 12);

  const [selected, setSelected] = useState<string | null>(
    currentAgent?.type ?? null,
  );
  const [name, setName] = useState(currentAgent?.name ?? "");
  const [seed, setSeed] = useState(defaultSeed);
  const [variants, setVariants] = useState<string[]>(() => [
    defaultSeed,
    ...makeSeeds(23),
  ]);

  function loadMore() {
    setVariants((v) => [...v, ...makeSeeds(12)]);
  }
  function shuffle() {
    const fresh = makeSeeds(24);
    setVariants(fresh);
    setSeed(fresh[0]);
  }

  const [status, setStatus] = useState<"active" | "paused">(
    currentAgent?.status ?? "active",
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function pick(type: string) {
    setSelected(type);
    if (!name) setName(AGENTS.find((a) => a.type === type)?.name ?? "");
  }

  async function onSave() {
    const preset = AGENTS.find((a) => a.type === selected);
    if (!preset) return setErr("Select an agent to link");
    setSaving(true);
    setErr(null);
    setSaved(false);
    try {
      const agent: AgentConfig = {
        type: preset.type,
        model: preset.model,
        worker: preset.worker,
        name: name || preset.name,
        avatar: { style: STYLE, seed },
        config: {},
        status,
      };
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_BACKEND_URL}/v1/agent/link-agent`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ objectId, agent }),
        },
      );
      if (!res.ok) throw new Error("Failed to link agent");
      setSaved(true);
      onLinked?.(agent);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to link agent");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="border-border bg-surface rounded-[1.9rem] border p-5 sm:p-6">
      <h2 className="text-ink inline-flex items-center gap-2 text-xl font-medium">
        <span className="text-accent">
          <HiOutlineLink />
        </span>
        {currentAgent ? "Agent" : "Link an agent"}
      </h2>
      <p className="text-muted mt-2 text-sm">
        Pick a worker, give it a face, and it operates this iWallet within your
        on-chain policy.
      </p>

      {/* type cards */}
      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {AGENTS.map((a) => {
          const isSel = selected === a.type;
          return (
            <button
              key={a.type}
              onClick={() => pick(a.type)}
              className={`rounded-[1.25rem] border p-4 text-left transition ${
                isSel
                  ? "border-accent bg-accent/5"
                  : "border-border hover:border-accent/40"
              }`}
            >
              <span
                className={`grid h-9 w-9 place-items-center rounded-xl text-lg ${
                  isSel ? "bg-accent text-on-accent" : "bg-elevated text-accent"
                }`}
              >
                {a.icon}
              </span>
              <p className="text-ink mt-3 text-sm font-medium">{a.name}</p>
              <p className="text-dim mt-1 text-xs">{a.desc}</p>
              <p className="text-dim mt-2 font-mono text-[0.65rem]">
                {a.worker} · {a.model}
              </p>
            </button>
          );
        })}
      </div>

      {/* personalize: avatar + name */}
      <div className="border-border mt-5 rounded-[1.25rem] border p-4">
        <div className="flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarUrl(seed)}
            alt="agent avatar"
            className="bg-elevated h-16 w-16 shrink-0 rounded-2xl"
          />
          <div className="flex-1">
            <p className="text-dim mb-1.5 text-xs">Agent name</p>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="DeepBook Trader"
              className="border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-3 py-2 text-sm outline-none"
            />
          </div>
          <button
            onClick={shuffle}
            className="border-border text-ink hover:text-accent inline-flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs"
          >
            <HiOutlineArrowPath /> Shuffle
          </button>
        </div>

        <p className="text-dim mt-4 mb-2 text-xs">Pick a look</p>
        <div className="flex max-h-52 flex-wrap gap-2 overflow-y-auto pr-1">
          {variants.map((s) => (
            <button
              key={s}
              onClick={() => setSeed(s)}
              className={`rounded-xl border p-0.5 transition ${
                seed === s
                  ? "border-accent"
                  : "border-border hover:border-accent/40"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={avatarUrl(s)} alt="" className="h-10 w-10 rounded-lg" />
            </button>
          ))}
        </div>
        <button
          onClick={loadMore}
          className="text-accent mt-2 text-xs hover:underline"
        >
          Load more
        </button>
      </div>

      {/* status + save */}
      <div className="mt-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-dim text-sm">Status</span>
          <div className="border-border inline-flex rounded-full border p-0.5">
            {(["active", "paused"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={`rounded-full px-3 py-1 text-xs capitalize ${
                  status === s ? "bg-accent text-on-accent" : "text-dim"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
        <button
          onClick={onSave}
          disabled={saving || !selected}
          data-hover-trigger
          className="bg-accent text-on-accent hover:bg-accent-soft inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold disabled:opacity-40"
        >
          {saved ? <HiOutlineCheckCircle /> : <HiOutlineLink />}
          <AnimatedHoverText>
            {saving
              ? "Linking…"
              : saved
                ? "Linked"
                : currentAgent
                  ? "Update agent"
                  : "Link agent"}
          </AnimatedHoverText>
        </button>
      </div>

      {err && <p className="mt-3 text-sm text-red-300">{err}</p>}
    </section>
  );
}
