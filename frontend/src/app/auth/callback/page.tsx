// src/app/auth/callback/page.tsx
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { handleOAuthCallback } from "@/lib/zkLoginFlow";
import { jwtToAddress } from "@mysten/sui/zklogin";

export default function AuthCallbackPage() {
  const router = useRouter();

  useEffect(() => {
    async function processCallback() {
      try {
        const {
          jwt,
          randomness,
          maxEpoch,
          ephemeralKeyPair,
          ephemeralPublicKey,
        } = await handleOAuthCallback();

        // Derive address (salt = 0 for testing)
        const salt = BigInt(0);
        const address = jwtToAddress(jwt, salt, false);

        // Store for UI
        localStorage.setItem("zklogin_address", address);

        // Store signing data for later
        sessionStorage.setItem("zklogin_jwt", jwt);
        sessionStorage.setItem("zklogin_randomness", randomness);
        sessionStorage.setItem("zklogin_maxEpoch", String(maxEpoch));
        sessionStorage.setItem(
          "zklogin_ephemeralPublicKey",
          ephemeralPublicKey,
        );
        // ephemeralPrivateKey already in sessionStorage from startZkLoginFlow

        // Clean URL hash
        window.history.replaceState(
          {},
          document.title,
          window.location.pathname + window.location.search,
        );

        router.push("/dashboard");
      } catch (err) {
        console.error("OAuth callback failed:", err);
        router.push("/?error=auth_failed");
      }
    }

    processCallback();
  }, [router]);

  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="flex flex-col items-center gap-4">
        <span className="border-primary h-8 w-8 animate-spin rounded-full border-4 border-t-transparent" />
        <p className="text-muted text-sm">Completing sign in...</p>
      </div>
    </div>
  );
}
