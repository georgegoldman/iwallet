"use client";

import { useState } from "react";
import Link from "next/link";
import type { Transaction } from "@mysten/sui/transactions";
import {
  useCurrentAccount,
  useSignAndExecuteTransaction,
  useSuiClient,
} from "@mysten/dapp-kit";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { HashText } from "@/components/hash-text";
import { addLocalIdentityId } from "@/lib/local-identities";
import { buildCreateIdentityTx, buildSetPolicyTx } from "@/lib/sui-client";
import { fetchVerificationKeyBytes } from "@/lib/vk";
import { fromHex } from "@mysten/sui/utils";

import {
  computeIdentityHash,
  generateWitness,
  witnessToHex,
} from "@/lib/witness";
import {
  HiOutlineArrowLeft,
  HiOutlineArrowRight,
  HiOutlineCheckCircle,
  HiOutlineIdentification,
  HiOutlineLockClosed,
  HiOutlineShieldCheck,
  HiOutlineWallet,
} from "react-icons/hi2";
import { VK_BYTES_HEX } from "@/lib/constants";
import { toast } from "sonner";

const steps = ["Owner", "Identity", "Policy", "Create"] as const;
type ObjectChange = { type?: string; objectType?: string; objectId?: string };
type SubmitResult = {
  digest: string;
  effects?: { status?: { status?: string; error?: string } };
  objectChanges?: ObjectChange[];
};

export function CreateIWalletFlow() {
  const account = useCurrentAccount();
  const suiClient = useSuiClient();
  const { mutateAsync: signAndExecuteTransaction } =
    useSignAndExecuteTransaction();

  const [step, setStep] = useState(0);
  const [name, setName] = useState("");

  const [ownerPicked, setOwnerPicked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const walletAddress = account?.address ?? null;
  const ownerAddress = walletAddress;

  // Witness
  const [witnessHex, setWitnessHex] = useState<string | null>(null);
  const [identityHash, setIdentityHash] = useState<string | null>(null);
  const [identityHashBytes, setIdentityHashBytes] = useState<Uint8Array | null>(
    null,
  );

  // Policy form
  const [budget, setBudget] = useState("100");
  const [expiryDays, setExpiryDays] = useState("1");
  const [recipient, setRecipient] = useState("");

  // Submission
  const [submitting, setSubmitting] = useState(false);
  const [createdId, setCreatedId] = useState<string | null>(null);

  function pickWallet() {
    if (!walletAddress) return;
    setError(null);
    setOwnerPicked(true);
  }

  function resetOwner() {
    setOwnerPicked(false);
  }

  async function onGenerateIdentity() {
    setError(null);
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_BACKEND_URL}/v1/agent/generate-identity`,
        {
          method: "POST",
        },
      );
      const { identityHash } = await res.json(); // "8f2d8a0c…"
      setIdentityHash(identityHash);
      setIdentityHashBytes(fromHex(identityHash)); // hex → Uint8Array for the tx
    } catch {
      setError("Failed to generate identity");
    }
  }

  function validateAgentName(name: string): string | null {
    if (!name) return "Name is required";
    if (!/^[a-z0-9-]+$/.test(name))
      return "Only lowercase letters, numbers and hyphens allowed";
    if (name.length < 3) return "Name must be at least 3 characters";
    if (name.length > 63) return "Name must be under 63 characters";
    if (name.startsWith("-") || name.endsWith("-"))
      return "Name cannot start or end with a hyphen";
    return null;
  }

  function onDownloadRecovery() {
    if (!identityHash) return;
    const body = [
      "# I-Wallet recovery",
      `owner_address=${ownerAddress ?? ""}`,
      `iwallet_id=${createdId ?? ""}`,
      `identity_hash=${identityHash}`,
    ].join("\n");
    const url = URL.createObjectURL(new Blob([body], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "iwallet-recovery.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  // Connected wallet signs and pays gas; fetch effects + objectChanges after.
  async function submit(tx: Transaction): Promise<SubmitResult> {
    const { digest } = await signAndExecuteTransaction({ transaction: tx });
    const full = await suiClient.waitForTransaction({
      digest,
      options: { showEffects: true, showObjectChanges: true },
    });
    return full as unknown as SubmitResult;
  }

  async function onCreate() {
    if (!ownerAddress || !identityHashBytes) {
      setError("Owner + identity hash required");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tx1 = buildCreateIdentityTx(
        name,
        identityHashBytes,
        fromHex(VK_BYTES_HEX),
      );
      const r1 = await submit(tx1);
      if (r1.effects?.status?.status !== "success") {
        throw new Error(r1.effects?.status?.error ?? "create_iidentity failed");
      }
      const created = (r1.objectChanges ?? []).find((c) =>
        String(c.objectType ?? "").includes("::prototype::IIdentity<"),
      );
      const newId = created?.objectId;
      if (!newId) throw new Error(`IIdentity not created in tx ${r1.digest}`);
      await fetch(
        `${process.env.NEXT_PUBLIC_BACKEND_URL}/v1/agent/identity-link`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            identityHash,
            objectId: newId,
            owner: ownerAddress,
          }),
        },
      );
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_BACKEND_URL}/v1/agent/create-agent-name`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, identityAddress: newId }), // newId = iwallet_id, the target
        },
      );
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to create agent name");
        return;
      }
      toast.success(data.message);
      const budgetMist = BigInt(Math.max(0, Math.floor(Number(budget) * 1e9)));
      const expirationMs = BigInt(
        Date.now() + Math.max(1, Number(expiryDays)) * 86_400_000,
      );
      const allow = recipient.trim() ? [recipient.trim()] : [];
      const tx2 = buildSetPolicyTx(newId, budgetMist, allow, expirationMs);
      const r2 = await submit(tx2);
      if (r2.effects?.status?.status !== "success") {
        throw new Error(r2.effects?.status?.error ?? "set_policy failed");
      }

      addLocalIdentityId(newId);
      setCreatedId(newId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Create failed";
      if (/insufficient.*gas|GasBalance|no.*gas/i.test(msg)) {
        setError("Your wallet has no testnet SUI for gas — fund it and retry.");
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const canContinue =
    (step === 0 && !!ownerAddress && !!name) ||
    (step === 1 && !!identityHash) ||
    step === 2;
  const isLast = step === steps.length - 1;

  return (
    <section className="border-border bg-surface rounded-[2.4rem] border p-5 sm:p-7">
      <div className="flex flex-wrap justify-center gap-2">
        {steps.map((label, index) => (
          <button
            key={label}
            onClick={() => setStep(index)}
            data-hover-trigger
            className={`cursor-pointer rounded-full border px-5 py-3 text-sm ${index === step ? "border-border text-ink" : "text-dim border-transparent"}`}
          >
            <span className="mr-2 font-mono text-xs">{index + 1}</span>
            {index === step ? (
              <AnimatedHoverText>{label}</AnimatedHoverText>
            ) : (
              label
            )}
          </button>
        ))}
      </div>

      <div className="mt-7">
        {step === 0 && (
          <Panel icon={<HiOutlineShieldCheck />} title="Owner — pick one">
            <Field label="iWallet name">
              <input
                value={name}
                placeholder="trading-wallet"
                onChange={(e) => {
                  const val = e.target.value.toLowerCase().replace(/\s/g, "-");
                  setName(val);
                  setError(validateAgentName(val));
                }}
                className={`border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-4 py-2.5 text-sm outline-none ${
                  error && step === 0 ? "border-red-300/50" : ""
                }`}
              />
              {error && step === 0 && (
                <p className="mt-1.5 text-xs text-red-300">{error}</p>
              )}
            </Field>

            {error && step === 0 && (
              <p className="text-sm text-red-300">{error}</p>
            )}
          </Panel>
        )}

        {step === 1 && (
          <Panel
            icon={<HiOutlineIdentification />}
            title="Identity — secret witness"
          >
            <p className="text-muted text-sm">
              The secret witness <code className="text-ink">w</code> is
              generated locally and never leaves your browser. The chain only
              ever sees <code className="text-ink">Poseidon(w)</code>. Keep the
              recovery file — it&apos;s your fund-recovery key if the agent goes
              offline.
            </p>
            {identityHash ? (
              <>
                <div className="border-border rounded-[1.25rem] border p-4">
                  <p className="text-dim text-xs">
                    Identity hash — Poseidon(w), 32-byte LE
                  </p>
                  <p className="mt-2">
                    <HashText value={identityHash} chars={16} />
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={onGenerateIdentity}
                    data-hover-trigger
                    className="border-border text-ink hover:text-accent rounded-full border px-5 py-2.5 text-sm font-medium"
                  >
                    <AnimatedHoverText>Regenerate</AnimatedHoverText>
                  </button>
                  <button
                    onClick={onDownloadRecovery}
                    data-hover-trigger
                    className="bg-elevated text-ink hover:text-accent inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
                  >
                    <HiOutlineShieldCheck /> Download recovery
                  </button>
                </div>
              </>
            ) : (
              <button
                onClick={onGenerateIdentity}
                data-hover-trigger
                className="bg-accent text-on-accent hover:bg-accent-soft inline-flex w-fit items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold"
              >
                <HiOutlineIdentification /> Generate secret witness
              </button>
            )}
          </Panel>
        )}

        {step === 2 && (
          <Panel
            icon={<HiOutlineLockClosed />}
            title="Policy — on-chain mandate"
          >
            <p className="text-muted text-sm">
              These caps are enforced on-chain by{" "}
              <code className="text-ink">AgentPolicy</code>: the agent can never
              exceed the budget, send outside the allowed pool, or act past
              expiry.
            </p>
            <Field label="Budget cap (SUI)">
              <input
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                inputMode="decimal"
                className="border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-4 py-2.5 text-sm outline-none"
              />
            </Field>
            <Field label="Expires in (days)">
              <input
                value={expiryDays}
                onChange={(e) => setExpiryDays(e.target.value)}
                inputMode="numeric"
                className="border-border bg-canvas text-ink focus:border-accent/50 w-full rounded-xl border px-4 py-2.5 text-sm outline-none"
              />
            </Field>
            <Field label="Allowed recipient (DeepBook pool address — optional)">
              <input
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="0x… pool id"
                className="border-border bg-canvas text-ink placeholder:text-dim focus:border-accent/50 w-full rounded-xl border px-4 py-2.5 font-mono text-xs outline-none"
              />
            </Field>
          </Panel>
        )}

        {step === 3 && (
          <Panel icon={<HiOutlineShieldCheck />} title="Review & create">
            <Summary
              label="Owner (connected wallet)"
              value={ownerAddress ?? "—"}
              mono
            />
            <Summary label="Identity hash" value={identityHash ?? "—"} mono />
            <Summary label="Budget cap" value={`${budget} SUI`} />
            <Summary label="Expiry" value={`${expiryDays} day(s)`} />
            <Summary label="Allowed recipient" value={recipient || "—"} mono />

            {!createdId ? (
              <>
                <div className="border-accent/20 bg-accent/5 text-accent rounded-[1.25rem] border p-4 text-sm">
                  Approve with your wallet to create the iWallet on-chain.
                </div>
                <button
                  onClick={onCreate}
                  disabled={submitting}
                  data-hover-trigger
                  className="bg-accent text-on-accent hover:bg-accent-soft inline-flex w-fit items-center gap-2 rounded-full px-8 py-4 text-sm font-semibold disabled:opacity-40"
                >
                  <HiOutlineWallet />
                  {submitting ? "Signing & submitting…" : "Create iWallet"}
                </button>
                {error && <p className="text-sm text-red-300">{error}</p>}
              </>
            ) : (
              <div className="rounded-[1.25rem] border border-emerald-300/30 bg-emerald-300/10 p-4">
                <p className="inline-flex items-center gap-2 text-sm font-medium text-emerald-200">
                  <HiOutlineCheckCircle /> iWallet created on-chain
                </p>
                <p className="text-muted mt-2 text-xs">
                  New IIdentity object:{" "}
                  <HashText value={createdId} chars={10} />
                </p>
                <p className="mt-3 text-xs text-emerald-200/80">
                  Download your recovery file now — it includes this object id +
                  the witness, so you can restore control later. Keep it secret.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    onClick={onDownloadRecovery}
                    className="bg-elevated text-ink hover:text-accent inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
                  >
                    <HiOutlineShieldCheck /> Download recovery
                  </button>
                  <Link
                    href={`/iwallets/${createdId}`}
                    className="bg-accent text-on-accent hover:bg-accent-soft inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
                  >
                    View profile <HiOutlineArrowRight />
                  </Link>
                </div>
              </div>
            )}
          </Panel>
        )}
      </div>

      <div className="mt-7 flex justify-between gap-3">
        <button
          disabled={step === 0 || submitting}
          onClick={() => setStep((v) => Math.max(0, v - 1))}
          data-hover-trigger
          className="border-border text-ink inline-flex items-center gap-2 rounded-full border px-6 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-30"
        >
          <HiOutlineArrowLeft /> <AnimatedHoverText>Back</AnimatedHoverText>
        </button>
        {!isLast && (
          <button
            disabled={!canContinue}
            onClick={() => setStep((v) => Math.min(steps.length - 1, v + 1))}
            data-hover-trigger
            className="bg-accent text-on-accent hover:bg-accent-soft inline-flex items-center gap-2 rounded-full px-8 py-4 text-sm font-semibold disabled:opacity-40"
          >
            <AnimatedHoverText>Continue</AnimatedHoverText>{" "}
            <HiOutlineArrowRight />
          </button>
        )}
      </div>
    </section>
  );
}

function Panel({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-border rounded-[1.9rem] border p-5">
      <h2 className="text-ink inline-flex items-center gap-2 text-xl font-medium">
        <span className="text-accent">{icon}</span>
        {title}
      </h2>
      <div className="mt-6 flex flex-col gap-5">{children}</div>
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-dim mb-2 text-sm">{label}</p>
      {children}
    </div>
  );
}

function Summary({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="border-border flex items-center justify-between gap-4 border-b pb-3 last-of-type:border-none">
      <span className="text-dim text-sm">{label}</span>
      <span
        className={`text-ink truncate text-sm ${mono ? "font-mono text-xs" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}
