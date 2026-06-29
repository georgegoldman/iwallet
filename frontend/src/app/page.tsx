"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useCurrentAccount } from "@mysten/dapp-kit";
import { AwwwardsHero } from "@/components/landing/awwwards-hero";

export default function Home() {
  const account = useCurrentAccount();
  const router = useRouter();

  useEffect(() => {
    if (account?.address) {
      router.push("/dashboard");
    }
  }, [account, router]);

  if (account?.address) return null;

  return (
    <main className="bg-black min-h-screen text-white font-sans selection:bg-white/20 overflow-x-hidden">
      <AwwwardsHero />
    </main>
  );
}
