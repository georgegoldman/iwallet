"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useCurrentAccount, useCurrentWallet } from "@mysten/dapp-kit";
import { usePasskeyOwner } from "@/lib/use-passkey-owner";
import { getZkLoginAddress } from "@/lib/zkLoginFlow";

export function RequireAuth() {
  const router = useRouter();
  const pathname = usePathname();
  const account = useCurrentAccount();
  const { connectionStatus } = useCurrentWallet();
  const passkey = usePasskeyOwner();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    
    // Allow the root landing page to be viewed by anyone
    if (pathname === "/") return;
    if (connectionStatus === "connecting") return;
    
    const zkAddress = getZkLoginAddress();
    const isAuth = !!(account?.address || passkey || zkAddress);
    
    if (!isAuth) {
      router.replace("/");
    }
  }, [account, passkey, pathname, router, mounted, connectionStatus]);

  return null;
}
