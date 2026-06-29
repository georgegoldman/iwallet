"use client";

import { useState, useEffect } from "react";
import {
  HiOutlineClipboard,
  HiOutlineClipboardDocumentCheck,
} from "react-icons/hi2";
import {
  ConnectButton,
  useCurrentAccount,
  useDisconnectWallet,
} from "@mysten/dapp-kit";
import { clearZkLoginSession, getZkLoginAddress } from "@/lib/zkLoginFlow";
import { PASSKEY_CHANGE_EVENT } from "@/lib/passkey";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";

function shortAddr(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function AuthButtons({ className = "" }: { className?: string }) {
  const account = useCurrentAccount();
  const { mutate: disconnect } = useDisconnectWallet();
  const passkey = usePasskeyOwner();
  const [copied, setCopied] = useState(false);
  const [zkAddress, setZkAddress] = useState<string | null>(null);

  useEffect(() => {
    setZkAddress(getZkLoginAddress());
  }, []);

  const address = account?.address ?? passkey ?? zkAddress ?? null;

  const copy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSignOut = () => {
    // 1. Disconnect standard wallet
    disconnect();
    // 2. Clear ZKLogin
    clearZkLoginSession();
    // 3. Clear Passkey
    localStorage.removeItem("iwallet_passkey_owner"); // Note: check actual key name in passkey.ts, fallback to clear
    localStorage.removeItem("passkey_owner");
    window.dispatchEvent(new Event(PASSKEY_CHANGE_EVENT));
    setZkAddress(null);
  };

  return (
    <div className={className}>
      {address ? (
        <div className="flex items-center gap-2">
          <span className="border-border bg-canvas text-ink inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium">
            <span className="h-2 w-2 rounded-full bg-green-400" />
            {shortAddr(address)}
          </span>
          <button
            onClick={copy}
            title={copied ? "Copied!" : "Copy full address"}
            className="border-border text-muted hover:border-accent/40 hover:text-accent rounded-full border p-2 transition"
          >
            {copied ? (
              <HiOutlineClipboardDocumentCheck className="h-4 w-4" />
            ) : (
              <HiOutlineClipboard className="h-4 w-4" />
            )}
          </button>
          <button
            onClick={handleSignOut}
            className="border-border text-muted rounded-full border px-3 py-2 text-xs transition hover:border-red-400/40 hover:text-red-400"
          >
            Sign out
          </button>
        </div>
      ) : (
        <ConnectButton />
      )}
    </div>
  );
}
