"use client";

import { useState } from "react";
import {
  HiOutlineArrowPath,
  HiOutlineArrowTrendingUp,
  HiOutlineBanknotes,
  HiOutlineCheckCircle,
  HiOutlineLink,
  HiOutlineShieldCheck,
  HiOutlineAdjustmentsHorizontal,
  HiOutlineArrowLeft,
} from "react-icons/hi2";
import Link from "next/link";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { PolicyTab } from "@/components/policy-tab";
import type { PolicyView } from "@/lib/sui-client";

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

export function AgentConfigPanel({
  objectId,
  currentAgent,
  policy,
  onLinked,
}: {
  objectId: string;
  currentAgent?: AgentConfig | null;
  policy?: PolicyView | null;
  onLinked?: (agent: AgentConfig) => void;
}) {
  const [selected, setSelected] = useState<string | null>(
    currentAgent?.type ?? null,
  );
  const [name, setName] = useState(currentAgent?.name ?? "");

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
        avatar: { style: "mascot", seed: "mascot" },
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

  const [isUpdatingPolicy, setIsUpdatingPolicy] = useState(false);

  if (isUpdatingPolicy) {
    return (
      <section className="border-border bg-surface rounded-[1.9rem] border p-5 sm:p-6">
        <div className="mb-6 flex items-center gap-3">
          <button
            onClick={() => setIsUpdatingPolicy(false)}
            className="grid h-8 w-8 place-items-center rounded-full bg-elevated text-ink hover:bg-border transition-colors"
          >
            <HiOutlineArrowLeft />
          </button>
          <h2 className="text-ink text-xl font-medium">Update Policy</h2>
        </div>
        <PolicyTab policy={policy ?? null} iWalletId={objectId} />
      </section>
    );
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

      {/* personalize: name */}
      <div className="border-border mt-5 rounded-[1.25rem] border p-4">
        <div className="flex items-center gap-4">
          <div className="flex-1">
            <p className="text-dim mb-1.5 text-xs">Agent name</p>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="DeepBook Trader"
              className="border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-3 py-2 text-sm outline-none"
            />
          </div>
        </div>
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
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsUpdatingPolicy(true)}
            className="border-border text-ink hover:border-accent/40 hover:text-accent inline-flex items-center gap-1.5 rounded-full border px-4 py-3 text-sm font-semibold transition"
          >
            <HiOutlineAdjustmentsHorizontal className="text-lg" />
            Update policy
          </button>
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
      </div>

      {err && <p className="mt-3 text-sm text-red-300">{err}</p>}
    </section>
  );
}
