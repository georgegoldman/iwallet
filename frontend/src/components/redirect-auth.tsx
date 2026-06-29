"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useCurrentAccount, useCurrentWallet } from "@mysten/dapp-kit";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import { getZkLoginAddress } from "@/lib/zkLoginFlow";

export function RedirectAuth() {
  const router = useRouter();
  const account = useCurrentAccount();
  const { connectionStatus } = useCurrentWallet();
  const passkey = usePasskeyOwner();

  useEffect(() => {
    if (connectionStatus === "connecting") return;
    const zkAddress = getZkLoginAddress();
    if (account?.address || passkey || zkAddress) {
      router.replace("/dashboard");
    }
  }, [account, passkey, router, connectionStatus]);

  return null;
}
